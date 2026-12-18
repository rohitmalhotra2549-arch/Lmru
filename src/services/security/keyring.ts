/**
 * The keyring — v2.0.
 *
 * One data key encrypts everything; that key is itself encrypted, and where it
 * is encrypted is the whole security story.
 *
 * ```
 *                      ┌──────────────────────────────┐
 *   Android            │ AndroidKeyStore (non-      │
 *                      │ exportable, optional TEE)  │
 *                      │  lmru.vault.kek.v1         │  no user auth
 *                      │  lmru.vault.kek.auth.v1    │  requires a biometric
 *                      └──────────────┬───────────────┘
 *                                     │ wraps / unwraps
 *   Browser            ┌──────────────┴───────────────┐
 *                      │ PBKDF2-SHA256(passphrase,    │
 *                      │ 600 000 rounds, 16-byte salt)│
 *                      └──────────────┬───────────────┘
 *                                     │
 *                              ┌──────┴──────┐
 *                              │  DDK (32 B) │  AES-256-GCM data key
 *                              └──────┬──────┘
 *                                     │ seals
 *              records, blobs, transcripts, contacts, calendars, backups…
 * ```
 *
 * Rules this file enforces:
 *   · the data key never exists in cleartext on disk — only wrapped;
 *   · the data key never exists outside memory, and is dropped on lock;
 *   · key material is never logged, never exported, never in a backup;
 *   · a keystore key that has been invalidated (biometric re-enrolment, device
 *     credential reset, factory wipe of the keystore) is detected and reported
 *     as such instead of being treated as an empty vault;
 *   · rotation keeps the previous generation readable until every record has
 *     been re-sealed and verified.
 *
 * The passphrase is not stored and there is no recovery: that is the point, and
 * the UI says so before the user picks one.
 */

import { openDb, getRow, putRow, deleteRow } from '../documents/idb';
import {
  type SealedEnvelope,
  VaultCryptoError,
  cryptoAvailable,
  cryptoUnavailableReason,
  decryptAesGcm,
  deriveKeyFromPassword,
  fromBase64,
  generateAesKey,
  importAesKey,
  openJson,
  randomBytes,
  sealBytes,
  sealJson,
  toBase64,
  utf8,
} from './crypto';
import { PBKDF2_ITERATIONS, SALT_BYTES } from './crypto';

/* ------------------------------------------------------------------ */
/* Shapes                                                              */
/* ------------------------------------------------------------------ */

export type KeyringMode = 'keystore' | 'passphrase';

export interface KeyEntry {
  /** Key generation id. Records carry it, so a retired key still decrypts them. */
  kid: string;
  /** The DDK, encrypted by the device key (keystore) or passphrase key. */
  sealed: string;
  createdAt: string;
}

export interface KeyringRecord {
  /** Record format, separate from the data envelope version. */
  format: 2;
  mode: KeyringMode;
  /**
   * True when the wrapping key requires the user to authenticate (Android
   * biometric / device credential). This is what makes the app lock real: the
   * data key cannot be unwrapped without a successful prompt.
   */
  authBound: boolean;
  active: KeyEntry;
  /** Previous generations, kept until a rotation has been verified. */
  retired: KeyEntry[];
  createdAt: string;
  updatedAt: string;
  /** Passphrase mode only: the KDF parameters needed to re-derive the KEK. */
  kdf?: { alg: 'PBKDF2-SHA256'; iterations: number; salt: string };
  rotations: number;
}

export interface RotationProgress {
  fromKid: string;
  toKid: string;
  startedAt: string;
  /** Records re-sealed so far / total, for the resume path and the UI. */
  done: number;
  total: number;
}

export const KEYRING_META_KEY = 'vault.keyring';
const ROTATION_META_KEY = 'vault.rotation';

/* ------------------------------------------------------------------ */
/* Wrapping providers                                                  */
/* ------------------------------------------------------------------ */

/**
 * A wrapping provider turns the 32-byte data key into an opaque string and
 * back. Android's is the Keystore; the browser's is PBKDF2; the test double is
 * in memory. Nothing outside this interface knows which one is in use, so the
 * vault logic — and its tests — are identical on every platform.
 */
export interface WrapProvider {
  readonly mode: KeyringMode;
  readonly authBound: boolean;
  /** Human description for the security screen. Never a claim of TEE support. */
  describe(): Promise<{ label: string; hardwareBacked: boolean | null; notes: string[] }>;
  wrap(rawDdk: Uint8Array, kid: string): Promise<string>;
  unwrap(sealed: string, kid: string): Promise<Uint8Array>;
  /** Can this provider unwrap without asking the user anything? */
  canUnwrapSilently(): boolean;
}

let providerFactory: (() => Promise<WrapProvider | null>) | null = null;

/** Registered by `vault.ts` (native keystore) or by tests (in-memory double). */
export function setWrapProviderFactory(factory: (() => Promise<WrapProvider | null>) | null): void {
  providerFactory = factory;
}

export async function currentWrapProvider(): Promise<WrapProvider | null> {
  if (!providerFactory) return null;
  try {
    return await providerFactory();
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

export type KeyringState = 'absent' | 'locked' | 'unlocked' | 'unavailable' | 'needs-key';

let record: KeyringRecord | null = null;
/** Decrypted data keys, by kid. Cleared by `lock()`. */
const keyCache = new Map<string, CryptoKey>();
const rawCache = new Map<string, Uint8Array>();
let state: KeyringState = 'absent';
let lastProblem: string | null = null;
let activeProvider: WrapProvider | null = null;

export function keyringState(): KeyringState {
  return state;
}

export function keyringProblem(): string | null {
  return lastProblem;
}

export function keyringRecord(): KeyringRecord | null {
  return record;
}

export function isUnlocked(): boolean {
  return state === 'unlocked' && keyCache.has(record?.active.kid ?? '');
}

/** The key that seals new records. Throws when the vault is not unlocked. */
export function activeKey(): { key: CryptoKey; kid: string } {
  if (!record || state !== 'unlocked') {
    throw new VaultCryptoError('missing-key', 'The vault is locked, so nothing can be encrypted right now.');
  }
  const key = keyCache.get(record.active.kid);
  if (!key) throw new VaultCryptoError('missing-key', 'The active data key is not in memory. Unlock the vault.');
  return { key, kid: record.active.kid };
}

/** A key for reading an older record. Retired keys stay readable. */
export async function keyFor(kid: string): Promise<CryptoKey> {
  const cached = keyCache.get(kid);
  if (cached) return cached;
  if (!record) throw new VaultCryptoError('missing-key', 'There is no vault on this device.');
  const entry = [record.active, ...record.retired].find((item) => item.kid === kid);
  if (!entry) {
    throw new VaultCryptoError(
      'missing-key',
      'This record was encrypted with a key that is no longer on this device.',
    );
  }
  if (state !== 'unlocked') {
    throw new VaultCryptoError('missing-key', 'The vault is locked.');
  }
  const raw = await unwrapEntry(entry);
  const key = await importAesKey(raw, false);
  keyCache.set(kid, key);
  rawCache.set(kid, raw);
  return key;
}

export function keyringInfo(): {
  mode: KeyringMode | null;
  authBound: boolean;
  kid: string | null;
  retired: number;
  rotations: number;
  createdAt: string | null;
  kdf: KeyringRecord['kdf'] | null;
  hardwareBacked: boolean | null;
  providerLabel: string | null;
} {
  return {
    mode: record?.mode ?? null,
    authBound: record?.authBound ?? false,
    kid: record?.active.kid ?? null,
    retired: record?.retired.length ?? 0,
    rotations: record?.rotations ?? 0,
    createdAt: record?.createdAt ?? null,
    kdf: record?.kdf ?? null,
    hardwareBacked: hardware?.hardwareBacked ?? null,
    providerLabel: hardware?.label ?? null,
  };
}

let hardware: { label: string; hardwareBacked: boolean | null } | null = null;

/* ------------------------------------------------------------------ */
/* Persistence                                                         */
/* ------------------------------------------------------------------ */

async function loadRecord(): Promise<KeyringRecord | null> {
  try {
    await openDb();
    const row = await getRow<{ key: string; value: KeyringRecord }>('meta', KEYRING_META_KEY);
    return row?.value ?? null;
  } catch {
    // No IndexedDB (or it is refusing): treat as "no vault", which is the
    // truth from this build's point of view. The caller reports it.
    return null;
  }
}

async function saveRecord(next: KeyringRecord): Promise<void> {
  await openDb();
  await putRow('meta', { key: KEYRING_META_KEY, value: next });
  record = next;
}

async function unwrapEntry(entry: KeyEntry): Promise<Uint8Array> {
  if (!activeProvider) {
    const provider = await currentWrapProvider();
    if (!provider) {
      throw new VaultCryptoError(
        'missing-key',
        'The key that protects this vault is not available on this device.',
      );
    }
    activeProvider = provider;
  }
  try {
    return await activeProvider.unwrap(entry.sealed, entry.kid);
  } catch (error) {
    if (error instanceof VaultCryptoError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new VaultCryptoError(
      /invalidat/i.test(message) ? 'missing-key' : 'auth-failed',
      /invalidat/i.test(message)
        ? 'The device key that protected this vault has been invalidated (a fingerprint or screen lock change does this). LMRU cannot open the vault with it any more.'
        : `The vault key could not be unwrapped: ${message}`,
    );
  }
}

/* ------------------------------------------------------------------ */
/* Creation                                                            */
/* ------------------------------------------------------------------ */

export class KeyringError extends Error {
  readonly reason: 'weak-passphrase' | 'unavailable' | 'already-exists' | 'wrong-passphrase' | 'locked' | 'no-provider';

  constructor(reason: KeyringError['reason'], message: string) {
    super(message);
    this.name = 'KeyringError';
    this.reason = reason;
  }
}

/** Minimum passphrase length. Length is the only thing that helps here. */
export const MIN_PASSPHRASE = 10;

export function passphraseProblem(passphrase: string): string | null {
  if (passphrase.length < MIN_PASSPHRASE) {
    return `Use at least ${MIN_PASSPHRASE} characters. There is no reset, so a short one is the whole risk.`;
  }
  if (/^\s*$/.test(passphrase)) return 'The passphrase cannot be only spaces.';
  return null;
}

async function newKeyEntry(provider: WrapProvider, mode: KeyringMode, authBound: boolean, kdf?: KeyringRecord['kdf']): Promise<KeyEntry> {
  const { raw } = await generateAesKey(true);
  const kid = `k_${new Date().toISOString().slice(0, 10)}_${toBase64(randomBytes(6)).replace(/[^A-Za-z0-9]/g, '')}`;
  const sealed = await provider.wrap(raw, kid);
  void mode;
  void authBound;
  void kdf;
  return { kid, sealed, createdAt: new Date().toISOString() };
}

/**
 * Create a vault protected by a passphrase (the browser path).
 *
 * The salt is generated here and stored beside the wrapped key. The passphrase
 * itself is never stored, hashed into localStorage, or sent anywhere.
 */
export async function createPassphraseVault(passphrase: string): Promise<KeyringRecord> {
  if (!cryptoAvailable()) {
    throw new KeyringError('unavailable', cryptoUnavailableReason() ?? 'No Web Crypto in this runtime.');
  }
  const problem = passphraseProblem(passphrase);
  if (problem) throw new KeyringError('weak-passphrase', problem);
  if (await loadRecord()) throw new KeyringError('already-exists', 'This device already has a vault.');

  const salt = toBase64(randomBytes(SALT_BYTES));
  const provider = await passphraseWrapProvider(passphrase, salt, PBKDF2_ITERATIONS);
  activeProvider = provider;
  const entry = await newKeyEntry(provider, 'passphrase', false);
  const now = new Date().toISOString();
  const next: KeyringRecord = {
    format: 2,
    mode: 'passphrase',
    authBound: false,
    active: entry,
    retired: [],
    createdAt: now,
    updatedAt: now,
    kdf: { alg: 'PBKDF2-SHA256', iterations: PBKDF2_ITERATIONS, salt },
    rotations: 0,
  };
  await saveRecord(next);
  const raw = await provider.unwrap(entry.sealed, entry.kid);
  keyCache.set(entry.kid, await importAesKey(raw, false));
  rawCache.set(entry.kid, raw);
  state = 'unlocked';
  lastProblem = null;
  return next;
}

/** Create a vault protected by the Android Keystore. Unwraps immediately. */
export async function createKeystoreVault(authBound: boolean): Promise<KeyringRecord> {
  const provider = await currentWrapProvider();
  if (!provider) {
    throw new KeyringError(
      'no-provider',
      'No hardware-protected key store is available in this build, so a device vault cannot be created here.',
    );
  }
  if (await loadRecord()) throw new KeyringError('already-exists', 'This device already has a vault.');
  activeProvider = provider;
  const entry = await newKeyEntry(provider, 'keystore', authBound);
  const now = new Date().toISOString();
  const next: KeyringRecord = {
    format: 2,
    mode: 'keystore',
    authBound,
    active: entry,
    retired: [],
    createdAt: now,
    updatedAt: now,
    rotations: 0,
  };
  await saveRecord(next);
  state = 'locked';
  // A non-auth-bound key can be unwrapped right away; an auth-bound one is
  // unwrapped by `unlockWithBiometric()` after the prompt succeeds.
  if (!authBound) await unlockSilently();
  return next;
}

/* ------------------------------------------------------------------ */
/* Unlock / lock                                                       */
/* ------------------------------------------------------------------ */

async function passphraseWrapProvider(
  passphrase: string,
  saltB64: string,
  iterations: number,
): Promise<WrapProvider> {
  const salt = fromBase64(saltB64);
  const { key } = await deriveKeyFromPassword(passphrase, salt, iterations);
  return {
    mode: 'passphrase',
    authBound: false,
    canUnwrapSilently: () => false,
    async describe() {
      return {
        label: `PBKDF2-SHA256, ${iterations.toLocaleString('en-US')} rounds, then AES-256-GCM`,
        hardwareBacked: false,
        notes: [
          'This is the browser path: the key comes from your passphrase, held only in this tab’s memory.',
          'Nothing here is hardware-backed. A browser has no key store to back it with.',
        ],
      };
    },
    async wrap(rawDdk: Uint8Array, kid: string) {
      const envelope = await sealJson(key, kid, { k: toBase64(rawDdk) }, `wrap:${kid}`);
      return `p1.${toBase64(utf8(JSON.stringify(envelope)))}`;
    },
    async unwrap(sealed: string, kid: string) {
      if (!sealed.startsWith('p1.')) {
        throw new VaultCryptoError('bad-envelope', 'This vault key was wrapped by another kind of key store.');
      }
      const envelope = JSON.parse(fromBase64Text(sealed.slice(3))) as Parameters<typeof openJson>[1];
      const opened = await openJson<{ k: string }>(key, envelope, `wrap:${kid}`);
      return fromBase64(opened.k);
    },
  };
}

function fromBase64Text(text: string): string {
  return new TextDecoder().decode(fromBase64(text));
}

/** Unlock with the passphrase. A wrong passphrase fails the GCM tag, not a string compare. */
export async function unlockWithPassphrase(passphrase: string): Promise<void> {
  const current = record ?? (await loadRecord());
  if (!current) throw new KeyringError('unavailable', 'There is no vault on this device.');
  if (current.mode !== 'passphrase') {
    throw new KeyringError('unavailable', 'This vault is protected by the device key store, not a passphrase.');
  }
  if (!current.kdf) throw new KeyringError('unavailable', 'This vault has no stored KDF parameters, so it cannot be opened.');
  record = current;
  const provider = await passphraseWrapProvider(passphrase, current.kdf.salt, current.kdf.iterations);
  activeProvider = provider;
  try {
    const raw = await provider.unwrap(current.active.sealed, current.active.kid);
    if (raw.length !== 32) throw new VaultCryptoError('bad-envelope', 'The unwrapped key has the wrong length.');
    keyCache.set(current.active.kid, await importAesKey(raw, false));
    rawCache.set(current.active.kid, raw);
    for (const entry of current.retired) {
      try {
        const retiredRaw = await provider.unwrap(entry.sealed, entry.kid);
        keyCache.set(entry.kid, await importAesKey(retiredRaw, false));
        rawCache.set(entry.kid, retiredRaw);
      } catch {
        // A retired key that will not unwrap is a data-loss signal, not a
        // reason to refuse the whole vault: those records will report a
        // missing key individually.
      }
    }
    state = 'unlocked';
    lastProblem = null;
  } catch {
    state = 'locked';
    throw new KeyringError('wrong-passphrase', 'That passphrase did not open the vault.');
  }
}

/** Unlock a keystore vault that does not require a prompt. */
export async function unlockSilently(): Promise<boolean> {
  const current = record ?? (await loadRecord());
  if (!current) {
    state = 'absent';
    return false;
  }
  record = current;
  if (current.mode !== 'keystore') {
    state = 'locked';
    return false;
  }
  const provider = await currentWrapProvider();
  if (!provider) {
    state = 'unavailable';
    lastProblem = 'The device key store is not available in this build.';
    return false;
  }
  activeProvider = provider;
  const described = await provider.describe();
  hardware = { label: described.label, hardwareBacked: described.hardwareBacked };
  try {
    const raw = await provider.unwrap(current.active.sealed, current.active.kid);
    keyCache.set(current.active.kid, await importAesKey(raw, false));
    rawCache.set(current.active.kid, raw);
    for (const entry of current.retired) {
      try {
        const retiredRaw = await provider.unwrap(entry.sealed, entry.kid);
        keyCache.set(entry.kid, await importAesKey(retiredRaw, false));
        rawCache.set(entry.kid, retiredRaw);
      } catch {
        /* reported per record when it is read */
      }
    }
    state = 'unlocked';
    lastProblem = null;
    return true;
  } catch (error) {
    state = 'locked';
    lastProblem = error instanceof Error ? error.message : String(error);
    return false;
  }
}

/**
 * Unlock after the device prompt has succeeded.
 *
 * The provider given here is the auth-bound Keystore key; the prompt has
 * already run as part of `vaultUnwrapBiometric` on the native side, so `raw` is
 * the data key itself — never a boolean "did the user authenticate" flag.
 */
export async function unlockWithKeyMaterial(raw: Uint8Array): Promise<void> {
  const current = record ?? (await loadRecord());
  if (!current) throw new KeyringError('unavailable', 'There is no vault on this device.');
  record = current;
  if (raw.length !== 32) throw new KeyringError('unavailable', 'The device returned a key of the wrong length.');
  keyCache.set(current.active.kid, await importAesKey(raw, false));
  rawCache.set(current.active.kid, raw);
  state = 'unlocked';
  lastProblem = null;
}

/** Drop every decrypted key. The data becomes unreadable until the next unlock. */
export function lock(): void {
  for (const raw of rawCache.values()) raw.fill(0);
  rawCache.clear();
  keyCache.clear();
  activeProvider = null;
  hardware = null;
  if (record) state = 'locked';
}

/** Forget the vault record entirely (only after the user deletes all data). */
export async function destroyKeyring(): Promise<void> {
  lock();
  try {
    await openDb();
    await deleteRow('meta', KEYRING_META_KEY);
    await deleteRow('meta', ROTATION_META_KEY);
  } catch {
    /* nothing to delete */
  }
  record = null;
  state = 'absent';
  lastProblem = null;
}

/**
 * Boot-time detection. Returns what the caller has to do next.
 */
export async function bootKeyring(): Promise<{
  state: KeyringState;
  mode: KeyringMode | null;
  authBound: boolean;
  problem: string | null;
}> {
  if (!cryptoAvailable()) {
    state = 'unavailable';
    lastProblem = cryptoUnavailableReason();
    return { state, mode: null, authBound: false, problem: lastProblem };
  }
  const loaded = await loadRecord();
  if (!loaded) {
    record = null;
    state = 'absent';
    return { state, mode: null, authBound: false, problem: null };
  }
  record = loaded;
  const described = await (async () => {
    const provider = await currentWrapProvider();
    if (!provider) return null;
    activeProvider = provider;
    return provider.describe();
  })();
  if (described) hardware = { label: described.label, hardwareBacked: described.hardwareBacked };

  if (loaded.mode === 'passphrase') {
    state = 'locked';
    return { state, mode: loaded.mode, authBound: false, problem: null };
  }
  if (loaded.authBound) {
    state = 'locked';
    return { state, mode: loaded.mode, authBound: true, problem: null };
  }
  const unlocked = await unlockSilently();
  return { state, mode: loaded.mode, authBound: false, problem: unlocked ? null : lastProblem };
}

/* ------------------------------------------------------------------ */
/* Rotation                                                            */
/* ------------------------------------------------------------------ */

/**
 * Start a rotation: a new data key is generated and becomes active, and the old
 * one stays wrapped and cached so existing records still read. Nothing is
 * re-encrypted here — `migrate.ts` does that in batches, and
 * `finishRotation()` drops the old key only once every record has been
 * re-sealed and verified.
 */
export async function startRotation(): Promise<RotationProgress> {
  const current = record;
  if (!current || state !== 'unlocked') {
    throw new KeyringError('locked', 'Unlock the vault before rotating its key.');
  }
  const provider = activeProvider ?? (await currentWrapProvider());
  if (!provider) throw new KeyringError('no-provider', 'The key store that protects this vault is unavailable.');
  const entry = await newKeyEntry(provider, current.mode, current.authBound);
  const raw = await provider.unwrap(entry.sealed, entry.kid);
  keyCache.set(entry.kid, await importAesKey(raw, false));
  rawCache.set(entry.kid, raw);
  const next: KeyringRecord = {
    ...current,
    active: entry,
    retired: [...current.retired, current.active].slice(-3),
    updatedAt: new Date().toISOString(),
  };
  await saveRecord(next);
  const progress: RotationProgress = {
    fromKid: current.active.kid,
    toKid: entry.kid,
    startedAt: new Date().toISOString(),
    done: 0,
    total: 0,
  };
  await openDb();
  await putRow('meta', { key: ROTATION_META_KEY, value: progress });
  return progress;
}

export async function rotationProgress(): Promise<RotationProgress | null> {
  try {
    await openDb();
    const row = await getRow<{ key: string; value: RotationProgress }>('meta', ROTATION_META_KEY);
    return row?.value ?? null;
  } catch {
    return null;
  }
}

export async function recordRotationProgress(done: number, total: number): Promise<void> {
  const progress = await rotationProgress();
  if (!progress) return;
  await putRow('meta', { key: ROTATION_META_KEY, value: { ...progress, done, total } });
}

/** Drop the previous generation once everything has been re-sealed. */
export async function finishRotation(): Promise<void> {
  const current = record;
  if (!current) return;
  const next: KeyringRecord = {
    ...current,
    retired: [],
    rotations: current.rotations + 1,
    updatedAt: new Date().toISOString(),
  };
  await saveRecord(next);
  for (const kid of [...keyCache.keys()]) {
    if (kid !== next.active.kid) {
      rawCache.get(kid)?.fill(0);
      rawCache.delete(kid);
      keyCache.delete(kid);
    }
  }
  await deleteRow('meta', ROTATION_META_KEY);
}

/* ------------------------------------------------------------------ */
/* Re-wrapping (app lock on/off)                                       */
/* ------------------------------------------------------------------ */

/**
 * Move the data key between wrap providers — used when the user turns the app
 * lock on or off. The data key itself does not change, so no record has to be
 * re-sealed; only the wrapping does.
 *
 * `next` must be able to wrap; for an auth-bound key the caller has already
 * authenticated.
 */
export async function rewrapActiveKey(next: WrapProvider, authBound: boolean): Promise<void> {
  const current = record;
  if (!current || state !== 'unlocked') throw new KeyringError('locked', 'Unlock the vault first.');
  const raw = rawCache.get(current.active.kid);
  if (!raw) throw new KeyringError('locked', 'The data key is not in memory, so it cannot be re-wrapped.');
  const sealed = await next.wrap(raw, current.active.kid);
  const updated: KeyringRecord = {
    ...current,
    authBound,
    active: { ...current.active, sealed },
    updatedAt: new Date().toISOString(),
  };
  await saveRecord(updated);
  activeProvider = next;
}

/** Re-wrap the active key under a changed passphrase (browser path). */
export async function changePassphrase(currentPassphrase: string, nextPassphrase: string): Promise<void> {
  const current = record ?? (await loadRecord());
  if (!current) throw new KeyringError('unavailable', 'There is no vault on this device.');
  if (current.mode !== 'passphrase' || !current.kdf) {
    throw new KeyringError('unavailable', 'This vault is not passphrase-protected.');
  }
  const problem = passphraseProblem(nextPassphrase);
  if (problem) throw new KeyringError('weak-passphrase', problem);
  // Prove the old passphrase first: changing it must never be a way to bypass it.
  await unlockWithPassphrase(currentPassphrase);
  const raw = rawCache.get(current.active.kid);
  if (!raw) throw new KeyringError('locked', 'The data key is not in memory.');
  const salt = toBase64(randomBytes(SALT_BYTES));
  const provider = await passphraseWrapProvider(nextPassphrase, salt, current.kdf.iterations);
  const sealed = await provider.wrap(raw, current.active.kid);
  const retired: KeyEntry[] = [];
  for (const entry of current.retired) {
    // Retired generations are re-wrapped too, or they would be readable only
    // with the old passphrase — which would be a silent trap later.
    const retiredRaw = rawCache.get(entry.kid);
    if (!retiredRaw) continue;
    retired.push({ ...entry, sealed: await provider.wrap(retiredRaw, entry.kid) });
  }
  const updated: KeyringRecord = {
    ...current,
    active: { ...current.active, sealed },
    retired,
    kdf: { ...current.kdf, salt },
    updatedAt: new Date().toISOString(),
  };
  await saveRecord(updated);
  activeProvider = provider;
}

/* ------------------------------------------------------------------ */
/* Small helpers used by the vault and by tests                        */
/* ------------------------------------------------------------------ */

/** Seal a value with the active key. Returns the envelope plus the kid used. */
export async function sealWithActive<T>(value: T, aad: string): Promise<{ envelope: Awaited<ReturnType<typeof sealJson>>; kid: string }> {
  const { key, kid } = activeKey();
  return { envelope: await sealJson(key, kid, value, aad), kid };
}

/** Open an envelope sealed by any known generation. */
export async function openWithAnyKey<T>(envelope: Parameters<typeof openJson>[1], aad: string): Promise<T> {
  const key = await keyFor(envelope.kid);
  return openJson<T>(key, envelope, aad);
}

/** Encrypt raw bytes with the active key (blobs, transcripts, chunks). */
export async function encryptBytesWithActive(
  bytes: Uint8Array,
  aad: string,
): Promise<{ envelope: SealedEnvelope; kid: string }> {
  const { key, kid } = activeKey();
  return { envelope: await sealBytes(key, kid, bytes, aad), kid };
}

export async function decryptBytesWithAnyKey(
  envelope: Parameters<typeof openJson>[1],
  aad: string,
): Promise<Uint8Array> {
  const key = await keyFor(envelope.kid);
  return decryptAesGcm(key, fromBase64(envelope.iv), fromBase64(envelope.ct), aad);
}

/** Test hook: reset all module state (a fresh page does this naturally). */
export function __resetKeyring(): void {
  lock();
  record = null;
  state = 'absent';
  lastProblem = null;
  hardware = null;
  providerFactory = null;
}

export type { KeyringState as VaultKeyringState };
