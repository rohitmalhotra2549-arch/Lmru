/**
 * Smart reminder parsing — a modular, deterministic local parser.
 *
 * It understands the date/time phrases people actually type ("tomorrow at
 * 10 AM", "on December 13", "every month", "next Monday", "in 3 days") and is
 * deliberately honest about what it cannot resolve:
 *
 *   • no date in the text      → status `needs_date` (offers choices)
 *   • no time in the text      → status `needs_time` (offers choices)
 *   • "at 10" with no am/pm    → status `needs_meridiem` (asks AM or PM)
 *
 * It never silently invents a date or a time. The result is a draft the UI shows
 * for confirmation before anything is saved.
 *
 * The module is self-contained and synchronous so a future AI/LLM extractor can
 * replace `parseReminderText` behind the same result type.
 */

import type { ReminderCategory, ReminderFrequency, ReminderPriority } from '../types';

export interface SmartChoice {
  id: string;
  label: string;
  /** Present when the choice fully resolves the missing field. */
  iso?: string;
}

export interface SmartDraft {
  title: string;
  /** May be a best-effort date even when the status asks for clarification. */
  dueAt: string;
  /** True when the text actually contained a time (not a guessed one). */
  hasTime: boolean;
  /** True when the text actually contained a date. */
  hasDate: boolean;
  frequency: ReminderFrequency;
  repeatEveryDays?: number;
  priority: ReminderPriority;
  category: ReminderCategory;
  /** Human-readable list of the phrases the parser used. */
  matched: string[];
}

export type SmartStatus =
  | 'ready'
  | 'needs_date'
  | 'needs_time'
  | 'needs_meridiem'
  | 'unparseable';

export interface SmartParseResult {
  status: SmartStatus;
  draft: SmartDraft | null;
  question?: string;
  choices: SmartChoice[];
  /** Things worth showing next to the draft ("Read '13/12' as day/month"). */
  notes: string[];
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

const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

const MONTH_RE = MONTHS.map((m) => m.slice(0, 3)).join('|');
const WEEKDAY_RE = WEEKDAYS.map((d) => d.slice(0, 3)).join('|');

function startOfDay(d: Date): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function at(y: number, m: number, d: number, h: number, min: number): Date {
  return new Date(y, m, d, h, min, 0, 0);
}

/** Next occurrence of a weekday; `allowToday` keeps today when it matches. */
function nextWeekday(from: Date, index: number, allowToday: boolean): Date {
  const base = startOfDay(from);
  let delta = (index - base.getDay() + 7) % 7;
  if (delta === 0 && !allowToday) delta = 7;
  const next = new Date(base);
  next.setDate(next.getDate() + delta);
  return next;
}

function monthIndex(token: string): number {
  const t = token.toLowerCase();
  if (t.length <= 3) return MONTHS.findIndex((m) => m.startsWith(t));
  return MONTHS.indexOf(t);
}

function weekdayIndex(token: string): number {
  const t = token.toLowerCase();
  return WEEKDAYS.findIndex((d) => d.startsWith(t.slice(0, 3)));
}

function capitalize(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/* ---------------- category / priority inference ---------------- */

const CATEGORY_HINTS: { id: ReminderCategory; words: RegExp }[] = [
  { id: 'bills', words: /\b(bill|pay|payment|rent|electricity|water|gas|recharge|emi|insurance|tax|invoice|due)\b/ },
  { id: 'health', words: /\b(doctor|dentist|hospital|clinic|appointment|medicine|tablet|check-?up|vaccine|physio)\b/ },
  { id: 'travel', words: /\b(flight|train|bus|hotel|booking|ticket|airport|visa|trip|travel|check-?in)\b/ },
  { id: 'shopping', words: /\b(buy|order|cart|grocery|groceries|shopping|amazon|delivery|refill)\b/ },
  { id: 'followups', words: /\b(call|email|follow\s?up|client|reply|ping|message|remind\s+him|remind\s+her)\b/ },
  { id: 'dates', words: /\b(birthday|anniversary|wedding|ceremony|function|festival|diwali|holi)\b/ },
  { id: 'work', words: /\b(meeting|report|office|deadline|presentation|standup|client|timesheet|review|submit)\b/ },
  { id: 'personal', words: /\b(home|family|mom|dad|parents|friend|plants|fitness|gym)\b/ },
];

function inferCategory(text: string): ReminderCategory {
  const t = text.toLowerCase();
  for (const hint of CATEGORY_HINTS) if (hint.words.test(t)) return hint.id;
  return 'other';
}

function inferPriority(text: string): ReminderPriority {
  const t = text.toLowerCase();
  if (/\b(urgent|asap|immediately|right away|emergency|critical)\b/.test(t)) return 'urgent';
  if (/\b(important|don'?t forget|must|priority)\b/.test(t)) return 'high';
  if (/\b(someday|whenever|no rush|low priority)\b/.test(t)) return 'low';
  return 'medium';
}

/* ---------------- the parser ---------------- */

export function parseReminderText(input: string, now = new Date()): SmartParseResult {
  const raw = input.trim();
  const empty: SmartParseResult = {
    status: 'unparseable',
    draft: null,
    question: 'Type what you want to be reminded about, with a date or time.',
    choices: [],
    notes: [],
  };
  if (!raw) return empty;

  const text = raw.replace(/\s+/g, ' ');
  const lower = text.toLowerCase();
  const matched: string[] = [];
  const notes: string[] = [];

  /* --- repeat --- */
  let frequency: ReminderFrequency = 'once';
  let repeatEveryDays: number | undefined;

  const everyDays = lower.match(/every\s+(\d{1,3})\s+days?\b/);
  if (everyDays) {
    frequency = 'custom';
    repeatEveryDays = Math.max(1, Number(everyDays[1]));
    matched.push(everyDays[0]);
  } else if (/\b(every day|daily|each day|every morning)\b/.test(lower)) {
    frequency = 'daily';
    matched.push('every day');
  } else if (/\b(every week|weekly|each week)\b/.test(lower)) {
    frequency = 'weekly';
    matched.push('every week');
  } else if (/\b(every month|monthly|each month)\b/.test(lower)) {
    frequency = 'monthly';
    matched.push('every month');
  } else if (/\b(every year|yearly|annually|each year)\b/.test(lower)) {
    frequency = 'yearly';
    matched.push('every year');
  }

  /* --- date --- */
  let date: Date | null = null;
  let hasDate = false;

  const setDate = (d: Date, phrase: string) => {
    if (date) return;
    date = startOfDay(d);
    hasDate = true;
    matched.push(phrase);
  };

  if (/\bday after tomorrow\b/.test(lower)) {
    const d = startOfDay(now);
    d.setDate(d.getDate() + 2);
    setDate(d, 'day after tomorrow');
  }
  if (/\btomorrow\b/.test(lower)) {
    const d = startOfDay(now);
    d.setDate(d.getDate() + 1);
    setDate(d, 'tomorrow');
  }
  if (!hasDate && /\b(today|tonight|this evening|this afternoon|this morning)\b/.test(lower)) {
    const phrase = lower.match(/\b(today|tonight|this evening|this afternoon|this morning)\b/)![0];
    setDate(startOfDay(now), phrase);
  }
  if (!hasDate) {
    const inDays = lower.match(/\bin\s+(\d{1,2})\s+(day|week)s?\b/);
    if (inDays) {
      const amount = Number(inDays[1]) * (inDays[2] === 'week' ? 7 : 1);
      const d = startOfDay(now);
      d.setDate(d.getDate() + amount);
      setDate(d, inDays[0]);
    }
  }
  if (!hasDate && /\bnext week\b/.test(lower)) {
    const d = startOfDay(now);
    d.setDate(d.getDate() + 7);
    setDate(d, 'next week');
  }
  if (!hasDate) {
    const nextW = lower.match(new RegExp(`\\b(next|this|coming)\\s+(${WEEKDAY_RE})[a-z]*\\b`));
    const bare = lower.match(new RegExp(`\\b(${WEEKDAY_RE})[a-z]*\\b`));
    if (nextW) {
      setDate(nextWeekday(now, weekdayIndex(nextW[2]), false), nextW[0]);
    } else if (bare) {
      // A bare weekday means the coming one; today counts if it matches.
      setDate(nextWeekday(now, weekdayIndex(bare[1]), true), bare[0]);
    }
  }
  if (!hasDate) {
    const monthDay = lower.match(
      new RegExp(`\\b(on\\s+)?(${MONTH_RE})[a-z]*\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s*(\\d{4}))?`),
    );
    if (monthDay) {
      const m = monthIndex(monthDay[2]);
      const day = Number(monthDay[3]);
      const year = monthDay[4] ? Number(monthDay[4]) : now.getFullYear();
      if (m >= 0 && day >= 1 && day <= 31) {
        let candidate = at(year, m, day, 0, 0);
        if (!monthDay[4] && candidate.getTime() < startOfDay(now).getTime()) {
          candidate = at(year + 1, m, day, 0, 0);
        }
        setDate(candidate, monthDay[0]);
      }
    }
  }
  if (!hasDate) {
    const dayMonth = lower.match(
      new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_RE})[a-z]*(?:,?\\s*(\\d{4}))?`),
    );
    if (dayMonth) {
      const m = monthIndex(dayMonth[2]);
      const day = Number(dayMonth[1]);
      const year = dayMonth[3] ? Number(dayMonth[3]) : now.getFullYear();
      if (m >= 0 && day >= 1 && day <= 31) {
        let candidate = at(year, m, day, 0, 0);
        if (!dayMonth[3] && candidate.getTime() < startOfDay(now).getTime()) {
          candidate = at(year + 1, m, day, 0, 0);
        }
        setDate(candidate, dayMonth[0]);
      }
    }
  }
  if (!hasDate) {
    const numeric = lower.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/);
    if (numeric) {
      const a = Number(numeric[1]);
      const b = Number(numeric[2]);
      let day = a;
      let month = b;
      if (a > 12 && b <= 12) {
        day = a;
        month = b;
      } else if (b > 12 && a <= 12) {
        day = b;
        month = a;
      }
      const year = numeric[3]
        ? Number(numeric[3].length === 2 ? `20${numeric[3]}` : numeric[3])
        : now.getFullYear();
      if (day >= 1 && day <= 31 && month >= 1 && month <= 12) {
        let candidate = at(year, month - 1, day, 0, 0);
        if (!numeric[3] && candidate.getTime() < startOfDay(now).getTime()) {
          candidate = at(year + 1, month - 1, day, 0, 0);
        }
        setDate(candidate, numeric[0]);
        notes.push(`Read “${numeric[0]}” as day/month.`);
      }
    }
  }
  if (!hasDate) {
    const ordinal = lower.match(/\bon\s+the\s+(\d{1,2})(?:st|nd|rd|th)?\b/);
    if (ordinal) {
      const day = Number(ordinal[1]);
      if (day >= 1 && day <= 31) {
        let candidate = at(now.getFullYear(), now.getMonth(), day, 0, 0);
        if (candidate.getTime() < startOfDay(now).getTime()) {
          candidate = at(now.getFullYear(), now.getMonth() + 1, day, 0, 0);
        }
        setDate(candidate, ordinal[0]);
      }
    }
  }

  /* --- time --- */
  let hour: number | null = null;
  let minute = 0;
  let needsMeridiem = false;
  let ambiguousTimePhrase = '';

  const meridiem = lower.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
  if (meridiem) {
    hour = Number(meridiem[1]) % 12;
    minute = meridiem[2] ? Number(meridiem[2]) : 0;
    if (meridiem[3] === 'pm') hour += 12;
    matched.push(meridiem[0]);
  } else if (/\bnoon\b/.test(lower)) {
    hour = 12;
    matched.push('noon');
  } else if (/\bmidnight\b/.test(lower)) {
    hour = 0;
    matched.push('midnight');
  } else if (/\btonight\b/.test(lower)) {
    hour = 20;
    ambiguousTimePhrase = 'tonight';
  } else if (/\b(this\s+)?evening\b/.test(lower)) {
    hour = 19;
    ambiguousTimePhrase = 'evening';
  } else if (/\b(this\s+)?afternoon\b/.test(lower)) {
    hour = 15;
    ambiguousTimePhrase = 'afternoon';
  } else if (/\b(this\s+)?morning\b/.test(lower)) {
    hour = 9;
    ambiguousTimePhrase = 'morning';
  } else {
    const bare = lower.match(/\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\b(?!\s*(?:st|nd|rd|th|days?|weeks?|months?|years?|\/|-))/);
    if (bare) {
      const h = Number(bare[1]);
      const m = bare[2] ? Number(bare[2]) : 0;
      if (m >= 0 && m < 60 && h >= 0 && h <= 23) {
        // "at 10" without am/pm is genuinely ambiguous.
        if (h >= 1 && h <= 12) {
          needsMeridiem = true;
          ambiguousTimePhrase = bare[0].trim();
        }
        hour = h;
        minute = m;
      }
    }
  }

  const hasTime = hour !== null && !ambiguousTimePhrase;

  /* --- title --- */
  let titleSource = text;
  titleSource = titleSource.replace(
    /^(?:please\s+)?(?:remind\s+me|remind|set\s+(?:a\s+)?reminder|add\s+(?:a\s+)?reminder)(?:\s+to)?\s*/i,
    '',
  );
  const toSplit = titleSource.match(/^(.*?)\bto\b\s+(.+)$/i);
  if (toSplit && toSplit[1].trim().length > 0) {
    // "tomorrow at 10 AM to call the electrician" → keep the part after "to".
    titleSource = toSplit[2];
  } else if (toSplit && toSplit[1].trim().length === 0) {
    titleSource = toSplit[2];
  }

  const stripPhrases = [
    /every\s+\d{1,3}\s+days?/i,
    /\b(every day|daily|each day|every week|weekly|each week|every month|monthly|each month|every year|yearly|annually|each year)\b/i,
    /\bday after tomorrow\b/i,
    /\btomorrow\b/i,
    /\b(today|tonight|this evening|this afternoon|this morning)\b/i,
    /\bin\s+\d{1,2}\s+(day|week)s?\b/i,
    /\bnext week\b/i,
    new RegExp(`\\b(next|this|coming)\\s+(${WEEKDAY_RE})[a-z]*\\b`, 'i'),
    new RegExp(`\\b(${WEEKDAY_RE})[a-z]*\\b`, 'i'),
    new RegExp(`\\b(on\\s+)?(${MONTH_RE})[a-z]*\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s*\\d{4})?`, 'i'),
    new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_RE})[a-z]*(?:,?\\s*\\d{4})?`, 'i'),
    /\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b/,
    /\bon\s+the\s+\d{1,2}(?:st|nd|rd|th)?\b/i,
    /\b(at\s+)?\d{1,2}(?::\d{2})?\s*(am|pm)\b/i,
    /\bnoon\b/i,
    /\bmidnight\b/i,
    /(?:^|\s)(?:at\s+)?\d{1,2}(?::\d{2})?(?=\s|$)/,
  ];
  for (const re of stripPhrases) titleSource = titleSource.replace(re, ' ');
  titleSource = titleSource
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.;:–-]+|[\s,.;:–-]+$/g, '')
    .replace(/\b(at|on|by|in)\s*$/i, '')
    .trim();

  const fallback = text.replace(/\s+/g, ' ').replace(/[.,;]+$/, '').trim();
  const title = capitalize(titleSource || fallback);

  if (!title) {
    return {
      status: 'unparseable',
      draft: null,
      question: 'I could not find what to remind you about. Try “Remind me tomorrow at 10 AM to call the electrician.”',
      choices: [],
      notes,
    };
  }

  /* --- assemble --- */
  const baseDate = date ?? startOfDay(now);
  const dueHour = hour ?? 9;
  const dueAt = at(
    baseDate.getFullYear(),
    baseDate.getMonth(),
    baseDate.getDate(),
    dueHour,
    minute,
  ).toISOString();

  const draft: SmartDraft = {
    title,
    dueAt,
    hasTime,
    hasDate,
    frequency,
    repeatEveryDays,
    priority: inferPriority(text),
    category: inferCategory(text),
    matched,
  };

  if (!hasDate && !hasTime) {
    return {
      status: 'needs_date',
      draft,
      question: 'When should I remind you?',
      choices: [
        { id: 'today', label: 'Today', iso: at(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0).toISOString() },
        {
          id: 'tomorrow',
          label: 'Tomorrow',
          iso: at(now.getFullYear(), now.getMonth(), now.getDate() + 1, 9, 0).toISOString(),
        },
        {
          id: 'nextweek',
          label: 'Next week',
          iso: at(now.getFullYear(), now.getMonth(), now.getDate() + 7, 9, 0).toISOString(),
        },
        { id: 'pick', label: 'Pick a date' },
      ],
      notes,
    };
  }

  if (!hasDate) {
    return {
      status: 'needs_date',
      draft,
      question: 'Which day did you mean?',
      choices: [
        {
          id: 'today',
          label: 'Today',
          iso: at(now.getFullYear(), now.getMonth(), now.getDate(), dueHour, minute).toISOString(),
        },
        {
          id: 'tomorrow',
          label: 'Tomorrow',
          iso: at(now.getFullYear(), now.getMonth(), now.getDate() + 1, dueHour, minute).toISOString(),
        },
        {
          id: 'nextweek',
          label: 'Next week',
          iso: at(now.getFullYear(), now.getMonth(), now.getDate() + 7, dueHour, minute).toISOString(),
        },
        { id: 'pick', label: 'Pick a date' },
      ],
      notes,
    };
  }

  if (needsMeridiem) {
    const h = hour ?? 9;
    return {
      status: 'needs_meridiem',
      draft,
      question: `Did you mean ${h} AM or ${h} PM?`,
      choices: [
        {
          id: 'am',
          label: `${h} AM`,
          iso: at(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), h % 12, minute).toISOString(),
        },
        {
          id: 'pm',
          label: `${h} PM`,
          iso: at(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), (h % 12) + 12, minute).toISOString(),
        },
      ],
      notes: [`“${ambiguousTimePhrase}” has no AM/PM — I won't guess.`],
    };
  }

  if (!hasTime) {
    return {
      status: 'needs_time',
      draft,
      question: 'What time should I remind you?',
      choices: [
        {
          id: '9am',
          label: '9:00 AM',
          iso: at(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), 9, 0).toISOString(),
        },
        {
          id: '12pm',
          label: '12:00 PM',
          iso: at(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), 12, 0).toISOString(),
        },
        {
          id: '6pm',
          label: '6:00 PM',
          iso: at(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), 18, 0).toISOString(),
        },
        { id: 'pick', label: 'Pick a time' },
      ],
      notes,
    };
  }

  return { status: 'ready', draft, choices: [], notes };
}
