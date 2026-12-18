/**
 * Layer 4 — answer generation.
 *
 * Deterministic sentence templates over retrieval results. The assistant may
 * only say things that are backed by a record it is citing; when it has
 * nothing, it says so. Openers vary by a hash of the question so the
 * conversation does not read like a script, while staying reproducible.
 */

import type { ChatSource, Memory } from '../../../types';
import { categoryMeta, categoryOf } from '../../../lib/categories';
import { formatMemoryDate, memoryDateOf } from '../../../lib/memoryUtils';
import type { ScoredMatch, ReminderMatch } from './retrieve';
import type { Understanding } from './understand';

export const NO_MEMORY_LINE = 'I couldn’t find this information in your saved memories yet.';

function pick<T>(options: T[], seed: string): T {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) % 100_000;
  return options[hash % options.length];
}

function summarise(memory: Memory): string {
  const bits: string[] = [];
  if (memory.importantDate) {
    bits.push(
      `${memory.importantDateLabel ?? 'Important date'}: ${formatMemoryDate(memory.importantDate)}`,
    );
  }
  if (memory.url) bits.push(memory.url.replace(/^https?:\/\//, ''));
  if (memory.fileName ?? memory.documentName) bits.push(memory.fileName ?? memory.documentName!);
  const body = (memory.content || memory.transcript || '').replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '');
  if (body) bits.push(body.length > 130 ? `${body.slice(0, 130).trimEnd()}…` : body);
  return bits.join(' · ');
}

export interface AnswerContext {
  understanding: Understanding;
  matches: ScoredMatch[];
  reminderMatches: ReminderMatch[];
  /** Total memories the user has, so the assistant can speak about an empty library. */
  librarySize: number;
  followUp: boolean;
}

export interface GeneratedAnswer {
  answer: string;
  sources: ChatSource[];
  status: 'answered' | 'no_results';
  intent: string;
}

function dateDescription(memory: Memory): string {
  if (memory.importantDate) {
    return `${memory.importantDateLabel ?? 'Its date'}: ${formatMemoryDate(memory.importantDate)}`;
  }
  return `saved with the date ${formatMemoryDate(memoryDateOf(memory))}`;
}

export function generateAnswer(
  ctx: AnswerContext,
  toSource: (match: ScoredMatch) => ChatSource,
  reminderToChatSource: (reminder: ReminderMatch) => ChatSource,
): GeneratedAnswer {
  const { understanding, matches, reminderMatches, librarySize, followUp } = ctx;
  const q = understanding.question;
  const sources = matches.map(toSource);

  /* ---------- connected sources that do not exist ---------- */

  if (understanding.intent === 'google_activity') {
    return {
      answer:
        'I can’t see your Google searches. Google Activity isn’t connected in this build, so there is no history for me to read — and I won’t guess at what you looked up. ' +
        NO_MEMORY_LINE +
        ' If you tell me what the search was about, I can save it as a memory or find anything you already saved about it.',
      sources: [],
      status: 'no_results',
      intent: understanding.intent,
    };
  }

  if (understanding.intent === 'search_history') {
    return {
      answer:
        'Searches on this device are not stored, so there is no history of them for me to read. The only list kept is your recent questions (shown on the Home screen), and Google activity isn’t connected. ' +
        NO_MEMORY_LINE,
      sources: [],
      status: 'no_results',
      intent: understanding.intent,
    };
  }

  /* ---------- pending tasks: real reminders, clearly typed as reminders ---------- */

  if (understanding.intent === 'pending_tasks' && reminderMatches.length > 0) {
    const first = reminderMatches[0].reminder;
    const intro = pick(
      [
        `You have ${reminderMatches.length} open ${reminderMatches.length === 1 ? 'reminder' : 'reminders'}.`,
        `There ${reminderMatches.length === 1 ? 'is' : 'are'} ${reminderMatches.length} unfinished ${reminderMatches.length === 1 ? 'reminder' : 'reminders'} on this device.`,
        `Right now ${reminderMatches.length} ${reminderMatches.length === 1 ? 'reminder is' : 'reminders are'} still open.`,
      ],
      q,
    );
    const header = followUp ? 'Following up on that — ' : '';
    return {
      answer:
        `${header}${intro} The next one is “${first.title}” (${reminderMatches[0].reason.toLowerCase()}).` +
        (matches.length
          ? ` I also found ${matches.length} related ${matches.length === 1 ? 'memory' : 'memories'} below.`
          : ' These come from your reminders, not from your memories — nothing here is a guess.'),
      sources: [...reminderMatches.map(reminderToChatSource), ...sources],
      status: 'answered',
      intent: understanding.intent,
    };
  }

  /* ---------- nothing found ---------- */

  if (matches.length === 0) {
    if (librarySize === 0) {
      return {
        answer: `${NO_MEMORY_LINE} Your library is empty right now, so there is nothing for me to search. Add a memory — a note, a bill, a booking or a date — and ask me again.`,
        sources: [],
        status: 'no_results',
        intent: understanding.intent,
      };
    }
    const hint =
      understanding.timeWindow === 'week'
        ? 'Everything I searched is on this device; if you saved it elsewhere I can’t see it yet.'
        : 'Try different words, a tag you use, or the category name — or save this as a memory so I can find it next time.';
    return {
      answer: `${NO_MEMORY_LINE} ${hint}`,
      sources: [],
      status: 'no_results',
      intent: understanding.intent,
    };
  }

  /* ---------- found something ---------- */

  const top = matches[0].memory;
  const topMeta = categoryMeta(categoryOf(top));
  const followPrefix = followUp ? pick(['Following up on that — ', 'Carrying on from that — '], q) : '';

  if (understanding.intent === 'important_dates') {
    const dated = matches.find((m) => m.memory.importantDate)?.memory ?? top;
    const when = dated.importantDate
      ? `${dated.importantDateLabel ?? 'That date'}: ${formatMemoryDate(dated.importantDate)}`
      : `I don’t have a date saved for “${dated.title}”, only the memory itself`;
    const extra =
      !followUp && matches.length > 1
        ? ` ${matches.length - 1} more related ${matches.length - 1 === 1 ? 'memory is' : 'memories are'} listed below.`
        : '';
    return {
      answer: `${followPrefix}${when} — that comes from your saved memory “${dated.title}”.${extra}`,
      sources,
      status: 'answered',
      intent: understanding.intent,
    };
  }

  if (understanding.intent === 'count') {
    return {
      answer: `${followPrefix}You have ${librarySize} ${librarySize === 1 ? 'memory' : 'memories'} saved on this device. ${
        matches.length ? `The closest to your question is “${top.title}”.` : ''
      }`.trim(),
      sources,
      status: 'answered',
      intent: understanding.intent,
    };
  }

  const detail = summarise(top);
  const opener = pick(
    [
      `Yes — I found “${top.title}” in ${topMeta.label}.`,
      `I found ${matches.length === 1 ? 'one memory' : `${matches.length} memories`} for that. The closest is “${top.title}” in ${topMeta.label}.`,
      `Here’s what I have: “${top.title}” (${topMeta.label}).`,
    ],
    q,
  );

  const dateLine =
    understanding.intent === 'travel' || understanding.timeWindow
      ? ` ${dateDescription(top)}.`
      : '';

  const rest =
    !followUp && matches.length > 1
      ? ` ${matches.length - 1} more ${matches.length - 1 === 1 ? 'memory is' : 'memories are'} listed below — open any of them to see the full record.`
      : '';

  return {
    answer: `${followPrefix}${opener}${detail ? ` ${detail}.` : ''}${dateLine}${rest}`,
    sources,
    status: 'answered',
    intent: understanding.intent,
  };
}
