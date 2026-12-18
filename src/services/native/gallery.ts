/**
 * Gallery discovery bridge (P27).
 *
 * Wraps the seven Kotlin methods in one object that never lies about its
 * availability: in a browser every call fails with `unsupported` and a message
 * that says so, because there is no photo library to enumerate here.
 *
 * The Kotlin side refuses before querying when the media permission is absent,
 * so a failure from this layer means one of exactly these things —
 * `permission-required`, `unsupported`, `not-found`, `too-large`,
 * `invalid-argument`, `unavailable` — and the code is preserved, never flattened
 * into "something went wrong".
 */

import { callNative, nativeRuntime } from './bridge';
import {
  bridgeFail,
  type BridgeResult,
  type GalleryBridge,
  type GalleryBytesResult,
  type GalleryCapabilityReport,
  type GalleryCountResult,
  type GalleryMediaItem,
  type GalleryPageResult,
  type GalleryThumbnailResult,
  type PermissionReport,
} from './types';

const NOT_HERE =
  'Gallery scanning is an Android feature. In a browser LMRU can only read files you choose.';

async function unavailable<T>(): Promise<BridgeResult<T>> {
  const runtime = await nativeRuntime();
  if (runtime.bridgeAvailable) return bridgeFail('unsupported', NOT_HERE, 'none');
  return bridgeFail('unsupported', NOT_HERE, 'none');
}

export const galleryBridge: GalleryBridge = {
  async capability() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return unavailable<GalleryCapabilityReport>();
    return callNative<GalleryCapabilityReport>('galleryCapability', {}, (raw) => raw as GalleryCapabilityReport);
  },

  async permissionState() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return unavailable<{ sdkInt: number; reports: PermissionReport[] }>();
    return callNative<{ sdkInt: number; reports: PermissionReport[] }>(
      'galleryPermissionState',
      {},
      (raw) => raw as { sdkInt: number; reports: PermissionReport[] },
    );
  },

  async count() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return unavailable<GalleryCountResult>();
    return callNative<GalleryCountResult>('galleryCount', {}, (raw) => raw as GalleryCountResult);
  },

  async queryPage(cursor, limit) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return unavailable<GalleryPageResult>();
    return callNative<GalleryPageResult>(
      'galleryQueryPage',
      { cursor: cursor ?? null, limit },
      (raw) => {
        const page = raw as Partial<GalleryPageResult> | null;
        if (!page || !Array.isArray(page.items)) throw new Error('galleryQueryPage returned no items');
        return {
          items: page.items as GalleryMediaItem[],
          count: page.count ?? page.items.length,
          nextCursor: page.nextCursor ?? null,
          hasMore: Boolean(page.hasMore),
          pageSize: page.pageSize ?? page.items.length,
        };
      },
    );
  },

  async getItem(mediaId) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return unavailable<GalleryMediaItem>();
    return callNative<GalleryMediaItem>('galleryGetItem', { mediaId: String(mediaId) }, (raw) => {
      const item = (raw as { item?: GalleryMediaItem })?.item;
      if (!item) throw new Error('galleryGetItem returned no item');
      return item;
    });
  },

  async thumbnail(mediaId, maxPx) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return unavailable<GalleryThumbnailResult>();
    return callNative<GalleryThumbnailResult>(
      'galleryOpenThumbnail',
      { mediaId: String(mediaId), maxPx },
      (raw) => raw as GalleryThumbnailResult,
    );
  },

  async readBytes(mediaId) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return unavailable<GalleryBytesResult>();
    return callNative<GalleryBytesResult>(
      'galleryReadBytes',
      { mediaId: String(mediaId) },
      (raw) => {
        const bytes = raw as Partial<GalleryBytesResult> | null;
        if (!bytes || typeof bytes.base64 !== 'string') throw new Error('galleryReadBytes returned no bytes');
        return {
          base64: bytes.base64,
          sizeBytes: bytes.sizeBytes ?? 0,
          mimeType: bytes.mimeType ?? 'image/jpeg',
          truncated: false,
        };
      },
    );
  },
};
