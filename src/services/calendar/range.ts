/**
 * Turning the words in a question into a window of time.
 *
 * Everything is resolved in the **local** time zone and reported back with the
 * window's label, because "tomorrow" at 11pm in Ludhiana is not "tomorrow" in UTC.
 * When a phrase could mean two things the result says so (`ambiguous`) rather than
 * picking one — the answer engine then asks instead of guessing.
 */

export interface TimeWindow {
  fromIso: string;
  toIso: string;
  /** How to describe the window back to the user: "tomorrow", "next week". */
  label: string;
  /** True for "next week"/"this weekend", which people delimit differently. */
  ambiguous: boolean;
  /** A question to ask when `ambiguous` is set. */
  clarify: string | null;
  /** Set when the phrase named a single day, so an answer can name it. */
  singleDay: boolean;
}

const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];

function startOfDay(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  return copy;
}

function endOfDay(date: Date): Date {
  const copy = new Date(date);
  copy.setHours(23, 59, 59, 999);
  return copy;
}

function addDays(date: Date, days: number): Date {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return copy;
}

function windowOf(from: Date, to: Date, label: string, singleDay = false): TimeWindow {
  return {
    fromIso: from.toISOString(),
    toIso: to.toISOString(),
    label,
    ambiguous: false,
    clarify: null,
    singleDay,
  };
}

/** Monday-based week start. */
function startOfWeek(date: Date): Date {
  const copy = startOfDay(date);
  const day = copy.getDay();
  const offset = day === 0 ? -6 : 1 - day;
  return addDays(copy, offset);
}

/**
 * The default window when a question names no date: the next fourteen days.
 *
 * Fourteen days is long enough to cover "what's coming up" and short enough that
 * an old recurring occurrence cannot dominate the answer.
 */
export function defaultWindow(now = new Date()): TimeWindow {
  return windowOf(startOfDay(now), endOfDay(addDays(now, 14)), 'the next two weeks');
}

export function tomorrowWindow(now = new Date()): TimeWindow {
  return windowOf(startOfDay(addDays(now, 1)), endOfDay(addDays(now, 1)), 'tomorrow', true);
}

/**
 * Parse a window from a question.
 *
 * Deliberately narrow: it understands the phrases the prompt names (today,
 * tomorrow, tonight, this/next week, this/next month, a month name, "in N days",
 * an explicit date) and returns `null` when it understands nothing, so the caller
 * can fall back to `defaultWindow` instead of inventing a range.
 */
export function parseWindow(question: string, now = new Date()): TimeWindow | null {
  const text = question.toLowerCase();

  if (/\bday after tomorrow\b/.test(text)) {
    const day = addDays(now, 2);
    return windowOf(startOfDay(day), endOfDay(day), 'the day after tomorrow', true);
  }
  if (/\btomorrow\b/.test(text)) return tomorrowWindow(now);
  if (/\btonight\b/.test(text)) {
    return windowOf(startOfDay(now), endOfDay(now), 'tonight', true);
  }
  if (/\btoday\b/.test(text)) {
    return windowOf(startOfDay(now), endOfDay(now), 'today', true);
  }
  if (/\byesterday\b/.test(text)) {
    const day = addDays(now, -1);
    return windowOf(startOfDay(day), endOfDay(day), 'yesterday', true);
  }

  const inDays = text.match(/\bin (\d{1,2}) days?\b/);
  if (inDays) {
    const day = addDays(now, Number(inDays[1]));
    return windowOf(startOfDay(day), endOfDay(day), `in ${inDays[1]} days`, true);
  }

  if (/\bnext week\b/.test(text)) {
    const monday = addDays(startOfWeek(now), 7);
    return {
      ...windowOf(monday, endOfDay(addDays(monday, 6)), 'next week'),
      ambiguous: false,
    };
  }
  if (/\bthis week\b/.test(text)) {
    const monday = startOfWeek(now);
    return windowOf(monday, endOfDay(addDays(monday, 6)), 'this week');
  }
  if (/\bweekend\b/.test(text)) {
    const saturday = addDays(startOfWeek(now), 5);
    return {
      ...windowOf(saturday, endOfDay(addDays(saturday, 1)), 'this weekend'),
      ambiguous: true,
      clarify: 'Do you mean this weekend or next weekend?',
    };
  }
  if (/\bnext month\b/.test(text)) {
    const first = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const last = new Date(now.getFullYear(), now.getMonth() + 2, 0);
    return windowOf(startOfDay(first), endOfDay(last), 'next month');
  }
  if (/\bthis month\b/.test(text)) {
    const first = new Date(now.getFullYear(), now.getMonth(), 1);
    const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
    return windowOf(startOfDay(first), endOfDay(last), 'this month');
  }

  // "December" / "in December" — the next December, this year or next.
  const monthMatch = MONTHS.find((month) => new RegExp(`\\b${month}\\b`).test(text));
  if (monthMatch) {
    const index = MONTHS.indexOf(monthMatch);
    const yearMatch = text.match(new RegExp(`${monthMatch}\\s+(\\d{4})`));
    let year = yearMatch ? Number(yearMatch[1]) : now.getFullYear();
    if (!yearMatch && index < now.getMonth()) year += 1;
    const first = new Date(year, index, 1);
    const last = new Date(year, index + 1, 0);
    const label = `${monthMatch[0].toUpperCase()}${monthMatch.slice(1)}${yearMatch ? ` ${year}` : ''}`;
    return windowOf(startOfDay(first), endOfDay(last), label);
  }

  // An explicit ISO-ish date: 2026-12-25 or 25/12/2026 or 12/25/2026 is ambiguous,
  // so only the unambiguous forms are accepted.
  const iso = text.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) {
    const date = new Date(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    return windowOf(startOfDay(date), endOfDay(date), iso[0], true);
  }

  return null;
}

/** "Tue 16 Dec, 10:00–10:30" in the local zone, for a labelled answer. */
export function describeSlot(startIso: string, endIso: string, allDay: boolean): string {
  const start = new Date(startIso);
  const end = new Date(endIso);
  const day = start.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  if (allDay) return `${day} · all day`;
  const time = (date: Date) => date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${day} · ${time(start)}–${time(end)}`;
}

/** The local zone name the app is showing times in. */
export function localZoneLabel(now = new Date()): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time';
  const offsetMinutes = -now.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? '+' : '-';
  const hours = Math.floor(Math.abs(offsetMinutes) / 60);
  const minutes = Math.abs(offsetMinutes) % 60;
  return `${zone} (UTC${sign}${hours}${minutes ? `:${String(minutes).padStart(2, '0')}` : ''})`;
}
