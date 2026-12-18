/**
 * Media access bridge.
 *
 * Android: the system photo picker (API 33+) or the document picker for media,
 * so the user picks exact items and LMRU never gets a library-wide grant.
 * Browser: a normal file input, which is a real fallback — the picked file is
 * read locally and nothing is uploaded.
 *
 * The browser fallback is honest about what it cannot do: a browser file has no
 * durable URI, so `persisted` is always false there and the metadata screen
 * says the reference lasts for this session only.
 */

import { callNative, nativeRuntime } from './bridge';
import { pickBrowserFiles } from './browser';
import {
  bridgeOk,
  type MediaAccessBridge,
  type MediaKind,
  type PickedMedia,
} from './types';

const ACCEPT: Record<MediaKind, string> = {
  images: 'image/*',
  videos: 'video/*',
  audio: 'audio/*',
};

export const mediaAccessBridge: MediaAccessBridge = {
  async pick(kind, options) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      const picked = await pickBrowserFiles({
        accept: ACCEPT[kind],
        multiple: options?.multiple ?? false,
      });
      if (!picked.ok) return picked;
      return bridgeOk(
        picked.data.map<PickedMedia>((file) => ({
          uri: `browser:${file.name}`,
          displayName: file.name,
          mimeType: file.type || `${kind}/*`,
          sizeBytes: file.size,
          persisted: false,
          browserPreviewUrl: URL.createObjectURL(file),
        })),
        'browser',
      );
    }

    return callNative<PickedMedia[]>(
      'pickMedia',
      { kind, multiple: options?.multiple ?? false },
      (raw) => {
        const items = (raw as { items?: PickedMedia[] })?.items;
        if (!Array.isArray(items)) throw new Error('pickMedia returned no items');
        return items;
      },
    );
  },
};
