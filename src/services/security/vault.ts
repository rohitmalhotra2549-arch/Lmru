/**
 * The vault — v2.0.
 *
 * One module owns "is the data in this app readable right now, and by whom".
 * Everything that persists personal information asks it two questions:
 *
 *   · how do I seal this before it touches the disk?  (`sealJsonFor` / `sealBytesFor`)
 *   · how do I open this without lying about a failure? (`openSealed`)
 *
 * and one more when the answer matters to a human: `vaultStatus()`.
 *
 * ---------------------------------------------------------------------------
 * The honest shape of this build
 * ---------------------------------------------------------------------------
 * **Android** — the vault exists from first launch. The data key is wrapped by a
 * non-exportable AndroidKeyStore key (`plain`), so the app can open it while it
 * runs in the background (reminders, workers, reboot recovery). Turning on the
 * app lock re-wraps the same data key under the auth-bound alias (`auth`), which
 * Android will not use without a successful BiometricPrompt. That is the entire
 * security of the lock: no prompt, no key, no plaintext.
 *
 * **Browser** — there is no key store, so the vault is **off** until the user
 * creates one with a passphrase. Until then the status is `off` and every screen
 * that could imply otherwise says "not encrypted". We do not silently create a
 * vault whose key sits next to its ciphertext and call that encryption.
 *
 * ---------------------------------------------------------------------------
 * What stays readable without the key
 * ---------------------------------------------------------------------------
 * The bare minimum needed to find a record: its key (a document id, a source
 * name, a job kind), the store it lives in, and the envelope header
 * (`v`, `alg`, `kid`, `iv`). Counts and byte sizes are therefore visible to
 * anything that can read the database file. Titles, bodies, names, phone
 * numbers, transcripts, OCR text and file bytes are not.
 */

import {
  cryptoAvailable,
  cryptoUnavailableReason,
  isEnvelope,
  openBytes,
  openJson,
  sealBytes,
  sealJson,
  type SealedEnvelope,
  VaultCryptoError,
} from './crypto';
import {
  activeKey,
  bootKeyring,
  createKeystoreVault,
  createPassphraseVault,
  currentWrapProvider,
  decryptBytesWithAnyKey,
  destroyKeyring,
  isUnlocked,
  keyFor,
  keyringInfo,
  keyringProblem,
  keyringRecord,
  keyringState,
  lock as lockKeyring,
  rewrapActiveKey,
  finishRotation,
  rotationProgress,
  setWrapProviderFactory,
  startRotation,
  unlockSilently,
  unlockWithKeyMaterial,
  unlockWithPassphrase,
  type KeyringMode,
  type KeyringState,
  type WrapProvider,
} from './keyring';
import { vaultBridge } from '../native/vault';

/* ------------------------------------------------------------------ */
/* Preferences (not secret, must be readable while locked)             */
/* ------------------------------------------------------------------ */

const PREFS_KEY = 'lmru.security.prefs';

export interface SecurityPrefs {
  /** Is the app lock switched on? */
  appLock: boolean;
  /** Lock when the app leaves the foreground. */
  lockOnBackground: boolean;
  /** Lock after this much inactivity. 0 disables the timer. */
  lockAfterMs: number;
  /** Ask for authentication again before export / restore / deletion. */
  requireForSensitive: boolean;
  /** Android: FLAG_SECURE (no screenshots, no recents preview). */
  blockScreenshots: boolean;
  /** Android: allow the device PIN/pattern as a fallback for biometrics. */
  allowDeviceCredential: boolean;
  /** ISO timestamp of the last successful encrypted backup. */
  lastBackupAt: string | null;
  /** ISO timestamp of the last successful restore. */
  lastRestoreAt: string | null;
  /** The user has been told what the browser build can and cannot do. */
  acknowledgedBrowserLimits: boolean;
}

export const DEFAULT_PREFS: SecurityPrefs = {
  appLock: false,
  lockOnBackground: true,
  lockAfterMs: 60_000,
  requireForSensitive: true,
  blockScreenshots: false,
  allowDeviceCredential: true,
  lastBackupAt: null,
  lastRestoreAt: null,
  acknowledgedBrowserLimits: false,
};

const PREFS_NAMESPACE = 'lmru.security.';

export function readPrefs(): SecurityPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as Partial<SecurityPrefs>;
    return { ...DEFAULT_PREFS, ...parsed };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function writePrefs(patch: Partial<SecurityPrefs>): SecurityPrefs {
  const next = { ...readPrefs(), ...patch };
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch {
    // A refused preference write is not a data loss; the app keeps the value
    // in memory for this session and the UI shows the default next time.
  }
  return next;
}

/**
 * Keys outside `lmru.local.*` that this phase owns. They are listed here so a
 * complete deletion and the security screen can account for every byte LMRU
 * leaves behind — including the ones that are deliberately not encrypted.
 */
export function securityOwnedKeys(): string[] {
  const keys: string[] = [];
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(PREFS_NAMESPACE)) keys.push(key);
    }
  } catch {
    /* no storage */
  }
  return keys.sort();
}

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

export type VaultState = 'off' | 'locked' | 'unlocked' | 'unavailable';

export interface VaultStatus {
  state: VaultState;
  mode: KeyringMode | null;
  /** The wrapping key needs a prompt. */
  authBound: boolean;
  /** True when the browser build is running without a vault. */
  browserWithoutVault: boolean;
  kid: string | null;
  retiredKeys: number;
  rotations: number;
  createdAt: string | null;
  kdf: { alg: string; iterations: number; saltLength: number } | null;
  hardwareBacked: boolean | null;
  providerLabel: string | null;
  /** Why the vault could not be opened, when it could not. */
  problem: string | null;
  cryptoAvailable: boolean;
  cryptoProblem: string | null;
  /** Records written since the vault came up, per subsystem. */
  sealedWrites: number;
  openedRecords: number;
  failedOpens: number;
  lastFailure: string | null;
}

let state: VaultState = 'off';
let booted = false;
let lastProblem: string | null = null;
let sealedWrites = 0;
let openedRecords = 0;
let failedOpens = 0;
let lastFailure: string | null = null;
/** Cached native capability so the status screen does not spam the bridge. */
let capability: Awaited<ReturnType<typeof vaultBridge.capability>> | null = null;
const listeners = new Set<(status: VaultStatus) => void>();

const AAD_PREFIXES = {
  local: 'local:',
  idb: 'idb:',
  backup: 'backup:',
  wrap: 'wrap:',
} as const;

export function aadFor(kind: keyof typeof AAD_PREFIXES, id: string): string {
  return `${AAD_PREFIXES[kind]}${id}`;
}

export function onVaultChange(listener: (status: VaultStatus) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(): void {
  const snapshot = vaultStatus();
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      /* a broken listener must not stop the vault */
    }
  }
}

export function vaultState(): VaultState {
  return state;
}

export function vaultStatus(): VaultStatus {
  const info = keyringInfo();
  const inBrowserShell = typeof window !== 'undefined' && !isAndroidShell();
  return {
    state,
    mode: info.mode,
    authBound: info.authBound,
    browserWithoutVault: state === 'off' && inBrowserShell,
    kid: info.kid,
    retiredKeys: info.retired,
    rotations: info.rotations,
    createdAt: info.createdAt,
    kdf: info.kdf ? { alg: info.kdf.alg, iterations: info.kdf.iterations, saltLength: 16 } : null,
    hardwareBacked: info.hardwareBacked,
    providerLabel: info.providerLabel,
    problem: lastProblem ?? keyringProblem(),
    cryptoAvailable: cryptoAvailable(),
    cryptoProblem: cryptoUnavailableReason(),
    sealedWrites,
    openedRecords,
    failedOpens,
    lastFailure,
  };
}

function isAndroidShell(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android/i.test(navigator.userAgent) && 'Capacitor' in window;
}

/* ------------------------------------------------------------------ */
/* Keystore provider                                                   */
/* ------------------------------------------------------------------ */

/**
 * The Android Keystore, exposed through the same interface as the passphrase
 * path. `authBound` here decides which alias is used, which is what makes the
 * app lock cryptographic.
 */
export function keystoreProvider(authBound: boolean): WrapProvider {
  const alias = authBound ? 'auth' : 'plain';
  return {
    mode: 'keystore',
    authBound,
    canUnwrapSilently: () => !authBound,
    async describe() {
      const result = await vaultBridge.capability();
      if (!result.ok) {
        return {
          label: 'Android Keystore (not reachable from this build)',
          hardwareBacked: false,
          notes: [result.error.message],
        };
      }
      const cap = result.data;
      const aliasState = authBound ? cap.auth : cap.plain;
      return {
        label: aliasState.hardwareBacked
          ? `AndroidKeyStore, ${alias} alias, hardware-backed (reported by the platform)`
          : `AndroidKeyStore, ${alias} alias, software-backed`,
        hardwareBacked: aliasState.hardwareBacked,
        notes: cap.notes,
      };
    },
    async wrap(rawDdk: Uint8Array, kid: string) {
      const result = await vaultBridge.wrap(alias, kid, rawDdk);
      if (!result.ok) throw new VaultCryptoError('missing-key', result.error.message);
      return result.data;
    },
    async unwrap(sealed: string, kid: string) {
      const result = await vaultBridge.unwrap(alias, kid, sealed);
      if (!result.ok) throw new VaultCryptoError('missing-key', result.error.message);
      return result.data;
    },
  };
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

export interface BootResult {
  state: VaultState;
  mode: KeyringMode | null;
  authBound: boolean;
  /** The caller must prompt (biometric or passphrase) before reading anything. */
  needsPrompt: 'biometric' | 'passphrase' | null;
  problem: string | null;
}

/**
 * Called once at app start, before any service reads storage.
 *
 * Android: installs the keystore provider and unlocks silently when it can.
 * Browser: installs no provider at all, so a vault can only exist behind a
 * passphrase.
 */
export async function bootVault(): Promise<BootResult> {
  booted = true;
  sealedWrites = 0;
  openedRecords = 0;
  failedOpens = 0;
  lastFailure = null;
  lastProblem = null;

  if (!cryptoAvailable()) {
    state = 'unavailable';
    lastProblem = cryptoUnavailableReason();
    emit();
    return { state, mode: null, authBound: false, needsPrompt: null, problem: lastProblem };
  }

  const capabilityCheck = await vaultBridge.capability();
  capability = capabilityCheck;
  if (capabilityCheck.ok && capabilityCheck.data.available) {
    // Android: a device vault can exist without ever asking the user anything.
    setWrapProviderFactory(async () => {
      const probe = await vaultBridge.capability();
      if (!probe.ok || !probe.data.available) return null;
      return keystoreProvider(Boolean(keyringRecord()?.authBound));
    });
  } else {
    setWrapProviderFactory(null);
  }

  const result = await bootKeyring();
  state = mapKeyringState(result.state);
  lastProblem = result.problem;
  if (state === 'unlocked') await hydrateAfterUnlock();
  emit();
  return {
    state,
    mode: result.mode,
    authBound: result.authBound,
    needsPrompt:
      result.state === 'locked' ? (result.mode === 'keystore' ? 'biometric' : 'passphrase') : null,
    problem: result.problem,
  };
}

function mapKeyringState(input: KeyringState): VaultState {
  switch (input) {
    case 'unlocked':
      return 'unlocked';
    case 'locked':
    case 'needs-key':
      return 'locked';
    case 'unavailable':
      return 'unavailable';
    default:
      return 'off';
  }
}

export function vaultBooted(): boolean {
  return booted;
}

/* ------------------------------------------------------------------ */
/* Creating and unlocking                                              */
/* ------------------------------------------------------------------ */

export async function createVaultWithPassphrase(passphrase: string): Promise<void> {
  await createPassphraseVault(passphrase);
  state = 'unlocked';
  lastProblem = null;
  await hydrateAfterUnlock();
  emit();
}

/**
 * Android: create the device vault. `authBound` asks the keystore to require a
 * prompt for every future unwrap — the user chooses this when turning the app
 * lock on.
 */
export async function createVaultOnDevice(authBound: boolean): Promise<void> {
  setWrapProviderFactory(async () => keystoreProvider(authBound));
  await createKeystoreVault(authBound);
  state = isUnlocked() ? 'unlocked' : 'locked';
  if (state === 'unlocked') await hydrateAfterUnlock();
  emit();
}

export async function unlockVaultWithPassphrase(passphrase: string): Promise<void> {
  await unlockWithPassphrase(passphrase);
  state = 'unlocked';
  lastProblem = null;
  await hydrateAfterUnlock();
  emit();
}

/** Unlock on a device whose key does not require a prompt. */
export async function trySilentUnlock(): Promise<boolean> {
  const ok = await unlockSilently();
  state = ok ? 'unlocked' : 'locked';
  if (ok) await hydrateAfterUnlock();
  emit();
  return ok;
}

/**
 * Authenticate and unwrap, in that order, with the keystore running the cipher.
 *
 * The prompt is not a gate in front of a boolean: the returned bytes *are* the
 * data key, produced by the auth-bound key, and they exist only if the prompt
 * succeeded. A cancellation surfaces as `cancelled` and nothing is unlocked.
 */
export async function unlockVaultWithBiometric(options?: {
  subtitle?: string;
}): Promise<{ ok: true } | { ok: false; code: 'cancelled' | 'failed' | 'unsupported' | 'lockout'; message: string }> {
  const record = keyringRecord();
  if (!record) {
    // No keyring yet: create the auth-bound one, which itself prompts.
    try {
      await createVaultOnDevice(true);
      return { ok: true };
    } catch (error) {
      return { ok: false, code: 'failed', message: error instanceof Error ? error.message : String(error) };
    }
  }
  const result = await vaultBridge.unwrapWithBiometric('auth', record.active.kid, record.active.sealed, {
    subtitle: options?.subtitle,
    allowDeviceCredential: readPrefs().allowDeviceCredential,
  });
  if (!result.ok) {
    const code =
      result.error.code === 'cancelled'
        ? 'cancelled'
        : result.error.code === 'unsupported'
          ? 'unsupported'
          : /lockout|too many/i.test(result.error.message)
            ? 'lockout'
            : 'failed';
    lastProblem = result.error.message;
    emit();
    return { ok: false, code, message: result.error.message };
  }
  await unlockWithKeyMaterial(result.data);
  state = 'unlocked';
  lastProblem = null;
  await hydrateAfterUnlock();
  emit();
  return { ok: true };
}

/** Re-wrap the data key so future unwraps require a prompt (or stop requiring one). */
export async function setAuthBinding(authBound: boolean): Promise<void> {
  if (!isUnlocked()) throw new Error('Unlock the vault before changing how it is protected.');
  await rewrapActiveKey(keystoreProvider(authBound), authBound);
  const record = keyringRecord();
  if (record) state = 'unlocked';
  emit();
}

/**
 * Lock now: drop every key, drop every cached plaintext, redraw.
 *
 * The ciphertext on disk does not change. What changes is that this process can
 * no longer read it, which is the only kind of lock that means anything.
 */
/**
 * v2.1: other layers with decrypted state in module scope register here.
 * Conversation threads and the semantic model's vocabulary are personal data;
 * they are cleared on the same edge as the plaintext cache, not on their own
 * schedule.
 */
const extraClearHooks: (() => void)[] = [];

export function lockVault(reason: 'manual' | 'background' | 'timeout' | 'sensitive' = 'manual'): void {
  if (state !== 'unlocked') return;
  lockKeyring();
  state = keyringRecord() ? 'locked' : 'off';
  clearPlaintextCache();
  for (const hook of extraClearHooks) {
    try {
      hook();
    } catch {
      // A cache that fails to clear must not stop the lock from completing.
    }
  }
  lastProblem = reason === 'manual' ? null : lastProblem;
  emit();
}

/**
 * Registered by `local/storage.ts` so a lock can also drop the decrypted
 * localStorage cache. Kept as a hook to avoid a circular import.
 */
let plaintextClearHook: (() => void) | null = null;
let hydrateHook: (() => Promise<void>) | null = null;

export function onPlaintextClear(hook: () => void): void {
  plaintextClearHook = hook;
}

/** Register an additional cache to clear whenever the vault locks. */
export function onSensitiveCacheClear(hook: () => void): void {
  extraClearHooks.push(hook);
}

/**
 * Registered by the storage layer: decrypt every sealed value into its read
 * cache. Called on every path that produces a usable key, because an unlocked
 * vault whose cache is empty looks exactly like a wiped device to the screens.
 */
export function onVaultUnlocked(hook: () => Promise<void>): void {
  hydrateHook = hook;
}

async function hydrateAfterUnlock(): Promise<void> {
  if (!hydrateHook) return;
  try {
    await hydrateHook();
  } catch {
    // The security screen reports unreadable keys per record; failing here must
    // not turn a successful unlock into a failed one.
  }
}

function clearPlaintextCache(): void {
  plaintextClearHook?.();
}

export async function destroyVault(): Promise<void> {
  await destroyKeyring();
  const record = keyringRecord();
  if (record && isAndroidShell()) {
    await vaultBridge.deleteAlias(record.authBound ? 'auth' : 'plain').catch(() => undefined);
  }
  state = 'off';
  lastProblem = null;
  emit();
}

/** Delete the keystore aliases (used by "delete everything" on Android). */
export async function deleteDeviceKeys(): Promise<void> {
  await vaultBridge.deleteAlias('plain').catch(() => undefined);
  await vaultBridge.deleteAlias('auth').catch(() => undefined);
}

/* ------------------------------------------------------------------ */
/* Key rotation                                                        */
/* ------------------------------------------------------------------ */

export interface RotationReport {
  ok: boolean;
  kid: string | null;
  resealed: number;
  failed: number;
  message: string;
}

/**
 * Rotate the data key, end to end.
 *
 * The order matters and is not negotiable: generate the new key, re-encrypt and
 * verify every record under it, and only then drop the old key. If the
 * re-encryption pass fails for any record, the previous key is kept, so nothing
 * becomes unreadable — the caller gets the count and can retry.
 */
export async function rotateKey(): Promise<RotationReport> {
  if (!vaultCanSeal()) throw new Error('Unlock the vault before rotating its key.');
  // Imported lazily: migrate.ts imports this module, so a static import here
  // would close a cycle in the module graph.
  const { resealForRotation } = await import('./migrate');
  await startRotation();
  const report = await resealForRotation();
  if (!report.ok) {
    const progress = await rotationProgress();
    return {
      ok: false,
      kid: report.kid,
      resealed: report.resealed,
      failed: report.failed.length,
      message: `${report.message}${progress ? '' : ''} Rotate again after fixing the listed records.`,
    };
  }
  await finishRotation();
  emit();
  return { ok: true, kid: report.kid, resealed: report.resealed, failed: 0, message: report.message };
}

/* ------------------------------------------------------------------ */
/* Sealing API used by the storage layers                             */
/* ------------------------------------------------------------------ */

export function vaultCanSeal(): boolean {
  return state === 'unlocked' && isUnlocked();
}

/**
 * Seal a JSON value for persistence.
 *
 * Returns `null` when there is no vault, so the caller writes plaintext — and
 * every caller does so through a layer that also records that fact for the
 * security screen. Nothing in this app pretends to encrypt when it cannot.
 */
export async function sealJsonFor(kind: 'local' | 'idb', id: string, value: unknown): Promise<SealedEnvelope | null> {
  if (!vaultCanSeal()) return null;
  const { key, kid } = activeKey();
  const envelope = await sealJson(key, kid, value, aadFor(kind, id));
  sealedWrites += 1;
  return envelope;
}

export async function sealBytesFor(
  kind: 'local' | 'idb',
  id: string,
  bytes: Uint8Array,
): Promise<SealedEnvelope | null> {
  if (!vaultCanSeal()) return null;
  const { key, kid } = activeKey();
  const envelope = await sealBytes(key, kid, bytes, aadFor(kind, id));
  sealedWrites += 1;
  return envelope;
}

/** Open a sealed value. Every failure is a typed error, never an empty object. */
export async function openSealed<T>(kind: 'local' | 'idb', id: string, envelope: unknown): Promise<T> {
  if (!isEnvelope(envelope)) {
    throw new VaultCryptoError('bad-envelope', 'That record is not in a sealed format this build understands.');
  }
  try {
    const key = await keyFor(envelope.kid);
    const value = await openJson<T>(key, envelope, aadFor(kind, id));
    openedRecords += 1;
    return value;
  } catch (error) {
    failedOpens += 1;
    lastFailure =
      error instanceof Error ? error.message : 'A record could not be decrypted.';
    throw error;
  }
}

export async function openSealedBytes(
  kind: 'local' | 'idb',
  id: string,
  envelope: unknown,
): Promise<Uint8Array> {
  if (!isEnvelope(envelope)) {
    throw new VaultCryptoError('bad-envelope', 'That blob is not in a sealed format this build understands.');
  }
  try {
    const key = await keyFor(envelope.kid);
    const bytes = await openBytes(key, envelope, aadFor(kind, id));
    openedRecords += 1;
    return bytes;
  } catch (error) {
    failedOpens += 1;
    lastFailure = error instanceof Error ? error.message : 'A blob could not be decrypted.';
    throw error;
  }
}

/** Decrypt with whatever generation sealed it (used by migration and restore). */
export async function openSealedWithAnyKey<T>(kind: 'local' | 'idb', id: string, envelope: unknown): Promise<T> {
  return openSealed<T>(kind, id, envelope);
}

export function isSealedValue(value: unknown): value is SealedEnvelope {
  return isEnvelope(value);
}

/** Diagnostics for the security screen: does this build have a usable key path? */
export async function nativeCapability(): Promise<Awaited<ReturnType<typeof vaultBridge.capability>>> {
  return capability ?? (await vaultBridge.capability());
}

export { decryptBytesWithAnyKey, currentWrapProvider, keyringState };
