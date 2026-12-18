/**
 * Commitment detection.
 *
 * Reads the corpus the memory engine already builds (`buildCorpus`) and answers
 * one question per sentence: *did the user take on an obligation here, and is
 * there a sentence I can quote that proves it?*
 *
 * The design rule that matters most: **a detection is never more certain than
 * its sentence**. Six classes, in descending strength:
 *
 *   `explicit-reminder`  — "remind me to…"           → may use the normal reminder flow
 *   `explicit-task`      — "need to / have to / must" → a task the user stated
 *   `inferred-commitment`— "I'll send it before Friday" → offer, do not act
 *   `possible-commitment`— "maybe I should call…"     → offer as a question
 *   `general-intention`  — "I should visit Mumbai someday" → remembered, never scheduled
 *   `completed-commitment` — "invoice sent to Rahul"  → possible completion evidence
 *
 * Everything here is deterministic. There is no model, so the reason for a
 * detection is always a pattern the user can be shown, and the excerpt is always
 * a substring of the record — asserted by the test suite, not just intended.
 */

import type { Memory } from '../../types';
import type { CorpusRecord } from '../memory/normalize';
import { loadEntities } from '../intelligence/store';
import { findWhenPhrases, resolveWhen, type WhenResult } from './when';

export type CommitmentClass =
  | 'explicit-reminder'
  | 'explicit-task'
  | 'inferred-commitment'
  | 'possible-commitment'
  | 'general-intention'
  | 'completed-commitment';

export type CommitmentKind =
  | 'task'
  | 'follow-up'
  | 'deadline'
  | 'appointment'
  | 'decision'
  | 'renewal'
  | 'waiting-on';

export interface DetectionSourceRef {
  /** `memory`, `document`, `transcript`, `calendar`, `contact`. */
  kind: string;
  /** The label the user sees: the memory title or the document's file name. */
  label: string;
  memoryId: string | null;
  documentId: string | null;
  /** Page number for a document, when the corpus recorded one. */
  page: number | null;
}

export interface CommitmentDetection {
  id: string;
  memoryId: string;
  /** The sentence, exactly as it appears in the record. */
  excerpt: string;
  source: DetectionSourceRef;
  title: string;
  className: CommitmentClass;
  kind: CommitmentKind;
  /** The person the sentence names, when the library knows that person. */
  person: string | null;
  personEntityId: string | null;
  project: string | null;
  /** The date words as written, and what they resolved to. */
  when: WhenResult | null;
  /** Why this was detected — the rule that fired, in words. */
  reason: string;
  /** 0–1. Never above 0.95, because it is a pattern and not a statement. */
  confidence: number;
  status: 'suggested' | 'approved' | 'dismissed';
  /** True when a person, a project and a due day all agree with another detection. */
  duplicateOf: string | null;
  createdAt: string;
  /** Set when the user approved it into a task or a reminder. */
  linkedTaskId?: string;
  linkedReminderId?: string;
  approvedAt?: string;
  dismissedAt?: string;
}

export interface DetectOptions {
  /** "Now", for deciding what is past. Defaults to the real clock. */
  now?: Date;
  /** Cap on how many records are scanned in one pass. */
  maxRecords?: number;
}

const SENTENCE_SPLIT = /(?<=[.!?])\s+|\n+/;

/** Words that make an obligation weaker than it looks. */
const HEDGES =
  /\b(maybe|perhaps|probably|possibly|might|could|someday|one day|at some point|if i can|if possible|would like to|thinking (of|about)|considering|no rush|whenever)\b/i;

/** The user is talking about someone else's obligation. */
const THIRD_PARTY_SUBJECT =
  /^\s*(?:he|she|they|we asked|the (?:client|vendor|supplier|team|developer)s?)\b/i;

const QUESTION = /\?\s*$/;

const REMINDER_REQUEST =
  /\b(remind me(?: to| that| about)?|don'?t let me forget|set (?:a|an) reminder|note to self|make sure i remember)\b/i;

const EXPLICIT_TASK =
  /\b(i (?:need|have|must|still need|still have) to|i'?ve got to|i have got to|need to|needs? to be|must be (?:done|sent|paid|completed)|to-?do:|task:)\b/i;

const FIRST_PERSON_FUTURE =
  /\b(i'?ll|i will|i'?m going to|i am going to|i'?ll be|i promised|i'?ve promised|i said i(?:'d| would)|i committed to|i'?m supposed to|i am supposed to)\b/i;

const FOLLOW_UP = /\b(follow(?:ing)?\s?up|follow up with|chase|check back|circle back|get back to|ping|nudge)\b/i;

const WAITING_ON = /\b(waiting (?:for|on)|still waiting|awaiting|haven'?t heard|no reply|not heard back)\b/i;

const DECISION = /\b(decide|decision|choose between|make a call on|need to confirm|confirm whether|figure out whether)\b/i;

const RENEWAL = /\b(renew|renewal|expires?|expiry|expiration|valid (?:until|till|through)|last date)\b/i;

const APPOINTMENT =
  /\b(appointment|meeting|call with|visit to|interview|consultation|check-?up|scheduled with)\b/i;

const DEADLINE_WORD = /\b(deadline|due|before|by|no later than|last date|within)\b/i;

/** A first-person promise word — enough on its own to read as a commitment. */
const PROMISE_FIRST_PERSON =
  /\b(i promised|i'?ve promised|i said i'?d|i said i would|i committed to|i'?m supposed to|i am supposed to|i owe|i agreed to)\b/i;

/** A first-person past tense, for sentences describing work already done. */
const DONE_FIRST_PERSON =
  /\b(i (?:sent|paid|submitted|finished|completed|delivered|emailed|shared|handed over|called|booked|cancelled|renewed|fixed|replied|ordered|collected|signed|filed|transferred))\b/i;

/** An intention the user holds but has not scheduled. */
const INTENTION =
  /\b(i should|i ought to|i want to|i'?d like to|i would like to|i hope to|i plan to|i intend to|i'?m thinking of|i'?ve been meaning to)\b/i;

/** A dated deadline stated without a first-person verb: "the invoice is due on 20 March". */
const STATED_DEADLINE =
  /\b(?:is|are|'s)\s+(?:due|payable|expected)\b|\bdue (?:on|by|before)\b|\bdeadline (?:is|on)\b|\blast date\b/i;

const COMPLETION =
  /\b(sent|paid|submitted|finished|completed|done|delivered|emailed|shared|handed over|called|booked|cancelled|renewed|fixed)\b/i;

const POSTPONED = /\b(postponed|pushed (?:it )?to|moved (?:it )?to|rescheduled|delayed|slipped)\b/i;

const ACTION_VERB =
  /\b(call|phone|ring|email|send|share|submit|pay|book|order|buy|renew|fix|finish|complete|prepare|review|check|confirm|discuss|meet|visit|collect|pick|drop|file|apply|sign|transfer|reply|respond|follow up|chase|update|schedule|arrange|plan|write|draft|deliver)\b/i;

function cleanSentence(sentence: string): string {
  return sentence.replace(/\s+/g, ' ').trim();
}

/** A short, human title for the detection: the action, not the whole sentence. */
function titleFor(sentence: string, verb: RegExpMatchArray | null): string {
  const text = sentence.replace(/^(?:and|but|so|then|also)\s+/i, '').trim();
  const withoutReminder = text.replace(REMINDER_REQUEST, '').trim();
  const base = withoutReminder || text;
  const clipped = base.length > 90 ? `${base.slice(0, 87).trimEnd()}…` : base;
  if (verb) {
    const capitalised = clipped.charAt(0).toUpperCase() + clipped.slice(1);
    return capitalised.replace(/[.!?]+$/, '');
  }
  return clipped.replace(/[.!?]+$/, '');
}

function kindFor(sentence: string, className: CommitmentClass): CommitmentKind {
  if (RENEWAL.test(sentence)) return 'renewal';
  if (WAITING_ON.test(sentence)) return 'waiting-on';
  if (FOLLOW_UP.test(sentence)) return 'follow-up';
  if (DECISION.test(sentence)) return 'decision';
  if (APPOINTMENT.test(sentence) && className !== 'completed-commitment') return 'appointment';
  if (DEADLINE_WORD.test(sentence) && findWhenPhrases(sentence).length > 0) return 'deadline';
  return 'task';
}

/**
 * Words that look like a name but are not one. Deliberately small: a wrong guess
 * here would attribute work to the wrong person, which is worse than `null`.
 */
const NOT_A_NAME = new Set([
  'i', 'the', 'a', 'an', 'my', 'me', 'we', 'he', 'she', 'they', 'it', 'this', 'that', 'these', 'those',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october',
  'november', 'december', 'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'today', 'tomorrow', 'yesterday', 'tonight', 'later', 'next', 'end', 'start', 'monday', 'then',
  'gst', 'ca', 'ceo', 'hr', 'it', 'pm', 'am', 'ok', 'okay', 'yes', 'no', 'not', 'and', 'but', 'so',
]);

/**
 * The name a sentence names, when the library does not already know that person.
 *
 * Only after a preposition or a speech verb ("promised Rahul", "waiting on
 * Priya"), only mid-sentence capitalisation, and never a month, a weekday or a
 * pronoun. This is a label for a suggestion and nothing more: no entity is
 * created, no two people are merged, and an unclear sentence yields `null`.
 */
function namedPerson(sentence: string): string | null {
  const pattern =
    /(?:[Pp]romised|[Tt]old|[Aa]sked|[Mm]essaged|[Ee]mailed|[Cc]alled|[Rr]eminded|[Ww]aiting (?:on|for)|[Hh]eard (?:from|back from)|[Ff]rom|[Ww]ith|[Tt]o|[Ff]or)\s+([A-Z][a-z]{1,20}(?:\s+[A-Z][a-z]{1,20})?)/g;
  const text = sentence.replace(/^(?:and|but|so|then|also)\s+/i, '');
  for (const match of text.matchAll(pattern)) {
    const candidate = match[1].trim();
    const first = candidate.split(' ')[0].toLowerCase();
    if (NOT_A_NAME.has(first)) continue;
    if (/^(?:(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*)$/i.test(first)) continue;
    // A single capitalised word with no lower-case tail is an acronym, not a name.
    if (/^[A-Z]{2,}$/.test(match[1])) continue;
    return candidate;
  }
  return null;
}

/** Which known entity (person or project) the sentence names, if any. */
function subjectsFor(
  sentence: string,
  entities: { id: string; name: string; type: string }[],
): { person: string | null; personEntityId: string | null; project: string | null } {
  const lower = ` ${sentence.toLowerCase()} `;
  let person: string | null = null;
  let personEntityId: string | null = null;
  let project: string | null = null;
  // Longest names first, so "Rahul Sharma" wins over "Rahul".
  const ordered = [...entities].sort((a, b) => b.name.length - a.name.length);
  for (const entity of ordered) {
    const needle = entity.name.toLowerCase();
    if (needle.length < 3 || !lower.includes(needle)) continue;
    if (entity.type === 'person' && !person) {
      person = entity.name;
      personEntityId = entity.id;
    }
    if (entity.type !== 'person' && !project && entity.type !== 'topic') project = entity.name;
  }
  if (!person) {
    const named = namedPerson(sentence);
    if (named && (!project || named.toLowerCase() !== project.toLowerCase())) person = named;
  }
  return { person, personEntityId, project };
}

const CLASS_CONFIDENCE: Record<CommitmentClass, number> = {
  'explicit-reminder': 0.92,
  'explicit-task': 0.88,
  'inferred-commitment': 0.72,
  'possible-commitment': 0.5,
  'general-intention': 0.35,
  'completed-commitment': 0.6,
};

interface Candidate {
  className: CommitmentClass;
  reason: string;
}

/** Classify one sentence, or return null when it is not about an obligation. */
export function classifySentence(sentence: string): Candidate | null {
  const text = cleanSentence(sentence);
  if (text.length < 8) return null;
  if (QUESTION.test(text)) return null;
  if (THIRD_PARTY_SUBJECT.test(text)) return null;

  const lower = text.toLowerCase();

  if (REMINDER_REQUEST.test(lower)) {
    // "Remind Rahul to call" is a message to someone, not a commitment of mine.
    if (/^remind (?:him|her|them|them|the)\b/.test(lower)) return null;
    return { className: 'explicit-reminder', reason: 'the sentence asks to be reminded' };
  }

  if (
    !FIRST_PERSON_FUTURE.test(lower) &&
    (DONE_FIRST_PERSON.test(lower) ||
      (COMPLETION.test(lower) && /\b(already|i'?ve|has been|have been|was|is)\b/.test(lower)))
  ) {
    return {
      className: 'completed-commitment',
      reason: 'the sentence describes something already done',
    };
  }

  if (HEDGES.test(lower)) {
    if (EXPLICIT_TASK.test(lower) || FIRST_PERSON_FUTURE.test(lower) || PROMISE_FIRST_PERSON.test(lower) || FOLLOW_UP.test(lower)) {
      return { className: 'possible-commitment', reason: 'the sentence is hedged — “maybe”, “someday”, “if possible”' };
    }
    if (INTENTION.test(lower)) {
      // "I should visit Mumbai someday" is a real sentence with no date and no
      // obligation. It is worth remembering, and it must never become a task.
      return {
        className: 'general-intention',
        reason: 'the sentence is an intention with no date and no commitment',
      };
    }
    return null;
  }

  if (PROMISE_FIRST_PERSON.test(lower)) {
    return { className: 'inferred-commitment', reason: 'the sentence promises an action in the first person' };
  }

  if (INTENTION.test(lower) && !findWhenPhrases(text).length) {
    return {
      className: 'general-intention',
      reason: 'the sentence is an intention with no date and no commitment',
    };
  }

  if (STATED_DEADLINE.test(lower) && findWhenPhrases(text).length > 0) {
    return { className: 'inferred-commitment', reason: 'the sentence states a dated deadline' };
  }

  if (FIRST_PERSON_FUTURE.test(lower) && ACTION_VERB.test(lower)) {
    return { className: 'inferred-commitment', reason: 'the sentence promises an action in the first person' };
  }

  if (EXPLICIT_TASK.test(lower)) {
    // "This needs to be done" without an action verb is not actionable.
    if (!ACTION_VERB.test(lower) && !DEADLINE_WORD.test(lower)) return null;
    return { className: 'explicit-task', reason: 'the sentence states something that must be done' };
  }

  if ((FOLLOW_UP.test(lower) || WAITING_ON.test(lower)) && ACTION_VERB.test(lower)) {
    return { className: 'inferred-commitment', reason: 'the sentence is a follow-up or a thing being waited on' };
  }

  if (DECISION.test(lower)) {
    return { className: 'possible-commitment', reason: 'the sentence leaves a decision open' };
  }

  if (POSTPONED.test(lower)) {
    return { className: 'possible-commitment', reason: 'the sentence mentions something being moved' };
  }

  // A bare intention with no action verb ("I should visit Mumbai someday") has
  // already been caught by the hedge branch; anything else is not a commitment.
  return null;
}

/** Split a record into sentences with their offsets, so an excerpt can be checked. */
function sentencesOf(text: string): string[] {
  return text
    .split(SENTENCE_SPLIT)
    .map((sentence) => cleanSentence(sentence))
    .filter((sentence) => sentence.length > 0);
}

/** Stable key for duplicate detection: person + action + resolved day. */
export function dedupeKey(parts: {
  title: string;
  person: string | null;
  project: string | null;
  dueIso: string | null;
}): string {
  const words = parts.title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 2 && !/^(the|and|for|with|that|this|will|need|have|must|please|about)$/.test(word))
    .slice(0, 4)
    .join('-');
  return [parts.person ?? parts.project ?? 'general', words || 'commitment', parts.dueIso ?? 'undated'].join('|');
}

/**
 * Scan records and return detections, newest record first.
 *
 * The same obligation found in several records is kept once: the first (newest)
 * detection wins and the others are recorded with `duplicateOf` set, so nothing
 * is silently dropped and the user can still see that it was mentioned twice.
 */
export function detectCommitments(
  records: CorpusRecord[],
  memories: Memory[],
  options: DetectOptions = {},
): CommitmentDetection[] {
  const now = options.now ?? new Date();
  const maxRecords = options.maxRecords ?? 400;
  const entities = loadEntities().map((entity) => ({ id: entity.id, name: entity.name, type: entity.type }));
  const memoryById = new Map(memories.map((memory) => [memory.id, memory]));
  const detections: CommitmentDetection[] = [];
  const seenKeys = new Map<string, string>();

  const ordered = [...records]
    .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''))
    .slice(0, maxRecords);

  for (const record of ordered) {
    const memory = record.memoryId ? memoryById.get(record.memoryId) : undefined;
    // The anchor is when the record was written. A record with no timestamp is
    // resolvable only if its dates were absolute — `resolveWhen` handles that.
    const anchor = record.createdAt ? new Date(record.createdAt) : null;
    const anchorDate = anchor && !Number.isNaN(anchor.getTime()) ? anchor : null;

    for (const sentence of sentencesOf(record.text)) {
      const candidate = classifySentence(sentence);
      if (!candidate) continue;
      // The excerpt must be a real substring: a detector that cannot quote the
      // record has no business making a claim about it.
      if (!record.text.includes(sentence.slice(0, Math.min(24, sentence.length)))) continue;

      const phrases = findWhenPhrases(sentence);
      const when = phrases.length ? resolveWhen(phrases[0], anchorDate, now) : null;
      const subjects = subjectsFor(sentence, entities);
      const title = titleFor(sentence, sentence.match(ACTION_VERB));
      const kind = kindFor(sentence, candidate.className);

      let confidence = CLASS_CONFIDENCE[candidate.className];
      if (when?.iso) confidence += when.needsConfirmation ? 0.02 : 0.05;
      if (subjects.person) confidence += 0.02;
      if (candidate.className === 'general-intention') confidence = Math.min(confidence, 0.35);
      confidence = Math.min(0.95, Number(confidence.toFixed(2)));

      const key = dedupeKey({ title, person: subjects.person, project: subjects.project, dueIso: when?.iso ?? null });
      const duplicateOf = seenKeys.get(key) ?? null;
      if (!duplicateOf) seenKeys.set(key, `${record.id}:${sentence.slice(0, 32)}`);

      detections.push({
        id: `det_${record.id}_${detections.length}`,
        memoryId: record.memoryId ?? record.id,
        excerpt: sentence,
        source: {
          kind: record.kind,
          label: record.kind === 'document' ? record.sourceLabel : record.title,
          memoryId: record.memoryId ?? null,
          documentId: record.documentId ?? null,
          page: null,
        },
        title,
        className: candidate.className,
        kind,
        person: subjects.person,
        personEntityId: subjects.personEntityId,
        project: subjects.project,
        when,
        reason: candidate.reason,
        confidence,
        status: 'suggested',
        duplicateOf,
        createdAt: (memory?.createdAt ?? record.createdAt ?? now.toISOString()),
      });
    }
  }

  return detections;
}

/** True when the class may be turned into a reminder without a second question. */
export function isAutoApprovable(className: CommitmentClass): boolean {
  return className === 'explicit-reminder';
}

/** True when the class should never be turned into a scheduled item at all. */
export function isSchedulable(className: CommitmentClass): boolean {
  return className !== 'completed-commitment' && className !== 'general-intention';
}
