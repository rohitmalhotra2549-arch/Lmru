/**
 * Undoable deletion — v1.5.
 *
 * Deleting a memory used to be final: the record, its derived rows and any
 * reminder link were gone the moment the button was pressed. A mis-tap on a
 * phone is easy, so a delete now leaves a **recovery point** behind:
 *
 *   · the full record(s) are copied to `recovery.deleted` (bounded, newest 10
 *     events) *before* the delete runs;
 *   · the UI offers **Undo** in the toast for the next few seconds;
 *   · Settings → Data & recovery lists recent deletions, so an undo is still
 *     possible after the toast has gone or the app was reloaded.
 *
 * The copy is a safety net, not a trash bin: it is capped at 10 events / 400 kB
 * so it can never be the reason storage fills up. Nothing here re-creates derived
 * intelligence rows directly — the caller re-indexes after a restore.
 */

import type { DeletionSnapshot, Memory, Reminder, Task } from '../../types';

export type { DeletionSnapshot };
import { readArray, uid, write } from '../local/storage';

export const DELETED_KEY = 'recovery.deleted';
const MAX_EVENTS = 10;
const MAX_BYTES = 400_000;

export type DeletionKind = 'memory' | 'reminder' | 'task';

export function listDeletions(): DeletionSnapshot[] {
  return readArray<DeletionSnapshot>(DELETED_KEY).sort((a, b) => b.at.localeCompare(a.at));
}

function persist(events: DeletionSnapshot[]): boolean {
  // Newest first, bounded by count and by total size.
  const kept: DeletionSnapshot[] = [];
  let bytes = 0;
  for (const event of events.slice(0, MAX_EVENTS)) {
    const size = JSON.stringify(event).length * 2;
    if (bytes + size > MAX_BYTES) break;
    kept.push(event);
    bytes += size;
  }
  return write(DELETED_KEY, kept);
}

/**
 * Record what is about to be deleted. Call this BEFORE the delete; if the copy
 * cannot be stored the caller should tell the user rather than deleting blind.
 */
export function captureDeletion(input: {
  kind: DeletionKind;
  memories?: Memory[];
  reminders?: Reminder[];
  tasks?: Task[];
}): DeletionSnapshot {
  const memories = input.memories ?? [];
  const reminders = input.reminders ?? [];
  const tasks = input.tasks ?? [];
  const count = memories.length + reminders.length + tasks.length;
  const event: DeletionSnapshot = {
    id: uid('del'),
    kind: input.kind,
    at: new Date().toISOString(),
    label:
      memories.length > 0
        ? `${memories.length} memor${memories.length === 1 ? 'y' : 'ies'}`
        : reminders.length > 0
          ? `${reminders.length} reminder${reminders.length === 1 ? '' : 's'}`
          : `${tasks.length} task${tasks.length === 1 ? '' : 's'}`,
    memories,
    reminders,
    tasks,
    // Reminder links are captured so the restore can put the reminder back on
    // the memory it belonged to instead of leaving it unlinked.
    unlinkedReminders: reminders.length > 0 ? [] : [],
  };
  if (count === 0) return event;
  persist([event, ...listDeletions().filter((row) => row.id !== event.id)]);
  return event;
}

export interface RestoreResult {
  ok: boolean;
  restored: number;
  message: string;
  memoryIds: string[];
}

/**
 * Put a captured deletion back.
 *
 * Restores by id: an id that is already present is left alone (the user may
 * have re-created it), and the record is written back verbatim otherwise.
 */
export function restoreDeletion(snapshotId: string): RestoreResult {
  const events = listDeletions();
  const event = events.find((row) => row.id === snapshotId);
  if (!event) {
    return { ok: false, restored: 0, message: 'That deletion is no longer in the recovery list.', memoryIds: [] };
  }

  let restored = 0;
  const memoryIds: string[] = [];

  const restoreCollection = <T extends { id: string }>(
    key: string,
    rows: T[],
  ): boolean => {
    if (rows.length === 0) return true;
    const current = readArray<T>(key);
    const ids = new Set(current.map((row) => row.id));
    const incoming = rows.filter((row) => !ids.has(row.id));
    if (incoming.length === 0) return true;
    if (!write(key, [...current, ...incoming])) return false;
    restored += incoming.length;
    if (key === 'memories') memoryIds.push(...incoming.map((row) => row.id));
    return true;
  };

  /**
   * A deleted memory took the `memoryId` link off any reminder that pointed at
   * it. Put those links back, on reminders that still exist.
   */
  const relinkReminders = (): boolean => {
    const captured = event.reminders.filter((reminder) => reminder.memoryId);
    if (captured.length === 0) return true;
    const live = readArray<Reminder>('reminders');
    let changed = 0;
    const next = live.map((reminder) => {
      const original = captured.find((row) => row.id === reminder.id);
      if (!original || reminder.memoryId) return reminder;
      changed += 1;
      return { ...reminder, memoryId: original.memoryId };
    });
    if (changed === 0) return true;
    return write('reminders', next);
  };

  const ok =
    restoreCollection('memories', event.memories) &&
    restoreCollection('reminders', event.reminders) &&
    restoreCollection('tasks', event.tasks) &&
    relinkReminders();

  if (!ok) {
    return {
      ok: false,
      restored: 0,
      message: 'The records could not be written back — this device refused the write. Export a backup first.',
      memoryIds: [],
    };
  }

  persist(events.filter((row) => row.id !== snapshotId));
  return {
    ok: true,
    restored,
    message:
      restored > 0
        ? `Restored ${event.label}.`
        : 'Nothing to restore — that record is already back on this device.',
    memoryIds,
  };
}

/** Forget one recovery point (the user has decided not to restore it). */
export function forgetDeletion(snapshotId: string): boolean {
  return persist(listDeletions().filter((row) => row.id !== snapshotId));
}

export function clearDeletions(): void {
  write(DELETED_KEY, []);
}
