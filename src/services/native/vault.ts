/**
 * Native vault key bridge — v2.0.
 *
 * Wraps the Android Keystore. Two aliases exist and they are not
 * interchangeable:
 *
 *   · `plain` — `lmru.vault.kek.v1`. A non-exportable AES-256-GCM key in the
 *     AndroidKeyStore. It can be used without a prompt, which is what reminders
 *     and background work need. It still cannot leave the keystore: the app
 *     holds a handle, not bytes.
 *   · `auth` — `lmru.vault.kek.auth.v1`. Same, but generated with
 *     `setUserAuthenticationRequired(true)` and
 *     `setInvalidatedByBiometricEnrollment(true)`. Android will only run a
 *     cipher with this key after a successful BiometricPrompt (or device
 *     credential, when allowed). That is what makes LMRU's app lock
 *     cryptographic instead of decorative: without the prompt there is no data
 *     key, and without the data key the records are ciphertext.
 *
 * Nothing here invents crypto: the wrapping is AES/GCM/NoPadding performed by
 * the platform, with the platform's nonce (the cipher picks a fresh IV and
 * `setRandomizedEncryptionRequired(true)` enforces it).
 *
 * The browser has no equivalent. `available: false` and `hardwareBacked: false`
 * are reported honestly rather than being papered over with a JavaScript key.
 */

import { callNative, nativeRuntime } from './bridge';
import { bridgeFail, bridgeOk, type BridgeResult } from './types';

export type VaultAlias = 'plain' | 'auth';

export interface VaultAliasState {
  exists: boolean;
  /** True when the keystore has permanently invalidated the key. */
  invalidated: boolean;
  /** Confirmed by the platform's `KeyInfo`, never assumed. */
  hardwareBacked: boolean;
  /** `AES-256-GCM` when present. */
  algorithm: string | null;
}

export interface VaultCapability {
  available: boolean;
  keystore: string;
  plain: VaultAliasState;
  auth: VaultAliasState;
  /** True only when the platform says at least one key lives in secure hardware. */
  hardwareBacked: boolean;
  authSupported: boolean;
  apiLevel: number;
  notes: string[];
}

export interface BiometricCapability {
  /** Can a prompt run at all right now? */
  available: boolean;
  status:
    | 'ok'
    | 'no-hardware'
    | 'none-enrolled'
    | 'unavailable'
    | 'security-update-required'
    | 'lockout';
  /** Biometric classes the device reports (fingerprint / face / iris). */
  modalities: string[];
  canUseDeviceCredential: boolean;
  strongBiometrics: boolean;
  notes: string[];
}

const BROWSER_NOTE =
  'A browser has no hardware key store. LMRU uses a passphrase-derived key there and says so — it never claims Keystore-equivalent protection.';

function browserCapability(): VaultCapability {
  const empty: VaultAliasState = {
    exists: false,
    invalidated: false,
    hardwareBacked: false,
    algorithm: null,
  };
  return {
    available: false,
    keystore: 'none',
    plain: empty,
    auth: { ...empty },
    hardwareBacked: false,
    authSupported: false,
    apiLevel: 0,
    notes: [BROWSER_NOTE],
  };
}

function browserBiometric(): BiometricCapability {
  return {
    available: false,
    status: 'unavailable',
    modalities: [],
    canUseDeviceCredential: false,
    strongBiometrics: false,
    notes: [
      'Browsers do not expose fingerprint or face authentication to a web page. LMRU does not draw a fake prompt.',
      'In this build the vault is unlocked with its passphrase, and that is the honest gate.',
    ],
  };
}

export const vaultBridge = {
  async capability(): Promise<BridgeResult<VaultCapability>> {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return bridgeOk(browserCapability(), 'browser');
    return callNative<VaultCapability>('vaultCapability', undefined, (raw) => {
      const value = raw as Partial<VaultCapability> | null;
      if (!value || typeof value.available !== 'boolean') {
        throw new Error('vaultCapability returned an unexpected shape');
      }
      const alias = (input: unknown): VaultAliasState => {
        const item = (input ?? {}) as Partial<VaultAliasState>;
        return {
          exists: Boolean(item.exists),
          invalidated: Boolean(item.invalidated),
          hardwareBacked: Boolean(item.hardwareBacked),
          algorithm: typeof item.algorithm === 'string' ? item.algorithm : null,
        };
      };
      return {
        available: value.available,
        keystore: value.keystore ?? 'AndroidKeyStore',
        plain: alias(value.plain),
        auth: alias(value.auth),
        hardwareBacked: Boolean(value.hardwareBacked),
        authSupported: Boolean(value.authSupported),
        apiLevel: typeof value.apiLevel === 'number' ? value.apiLevel : 0,
        notes: Array.isArray(value.notes) ? value.notes : [],
      };
    });
  },

  async wrap(alias: VaultAlias, kid: string, plaintext: Uint8Array): Promise<BridgeResult<string>> {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      return bridgeFail('unsupported', 'The device key store needs the Android app.', 'browser');
    }
    return callNative<string>('vaultWrap', { alias, kid, plaintextB64: toBase64(plaintext) }, (raw) => {
      const sealed = (raw as { sealed?: unknown } | null)?.sealed;
      if (typeof sealed !== 'string' || sealed.length === 0) {
        throw new Error('vaultWrap returned no key');
      }
      return sealed;
    });
  },

  async unwrap(alias: VaultAlias, kid: string, sealed: string): Promise<BridgeResult<Uint8Array>> {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      return bridgeFail('unsupported', 'The device key store needs the Android app.', 'browser');
    }
    return callNative<Uint8Array>('vaultUnwrap', { alias, kid, sealed }, (raw) => {
      const value = (raw as { plaintextB64?: unknown } | null)?.plaintextB64;
      if (typeof value !== 'string') throw new Error('vaultUnwrap returned no key material');
      return fromBase64Bytes(value);
    });
  },

  /**
   * The real thing: authenticate, then let the keystore run the cipher. There
   * is no path where a successful *prompt* returns without key material, and no
   * path where key material comes back without a prompt.
   */
  async unwrapWithBiometric(
    alias: VaultAlias,
    kid: string,
    sealed: string,
    options?: { title?: string; subtitle?: string; allowDeviceCredential?: boolean },
  ): Promise<BridgeResult<Uint8Array>> {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      return bridgeFail('unsupported', 'The device key store needs the Android app.', 'browser');
    }
    return callNative<Uint8Array>(
      'vaultUnwrapBiometric',
      {
        alias,
        kid,
        sealed,
        title: options?.title ?? 'Unlock LMRU',
        subtitle: options?.subtitle ?? 'Your memories are encrypted with this device key.',
        allowDeviceCredential: options?.allowDeviceCredential ?? true,
      },
      (raw) => {
        const value = (raw as { plaintextB64?: unknown } | null)?.plaintextB64;
        if (typeof value !== 'string') throw new Error('The device returned no key material after authenticating.');
        return fromBase64Bytes(value);
      },
      { timeoutMs: 120_000 },
    );
  },

  async deleteAlias(alias: VaultAlias): Promise<BridgeResult<boolean>> {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      return bridgeFail('unsupported', 'The device key store needs the Android app.', 'browser');
    }
    return callNative<boolean>('vaultDeleteAlias', { alias }, () => true);
  },

  async biometricCapability(): Promise<BridgeResult<BiometricCapability>> {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return bridgeOk(browserBiometric(), 'browser');
    return callNative<BiometricCapability>('biometricCapability', undefined, (raw) => {
      const value = raw as Partial<BiometricCapability> | null;
      if (!value || typeof value.status !== 'string') {
        throw new Error('biometricCapability returned an unexpected shape');
      }
      return {
        available: Boolean(value.available),
        status: value.status as BiometricCapability['status'],
        modalities: Array.isArray(value.modalities) ? value.modalities : [],
        canUseDeviceCredential: Boolean(value.canUseDeviceCredential),
        strongBiometrics: Boolean(value.strongBiometrics),
        notes: Array.isArray(value.notes) ? value.notes : [],
      };
    });
  },

  async setSecureScreen(enabled: boolean): Promise<BridgeResult<boolean>> {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      return bridgeFail('unsupported', 'FLAG_SECURE only exists in the Android app.', 'browser');
    }
    return callNative<boolean>('secureScreenSet', { enabled }, (raw) => {
      const value = (raw as { enabled?: unknown } | null)?.enabled;
      if (typeof value !== 'boolean') throw new Error('secureScreenSet returned an unexpected shape');
      return value;
    });
  },

  async secureScreenState(): Promise<BridgeResult<boolean>> {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      return bridgeFail('unsupported', 'FLAG_SECURE only exists in the Android app.', 'browser');
    }
    return callNative<boolean>('secureScreenState', undefined, (raw) => {
      const value = (raw as { enabled?: unknown } | null)?.enabled;
      if (typeof value !== 'boolean') throw new Error('secureScreenState returned an unexpected shape');
      return value;
    });
  },
};

/* ---------------- base64 helpers (byte-exact, no btoa) ---------------- */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += ALPHABET[a >> 2];
    out += ALPHABET[((a & 0x03) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? ALPHABET[((b & 0x0f) << 2) | (c >> 6)] : '=';
    out += i + 2 < bytes.length ? ALPHABET[c & 0x3f] : '=';
  }
  return out;
}

export function fromBase64Bytes(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let written = 0;
  let acc = 0;
  let bits = 0;
  for (const char of clean) {
    const value = ALPHABET.indexOf(char);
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
