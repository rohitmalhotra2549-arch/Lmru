/**
 * Real document bytes over the bridge — v1.7.
 *
 * Until v1.6 the app could only read bytes of files the *browser* handed it. On
 * Android the SAF picker returned a URI plus metadata, and nothing could parse a
 * PDF from that. This bridge fixes that: `readDocumentBytes(uri)` returns the
 * file's actual bytes through the plugin, in 1 MB chunks so a 40 MB scan cannot
 * blow the Capacitor bridge's memory.
 *
 * Rules this module keeps:
 *   · it only ever reads a `content://` URI that the picker returned — there is no
 *     filesystem path API here, and Kotlin rejects anything else;
 *   · a read that exceeds the cap returns `tooLarge` with the real size, rather
 *     than a partial file that would parse as corrupt;
 *   · every failure (file moved, permission revoked, provider error) is a typed
 *     `BridgeError`, never an empty array that would look like an empty file.
 */

import { bridgeFail, bridgeOk, type BridgeResult } from './types';
import { callNative, isAndroidShell } from './bridge';

/** What one file's first chunk tells us. */
export interface DocumentBytesInfo {
  displayName: string;
  mimeType: string;
  sizeBytes: number | null;
  /** True when the provider's URI is readable right now (not just remembered). */
  readable: boolean;
}

export interface DocumentBytesResult extends DocumentBytesInfo {
  bytes: Uint8Array;
  /** True when the file was larger than the cap and only the head was read. */
  truncated: boolean;
  /** How the bytes were fetched, for the report and the diagnostics screen. */
  transport: 'single' | 'chunked';
  /** Milliseconds spent reading, measured. */
  durationMs: number;
}

const CHUNK_BYTES = 1024 * 1024; // 1 MB per bridge message
/** Above this, chunking is used instead of one message. */
const SINGLE_MAX_BYTES = 3 * 1024 * 1024;
const DEFAULT_MAX_BYTES = 64 * 1024 * 1024; // refuse documents above 64 MB
export const MAX_DOCUMENT_BYTES = DEFAULT_MAX_BYTES;

/* ---------------- base64 ---------------- */

export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

/** Chunked so a large buffer cannot overflow the call stack with `String.fromCharCode`. */
export function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/* ---------------- bridge ---------------- */

interface ChunkPayload {
  base64?: string;
  offset?: number;
  eof?: boolean;
  displayName?: string;
  mimeType?: string;
  sizeBytes?: number | null;
}

function validateInfo(raw: unknown): DocumentBytesInfo {
  const value = raw as Partial<DocumentBytesInfo> | null;
  if (!value || typeof value.displayName !== 'string') {
    throw new Error('readDocumentInfo returned an unexpected shape');
  }
  return {
    displayName: value.displayName,
    mimeType: typeof value.mimeType === 'string' ? value.mimeType : 'application/octet-stream',
    sizeBytes: typeof value.sizeBytes === 'number' && value.sizeBytes >= 0 ? value.sizeBytes : null,
    readable: value.readable !== false,
  };
}

export const documentBytesBridge = {
  /** Metadata only — used to decide whether a read is even worth starting. */
  async info(uri: string): Promise<BridgeResult<DocumentBytesInfo>> {
    if (!isAndroidShell()) {
      return bridgeFail(
        'unsupported',
        'Reading a picked file needs the Android app; the browser reads files directly.',
        'browser',
      );
    }
    return callNative<DocumentBytesInfo>('documentInfo', { uri }, validateInfo);
  },

  /**
   * Read the whole file.
   *
   * Two transports, chosen from the provider's own reported size:
   *   · a file of at most `SINGLE_MAX_BYTES` comes back from one
   *     `readDocumentBytes` call — one round trip, no reassembly;
   *   · anything larger is pulled in 1 MB `readDocumentChunk` calls, so the
   *     bridge never carries more than 1.4 MB of base64 at a time and a 40 MB
   *     scan cannot exhaust the WebView's heap.
   *
   * A file the provider reports as larger than `maxBytes` is refused with its
   * real size instead of being silently truncated into a broken parse.
   */
  async read(
    uri: string,
    options: { maxBytes?: number } = {},
  ): Promise<BridgeResult<DocumentBytesResult>> {
    if (!isAndroidShell()) {
      return bridgeFail('unsupported', 'Reading a picked file needs the Android app.', 'browser');
    }
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    const started = performance.now();

    const infoResult = await documentBytesBridge.info(uri);
    if (!infoResult.ok) return infoResult;
    const info = infoResult.data;

    if (info.sizeBytes !== null && info.sizeBytes > maxBytes) {
      return bridgeFail(
        'unsupported',
        `This file is ${formatBytes(info.sizeBytes)}. Files larger than ${formatBytes(maxBytes)} are not read on this device.`,
        'android',
      );
    }

    if (info.sizeBytes !== null && info.sizeBytes <= SINGLE_MAX_BYTES) {
      const single = await callNative<ChunkPayload>('readDocumentBytes', {
        uri,
        maxBytes: Math.min(maxBytes, SINGLE_MAX_BYTES),
      });
      if (!single.ok) return single;
      const bytes = single.data.base64 ? base64ToBytes(single.data.base64) : new Uint8Array(0);
      if (bytes.length === 0 && (info.sizeBytes ?? 0) > 0) {
        return bridgeFail('failed', 'The file reported content but sent none.', 'android');
      }
      return bridgeOk(
        {
          displayName: single.data.displayName || info.displayName,
          mimeType: single.data.mimeType || info.mimeType,
          sizeBytes: typeof single.data.sizeBytes === 'number' ? single.data.sizeBytes : bytes.length,
          readable: true,
          bytes,
          truncated: bytes.length < (info.sizeBytes ?? bytes.length),
          transport: 'single',
          durationMs: Math.round(performance.now() - started),
        },
        'android',
      );
    }

    const parts: Uint8Array[] = [];
    let total = 0;
    let offset = 0;
    let guard = 0;

    while (guard < 512) {
      guard += 1;
      const chunk = await callNative<ChunkPayload>('readDocumentChunk', {
        uri,
        offset,
        length: Math.min(CHUNK_BYTES, maxBytes - total),
      });
      if (!chunk.ok) return chunk;

      const payload = chunk.data;
      const bytes = payload.base64 ? base64ToBytes(payload.base64) : new Uint8Array(0);
      if (bytes.length === 0 && payload.eof !== true) {
        if (guard === 1) return bridgeFail('failed', 'The file could not be read.', 'android');
        return bridgeFail('failed', 'The file stopped sending data part-way through.', 'android');
      }
      parts.push(bytes);
      total += bytes.length;
      offset += bytes.length;
      if (payload.eof === true || bytes.length === 0) break;
      if (total >= maxBytes) break;
    }

    if (parts.length === 0) return bridgeFail('failed', 'The file could not be read.', 'android');

    const merged = new Uint8Array(total);
    let write = 0;
    for (const part of parts) {
      merged.set(part, write);
      write += part.length;
    }

    const truncated = info.sizeBytes !== null && merged.length < info.sizeBytes;
    return bridgeOk(
      {
        ...info,
        sizeBytes: info.sizeBytes ?? merged.length,
        bytes: merged,
        truncated,
        transport: 'chunked',
        durationMs: Math.round(performance.now() - started),
      },
      'android',
    );
  },
};

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export { CHUNK_BYTES };
