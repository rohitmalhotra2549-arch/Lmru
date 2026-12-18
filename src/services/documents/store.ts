/**
 * Document storage facade — v1.6, re-pointed at IndexedDB in v1.7.
 *
 * The exported names and shapes are unchanged so the queue, the service, Ask AI
 * and the screens did not have to be rewritten. What changed is *where the bytes
 * go*: `repo.ts` keeps records and text in IndexedDB when it is available and
 * falls back to the v1.6 localStorage path when it is not.
 *
 * Settings and the error log stay in localStorage on purpose: they are tiny, and
 * they must still be readable when the document database is broken — which is
 * exactly when the user needs to see what went wrong.
 */

import { readArray, readResult, remove, write } from '../local/storage';
import {
  deleteRecordRow,
  dropContent,
  findRecordByExternalId,
  findRecordByHash,
  getContent,
  getRecord,
  initRepository,
  listRecords,
  migrationState,
  retryMigration,
  saveRecord,
  searchableRecords,
  type DocumentContent,
  type MigrationState,
} from './repo';
import type { DocumentError, DocumentRecord } from './types';

const ERRORS_KEY = 'documents.errors';
const SETTINGS_KEY = 'documents.settings';

const MAX_RECORDS = 400;
const MAX_ERRORS = 40;

export interface DocumentSettings {
  /** Queue paused by the user. */
  paused: boolean;
  /** Ask before saving a reviewed document as a memory. Always true today. */
  confirmBeforeSaving: boolean;
  /** Keep extracted text after the memory is deleted. */
  keepTextAfterDelete: boolean;
  /**
   * v1.7: keep a local copy of the original file (IndexedDB), so it can be
   * re-processed or re-read without asking for the file again. Off by default —
   * a copy of a bill is the user's data, and taking one is their decision.
   */
  keepOriginals: boolean;
  /** v1.7: run on-device text recognition when a file has no text layer. */
  ocrEnabled: boolean;
}

const DEFAULT_SETTINGS: DocumentSettings = {
  paused: false,
  confirmBeforeSaving: true,
  keepTextAfterDelete: false,
  keepOriginals: false,
  ocrEnabled: true,
};

/* ---------------- records ---------------- */

/** Start (or join) the load + migration. Screens await this before their first read. */
export function ready(): Promise<MigrationState> {
  return initRepository();
}

export function migration(): MigrationState {
  return migrationState();
}

export function retryMigrate(): Promise<MigrationState> {
  return retryMigration();
}

export function loadDocuments(): DocumentRecord[] {
  return listRecords();
}

export function loadDocument(id: string): DocumentRecord | null {
  return getRecord(id);
}

export function loadContent(id: string): DocumentContent | null {
  return getContent(id);
}

export function findByHash(hash: string): DocumentRecord | null {
  return findRecordByHash(hash);
}

export function findByFileExternalId(fileExternalId: string): DocumentRecord | null {
  return findRecordByExternalId(fileExternalId);
}

export function saveDocuments(records: DocumentRecord[]): Promise<boolean> {
  const capped = [...records].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, MAX_RECORDS);
  return capped.reduce<Promise<boolean>>(
    (chain, record) => chain.then((ok) => saveRecord(record).then((next) => ok && next)),
    Promise.resolve(true),
  );
}

export function upsertDocument(record: DocumentRecord): Promise<boolean> {
  return saveRecord(record);
}

export function removeDocument(id: string): Promise<boolean> {
  return deleteRecordRow(id).then(() => true);
}

/**
 * Delete the extracted text but keep the document reference — the "delete
 * extracted text" control, which must not destroy the user's memory or file.
 */
export async function clearExtractedText(id: string): Promise<DocumentRecord | null> {
  const record = getRecord(id);
  if (!record) return null;
  await dropContent(id);
  const updated = getRecord(id);
  if (!updated) return null;
  const next: DocumentRecord = {
    ...updated,
    textAvailable: false,
    text: '',
    blocks: [],
    fields: [],
    preview: '',
    pages: [],
    status: updated.support === 'unsupported' ? 'unsupported' : 'partial',
    reason: 'Extracted text was deleted. The file and memory are unchanged.',
  };
  await saveRecord(next);
  return next;
}

export async function setExcluded(id: string, excluded: boolean): Promise<DocumentRecord | null> {
  const record = getRecord(id);
  if (!record) return null;
  const next = { ...record, excluded };
  await saveRecord(next);
  return next;
}

export function searchableDocuments(): DocumentRecord[] {
  return searchableRecords();
}

/* ---------------- error log ---------------- */

export function loadErrors(): DocumentError[] {
  return readArray<DocumentError>(ERRORS_KEY);
}

/** Records a failure. The message is a code and a short reason — never text. */
export function logError(error: DocumentError): void {
  const errors = loadErrors();
  errors.unshift(error);
  write(ERRORS_KEY, errors.slice(0, MAX_ERRORS));
}

export function clearErrors(): void {
  remove(ERRORS_KEY);
}

/* ---------------- settings ---------------- */

export function loadSettings(): DocumentSettings {
  const result = readResult<Partial<DocumentSettings>>(SETTINGS_KEY, {}, 'object');
  return { ...DEFAULT_SETTINGS, ...result.value };
}

export function saveSettings(patch: Partial<DocumentSettings>): DocumentSettings {
  const next = { ...loadSettings(), ...patch };
  write(SETTINGS_KEY, next);
  return next;
}

/* ---------------- bulk ---------------- */

/** Wipes the pipeline (documents + log) — used by the export/reset screens. */
export async function clearAllDocuments(): Promise<boolean> {
  const records = loadDocuments();
  await Promise.all(records.map((record) => deleteRecordRow(record.id)));
  write(ERRORS_KEY, []);
  return true;
}

export type { MigrationState, DocumentContent };
