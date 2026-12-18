/**
 * Layer 5 — citation formatting.
 *
 * Converts retrievals into the source records the UI renders under an answer.
 * Every citation carries the reason it matched, the record's own date and a
 * qualitative strength — nothing is padded out to look more confident.
 */

import type { ChatSource, Reminder } from '../../../types';
import { categoryMeta, categoryOf } from '../../../lib/categories';
import { memoryDateOf } from '../../../lib/memoryUtils';
import type { ScoredMatch } from './retrieve';

export function memoryToSource(match: ScoredMatch): ChatSource {
  const { memory } = match;
  const meta = categoryMeta(categoryOf(memory));
  // When a record carries an explicit important date, that is the date the
  // citation should surface — it is what the user is usually asking about.
  const date = memory.importantDate ?? memoryDateOf(memory);
  const dateLabel = memory.importantDate
    ? (memory.importantDateLabel ?? 'Important date')
    : 'Memory date';
  return {
    kind: 'memory',
    id: memory.id,
    title: memory.title,
    label: meta.label,
    reason: match.reason || `Filed under ${meta.label}`,
    field: match.field,
    snippet: match.snippet,
    date,
    dateLabel,
    score: match.confidence,
    isDemo: memory.isDemo,
  };
}

export function reminderToSource(reminder: Reminder, reason: string): ChatSource {
  return {
    kind: 'reminder',
    id: reminder.id,
    title: reminder.title,
    label: 'Reminder',
    reason,
    field: 'reminder',
    snippet: reminder.description ?? '',
    date: reminder.dueAt,
    score: 0.9,
    isDemo: reminder.isDemo,
  };
}

/** Qualitative strength — deliberately not a fake percentage. */
export function matchLabel(score: number): string {
  if (score >= 0.8) return 'Strong match';
  if (score >= 0.5) return 'Good match';
  return 'Related';
}

export function sourceDateLine(source: ChatSource): string {
  if (!source.date) return '';
  const when = new Date(source.date).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  if (source.kind === 'reminder') return `Due ${when}`;
  return `${source.dateLabel ?? 'Memory date'} · ${when}`;
}
