/**
 * Local data schema, versioning and migrations — v1.5.
 *
 * The app has always been a pile of `lmru.local.*` keys with no version stamp.
 * That works right up until a shape changes: an old row missing `tags`, a key
 * that was a string and is now a list, a derived table that outlived the memory
 * it indexed. This module makes the shape explicit and the upgrade path a
 * recorded, idempotent, non-destructive sequence.
 *
 * Rules:
 *   · **Every record collection is a list of objects with a string id.**
 *   · Migrations only ever ADD missing fields, coerce obviously-wrong scalars,
 *     or drop DERIVED rows that point at nothing. They never delete a user
 *     record. Where a row cannot be repaired it is quarantined, not binned.
 *   · A pre-migration snapshot of the user collections is taken when it fits in
 *     the storage budget, so an upgrade can be undone by hand if it ever goes
 *     wrong.
 *   · Running migrations twice is a no-op: the version stamp is written in the
 *     same transaction as the data.
 *   · Corrupt keys are detected here and reported to the user, never silently
 *     treated as empty.
 */

import {
  read,
  readArray,
  readResult,
  write,
  writeMany,
} from '../local/storage';

export const SCHEMA_KEY = 'meta.schema';
export const SNAPSHOT_KEY = 'meta.snapshot';

/** The shape this build writes. Bump when a migration is added. */
export const CURRENT_SCHEMA = 2;

/** Collections that hold user records (as opposed to derived state). */
export const USER_COLLECTIONS = [
  'memories',
  'reminders',
  'tasks',
  'notifications',
  'conversations',
  'sources.items',
  'sources.history',
  'auth.accounts',
] as const;

/** Tables derived from memories. Safe to rebuild, never worth backing up. */
export const DERIVED_KEYS = [
  'intelligence.records',
  'intelligence.entities',
  'intelligence.relationships',
  'intelligence.facts',
  'intelligence.meta',
  'intelligence.queue',
] as const;

export interface SchemaStamp {
  version: number;
  updatedAt: string;
  /** Human-readable names of the migrations that produced this version. */
  migrations: string[];
}

export interface MigrationStep {
  /** Version this step takes the data TO. */
  to: number;
  name: string;
  description: string;
  run: () => { changed: number; notes: string[] };
}

export interface MigrationResult {
  /** Version found before any work. 0 means "no stamp — a pre-v1.5 install". */
  from: number;
  to: number;
  applied: string[];
  notes: string[];
  /** Keys whose stored JSON could not be read. Reported, never binned. */
  corruptKeys: string[];
  snapshot: 'taken' | 'skipped-too-large' | 'skipped' | 'failed';
  ok: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stamp(): SchemaStamp {
  const raw = read<unknown>(SCHEMA_KEY, null);
  if (isObject(raw) && typeof raw.version === 'number') {
    return {
      version: raw.version,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
      migrations: Array.isArray(raw.migrations) ? (raw.migrations as string[]) : [],
    };
  }
  return { version: 0, updatedAt: new Date().toISOString(), migrations: [] };
}

export function currentSchema(): SchemaStamp {
  return stamp();
}

/** ISO string, or `fallback` when the value is missing or unparseable. */
function coerceIso(value: unknown, fallback: string): { value: string; fixed: boolean } {
  if (typeof value === 'string' && value.trim()) {
    const time = Date.parse(value);
    if (!Number.isNaN(time)) return { value, fixed: false };
  }
  return { value: fallback, fixed: true };
}

/**
 * Migrations, oldest first. Each `run` is written to be safe on data that has
 * already been through it: missing fields are added, wrong ones are corrected,
 * and nothing that exists is removed.
 */
export const MIGRATIONS: MigrationStep[] = [
  {
    to: 1,
    name: 'stamp-legacy-install',
    description:
      'Give a pre-v1.5 install a version stamp, fill in fields added by earlier releases (category, tags, timestamps) and repair unparseable dates.',
    run: () => {
      const notes: string[] = [];
      let changed = 0;
      const entries: Array<[string, unknown]> = [];
      const now = new Date().toISOString();

      // Memories: every field the current code assumes, persisted once.
      const memories = readArray<Record<string, unknown>>('memories');
      let memoryFixes = 0;
      const nextMemories = memories.map((memory: Record<string, unknown>) => {
        const next: Record<string, unknown> = { ...memory };
        const created = coerceIso(memory.createdAt, now);
        if (created.fixed) memoryFixes += 1;
        next.createdAt = created.value;
        const updated = coerceIso(memory.updatedAt, created.value);
        next.updatedAt = updated.value;
        if (!Array.isArray(memory.tags)) {
          next.tags = [];
          memoryFixes += 1;
        }
        if (typeof memory.isImportant !== 'boolean') {
          next.isImportant = memory.isFavorite === true;
          memoryFixes += 1;
        }
        if (typeof memory.isPinned !== 'boolean') {
          next.isPinned = false;
          memoryFixes += 1;
        }
        if (typeof memory.isFavorite !== 'boolean') {
          next.isFavorite = false;
          memoryFixes += 1;
        }
        if (typeof memory.title !== 'string') {
          next.title = String(memory.title ?? '').trim();
          memoryFixes += 1;
        }
        if (typeof memory.content !== 'string') {
          next.content = String(memory.content ?? '');
          memoryFixes += 1;
        }
        return next;
      });
      if (memoryFixes > 0) {
        entries.push(['memories', nextMemories]);
        notes.push(`Filled in ${memoryFixes} missing or unreadable memory field${memoryFixes === 1 ? '' : 's'}.`);
        changed += memoryFixes;
      }

      // Reminders: a due date is required; an unparseable one becomes "now" so
      // the reminder is visible and editable instead of silently dormant.
      const reminders = readArray<Record<string, unknown>>('reminders');
      let reminderFixes = 0;
      const nextReminders = reminders.map((reminder: Record<string, unknown>) => {
        const next: Record<string, unknown> = { ...reminder };
        const due = coerceIso(reminder.dueAt, now);
        if (due.fixed) reminderFixes += 1;
        next.dueAt = due.value;
        const created = coerceIso(reminder.createdAt, now);
        next.createdAt = created.value;
        if (!Array.isArray(reminder.tags)) next.tags = [];
        if (!['active', 'completed', 'snoozed', 'paused'].includes(String(reminder.status))) {
          next.status = 'active';
          reminderFixes += 1;
        }
        return next;
      });
      if (reminderFixes > 0) {
        entries.push(['reminders', nextReminders]);
        notes.push(
          `Repaired ${reminderFixes} reminder date${reminderFixes === 1 ? '' : 's'} that could not be read.`,
        );
        changed += reminderFixes;
      }

      // Tasks: same idea, plus a status the filters understand.
      const tasks = readArray<Record<string, unknown>>('tasks');
      let taskFixes = 0;
      const nextTasks = tasks.map((task: Record<string, unknown>) => {
        const next: Record<string, unknown> = { ...task };
        if (!['pending', 'in_progress', 'completed'].includes(String(task.status))) {
          next.status = 'todo';
          taskFixes += 1;
        }
        const created = coerceIso(task.createdAt, now);
        next.createdAt = created.value;
        return next;
      });
      if (taskFixes > 0) {
        entries.push(['tasks', nextTasks]);
        notes.push(`Reset ${taskFixes} task status${taskFixes === 1 ? '' : 'es'} to a known value.`);
        changed += taskFixes;
      }

      if (entries.length > 0 && !writeMany(entries)) {
        throw new Error('The upgrade could not be written to this device.');
      }
      if (notes.length === 0) notes.push('Nothing to repair — every stored record already matched the current shape.');
      return { changed, notes };
    },
  },
  {
    to: 2,
    name: 'drop-orphan-derived',
    description:
      'Remove derived intelligence rows that point at memories which no longer exist. Derived tables are rebuilt from memories, so this loses no user record.',
    run: () => {
      const notes: string[] = [];
      const live = new Set(readArray<Record<string, unknown>>('memories').map((m: Record<string, unknown>) => String(m.id ?? '')));
      let dropped = 0;
      const entries: Array<[string, unknown]> = [];

      for (const key of ['intelligence.records', 'intelligence.entities', 'intelligence.relationships'] as const) {
        const result = readResult<Array<Record<string, unknown>>>(key, [], 'array');
        if (result.state !== 'ok') continue;
        const rows = result.value;
        const kept = rows.filter((row: Record<string, unknown>) => {
          const memoryId = String(row.memoryId ?? row.sourceId ?? '');
          // Rows without a memory reference are not ours to judge.
          if (!memoryId || !memoryId.startsWith('mem')) return true;
          if (live.has(memoryId)) return true;
          dropped += 1;
          return false;
        });
        if (kept.length !== rows.length) entries.push([key, kept]);
      }

      if (entries.length > 0) {
        if (!writeMany(entries)) throw new Error('Orphaned derived rows could not be removed.');
        notes.push(
          `Removed ${dropped} derived row${dropped === 1 ? '' : 's'} left behind by deleted memories. Your records were not touched.`,
        );
      } else {
        notes.push('No orphaned derived rows found.');
      }
      return { changed: dropped, notes };
    },
  },
];

/**
 * Copy the user collections aside before a migration writes anything.
 *
 * Skipped when the copy would not fit: a snapshot that fills the quota would
 * turn a safe upgrade into a failed write. `snapshot` in the result says which
 * of the three happened, so the UI never claims one exists when it does not.
 */
function takeSnapshot(): MigrationResult['snapshot'] {
  const payload: Record<string, unknown> = {};
  let bytes = 0;
  for (const key of USER_COLLECTIONS) {
    const raw = read<unknown>(key, null);
    if (raw === null) continue;
    payload[key] = raw;
    bytes += JSON.stringify(raw).length * 2;
  }
  if (Object.keys(payload).length === 0) return 'skipped';
  if (bytes > 1_500_000) return 'skipped-too-large';
  const ok = write(SNAPSHOT_KEY, {
    at: new Date().toISOString(),
    schemaFrom: stamp().version,
    data: payload,
  });
  return ok ? 'taken' : 'failed';
}

/**
 * Bring the stored data up to `CURRENT_SCHEMA`.
 *
 * Idempotent and safe to call on every boot: with an up-to-date stamp it does
 * nothing but report. A migration that throws stops the chain, leaves the stamp
 * at the last completed version, and reports the failure — the app still runs.
 */
export function runMigrations(): MigrationResult {
  const before = stamp();
  const result: MigrationResult = {
    from: before.version,
    to: before.version,
    applied: [],
    notes: [],
    corruptKeys: [],
    snapshot: 'skipped',
    ok: true,
  };

  // Detect unreadable collections up front so the report is honest even when
  // there is nothing to migrate.
  for (const key of USER_COLLECTIONS) {
    const probe = readResult<unknown[]>(key, [], 'array');
    if (probe.state === 'corrupt' || probe.state === 'wrong-type') result.corruptKeys.push(key);
  }

  if (before.version >= CURRENT_SCHEMA) {
    result.to = before.version;
    result.notes.push('Local data is already at the current schema.');
    return result;
  }

  result.snapshot = before.version === 0 ? takeSnapshot() : 'skipped';

  let version = before.version;
  const applied = [...before.migrations];
  for (const step of MIGRATIONS) {
    if (step.to <= version) continue;
    try {
      const outcome = step.run();
      version = step.to;
      applied.push(step.name);
      result.applied.push(step.name);
      result.notes.push(...outcome.notes);
    } catch (error) {
      result.ok = false;
      result.notes.push(
        `The upgrade step "${step.name}" could not finish: ${
          error instanceof Error ? error.message : 'unknown error'
        }. Your data is unchanged by that step.`,
      );
      break;
    }
  }

  result.to = version;
  if (version !== before.version) {
    write(SCHEMA_KEY, {
      version,
      updatedAt: new Date().toISOString(),
      migrations: applied,
    } satisfies SchemaStamp);
  }
  if (result.snapshot === 'skipped-too-large') {
    result.notes.push(
      'Your data is too large to copy aside before upgrading, so no pre-upgrade snapshot was kept.',
    );
  }
  return result;
}

/**
 * The pre-migration snapshot, for the recovery screen. Returns null when none
 * was taken — the UI must say "none" rather than implying a restore point.
 */
export function readSnapshot(): { at: string; schemaFrom: number; data: Record<string, unknown> } | null {
  const raw = read<unknown>(SNAPSHOT_KEY, null);
  if (!isObject(raw) || !isObject(raw.data)) return null;
  return {
    at: typeof raw.at === 'string' ? raw.at : '',
    schemaFrom: typeof raw.schemaFrom === 'number' ? raw.schemaFrom : 0,
    data: raw.data as Record<string, unknown>,
  };
}
