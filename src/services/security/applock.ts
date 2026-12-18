/**
 * App lock — v2.0.
 *
 * The lock is not a screen with a password box drawn on it. It is a state in
 * which this process no longer holds a usable data key, so every screen behind
 * it would render empty even if it were somehow shown.
 *
 * What turns it on:
 *   · the user locking manually;
 *   · the app going to the background (`visibilitychange`), when enabled;
 *   · inactivity for longer than the configured timeout;
 *   · a sensitive action (export, restore, deletion) that asks for a fresh
 *     authentication even inside a session.
 *
 * What turns it off: a successful unlock — which on Android is a BiometricPrompt
 * run *by the keystore in front of an auth-bound key*, and in the browser is the
 * vault passphrase. There is no "remember me for 30 days" switch, because a lock
 * that can be skipped by editing `localStorage` is not a lock.
 *
 * Honest limits, stated on the screen as well as here:
 *   · after a force-stop the process is gone and the vault starts locked;
 *   · Android may keep a screenshot of the last frame in the recents list unless
 *     FLAG_SECURE is on (the "Block screenshots" switch);
 *   · this protects a locked phone. It does not protect an unlocked phone
 *     handed to someone, and it cannot stop malware with the same privileges.
 */

import { lockVault, readPrefs, vaultState, writePrefs } from './vault';
import { vaultBridge, type BiometricCapability } from '../native/vault';

export type UnlockKind = 'biometric' | 'passphrase' | 'none';

export interface LockDecision {
  /** Should the lock screen be shown right now? */
  locked: boolean;
  /** What kind of unlock this device can offer. */
  kind: UnlockKind;
  /** Why it is locked, for the screen's copy. */
  reason: 'manual' | 'background' | 'timeout' | 'sensitive' | 'fresh-start' | null;
}

let lastLockReason: LockDecision['reason'] = null;
let idleTimer: number | null = null;
let installed = false;
let lastActivity = Date.now();
let sensitiveUntil = 0;

const ACTIVITY_EVENTS: Array<keyof DocumentEventMap> = ['pointerdown', 'keydown', 'touchstart', 'wheel'];

function isAndroidRuntime(): boolean {
  return typeof window !== 'undefined' && 'Capacitor' in window && /Android/i.test(navigator.userAgent);
}

export function markActivity(): void {
  lastActivity = Date.now();
}

/** Decide whether the app should be behind the lock screen. */
export function lockDecision(): LockDecision {
  const state = vaultState();
  if (state === 'off' || state === 'unavailable') {
    return { locked: false, kind: 'none', reason: null };
  }
  const locked = state === 'locked';
  return {
    locked,
    kind: isAndroidRuntime() ? 'biometric' : 'passphrase',
    reason: locked ? (lastLockReason ?? 'fresh-start') : null,
  };
}

/** Lock now, for a stated reason. */
export function lockNow(reason: 'manual' | 'background' | 'timeout' | 'sensitive'): LockDecision {
  lastLockReason = reason;
  lockVault(reason);
  return lockDecision();
}

/**
 * Ask for a fresh authentication before a sensitive action, even if the app is
 * currently unlocked. Returns true when it is safe to continue.
 *
 * On Android the prompt runs in front of the auth-bound key, so "authenticated"
 * and "the key was unwrapped" are the same event. In the browser there is no
 * such key: the user is asked for the vault passphrase, which is re-checked
 * against the real keyring rather than compared with anything stored.
 */
export async function authenticateForSensitive(reason: string): Promise<{ ok: boolean; message: string }> {
  const prefs = readPrefs();
  if (!prefs.requireForSensitive) return { ok: true, message: 'Authentication is not required for this action on this device.' };
  if (vaultState() === 'off') {
    return { ok: true, message: 'This device has no vault, so there is nothing to authenticate against.' };
  }
  if (isAndroidRuntime()) {
    const record = prefs.appLock;
    if (!record) {
      return { ok: true, message: 'App lock is off, so this action was not gated.' };
    }
    const result = await vaultBridge.unwrapWithBiometric('auth', '', '', { subtitle: reason });
    if (!result.ok) return { ok: false, message: result.error.message };
    // The unwrap proves the keystore accepted the prompt; the key itself is not
    // needed here, so it is discarded immediately.
    result.data.fill(0);
    sensitiveUntil = Date.now() + 60_000;
    return { ok: true, message: 'Authenticated.' };
  }
  return {
    ok: false,
    message: 'Enter your vault passphrase on the lock screen to confirm this action.',
  };
}

export function sensitiveRecentlyConfirmed(): boolean {
  return Date.now() < sensitiveUntil;
}

/**
 * Install the timers and listeners that make the lock automatic.
 *
 * Returns a disposer. Calling it twice is harmless — the second call is a no-op,
 * which matters because React can mount twice in development.
 */
export function installAutoLock(): () => void {
  if (installed || typeof window === 'undefined') return () => undefined;
  installed = true;

  const onVisibility = () => {
    const prefs = readPrefs();
    if (document.visibilityState === 'hidden' && prefs.appLock && prefs.lockOnBackground) {
      lockNow('background');
    }
    if (document.visibilityState === 'visible') markActivity();
  };

  const onActivity = () => markActivity();

  const onHide = () => {
    const prefs = readPrefs();
    if (prefs.appLock) lockNow('background');
  };

  const tick = window.setInterval(() => {
    const prefs = readPrefs();
    if (!prefs.appLock || prefs.lockAfterMs <= 0) return;
    if (vaultState() !== 'unlocked') return;
    if (Date.now() - lastActivity > prefs.lockAfterMs) {
      lockNow('timeout');
    }
  }, 5_000);

  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onHide);
  for (const event of ACTIVITY_EVENTS) document.addEventListener(event, onActivity, { passive: true });

  idleTimer = tick;

  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onHide);
    for (const event of ACTIVITY_EVENTS) document.removeEventListener(event, onActivity);
    if (idleTimer !== null) window.clearInterval(idleTimer);
    idleTimer = null;
    installed = false;
  };
}

/** Android only: turn FLAG_SECURE on or off, and report what actually happened. */
export async function applySecureScreen(enabled: boolean): Promise<{ ok: boolean; message: string; applied: boolean }> {
  if (!isAndroidRuntime()) {
    return {
      ok: false,
      applied: false,
      message: 'Screenshot blocking is an Android window flag. This browser build cannot apply it.',
    };
  }
  const result = await vaultBridge.setSecureScreen(enabled);
  if (!result.ok) return { ok: false, applied: false, message: result.error.message };
  writePrefs({ blockScreenshots: result.data });
  return {
    ok: true,
    applied: result.data,
    message: result.data
      ? 'Screenshots and the recent-apps preview are blocked while LMRU is on screen.'
      : 'Screenshots are allowed again.',
  };
}

/** What this device can offer, without claiming more than the platform says. */
export async function biometricStatus(): Promise<BiometricCapability> {
  const result = await vaultBridge.biometricCapability();
  if (result.ok) return result.data;
  return {
    available: false,
    status: 'unavailable',
    modalities: [],
    canUseDeviceCredential: false,
    strongBiometrics: false,
    notes: [result.error.message],
  };
}

export const LOCK_TIMEOUT_OPTIONS = [
  { value: 0, label: 'Never (only when I leave the app)' },
  { value: 30_000, label: 'After 30 seconds' },
  { value: 60_000, label: 'After 1 minute' },
  { value: 300_000, label: 'After 5 minutes' },
  { value: 900_000, label: 'After 15 minutes' },
];

export function describeTimeout(ms: number): string {
  return LOCK_TIMEOUT_OPTIONS.find((option) => option.value === ms)?.label ?? `${Math.round(ms / 1000)} seconds`;
}
