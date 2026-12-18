/**
 * Layer 1 — question understanding (rule-based).
 *
 * Turns a question into an inspectable structure: what kind of question it is,
 * which words matter, which time window and category it implies, whether it
 * points back at the previous answer, and how the user wants the answer shaped.
 *
 * There is no model here. That is deliberate: the assistant must be able to say
 * *why* it answered the way it did, and every claim it makes has to come from a
 * stored record.
 */

import type {
  AnswerMode,
  QuestionKind,
  QuestionReference,
  TimeWindow,
  UnderstoodQuestion,
} from '../../types';
import { CATEGORIES } from '../../lib/categories';

const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'am', 'do', 'does', 'did',
  'what', 'when', 'where', 'who', 'whom', 'whose', 'why', 'how', 'which', 'that', 'this',
  'these', 'those', 'my', 'me', 'i', 'mine', 'it', 'its', 'to', 'of', 'for', 'in', 'on',
  'at', 'by', 'with', 'from', 'about', 'and', 'or', 'but', 'if', 'can', 'could', 'should',
  'would', 'please', 'tell', 'show', 'find', 'give', 'list', 'anything', 'something',
  'there', 'have', 'has', 'had', 'any', 'all', 'again', 'also', 'just', 'now', 'saved',
  'save', 'remember', 'remembered', 'know', 'need', 'want', 'did i', 'last', 'up', 'out',
  'everything', 'connected', 'related', 'linked', 'still', 'more', 'most', 'much',
  // Time words are handled by the window detector, so they must not also become
  // search terms — "last week" should not match a memory because it says "week".
  'week', 'weeks', 'month', 'months', 'year', 'years', 'today', 'yesterday', 'tomorrow',
  'recently', 'lately', 'past', 'few', 'days', 'day', 'time',
]);

/** Words that mean "the thing we were just talking about". */
const REFERENTS: { term: string; wants: QuestionReference['wants'] }[] = [
  { term: 'this project', wants: 'project' },
  { term: 'that project', wants: 'project' },
  { term: 'the project', wants: 'project' },
  { term: 'this app', wants: 'project' },
  { term: 'that app', wants: 'project' },
  { term: 'this person', wants: 'person' },
  { term: 'that person', wants: 'person' },
  { term: 'this topic', wants: 'any' },
  { term: 'that topic', wants: 'any' },
  { term: 'this subject', wants: 'any' },
  { term: 'that subject', wants: 'any' },
  { term: 'them', wants: 'any' },
  { term: 'those', wants: 'any' },
  { term: 'it', wants: 'any' },
  { term: 'this', wants: 'any' },
  { term: 'that', wants: 'any' },
];

const FOLLOW_UP_START = /^(and|also|what about|how about|when is it|when's it|where is it|what else|more|then)\b/;

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7,
  august: 8, september: 9, october: 10, november: 11, december: 12,
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9,
  oct: 10, nov: 11, dec: 12,
};

/**
 * A literal date in the question.
 *
 * Kept literal on purpose: "15 December" means the 15th of December in the
 * current year, exactly as written. Nothing is inferred, and a record is only
 * matched when its own stored date is that same day.
 */
function detectExplicitDate(q: string): { iso: string; label: string } | null {
  const year = new Date().getFullYear();
  const dayFirst = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3,9})\b/.exec(q);
  const monthFirst = /\b([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?\b/.exec(q);

  const build = (dayText: string, monthText: string, label: string) => {
    const month = MONTHS[monthText];
    const day = Number(dayText);
    if (!month || day < 1 || day > 31) return null;
    const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return { iso, label };
  };

  if (dayFirst && MONTHS[dayFirst[2]]) {
    return build(dayFirst[1], dayFirst[2], dayFirst[0]);
  }
  if (monthFirst && MONTHS[monthFirst[1]]) {
    return build(monthFirst[2], monthFirst[1], monthFirst[0]);
  }
  return null;
}

/** Category words that imply a shelf without naming it. */
const CATEGORY_ALIASES: Record<string, string> = {
  bill: 'purchases',
  bills: 'purchases',
  receipt: 'purchases',
  receipts: 'purchases',
  invoice: 'purchases',
  purchase: 'purchases',
  purchases: 'purchases',
  warranty: 'purchases',
  photo: 'photos',
  photos: 'photos',
  screenshot: 'photos',
  screenshots: 'photos',
  document: 'documents',
  documents: 'documents',
  pdf: 'documents',
  voice: 'audio',
  video: 'videos',
  videos: 'videos',
  contact: 'people',
  contacts: 'people',
  birthday: 'dates',
  booking: 'travel',
  bookings: 'travel',
  trip: 'travel',
  flight: 'travel',
  hotel: 'travel',
  work: 'work',
  project: 'work',
};

function normalise(question: string): string {
  return question
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(question: string): string[] {
  return normalise(question)
    .replace(/[^a-z0-9\s'-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^[-']+|[-']+$/g, ''))
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

function detectTimeWindow(q: string): TimeWindow {
  if (/\byesterday\b/.test(q)) return 'yesterday';
  if (/\b(today|tonight|this morning|this afternoon|this evening)\b/.test(q)) return 'today';
  if (/\b(this week|last week|past week|recently|lately|few days)\b/.test(q)) return 'week';
  if (/\b(this month|last month|past month)\b/.test(q)) return 'month';
  if (/\b(this year|last year|past year)\b/.test(q)) return 'year';
  return null;
}

function detectCategories(q: string): string[] {
  const hits = new Set<string>();
  /**
   * Whole-word match only. Substring matching classified “invoice” as an
   * audio question (because it contains “voice”), which silently filtered
   * every other memory out of the answer.
   */
  const mentions = (term: string): boolean => {
    const cleaned = term.toLowerCase().trim();
    if (!cleaned) return false;
    const escaped = cleaned.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}s?([^a-z0-9]|$)`, 'i').test(q);
  };
  for (const cat of CATEGORIES) {
    if (mentions(cat.short) || mentions(cat.label)) {
      hits.add(cat.id);
    }
  }
  for (const [word, cat] of Object.entries(CATEGORY_ALIASES)) {
    if (new RegExp(`\\b${word}\\b`).test(q)) hits.add(cat);
  }
  return [...hits];
}

function detectReference(q: string, tokens: string[]): QuestionReference | null {
  for (const candidate of REFERENTS) {
    if (!new RegExp(`\\b${candidate.term}\\b`).test(q)) continue;

    // "Who did I discuss it with?" is a question about a person, even though the
    // referent itself is neutral.
    let wants = candidate.wants;
    if (/\bwho\b|\bwhom\b|\bwith whom\b|\bperson\b|\bpeople\b/.test(q)) wants = 'person';
    else if (/\bproject\b|\bapp\b|\bproduct\b/.test(q)) wants = 'project';

    // A pronoun only counts as a back-reference when the question has no subject
    // of its own ("it" in "what did I save about it" — but not "Rahul said it").
    const words = normalise(q).replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
    const hasProperNoun = words.some((w) => /^[A-Z]/.test(w) && w.length > 2);
    const thin = tokens.length <= 5;
    if (hasProperNoun && !thin) continue;

    return { term: candidate.term, wants };
  }
  return null;
}

/**
 * Classify what the question asks for.
 *
 * Order matters: a "when does my warranty expire" question is a date question
 * even though it contains "my", and "what tasks are pending" is a task question
 * rather than a "what" question.
 */
function detectKind(q: string, categoryHints: string[]): QuestionKind {
  if (/\b(tasks?|to-?do|pending|overdue|left to do|in progress)\b/.test(q)) return 'task';
  if (/\b(reminders?|remind me|nudge|alarms?|remember|don'?t forget|to remember)\b/.test(q)) {
    return 'reminder';
  }
  if (/\bhow many\b/.test(q)) return 'count';

  const dateWords =
    /\b(upcoming dates?|important dates?|birthdays?|anniversar(?:y|ies)|renewals?|expir(?:e|es|y|ing)|deadlines?|due|when is|when does|when did|when will)\b/;
  if (dateWords.test(q)) return /^when\b|\bwhen (is|does|did|will)\b/.test(q) ? 'when' : 'date';

  if (/^who\b|\bwho (is|was|did|do|are)\b|\bwith whom\b/.test(q)) return 'who';
  if (/^when\b/.test(q)) return 'when';
  if (/^where\b/.test(q)) return 'where';
  if (/^why\b|\bwhy (did|does|is|was)\b/.test(q)) return 'why';
  if (/^how\b|\bhow (do|did|does|can|should)\b/.test(q)) return 'how';

  if (/\b(project|app|product|platform|dashboard|website|site)\b/.test(q)) return 'project';
  if (/\b(person|people|someone|contact|colleague|friend|family)\b/.test(q)) return 'person';
  if (categoryHints.length > 0) return 'category';
  if (/\b(everything|all|list|show me|what do i know|what have i saved)\b/.test(q)) return 'list';
  if (/^what\b/.test(q)) return 'what';
  return 'general';
}

export function understandQuestion(question: string, mode: AnswerMode = 'quick'): UnderstoodQuestion {
  const q = normalise(question);
  const tokens = tokenize(question);
  const detectedCategories = detectCategories(q);

  /**
   * "What did Priya ask about the invoice export?" mentions a receipt word, but
   * the question is about Priya and her request — the receipt word is context,
   * not the subject. A category only becomes the subject when nothing else in
   * the question names one, so a named person, project or place wins.
   */
  const words = question.replace(/[^A-Za-z0-9'\s]/g, ' ').split(/\s+/).filter(Boolean);
  const namedSubject = words.some(
    (word, index) => index > 0 && /^[A-Z][a-z]/.test(word),
  );
  const categoryHints = namedSubject ? [] : detectedCategories;
  const kind = detectKind(q, categoryHints);
  const reference = detectReference(q, tokens);
  const explicit = detectExplicitDate(q);

  const asksForConnections =
    /\bconnect(ed)?\b|\brelated\b|\blinked\b|\bgraph\b|\beverything about\b|\bshow me everything\b/.test(q);

  // A follow-up is a back-reference or an explicit continuation ("and…",
  // "what about…"). A question whose words are all stopwords ("what do I need to
  // remember today") is a fresh question about reminders, not a continuation.
  const isFollowUp = Boolean(reference) || FOLLOW_UP_START.test(q);

  // "Show me everything connected to X" is the Explore mode, whatever the
  // selector says — the question itself asks for the wide view.
  const resolvedMode: AnswerMode = asksForConnections && mode === 'quick' ? 'explore' : mode;

  return {
    question: question.trim(),
    kind,
    tokens,
    timeWindow: detectTimeWindow(q),
    categoryHints,
    reference,
    isFollowUp,
    explicitDate: explicit?.iso ?? null,
    explicitDateLabel: explicit?.label ?? null,
    wantsDate: kind === 'when' || kind === 'date' || Boolean(explicit),
    wantsPerson: kind === 'who' || /\bwho\b|\bwith whom\b/.test(q),
    wantsReason: kind === 'why',
    wantsInstructions: kind === 'how',
    asksForConnections,
    mode: resolvedMode,
  };
}
