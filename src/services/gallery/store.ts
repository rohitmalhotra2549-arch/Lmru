/**
 * The encrypted gallery index (P27).
 *
 * Written through `local/storage.ts`, which is the app's single sealing seam:
 * when a vault exists every value here is an AES-256-GCM envelope, and while the
 * vault is locked `read()` returns nothing and `write()` refuses. That is why
 * this module never keeps its own copy of anything — a second cache would be a
 * plaintext copy of a protected index.
 *
 * What is stored: MediaStore ids, content URIs, metadata the provider reported,
 * a fingerprint, and a status. What is never stored: image bytes, thumbnails,
 * OCR text, or filesystem paths.
 */

import { read, write } from '../local/storage';
import { vaultState } from '../security/vault';
import type { GalleryIndexRecord, GalleryItemStatus, GalleryScanState } from './types';
import { mediaKey } from './types';

const INDEX_KEY = 'gallery.index';
const STATE_KEY = 'gallery.scan';

export function vaultLocked(): boolean {
  return vaultState() === 'locked';
}

/** True when an index can be read at all (no vault, or an unlocked one). */
export function indexReadable(): boolean {
  return !vaultLocked();
}

export function loadIndex(): Record<string, GalleryIndexRecord> {
  if (!indexReadable()) return {};
  const raw = read<Record<string, GalleryIndexRecord>>(INDEX_KEY, {});
  return raw && typeof raw === 'object' ? raw : {};
}

export function saveIndex(index: Record<string, GalleryIndexRecord>): boolean {
  if (vaultLocked()) return false;
  return write(INDEX_KEY, index);
}

export function getRecord(mediaId: number): GalleryIndexRecord | null {
  return loadIndex()[mediaKey(mediaId)] ?? null;
}

export function putRecord(record: GalleryIndexRecord): boolean {
  if (vaultLocked()) return false;
  const index = loadIndex();
  index[mediaKey(record.mediaId)] = record;
  return saveIndex(index);
}

/** Remove one row. Never touches the photo itself — the gallery is untouched. */
export function removeRecord(mediaId: number): boolean {
  const index = loadIndex();
  const key = mediaKey(mediaId);
  if (!(key in index)) return false;
  delete index[key];
  return saveIndex(index);
}

export function clearIndex(): boolean {
  if (vaultLocked()) return false;
  return write(INDEX_KEY, {});
}

export const EMPTY_SCAN_STATE: GalleryScanState = {
  status: 'idle',
  cursor: null,
  pagesProcessed: 0,
  itemsDiscovered: 0,
  itemsSkipped: 0,
  itemsFailed: 0,
  startedAt: null,
  lastScanAt: null,
  lastPermission: null,
  blockedReason: null,
};

export function loadScanState(): GalleryScanState {
  if (!indexReadable()) return { ...EMPTY_SCAN_STATE };
  const raw = read<Partial<GalleryScanState>>(STATE_KEY, {});
  return { ...EMPTY_SCAN_STATE, ...(raw && typeof raw === 'object' ? raw : {}) };
}

export function saveScanState(patch: Partial<GalleryScanState>): GalleryScanState {
  const next = { ...loadScanState(), ...patch };
  if (indexReadable()) write(STATE_KEY, next);
  return next;
}

export interface IndexStats {
  total: number;
  byStatus: Record<GalleryItemStatus, number>;
  /** How many rows carry a full-content SHA-256. */
  fingerprinted: number;
}

export function indexStats(): IndexStats {
  const index = loadIndex();
  const byStatus: Record<GalleryItemStatus, number> = {
    indexed: 0,
    changed: 0,
    inaccessible: 0,
    deleted: 0,
    revoked: 0,
  };
  let fingerprinted = 0;
  for (const record of Object.values(index)) {
    byStatus[record.status] = (byStatus[record.status] ?? 0) + 1;
    if (record.fingerprint) fingerprinted += 1;
  }
  return { total: Object.keys(index).length, byStatus, fingerprinted };
}
