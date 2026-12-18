/**
 * Secure storage bridge — for the few secrets the app may one day hold (an AI
 * provider key in a future phase). Never a password: LMRU does not store one.
 *
 * Android: AES-256-GCM with a key generated inside the AndroidKeyStore, so the
 * key material never enters the app's memory as bytes and cannot be read out of
 * a backup. The ciphertext lives in a private SharedPreferences file that is
 * excluded from auto-backup.
 *
 * Browser: **refusal**. There is no honest way to keep a secret in a web page,
 * so this bridge returns `unsupported` and the app must not offer the feature.
 * Silently writing the value to `localStorage` would be the one thing worse
 * than saying no.
 */

import { callNative, nativeRuntime } from './bridge';
import {
  bridgeFail,
  bridgeOk,
  type SecureStorageBridge,
  type SecureStorageReport,
} from './types';

const REFUSAL =
  'A browser cannot protect a secret. This feature is only available in the Android app.';

function browserReport(): SecureStorageReport {
  return {
    nativeSecureStore: false,
    hardwareBacked: false,
    algorithm: 'none',
    notes: [
      'The browser build deliberately does not store secrets: there is no protected keystore to put one in.',
      'The Android build encrypts with a key held by the AndroidKeyStore.',
    ],
  };
}

export const secureStorageBridge: SecureStorageBridge = {
  async capability() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return bridgeOk(browserReport(), 'browser');
    return callNative<SecureStorageReport>('secureCapability', undefined, (raw) => {
      const value = raw as Partial<SecureStorageReport> | null;
      if (!value || typeof value.nativeSecureStore !== 'boolean') {
        throw new Error('secureCapability returned an unexpected shape');
      }
      return {
        nativeSecureStore: value.nativeSecureStore,
        hardwareBacked: Boolean(value.hardwareBacked),
        algorithm: value.algorithm ?? 'unknown',
        notes: value.notes ?? [],
      };
    });
  },

  async get(key: string) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return bridgeFail('unsupported', REFUSAL, 'browser');
    return callNative<string | null>('secureGet', { key }, (raw) => {
      const value = raw as { value?: string | null } | null;
      return value?.value ?? null;
    });
  },

  async set(key: string, value: string) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return bridgeFail('unsupported', REFUSAL, 'browser');
    return callNative<true>('secureSet', { key, value }, () => true as const);
  },

  async remove(key: string) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return bridgeFail('unsupported', REFUSAL, 'browser');
    return callNative<true>('secureRemove', { key }, (raw) => {
      if ((raw as { removed?: unknown } | null)?.removed !== true) {
        throw new Error('Nothing was stored under that name.');
      }
      return true as const;
    });
  },

  async keys() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return bridgeFail('unsupported', REFUSAL, 'browser');
    return callNative<string[]>('secureKeys', undefined, (raw) => {
      const keys = (raw as { keys?: string[] })?.keys;
      if (!Array.isArray(keys)) throw new Error('secureKeys returned no list');
      return keys;
    });
  },
};
