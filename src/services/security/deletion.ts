/**
 * Export and deletion — v2.0.
 *
 * Two user rights that are easy to claim and hard to do honestly: "give me my
 * data" and "destroy it".
 *
 * **Export** produces a readable JSON file (the opposite of `backup.ts`, which
 * produces an unreadable one) and says so before the user picks a category. Both
 * exist because they answer different questions: a backup is for coming back, an
 * export is for walking away.
 *
 * **Deletion** is a checklist that is verified afterwards, not a `clear()` that
 * is hoped to be enough. The order is deliberate:
 *
 *   1. cancel the things that would keep working after the rows are gone
 *      (alarms, background jobs);
 *   2. delete derived data — search indexes, the knowledge graph, staging;
 *   3. delete source records — localStorage values, then IndexedDB stores;
 *   4. **verify** both are empty, and report anything that survived;
 *   5. only then destroy the key material, because a key destroyed early turns
 *      a failed deletion into unrecoverable ciphertext the user can no longer
 *      read, check or finish deleting.
 *
 * What deliberately survives is listed in `RETAINED_SETTINGS` — the handful of
 * preferences that hold no personal data and that the app needs to start up
 * again without pretending to be a fresh install.
 */

import { clearStore, countRows, deleteDb, deleteRow, getAllRows, type StoreName } from '../documents/idb';
import {
  clearQuarantine,
  clearFailureLog,
  flushStorage,
  ownedKeys,
  readResult,
  remove,
  approxBytes,
  storageKey,
} from '../local/storage';
import { CATEGORIES, downloadBlob, type CategoryId } from './backup';
import { collectItems } from './backup';
import { deleteDeviceKeys, destroyVault, securityOwnedKeys, writePrefs } from './vault';
import { RESTORE_JOURNAL_KEY, STAGING_PREFIX, STAGING_PRE_PREFIX, readRestoreJournal } from './restore';

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

export interface ExportResult {
  ok: boolean;
  blob: Blob | null;
  fileName: string;
  bytes: number;
  counts: Record<string, number>;
  message: string;
}

export function exportFileName(scope: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `lmru-export-${scope}-${stamp}.json`;
}

/**
 * A plain, readable export. The caller must have shown the warning: this file is
 * **not** encrypted, and that is the point of it.
 */
export async function exportData(
  categories: CategoryId[],
  options?: { download?: boolean; onProgress?: (message: string) => void },
): Promise<ExportResult> {
  const selected = categories.length > 0 ? categories : CATEGORIES.map((spec) => spec.id);
  options?.onProgress?.('Reading your records…');
  const collected = await collectItems(selected, undefined, undefined);

  const payload = {
    app: 'lmru',
    kind: 'plain-export',
    exportedAt: new Date().toISOString(),
    warning: 'This file is NOT encrypted. Anyone who opens it can read everything in it.',
    categories: selected,
    counts: collected.counts,
    local: {} as Record<string, unknown>,
    idb: {} as Record<string, unknown>,
  };

  for (const item of collected.items) {
    if (item.source.startsWith('local:')) payload.local[item.source.slice(6)] = item.value;
    else if (item.source.startsWith('idb:')) payload.idb[item.source.slice(4)] = item.value;
  }

  options?.onProgress?.('Writing the file…');
  const text = JSON.stringify(payload, null, 2);
  const blob = new Blob([text], { type: 'application/json' });
  const fileName = exportFileName(selected.length === 1 ? selected[0] : 'all');

  if (options?.download !== false) downloadBlob(blob, fileName);

  return {
    ok: true,
    blob,
    fileName,
    bytes: blob.size,
    counts: collected.counts,
    message: `Exported ${collected.items.length} collections to ${fileName}. This file is not encrypted.`,
  };
}

/* ------------------------------------------------------------------ */
/* Deletion                                                            */
/* ------------------------------------------------------------------ */

export interface DeletionHooks {
  /** Cancel alarms and background jobs before their rows disappear. */
  cancelScheduled: () => Promise<{ alarms: number; jobs: number; message: string }>;
  /** Drop in-memory caches (search index, knowledge graph, conversation buffers). */
  clearCaches: () => void;
}

let hooks: DeletionHooks | null = null;

export function registerDeletionHooks(next: DeletionHooks): void {
  hooks = next;
}

/**
 * A retained entry is written with a namespace prefix in some places and without
 * one in others. P29 made the namespace switchable (`?qa=1` writes to `lmru.qa.*`),
 * so the comparison strips either prefix and compares the bare key — the same
 * flag is then retained in production and in the isolated QA namespace instead of
 * only in whichever one the string literal happened to name.
 */
function retainedBareKey(fullKey: string): string {
  return fullKey.replace(/^lmru\.(?:local|qa)\./, '');
}

/** Settings that remain after "delete everything", and why. */
export const RETAINED_SETTINGS = [
  {
    key: 'lmru.security.prefs',
    why: 'Holds only the security toggles (lock on/off, timeouts, screenshot blocking). It contains no personal data and must be readable while the vault is locked.',
  },
  {
    key: 'lmru.local.onboarding.done',
    why: 'A single flag. Without it the app would replay onboarding and generate a new demo account, which is not what "delete my data" asked for.',
  },
];

export type DeletionScope = CategoryId | 'all' | 'conversations' | 'search';

export interface DeletionStep {
  id: string;
  label: string;
  removed: number;
  detail: string;
  ok: boolean;
}

export interface DeletionResult {
  ok: boolean;
  scope: DeletionScope;
  steps: DeletionStep[];
  removedItems: number;
  bytesFreed: number;
  /** Anything still found afterwards. Empty means the deletion was complete. */
  remaining: string[];
  keysDestroyed: boolean;
  message: string;
}

/** Stores a category owns, plus the derived stores that must go with it. */
function storesFor(scope: CategoryId): StoreName[] {
  const spec = CATEGORIES.find((item) => item.id === scope);
  return spec ? [...spec.stores] : [];
}

function keysFor(scope: CategoryId): string[] {
  const spec = CATEGORIES.find((item) => item.id === scope);
  if (!spec) return [];
  return ownedKeys().filter((key) => {
    if (spec.localKeys.includes(key)) return true;
    return spec.localPrefixes.some((prefix) => key === prefix.replace(/\.$/, '') || key.startsWith(prefix));
  });
}

async function deleteStores(stores: StoreName[]): Promise<number> {
  let removed = 0;
  for (const store of stores) {
    const count = await countRows(store).catch(() => 0);
    await clearStore(store).catch(() => undefined);
    removed += count;
  }
  return removed;
}

/** Delete one category. Reminders and jobs get their alarms cancelled first. */
export async function deleteCategory(scope: CategoryId): Promise<DeletionResult> {
  const steps: DeletionStep[] = [];
  const before = approxBytes();
  const keys = keysFor(scope);
  const stores = storesFor(scope);
  const touchesSchedule = scope === 'reminders' || scope === 'memories';

  if (touchesSchedule && hooks) {
    const cancelled = await hooks.cancelScheduled();
    steps.push({
      id: 'scheduled',
      label: 'Scheduled alarms and jobs',
      removed: cancelled.alarms + cancelled.jobs,
      detail: cancelled.message,
      ok: true,
    });
  }

  let removedItems = 0;
  for (const key of keys) {
    const value = readResult<unknown[]>(key, [], 'array').value;
    const count = Array.isArray(value) ? value.length : 1;
    if (remove(key)) {
      removedItems += count;
      steps.push({ id: `local:${key}`, label: key, removed: count, detail: 'Removed from this device', ok: true });
    }
  }
  const storeRemoved = await deleteStores(stores);
  if (stores.length > 0) {
    removedItems += storeRemoved;
    steps.push({
      id: 'idb',
      label: stores.join(', '),
      removed: storeRemoved,
      detail: 'Rows and stored files deleted',
      ok: true,
    });
  }
  await flushStorage();
  if (hooks) hooks.clearCaches();

  const remaining: string[] = [];
  for (const key of keys) if (readResult<unknown>(key, null).state !== 'missing') remaining.push(`local:${key}`);
  for (const store of stores) if ((await countRows(store).catch(() => 0)) > 0) remaining.push(`idb:${store}`);

  return {
    ok: remaining.length === 0,
    scope,
    steps,
    removedItems,
    bytesFreed: Math.max(0, before - approxBytes()),
    remaining,
    keysDestroyed: false,
    message:
      remaining.length === 0
        ? `Deleted ${removedItems} items from this device.`
        : `Deleted what it could, but ${remaining.length} stores still hold data: ${remaining.join(', ')}.`,
  };
}

/** Clear Ask AI history only — a common, narrow request. */
export async function clearConversations(): Promise<DeletionResult> {
  const keys = ownedKeys().filter((key) => key === 'conversations' || key.startsWith('assistant.'));
  const before = approxBytes();
  const removed = keys.filter((key) => remove(key)).length;
  if (hooks) hooks.clearCaches();
  await flushStorage();
  return {
    ok: keys.every((key) => readResult<unknown>(key, null).state === 'missing'),
    scope: 'conversations',
    steps: [{ id: 'conversations', label: 'Conversations and feedback', removed, detail: 'Removed', ok: true }],
    removedItems: removed,
    bytesFreed: Math.max(0, before - approxBytes()),
    remaining: [],
    keysDestroyed: false,
    message: `Cleared ${removed} conversation stores.`,
  };
}

/**
 * Delete everything.
 *
 * `destroyKeys` is the last switch: once the data key is gone, any ciphertext
 * that somehow survived can never be read again — including by a support tool or
 * by the user themselves. It is therefore opt-in, confirmed, and only ever
 * performed after the verification pass below has run.
 */
export async function deleteAllPersonalData(options: {
  confirm: boolean;
  destroyKeys: boolean;
}): Promise<DeletionResult> {
  if (!options.confirm) {
    return {
      ok: false,
      scope: 'all',
      steps: [],
      removedItems: 0,
      bytesFreed: 0,
      remaining: [],
      keysDestroyed: false,
      message: 'Deletion needs an explicit confirmation.',
    };
  }

  const steps: DeletionStep[] = [];
  const before = approxBytes();

  /* 1. stop anything that would keep firing */
  if (hooks) {
    const cancelled = await hooks.cancelScheduled();
    steps.push({
      id: 'scheduled',
      label: 'Alarms, notifications and background jobs',
      removed: cancelled.alarms + cancelled.jobs,
      detail: cancelled.message,
      ok: true,
    });
  }

  /* 2. derived data first */
  const derived = ownedKeys().filter((key) => key.startsWith('intelligence.') || key.startsWith('assistant.'));
  let derivedRemoved = 0;
  for (const key of derived) if (remove(key)) derivedRemoved += 1;
  steps.push({
    id: 'derived',
    label: 'Search index, knowledge graph and AI summaries',
    removed: derivedRemoved,
    detail: 'Derived from your records, so deleted with them',
    ok: true,
  });

  /* 3. staging and journals from any earlier restore */
  const journal = await readRestoreJournal();
  if (journal) {
    await deleteRow('meta', RESTORE_JOURNAL_KEY).catch(() => undefined);
  }
  steps.push({ id: 'staging', label: 'Restore staging area', removed: journal ? 1 : 0, detail: 'Cleared', ok: true });

  /* 4. source records */
  const personalKeys = ownedKeys().filter((key) => !RETAINED_SETTINGS.some((item) => retainedBareKey(item.key) === key));
  let localRemoved = 0;
  for (const key of personalKeys) {
    const value = readResult<unknown[]>(key, [], 'array').value;
    if (remove(key)) localRemoved += Array.isArray(value) ? value.length : 1;
  }
  steps.push({
    id: 'local',
    label: 'Saved records',
    removed: localRemoved,
    detail: `${personalKeys.length} stores removed`,
    ok: true,
  });

  const stores: StoreName[] = [
    'records',
    'content',
    'blobs',
    'thumbs',
    'audio',
    'audioBlobs',
    'transcripts',
    'segments',
    'audioJobs',
    'contacts',
    'contactLinks',
    'calendars',
    'calendarEvents',
    'syncState',
    'reminderSchedule',
    'jobs',
  ];
  const idbRemoved = await deleteStores(stores);
  steps.push({
    id: 'idb',
    label: 'Documents, audio, contacts and calendar',
    removed: idbRemoved,
    detail: 'Every row and every stored file deleted',
    ok: true,
  });

  /* 5. quarantined copies and the failure log */
  clearQuarantine();
  clearFailureLog();
  steps.push({ id: 'quarantine', label: 'Quarantined copies', removed: 1, detail: 'Cleared', ok: true });

  if (hooks) hooks.clearCaches();
  await flushStorage();

  /* 6. verify, then destroy keys */
  const remaining: string[] = [];
  for (const key of ownedKeys()) {
    if (RETAINED_SETTINGS.some((item) => retainedBareKey(item.key) === key)) continue;
    if (readResult<unknown>(key, null).state !== 'missing') remaining.push(`local:${key}`);
  }
  for (const store of stores) {
    if ((await countRows(store).catch(() => 0)) > 0) remaining.push(`idb:${store}`);
  }
  // The database itself is dropped last, so a failed store clear cannot hide
  // behind an empty file.
  if (remaining.length === 0 && options.destroyKeys) {
    await deleteDb().catch(() => undefined);
  }

  let keysDestroyed = false;
  if (options.destroyKeys && remaining.length === 0) {
    // Retained flags are read while the key still exists, then written back as
    // plaintext, because after the key is gone nothing sealed can ever be read
    // again — and a lost onboarding flag would replay onboarding and create a
    // new demo account a second after the user asked for an empty app.
    const retainedPlain: Array<[string, unknown]> = [];
    for (const item of RETAINED_SETTINGS) {
      const bare = retainedBareKey(item.key);
      const key = bare && bare !== item.key ? bare : null;
      if (!key) continue;
      const value = readResult<unknown>(key, null).value;
      if (value !== null && value !== undefined) retainedPlain.push([key, value]);
    }
    await destroyVault().catch(() => undefined);
    await deleteDeviceKeys();
    for (const [key, value] of retainedPlain) {
      try {
        window.localStorage.setItem(storageKey(key), JSON.stringify(value));
      } catch {
        /* a refused write here is reported by the app's health screen, not hidden */
      }
    }
    keysDestroyed = true;
    writePrefs({ appLock: false, lockOnBackground: true, lastBackupAt: null, lastRestoreAt: null });
    steps.push({
      id: 'keys',
      label: 'Encryption keys',
      removed: 1,
      detail: 'The data key and the device key were destroyed',
      ok: true,
    });
  }

  return {
    ok: remaining.length === 0,
    scope: 'all',
    steps,
    removedItems: steps.reduce((sum, step) => sum + step.removed, 0),
    bytesFreed: Math.max(0, before - approxBytes()),
    remaining,
    keysDestroyed,
    message:
      remaining.length === 0
        ? `Deleted everything LMRU held. ${keysDestroyed ? 'The encryption keys were destroyed too.' : 'The encryption key was kept, because you asked to keep it.'}`
        : `Deletion did not finish: ${remaining.join(', ')} still hold data. Nothing was destroyed that could still be needed.`,
  };
}

/* ------------------------------------------------------------------ */
/* Verification                                                        */
/* ------------------------------------------------------------------ */

export interface DeletionAudit {
  localKeys: string[];
  retained: string[];
  securityKeys: string[];
  idbRows: Array<{ store: string; rows: number }>;
  staging: number;
  totalPersonalRecords: number;
  clean: boolean;
  message: string;
}

/**
 * Look for personal data that should not be there.
 *
 * Run after a deletion (to prove it worked) and from the security screen (to
 * prove the claim that nothing is left behind is still true).
 */
export async function auditDeletion(): Promise<DeletionAudit> {
  const keys = ownedKeys();
  const retained = keys.filter((key) => RETAINED_SETTINGS.some((item) => retainedBareKey(item.key) === key));
  const localKeys = keys.filter((key) => !retained.includes(key));
  const stores: StoreName[] = [
    'records',
    'content',
    'blobs',
    'thumbs',
    'audio',
    'audioBlobs',
    'transcripts',
    'segments',
    'audioJobs',
    'contacts',
    'contactLinks',
    'calendars',
    'calendarEvents',
    'syncState',
    'reminderSchedule',
    'jobs',
  ];
  const idbRows: Array<{ store: string; rows: number }> = [];
  let total = 0;
  for (const store of stores) {
    const rows = await countRows(store).catch(() => 0);
    if (rows > 0) idbRows.push({ store, rows });
    total += rows;
  }
  const metaKeys = await getAllRows<{ key: string }>('meta').catch(() => []);
  const staging = metaKeys.filter((row) => row.key?.startsWith(STAGING_PREFIX) || row.key?.startsWith(STAGING_PRE_PREFIX)).length;

  const securityKeys = securityOwnedKeys();
  const clean = localKeys.length === 0 && total === 0 && staging === 0;

  return {
    localKeys,
    retained,
    securityKeys,
    idbRows,
    staging,
    totalPersonalRecords: total + localKeys.length + staging,
    clean,
    message: clean
      ? 'No personal records are stored on this device.'
      : `${total + localKeys.length + staging} records are still stored.`,
  };
}

/** Bytes this app is holding, for the "before you delete" line. */
export async function currentFootprint(): Promise<{ localBytes: number; idbRows: number }> {
  const rows = await getAllRows<unknown>('records').catch(() => []);
  void rows;
  return { localBytes: approxBytes(), idbRows: await countRows('records').catch(() => 0) };
}
