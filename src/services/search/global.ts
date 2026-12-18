/**
 * Unified search (v1.3).
 *
 * One query, one answer, grouped by what the thing is:
 * memories · people · projects · documents · events · reminders · tasks.
 *
 * Everything here is a literal match over records this device actually holds —
 * no embeddings, no model, no ranking that cannot be explained. Each row carries
 * the reason it matched, and each row knows which record it opens:
 *
 *   memory / document / event → the memory itself
 *   person / project          → the memories that mention it (via the library)
 *   reminder                  → the reminder
 *   task                      → the task
 *
 * A type with no matches is simply absent from the response — an empty group is
 * never shown as if it had content.
 */

import type {
  Memory,
  Reminder,
  SearchGroup,
  SearchResponse,
  SearchResult,
  Task,
} from '../../types';
import type { GlobalSearchService } from '../interfaces';
import { LocalMemoryService } from '../local/LocalMemoryService';
import { LocalReminderService } from '../local/LocalReminderService';
import { LocalTaskService } from '../local/LocalTaskService';
import { loadEntities } from '../intelligence/store';
import { categoryMeta } from '../../lib/categories';
import { memoryDateOf } from '../../lib/memoryUtils';

const STOP = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'what', 'when', 'where', 'who',
  'my', 'me', 'i', 'it', 'to', 'of', 'for', 'in', 'on', 'at', 'do', 'did', 'can',
  'could', 'please', 'tell', 'about', 'that', 'this', 'and', 'or', 'with', 'from',
  'show', 'find', 'search', 'all', 'any',
]);

function tokens(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 1 && !STOP.has(word));
}

function normalise(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Score one haystack against the query tokens.
 *
 * Deliberately transparent: exact phrase beats all tokens present, which beats
 * some tokens present. A result's `reason` says which of those happened.
 */
function score(haystack: string, query: string, words: string[]): { score: number; reason: string } {
  const hay = normalise(haystack);
  const q = normalise(query).trim();
  if (!q || !hay) return { score: 0, reason: '' };

  if (q.length > 2 && hay.includes(q)) {
    return { score: 10 + q.length / 10, reason: `Contains “${query.trim()}”` };
  }

  const matched = words.filter((word) => hay.includes(word));
  if (matched.length === 0) return { score: 0, reason: '' };
  const all = matched.length === words.length;
  const scoreValue = matched.reduce((sum, word) => sum + (hay.startsWith(word) ? 2.5 : 2), 0) + (all ? 2 : 0);
  return {
    score: scoreValue,
    reason: all
      ? `Matches ${words.length === 1 ? 'the word' : 'every word'}: ${matched.join(', ')}`
      : `Matches ${matched.join(', ')}`,
  };
}

const GROUP_LABEL: Record<SearchResult['kind'], string> = {
  memory: 'Memories',
  person: 'People',
  project: 'Projects',
  document: 'Documents',
  event: 'Events & dates',
  reminder: 'Reminders',
  task: 'Tasks',
};

const GROUP_ORDER: SearchResult['kind'][] = [
  'memory',
  'person',
  'project',
  'document',
  'event',
  'reminder',
  'task',
];

/** Which bucket a memory belongs to. One memory appears in exactly one group. */
function bucketOf(memory: Memory): SearchResult['kind'] {
  if (memory.fileName || memory.documentName || memory.type === 'photo' || memory.type === 'link') {
    return 'document';
  }
  if (memory.importantDate || memory.type === 'event' || memory.category === 'dates') return 'event';
  return 'memory';
}

export class LocalGlobalSearchService implements GlobalSearchService {
  private memories = new LocalMemoryService();
  private reminders = new LocalReminderService();
  private tasks = new LocalTaskService();

  kinds(): { kind: SearchResult['kind']; label: string }[] {
    return GROUP_ORDER.map((kind) => ({ kind, label: GROUP_LABEL[kind] }));
  }

  async search(
    query: string,
    options: { limitPerGroup?: number } = {},
  ): Promise<SearchResponse> {
    const started = Date.now();
    const trimmed = query.trim();
    const limit = options.limitPerGroup ?? 5;

    if (trimmed.length < 2) {
      return { query: trimmed, groups: [], total: 0, tookMs: Date.now() - started };
    }

    const words = tokens(trimmed);
    if (words.length === 0) {
      return { query: trimmed, groups: [], total: 0, tookMs: Date.now() - started };
    }

    const [memories, reminders, tasks] = await Promise.all([
      this.memories.list(),
      this.reminders.list(),
      this.tasks.list(),
    ]);

    const buckets = new Map<SearchResult['kind'], SearchResult[]>();

    /* ---- memories, split into memory / document / event ---- */
    for (const memory of memories) {
      const haystack = [
        memory.title,
        memory.content,
        memory.transcript ?? '',
        memory.tags.join(' '),
        memory.fileName ?? '',
        memory.documentName ?? '',
        memory.url ?? '',
        memory.category ? categoryMeta(memory.category).short : '',
      ].join(' ');
      const hit = score(haystack, trimmed, words);
      if (hit.score === 0) continue;

      const kind = bucketOf(memory);
      const list = buckets.get(kind) ?? [];
      const date = memoryDateOf(memory);
      list.push({
        kind,
        id: memory.id,
        title: memory.title,
        subtitle: [
          memory.category ? categoryMeta(memory.category).short : null,
          memory.fileName ?? memory.documentName ?? null,
          date ? new Date(date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : null,
        ]
          .filter(Boolean)
          .join(' · '),
        date,
        badge: kind === 'event' ? memory.importantDateLabel ?? 'Important date' : undefined,
        reason: hit.reason,
        score: hit.score,
      });
      buckets.set(kind, list);
    }

    /* ---- people & projects, from the intelligence entity table ---- */
    for (const entity of loadEntities()) {
      if (entity.type !== 'person' && entity.type !== 'project' && entity.type !== 'brand') continue;
      const hit = score(`${entity.name} ${entity.aliases.join(' ')}`, trimmed, words);
      if (hit.score === 0 || entity.memoryIds.length === 0) continue;
      const kind: SearchResult['kind'] = entity.type === 'person' ? 'person' : 'project';
      const list = buckets.get(kind) ?? [];
      list.push({
        kind,
        // Opens the first record that mentions them — a real memory, not a stub.
        id: entity.memoryIds[0],
        entityId: entity.id,
        title: entity.name,
        subtitle: `${entity.memoryIds.length} memor${entity.memoryIds.length === 1 ? 'y' : 'ies'} mention this`,
        badge: entity.type === 'person' ? 'Person' : 'Project',
        reason: hit.reason,
        score: hit.score,
      });
      buckets.set(kind, list);
    }

    /* ---- reminders ---- */
    for (const reminder of reminders) {
      const hit = score(`${reminder.title} ${reminder.description ?? ''}`, trimmed, words);
      if (hit.score === 0) continue;
      const list = buckets.get('reminder') ?? [];
      list.push(this.reminderResult(reminder, hit));
      buckets.set('reminder', list);
    }

    /* ---- tasks ---- */
    for (const task of tasks) {
      const hit = score(`${task.title} ${task.description ?? ''}`, trimmed, words);
      if (hit.score === 0) continue;
      const list = buckets.get('task') ?? [];
      list.push(this.taskResult(task, hit));
      buckets.set('task', list);
    }

    const groups: SearchGroup[] = [];
    for (const kind of GROUP_ORDER) {
      const rows = buckets.get(kind);
      if (!rows || rows.length === 0) continue;
      rows.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
      groups.push({
        kind,
        label: GROUP_LABEL[kind],
        results: rows.slice(0, limit),
        total: rows.length,
      });
    }

    return {
      query: trimmed,
      groups,
      total: groups.reduce((sum, group) => sum + group.total, 0),
      tookMs: Date.now() - started,
    };
  }

  private reminderResult(
    reminder: Reminder,
    hit: { score: number; reason: string },
  ): SearchResult {
    const due = new Date(reminder.dueAt);
    return {
      kind: 'reminder',
      id: reminder.id,
      title: reminder.title,
      subtitle: `${Number.isNaN(due.getTime()) ? 'No date' : due.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} · ${reminder.status}`,
      date: reminder.dueAt,
      badge: reminder.status === 'completed' ? 'Done' : 'Reminder',
      reason: hit.reason,
      score: hit.score,
    };
  }

  private taskResult(task: Task, hit: { score: number; reason: string }): SearchResult {
    return {
      kind: 'task',
      id: task.id,
      title: task.title,
      subtitle: `Task · ${task.status}${task.deadline ? ` · due ${new Date(task.deadline).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : ''}`,
      date: task.deadline,
      badge: task.status === 'completed' ? 'Done' : 'Task',
      reason: hit.reason,
      score: hit.score,
    };
  }
}
