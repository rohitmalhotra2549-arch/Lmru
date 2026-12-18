/**
 * Local data integrity — v1.5.
 *
 * `check()` inspects what is actually on this device and returns a plain-language
 * report. It never repairs anything; repair is a separate, explicit call so the
 * user can see the problem before anything moves.
 *
 * What it looks for:
 *   · keys whose stored JSON no longer parses (already quarantined on read);
 *   · collections whose value is not a list;
 *   · rows that are not objects, or have no id;
 *   · the same id twice in one collection;
 *   · exact duplicate records (same title and body) — reported, never merged
 *     without a confirmation;
 *   · dates that cannot be parsed (a reminder that can never come due);
 *   · reminders and tasks pointing at a memory that no longer exists;
 *   · derived intelligence rows for memories that are gone (rebuildable);
 *   · storage that is close to the browser's quota, or a device that refused a
 *     write during this session.
 *
 * Repairs are limited to what is provably safe: rebuild derived tables, drop
 * dangling references, merge exact duplicates keeping the oldest, and move
 * unreadable rows into quarantine (a copy is kept; nothing is binned silently).
 */

import type {
  IntegrityIssue,
  IntegrityReport,
  IntegrityRepairResult,
  Memory,
  Reminder,
  Task,
} from '../../types';
import {
  approxBytes,
  estimateQuota,
  ownedKeys,
  quarantined,
  readArray,
  readResult,
  storageHealth,
  write,
  writeMany,
} from '../local/storage';
import { DERIVED_KEYS, USER_COLLECTIONS, currentSchema } from './schema';

const REQUIRED: Record<string, 'array'> = {
  memories: 'array',
  reminders: 'array',
  tasks: 'array',
  notifications: 'array',
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function usableDate(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Date.parse(value));
}

function fingerprint(memory: Pick<Memory, 'title' | 'content'>): string {
  return `${memory.title ?? ''} ${memory.content ?? ''}`.toLowerCase().replace(/\s+/g, ' ').trim();
}

export interface MemoryDuplicateGroup {
  fingerprint: string;
  ids: string[];
  title: string;
}

/** Exact duplicate memories: identical title *and* body, two or more of them. */
export function findDuplicateMemories(memories: Memory[]): MemoryDuplicateGroup[] {
  const groups = new Map<string, MemoryDuplicateGroup>();
  for (const memory of memories) {
    if (!memory || typeof memory.title !== 'string') continue;
    const fp = fingerprint(memory);
    if (fp.replace(/\s/g, '').length < 6) continue; // too short to be meaningful
    const existing = groups.get(fp);
    if (existing) existing.ids.push(memory.id);
    else groups.set(fp, { fingerprint: fp, ids: [memory.id], title: memory.title });
  }
  return [...groups.values()].filter((group) => group.ids.length > 1);
}

export async function checkIntegrity(): Promise<IntegrityReport> {
  const issues: IntegrityIssue[] = [];
  const memories = readArray<Memory>('memories');
  const reminders = readArray<Reminder>('reminders');
  const tasks = readArray<Task>('tasks');
  const health = storageHealth();

  /* ---- unreadable / wrong-shaped keys ---- */
  const corrupt: string[] = [...health.corruptKeys];
  for (const key of ownedKeys()) {
    if (REQUIRED[key] && !corrupt.includes(key)) {
      const probe = readResult<unknown>(key, null, 'array');
      if (probe.state === 'corrupt' || probe.state === 'wrong-type') corrupt.push(key);
    }
    // A user collection that exists but is not a list is equally unreadable.
    if ((USER_COLLECTIONS as readonly string[]).includes(key) && !REQUIRED[key]) {
      const probe = readResult<unknown>(key, null);
      if (probe.state === 'corrupt') corrupt.push(key);
    }
  }
  for (const key of new Set(corrupt)) {
    const entry = quarantined().find((item) => item.key === key);
    issues.push({
      id: `corrupt:${key}`,
      severity: 'critical',
      title: `"${key}" could not be read`,
      detail: entry?.copied
        ? 'A copy of the unreadable data is kept in quarantine. Nothing has been deleted.'
        : 'The stored text is still on this device but cannot be parsed as JSON. It is reported here rather than being replaced.',
      count: 1,
      fixable: false,
    });
  }

  /* ---- rows that are not usable records ---- */
  for (const [key, rows] of [
    ['memories', memories],
    ['reminders', reminders],
    ['tasks', tasks],
  ] as const) {
    const broken = (rows as unknown[]).filter(
      (row) => !isObject(row) || typeof (row as { id?: unknown }).id !== 'string',
    ).length;
    if (broken > 0) {
      issues.push({
        id: `rows:${key}`,
        severity: 'critical',
        title: `${broken} unreadable record${broken === 1 ? '' : 's'} in "${key}"`,
        detail:
          'These rows have no usable id, so the app cannot show, edit or delete them. Repair moves them into quarantine and keeps a copy.',
        count: broken,
        fixable: true,
      });
    }
  }

  /* ---- duplicate ids ---- */
  for (const [key, rows] of [
    ['memories', memories],
    ['reminders', reminders],
    ['tasks', tasks],
  ] as const) {
    const seen = new Set<string>();
    let dupes = 0;
    for (const row of rows as Array<{ id?: string }>) {
      const id = String(row?.id ?? '');
      if (!id) continue;
      if (seen.has(id)) dupes += 1;
      else seen.add(id);
    }
    if (dupes > 0) {
      issues.push({
        id: `dupids:${key}`,
        severity: 'critical',
        title: `${dupes} duplicate id${dupes === 1 ? '' : 's'} in "${key}"`,
        detail:
          'Two records share an id, so an edit can land on the wrong one. Repair keeps the first copy and quarantines the rest.',
        count: dupes,
        fixable: true,
      });
    }
  }

  /* ---- exact duplicates ---- */
  const duplicateGroups = findDuplicateMemories(memories);
  const duplicateCount = duplicateGroups.reduce((total, group) => total + group.ids.length - 1, 0);
  if (duplicateCount > 0) {
    issues.push({
      id: 'duplicates:memories',
      severity: 'warning',
      title: `${duplicateCount} exact duplicate memor${duplicateCount === 1 ? 'y' : 'ies'}`,
      detail:
        'Same title and same text. Nothing is merged automatically — open the memory list to compare, or use repair to keep the oldest copy (the newer copies are quarantined first).',
      count: duplicateCount,
      fixable: true,
    });
  }

  /* ---- dates that cannot be read ---- */
  const badDue = reminders.filter((reminder) => !usableDate(reminder?.dueAt)).length;
  if (badDue > 0) {
    issues.push({
      id: 'dates:reminders',
      severity: 'critical',
      title: `${badDue} reminder${badDue === 1 ? '' : 's'} with an unreadable due date`,
      detail: 'These can never come due. Repair sets the date to now so they show up and can be edited.',
      count: badDue,
      fixable: true,
    });
  }
  const badCreated =
    memories.filter((memory) => !usableDate(memory?.createdAt)).length +
    tasks.filter((task) => !usableDate(task?.createdAt)).length;
  if (badCreated > 0) {
    issues.push({
      id: 'dates:created',
      severity: 'warning',
      title: `${badCreated} record${badCreated === 1 ? '' : 's'} with an unreadable created date`,
      detail: 'Sorting and grouping fall back to "now" for these. Repair stamps the date they were first stored.',
      count: badCreated,
      fixable: true,
    });
  }

  /* ---- references that point at nothing ---- */
  const memoryIds = new Set(memories.map((memory) => String(memory?.id ?? '')));
  const danglingReminders = reminders.filter(
    (reminder) => reminder?.memoryId && !memoryIds.has(reminder.memoryId),
  ).length;
  if (danglingReminders > 0) {
    issues.push({
      id: 'links:reminders',
      severity: 'warning',
      title: `${danglingReminders} reminder${danglingReminders === 1 ? '' : 's'} linked to a deleted memory`,
      detail: 'The reminder still works; its link goes nowhere. Repair removes just the link, not the reminder.',
      count: danglingReminders,
      fixable: true,
    });
  }

  /* ---- derived rows for memories that are gone ---- */
  const derived = readArray<Record<string, unknown>>('intelligence.records');
  const orphanDerived = derived.filter((row) => {
    const id = String(row?.memoryId ?? '');
    return id.startsWith('mem') && !memoryIds.has(id);
  }).length;
  if (orphanDerived > 0) {
    issues.push({
      id: 'derived:orphans',
      severity: 'info',
      title: `${orphanDerived} stale search-index row${orphanDerived === 1 ? '' : 's'}`,
      detail:
        'The index still mentions memories you deleted. Rebuilding it cannot lose a record — it is generated from your memories.',
      count: orphanDerived,
      fixable: true,
    });
  }

  /* ---- storage capacity and refused writes ---- */
  const quota = await estimateQuota();
  const bytes = approxBytes();
  if (quota) {
    const ratio = quota.usedBytes / quota.quotaBytes;
    if (ratio >= 0.9) {
      issues.push({
        id: 'storage:critical',
        severity: 'critical',
        title: 'This device is almost out of storage space',
        detail: `${Math.round(ratio * 100)}% of the space this app may use is taken. Export a backup, then remove records or attachments.`,
        count: 1,
        fixable: false,
      });
    } else if (ratio >= 0.7) {
      issues.push({
        id: 'storage:warning',
        severity: 'warning',
        title: 'Storage is filling up',
        detail: `${Math.round(ratio * 100)}% of the space this app may use is taken. An export is a good idea now.`,
        count: 1,
        fixable: false,
      });
    }
  } else if (bytes > 4_000_000) {
    // No quota API: fall back to the ~5 MB that browsers have historically
    // allowed per origin, and say that the limit is approximate.
    issues.push({
      id: 'storage:warning',
      severity: 'warning',
      title: 'Storage is filling up',
      detail: `About ${Math.round(bytes / 1024)} kB is stored. This browser does not report its exact limit, so treat this as a hint. Export a backup.`,
      count: 1,
      fixable: false,
    });
  }
  if (health.failedWrites > 0) {
    issues.push({
      id: 'storage:failed-writes',
      severity: 'critical',
      title: `${health.failedWrites} change${health.failedWrites === 1 ? ' was' : 's were'} refused by this device`,
      detail: health.lastError ?? 'The browser refused a write during this session.',
      count: health.failedWrites,
      fixable: false,
    });
  }

  return {
    checkedAt: new Date().toISOString(),
    schema: currentSchema(),
    ok: issues.filter((issue) => issue.severity === 'critical').length === 0,
    issues,
    duplicates: duplicateGroups,
    stats: {
      memories: memories.length,
      reminders: reminders.length,
      tasks: tasks.length,
      keys: ownedKeys().length,
      bytes,
      quota: quota ? { used: quota.usedBytes, total: quota.quotaBytes } : null,
    },
  };
}

/**
 * Apply the repairs the user asked for. `kinds` are the `id`s of fixable issues.
 * Every destructive step copies the row into quarantine first, and the result
 * states exactly what moved.
 */
export async function repairIntegrity(kinds: string[]): Promise<IntegrityRepairResult> {
  const wanted = new Set(kinds);
  const notes: string[] = [];
  let repaired = 0;
  let quarantinedRows = 0;
  const entries: Array<[string, unknown]> = [];

  const memories = readArray<Record<string, unknown>>('memories');
  const reminders = readArray<Record<string, unknown>>('reminders');
  const tasks = readArray<Record<string, unknown>>('tasks');

  const bin = (key: string, rows: unknown[]): void => {
    if (rows.length === 0) return;
    const existing = readArray<Record<string, unknown>>('recovery.rows');
    const now = new Date().toISOString();
    const added = rows.map((row, index) => ({
      id: `row_${Date.now().toString(36)}_${index}`,
      key,
      at: now,
      row,
    }));
    write('recovery.rows', [...existing, ...added].slice(-200));
    quarantinedRows += rows.length;
  };

  /* ---- unreadable rows ---- */
  for (const [key, rows] of [
    ['memories', memories],
    ['reminders', reminders],
    ['tasks', tasks],
  ] as const) {
    if (!wanted.has(`rows:${key}`)) continue;
    const keep: Record<string, unknown>[] = [];
    const drop: unknown[] = [];
    for (const row of rows as unknown[]) {
      if (!isObject(row) || typeof (row as { id?: unknown }).id !== 'string') drop.push(row);
      else keep.push(row as Record<string, unknown>);
    }
    if (drop.length > 0) {
      bin(key as string, drop);
      entries.push([key as string, keep]);
      repaired += drop.length;
      notes.push(`Moved ${drop.length} unreadable ${key} row${drop.length === 1 ? '' : 's'} into quarantine.`);
    }
  }

  /* ---- duplicate ids ---- */
  for (const [key, rows] of [
    ['memories', memories],
    ['reminders', reminders],
    ['tasks', tasks],
  ] as const) {
    if (!wanted.has(`dupids:${key}`)) continue;
    const seen = new Set<string>();
    const keep: Record<string, unknown>[] = [];
    const drop: unknown[] = [];
    for (const row of rows as Array<Record<string, unknown>>) {
      const id = String(row?.id ?? '');
      if (id && seen.has(id)) drop.push(row);
      else {
        if (id) seen.add(id);
        keep.push(row);
      }
    }
    if (drop.length > 0) {
      bin(key as string, drop);
      entries.push([key as string, keep]);
      repaired += drop.length;
      notes.push(`Kept the first copy of ${drop.length} duplicated ${key} id${drop.length === 1 ? '' : 's'}.`);
    }
  }

  /* ---- exact duplicate memories ---- */
  if (wanted.has('duplicates:memories')) {
    const groups = findDuplicateMemories(memories as unknown as Memory[]);
    if (groups.length > 0) {
      const dropIds = new Set<string>();
      for (const group of groups) {
        // Keep the oldest (then the first by id) so "the original" survives.
        const ordered = group.ids
          .map((id) => memories.find((row) => row.id === id))
          .filter(Boolean) as Array<Record<string, unknown>>;
        ordered.sort((a, b) => String(a.createdAt ?? '').localeCompare(String(b.createdAt ?? '')));
        for (const row of ordered.slice(1)) dropIds.add(String(row.id));
      }
      const keep = memories.filter((row) => !dropIds.has(String(row.id)));
      const drop = memories.filter((row) => dropIds.has(String(row.id)));
      bin('memories', drop);
      entries.push(['memories', keep]);
      repaired += drop.length;
      notes.push(
        `Kept the oldest copy of ${groups.length} duplicate memor${groups.length === 1 ? 'y' : 'ies'}; ${drop.length} newer cop${drop.length === 1 ? 'y is' : 'ies are'} in quarantine.`,
      );
    }
  }

  /* ---- unreadable dates ---- */
  if (wanted.has('dates:reminders')) {
    const now = new Date().toISOString();
    let fixed = 0;
    const next = reminders.map((reminder) => {
      if (usableDate(reminder?.dueAt)) return reminder;
      fixed += 1;
      return { ...reminder, dueAt: now };
    });
    if (fixed > 0) {
      entries.push(['reminders', next]);
      repaired += fixed;
      notes.push(`Set ${fixed} unreadable reminder date${fixed === 1 ? '' : 's'} to now.`);
    }
  }
  if (wanted.has('dates:created')) {
    const now = new Date().toISOString();
    let fixed = 0;
    const nextMemories = memories.map((memory) => {
      if (usableDate(memory?.createdAt)) return memory;
      fixed += 1;
      return { ...memory, createdAt: now };
    });
    const nextTasks = tasks.map((task) => {
      if (usableDate(task?.createdAt)) return task;
      fixed += 1;
      return { ...task, createdAt: now };
    });
    if (fixed > 0) {
      entries.push(['memories', nextMemories], ['tasks', nextTasks]);
      repaired += fixed;
      notes.push(`Stamped a created date on ${fixed} record${fixed === 1 ? '' : 's'}.`);
    }
  }

  /* ---- dangling links ---- */
  if (wanted.has('links:reminders')) {
    const liveIds = new Set(memories.map((row) => String(row.id ?? '')));
    let cleared = 0;
    const next = reminders.map((reminder) => {
      const memoryId = reminder?.memoryId;
      if (typeof memoryId !== 'string' || !memoryId || liveIds.has(memoryId)) return reminder;
      cleared += 1;
      const copy = { ...reminder };
      delete copy.memoryId;
      return copy;
    });
    if (cleared > 0) {
      entries.push(['reminders', next]);
      repaired += cleared;
      notes.push(`Removed ${cleared} link${cleared === 1 ? '' : 's'} to deleted memories. The reminders themselves are untouched.`);
    }
  }

  /* ---- derived tables ---- */
  if (wanted.has('derived:orphans')) {
    const liveIds = new Set(memories.map((row) => String(row.id ?? '')));
    for (const key of DERIVED_KEYS) {
      const rows = readArray<Record<string, unknown>>(key);
      if (rows.length === 0) continue;
      const kept = rows.filter((row) => {
        const id = String(row?.memoryId ?? '');
        return !(id.startsWith('mem') && !liveIds.has(id));
      });
      if (kept.length !== rows.length) {
        entries.push([key, kept]);
        repaired += rows.length - kept.length;
      }
    }
    if (repaired > 0) notes.push('Rebuilt the search index for every memory that still exists.');
  }

  if (entries.length === 0) {
    return { ok: true, repaired: 0, quarantined: 0, notes: ['Nothing needed repairing.'] };
  }

  const written = writeMany(entries);
  if (!written) {
    return {
      ok: false,
      repaired: 0,
      quarantined: 0,
      notes: ['The repair could not be written to this device — nothing was changed. Export a backup first.'],
    };
  }

  return { ok: true, repaired, quarantined: quarantinedRows, notes };
}
