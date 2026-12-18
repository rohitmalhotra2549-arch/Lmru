/**
 * Layer 1 — query understanding.
 *
 * Turns a natural-language question into a small, inspectable structure:
 * significant words, an intent, an optional time window, category hints and a
 * flag for follow-up questions. Deliberately rule-based: no model is involved,
 * so the assistant can explain exactly why it answered the way it did.
 */

import type { Memory } from '../../../types';
import { CATEGORIES, categoryOf } from '../../../lib/categories';

export type Intent =
  | 'pending_tasks'
  | 'important_dates'
  | 'travel'
  | 'google_activity'
  | 'search_history'
  | 'recent'
  | 'count'
  | 'general';

export type TimeWindow =
  | 'today'
  | 'yesterday'
  | 'week'
  | 'month'
  | 'year'
  | null;

export interface Understanding {
  question: string;
  /** Significant lowercase words, stopwords removed. */
  tokens: string[];
  /** Raw words kept for exact-phrase matching. */
  phrase: string[];
  intent: Intent;
  timeWindow: TimeWindow;
  /** Category ids named in the question. */
  categoryHints: string[];
  /** True when the question only makes sense against the previous answer. */
  isFollowUp: boolean;
  /** Pronouns/continuations found — used to explain the follow-up in the UI. */
  followUpMarker?: string;
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'am', 'do', 'does', 'did',
  'what', 'when', 'where', 'who', 'whom', 'why', 'how', 'which', 'that', 'this', 'these',
  'those', 'my', 'me', 'i', 'mine', 'it', 'its', 'to', 'of', 'for', 'in', 'on', 'at', 'by',
  'with', 'from', 'about', 'and', 'or', 'but', 'if', 'can', 'could', 'should', 'would',
  'please', 'tell', 'show', 'find', 'give', 'list', 'anything', 'something', 'there',
  'have', 'has', 'had', 'any', 'all', 'again', 'also', 'just', 'now', 'saved', 'save',
  'remember', 'remembered', 'know', 'need', 'want',
]);

const FOLLOW_UP_START =
  /^(and|also|what about|how about|why|when is it|when's it|where is it|what else|more|then)\b/;
const PRONOUN = /\b(it|its|that|this|those|them|they|he|she)\b/;

function tokenize(question: string): string[] {
  return question
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^[-']+|[-']+$/g, ''))
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));
}

function detectIntent(q: string): Intent {
  if (/\b(google|chrome)\b/.test(q) && /\b(search|searched|history|activity|looked up|browsed)\b/.test(q)) {
    return 'google_activity';
  }
  if (/\b(what did i (search|look up|ask)|my (recent )?(searches|questions)|search history)\b/.test(q)) {
    return 'search_history';
  }
  if (/\b(pending|to ?do|tasks?|overdue|due today|left to do)\b/.test(q)) return 'pending_tasks';
  if (/\b(travel|trip|booking|bookings|flight|hotel|train|ticket|itinerary|holiday|vacation)\b/.test(q)) {
    return 'travel';
  }
  if (
    /\b(expire|expires|expiry|due|deadline|renew|renewal|birthday|anniversary|when is my)\b/.test(q) ||
    /\bimportant date/.test(q)
  ) {
    return 'important_dates';
  }
  if (/\bhow many (memories|notes|records|things)\b/.test(q)) return 'count';
  if (/\b(today|yesterday|this week|last week|recently|lately|this month|last month)\b/.test(q)) {
    return 'recent';
  }
  return 'general';
}

function detectTimeWindow(q: string): TimeWindow {
  if (/\b(yesterday)\b/.test(q)) return 'yesterday';
  if (/\b(today|tonight|this morning|this afternoon|this evening)\b/.test(q)) return 'today';
  if (/\b(this week|last week|past week|recently|lately|few days)\b/.test(q)) return 'week';
  if (/\b(this month|last month|past month)\b/.test(q)) return 'month';
  if (/\b(this year|last year|past year)\b/.test(q)) return 'year';
  return null;
}

function detectCategories(q: string, memories: Memory[]): string[] {
  const present = new Set(memories.map((m) => categoryOf(m)));
  const hits: string[] = [];
  for (const cat of CATEGORIES) {
    const name = cat.short.toLowerCase();
    const full = cat.label.toLowerCase();
    if (q.includes(name) || q.includes(full)) {
      if (present.has(cat.id) || q.includes(full)) hits.push(cat.id);
    }
  }
  // Common phrasings that imply a shelf without naming one.
  const alias: Record<string, string> = {
    bill: 'purchases',
    bills: 'purchases',
    receipt: 'purchases',
    receipts: 'purchases',
    invoice: 'purchases',
    warranty: 'purchases',
    photo: 'photos',
    photos: 'photos',
    screenshot: 'photos',
    document: 'documents',
    documents: 'documents',
    pdf: 'documents',
    voice: 'audio',
    'voice note': 'audio',
    video: 'videos',
    link: 'notes',
    contact: 'people',
    contacts: 'people',
    work: 'work',
    project: 'work',
    birthday: 'dates',
  };
  for (const [word, cat] of Object.entries(alias)) {
    if (new RegExp(`\\b${word}\\b`).test(q) && !hits.includes(cat)) hits.push(cat);
  }
  return [...new Set(hits)];
}

export function understand(question: string, memories: Memory[]): Understanding {
  const q = question.toLowerCase().trim();
  const tokens = tokenize(question);
  const phrase = q.replace(/[^a-z0-9\s'-]/g, ' ').split(/\s+/).filter(Boolean);
  const intent = detectIntent(q);

  // A follow-up is short, starts with a continuation word, or leans on a
  // pronoun while carrying almost no subject matter of its own.
  const hasPronoun = PRONOUN.test(q);
  const startsFollowUp = FOLLOW_UP_START.test(q);
  const thin = tokens.length <= 3;
  const isFollowUp =
    intent !== 'google_activity' &&
    tokens.length > 0 &&
    ((startsFollowUp && thin) || (hasPronoun && thin) || (hasPronoun && tokens.length <= 5 && !detectCategories(q, memories).length));

  return {
    question: question.trim(),
    tokens,
    phrase,
    intent,
    timeWindow: detectTimeWindow(q),
    categoryHints: detectCategories(q, memories),
    isFollowUp,
    followUpMarker: isFollowUp ? (q.match(FOLLOW_UP_START)?.[0] ?? q.match(PRONOUN)?.[0]) : undefined,
  };
}
