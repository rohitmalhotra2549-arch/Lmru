/**
 * The lock screen — v2.0.
 *
 * Shown when the vault is locked. It renders above everything, and behind it
 * there is nothing to see: the data key is not in this process, so the screens
 * that would normally render memories have nothing to render.
 *
 * Two unlocks exist, and only one of them exists on any given device:
 *   · **biometric** — Android only. The prompt runs inside the keystore call, so
 *     a successful prompt and a successful unwrap are the same event;
 *   · **passphrase** — everywhere else. Verified against the real keyring: a
 *     wrong passphrase fails the GCM tag rather than a string comparison.
 *
 * There is deliberately no "cancel" that reveals the app. Dismissing the prompt
 * leaves the lock exactly where it was.
 */

import { useEffect, useState } from 'react';
import { Fingerprint, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { Button } from './ui';
import { useApp } from '../store/AppContext';
import {
  biometricStatus,
  lockDecision,
  markActivity,
  onVaultChange,
  unlockVaultWithBiometric,
  unlockVaultWithPassphrase,
  vaultStatus,
} from '../services/security';
import type { BiometricCapability } from '../services/security';

export function LockScreen() {
  const { refresh, toast, resumeAfterUnlock } = useApp();
  const [status, setStatus] = useState(() => vaultStatus());
  const [biometrics, setBiometrics] = useState<BiometricCapability | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => onVaultChange(setStatus), []);
  useEffect(() => {
    void biometricStatus().then(setBiometrics);
  }, []);

  const decision = lockDecision();
  const isKeystore = status.mode === 'keystore';

  const afterUnlock = async () => {
    // The app deliberately read nothing while locked, so unlocking has to load
    // the session and the collections — otherwise the screens would stay empty.
    await resumeAfterUnlock().catch(() => refresh());
    markActivity();
    toast('Unlocked.', 'success');
  };

  const unlockBiometric = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await unlockVaultWithBiometric({ subtitle: 'Unlock LMRU' });
      if (result.ok) await afterUnlock();
      else if (result.code === 'cancelled') setError('Authentication cancelled. LMRU stays locked.');
      else setError(result.message);
    } finally {
      setBusy(false);
    }
  };

  const unlockPassphrase = async () => {
    if (!passphrase) {
      setError('Enter the vault passphrase.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await unlockVaultWithPassphrase(passphrase);
      setPassphrase('');
      await afterUnlock();
    } catch {
      setError('That passphrase did not open the vault.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="lock-shell" role="dialog" aria-modal="true" aria-label="LMRU is locked" data-testid="lock-screen">
      <div className="lock-card">
        <div className="lock-icon">
          <Lock size={30} />
        </div>
        <h1 className="lock-title">LMRU is locked</h1>
        <p className="lock-copy">
          {decision.reason === 'background'
            ? 'You left the app, so the key was dropped.'
            : decision.reason === 'timeout'
              ? 'LMRU locked itself after a period of inactivity.'
              : decision.reason === 'fresh-start'
                ? 'The app started locked, as it does every time it opens.'
                : 'Your memories are encrypted and unreadable until you unlock.'}
        </p>

        <div className="lock-actions">
          {isKeystore ? (
            <>
              <Button onClick={unlockBiometric} disabled={busy} data-testid="lock-biometric">
                <Fingerprint size={16} /> {busy ? 'Waiting…' : 'Unlock with biometrics'}
              </Button>
              <p className="lock-note">
                {biometrics?.status === 'none-enrolled'
                  ? 'No fingerprint or face is enrolled. Add one in Android settings, or use the device PIN when the prompt offers it.'
                  : biometrics?.status === 'no-hardware'
                    ? 'This device has no biometric sensor. The prompt falls back to your device PIN or pattern.'
                    : 'Android’s own prompt. The key is only released after it succeeds.'}
              </p>
            </>
          ) : (
            <>
              <input
                className="input"
                type="password"
                value={passphrase}
                autoFocus
                aria-label="Vault passphrase"
                placeholder="Vault passphrase"
                onChange={(event) => setPassphrase(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void unlockPassphrase();
                }}
                data-testid="lock-passphrase"
              />
              <Button onClick={unlockPassphrase} disabled={busy} data-testid="lock-unlock">
                <KeyRound size={16} /> {busy ? 'Checking…' : 'Unlock'}
              </Button>
            </>
          )}
        </div>

        {error && (
          <p className="error-text" data-testid="lock-error">
            {error}
          </p>
        )}

        <p className="lock-note">
          {isKeystore
            ? 'The data key lives in the Android Keystore and cannot leave it. Nothing is decrypted until it is unwrapped.'
            : 'Your passphrase is never stored. It is checked by trying to open the vault key with it — a wrong one simply fails.'}
        </p>
        <p className="lock-note">
          <ShieldCheck size={12} /> AES-256-GCM · {status.kid ? `key ${status.kid.slice(0, 14)}…` : 'no key'}
        </p>
      </div>
    </div>
  );
}
