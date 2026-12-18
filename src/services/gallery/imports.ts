/**
 * Picked photos (P28).
 *
 * The second, narrower way into the phone's gallery: the system photo picker.
 * A pick is a grant for exactly those files and nothing else, so this ledger is
 * deliberately tiny and deliberately not an index:
 *
 *   · it stores what the picker reported — URI, name, MIME type, size — plus
 *     when it arrived and whether the grant survives a restart;
 *   · it never stores image bytes, a thumbnail or a filesystem path. A picker
 *     URI is `content://media/picker/...`; there is no path to store;
 *   · it dedupes by URI, so picking the same photo twice does not create two
 *     rows, and it is capped, so a user who picks for an hour cannot grow an
 *     unbounded list.
 *
 * Nothing here reads a photo. "Imported" in this phase means "LMRU knows you
 * chose this file and can ask Android to open it again" — not "LMRU has read,
 * understood or copied it".
 */

import { read, write } from '../local/storage';
import { vaultState } from '../security/vault';
import type { PickedMedia } from '../native/types';

const IMPORTS_KEY = 'gallery.imports';

/** Enough for a hand-picked library; a whole-gallery import is a scan, not this. */
export const MAX_IMPORTS = 500;

export interface PickedPhotoRecord {
  /** The URI is the identity: it is what re-opens the file. */
  id: string;
  /** `content://…` on Android, never a filesystem path. */
  uri: string;
  displayName: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  /** False when the grant lasts only for this session (browser fallback, one-shot pick). */
  persisted: boolean;
  importedAt: string;
  /** A constant, not a claim to verify: this module has no code path that stores bytes. */
  bytesStored: false;
}

function vaultLocked(): boolean {
  return vaultState() === 'locked';
}

export function loadImports(): PickedPhotoRecord[] {
  if (vaultLocked()) return [];
  const raw = read<PickedPhotoRecord[]>(IMPORTS_KEY, []);
  return Array.isArray(raw) ? raw.filter((row) => row && typeof row.uri === 'string') : [];
}

export function saveImports(rows: PickedPhotoRecord[]): boolean {
  if (vaultLocked()) return false;
  return write(IMPORTS_KEY, rows.slice(0, MAX_IMPORTS));
}

export interface ImportPickResult {
  added: number;
  duplicates: number;
  overflow: number;
  /** False when the vault is locked: the pick happened, nothing was written. */
  stored: boolean;
}

/** Record what the picker just handed over. Never reads or copies the file. */
export function recordPicked(items: PickedMedia[], now = new Date()): ImportPickResult {
  const existing = loadImports();
  const seen = new Set(existing.map((row) => row.id));
  const fresh: PickedPhotoRecord[] = [];
  let duplicates = 0;

  for (const item of items) {
    const id = String(item.uri ?? '').trim();
    if (!id) continue;
    if (seen.has(id)) {
      duplicates += 1;
      continue;
    }
    seen.add(id);
    fresh.push({
      id,
      uri: id,
      displayName: typeof item.displayName === 'string' && item.displayName ? item.displayName : null,
      mimeType: typeof item.mimeType === 'string' && item.mimeType ? item.mimeType : null,
      sizeBytes: typeof item.sizeBytes === 'number' && item.sizeBytes >= 0 ? item.sizeBytes : null,
      persisted: item.persisted === true,
      importedAt: now.toISOString(),
      bytesStored: false,
    });
  }

  const room = Math.max(0, MAX_IMPORTS - existing.length);
  const accepted = fresh.slice(0, room);
  const overflow = fresh.length - accepted.length;

  if (accepted.length === 0) {
    return { added: 0, duplicates, overflow, stored: !vaultLocked() };
  }
  const stored = saveImports([...accepted, ...existing]);
  return { added: accepted.length, duplicates, overflow, stored };
}

export function removeImport(id: string): boolean {
  const rows = loadImports();
  const next = rows.filter((row) => row.id !== id);
  if (next.length === rows.length) return false;
  return saveImports(next);
}

/** Deletes the ledger only. The photos themselves are untouched — by design. */
export function clearImports(): boolean {
  if (vaultLocked()) return false;
  return saveImports([]);
}

export interface ImportStats {
  total: number;
  /** Null when nothing has been imported: an absence, not a date. */
  lastImportedAt: string | null;
  sessionOnly: number;
}

export function importStats(): ImportStats {
  const rows = loadImports();
  let last: string | null = null;
  let sessionOnly = 0;
  for (const row of rows) {
    if (row.persisted === false) sessionOnly += 1;
    if (!last || row.importedAt > last) last = row.importedAt;
  }
  return { total: rows.length, lastImportedAt: last, sessionOnly };
}

export const IMPORT_COPY = {
  whatIsStored: 'The picker’s own description of each file — name, type, size, and when you picked it.',
  whatIsNotStored: 'No image bytes, no thumbnail, no file path, and nothing leaves this phone.',
  why: 'A pick grants LMRU exactly the files you chose. It cannot see anything else.',
} as const;
