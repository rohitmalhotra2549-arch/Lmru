/**
 * Cryptographic primitives — v2.0.
 *
 * Every byte of LMRU's encryption passes through this file, so it is
 * deliberately small and deliberately boring. There is no algorithm in here
 * that was invented for this app: the only operations are the ones the
 * platform's own crypto library provides.
 *
 * What is used, and why:
 *   · **AES-256-GCM** for every record and every backup chunk. It is
 *     authenticated: a modified ciphertext fails to decrypt instead of
 *     decrypting into garbage.
 *   · **random 96-bit nonces** from `crypto.getRandomValues`, checked against an
 *     in-memory registry so this app can never hand the same nonce to the same
 *     key twice (see `assertFreshNonce`).
 *   · **PBKDF2-SHA256, 600 000 iterations** for anything derived from a human
 *     password (vault passphrase, backup password). Argon2id would be better;
 *     it is not in the platform, and adding a JavaScript implementation of it
 *     would put an unvetted dependency in the middle of the key path. The KDF
 *     parameters are stored *with* the wrapped key, so they can be raised later
 *     without making old data unreadable.
 *   · **SHA-256** for fingerprints and integrity ledgers. Never for secrecy.
 *
 * What is deliberately absent: any "encryption" that is really encoding, any
 * key derived from a device id, and any constant that pretends to be a secret.
 *
 * Threat model (repeated in docs/ENCRYPTION-AND-KEY-MANAGEMENT.md): this
 * protects data at rest — a copied browser profile, a stolen backup file, a
 * device backup, a curious file manager. It does not protect against malware
 * inside the running app, a rooted device, or someone holding the unlocked
 * phone with the app already open.
 */

/** AES-256: 32 bytes. */
export const KEY_BYTES = 32;
/** GCM nonce: 96 bits, the size the AES-GCM specification is defined for. */
export const IV_BYTES = 12;
/** GCM tag: 128 bits. The whole point is that it is not truncated. */
export const TAG_BITS = 128;
/** PBKDF2 rounds for password-derived keys. OWASP's 2023 floor for SHA-256. */
export const PBKDF2_ITERATIONS = 600_000;
/** Salt for a password-derived key: 16 bytes. */
export const SALT_BYTES = 16;

/** The one format number for a sealed value. Bumped only if the envelope changes. */
export const ENVELOPE_VERSION = 1;
export const ALG_LABEL = 'A256GCM' as const;

export interface SealedEnvelope {
  /** Envelope format version. */
  v: number;
  /** Algorithm label, so a reader never has to guess. */
  alg: typeof ALG_LABEL;
  /** Which data key sealed this (key rotation keeps old ones readable). */
  kid: string;
  /** Base64 nonce. */
  iv: string;
  /** Base64 ciphertext + 128-bit tag. */
  ct: string;
}

/** A crypto failure the UI can act on. Never contains key material or plaintext. */
export class VaultCryptoError extends Error {
  readonly reason:
    | 'auth-failed'
    | 'bad-envelope'
    | 'unsupported'
    | 'nonce-reuse'
    | 'missing-key'
    | 'bad-input';

  constructor(reason: VaultCryptoError['reason'], message: string) {
    super(message);
    this.name = 'VaultCryptoError';
    this.reason = reason;
  }
}

/* ------------------------------------------------------------------ */
/* Bytes and base64                                                    */
/* ------------------------------------------------------------------ */

/** A fresh `ArrayBuffer` view of a typed array — what `subtle.*` wants. */
export function buf(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}

export function randomBytes(length: number): Uint8Array {
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new VaultCryptoError(
      'unsupported',
      'This runtime cannot generate secure random bytes, so no key material can be created.',
    );
  }
  const out = new Uint8Array(length);
  crypto.getRandomValues(out);
  return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Base64 without `btoa`, because `btoa` takes a string and mangles anything
 * above U+00FF — which is exactly the user text this app encrypts.
 */
export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64[a >> 2];
    out += B64[((a & 0x03) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? B64[((b & 0x0f) << 2) | (c >> 6)] : '=';
    out += i + 2 < bytes.length ? B64[c & 0x3f] : '=';
  }
  return out;
}

export function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let written = 0;
  let acc = 0;
  let bits = 0;
  for (const char of clean) {
    const value = B64.indexOf(char);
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

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function utf8(text: string): Uint8Array {
  return encoder.encode(text);
}

export function fromUtf8(bytes: Uint8Array | ArrayBuffer): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return decoder.decode(view);
}

/* ------------------------------------------------------------------ */
/* Hashing                                                             */
/* ------------------------------------------------------------------ */

export async function sha256Hex(bytes: Uint8Array | string): Promise<string> {
  const data = typeof bytes === 'string' ? utf8(bytes) : bytes;
  const digest = await crypto.subtle.digest('SHA-256', buf(data));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Compare two strings without leaking where they differ through timing. */
export function constantTimeEqual(a: string, b: string): boolean {
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < length; i += 1) {
    diff |= (a.charCodeAt(i) | 0) ^ (b.charCodeAt(i) | 0);
  }
  return diff === 0;
}

/* ------------------------------------------------------------------ */
/* Nonce safety                                                        */
/* ------------------------------------------------------------------ */

/**
 * Nonces this session has already used, oldest first.
 *
 * With 96 random bits the chance of a repeat is negligible (it becomes likely
 * around 2^48 messages). "Negligible" is not "impossible", and a repeated nonce
 * under AES-GCM is a catastrophic failure — it leaks the XOR of two plaintexts
 * and, worse, the authentication subkey. So every nonce is also checked against
 * this registry, and a repeat is refused rather than used. The registry is
 * bounded: it is a bug catcher, not a cryptographic guarantee.
 */
const usedNonces = new Set<string>();
const NONCE_LEDGER_LIMIT = 8192;

export function assertFreshNonce(iv: Uint8Array): void {
  const id = toBase64(iv);
  if (usedNonces.has(id)) {
    throw new VaultCryptoError('nonce-reuse', 'A nonce was generated twice. The write was refused.');
  }
  usedNonces.add(id);
  if (usedNonces.size > NONCE_LEDGER_LIMIT) {
    const oldest = usedNonces.values().next().value;
    if (oldest !== undefined) usedNonces.delete(oldest);
  }
}

/** Test hook: forget the nonce ledger (a fresh session starts with none). */
export function __resetNonceLedger(): void {
  usedNonces.clear();
}

export function nonceLedgerSize(): number {
  return usedNonces.size;
}

/* ------------------------------------------------------------------ */
/* Keys                                                                */
/* ------------------------------------------------------------------ */

export async function importAesKey(raw: Uint8Array, extractable = false): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', buf(raw), { name: 'AES-GCM' }, extractable, [
    'encrypt',
    'decrypt',
  ]);
}

export async function generateAesKey(extractable = true): Promise<{ key: CryptoKey; raw: Uint8Array }> {
  const raw = randomBytes(KEY_BYTES);
  return { key: await importAesKey(raw, extractable), raw };
}

/**
 * PBKDF2-SHA256 from a passphrase.
 *
 * Returns the raw bytes as well as the key: the wrapped-key format needs to
 * store nothing but the ciphertext, and the caller may need to re-wrap.
 */
export async function deriveKeyFromPassword(
  password: string,
  salt: Uint8Array,
  iterations = PBKDF2_ITERATIONS,
): Promise<{ key: CryptoKey; raw: Uint8Array }> {
  if (typeof crypto === 'undefined' || !crypto.subtle) {
    throw new VaultCryptoError('unsupported', 'This runtime has no Web Crypto, so a password cannot be turned into a key.');
  }
  const base = await crypto.subtle.importKey('raw', buf(utf8(password)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: buf(salt), iterations, hash: 'SHA-256' },
    base,
    KEY_BYTES * 8,
  );
  const raw = new Uint8Array(bits);
  // Non-extractable: the derived key is used, never handed back out. The raw
  // bytes are returned separately for the one caller that must re-wrap them
  // (change passphrase), and they are zeroed after use.
  return { key: await importAesKey(raw, false), raw };
}

/* ------------------------------------------------------------------ */
/* Authenticated encryption                                            */
/* ------------------------------------------------------------------ */

export interface CipherResult {
  iv: Uint8Array;
  ct: Uint8Array;
}

/**
 * AES-256-GCM encrypt with a fresh random nonce.
 *
 * `aad` is authenticated but not encrypted: it is how a record's identity is
 * bound to its ciphertext, so a sealed row cannot be moved to another key or
 * another store and still decrypt. That defeats "copy a ciphertext over another
 * record's row" tampering at the record level.
 */
export async function encryptAesGcm(
  key: CryptoKey,
  plaintext: Uint8Array,
  aad?: string,
): Promise<CipherResult> {
  const iv = randomBytes(IV_BYTES);
  assertFreshNonce(iv);
  const params: AesGcmParams = { name: 'AES-GCM', iv: buf(iv), tagLength: TAG_BITS };
  if (aad) params.additionalData = buf(utf8(aad));
  const ct = await crypto.subtle.encrypt(params, key, buf(plaintext));
  return { iv, ct: new Uint8Array(ct) };
}

export async function decryptAesGcm(
  key: CryptoKey,
  iv: Uint8Array,
  ciphertext: Uint8Array,
  aad?: string,
): Promise<Uint8Array> {
  const params: AesGcmParams = { name: 'AES-GCM', iv: buf(iv), tagLength: TAG_BITS };
  if (aad) params.additionalData = buf(utf8(aad));
  try {
    const plain = await crypto.subtle.decrypt(params, key, buf(ciphertext));
    return new Uint8Array(plain);
  } catch {
    // One message for every failure: a wrong key, a modified byte, a truncated
    // tag and a moved record are indistinguishable to an attacker on purpose.
    throw new VaultCryptoError(
      'auth-failed',
      'This data failed its integrity check. It was not decrypted — the record may have been modified or the key does not match.',
    );
  }
}

/* ------------------------------------------------------------------ */
/* Envelope helpers                                                    */
/* ------------------------------------------------------------------ */

/** Seal any JSON-serialisable value into a versioned, self-describing envelope. */
export async function sealJson(
  key: CryptoKey,
  kid: string,
  value: unknown,
  aad?: string,
): Promise<SealedEnvelope> {
  const { iv, ct } = await encryptAesGcm(key, utf8(JSON.stringify(value)), aad);
  return { v: ENVELOPE_VERSION, alg: ALG_LABEL, kid, iv: toBase64(iv), ct: toBase64(ct) };
}

/** Is this object an envelope this build understands? */
export function isEnvelope(value: unknown): value is SealedEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<SealedEnvelope>;
  return (
    typeof candidate.v === 'number' &&
    candidate.alg === ALG_LABEL &&
    typeof candidate.kid === 'string' &&
    typeof candidate.iv === 'string' &&
    typeof candidate.ct === 'string'
  );
}

export function assertSupportedEnvelope(envelope: SealedEnvelope): void {
  if (envelope.v > ENVELOPE_VERSION) {
    throw new VaultCryptoError(
      'bad-envelope',
      `This data was sealed by a newer version of LMRU (envelope ${envelope.v}, this build reads ${ENVELOPE_VERSION}).`,
    );
  }
  if (envelope.alg !== ALG_LABEL) {
    throw new VaultCryptoError('bad-envelope', `Unsupported algorithm "${String(envelope.alg)}".`);
  }
}

export async function openJson<T>(
  key: CryptoKey,
  envelope: SealedEnvelope,
  aad?: string,
): Promise<T> {
  assertSupportedEnvelope(envelope);
  const plain = await decryptAesGcm(key, fromBase64(envelope.iv), fromBase64(envelope.ct), aad);
  try {
    return JSON.parse(fromUtf8(plain)) as T;
  } catch {
    // Authenticated but not JSON: a shape this build cannot use. Still a
    // failure the user must see, never a silent `undefined`.
    throw new VaultCryptoError('bad-envelope', 'The decrypted record is not readable by this version of the app.');
  }
}

/** Seal raw bytes (blobs, backup chunks) — same envelope, no JSON step. */
export async function sealBytes(
  key: CryptoKey,
  kid: string,
  bytes: Uint8Array,
  aad?: string,
): Promise<SealedEnvelope> {
  const { iv, ct } = await encryptAesGcm(key, bytes, aad);
  return { v: ENVELOPE_VERSION, alg: ALG_LABEL, kid, iv: toBase64(iv), ct: toBase64(ct) };
}

export async function openBytes(
  key: CryptoKey,
  envelope: SealedEnvelope,
  aad?: string,
): Promise<Uint8Array> {
  assertSupportedEnvelope(envelope);
  return decryptAesGcm(key, fromBase64(envelope.iv), fromBase64(envelope.ct), aad);
}

/* ------------------------------------------------------------------ */
/* Environment                                                         */
/* ------------------------------------------------------------------ */

/**
 * Can this runtime do the work at all?
 *
 * A non-secure origin (plain `http://` on a LAN address) has no
 * `crypto.subtle` at all, and the app must say so rather than appear to
 * encrypt. `localhost` counts as a secure context, which is why the QA suites
 * can exercise all of this in a browser.
 */
export function cryptoAvailable(): boolean {
  return typeof crypto !== 'undefined' && typeof crypto.subtle !== 'undefined' && typeof crypto.getRandomValues === 'function';
}

export function cryptoUnavailableReason(): string | null {
  if (cryptoAvailable()) return null;
  if (typeof crypto === 'undefined') return 'This runtime has no Web Crypto API.';
  if (typeof crypto.subtle === 'undefined') {
    return 'Web Crypto is only available on a secure origin (https, or localhost). Over plain http this browser withholds it.';
  }
  return 'This runtime cannot generate secure random bytes.';
}
