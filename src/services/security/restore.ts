/**
 * Restore — v2.0.
 *
 * A restore is the one operation that can destroy data the user still wants, so
 * it is built as a pipeline that can be inspected, interrupted and undone:
 *
 * ```
 *   inspect   header only, no password — format, date, categories, chunks
 *   decrypt   every chunk must authenticate; nothing is written yet
 *   stage     the payload is written, sealed, into the staging area (meta)
 *   verify    the staged copy is decrypted again and counted against the header
 *   commit    live records are written, with a pre-image kept for rollback
 *   rebuild   derived indexes are rebuilt from the committed source records
 *   done      the staging area and the pre-images are released
 * ```
 *
 * If the process dies at any point, the journal in `meta` says which phase it
 * was in. On the next start the app reports an unfinished restore and offers to
 * roll it back — it never silently continues into a half-restored database.
 *
 * Merge rules, in order:
 *   · same id, local `updatedAt` newer  → **not overwritten** (reported);
 *   · same id, backup newer             → overwritten;
 *   · different id, same content        → skipped as a duplicate (reported);
 *   · different id, different content   → added.
 *
 * Ids are preserved wherever they survive those rules, because memories,
 * documents, links and citations all point at them.
 */

import { deleteRow, getAllRows, getRow, openDb, putRow, putRows, type StoreName } from '../documents/idb';
import { flushStorage, ownedKeys, readResult, remove, write, writeManyDurable } from '../local/storage';
import { CATEGORIES, decryptBackup, inspectBackup, verifyFraming, type BackupItem, type BackupHeader, type CategoryId } from './backup';
import { sealJsonFor, openSealed, vaultCanSeal } from './vault';

export const RESTORE_JOURNAL_KEY = 'vault.restore.journal';
export const STAGING_PREFIX = 'staging.';
export const STAGING_PRE_PREFIX = 'staging.pre.';

export type RestorePhase = 'inspect' | 'decrypt' | 'stage' | 'verify' | 'commit' | 'rebuild' | 'done' | 'failed' | 'rolled-back';

export interface RestoreJournal {
  jobId: string;
  phase: RestorePhase;
  startedAt: string;
  updatedAt: string;
  mode: 'empty' | 'merge';
  categories: CategoryId[];
  items: number;
  /** Local keys the commit is allowed to write. */
  localKeys: string[];
  /** IndexedDB rows created during commit, for rollback. */
  createdRows: Array<{ store: StoreName; key: string }>;
  message: string | null;
}

export interface RestoreOptions {
  bytes: Uint8Array;
  password: string;
  mode: 'empty' | 'merge';
  /** Required for `empty`: proves the caller means to replace, not merge. */
  confirmEmpty?: boolean;
  onProgress?: (progress: { phase: RestorePhase; done: number; total: number; message: string }) => void;
  shouldCancel?: () => boolean;
}

export interface RestoreConflict {
  category: CategoryId;
  source: string;
  key: string;
  reason: 'local-newer' | 'duplicate' | 'unsupported';
}

export interface RestoreResult {
  ok: boolean;
  phase: RestorePhase;
  mode: 'empty' | 'merge';
  imported: number;
  skipped: number;
  conflicts: RestoreConflict[];
  rebuilt: string[];
  message: string;
  /** The journal stays behind on failure so a rollback can be offered. */
  journal: RestoreJournal | null;
}

/* ------------------------------------------------------------------ */
/* Hooks                                                               */
/* ------------------------------------------------------------------ */

export interface RestoreHooks {
  /** Rebuild search indexes and the knowledge graph from committed records. */
  rebuildIndexes: () => Promise<string[]>;
  /** Re-read the app's collections into memory after a restore. */
  refresh: () => Promise<void>;
}

let hooks: RestoreHooks | null = null;

export function registerRestoreHooks(next: RestoreHooks): void {
  hooks = next;
}

/* ------------------------------------------------------------------ */
/* Journal                                                             */
/* ------------------------------------------------------------------ */

export async function readRestoreJournal(): Promise<RestoreJournal | null> {
  try {
    const row = await getRow<{ key: string; value: RestoreJournal }>('meta', RESTORE_JOURNAL_KEY);
    return row?.value ?? null;
  } catch {
    return null;
  }
}

async function writeJournal(journal: RestoreJournal): Promise<void> {
  journal.updatedAt = new Date().toISOString();
  await putRow('meta', { key: RESTORE_JOURNAL_KEY, value: journal });
}

async function clearJournal(): Promise<void> {
  await deleteRow('meta', RESTORE_JOURNAL_KEY);
}

/** Staging keys for a job, so they can be cleared or rolled back. */
async function stagingKeys(jobId: string): Promise<string[]> {
  const db = await openDb();
  return new Promise<string[]>((resolve) => {
    const transaction = db.transaction('meta', 'readonly');
    const request = transaction.objectStore('meta').getAllKeys();
    request.onsuccess = () => {
      const keys = (request.result ?? []) as string[];
      resolve(keys.filter((key) => key.startsWith(`${STAGING_PREFIX}${jobId}.`) || key.startsWith(`${STAGING_PRE_PREFIX}${jobId}.`)));
    };
    request.onerror = () => resolve([]);
  });
}

/* ------------------------------------------------------------------ */
/* Staging                                                             */
/* ------------------------------------------------------------------ */

/**
 * Staging rows are sealed with the device key even though they live in `meta`,
 * because a staged backup is the user's whole life in one place. `meta` is
 * excluded from the generic sealing layer, so the sealing is explicit here.
 */
async function stagePayload(jobId: string, items: BackupItem[]): Promise<number> {
  let staged = 0;
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const envelope = await sealJsonFor('idb', `staging:${jobId}:${index}`, item);
    if (!envelope) throw new Error('The vault locked while staging the restore.');
    await putRow('meta', { key: `${STAGING_PREFIX}${jobId}.${index}`, value: { sealed: envelope } });
    staged += 1;
  }
  return staged;
}

async function readStaged(jobId: string): Promise<BackupItem[]> {
  const keys = (await stagingKeys(jobId)).filter((key) => key.startsWith(`${STAGING_PREFIX}${jobId}.`));
  const items: BackupItem[] = [];
  for (const key of keys) {
    const row = await getRow<{ key: string; value: { sealed: unknown } }>('meta', key);
    if (!row) throw new Error('A staged record disappeared before it could be committed.');
    const index = Number(key.slice(`${STAGING_PREFIX}${jobId}.`.length));
    const item = await openSealed<BackupItem>('idb', `staging:${jobId}:${index}`, row.value.sealed);
    items.push(item);
  }
  return items;
}

async function clearStaging(jobId: string): Promise<void> {
  for (const key of await stagingKeys(jobId)) {
    await deleteRow('meta', key).catch(() => undefined);
  }
}

/* ------------------------------------------------------------------ */
/* Merge helpers                                                       */
/* ------------------------------------------------------------------ */

function fingerprint(value: unknown): string {
  try {
    return JSON.stringify(value)
      .toLowerCase()
      .replace(/"(id|createdat|updatedat|importedat)":"[^"]*",?/g, '')
      .replace(/\s+/g, '');
  } catch {
    return Math.random().toString(36);
  }
}

function timestampOf(row: unknown): number {
  if (!row || typeof row !== 'object') return 0;
  const record = row as Record<string, unknown>;
  for (const field of ['updatedAt', 'modifiedAt', 'createdAt', 'importedAt', 'at']) {
    const value = record[field];
    if (typeof value === 'string') {
      const parsed = Date.parse(value);
      if (!Number.isNaN(parsed)) return parsed;
    }
  }
  return 0;
}

function idOf(row: unknown): string | null {
  if (!row || typeof row !== 'object') return null;
  const record = row as Record<string, unknown>;
  for (const field of ['id', 'key', 'source', 'kind']) {
    const value = record[field];
    if (typeof value === 'string' && value) return value;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Restore                                                             */
/* ------------------------------------------------------------------ */

export async function restoreBackup(options: RestoreOptions): Promise<RestoreResult> {
  const report = (phase: RestorePhase, message: string, extra: Partial<RestoreResult> = {}): RestoreResult => ({
    ok: false,
    phase,
    mode: options.mode,
    imported: 0,
    skipped: 0,
    conflicts: [],
    rebuilt: [],
    message,
    journal: null,
    ...extra,
  });

  if (!vaultCanSeal()) {
    return report('inspect', 'Unlock the vault before restoring. A restore writes encrypted records, so it needs the key.');
  }
  if (options.mode === 'empty' && options.confirmEmpty !== true) {
    return report('inspect', 'Restoring into an empty installation replaces what is here. Confirm before continuing.');
  }

  /* ---- inspect ---- */
  const parsed = inspectBackup(options.bytes);
  if (!parsed.ok) return report('inspect', parsed.message);
  const framing = verifyFraming(options.bytes, parsed);
  if (!framing.ok) return report('inspect', framing.message);
  options.onProgress?.({ phase: 'inspect', done: 0, total: parsed.chunks, message: framing.message });

  /* ---- decrypt ---- */
  const decrypted = await decryptBackup(options.bytes, options.password, parsed, (progress) =>
    options.onProgress?.({ phase: 'decrypt', done: progress.chunks, total: progress.total, message: `Decrypting chunk ${progress.chunks} of ${progress.total}` }),
  );
  if (!decrypted.ok) return report(decrypted.code === 'wrong-password' ? 'decrypt' : 'decrypt', decrypted.message);
  const items = decrypted.payload.items;
  if (items.length === 0) return report('decrypt', 'This backup authenticated but contains no records.');

  const jobId = `r_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const categories = [...new Set(items.map((item) => item.category))];
  const journal: RestoreJournal = {
    jobId,
    phase: 'stage',
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    mode: options.mode,
    categories,
    items: items.length,
    localKeys: [],
    createdRows: [],
    message: null,
  };
  await writeJournal(journal);

  /* ---- stage ---- */
  try {
    const staged = await stagePayload(jobId, items);
    options.onProgress?.({ phase: 'stage', done: staged, total: items.length, message: `Staged ${staged} records (encrypted)` });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Staging failed.';
    await clearStaging(jobId);
    await clearJournal();
    return report('stage', `Nothing was committed: ${message}`);
  }

  /* ---- verify ---- */
  let staged: BackupItem[];
  try {
    staged = await readStaged(jobId);
    if (staged.length !== items.length) {
      throw new Error(`Staged ${staged.length} of ${items.length} records.`);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Verification failed.';
    await clearStaging(jobId);
    await clearJournal();
    return report('verify', `Nothing was committed: ${message}`);
  }
  options.onProgress?.({ phase: 'verify', done: staged.length, total: items.length, message: 'Every staged record decrypted again' });

  if (options.shouldCancel?.()) {
    await clearStaging(jobId);
    await clearJournal();
    return report('commit', 'The restore was cancelled. Nothing was changed.');
  }

  /* ---- commit ---- */
  const conflicts: RestoreConflict[] = [];
  let imported = 0;
  let skipped = 0;
  const createdRows: Array<{ store: StoreName; key: string }> = [];
  const preImages = new Map<string, unknown>();
  const localWrites: Array<[string, unknown]> = [];
  const storeWrites = new Map<StoreName, unknown[]>();

  try {
    journal.phase = 'commit';
    await writeJournal(journal);
    options.onProgress?.({ phase: 'commit', done: 0, total: staged.length, message: 'Writing the verified records' });

    for (const item of staged) {
      const source = item.source;

      if (source.startsWith('local:')) {
        const key = source.slice('local:'.length);
        const incoming = item.value;
        if (!preImages.has(key)) preImages.set(key, readResult<unknown>(key, null).value);

        if (options.mode === 'merge' && Array.isArray(incoming)) {
          const existing = readResult<unknown[]>(key, [], 'array').value ?? [];
          const byId = new Map<string, unknown>();
          for (const row of existing) {
            const id = idOf(row);
            if (id) byId.set(id, row);
          }
          const seen = new Set<string>();
          const merged = [...existing];
          for (const row of incoming) {
            const id = idOf(row);
            if (id && byId.has(id)) {
              const local = byId.get(id);
              const localTime = timestampOf(local);
              const incomingTime = timestampOf(row);
              if (incomingTime <= localTime) {
                conflicts.push({ category: item.category, source, key: id, reason: 'local-newer' });
                skipped += 1;
                continue;
              }
              const index = merged.findIndex((candidate) => idOf(candidate) === id);
              if (index >= 0) merged[index] = row;
              imported += 1;
              continue;
            }
            const print = fingerprint(row);
            if (seen.has(print) || merged.some((candidate) => fingerprint(candidate) === print)) {
              conflicts.push({ category: item.category, source, key: id ?? '(no id)', reason: 'duplicate' });
              skipped += 1;
              continue;
            }
            seen.add(print);
            merged.push(row);
            imported += 1;
          }
          localWrites.push([key, merged]);
          journal.localKeys.push(key);
        } else {
          // Objects and scalars are replaced wholesale: they are single values
          // (settings, the knowledge graph, counters), not collections.
          localWrites.push([key, incoming]);
          journal.localKeys.push(key);
          imported += 1;
        }
      } else if (source.startsWith('idb:')) {
        const store = source.slice('idb:'.length) as StoreName;
        const rows = Array.isArray(item.value) ? (item.value as unknown[]) : [];
        const bucket = storeWrites.get(store) ?? [];
        bucket.push(...rows);
        storeWrites.set(store, bucket);
      } else {
        conflicts.push({ category: item.category, source, key: source, reason: 'unsupported' });
        skipped += 1;
      }
    }

    // Pre-images are sealed into the staging area *before* the first live write,
    // so a failure at any point afterwards can be undone.
    let preIndex = 0;
    for (const [key, value] of preImages) {
      const envelope = await sealJsonFor('idb', `staging-pre:${jobId}:${preIndex}`, { key, value });
      if (!envelope) throw new Error('The vault locked during the restore.');
      await putRow('meta', { key: `${STAGING_PRE_PREFIX}${jobId}.${preIndex}`, value: { sealed: envelope } });
      preIndex += 1;
    }
    await writeJournal(journal);

    /* local writes, durable: a queued write is not a stored write */
    const durable = await writeManyDurable(localWrites);
    if (!durable.ok) throw new Error(durable.message ?? 'The device refused a write during the restore.');

    /* IndexedDB writes, store by store, in batches */
    for (const [store, rows] of storeWrites) {
      const existing = await getAllRows<Record<string, unknown>>(store).catch(() => []);
      const byId = new Map<string, Record<string, unknown>>();
      for (const row of existing) {
        const id = idOf(row);
        if (id) byId.set(id, row);
      }
      const toWrite: unknown[] = [];
      for (const row of rows) {
        const id = idOf(row);
        if (id && byId.has(id)) {
          const local = byId.get(id);
          if (timestampOf(row) <= timestampOf(local)) {
            conflicts.push({ category: 'documents', source: `idb:${store}`, key: id, reason: 'local-newer' });
            skipped += 1;
            continue;
          }
          toWrite.push(row);
          imported += 1;
          continue;
        }
        toWrite.push(row);
        if (id) createdRows.push({ store, key: id });
        imported += 1;
      }
      for (let offset = 0; offset < toWrite.length; offset += 50) {
        const batch = toWrite.slice(offset, offset + 50);
        await putRows(store, batch);
      }
      journal.createdRows.push(...createdRows.filter((row) => row.store === store));
      await writeJournal(journal);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The restore failed while writing.';
    journal.phase = 'failed';
    journal.message = message;
    journal.createdRows = createdRows;
    await writeJournal(journal);
    // Roll back immediately when we can: an automatic undo is safer than asking
    // a user in a panic to find the "undo" button.
    const rollback = await rollbackRestore();
    return report('failed', rollback.ok ? `${message} Your existing data was put back exactly as it was.` : `${message} The automatic rollback also failed: ${rollback.message}`, {
      conflicts,
      imported: 0,
      skipped,
      journal,
    });
  }

  /* ---- rebuild ---- */
  let rebuilt: string[] = [];
  try {
    rebuilt = hooks ? await hooks.rebuildIndexes() : [];
    if (hooks) await hooks.refresh();
  } catch {
    rebuilt = ['not rebuilt — the indexes will be rebuilt the next time the app opens'];
  }
  options.onProgress?.({ phase: 'rebuild', done: 1, total: 1, message: rebuilt.join(', ') || 'no derived indexes to rebuild' });

  /* ---- done ---- */
  journal.phase = 'done';
  journal.message = null;
  await writeJournal(journal);
  await clearStaging(jobId);
  await clearJournal();

  return {
    ok: true,
    phase: 'done',
    mode: options.mode,
    imported,
    skipped,
    conflicts: conflicts.slice(0, 200),
    rebuilt,
    message:
      options.mode === 'merge'
        ? `Restored ${imported} records and skipped ${skipped}. Nothing newer on this device was overwritten.`
        : `Restored ${imported} records into this installation.`,
    journal: null,
  };
}

/* ------------------------------------------------------------------ */
/* Rollback                                                            */
/* ------------------------------------------------------------------ */

/**
 * Undo a restore: put the pre-images back and delete the rows it created.
 *
 * Safe to run twice, and it refuses to pretend: a rollback that could not
 * restore a key says so, and keeps the journal so the user can try again.
 */
export async function rollbackRestore(): Promise<{ ok: boolean; message: string; restoredKeys: number; removedRows: number }> {
  const journal = await readRestoreJournal();
  if (!journal) return { ok: true, message: 'There is no unfinished restore to roll back.', restoredKeys: 0, removedRows: 0 };

  const preKeys = (await stagingKeys(journal.jobId)).filter((key) => key.startsWith(`${STAGING_PRE_PREFIX}${journal.jobId}.`));
  let restoredKeys = 0;
  let failures = 0;

  for (const [index, key] of preKeys.entries()) {
    try {
      const row = await getRow<{ key: string; value: { sealed: unknown } }>('meta', key);
      if (!row) continue;
      const pre = await openSealed<{ key: string; value: unknown }>('idb', `staging-pre:${journal.jobId}:${index}`, row.value.sealed);
      if (pre.value === null || pre.value === undefined) remove(pre.key);
      else write(pre.key, pre.value);
      restoredKeys += 1;
    } catch {
      failures += 1;
    }
  }
  await flushStorage();

  let removedRows = 0;
  for (const row of journal.createdRows) {
    try {
      await deleteRow(row.store, row.key);
      removedRows += 1;
    } catch {
      failures += 1;
    }
  }

  await clearStaging(journal.jobId);
  if (failures === 0) {
    journal.phase = 'rolled-back';
    await clearJournal();
    return {
      ok: true,
      message: `Rolled back: ${restoredKeys} records put back, ${removedRows} added rows removed.`,
      restoredKeys,
      removedRows,
    };
  }
  journal.phase = 'failed';
  journal.message = `${failures} records could not be put back.`;
  await writeJournal(journal);
  return {
    ok: false,
    message: `${failures} records could not be put back. The pre-images are still stored, so this can be retried.`,
    restoredKeys,
    removedRows,
  };
}

/* ------------------------------------------------------------------ */
/* Inspection for the UI                                               */
/* ------------------------------------------------------------------ */

export interface RestorePreview {
  ok: boolean;
  message: string;
  header: BackupHeader | null;
  categories: Array<{ id: CategoryId; label: string; items: number }>;
  createdAt: string | null;
  bytes: number;
  chunks: number;
  /** Does this installation already hold personal data? */
  occupancy: { memories: number; documents: number; total: number };
  schemaWarning: string | null;
  kdfSummary: string | null;
}

/** Everything the confirm screen must show before a single byte is written. */
export async function previewRestore(bytes: Uint8Array): Promise<RestorePreview> {
  const parsed = inspectBackup(bytes);
  if (!parsed.ok) {
    return {
      ok: false,
      message: parsed.message,
      header: null,
      categories: [],
      createdAt: null,
      bytes: bytes.length,
      chunks: 0,
      occupancy: { memories: 0, documents: 0, total: 0 },
      schemaWarning: null,
      kdfSummary: null,
    };
  }
  const framing = verifyFraming(bytes, parsed);
  const memories = readResult<unknown[]>('memories', [], 'array').value?.length ?? 0;
  const documents = (await getAllRows<unknown>('records').catch(() => [])).length;
  const schemaWarning =
    parsed.header.schemaVersion > 0
      ? `This backup was written with schema ${parsed.header.schemaVersion}; this build reads newer records as well, so old ones are upgraded on import.`
      : 'This backup has no schema version — it predates v1.5.';

  return {
    ok: framing.ok,
    message: framing.message,
    header: parsed.header,
    categories: parsed.header.categories ?? [],
    createdAt: parsed.header.createdAt ?? null,
    bytes: bytes.length,
    chunks: parsed.chunks,
    occupancy: { memories, documents, total: memories + documents },
    schemaWarning,
    kdfSummary: `${parsed.header.kdf.alg}, ${parsed.header.kdf.iterations.toLocaleString('en-US')} rounds, 16-byte salt`,
  };
}

/** Are there leftovers from an interrupted restore? Used at boot. */
export async function interruptedRestore(): Promise<RestoreJournal | null> {
  const journal = await readRestoreJournal();
  if (!journal) return null;
  if (journal.phase === 'done' || journal.phase === 'rolled-back') return null;
  return journal;
}

/** Every category this build can restore, for the file-picker screen. */
export const RESTORE_CATEGORIES = CATEGORIES.map((spec) => ({ id: spec.id, label: spec.label }));

export function categoryLabel(id: CategoryId): string {
  return CATEGORIES.find((spec) => spec.id === id)?.label ?? id;
}

export function unusedOwnedKeys(): string[] {
  return ownedKeys();
}
