/**
 * Gallery discovery types (P27).
 *
 * The shapes here are deliberately strict about absence: every optional fact is
 * `| null`, and there is no default that could be mistaken for a reading. A photo
 * whose width the provider would not give has `width: null`, not `0`.
 */

import type { GalleryAccessLevel } from './permissions';

/** Where a scan currently stands. Only `complete` means the whole library was seen. */
export type GalleryScanStatus =
  | 'idle'
  | 'scanning'
  | 'paused'
  | 'cancelled'
  | 'complete'
  | 'partial'
  | 'blocked';

export type GalleryScanErrorCode =
  | 'permission-required'
  | 'unsupported'
  | 'not-found'
  | 'too-large'
  | 'invalid-argument'
  | 'unavailable'
  | 'vault-locked'
  | 'cancelled';

export interface GalleryScanError {
  code: GalleryScanErrorCode;
  /** One sentence, safe to show. Never contains a path, URI detail or exception text. */
  message: string;
  mediaId?: number;
}

/** How an indexed item currently stands relative to the gallery. */
export type GalleryItemStatus =
  | 'indexed' // present and readable at the last check
  | 'changed' // present, but its content fingerprint differs from the last one
  | 'inaccessible' // present in the index, but the last read failed for a non-permission reason
  | 'deleted' // the provider says it is gone
  | 'revoked'; // the last read failed because permission was withdrawn

export type FingerprintKind = 'sha256-full' | 'unavailable';

/**
 * One row of the encrypted index.
 *
 * No image bytes, no thumbnail, no OCR text — this phase stores what it takes to
 * find and re-open the original, nothing more.
 */
export interface GalleryIndexRecord {
  mediaId: number;
  contentUri: string;
  displayName: string | null;
  mimeType: string | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  dateAdded: number | null;
  dateModified: number | null;
  dateTaken: number | null;
  relativePath: string | null;
  bucketName: string | null;
  /** SHA-256 over the whole file, or null when it could not be read in full. */
  fingerprint: string | null;
  /** Says what kind of value `fingerprint` is; never a partial hash called full. */
  fingerprintKind: FingerprintKind;
  status: GalleryItemStatus;
  /**
   * When the same pixels are indexed under two MediaStore ids (a copy, a
   * re-save, a move that changed the id), the later one points at the first. It
   * is still its own gallery entry, but anything derived later — a memory, a
   * receipt — must be created once.
   */
  duplicateOf: number | null;
  firstDiscoveredAt: string;
  lastCheckedAt: string;
  error: GalleryScanError | null;
}

export interface GalleryScanState {
  status: GalleryScanStatus;
  /** Keyset cursor to resume from; null means "start at the newest photo". */
  cursor: string | null;
  pagesProcessed: number;
  itemsDiscovered: number;
  itemsSkipped: number;
  itemsFailed: number;
  startedAt: string | null;
  lastScanAt: string | null;
  lastPermission: GalleryAccessLevel | null;
  blockedReason: string | null;
}

export interface GalleryScanProgress extends GalleryScanState {
  /** Counted from the index, not from a promise. */
  indexedTotal: number;
  currentPageItems: number;
}

export interface GalleryScanSummary {
  status: GalleryScanStatus;
  pagesProcessed: number;
  itemsDiscovered: number;
  itemsSkipped: number;
  itemsFailed: number;
  blockedReason: string | null;
  errors: GalleryScanError[];
}

/**
 * The seam between the scanner and Android.
 *
 * `nativeProvider()` is the real one; the automated suites inject a deterministic
 * fake that obeys the same contract, so pagination, resume and dedupe are tested
 * against behaviour rather than against a mock that always says yes.
 */
export interface GalleryProvider {
  capability(): Promise<GalleryProviderCapability>;
  count(): Promise<{ total: number | null; exact: boolean }>;
  queryPage(cursor: string | null, limit: number): Promise<GalleryProviderPage>;
  getItem(mediaId: number): Promise<GalleryProviderItem | null>;
  readBytes(mediaId: number): Promise<{ base64: string; sizeBytes: number }>;
}

export interface GalleryProviderCapability {
  supported: boolean;
  canQuery: boolean;
  partial: boolean;
  sdkInt: number;
  pageSize: number;
  maxImageBytes: number;
  permissionState: string;
  notes: string[];
}

export interface GalleryProviderItem {
  mediaId: number;
  contentUri: string;
  displayName: string | null;
  mimeType: string | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  dateAdded: number | null;
  dateModified: number | null;
  dateTaken: number | null;
  relativePath: string | null;
  bucketName: string | null;
}

export interface GalleryProviderPage {
  items: GalleryProviderItem[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** Stable identity for an item: the MediaStore id, as a string key. */
export function mediaKey(mediaId: number): string {
  return `m${mediaId}`;
}

/** Keyset cursor in the same `dateAdded:id` form the native bridge emits. */
export function cursorFor(item: GalleryProviderItem): string | null {
  if (item.dateAdded === null) return null;
  return `${item.dateAdded}:${item.mediaId}`;
}
