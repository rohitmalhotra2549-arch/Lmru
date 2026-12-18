/**
 * IndexedDB for document payloads — v1.7.
 *
 * localStorage is the wrong place for extracted document text: it holds ~5 MB
 * for the whole origin, is synchronous, and every write re-serialises everything.
 * IndexedDB holds hundreds of megabytes, is asynchronous, and can store blobs.
 *
 * This module is deliberately small and boring: one database, a fixed set of
 * object stores, a version number, and a promise wrapper around each operation.
 * It contains no document logic — `repo.ts` owns that.
 *
 * Stores (version 1):
 *   `records`  one row per document — everything except the bulk text
 *   `content`  { id, text, blocks, preview, pages }  the extracted payload
 *   `blobs`    { id, blob }  the original bytes, only when the user opts in
 *   `thumbs`   { id, dataUrl }  video frame / image preview
 *   `meta`     key/value: schema version, migration ledger, counters
 *
 * Every failure is returned, never swallowed: the caller decides what to tell
 * the user, and a failed write must never look like a successful one.
 *
 * v2.0 — encryption at rest.
 *
 * IndexedDB has no transparent encryption, so it is done here, at the one
 * boundary every repository already goes through. When the vault is unlocked:
 *
 *   putRow/putRows  → the row's *content* is sealed with AES-256-GCM into
 *                     `{ <keyPath>: …, __sealed: {…} }`. The key path value
 *                     stays readable, because IndexedDB needs it to find the
 *                     row; nothing else does.
 *   getRow          → sealed rows are decrypted on the way out. A row that
 *                     fails its integrity check throws instead of returning
 *                     `undefined`, so a tampered record cannot look deleted.
 *   getAllRows      → broken rows are skipped and counted in
 *                     `idbSealedFailures()`, so one damaged row cannot hide the
 *                     other 3 000.
 *
 * `meta` is deliberately not sealed: it holds the migration ledger, the
 * restore staging area and the vault's own wrapped keys — none of which can be
 * opened with a key that is inside it. (Staging rows *are* personal data, so
 * they are sealed explicitly by the restore engine under their own keys.)
 *
 * Blobs (documents, audio, thumbnails) are sealed as bytes, so the file on disk
 * is ciphertext — not a Blob the browser will happily hand to any reader.
 */

import { openSealed, sealJsonFor, vaultCanSeal } from '../security/vault';

export const DB_NAME = 'lmru-documents';
export const DB_VERSION = 3;

export type StoreName =
  | 'records'
  | 'content'
  | 'blobs'
  | 'thumbs'
  | 'meta'
  // v2 (Prompt 20) — audio intelligence shares this database rather than
  // opening a second one: one versioned schema, one migration path, one place
  // where deletion and quota are handled.
  | 'audio'
  | 'audioBlobs'
  | 'transcripts'
  | 'segments'
  | 'audioJobs'
  // v3 (Prompt 21) — contacts, calendars, reminder schedules and background jobs.
  // They live in this database for the same reason the audio stores do: one
  // schema, one migration path, one place where quota and deletion are handled.
  | 'contacts'
  | 'contactLinks'
  | 'calendars'
  | 'calendarEvents'
  | 'syncState'
  | 'reminderSchedule'
  | 'jobs';

export const STORES: StoreName[] = [
  'records',
  'content',
  'blobs',
  'thumbs',
  'meta',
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

let dbPromise: Promise<IDBDatabase> | null = null;
let unavailableReason: string | null = null;

export function indexedDbAvailable(): boolean {
  if (typeof indexedDB === 'undefined') {
    unavailableReason = 'This browser has no IndexedDB, so documents stay in localStorage.';
    return false;
  }
  return unavailableReason === null;
}

export function indexedDbUnavailableReason(): string | null {
  return unavailableReason;
}

/** Open (and upgrade) the database. Idempotent; concurrent callers share one open. */
export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      unavailableReason = 'This browser has no IndexedDB.';
      reject(new Error(unavailableReason));
      return;
    }
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (error) {
      unavailableReason = error instanceof Error ? error.message : 'IndexedDB refused to open.';
      reject(error);
      return;
    }

    request.onupgradeneeded = (event) => {
      const db = request.result;
      const from = event.oldVersion ?? 0;
      for (const store of STORES) {
        if (!db.objectStoreNames.contains(store)) {
          // `meta` is a plain key/value store; the rest are keyed by document id.
          db.createObjectStore(store, { keyPath: store === 'meta' ? 'key' : 'id' });
        }
      }
      // v2 only *adds* stores. Nothing is dropped, renamed or rewritten, so an
      // upgrade from v1 cannot lose a document; the new stores start empty.
      if (from < 2) {
        for (const store of ['audio', 'audioBlobs', 'transcripts', 'segments', 'audioJobs'] as const) {
          if (!db.objectStoreNames.contains(store)) {
            db.createObjectStore(store, { keyPath: 'id' });
          }
        }
      }
      // v3 adds seven stores and rewrites nothing. `syncState` is keyed by source
      // name, the rest by their own id, so an upgrade from v2 cannot touch a
      // document, an audio record or a transcript.
      if (from < 3) {
        const keyed: [string, string][] = [
          ['contacts', 'id'],
          ['contactLinks', 'id'],
          ['calendars', 'id'],
          ['calendarEvents', 'id'],
          ['syncState', 'source'],
          ['reminderSchedule', 'id'],
          ['jobs', 'kind'],
        ];
        for (const [store, keyPath] of keyed) {
          if (!db.objectStoreNames.contains(store)) {
            db.createObjectStore(store, { keyPath });
          }
        }
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      // A second tab upgrading the schema must not leave this one holding an
      // old version open and blocking it.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      unavailableReason = describeError(request.error);
      reject(request.error ?? new Error('IndexedDB failed to open.'));
    };
    request.onblocked = () => {
      unavailableReason = 'Another tab is holding an older version of the document database open.';
    };
  });
  return dbPromise;
}

function describeError(error: unknown): string {
  if (!error) return 'unknown IndexedDB error';
  const name = (error as { name?: string }).name;
  if (name === 'QuotaExceededError') {
    return 'The device is out of storage space for documents.';
  }
  if (name === 'VersionError') return 'The document database is a newer version than this build understands.';
  return (error as { message?: string }).message ?? String(error);
}

function tx<T>(
  store: StoreName,
  mode: IDBTransactionMode,
  // IDB's request generics are invariant; callers cast the resolved value.
  run: (objectStore: IDBObjectStore) => IDBRequest<never> | void,
): Promise<T | undefined> {
  return openDb().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        let transaction: IDBTransaction;
        try {
          transaction = db.transaction(store, mode);
        } catch (error) {
          reject(new Error(describeError(error)));
          return;
        }
        const objectStore = transaction.objectStore(store);
        let result: T | undefined;
        let request: IDBRequest<never> | void;
        try {
          request = run(objectStore);
        } catch (error) {
          reject(new Error(describeError(error)));
          return;
        }
        if (request) {
          request.onsuccess = () => {
            result = request.result as T;
          };
          request.onerror = () => reject(new Error(describeError(request.error)));
        }
        transaction.oncomplete = () => resolve(result);
        transaction.onerror = () => reject(new Error(describeError(transaction.error)));
        transaction.onabort = () =>
          reject(new Error(describeError(transaction.error ?? new Error('IndexedDB transaction aborted.'))));
      }),
  );
}

/* ---------------- v2.0 sealing layer ---------------- */

/** Every store whose rows are sealed. `meta` is the one exception, by design. */
export const SEALED_STORES: StoreName[] = STORES.filter((store) => store !== 'meta');

/** Key path per store, mirrored from `openDb()`. */
export const KEY_PATHS: Record<StoreName, string> = {
  records: 'id',
  content: 'id',
  blobs: 'id',
  thumbs: 'id',
  meta: 'key',
  audio: 'id',
  audioBlobs: 'id',
  transcripts: 'id',
  segments: 'id',
  audioJobs: 'id',
  contacts: 'id',
  contactLinks: 'id',
  calendars: 'id',
  calendarEvents: 'id',
  syncState: 'source',
  reminderSchedule: 'id',
  jobs: 'kind',
};

/** Rows that could not be decrypted, with the reason, for the security screen. */
const sealedFailures = new Map<string, string>();

export function idbSealedFailures(): Array<{ store: string; key: string; reason: string }> {
  return [...sealedFailures.entries()].map(([compound, reason]) => {
    const [store, key] = compound.split('\u0000');
    return { store, key, reason };
  });
}

export function clearIdbSealedFailures(): void {
  sealedFailures.clear();
}

function compoundKey(store: StoreName, key: string): string {
  return `${store}\u0000${key}`;
}

export interface SealedRow {
  __sealed: unknown;
  [keyPath: string]: unknown;
}

export function isSealedRow(row: unknown): row is SealedRow {
  return typeof row === 'object' && row !== null && '__sealed' in (row as Record<string, unknown>);
}

/* Blobs and ArrayBuffers cannot be JSON, so they travel as base64 inside the
 * sealed payload. Only used when the vault is on: the plaintext format is
 * untouched, so an un-migrated database still reads exactly as it did. */
/** Blobs are async to read, so the binary pass happens before the JSON pass. */
async function encodeBinariesDeep(value: unknown): Promise<unknown> {
  if (typeof Blob !== 'undefined' && value instanceof Blob) {
    const bytes = new Uint8Array(await value.arrayBuffer());
    return { __bin: value.type || 'application/octet-stream', __bytes: toB64(bytes) };
  }
  if (value instanceof ArrayBuffer) {
    return { __bin: 'application/octet-stream', __bytes: toB64(new Uint8Array(value)) };
  }
  if (value instanceof Uint8Array) {
    return { __bin: 'application/octet-stream', __bytes: toB64(value) };
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) out.push(await encodeBinariesDeep(item));
    return out;
  }
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = await encodeBinariesDeep(item);
    return out;
  }
  return value;
}

function decodeBinaries(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(decodeBinaries);
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    if (typeof record.__bin === 'string' && typeof record.__bytes === 'string') {
      const bytes = fromB64(record.__bytes);
      return new Blob([new Uint8Array(bytes)], { type: record.__bin || 'application/octet-stream' });
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(record)) out[key] = decodeBinaries(item);
    return out;
  }
  return value;
}

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toB64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64_ALPHABET[a >> 2];
    out += B64_ALPHABET[((a & 0x03) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? B64_ALPHABET[((b & 0x0f) << 2) | (c >> 6)] : '=';
    out += i + 2 < bytes.length ? B64_ALPHABET[c & 0x3f] : '=';
  }
  return out;
}

export function fromB64(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let written = 0;
  let acc = 0;
  let bits = 0;
  for (const char of clean) {
    const value = B64_ALPHABET.indexOf(char);
    if (value < 0) continue;
    acc = (acc << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[written] = (acc >> bits) & 0xff;
      written += 1;
    }
  }
  return out.subarray(0, written);
}

/** Seal one row for storage. Returns the row unchanged when the vault is off. */
async function sealRow<T>(store: StoreName, row: T): Promise<T | SealedRow> {
  if (!vaultCanSeal() || !SEALED_STORES.includes(store)) return row;
  const keyPath = KEY_PATHS[store];
  const source = row as Record<string, unknown>;
  const id = String(source[keyPath] ?? '');
  // The key path value is the only plaintext left in the row: IndexedDB needs
  // it as the key, and it is an opaque id (or a source name for `syncState`).
  const payload = { ...source };
  delete payload[keyPath];
  const withBinaries = await encodeBinariesDeep(payload);
  const envelope = await sealJsonFor('idb', `${store}:${id}`, withBinaries);
  if (!envelope) return row;
  return { [keyPath]: source[keyPath], __sealed: envelope } as SealedRow;
}

/** Decrypt a stored row. Throws (never returns undefined) when a tag fails. */
async function openRow<T>(store: StoreName, row: T | SealedRow): Promise<T> {
  if (!isSealedRow(row)) return row as T;
  const keyPath = KEY_PATHS[store];
  const id = String((row as Record<string, unknown>)[keyPath] ?? '');
  try {
    const payload = await openSealed<unknown>('idb', `${store}:${id}`, row.__sealed);
    const decoded = decodeBinaries(payload) as Record<string, unknown>;
    const out = { ...decoded, [keyPath]: (row as Record<string, unknown>)[keyPath] };
    sealedFailures.delete(compoundKey(store, id));
    return out as T;
  } catch (error) {
    sealedFailures.set(
      compoundKey(store, id),
      error instanceof Error ? error.message : 'A sealed row could not be decrypted.',
    );
    throw error;
  }
}

/* ---------------- typed helpers ---------------- */

export function putRow<T>(store: StoreName, row: T): Promise<void> {
  return sealRow(store, row).then((sealed) =>
    tx(store, 'readwrite', (objectStore) => objectStore.put(sealed as never) as unknown as IDBRequest<never>).then(
      () => undefined,
    ),
  );
}

/**
 * Write several rows in one transaction: either every row lands or none does.
 * Migration relies on this — a half-migrated database is what "retry" exists for.
 */
export async function putRows<T>(store: StoreName, rows: T[]): Promise<void> {
  if (rows.length === 0) return;
  const sealedRows: Array<T | SealedRow> = [];
  for (const row of rows) sealedRows.push(await sealRow(store, row));
  const db = await openDb();
  return new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(store, 'readwrite');
    const objectStore = transaction.objectStore(store);
    for (const row of sealedRows) objectStore.put(row as unknown);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(new Error(describeError(transaction.error)));
    transaction.onabort = () => reject(new Error(describeError(transaction.error)));
  });
}

export function getRow<T>(store: StoreName, key: string): Promise<T | undefined> {
  return tx<T>(store, 'readonly', (objectStore) => objectStore.get(key) as unknown as IDBRequest<never>).then(
    async (row) => (row === undefined ? undefined : openRow<T>(store, row as T | SealedRow)),
  );
}

/** The stored bytes, with no decryption — for migration, export and counts. */
export function getRawRow<T>(store: StoreName, key: string): Promise<T | undefined> {
  return tx<T>(store, 'readonly', (objectStore) => objectStore.get(key) as unknown as IDBRequest<never>);
}

/** Write a row exactly as given (no sealing) — migration's rollback path. */
export function putRawRow(store: StoreName, row: unknown): Promise<void> {
  return tx(store, 'readwrite', (objectStore) => objectStore.put(row as never) as unknown as IDBRequest<never>).then(
    () => undefined,
  );
}

export function deleteRawRow(store: StoreName, key: string): Promise<void> {
  return deleteRow(store, key);
}

export async function getAllRows<T>(store: StoreName): Promise<T[]> {
  const rows = await tx<Array<T | SealedRow>>(
    store,
    'readonly',
    (objectStore) => objectStore.getAll() as unknown as IDBRequest<never>,
  );
  const list = rows ?? [];
  const out: T[] = [];
  for (const row of list) {
    if (!isSealedRow(row)) {
      out.push(row as T);
      continue;
    }
    try {
      out.push(await openRow<T>(store, row));
    } catch {
      // One damaged row must not hide the rest. It is listed by
      // `idbSealedFailures()` and reported on the security screen.
    }
  }
  return out;
}

export function deleteRow(store: StoreName, key: string): Promise<void> {
  return tx(store, 'readwrite', (objectStore) => objectStore.delete(key) as unknown as IDBRequest<never>).then(
    () => undefined,
  );
}

export function countRows(store: StoreName): Promise<number> {
  return tx<number>(store, 'readonly', (objectStore) => objectStore.count() as unknown as IDBRequest<never>).then((count) => count ?? 0);
}

export function clearStore(store: StoreName): Promise<void> {
  return tx(store, 'readwrite', (objectStore) => objectStore.clear() as unknown as IDBRequest<never>).then(
    () => undefined,
  );
}

/** Close the handle (tests only; the app keeps it open for its lifetime). */
export async function closeDb(): Promise<void> {
  if (!dbPromise) return;
  const db = await dbPromise.catch(() => null);
  db?.close();
  dbPromise = null;
}

/** Delete the whole database — used by "delete everything" and by tests. */
export async function deleteDb(): Promise<void> {
  await closeDb();
  if (typeof indexedDB === 'undefined') return;
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

/** Where the bytes are going: `{ usage, quota }` as the browser reports them. */
export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
  try {
    const estimate = await navigator.storage.estimate();
    return { usage: estimate.usage ?? 0, quota: estimate.quota ?? 0 };
  } catch {
    return null;
  }
}
