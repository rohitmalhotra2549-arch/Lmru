/**
 * Content hashing — v1.6.
 *
 * Two jobs:
 *   · **duplicate prevention**: the same bytes imported twice must resolve to one
 *     document, whatever the file is called;
 *   · **change detection**: a re-import of different bytes under the same name is
 *     genuinely a different document and must not silently overwrite the first.
 *
 * `crypto.subtle` gives SHA-256 where the context allows it (https, localhost,
 * and the Capacitor WebView). Where it is missing the fallback is a 64-bit
 * FNV-1a pair — weaker, so `strength` says which one was used and the UI never
 * claims cryptographic identity it did not compute.
 */

export interface ContentHash {
  hash: string;
  strength: 'sha256' | 'fnv1a64';
}

const textEncoder = new TextEncoder();

function fnv1a64(bytes: Uint8Array): string {
  // Two independent 32-bit lanes, printed together: 64 bits of spread.
  let a = 0x811c9dc5;
  let b = 0xcbf29ce4;
  for (let i = 0; i < bytes.length; i += 1) {
    a ^= bytes[i];
    a = Math.imul(a, 0x01000193) >>> 0;
    b ^= bytes[i] + ((i & 0xff) << 3);
    b = Math.imul(b, 0x01000193) >>> 0;
  }
  return `${a.toString(16).padStart(8, '0')}${b.toString(16).padStart(8, '0')}`;
}

export async function hashBytes(bytes: Uint8Array): Promise<ContentHash> {
  if (typeof crypto !== 'undefined' && crypto.subtle && bytes.length > 0) {
    try {
      const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
      const digest = await crypto.subtle.digest('SHA-256', copy);
      const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
      return { hash: hex, strength: 'sha256' };
    } catch {
      /* fall through to FNV */
    }
  }
  return { hash: fnv1a64(bytes), strength: 'fnv1a64' };
}

export async function hashText(text: string): Promise<ContentHash> {
  return hashBytes(textEncoder.encode(text));
}

/** Short id safe for storage keys and React keys, derived from the full hash. */
export function shortId(hash: string): string {
  return hash.slice(0, 16);
}
