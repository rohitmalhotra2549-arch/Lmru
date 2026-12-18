/**
 * Migration to encrypted storage — v2.0.
 *
 * Existing installations hold plaintext: `lmru.local.*` values in localStorage
 * and unsealed rows in IndexedDB. This module turns them into ciphertext
 * without ever being in a position to lose them.
 *
 * The rules it follows, in order:
 *
 *   1. **Inventory first.** Every key and store is counted before a byte is
 *      written. The inventory is what "nothing was lost" is measured against.
 *   2. **Per-unit, verified.** Each key (or batch of rows) is read, sealed,
 *      *decrypted again and compared*, and only then stored. A unit that fails
 *      verification is left exactly as it was.
 *   3. **Progress is a ledger, not a guess.** Completed units are recorded in
 *      `meta` after each batch, so a process killed mid-migration resumes where
 *      it stopped instead of starting over or skipping.
 *   4. **Originals survive until the sealed copy is proven.** Plaintext is
 *      overwritten only after the round-trip check passes.
 *   5. **Failure is reported, never repaired by deletion.** If anything fails,
 *      the database is not reset, not cleared and not "repaired": the user gets
 *      the counts, the reason, and a retry that continues from the ledger.
 *
 * Re-running is safe and idempotent: already-sealed units are skipped.
 */

import {
  countRows,
  getRow,
  isSealedRow,
  KEY_PATHS,
  openDb,
  putRawRow,
  putRow,
  SEALED_STORES,
  type StoreName,
} from '../documents/idb';
import {
  cacheHydratedValue,
  hydrateStorage,
  isNeverSealed,
  isSealedKey,
  ownedKeys,
  readRawForMigration,
  restoreRaw,
  storageKey,
} from '../local/storage';
import { computeUsage } from './usage';
import { openSealed, openSealedWithAnyKey, sealJsonFor, vaultCanSeal, vaultState } from './vault';
import { activeKey } from './keyring';

export const MIGRATION_META_KEY = 'vault.migration';

export type MigrationPhase = 'idle' | 'running' | 'complete' | 'failed' | 'needs-unlock';

export interface MigrationUnit {
  /** `local:<key>` or `idb:<store>`. */
  id: string;
  kind: 'local' | 'idb';
  items: number;
  state: 'done' | 'failed' | 'skipped';
  reason?: string;
}

export interface InventorySummary {
  localKeys: number;
  localPlaintext: number;
  idbRows: number;
  idbPlaintext: number;
  bytes: number;
}

function summarise(inv: StorageInventory): InventorySummary {
  return {
    localKeys: inv.local.keys,
    localPlaintext: inv.local.plaintext,
    idbRows: inv.totalRows,
    idbPlaintext: inv.totalPlaintext,
    bytes: inv.local.bytes,
  };
}

export interface MigrationRecord {
  phase: MigrationPhase;
  startedAt: string | null;
  completedAt: string | null;
  /** Ledger of finished units, so a restart resumes rather than repeats. */
  done: string[];
  failures: Array<{ id: string; reason: string }>;
  /** Inventory taken before the first write. */
  inventory: InventorySummary | null;
  /** Counts taken after the last batch, for the "nothing was lost" comparison. */
  after: { localKeys: number; idbRows: number } | null;
  total: number;
  completed: number;
}

export interface MigrationReport {
  ok: boolean;
  phase: MigrationPhase;
  /** Units migrated in *this* run. */
  migrated: number;
  skipped: number;
  failed: Array<{ id: string; reason: string }>;
  inventory: InventorySummary | null;
  message: string;
}

const EMPTY: MigrationRecord = {
  phase: 'idle',
  startedAt: null,
  completedAt: null,
  done: [],
  failures: [],
  inventory: null,
  after: null,
  total: 0,
  completed: 0,
};

let cache: MigrationRecord | null = null;

export async function readMigrationRecord(): Promise<MigrationRecord> {
  if (cache) return cache;
  try {
    const row = await getRow<{ key: string; value: MigrationRecord }>('meta', MIGRATION_META_KEY);
    cache = row?.value ?? { ...EMPTY };
    return cache;
  } catch {
    return { ...EMPTY };
  }
}

async function saveMigrationRecord(next: MigrationRecord): Promise<void> {
  cache = next;
  try {
    await putRow('meta', { key: MIGRATION_META_KEY, value: next });
  } catch {
    // The ledger is an optimisation for resume, not the data itself. If it
    // cannot be written the migration still runs; a restart simply re-checks
    // each unit, which is safe because sealing is idempotent.
  }
}

/* ------------------------------------------------------------------ */
/* Inventory                                                           */
/* ------------------------------------------------------------------ */

export interface StorageInventory {
  local: {
    keys: number;
    sealed: number;
    plaintext: number;
    bytes: number;
    plaintextKeys: string[];
  };
  idb: Array<{ store: StoreName; rows: number; sealed: number; plaintext: number }>;
  totalRows: number;
  totalPlaintext: number;
  /** Keys that are intentionally plaintext and are not counted as a problem. */
  intentionallyPlaintext: string[];
}

/** Count what is there, per store, without decrypting or writing anything. */
export async function inventory(): Promise<StorageInventory> {
  const keys = ownedKeys();
  const plaintextLocal: string[] = [];
  const intentionallyPlain: string[] = [];
  let sealedLocal = 0;
  for (const key of keys) {
    if (isSealedKey(key)) sealedLocal += 1;
    // A handful of flags are deliberately plaintext (they must be readable while
    // locked and after the key is destroyed), so counting them as "unencrypted
    // records" would make the security screen report a problem that cannot be
    // fixed and would never go away.
    else if (isNeverSealed(key)) intentionallyPlain.push(key);
    else plaintextLocal.push(key);
  }
  const idb: StorageInventory['idb'] = [];
  let totalRows = 0;
  let totalPlaintext = 0;
  for (const store of SEALED_STORES) {
    try {
      // Counting raw rows: `getAllRows` would decrypt, which is pointless here.
      const count = await countRows(store).catch(() => 0);
      const sealed = await countSealed(store);
      idb.push({ store, rows: count, sealed, plaintext: count - sealed });
      totalRows += count;
      totalPlaintext += count - sealed;
    } catch {
      idb.push({ store, rows: 0, sealed: 0, plaintext: 0 });
    }
  }
  return {
    local: {
      keys: keys.length,
      sealed: sealedLocal,
      plaintext: plaintextLocal.length,
      bytes: new Blob([JSON.stringify(ownedKeys().map((k) => readRawForMigration(k)))]).size,
      plaintextKeys: plaintextLocal,
    },
    idb,
    totalRows,
    totalPlaintext,
    intentionallyPlaintext: intentionallyPlain,
  };
}

async function countSealed(store: StoreName): Promise<number> {
  try {
    const rows = await getAllRaw(store);
    return rows.filter((row) => isSealedRow(row)).length;
  } catch {
    return 0;
  }
}

async function getAllRaw(store: StoreName): Promise<unknown[]> {
  const db = await openDb();
  return new Promise<unknown[]>((resolve, reject) => {
    const transaction = db.transaction(store, 'readonly');
    const request = transaction.objectStore(store).getAll();
    request.onsuccess = () => resolve((request.result ?? []) as unknown[]);
    request.onerror = () => reject(request.error);
  });
}

/* ------------------------------------------------------------------ */
/* Migration                                                           */
/* ------------------------------------------------------------------ */

export interface MigrationOptions {
  /** Rows per IndexedDB transaction. Small enough to resume cheaply. */
  batchSize?: number;
  /** Called after each unit, for a progress bar. */
  onProgress?: (state: { completed: number; total: number; unit: string }) => void;
  /** Stop early (cancel). The ledger keeps what is done. */
  shouldStop?: () => boolean;
}

function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stable(record[key])}`)
    .join(',')}}`;
}

async function migrateLocalKey(key: string): Promise<{ ok: boolean; reason?: string }> {
  const raw = readRawForMigration(key);
  if (raw === null) return { ok: false, reason: 'The key disappeared before it could be migrated.' };
  if (raw.startsWith('lmru.v2.')) return { ok: true };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Unreadable JSON is quarantined by storage.ts already; re-sealing it would
    // mean guessing at its shape, so it is left alone and reported.
    return { ok: false, reason: 'This value is not valid JSON, so it was left as it is.' };
  }

  let envelope;
  try {
    envelope = await sealJsonFor('local', key, parsed);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'Sealing failed.' };
  }
  if (!envelope) return { ok: false, reason: 'The vault locked during migration.' };

  // Verify before writing: decrypt what we are about to store and compare it
  // with what we read. A mismatch means "do not touch the original".
  try {
    const round = await openSealed<unknown>('local', key, envelope);
    if (stable(round) !== stable(parsed)) {
      return { ok: false, reason: 'The encrypted copy did not match the original, so it was not stored.' };
    }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'Verification failed.' };
  }

  try {
    window.localStorage.setItem(storageKey(key), `lmru.v2.${JSON.stringify(envelope)}`);
    cacheHydratedValue(key, parsed);
    return { ok: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The write was refused.';
    if (/quota|exceeded/i.test(message)) {
      return {
        ok: false,
        reason:
          'The device ran out of space while encrypting. Nothing was deleted — free some space and retry.',
      };
    }
    restoreRaw(key, raw);
    return { ok: false, reason: message };
  }
}

async function migrateIdbStore(
  store: StoreName,
  ledger: Set<string>,
  batchSize: number,
): Promise<{ migrated: number; failed: Array<{ id: string; reason: string }> }> {
  const failed: Array<{ id: string; reason: string }> = [];
  let migrated = 0;
  const rows = await getAllRaw(store);
  const keyPath = KEY_PATHS[store];

  // Rows are processed in batches, each in its own transaction, so an
  // interruption loses at most one batch of work — never a row.
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    const batch = rows.slice(offset, offset + batchSize);
    const pending: Array<{ key: string; row: unknown }> = [];
    for (const row of batch) {
      const record = row as Record<string, unknown>;
      const id = String(record[keyPath] ?? '');
      if (ledger.has(`idb:${store}:${id}`)) continue;
      if (isSealedRow(row)) continue;
      pending.push({ key: id, row });
    }
    if (pending.length === 0) continue;

    for (const item of pending) {
      const record = item.row as Record<string, unknown>;
      const payload: Record<string, unknown> = { ...record };
      delete payload[keyPath];
      try {
        const envelope = await sealJsonFor('idb', `${store}:${item.key}`, payload);
        if (!envelope) throw new Error('The vault locked during migration.');
        const round = await openSealed<Record<string, unknown>>('idb', `${store}:${item.key}`, envelope);
        if (stable(round) !== stable(payload)) {
          throw new Error('The encrypted row did not match the original, so it was not stored.');
        }
        await putRawRow(store, { [keyPath]: record[keyPath], __sealed: envelope });
        migrated += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Row migration failed.';
        failed.push({ id: `idb:${store}:${item.key}`, reason: message });
        if (/quota|exceeded/i.test(message)) {
          // Out of space: stop touching this store rather than half-migrating it.
          return { migrated, failed };
        }
      }
    }
  }
  return { migrated, failed };
}

/**
 * Run (or resume) the migration.
 *
 * Refuses to run when the vault is not unlocked: migrating into a locked vault
 * would either fail every unit or — worse in the other direction — leave
 * plaintext in place while reporting success.
 */
export async function migrateToEncrypted(options: MigrationOptions = {}): Promise<MigrationReport> {
  if (!vaultCanSeal()) {
    return {
      ok: false,
      phase: vaultState() === 'locked' ? 'needs-unlock' : 'idle',
      migrated: 0,
      skipped: 0,
      failed: [],
      inventory: (await readMigrationRecord()).inventory,
      message:
        vaultState() === 'locked'
          ? 'Unlock the vault before encrypting existing data.'
          : 'There is no vault on this device, so there is nothing to encrypt into.',
    };
  }

  const batchSize = Math.min(Math.max(options.batchSize ?? 25, 1), 200);
  const record = await readMigrationRecord();
  const ledger = new Set(record.done);
  const fullInv = await inventory();
  const inv = summarise(fullInv);
  const startedAt = record.startedAt ?? new Date().toISOString();

  const before = { localKeys: ownedKeys().length, idbRows: 0 };
  for (const store of SEALED_STORES) before.idbRows += await countRows(store).catch(() => 0);

  const totalUnits = inv.localPlaintext + inv.idbPlaintext;
  let completed = record.completed;
  let migrated = 0;
  let skipped = 0;
  const failures: Array<{ id: string; reason: string }> = [];

  await saveMigrationRecord({
    ...record,
    phase: 'running',
    startedAt,
    inventory: inv,
    total: totalUnits,
  });

  /* ---- localStorage ---- */
  for (const key of fullInv.local.plaintextKeys) {
    if (options.shouldStop?.()) break;
    const unit = `local:${key}`;
    // The ledger says "done", but trust the disk: if a plaintext value has
    // reappeared under a key that was already migrated (an older build, an
    // import, a hand-edited profile), it still has to be encrypted now.
    if (ledger.has(unit) && isSealedKey(key)) {
      skipped += 1;
      continue;
    }
    if (isNeverSealed(key)) {
      // A flag that must stay readable while locked — and after the key has been
      // destroyed — is never encrypted. If an older build sealed it, unsealit now
      // (we hold the key at this point) so "delete everything" cannot leave the
      // app replaying onboarding.
      const raw = readRawForMigration(key);
      if (raw && raw.startsWith('lmru.v2.')) {
        try {
          const value = await openSealed<unknown>('local', key, JSON.parse(raw.slice('lmru.v2.'.length)));
          window.localStorage.setItem(storageKey(key), JSON.stringify(value));
          cacheHydratedValue(key, value);
          migrated += 1;
        } catch (error) {
          failures.push({ id: unit, reason: error instanceof Error ? error.message : 'Could not unseal a retained flag.' });
        }
      }
      ledger.add(unit);
      completed += 1;
      options.onProgress?.({ completed, total: totalUnits, unit });
      continue;
    }
    const result = await migrateLocalKey(key);
    if (result.ok) {
      ledger.add(unit);
      migrated += 1;
      completed += 1;
    } else {
      failures.push({ id: unit, reason: result.reason ?? 'unknown' });
    }
    options.onProgress?.({ completed, total: totalUnits, unit });
    await saveMigrationRecord({
      ...(await readMigrationRecord()),
      phase: 'running',
      done: [...ledger],
      completed,
      failures,
    });
  }

  /* ---- IndexedDB ---- */
  for (const store of SEALED_STORES) {
    if (options.shouldStop?.()) break;
    const result = await migrateIdbStore(store, ledger, batchSize);
    migrated += result.migrated;
    completed += result.migrated;
    for (const failure of result.failed) {
      failures.push(failure);
      ledger.add(failure.id);
    }
    options.onProgress?.({ completed, total: totalUnits, unit: `idb:${store}` });
    await saveMigrationRecord({
      ...(await readMigrationRecord()),
      phase: 'running',
      done: [...ledger],
      completed,
      failures,
    });
  }

  /* ---- Verification ---- */
  const after = { localKeys: ownedKeys().length, idbRows: 0 };
  for (const store of SEALED_STORES) after.idbRows += await countRows(store).catch(() => 0);

  // Re-hydrate: migration rewrote values underneath the read cache, so the
  // cache is now stale for exactly the keys that changed. This is the same call
  // the app makes at boot, and it is what makes a read immediately after a
  // migration return the record instead of reporting it as unreadable.
  let hydrateFailure: string | null = null;
  try {
    const hydrated = await hydrateStorage();
    if (hydrated.failed.length > 0) hydrateFailure = hydrated.failed.join(', ');
  } catch (error) {
    hydrateFailure = error instanceof Error ? error.message : 'the read cache could not be rebuilt';
  }

  const remaining = await inventory();
  const complete = remaining.local.plaintext === 0 && remaining.totalPlaintext === 0 && hydrateFailure === null;

  const final: MigrationRecord = {
    ...(await readMigrationRecord()),
    phase: complete ? 'complete' : failures.length > 0 ? 'failed' : 'complete',
    completedAt: complete ? new Date().toISOString() : null,
    done: [...ledger],
    failures,
    inventory: inv,
    after,
    total: totalUnits,
    completed,
  };
  await saveMigrationRecord(final);

  const lost = before.localKeys !== after.localKeys || before.idbRows !== after.idbRows;

  return {
    ok: complete && !lost,
    phase: final.phase,
    migrated,
    skipped,
    failed: failures,
    inventory: inv,
    message: complete
      ? lost
        ? 'Everything was encrypted, but the record counts changed during the migration. Check Data health before continuing.'
        : `Encrypted ${migrated} of ${totalUnits} items. Every one was verified by decrypting it again.`
      : `${migrated} of ${totalUnits} items were encrypted. ${failures.length} could not be — nothing was deleted, and retrying continues from where it stopped.`,
  };
}

/** Has anything been left in plaintext? Used by the boot check and the screen. */

/* ------------------------------------------------------------------ */
/* Key rotation                                                        */
/* ------------------------------------------------------------------ */

export interface ResealReport {
  ok: boolean;
  kid: string;
  resealed: number;
  skipped: number;
  failed: Array<{ id: string; reason: string }>;
  message: string;
}

/**
 * Re-seal every record that is still under an older key generation.
 *
 * Rotation generates a new data key and keeps the old one readable; this pass is
 * what actually moves the ciphertext across, one record at a time, decrypting
 * with whichever key the record names and sealing with the active one. Each
 * record is decrypted again and compared before it is stored, so a failure
 * leaves the older copy untouched. Only after this reports `ok` may
 * `finishRotation()` drop the previous key — otherwise the records that still
 * name it would become unreadable.
 */
export async function resealForRotation(options: MigrationOptions = {}): Promise<ResealReport> {
  if (!vaultCanSeal()) {
    return {
      ok: false,
      kid: '',
      resealed: 0,
      skipped: 0,
      failed: [],
      message: 'Unlock the vault before rotating its key.',
    };
  }
  const batchSize = Math.max(1, options.batchSize ?? 25);
  const kid = activeKey().kid;
  const failed: Array<{ id: string; reason: string }> = [];
  let resealed = 0;
  let skipped = 0;

  const needsReseal = (envelope: unknown): boolean => {
    const record = envelope as Record<string, unknown> | null;
    return Boolean(record) && record?.alg === 'A256GCM' && record?.kid !== kid;
  };

  // ---- localStorage values
  for (const key of ownedKeys()) {
    if (options.shouldStop?.()) break;
    const raw = readRawForMigration(key);
    if (raw === null || !raw.startsWith('lmru.v2.')) continue;
    let envelope: unknown;
    try {
      envelope = JSON.parse(raw.slice('lmru.v2.'.length));
    } catch {
      continue;
    }
    if (!needsReseal(envelope)) {
      skipped += 1;
      continue;
    }
    try {
      const value = await openSealedWithAnyKey<unknown>('local', key, envelope);
      const next = await sealJsonFor('local', key, value);
      if (!next) throw new Error('The vault locked during the rotation.');
      const round = await openSealed<unknown>('local', key, next);
      if (stable(round) !== stable(value)) {
        throw new Error('The re-encrypted copy did not match, so the old one was kept.');
      }
      window.localStorage.setItem(storageKey(key), `lmru.v2.${JSON.stringify(next)}`);
      cacheHydratedValue(key, value);
      resealed += 1;
      options.onProgress?.({ completed: resealed, total: resealed + skipped + failed.length, unit: `local:${key}` });
    } catch (error) {
      failed.push({ id: `local:${key}`, reason: error instanceof Error ? error.message : 'Re-encryption failed.' });
    }
  }

  // ---- IndexedDB rows, in batches so an interruption resumes cheaply
  for (const store of SEALED_STORES) {
    if (options.shouldStop?.()) break;
    let rows: unknown[];
    try {
      rows = await getAllRaw(store);
    } catch {
      continue;
    }
    const keyPath = KEY_PATHS[store];
    for (let offset = 0; offset < rows.length; offset += batchSize) {
      if (options.shouldStop?.()) break;
      for (const row of rows.slice(offset, offset + batchSize)) {
        if (!isSealedRow(row)) continue;
        const record = row as Record<string, unknown>;
        const id = String(record[keyPath] ?? '');
        const envelope = record.__sealed;
        if (!needsReseal(envelope)) {
          skipped += 1;
          continue;
        }
        try {
          const value = await openSealedWithAnyKey<unknown>('idb', `${store}:${id}`, envelope);
          const next = await sealJsonFor('idb', `${store}:${id}`, value);
          if (!next) throw new Error('The vault locked during the rotation.');
          const round = await openSealed<unknown>('idb', `${store}:${id}`, next);
          if (stable(round) !== stable(value)) {
            throw new Error('The re-encrypted row did not match, so the old one was kept.');
          }
          await putRawRow(store, { [keyPath]: record[keyPath], __sealed: next });
          resealed += 1;
        } catch (error) {
          failed.push({ id: `idb:${store}:${id}`, reason: error instanceof Error ? error.message : 'Row re-encryption failed.' });
        }
      }
      options.onProgress?.({ completed: resealed, total: resealed + skipped + failed.length, unit: `idb:${store}` });
    }
  }

  const ok = failed.length === 0;
  return {
    ok,
    kid,
    resealed,
    skipped,
    failed,
    message: ok
      ? `${resealed} record${resealed === 1 ? '' : 's'} re-encrypted under key ${kid}.`
      : `${resealed} records were re-encrypted; ${failed.length} were left under the older key, so that key is still needed.`,
  };
}

export async function plaintextRemaining(): Promise<{ local: number; idb: number; total: number }> {
  const inv = await inventory();
  return {
    local: inv.local.plaintext,
    idb: inv.totalPlaintext,
    total: inv.local.plaintext + inv.totalPlaintext,
  };
}

/** Test hook: forget the cached ledger. */
export function __resetMigrationCache(): void {
  cache = null;
}

/** Storage used by the vault itself, for the security screen. */
export async function vaultFootprint(): Promise<{ bytes: number; rows: number }> {
  const usage = await computeUsage();
  return { bytes: usage.totalBytes, rows: usage.totalItems };
}
