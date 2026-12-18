/**
 * The document repository — v1.7.
 *
 * One place that decides where a document lives:
 *
 *   · **IndexedDB** (preferred) keeps records, extracted text, page text,
 *     thumbnails and — only when the user opts in — the original bytes;
 *   · **localStorage** remains the fallback when IndexedDB is missing or the
 *     migration has not run, with the v1.6 behaviour unchanged.
 *
 * The public surface stays **synchronous for reads**, because the whole app
 * already reads documents synchronously (the review screen, Ask AI, the list).
 * An in-memory cache loaded once at start supplies those reads; every write
 * updates the cache immediately and IndexedDB in the background, so the UI never
 * waits on a transaction and a failed write is reported rather than hidden.
 *
 * Migration from `lmru.local.documents.records` is transactional per batch,
 * verified before anything is removed, and retryable. **The old records are never
 * deleted before verification**: on any failure they are left exactly as they
 * were and the failure is recorded with its reason.
 */

import { readArray, write, storageKey } from '../local/storage';
import { vaultState } from '../security/vault';
import {
  countRows,
  deleteRow,
  getAllRows,
  getRow,
  indexedDbAvailable,
  indexedDbUnavailableReason,
  openDb,
  putRow,
  putRows,
  storageEstimate,
  clearStore,
} from './idb';
import type { DocumentRecord, PageText } from './types';
import type { TextBlock } from './understand';

/* ------------------------------------------------------------------ */
/* Types                                                              */
/* ------------------------------------------------------------------ */

export interface DocumentContent {
  id: string;
  text: string;
  blocks: TextBlock[];
  preview: string;
  pages: PageText[];
}

export interface MigrationState {
  status: 'none' | 'running' | 'done' | 'failed';
  strategy: 'indexeddb' | 'localstorage';
  total: number;
  migrated: number;
  attempts: number;
  startedAt: string | null;
  finishedAt: string | null;
  error: string | null;
  /** True once the localStorage rows were slimmed to metadata after verifying. */
  localStripped: boolean;
}

export interface RepositoryStats {
  strategy: 'indexeddb' | 'localstorage';
  documents: number;
  characters: number;
  blobs: number;
  originalBytes: number;
  quota: { usage: number; quota: number } | null;
  unavailableReason: string | null;
}

/* ------------------------------------------------------------------ */
/* Cache                                                              */
/* ------------------------------------------------------------------ */

const records = new Map<string, DocumentRecord>();
const contents = new Map<string, DocumentContent>();
const blobs = new Set<string>();

const LEGACY_KEY = 'documents.records';
const MIGRATION_KEY = 'documents.migration';

/** Present so the locked-vault guard below reads like the rest of the app. */
function lockedVault(): boolean {
  return vaultState() === 'locked';
}
const SETTINGS_KEY = 'documents.settings';

const BATCH = 10;

let initPromise: Promise<MigrationState> | null = null;
let state: MigrationState = {
  status: 'none',
  strategy: 'localstorage',
  total: 0,
  migrated: 0,
  attempts: 0,
  startedAt: null,
  finishedAt: null,
  error: null,
  localStripped: false,
};
let lastWriteError: string | null = null;

/* ------------------------------------------------------------------ */
/* Read (synchronous, from the cache)                                 */
/* ------------------------------------------------------------------ */

export function listRecords(): DocumentRecord[] {
  return [...records.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export function getRecord(id: string): DocumentRecord | null {
  return records.get(id) ?? null;
}

export function findRecordByHash(hash: string): DocumentRecord | null {
  for (const record of records.values()) if (record.hash === hash) return record;
  return null;
}

export function findRecordByExternalId(fileExternalId: string): DocumentRecord | null {
  for (const record of records.values()) if (record.fileExternalId === fileExternalId) return record;
  return null;
}

export function getContent(id: string): DocumentContent | null {
  return contents.get(id) ?? null;
}

export function searchableRecords(): DocumentRecord[] {
  return listRecords().filter(
    (record) => !record.excluded && record.textAvailable && (record.text ?? '').trim().length > 0,
  );
}

export function migrationState(): MigrationState {
  return { ...state };
}

export function lastError(): string | null {
  return lastWriteError;
}

export function repositoryReady(): boolean {
  return initPromise !== null;
}

export function hasStoredOriginal(id: string): boolean {
  return blobs.has(id);
}

export async function loadOriginal(id: string): Promise<Blob | null> {
  if (!indexedDbAvailable() || !blobs.has(id)) return null;
  try {
    const row = await getRow<{ id: string; blob: Blob }>('blobs', id);
    return row?.blob ?? null;
  } catch {
    return null;
  }
}

export async function stats(): Promise<RepositoryStats> {
  let characters = 0;
  for (const content of contents.values()) characters += content.text.length;
  let originalBytes = 0;
  if (indexedDbAvailable() && blobs.size > 0) {
    try {
      const rows = await getAllRows<{ id: string; blob: Blob }>('blobs');
      for (const row of rows) originalBytes += row.blob?.size ?? 0;
    } catch {
      /* the estimate is a courtesy, not a guarantee */
    }
  }
  return {
    strategy: state.strategy,
    documents: records.size,
    characters,
    blobs: blobs.size,
    originalBytes,
    quota: await storageEstimate(),
    unavailableReason: indexedDbUnavailableReason(),
  };
}

/* ------------------------------------------------------------------ */
/* Write                                                              */
/* ------------------------------------------------------------------ */

function split(record: DocumentRecord): { row: DocumentRecord; content: DocumentContent } {
  const content: DocumentContent = {
    id: record.id,
    text: record.text ?? '',
    blocks: record.blocks ?? [],
    preview: record.preview ?? '',
    pages: record.pages ?? [],
  };
  const row: DocumentRecord = {
    ...record,
    // The bulk text does not go in the record row; it has its own store.
    text: '',
    blocks: [],
    preview: '',
    pages: [],
    hasContent: content.text.length > 0,
  };
  return { row, content };
}

function hydrate(row: DocumentRecord, content: DocumentContent | null): DocumentRecord {
  return {
    ...row,
    text: content?.text ?? '',
    blocks: content?.blocks ?? [],
    preview: content?.preview ?? row.preview ?? '',
    pages: content?.pages ?? [],
    hasContent: Boolean(content && content.text.length > 0),
  };
}

/** Persist a record and its text. Cache first, then storage. */
export async function saveRecord(record: DocumentRecord): Promise<boolean> {
  records.set(record.id, record);
  const { row, content } = split(record);
  contents.set(record.id, content);

  if (state.strategy === 'indexeddb' && indexedDbAvailable()) {
    try {
      await putRow('records', row);
      await putRow('content', content);
      lastWriteError = null;
      return true;
    } catch (error) {
      lastWriteError = error instanceof Error ? error.message : 'Could not save the document.';
      // Falling back silently would lose the text on the next reload; instead the
      // record is written to localStorage so the user's approval is not lost.
      persistLegacy(records);
      return false;
    }
  }

  return persistLegacy(records);
}

export async function deleteRecordRow(id: string): Promise<void> {
  records.delete(id);
  contents.delete(id);
  blobs.delete(id);
  if (state.strategy === 'indexeddb' && indexedDbAvailable()) {
    await Promise.allSettled([
      deleteRow('records', id),
      deleteRow('content', id),
      deleteRow('blobs', id),
      deleteRow('thumbs', id),
    ]);
  } else {
    persistLegacy(records);
  }
}

/** Delete only the extracted text — the record, file reference and memory stay. */
export async function dropContent(id: string): Promise<void> {
  const record = records.get(id);
  if (!record) return;
  records.set(id, { ...record, text: '', blocks: [], preview: '', pages: [], hasContent: false });
  contents.delete(id);
  if (state.strategy === 'indexeddb' && indexedDbAvailable()) {
    await putRow('content', { id, text: '', blocks: [], preview: '', pages: [] }).catch(() => undefined);
    const row = records.get(id);
    if (row) await putRow('records', split(row).row).catch(() => undefined);
  } else {
    persistLegacy(records);
  }
}

export async function saveOriginal(id: string, blob: Blob): Promise<boolean> {
  if (state.strategy !== 'indexeddb' || !indexedDbAvailable()) return false;
  try {
    await putRow('blobs', { id, blob });
    blobs.add(id);
    return true;
  } catch (error) {
    lastWriteError = error instanceof Error ? error.message : 'Could not keep a copy of the original.';
    return false;
  }
}

export async function saveThumbnail(id: string, dataUrl: string): Promise<boolean> {
  if (state.strategy !== 'indexeddb' || !indexedDbAvailable()) return false;
  try {
    await putRow('thumbs', { id, dataUrl });
    return true;
  } catch {
    return false;
  }
}

export async function loadThumbnail(id: string): Promise<string | null> {
  if (state.strategy !== 'indexeddb' || !indexedDbAvailable()) return null;
  try {
    const row = await getRow<{ id: string; dataUrl: string }>('thumbs', id);
    return row?.dataUrl ?? null;
  } catch {
    return null;
  }
}

export async function clearRepository(): Promise<void> {
  records.clear();
  contents.clear();
  blobs.clear();
  if (indexedDbAvailable()) {
    await Promise.allSettled(STORES_FOR_CLEAR.map((store) => clearStore(store)));
  }
  write(LEGACY_KEY, []);
  write(MIGRATION_KEY, { ...state, status: 'done', total: 0, migrated: 0 });
}

const STORES_FOR_CLEAR = ['records', 'content', 'blobs', 'thumbs'] as const;

/* ------------------------------------------------------------------ */
/* Legacy localStorage path                                           */
/* ------------------------------------------------------------------ */

function persistLegacy(map: Map<string, DocumentRecord>): boolean {
  const full = [...map.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 400);
  return write(LEGACY_KEY, full);
}

function readLegacy(): DocumentRecord[] {
  return readArray<DocumentRecord>(LEGACY_KEY);
}

/* ------------------------------------------------------------------ */
/* Initialisation + migration                                         */
/* ------------------------------------------------------------------ */

/**
 * Load the repository, migrating from localStorage when needed.
 *
 * Safe to call repeatedly: callers share one promise. Every failure leaves the
 * previous storage untouched.
 */
export function initRepository(): Promise<MigrationState> {
  if (initPromise) return initPromise;
  // v2.0: while the vault is locked there is nothing this process can read, and
  // running the migration ledger write would be refused by the storage layer.
  // Leave the promise unset so the next call (after unlock) really initialises.
  if (lockedVault()) return Promise.resolve(migrationState());
  initPromise = (async () => {
    if (!indexedDbAvailable()) {
      state = {
        ...state,
        status: 'none',
        strategy: 'localstorage',
        error: indexedDbUnavailableReason(),
      };
      for (const record of readLegacy()) records.set(record.id, record);
      return migrationState();
    }

    try {
      await openDb();
      state = { ...state, strategy: 'indexeddb' };
    } catch (error) {
      state = {
        ...state,
        strategy: 'localstorage',
        status: 'failed',
        error: error instanceof Error ? error.message : 'IndexedDB could not be opened.',
      };
      for (const record of readLegacy()) records.set(record.id, record);
      return migrationState();
    }

    await loadFromIndexedDb();
    const legacy = readLegacy();
    const needsMigration = legacy.length > 0 && (records.size === 0 || legacy.some((row) => (row.text ?? '').length > 0));

    if (needsMigration) {
      await runMigration(legacy);
    } else if (legacy.length > 0 && records.size > 0) {
      // Already migrated: the localStorage rows should be metadata-only. If they
      // are not (an older build wrote them), slim them now that IndexedDB has the
      // full record — but only after confirming the content is really there.
      const verified = await verifyContent(legacy);
      if (verified) {
        stripLegacy(legacy);
        state = { ...state, status: 'done', localStripped: true };
      }
    } else {
      state = { ...state, status: 'none' };
    }

    write(MIGRATION_KEY, state);
    return migrationState();
  })();
  return initPromise;
}

async function loadFromIndexedDb(): Promise<void> {
  const [rows, content] = await Promise.all([
    getAllRows<DocumentRecord>('records'),
    getAllRows<DocumentContent>('content'),
  ]);
  const contentById = new Map(content.map((row) => [row.id, row]));
  for (const row of rows) {
    records.set(row.id, hydrate(row, contentById.get(row.id) ?? null));
    const payload = contentById.get(row.id);
    if (payload) contents.set(row.id, payload);
  }
  try {
    const blobRows = await getAllRows<{ id: string }>('blobs');
    for (const row of blobRows) blobs.add(row.id);
  } catch {
    /* a database without the blobs store is still usable */
  }
}

/**
 * Copy localStorage records into IndexedDB in small transactions.
 *
 * Order matters: write → verify → only then touch localStorage. A failure at any
 * point leaves every original record in place and marks the state `failed` with a
 * reason, so `retryMigration()` can try again.
 */
async function runMigration(legacy: DocumentRecord[]): Promise<void> {
  state = {
    ...state,
    status: 'running',
    strategy: 'indexeddb',
    total: legacy.length,
    migrated: 0,
    attempts: state.attempts + 1,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    error: null,
    localStripped: false,
  };

  try {
    for (let i = 0; i < legacy.length; i += BATCH) {
      const batch = legacy.slice(i, i + BATCH);
      const rows: DocumentRecord[] = [];
      const payloads: DocumentContent[] = [];
      for (const record of batch) {
        const { row, content } = split(record);
        rows.push(row);
        payloads.push(content);
      }
      await putRows('records', rows);
      await putRows('content', payloads);
      state = { ...state, migrated: Math.min(legacy.length, i + batch.length) };
    }

    if (!(await verifyMigration(legacy))) {
      throw new Error('The copied documents did not match the originals, so nothing was removed.');
    }

    // Verified: hydrate the cache from what was actually stored, then slim the
    // localStorage rows to metadata so the same text is not held twice.
    await loadFromIndexedDb();
    stripLegacy(legacy);

    state = {
      ...state,
      status: 'done',
      migrated: legacy.length,
      finishedAt: new Date().toISOString(),
      localStripped: true,
    };
    write(MIGRATION_KEY, state);
  } catch (error) {
    state = {
      ...state,
      status: 'failed',
      error: error instanceof Error ? error.message : 'The document migration failed.',
      finishedAt: new Date().toISOString(),
    };
    // The originals are untouched; make sure the app still works from them.
    for (const record of legacy) if (!records.has(record.id)) records.set(record.id, record);
    write(MIGRATION_KEY, state);
  }
}

/** Every id present, and each document's text length matching. */
async function verifyMigration(legacy: DocumentRecord[]): Promise<boolean> {
  const [rowCount, contentCount] = await Promise.all([countRows('records'), countRows('content')]);
  if (rowCount < legacy.length || contentCount < legacy.length) return false;
  return verifyContent(legacy);
}

async function verifyContent(legacy: DocumentRecord[]): Promise<boolean> {
  for (const record of legacy) {
    const expected = (record.text ?? '').length;
    if (expected === 0) continue;
    const stored = await getRow<DocumentContent>('content', record.id);
    if (!stored || stored.text.length !== expected) return false;
  }
  return true;
}

/** Replace the localStorage rows with metadata-only copies (verified already). */
function stripLegacy(legacy: DocumentRecord[]): void {
  const slims = legacy.map((record) => ({
    ...record,
    text: '',
    blocks: [],
    preview: '',
    pages: [],
    storage: 'indexeddb' as const,
  }));
  write(LEGACY_KEY, slims);
  // Older builds wrote a second copy for the processing log; drop it if present.
  try {
    window.localStorage.removeItem('lmru.local.documents.records.backup');
  } catch {
    /* nothing to clean */
  }
}

/** Public retry for a failed or interrupted migration. */
export async function retryMigration(): Promise<MigrationState> {
  if (!indexedDbAvailable()) return migrationState();
  const legacy = readLegacy();
  const withText = legacy.filter((record) => (record.text ?? '').length > 0);
  if (withText.length === 0) {
    // Nothing left to migrate (already slim): just make sure the cache is warm.
    await loadFromIndexedDb();
    state = { ...state, status: records.size > 0 ? 'done' : 'none' };
    write(MIGRATION_KEY, state);
    return migrationState();
  }
  await runMigration(legacy);
  return migrationState();
}

/** Settings are small; they stay in localStorage so a broken IDB cannot hide them. */
export function readStoredSettings(): Record<string, unknown> | null {
  try {
    const raw = window.localStorage.getItem(storageKey(SETTINGS_KEY));
    return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
