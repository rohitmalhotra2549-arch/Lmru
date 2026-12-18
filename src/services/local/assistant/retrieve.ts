/**
 * Layer 2 — local memory retrieval.
 *
 * Scores every candidate memory against the understood question and returns
 * the strongest matches together with a human-readable reason for each one.
 * Purely local: no network, no model, no invented content.
 */

import type { Memory, Reminder } from '../../../types';
import { categoryMeta, categoryOf, sourceLabel } from '../../../lib/categories';
import { dayDiff, memoryDateOf } from '../../../lib/memoryUtils';
import type { Understanding } from './understand';

export interface ScoredMatch {
  memory: Memory;
  score: number;
  /** Internal flag: passed the qualification rules for this question. */
  qualifies?: boolean;
  /** Relative 0–1 strength of this match within the result set. */
  confidence: number;
  field: string;
  reason: string;
  snippet: string;
}

const FIELD_WEIGHT = {
  title: 3.6,
  tags: 2.6,
  category: 2.2,
  importantDateLabel: 2.0,
  url: 1.8,
  fileName: 1.6,
  content: 1.2,
  transcript: 1.0,
  location: 1.0,
};

function windowFilter(visible: Memory[], window: Understanding['timeWindow']): Memory[] {
  if (!window) return visible;
  return visible.filter((m) => {
    const diff = dayDiff(memoryDateOf(m));
    switch (window) {
      case 'today':
        return diff === 0;
      case 'yesterday':
        return diff === -1;
      case 'week':
        return diff >= -7 && diff <= 0;
      case 'month':
        return diff >= -31 && diff <= 0;
      case 'year':
        return diff >= -365 && diff <= 0;
      default:
        return true;
    }
  });
}

function snippetOf(memory: Memory, token?: string): string {
  const text = memory.content || memory.transcript || memory.importantDateLabel || '';
  if (!text) return '';
  if (token) {
    const idx = text.toLowerCase().indexOf(token);
    if (idx > 40) {
      const start = Math.max(0, idx - 40);
      return `…${text.slice(start, start + 150)}`.trim();
    }
  }
  return text.length > 150 ? `${text.slice(0, 150).trim()}…` : text;
}

interface FieldHit {
  field: keyof typeof FIELD_WEIGHT;
  weight: number;
  token: string;
}

export function retrieve(
  understanding: Understanding,
  memories: Memory[],
  priorIds: string[] = [],
): ScoredMatch[] {
  const { tokens } = understanding;
  const usesPriorContext = Boolean(understanding.isFollowUp && priorIds.length);
  const pool = usesPriorContext ? memories.filter((m) => priorIds.includes(m.id)) : memories;

  const visible = windowFilter(pool, understanding.timeWindow);
  // Never silently drop everything because of a time window the user's wording
  // implied but the data does not satisfy — fall back to the full pool.
  const candidates = visible.length || !understanding.timeWindow ? visible : pool;

  const scored = candidates.map((memory) => {
    const meta = categoryMeta(categoryOf(memory));
    const hits: FieldHit[] = [];

    const test = (value: string | undefined, field: FieldHit['field'], token: string) => {
      if (!value) return;
      if (value.toLowerCase().includes(token)) {
        hits.push({ field, weight: FIELD_WEIGHT[field], token });
      }
    };

    for (const token of tokens) {
      test(memory.title, 'title', token);
      memory.tags.forEach((t) => test(t, 'tags', token));
      test(meta.label, 'category', token);
      test(meta.short, 'category', token);
      test(memory.importantDateLabel, 'importantDateLabel', token);
      test(memory.url, 'url', token);
      test(memory.fileName ?? memory.documentName, 'fileName', token);
      test(memory.content, 'content', token);
      test(memory.transcript, 'transcript', token);
      test(memory.location, 'location', token);
    }

    let score = hits.reduce((sum, h) => sum + h.weight, 0);

    // A time-window question ("what did I save last week?") is answered by the
    // records that fall inside that window, even when no word matches.
    const inWindow = Boolean(understanding.timeWindow) && windowFilter([memory], understanding.timeWindow).length > 0;

    // Category hints and volume bonuses.
    if (understanding.categoryHints.includes(categoryOf(memory))) score += 1.4;
    if (understanding.intent === 'travel' && categoryOf(memory) === 'travel') score += 1.2;
    if (understanding.intent === 'important_dates') {
      if (memory.importantDate) score += 2.2;
      else score -= 0.6;
    }
    if (understanding.intent === 'recent') score += 0.5;
    if (inWindow && hits.length === 0) score += 1.05;

    const strongest = [...hits].sort((a, b) => b.weight - a.weight)[0];
    const reason = strongest
      ? describeHit(strongest.field, strongest.token, memory)
      : inWindow
        ? 'Saved inside the period you asked about'
        : understanding.categoryHints.includes(categoryOf(memory))
          ? `Filed under ${meta.label}`
          : '';

    return {
      memory,
      score,
      confidence: 0,
      field: strongest ? FIELD_LABELS[strongest.field] : 'category',
      reason,
      snippet: snippetOf(memory, tokens[0]),
      // A record qualifies only on a real signal: a matched word, the date
      // window the user asked about, or the previous answer's own sources.
      qualifies: hits.length > 0 || inWindow || usesPriorContext,
    };
  });

  // Only records with a real signal qualify: a matched word, a named category
  // or a date window. Intent bonuses alone must never promote a record, or the
  // assistant would appear to answer with something unrelated.
  const matched = scored
    .filter((m) => m.qualifies)
    .sort((a, b) => b.score - a.score);
  const top = matched[0]?.score ?? 1;
  const limited = matched.slice(0, 4).map((m) => ({
    ...m,
    confidence: Math.max(0.25, Math.min(1, m.score / Math.max(top, 1))),
  }));
  return limited;
}

const FIELD_LABELS: Record<keyof typeof FIELD_WEIGHT, string> = {
  title: 'title',
  tags: 'tags',
  category: 'category',
  importantDateLabel: 'date label',
  url: 'saved link',
  fileName: 'file name',
  content: 'description',
  transcript: 'transcript',
  location: 'location',
};

function describeHit(field: keyof typeof FIELD_WEIGHT, token: string, memory: Memory): string {
  switch (field) {
    case 'title':
      return `“${token}” appears in the title`;
    case 'tags':
      return `Tagged “${token}”`;
    case 'category':
      return `Saved in ${categoryMeta(categoryOf(memory)).label}`;
    case 'importantDateLabel':
      return `Its date is labelled “${memory.importantDateLabel}”`;
    case 'url':
      return 'Your saved link contains that word';
    case 'fileName':
      return 'The attached file name contains that word';
    case 'content':
      return 'Mentioned in the description';
    case 'transcript':
      return 'Mentioned in the voice transcript';
    case 'location':
      return 'Matches the saved location';
    default:
      return 'Related to your question';
  }
}

/* ---------------- reminders (real local records, not memories) ---------------- */

export interface ReminderMatch {
  reminder: Reminder;
  reason: string;
}

export function retrievePendingReminders(reminders: Reminder[], now = new Date()): ReminderMatch[] {
  return reminders
    .filter((r) => r.status !== 'completed' && r.status !== 'paused')
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
    .slice(0, 4)
    .map((r) => ({
      reminder: r,
      reason:
        new Date(r.dueAt).getTime() < now.getTime()
          ? 'Past its due time'
          : new Date(r.dueAt).toDateString() === now.toDateString()
            ? 'Due today'
            : 'Upcoming',
    }));
}

/** Source-type label used in citations so the user knows what they are seeing. */
export function sourceKindLabel(memory: Memory): string {
  return `${categoryMeta(categoryOf(memory)).short} · ${sourceLabel(memory)}`;
}
