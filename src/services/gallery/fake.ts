/**
 * A deterministic stand-in for MediaStore (P27) — **test code**.
 *
 * The scanner cannot be tested in a browser against a real photo library, and a
 * mock that always says yes would test nothing. This provider implements the same
 * contract as the native one and behaves like a phone:
 *
 *   · keyset pagination over `(dateAdded, id)` descending, newest first;
 *   · `hasMore` is computed, not assumed;
 *   · pages can be made to fail, permission can be withdrawn mid-scan, and items
 *     can disappear between calls;
 *   · reads are bounded, and an oversized item fails with `too-large`.
 *
 * It is exported through `window.__lmruGallery.fake` for the suites only. No
 * screen imports it, and it is never reachable from normal app flow.
 */

import type { GalleryProvider, GalleryProviderItem, GalleryProviderPage } from './types';

export interface FakeSpec {
  items: Array<{
    mediaId: number;
    /** Seconds since epoch. Defaults to the media id, so ordering is predictable. */
    dateAdded?: number;
    displayName?: string | null;
    mimeType?: string | null;
    width?: number | null;
    height?: number | null;
    sizeBytes?: number | null;
    dateModified?: number | null;
    dateTaken?: number | null;
    relativePath?: string | null;
    bucketName?: string | null;
    /** Bytes the provider will serve for this id (used by fingerprint tests). */
    content?: string;
  }>;
  /** Permission state the capability reports. Defaults to 'granted'. */
  permissionState?: 'granted' | 'partial' | 'denied' | 'permanently-denied' | 'prompt';
  sdkInt?: number;
  /** Throw `permission-required` on the Nth page request (1-based). */
  revokeAfterPages?: number;
  /** Ids whose read throws `not-found` (simulates a deleted file mid-scan). */
  missingIds?: number[];
  /** Ids whose read throws `too-large`. */
  oversizedIds?: number[];
  /** Maximum bytes the fake will serve. Defaults to 12 MB. */
  maxImageBytes?: number;
  /** Throw on the very first query, to test provider failure handling. */
  failFirstQuery?: boolean;
}

export function createFakeProvider(spec: FakeSpec): GalleryProvider {
  const maxBytes = spec.maxImageBytes ?? 12 * 1024 * 1024;
  let pageRequests = 0;
  let failedOnce = false;

  const sorted = [...spec.items].sort((a, b) => {
    const da = a.dateAdded ?? a.mediaId;
    const db = b.dateAdded ?? b.mediaId;
    if (da === db) return b.mediaId - a.mediaId;
    return db - da;
  });

  const toItem = (raw: FakeSpec['items'][number]): GalleryProviderItem => ({
    mediaId: raw.mediaId,
    contentUri: `content://media/external/images/media/${raw.mediaId}`,
    displayName: raw.displayName === undefined ? `IMG_${raw.mediaId}.jpg` : raw.displayName,
    mimeType: raw.mimeType === undefined ? 'image/jpeg' : raw.mimeType,
    width: raw.width === undefined ? 4032 : raw.width,
    height: raw.height === undefined ? 3024 : raw.height,
    sizeBytes: raw.sizeBytes === undefined ? 2_400_000 : raw.sizeBytes,
    dateAdded: raw.dateAdded === undefined ? raw.mediaId : raw.dateAdded,
    dateModified: raw.dateModified === undefined ? raw.mediaId : raw.dateModified,
    dateTaken: raw.dateTaken === undefined ? null : raw.dateTaken,
    relativePath: raw.relativePath === undefined ? 'DCIM/Camera/' : raw.relativePath,
    bucketName: raw.bucketName === undefined ? 'Camera' : raw.bucketName,
  });

  const permissionOk = () => (spec.permissionState ?? 'granted') === 'granted' || (spec.permissionState ?? 'granted') === 'partial';

  return {
    async capability() {
      const sdk = spec.sdkInt ?? 34;
      const state = spec.permissionState ?? 'granted';
      return {
        supported: sdk >= 33,
        canQuery: sdk >= 33 && permissionOk(),
        partial: state === 'partial',
        sdkInt: sdk,
        pageSize: 50,
        maxImageBytes: maxBytes,
        permissionState: state,
        notes: [],
      };
    },

    async count() {
      return { total: sorted.length, exact: true };
    },

    async queryPage(cursor: string | null, limit: number): Promise<GalleryProviderPage> {
      pageRequests += 1;
      if (spec.failFirstQuery && !failedOnce) {
        failedOnce = true;
        throw Object.assign(new Error('The gallery could not be read on this phone.'), { code: 'unavailable' });
      }
      if (!permissionOk()) {
        throw Object.assign(new Error('Gallery access has not been granted.'), { code: 'permission-required' });
      }
      if (spec.revokeAfterPages !== undefined && pageRequests > spec.revokeAfterPages) {
        throw Object.assign(new Error('Gallery access was withdrawn during the scan.'), { code: 'permission-required' });
      }

      let start = 0;
      if (cursor) {
        const [dateAdded, id] = cursor.split(':').map((part) => Number(part));
        start = sorted.findIndex((raw) => {
          const da = raw.dateAdded ?? raw.mediaId;
          const mid = raw.mediaId;
          return da < dateAdded || (da === dateAdded && mid < id);
        });
        if (start < 0) start = sorted.length;
      }

      const slice = sorted.slice(start, start + limit);
      const hasMore = start + slice.length < sorted.length;
      const last = slice[slice.length - 1];
      return {
        items: slice.map(toItem),
        hasMore,
        nextCursor: last ? `${last.dateAdded ?? last.mediaId}:${last.mediaId}` : null,
      };
    },

    async getItem(mediaId: number) {
      // The native bridge checks the permission before every query, including a
      // single-item lookup; the fake does the same so the revoked state is
      // reachable in tests.
      if (!permissionOk()) {
        throw Object.assign(new Error('Gallery access has not been granted.'), { code: 'permission-required' });
      }
      const found = sorted.find((raw) => raw.mediaId === mediaId);
      if (!found) return null;
      if ((spec.missingIds ?? []).includes(mediaId)) {
        throw Object.assign(new Error('That photo could not be read.'), { code: 'unavailable' });
      }
      return toItem(found);
    },

    async readBytes(mediaId: number) {
      if (!permissionOk()) {
        throw Object.assign(new Error('Gallery access has not been granted.'), { code: 'permission-required' });
      }
      if ((spec.oversizedIds ?? []).includes(mediaId)) {
        throw Object.assign(new Error('That photo is larger than 12 MB, which this build does not read.'), { code: 'too-large' });
      }
      const found = sorted.find((raw) => raw.mediaId === mediaId);
      if (!found) {
        throw Object.assign(new Error('That photo is no longer in the gallery.'), { code: 'not-found' });
      }
      const content = found.content ?? `photo-${mediaId}`;
      const encoded = btoa(content);
      return { base64: encoded, sizeBytes: content.length };
    },
  };
}
