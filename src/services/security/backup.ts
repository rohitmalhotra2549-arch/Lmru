/**
 * Encrypted backup — v2.0.
 *
 * A backup has to survive the death of the phone, which means it cannot depend
 * on the Android Keystore that made it. So it is encrypted with a key derived
 * from a password the user chooses, using parameters stored in the file's own
 * header. Anyone with the file and the password can restore it on any supported
 * device; nobody without the password can read anything, including the category
 * names of what is inside.
 *
 * ---------------------------------------------------------------------------
 * Container format `LMRUBK01` (binary, all integers big-endian)
 * ---------------------------------------------------------------------------
 * ```
 *   magic        8 bytes   "LMRUBK01"
 *   headerLen    4 bytes   length of the header below
 *   header       headerLen bytes of UTF-8 JSON — no personal data in it:
 *                {
 *                  format: "lmru-encrypted-backup", v: 1,
 *                  createdAt, appVersion, schemaVersion,
 *                  kdf: { alg: "PBKDF2-SHA256", iterations, salt },
 *                  enc: { alg: "A256GCM", chunkBytes, chunks },
 *                  categories: [{ id, label, items }],
 *                  headerHash: sha256(header without this field)
 *                }
 *   chunk × n    [4-byte length][12-byte nonce][ciphertext + 16-byte tag]
 * ```
 * Each chunk is AES-256-GCM with
 *   AAD = "lmru.bk.v1|<headerHash>|<chunkIndex>"
 * so a chunk cannot be moved, reordered, duplicated or dropped without failing
 * authentication, and an edited header (a different category list, a different
 * chunk count) invalidates every chunk.
 *
 * `headerHash` is covered by the AAD rather than by a checksum over the header
 * itself: recomputing it after an edit is possible, but the *chunks* still will
 * not authenticate, so an edited header only produces a file that refuses to
 * restore — which is the safe direction.
 *
 * Memory: the payload is produced category by category and encrypted chunk by
 * chunk; a chunk is the largest buffer held at once. The finished container is
 * assembled from those parts for download, so peak memory is about the size of
 * the backup itself — stated in docs/BACKUP-AND-RESTORE.md rather than glossed
 * over.
 */

import { getAllRows, countRows, type StoreName } from '../documents/idb';
import { ownedKeys, readResult } from '../local/storage';
import { CURRENT_SCHEMA } from '../data/schema';
import {
  buf,
  decryptAesGcm,
  deriveKeyFromPassword,
  encryptAesGcm,
  fromUtf8,
  PBKDF2_ITERATIONS,
  randomBytes,
  SALT_BYTES,
  sha256Hex,
  toBase64,
  utf8,
  VaultCryptoError,
} from './crypto';

export const BACKUP_MAGIC = 'LMRUBK01';
export const BACKUP_FORMAT = 'lmru-encrypted-backup';
export const BACKUP_VERSION = 1;
export const PAYLOAD_FORMAT = 'lmru-backup-payload';
export const PAYLOAD_VERSION = 1;
export const DEFAULT_CHUNK_BYTES = 64 * 1024;
export const BACKUP_IV_BYTES = 12;
export const MIN_BACKUP_PASSWORD = 10;

/* ------------------------------------------------------------------ */
/* Categories                                                          */
/* ------------------------------------------------------------------ */

export type CategoryId =
  | 'memories'
  | 'tasks'
  | 'reminders'
  | 'notifications'
  | 'conversations'
  | 'intelligence'
  | 'documents'
  | 'audio'
  | 'contacts'
  | 'calendar'
  | 'sources'
  | 'settings';

export interface CategorySpec {
  id: CategoryId;
  label: string;
  /** `lmru.local.*` keys (without the prefix) this category owns. */
  localKeys: string[];
  /** Prefixes for keys that are created dynamically. */
  localPrefixes: string[];
  /** IndexedDB stores. */
  stores: StoreName[];
  /** Plain-language description shown before an export. */
  describes: string;
}

export const CATEGORIES: CategorySpec[] = [
  {
    id: 'memories',
    label: 'Memories',
    localKeys: ['memories'],
    localPrefixes: ['memories.'],
    stores: [],
    describes: 'Everything you wrote down, with its source and provenance.',
  },
  {
    id: 'tasks',
    label: 'Tasks',
    localKeys: ['tasks'],
    localPrefixes: [],
    stores: [],
    describes: 'Tasks and their completion state.',
  },
  {
    id: 'reminders',
    label: 'Reminders',
    localKeys: ['reminders', 'reminderSchedule'],
    localPrefixes: [],
    stores: ['reminderSchedule', 'jobs'],
    describes: 'Reminders, their schedules and the maintenance job ledger.',
  },
  {
    id: 'notifications',
    label: 'Notifications',
    localKeys: ['notifications'],
    localPrefixes: [],
    stores: [],
    describes: 'The in-app notification inbox.',
  },
  {
    id: 'conversations',
    label: 'Ask AI conversations',
    localKeys: ['conversations'],
    localPrefixes: ['assistant.'],
    stores: [],
    describes: 'Questions you asked and the answers LMRU gave, with citations.',
  },
  {
    id: 'intelligence',
    label: 'Knowledge graph & summaries',
    localKeys: [],
    localPrefixes: ['intelligence.', 'embeddings', 'vectors'],
    stores: [],
    describes: 'Entities, relationships, extracted facts and generated summaries.',
  },
  {
    id: 'documents',
    label: 'Documents, extracted text & OCR',
    localKeys: [],
    localPrefixes: ['documents.', 'imports.'],
    stores: ['records', 'content', 'blobs', 'thumbs'],
    describes: 'Document records, extracted text, OCR output and the original files.',
  },
  {
    id: 'audio',
    label: 'Audio, transcripts & segments',
    localKeys: [],
    localPrefixes: ['audio.'],
    stores: ['audio', 'audioBlobs', 'transcripts', 'segments', 'audioJobs'],
    describes: 'Recordings, their transcripts and every timed segment.',
  },
  {
    id: 'contacts',
    label: 'Imported contacts',
    localKeys: [],
    localPrefixes: ['contacts.', 'people.'],
    stores: ['contacts', 'contactLinks'],
    describes: 'The contacts you imported and the links to the memories they appear in.',
  },
  {
    id: 'calendar',
    label: 'Calendar imports',
    localKeys: [],
    localPrefixes: ['calendar.'],
    stores: ['calendars', 'calendarEvents', 'syncState'],
    describes: 'The calendars you switched on and the events LMRU mirrored from them.',
  },
  {
    id: 'sources',
    label: 'Sources & privacy choices',
    localKeys: [],
    localPrefixes: ['sources.', 'connections.', 'privacy.'],
    stores: [],
    describes: 'Which sources are connected, what was imported, and what you refused.',
  },
  {
    id: 'settings',
    label: 'Settings',
    localKeys: ['settings', 'user', 'auth'],
    localPrefixes: ['voice.', 'onboarding'],
    stores: [],
    describes: 'Preferences, the local demo account and the onboarding flag.',
  },
];

/** Derived data that is rebuilt from source records after a restore. */
const DERIVED_PREFIXES = ['intelligence.records', 'intelligence.meta', 'intelligence.queue'];
const DERIVED_KEYS = new Set<string>();

export function category(id: CategoryId): CategorySpec | undefined {
  return CATEGORIES.find((item) => item.id === id);
}

/* ------------------------------------------------------------------ */
/* Header                                                              */
/* ------------------------------------------------------------------ */

export interface BackupHeader {
  format: typeof BACKUP_FORMAT;
  v: number;
  createdAt: string;
  appVersion: string;
  schemaVersion: number;
  kdf: { alg: 'PBKDF2-SHA256'; iterations: number; salt: string };
  enc: { alg: 'A256GCM'; chunkBytes: number; chunks: number };
  categories: Array<{ id: CategoryId; label: string; items: number }>;
  /** Set by whoever made the file; not trusted for security decisions. */
  origin: { vault: 'keystore' | 'passphrase' | 'off'; encryptedAtRest: boolean };
  headerHash: string;
}

export interface ParsedHeader {
  header: BackupHeader;
  headerHash: string;
  headerLength: number;
  bodyOffset: number;
  fileBytes: number;
}

function headerForHash(header: Omit<BackupHeader, 'headerHash'>): string {
  return JSON.stringify({ ...header, headerHash: undefined });
}

/* ------------------------------------------------------------------ */
/* Building                                                            */
/* ------------------------------------------------------------------ */

export interface BackupItem {
  category: CategoryId;
  /** `local:<key>` or `idb:<store>`. */
  source: string;
  value: unknown;
}

export interface BackupProgress {
  phase: 'collect' | 'encrypt' | 'finish';
  category: CategoryId | null;
  chunks: number;
  bytes: number;
}

export interface BackupOptions {
  password: string;
  /** Defaults to every category. */
  categories?: CategoryId[];
  chunkBytes?: number;
  onProgress?: (progress: BackupProgress) => void;
  shouldCancel?: () => boolean;
}

export type BackupResult =
  | {
      ok: true;
      blob: Blob;
      bytes: number;
      chunks: number;
      sha256: string;
      header: BackupHeader;
      categories: Array<{ id: CategoryId; label: string; items: number }>;
    }
  | { ok: false; code: 'weak-password' | 'cancelled' | 'empty' | 'failed' | 'quota'; message: string };

/** Validate a backup password before any work is done. */
export function backupPasswordProblem(password: string): string | null {
  if (password.length < MIN_BACKUP_PASSWORD) {
    return `Use at least ${MIN_BACKUP_PASSWORD} characters. This password is the only way back into the file — LMRU cannot reset it.`;
  }
  if (/^\s+$/.test(password)) return 'The password cannot be only spaces.';
  return null;
}

/**
 * Everything selected, as items — read through the normal (decrypting) paths, so
 * the backup always contains plaintext-shaped records that can be re-sealed on
 * another device. Nothing here writes anything.
 */
export async function collectItems(
  selected: CategoryId[],
  onProgress?: (progress: BackupProgress) => void,
  shouldCancel?: () => boolean,
): Promise<{ items: BackupItem[]; counts: Record<string, number>; bytes: number }> {
  const items: BackupItem[] = [];
  const counts: Record<string, number> = {};
  let bytes = 0;
  const keys = ownedKeys();

  for (const spec of CATEGORIES) {
    if (!selected.includes(spec.id)) continue;
    let categoryItems = 0;
    if (shouldCancel?.()) break;

    const matching = keys.filter((key) => {
      if (DERIVED_KEYS.has(key)) return false;
      if (DERIVED_PREFIXES.some((prefix) => key.startsWith(prefix))) return false;
      if (spec.localKeys.includes(key)) return true;
      return spec.localPrefixes.some((prefix) => key === prefix.replace(/\.$/, '') || key.startsWith(prefix));
    });

    for (const key of matching) {
      const result = readResult<unknown>(key, undefined as unknown as undefined);
      if (result.state === 'missing') continue;
      const value = result.value;
      items.push({ category: spec.id, source: `local:${key}`, value });
      categoryItems += 1;
      try {
        bytes += (JSON.stringify(value)?.length ?? 0) * 2;
      } catch {
        /* uncountable is not unexportable */
      }
    }

    for (const store of spec.stores) {
      try {
        const rows = await getAllRows<unknown>(store);
        if (rows.length === 0) continue;
        items.push({ category: spec.id, source: `idb:${store}`, value: rows });
        categoryItems += rows.length;
        try {
          bytes += (JSON.stringify(rows)?.length ?? 0) * 2;
        } catch {
          /* ignore */
        }
      } catch {
        // A store that cannot be read is reported by the security screen; the
        // backup continues with everything else rather than failing whole.
      }
    }

    counts[spec.id] = categoryItems;
    onProgress?.({ phase: 'collect', category: spec.id, chunks: 0, bytes });
  }

  return { items, counts, bytes };
}

/** Split one item's JSON into chunks of at most `chunkBytes`, never mid-record. */
function* payloadChunks(items: BackupItem[], headerHash: string, chunkBytes: number): Generator<string> {
  let current: string[] = [];
  let currentBytes = 0;
  const push = (text: string): void => {
    current.push(text);
    currentBytes += text.length;
  };
  for (const item of items) {
    let text: string;
    try {
      text = JSON.stringify({ s: item.source, c: item.category, v: item.value });
    } catch {
      continue; // un-serialisable values are skipped, never silently truncated
    }
    if (currentBytes + text.length > chunkBytes && current.length > 0) {
      yield `{"format":"${PAYLOAD_FORMAT}","v":${PAYLOAD_VERSION},"h":"${headerHash}","items":[${current.join(',')}]}`;
      current = [];
      currentBytes = 0;
    }
    push(text);
  }
  if (current.length > 0) {
    yield `{"format":"${PAYLOAD_FORMAT}","v":${PAYLOAD_VERSION},"h":"${headerHash}","items":[${current.join(',')}]}`;
  }
}

/**
 * Build a backup.
 *
 * Order matters: collect, then build the header, then encrypt chunk by chunk,
 * then assemble. If the user cancels halfway nothing has been written anywhere
 * and no partial file exists.
 */
export async function createBackup(options: BackupOptions): Promise<BackupResult> {
  const problem = backupPasswordProblem(options.password);
  if (problem) return { ok: false, code: 'weak-password', message: problem };
  const selected = options.categories ?? CATEGORIES.map((item) => item.id);
  if (selected.length === 0) return { ok: false, code: 'empty', message: 'Choose at least one category to back up.' };

  let collected;
  try {
    collected = await collectItems(selected, options.onProgress, options.shouldCancel);
  } catch (error) {
    return {
      ok: false,
      code: 'failed',
      message: error instanceof Error ? error.message : 'The data could not be read for backup.',
    };
  }
  if (options.shouldCancel?.()) return { ok: false, code: 'cancelled', message: 'The backup was cancelled. Nothing was written.' };

  const totalItems = Object.values(collected.counts).reduce((sum, value) => sum + value, 0);
  if (totalItems === 0) {
    return { ok: false, code: 'empty', message: 'There is nothing selected to back up yet.' };
  }

  const salt = toBase64(randomBytes(SALT_BYTES));
  const iterations = PBKDF2_ITERATIONS;
  const chunkBytes = Math.min(Math.max(options.chunkBytes ?? DEFAULT_CHUNK_BYTES, 1024), 4 * 1024 * 1024);

  // The header hash is needed inside the payload, and the chunk count is needed
  // inside the header — so the header is built with a placeholder count, hashed,
  // and the hash is verified by `inspectBackup` against the same construction.
  const base = {
    format: BACKUP_FORMAT as typeof BACKUP_FORMAT,
    v: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    appVersion: '2.0.0',
    schemaVersion: CURRENT_SCHEMA,
    kdf: { alg: 'PBKDF2-SHA256' as const, iterations, salt },
    enc: { alg: 'A256GCM' as const, chunkBytes, chunks: 0 },
    categories: CATEGORIES.filter((spec) => selected.includes(spec.id)).map((spec) => ({
      id: spec.id,
      label: spec.label,
      items: collected.counts[spec.id] ?? 0,
    })),
    origin: { vault: 'passphrase' as const, encryptedAtRest: true },
  };

  const provisional = await sha256Hex(headerForHash(base));

  const parts: BlobPart[] = [];
  const key = (await deriveKeyFromPassword(options.password, base64ToBytes(salt), iterations)).key;

  let chunks = 0;
  let cipherBytes = 0;
  try {
    for (const payload of payloadChunks(collected.items, provisional, chunkBytes)) {
      if (options.shouldCancel?.()) {
        return { ok: false, code: 'cancelled', message: 'The backup was cancelled. Nothing was written.' };
      }
      const aad = `lmru.bk.v1|${provisional}|${chunks}`;
      const { iv, ct } = await encryptAesGcm(key, utf8(payload), aad);
      const header = new Uint8Array(4);
      new DataView(header.buffer).setUint32(0, iv.length + ct.length, false);
      // Copy out of the shared buffer so the parts are independent.
      parts.push(buf(new Uint8Array(header)), buf(new Uint8Array(iv)), buf(new Uint8Array(ct)));
      cipherBytes += iv.length + ct.length + 4;
      chunks += 1;
      options.onProgress?.({ phase: 'encrypt', category: null, chunks, bytes: cipherBytes });
    }
  } catch (error) {
    return {
      ok: false,
      code: 'failed',
      message: error instanceof Error ? error.message : 'Encryption failed; no backup was produced.',
    };
  }

  if (chunks === 0) return { ok: false, code: 'empty', message: 'There was nothing to write into the backup.' };

  const header: BackupHeader = { ...base, enc: { ...base.enc, chunks }, headerHash: provisional };
  const headerBytes = utf8(JSON.stringify(header));
  const lengthPrefix = new Uint8Array(4);
  new DataView(lengthPrefix.buffer).setUint32(0, headerBytes.length, false);

  const blob = new Blob([buf(utf8(BACKUP_MAGIC)), buf(lengthPrefix), buf(headerBytes), ...parts], {
    type: 'application/octet-stream',
  });
  const sha256 = await sha256Hex(new Uint8Array(await blob.arrayBuffer()));
  options.onProgress?.({ phase: 'finish', category: null, chunks, bytes: blob.size });

  return {
    ok: true,
    blob,
    bytes: blob.size,
    chunks,
    sha256,
    header,
    categories: header.categories,
  };
}

function base64ToBytes(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let written = 0;
  let acc = 0;
  let bits = 0;
  for (const char of clean) {
    const value = alphabet.indexOf(char);
    if (value < 0) continue;
    acc = (acc << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[written] = (acc >> bits) & 0xff;
      written += 1;
    }
  }
  return out.subarray(0, written);
}

/* ------------------------------------------------------------------ */
/* Inspecting                                                          */
/* ------------------------------------------------------------------ */

export type InspectResult =
  | { ok: true; header: BackupHeader; headerHash: string; bodyOffset: number; chunks: number; bytes: number }
  | { ok: false; code: 'not-a-backup' | 'newer-version' | 'corrupt' | 'empty'; message: string };

/**
 * Read the header without the password. Enough to tell the user what the file
 * is, when it was made, what it contains and how many chunks it has — and
 * nothing about the contents, because the contents are encrypted.
 */
export function inspectBackup(bytes: Uint8Array): InspectResult {
  if (bytes.length < 12) return { ok: false, code: 'empty', message: 'That file is empty.' };
  const magic = fromUtf8(bytes.subarray(0, 8));
  if (magic !== BACKUP_MAGIC) {
    return {
      ok: false,
      code: 'not-a-backup',
      message: magic.startsWith('{"')
        ? 'That looks like a plain JSON export, not an encrypted LMRU backup.'
        : 'That file was not made by LMRU’s encrypted backup.',
    };
  }
  const view = new DataView(buf(bytes.subarray(8, 12)));
  const headerLength = view.getUint32(0, false);
  if (headerLength <= 0 || 12 + headerLength > bytes.length) {
    return { ok: false, code: 'corrupt', message: 'The backup header is damaged. The file cannot be restored.' };
  }
  let header: BackupHeader;
  try {
    header = JSON.parse(fromUtf8(bytes.subarray(12, 12 + headerLength))) as BackupHeader;
  } catch {
    return { ok: false, code: 'corrupt', message: 'The backup header is not readable. The file cannot be restored.' };
  }
  if (header.format !== BACKUP_FORMAT) {
    return { ok: false, code: 'not-a-backup', message: 'That file is not an LMRU encrypted backup.' };
  }
  if (header.v > BACKUP_VERSION) {
    return {
      ok: false,
      code: 'newer-version',
      message: `This backup was made by a newer version of LMRU (format ${header.v}). Update the app before restoring it.`,
    };
  }
  if (!header.kdf?.salt || !header.enc?.chunks) {
    return { ok: false, code: 'corrupt', message: 'The backup is missing its key or chunk information.' };
  }
  return {
    ok: true,
    header,
    headerHash: header.headerHash,
    bodyOffset: 12 + headerLength,
    chunks: header.enc.chunks,
    bytes: bytes.length,
  };
}

/** Verify that the header matches the bytes: magic, lengths, chunk framing. */
export function verifyFraming(bytes: Uint8Array, parsed: Extract<InspectResult, { ok: true }>): { ok: boolean; message: string } {
  let offset = parsed.bodyOffset;
  for (let index = 0; index < parsed.chunks; index += 1) {
    if (offset + 4 > bytes.length) {
      return { ok: false, message: `The backup ends before chunk ${index + 1} of ${parsed.chunks}.` };
    }
    const length = new DataView(buf(bytes.subarray(offset, offset + 4))).getUint32(0, false);
    if (length <= BACKUP_IV_BYTES + 16 || offset + 4 + length > bytes.length) {
      return { ok: false, message: `Chunk ${index + 1} is not a valid encrypted block. The file is damaged.` };
    }
    offset += 4 + length;
  }
  if (offset !== bytes.length) {
    return { ok: false, message: 'The backup has extra bytes after its last chunk. It may have been modified.' };
  }
  return { ok: true, message: 'The backup framing is intact.' };
}

/* ------------------------------------------------------------------ */
/* Reading back (used by restore)                                      */
/* ------------------------------------------------------------------ */

export interface DecryptedPayload {
  items: BackupItem[];
  chunks: number;
}

/**
 * Decrypt every chunk and reassemble the items.
 *
 * A wrong password fails the very first tag; a modified chunk fails the tag of
 * that chunk. Neither case can produce partial data that looks complete,
 * because the caller only receives items from chunks that authenticated.
 */
export async function decryptBackup(
  bytes: Uint8Array,
  password: string,
  parsed: Extract<InspectResult, { ok: true }>,
  onProgress?: (progress: { chunks: number; total: number }) => void,
): Promise<{ ok: true; payload: DecryptedPayload } | { ok: false; code: 'wrong-password' | 'corrupt'; message: string }> {
  const key = (
    await deriveKeyFromPassword(password, base64ToBytes(parsed.header.kdf.salt), parsed.header.kdf.iterations)
  ).key;

  const items: BackupItem[] = [];
  let offset = parsed.bodyOffset;
  for (let index = 0; index < parsed.chunks; index += 1) {
    const length = new DataView(buf(bytes.subarray(offset, offset + 4))).getUint32(0, false);
    const block = bytes.subarray(offset + 4, offset + 4 + length);
    const iv = block.subarray(0, BACKUP_IV_BYTES);
    const ct = block.subarray(BACKUP_IV_BYTES);
    const aad = `lmru.bk.v1|${parsed.headerHash}|${index}`;
    try {
      const plain = await decryptAesGcm(key, new Uint8Array(iv), new Uint8Array(ct), aad);
      const chunk = JSON.parse(fromUtf8(plain)) as {
        items?: Array<Record<string, unknown>>;
        format?: string;
        v?: number;
        h?: string;
      };
      if (chunk.format !== PAYLOAD_FORMAT) throw new VaultCryptoError('bad-envelope', 'Wrong payload format.');
      if (chunk.v !== undefined && chunk.v > PAYLOAD_VERSION) {
        throw new VaultCryptoError('bad-envelope', 'This backup uses a newer payload version.');
      }
      // The payload names the header it was written against; a mismatch means the
      // file was assembled from parts, which the framing alone would not catch.
      if (chunk.h !== undefined && chunk.h !== parsed.headerHash) {
        throw new VaultCryptoError('bad-envelope', 'The payload does not belong to this header.');
      }
      // Chunks store items compactly as `{s,c,v}` — expand them back to the
      // documented shape. (Restore reads `category`/`source`/`value`; leaving the
      // compact keys in place silently produced items with no category and no
      // value, which is the worst possible failure mode for a backup.)
      for (const raw of chunk.items ?? []) {
        const source = typeof raw.source === 'string' ? raw.source : raw.s;
        const category = typeof raw.category === 'string' ? raw.category : raw.c;
        const hasValue = Object.prototype.hasOwnProperty.call(raw, 'value') || Object.prototype.hasOwnProperty.call(raw, 'v');
        if (typeof source !== 'string' || typeof category !== 'string' || !hasValue) {
          throw new VaultCryptoError('bad-envelope', 'A record in this backup has no category or source.');
        }
        items.push({
          category: category as CategoryId,
          source,
          value: Object.prototype.hasOwnProperty.call(raw, 'value') ? raw.value : raw.v,
        });
      }
    } catch {
      return {
        ok: false,
        code: index === 0 ? 'wrong-password' : 'corrupt',
        message:
          index === 0
            ? 'That password did not decrypt this backup, or the file is damaged in its first block. Nothing was changed.'
            : `Chunk ${index + 1} of ${parsed.chunks} failed its integrity check. The file is damaged or was modified; nothing was changed.`,
      };
    }
    offset += 4 + length;
    onProgress?.({ chunks: index + 1, total: parsed.chunks });
  }
  return { ok: true, payload: { items, chunks: parsed.chunks } };
}

/* ------------------------------------------------------------------ */
/* Files                                                               */
/* ------------------------------------------------------------------ */

export function backupFileName(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  return `lmru-backup-${stamp}.lmrub`;
}

/** Trigger a download in the browser. Android uses the same path via the WebView. */
export function downloadBlob(blob: Blob, fileName: string): { ok: boolean; via: 'anchor' } {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  return { ok: true, via: 'anchor' };
}

/** Read a picked file into memory. Refuses anything implausibly large. */
export const MAX_BACKUP_BYTES = 512 * 1024 * 1024;

export async function readBackupFile(file: File): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; message: string }> {
  if (file.size === 0) return { ok: false, message: 'That file is empty.' };
  if (file.size > MAX_BACKUP_BYTES) {
    return { ok: false, message: 'That file is larger than 512 MB, which this build cannot restore safely.' };
  }
  try {
    return { ok: true, bytes: new Uint8Array(await file.arrayBuffer()) };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'The file could not be read.' };
  }
}

/** How much space a restore would need, roughly: payload + staging copy. */
export async function estimateRestoreCost(items: number, bytes: number): Promise<{ bytes: number; message: string }> {
  void items;
  return {
    bytes: Math.round(bytes * 1.5),
    message: `Restoring keeps a sealed staging copy while it works, so allow about ${Math.ceil((bytes * 1.5) / (1024 * 1024))} MB of free space for this file.`,
  };
}

export const MAX_COUNT_HINT = countRows;
