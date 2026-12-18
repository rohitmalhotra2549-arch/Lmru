/**
 * The native gallery provider (P27).
 *
 * Adapts `nativeBridges.gallery` (seven Kotlin methods) to the `GalleryProvider`
 * interface the scanner talks to. Every failure keeps its code: a scan that stops
 * because permission was withdrawn must be able to say exactly that, not
 * "unavailable".
 */

import { nativeBridges } from '../native';
import type { BridgeResult } from '../native/types';
import type { GalleryProvider, GalleryProviderCapability, GalleryProviderItem, GalleryProviderPage } from './types';

/** A provider failure carrying the bridge's own code. */
export class GalleryProviderError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'GalleryProviderError';
    this.code = code;
  }
}

function unwrap<T>(result: BridgeResult<T>): T {
  if (result.ok) return result.data;
  throw new GalleryProviderError(result.error.code, result.error.message);
}

function toItem(raw: {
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
}): GalleryProviderItem {
  return {
    mediaId: raw.mediaId,
    contentUri: raw.contentUri,
    displayName: raw.displayName ?? null,
    mimeType: raw.mimeType ?? null,
    width: raw.width ?? null,
    height: raw.height ?? null,
    sizeBytes: raw.sizeBytes ?? null,
    dateAdded: raw.dateAdded ?? null,
    dateModified: raw.dateModified ?? null,
    dateTaken: raw.dateTaken ?? null,
    relativePath: raw.relativePath ?? null,
    bucketName: raw.bucketName ?? null,
  };
}

export function nativeGalleryProvider(): GalleryProvider {
  return {
    async capability(): Promise<GalleryProviderCapability> {
      const report = unwrap(await nativeBridges.gallery.capability());
      return {
        supported: report.supported,
        canQuery: report.canQuery,
        partial: report.partial,
        sdkInt: report.sdkInt,
        pageSize: report.pageSize,
        maxImageBytes: report.maxImageBytes,
        permissionState: report.permissionState,
        notes: Array.isArray(report.notes) ? report.notes : [],
      };
    },

    async count() {
      const result = unwrap(await nativeBridges.gallery.count());
      return { total: result.total ?? null, exact: result.exact };
    },

    async queryPage(cursor: string | null, limit: number): Promise<GalleryProviderPage> {
      const page = unwrap(await nativeBridges.gallery.queryPage(cursor, limit));
      return {
        items: page.items.map(toItem),
        nextCursor: page.nextCursor ?? null,
        hasMore: Boolean(page.hasMore),
      };
    },

    async getItem(mediaId: number) {
      const result = await nativeBridges.gallery.getItem(mediaId);
      if (!result.ok) {
        if (result.error.code === 'not-found') return null;
        throw new GalleryProviderError(result.error.code, result.error.message);
      }
      return toItem(result.data);
    },

    async readBytes(mediaId: number) {
      const bytes = unwrap(await nativeBridges.gallery.readBytes(mediaId));
      return { base64: bytes.base64, sizeBytes: bytes.sizeBytes };
    },
  };
}
