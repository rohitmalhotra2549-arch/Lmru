/**
 * Identity and duplicate prevention for gallery items (P27).
 *
 * Two separate identities, deliberately not merged:
 *
 *   · **media id** — the MediaStore identity on *this* device. It is what makes
 *     "the same photo, seen again" cheap to recognise, and it is what the index
 *     is keyed by.
 *   · **fingerprint** — SHA-256 over the whole file, when the whole file was read.
 *     It is what recognises the same pixels under a different id (re-saved,
 *     copied, renamed, re-imported).
 *
 * A file larger than the 12 MB read cap is **not** fingerprinted at all. It is
 * recorded as `fingerprint: null, fingerprintKind: 'unavailable'` — a partial
 * hash is not a weaker fingerprint, it is a different thing, and calling it
 * SHA-256 would be a lie the next comparison would act on.
 */

import type { GalleryIndexRecord, GalleryProviderItem } from './types';

/** SHA-256 of the exact bytes, lowercase hex. Throws if the runtime has no crypto. */
export async function fingerprintBytes(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error('This runtime cannot compute a SHA-256 fingerprint.');
  // Copy into a fresh buffer: some engines refuse a view with a byteOffset.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await subtle.digest('SHA-256', copy);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Decode base64 (native returns base64) without touching the DOM. */
export function base64ToBytes(base64: string): Uint8Array {
  const binary = globalThis.atob ? globalThis.atob(base64) : '';
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export type IndexAction = 'create' | 'update' | 'changed' | 'reappear' | 'skip';

export interface IndexDecision {
  action: IndexAction;
  reason: string;
  /** True when the stored bytes are known to be different from the new ones. */
  contentChanged: boolean;
}

/**
 * What to do with an item that the provider just reported.
 *
 * The rules, in order:
 *   1. nothing stored ......................... create
 *   2. status was deleted/revoked ............. reappear (it is back, or readable again)
 *   3. both fingerprints known and equal ...... skip
 *   4. both fingerprints known and different .. changed
 *   5. no fingerprint, but size+mtime equal ... skip (cheap, and honest about being cheap)
 *   6. otherwise .............................. update
 *
 * Rule 5 is the only place a heuristic is used, and it is used to *avoid* work,
 * never to assert that two images are the same content.
 */
export function decideIndexAction(
  existing: GalleryIndexRecord | undefined,
  item: GalleryProviderItem,
  fingerprint: string | null,
): IndexDecision {
  if (!existing) return { action: 'create', reason: 'not indexed before', contentChanged: false };

  if (existing.status === 'deleted' || existing.status === 'revoked') {
    return { action: 'reappear', reason: `previously ${existing.status}`, contentChanged: false };
  }

  if (existing.fingerprint && fingerprint) {
    if (existing.fingerprint === fingerprint) {
      return { action: 'skip', reason: 'same fingerprint', contentChanged: false };
    }
    return { action: 'changed', reason: 'fingerprint differs', contentChanged: true };
  }

  const sameSize = existing.sizeBytes !== null && item.sizeBytes !== null && existing.sizeBytes === item.sizeBytes;
  const sameModified =
    existing.dateModified !== null && item.dateModified !== null && existing.dateModified === item.dateModified;
  if (sameSize && sameModified) {
    return { action: 'skip', reason: 'same size and modification time (no fingerprint)', contentChanged: false };
  }
  return { action: 'update', reason: 'metadata differs', contentChanged: true };
}

/**
 * Build or refresh a record from a reported item.
 *
 * `discoveredAt` is preserved across updates: it is when LMRU first saw the
 * photo, not when it last looked.
 */
export function mergeRecord(
  existing: GalleryIndexRecord | undefined,
  item: GalleryProviderItem,
  fingerprint: string | null,
  now: string,
  duplicateOf: number | null = null,
): GalleryIndexRecord {
  return {
    mediaId: item.mediaId,
    contentUri: item.contentUri,
    displayName: item.displayName,
    mimeType: item.mimeType,
    width: item.width,
    height: item.height,
    sizeBytes: item.sizeBytes,
    dateAdded: item.dateAdded,
    dateModified: item.dateModified,
    dateTaken: item.dateTaken,
    relativePath: item.relativePath,
    bucketName: item.bucketName,
    fingerprint: fingerprint ?? existing?.fingerprint ?? null,
    fingerprintKind:
      fingerprint !== null || existing?.fingerprint
        ? 'sha256-full'
        : 'unavailable',
    status: 'indexed',
    duplicateOf: duplicateOf ?? existing?.duplicateOf ?? null,
    firstDiscoveredAt: existing?.firstDiscoveredAt ?? now,
    lastCheckedAt: now,
    error: null,
  };
}
