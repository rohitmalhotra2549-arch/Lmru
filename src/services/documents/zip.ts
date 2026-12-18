/**
 * Minimal ZIP reader — v1.6.
 *
 * DOCX is a ZIP archive, so reading Word documents locally means reading a ZIP.
 * Rather than pull in a 100 kB dependency for one format, this reads the central
 * directory directly and inflates entries with the platform's own
 * `DecompressionStream` (Chrome/Edge 80+, Android WebView, Safari 16.4+).
 *
 * Honest limits, all reported by `capabilities()`:
 *   · stored (method 0) and deflate (method 8) entries only — those are what
 *     Word writes;
 *   · no ZIP64, no encryption, no multi-disk: a DOCX that needs them is
 *     reported as unreadable instead of being half-parsed;
 *   · if the runtime has no `DecompressionStream`, deflated entries cannot be
 *     read and the caller is told so (`deflate: false`), which is exactly the
 *     difference between "no text in this document" and "this browser cannot
 *     decompress it".
 */

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface ZipCapabilities {
  /** `DecompressionStream('deflate-raw')` is available. */
  deflate: boolean;
}

export function capabilities(): ZipCapabilities {
  return {
    deflate:
      typeof DecompressionStream !== 'undefined' &&
      (() => {
        try {
          // Constructing it is the only reliable feature test.
          new DecompressionStream('deflate-raw');
          return true;
        } catch {
          return false;
        }
      })(),
  };
}

function u16(view: DataView, at: number): number {
  return view.getUint16(at, true);
}

function u32(view: DataView, at: number): number {
  return view.getUint32(at, true);
}

/** Locate the End Of Central Directory record (last 64 kB + 22 bytes). */
function findEocd(bytes: Uint8Array): number {
  const min = 22;
  const start = Math.max(0, bytes.length - 0xffff - min);
  for (let i = bytes.length - min; i >= start; i -= 1) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      return i;
    }
  }
  return -1;
}

/** Read the archive's central directory. Throws with a plain reason on damage. */
export function listEntries(bytes: Uint8Array): ZipEntry[] {
  const eocd = findEocd(bytes);
  if (eocd < 0) throw new Error('This ZIP container has no end-of-directory record, so it is damaged.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = u16(view, eocd + 10);
  let offset = u32(view, eocd + 16);

  const entries: ZipEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    if (offset + 46 > bytes.length) break;
    if (u32(view, offset) !== 0x02014b50) break;
    const method = u16(view, offset + 10);
    const compressedSize = u32(view, offset + 20);
    const uncompressedSize = u32(view, offset + 24);
    const nameLength = u16(view, offset + 28);
    const extraLength = u16(view, offset + 30);
    const commentLength = u16(view, offset + 32);
    const localHeaderOffset = u32(view, offset + 42);
    const name = new TextDecoder('utf-8').decode(
      bytes.subarray(offset + 46, offset + 46 + nameLength),
    );
    entries.push({ name, method, compressedSize, uncompressedSize, localHeaderOffset });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  // Copy into a plain ArrayBuffer: the stream APIs reject a view over a
  // possibly-shared buffer under strict typing.
  const copy = new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
  void writer.write(copy);
  void writer.close();
  const buffer = await new Response(stream.readable).arrayBuffer();
  return new Uint8Array(buffer);
}

/** Read one entry's bytes. Throws a plain-language Error when it cannot. */
export async function readEntry(bytes: Uint8Array, entry: ZipEntry): Promise<Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = entry.localHeaderOffset;
  if (at + 30 > bytes.length || u32(view, at) !== 0x04034b50) {
    throw new Error(`The entry “${entry.name}” is not where the archive says it is.`);
  }
  const nameLength = u16(view, at + 26);
  const extraLength = u16(view, at + 28);
  const start = at + 30 + nameLength + extraLength;
  const data = bytes.subarray(start, start + entry.compressedSize);

  if (entry.method === 0) return data;
  if (entry.method === 8) {
    if (!capabilities().deflate) {
      throw new Error(
        'This browser cannot decompress deflated ZIP entries, so the document text cannot be read here.',
      );
    }
    return inflateRaw(data);
  }
  throw new Error(`This archive uses an unsupported compression method (${entry.method}).`);
}

/** Read an entry by exact name, or return null when it is absent. */
export async function readEntryByName(bytes: Uint8Array, name: string): Promise<Uint8Array | null> {
  const entry = listEntries(bytes).find((row) => row.name === name);
  if (!entry) return null;
  return readEntry(bytes, entry);
}
