/**
 * When a commitment is due — resolving the words people actually write.
 *
 * The hard part of this file is not the parsing, it is the **anchor**. "Tomorrow"
 * in a note written on 3 December means 4 December, not tomorrow relative to
 * whoever is reading the library in March. So:
 *
 *   · every phrase is resolved against the record's own timestamp;
 *   · a record with no timestamp yields `unresolved`, never a guess;
 *   · a phrase that names a day but no year keeps `yearInferred` and asks for
 *     confirmation instead of quietly picking this year;
 *   · a phrase that names no day ("next week", "soon", "before the next
 *     meeting") is `ambiguous` or `unresolved` and is shown for the user to
 *     pin down.
 *
 * The expression itself is always preserved verbatim, because the user has to
 * be able to see what the record said.
 *
 * Parsing of the common English forms is delegated to `lib/smartReminder.ts` —
 * the parser the reminder composer already uses — so there is exactly one
 * implementation of "next Monday" in the codebase.
 */

import { parseReminderText } from '../../lib/smartReminder';

export type WhenCertainty = 'exact' | 'relative' | 'ambiguous' | 'unresolved';

export interface WhenResult {
  /** The words from the record, exactly as written. */
  phrase: string;
  /** Calendar day, `YYYY-MM-DD`, or null when it could not be established. */
  iso: string | null;
  /** Full ISO timestamp when the record also named a time. */
  atIso: string | null;
  hasTime: boolean;
  /** True when the date carries no time, so it is a whole-day obligation. */
  allDay: boolean;
  certainty: WhenCertainty;
  confidence: number;
  /** The year was not written and had to be assumed. */
  yearInferred: boolean;
  /** Show it as a proposal, do not treat it as settled. */
  needsConfirmation: boolean;
  /** Resolved against a record date that is already behind us. */
  inPast: boolean;
  /** What the phrase was resolved against (the record's own timestamp). */
  anchorIso: string | null;
  note: string;
}

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  a: 1,
  an: 1,
  couple: 2,
  few: 3,
};

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WEEKDAY_RE = WEEKDAYS.map((day) => day.slice(0, 3)).join('|');
function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function dayIso(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

/**
 * Candidate date phrases, most specific first. Each entry is a probe, not a
 * guarantee: the phrase is only used when it really is in the text.
 */
const PHRASE_PROBES: RegExp[] = [
  /\b(?:day after tomorrow)\b/i,
  /\b(?:end of (?:this |the |next )?month|month[- ]end)\b/i,
  /\b(?:this|next|coming) weekend\b/i,
  /\b(?:before the next meeting|after the (?:next )?meeting|next meeting)\b/i,
  /\b(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a|an|couple of|few)\s+(?:day|week|month)s?\s+from\s+(?:today|now)\b/i,
  /\b(?:in\s+)?(?:\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:day|week)s?\b/i,
  /\b(?:next|this|coming)\s+(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/i,
  /\b(?:tomorrow|tonight|today|yesterday)\b/i,
  /\b(?:before|by|until|on|this|next)\s+(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/i,
  /\b(?:before|by|until)\s+(?:the\s+)?(?:end of (?:the|this) month|month[- ]end)\b/i,
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${WEEKDAY_RE}|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\b`, 'i'),
  new RegExp(`\\b(?:${WEEKDAY_RE}|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\s+\\d{1,2}(?:st|nd|rd|th)?\\b`, 'i'),
  /\b\d{4}-\d{2}-\d{2}\b/,
  /\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b/,
  /\b(?:next|this|coming)\s+(?:week|month|year)\b/i,
  /\b(?:soon|someday|one day|at some point|whenever)\b/i,
  /\b(?:before|by|until)\s+\w+/i,
];

/** Every date-ish phrase in a piece of text, in the order written. */
export function findWhenPhrases(text: string): string[] {
  const found: { phrase: string; index: number }[] = [];
  for (const probe of PHRASE_PROBES) {
    const match = probe.exec(text);
    if (!match) continue;
    const phrase = match[0].trim();
    if (phrase.length < 3) continue;
    // "before I forget" and "by the way" are not dates.
    if (/^(before|by|until)\s+(i|the way|then|now)\b/i.test(phrase)) continue;
    if (found.some((entry) => entry.phrase.toLowerCase() === phrase.toLowerCase())) continue;
    found.push({ phrase, index: match.index });
  }
  return found.sort((a, b) => a.index - b.index).map((entry) => entry.phrase);
}

interface ExtraResolution {
  iso: string | null;
  atIso: string | null;
  certainty: WhenCertainty;
  confidence: number;
  needsConfirmation: boolean;
  hasTime: boolean;
  note: string;
}

/** Phrases `smartReminder` does not know, resolved here against the anchor. */
function resolveExtra(phrase: string, anchor: Date): ExtraResolution | null {
  const text = phrase.toLowerCase();

  if (/^day after tomorrow$/.test(text)) {
    return {
      iso: dayIso(addDays(anchor, 2)),
      atIso: null,
      certainty: 'relative',
      confidence: 0.95,
      needsConfirmation: false,
      hasTime: false,
      note: 'two days after the record was written',
    };
  }

  const endOfMonth = /^end of (?:this |the )?month$|^month[- ]end$/.test(text);
  if (endOfMonth) {
    const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
    return {
      iso: dayIso(last),
      atIso: null,
      certainty: 'relative',
      confidence: 0.8,
      needsConfirmation: false,
      hasTime: false,
      note: 'last day of the month the record was written in',
    };
  }
  if (/^end of (?:next|the next) month$/.test(text)) {
    const last = new Date(anchor.getFullYear(), anchor.getMonth() + 2, 0);
    return {
      iso: dayIso(last),
      atIso: null,
      certainty: 'relative',
      confidence: 0.8,
      needsConfirmation: false,
      hasTime: false,
      note: 'last day of the following month',
    };
  }

  if (/^(this|next|coming) weekend$/.test(text)) {
    // Saturday of the current week; the record may have meant Sunday, so it is
    // offered for confirmation rather than fixed.
    const day = anchor.getDay();
    const toSaturday = (6 - day + 7) % 7;
    const saturday = addDays(startOfDay(anchor), toSaturday);
    return {
      iso: dayIso(saturday),
      atIso: null,
      certainty: 'ambiguous',
      confidence: 0.5,
      needsConfirmation: true,
      hasTime: false,
      note: 'the weekend has two days — this proposes Saturday',
    };
  }

  if (/meeting/.test(text)) {
    return {
      iso: null,
      atIso: null,
      certainty: 'unresolved',
      confidence: 0.2,
      needsConfirmation: true,
      hasTime: false,
      note: 'it refers to an event, and I cannot date an event I have not been given',
    };
  }

  const fromToday = text.match(
    /^(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a|an|couple of|few)\s+(day|week|month)s?\s+from\s+(today|now)$/,
  );
  if (fromToday) {
    const amount = WORD_NUMBERS[fromToday[1]] ?? Number(fromToday[1]);
    if (Number.isFinite(amount)) {
      if (fromToday[2] === 'month') {
        const target = new Date(anchor.getFullYear(), anchor.getMonth() + amount, anchor.getDate());
        return {
          iso: dayIso(target),
          atIso: null,
          certainty: 'relative',
          confidence: 0.85,
          needsConfirmation: false,
          hasTime: false,
          note: `${amount} month${amount === 1 ? '' : 's'} after the record was written`,
        };
      }
      const days = fromToday[2] === 'week' ? amount * 7 : amount;
      return {
        iso: dayIso(addDays(anchor, days)),
        atIso: null,
        certainty: 'relative',
        confidence: 0.9,
        needsConfirmation: false,
        hasTime: false,
        note: `${days} day${days === 1 ? '' : 's'} after the record was written`,
      };
    }
  }

  const inDays = text.match(
    /^(?:in\s+)?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+(day|week)s?$/,
  );
  if (inDays) {
    const amount = WORD_NUMBERS[inDays[1]] ?? Number(inDays[1]);
    const days = inDays[2] === 'week' ? amount * 7 : amount;
    return {
      iso: dayIso(addDays(anchor, days)),
      atIso: null,
      certainty: 'relative',
      confidence: 0.9,
      needsConfirmation: false,
      hasTime: false,
      note: `${days} day${days === 1 ? '' : 's'} after the record was written`,
    };
  }

  if (/^(soon|someday|one day|at some point|whenever)$/.test(text)) {
    return {
      iso: null,
      atIso: null,
      certainty: 'unresolved',
      confidence: 0.1,
      needsConfirmation: true,
      hasTime: false,
      note: 'no date is written, so there is nothing to schedule',
    } as ExtraResolution;
  }

  return null;
}

const UNRESOLVED_NO_ANCHOR = (phrase: string): WhenResult => ({
  phrase,
  iso: null,
  atIso: null,
  hasTime: false,
  allDay: true,
  certainty: 'unresolved',
  confidence: 0.1,
  yearInferred: false,
  needsConfirmation: true,
  inPast: false,
  anchorIso: null,
  note:
    'the record has no date of its own, so “' +
    phrase +
    '” cannot be put on the calendar without asking',
});

/**
 * Resolve one phrase against one anchor.
 *
 * `anchor` must be the moment the record was written (or the event date when
 * that is what the phrase refers to). Pass `null` when the record has no
 * timestamp: the result is then explicitly unresolved.
 */
export function resolveWhen(phrase: string, anchor: Date | null, now = new Date()): WhenResult {
  const trimmed = phrase.trim();
  if (!trimmed) return UNRESOLVED_NO_ANCHOR('(no date phrase)');
  if (!anchor || Number.isNaN(anchor.getTime())) return UNRESOLVED_NO_ANCHOR(trimmed);

  const extra = resolveExtra(trimmed, anchor);
  if (extra) {
    const inPast = Boolean(extra.iso && extra.iso < dayIso(now));
    return {
      phrase: trimmed,
      iso: extra.iso,
      atIso: extra.atIso,
      hasTime: extra.hasTime,
      allDay: !extra.hasTime,
      certainty: extra.certainty,
      confidence: extra.confidence,
      yearInferred: false,
      needsConfirmation: extra.needsConfirmation,
      inPast,
      anchorIso: anchor.toISOString(),
      note: extra.note,
    };
  }

  const parsed = parseReminderText(trimmed, anchor);
  if (!parsed.draft || parsed.status === 'unparseable') {
    return {
      phrase: trimmed,
      iso: null,
      atIso: null,
      hasTime: false,
      allDay: true,
      certainty: 'unresolved',
      confidence: 0.15,
      yearInferred: false,
      needsConfirmation: true,
      inPast: false,
      anchorIso: anchor.toISOString(),
      note: 'this is not a date I recognise, so it is left for you to set',
    };
  }

  const draft = parsed.draft;
  const iso = draft.hasDate ? dayIso(new Date(draft.dueAt)) : null;
  const hasTime = draft.hasTime;
  const absolute = new RegExp(
    `\\b(?:${WEEKDAY_RE}|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\b|\\d{1,2}[/-]\\d{1,2}|\\d{4}-\\d{2}-\\d{2}`,
    'i',
  ).test(trimmed);
  const yearWritten = /\b(?:19|20)\d{2}\b/.test(trimmed) || /\d{1,2}[/-]\d{1,2}[/-]\d{2,4}/.test(trimmed);
  const yearInferred = Boolean(iso) && /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.test(trimmed) && !yearWritten;

  // "next week" and "next month" pick a week or a month, not a day: they are
  // resolved to the first day of that span and shown as ambiguous.
  const coarseSpan = /\b(next|this|coming)\s+(week|month|year)\b/i.test(trimmed);
  const certainty: WhenCertainty = !iso
    ? 'unresolved'
    : coarseSpan
      ? 'ambiguous'
      : parsed.status === 'needs_meridiem' || parsed.status === 'needs_time'
        ? 'relative'
        : absolute
          ? 'exact'
          : 'relative';

  const needsConfirmation =
    certainty === 'unresolved' || certainty === 'ambiguous' || yearInferred || parsed.status === 'needs_meridiem';

  const notes: string[] = [];
  if (yearInferred) notes.push('the year was not written, so this is read as the current one');
  if (parsed.status === 'needs_meridiem') notes.push('the time could be morning or evening');
  if (!hasTime) notes.push('no time is given, so it is treated as a whole day');
  if (coarseSpan) notes.push('this names a week or a month rather than a day');

  const inPast = Boolean(iso && iso < dayIso(now));

  return {
    phrase: trimmed,
    iso,
    atIso: hasTime ? draft.dueAt : null,
    hasTime,
    allDay: !hasTime,
    certainty,
    confidence:
      certainty === 'exact' ? (yearInferred ? 0.7 : 0.95) : certainty === 'relative' ? 0.8 : certainty === 'ambiguous' ? 0.5 : 0.15,
    yearInferred,
    needsConfirmation,
    inPast,
    anchorIso: anchor.toISOString(),
    note: notes.join('; ') || 'read from the record',
  };
}

/** Resolve the first date phrase in a piece of text. */
export function resolveFirstWhen(text: string, anchor: Date | null, now = new Date()): WhenResult | null {
  const [phrase] = findWhenPhrases(text);
  if (!phrase) return null;
  return resolveWhen(phrase, anchor, now);
}
