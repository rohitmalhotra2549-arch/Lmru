/**
 * Document access bridge — Android Storage Access Framework.
 *
 * Android uses exactly two intents, and only the one the user tapped:
 *   • `ACTION_OPEN_DOCUMENT`  — a file (or several) the user chose
 *   • `ACTION_OPEN_DOCUMENT_TREE` — one folder the user chose
 *
 * Both grants are persisted with `takePersistableUriPermission` using
 * read-only flags, so a saved reference still opens after a restart. No storage
 * permission is requested for any of this, and `MANAGE_EXTERNAL_STORAGE` does
 * not appear anywhere in the manifest.
 *
 * Browser: a file input, or `webkitdirectory` for the folder case. A browser
 * cannot keep a file handle across reloads, so `persisted` is false and the UI
 * says so instead of implying a permanent library.
 */

import { callNative, nativeRuntime } from './bridge';
import { pickBrowserFiles, readBrowserText } from './browser';
import {
  bridgeOk,
  type BridgeResult,
  type DocumentAccessBridge,
  type PickedDocument,
  type PickedFolder,
} from './types';

export const documentAccessBridge: DocumentAccessBridge = {
  async pick(options) {
    const multiple = options?.multiple ?? false;
    const runtime = await nativeRuntime();

    if (!runtime.bridgeAvailable) {
      const accept = (options?.mimeTypes ?? []).join(',') || undefined;
      const picked = await pickBrowserFiles({ accept, multiple });
      if (!picked.ok) return picked;

      const documents: PickedDocument[] = [];
      for (const file of picked.data) {
        const wantText = options?.readText ?? true;
        const read = wantText ? await readBrowserText(file) : { text: undefined, truncated: false };
        documents.push({
          uri: `browser:${file.name}`,
          displayName: file.name,
          mimeType: file.type || 'application/octet-stream',
          sizeBytes: file.size,
          persisted: false,
          text: read.text,
          textTruncated: read.truncated,
          browserPreviewUrl: URL.createObjectURL(file),
        });
      }
      return bridgeOk(documents, 'browser');
    }

    return callNative<PickedDocument[]>(
      'pickDocuments',
      {
        mimeTypes: options?.mimeTypes ?? ['*/*'],
        multiple,
        readText: options?.readText ?? true,
      },
      (raw) => {
        const items = (raw as { items?: PickedDocument[] })?.items;
        if (!Array.isArray(items)) throw new Error('pickDocuments returned no items');
        return items;
      },
    );
  },

  async pickFolder(): Promise<BridgeResult<PickedFolder>> {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      const picked = await pickBrowserFiles({ directory: true });
      if (!picked.ok) return picked;
      const first = picked.data[0];
      const folderName = first?.webkitRelativePath?.split('/')[0] ?? 'Selected folder';
      return bridgeOk(
        {
          uri: `browser:${folderName}`,
          displayName: folderName,
          persisted: false,
        },
        'browser',
      );
    }
    return callNative<PickedFolder>('pickFolder', undefined, (raw) => {
      const value = raw as Partial<PickedFolder> | null;
      if (!value?.uri) throw new Error('pickFolder returned no folder');
      return { uri: value.uri, displayName: value.displayName ?? 'Selected folder', persisted: value.persisted ?? false };
    });
  },

  async release(uri: string) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      return bridgeOk(true, 'browser');
    }
    return callNative<true>('releaseUri', { uri }, (raw) => {
      if ((raw as { released?: unknown } | null)?.released !== true) {
        throw new Error('That file access could not be released; it may already have expired.');
      }
      return true as const;
    });
  },
};
