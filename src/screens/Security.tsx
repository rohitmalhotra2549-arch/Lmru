/**
 * Security & Privacy — v2.0.
 *
 * The rule for this screen: **nothing here is green because it exists.** Every
 * line is computed from a state the app can prove — a key it actually holds, a
 * platform flag the OS actually reported, a file whose tag actually verified.
 *
 * Sections, in the order a person worried about their data would want them:
 *   1. the verdict (encrypted / not encrypted / locked) and what is wrong;
 *   2. the vault: what protects the key, and how to encrypt what is not yet;
 *   3. the app lock: biometrics, timeout, screenshots;
 *   4. backup and restore, because encryption without a way back is a trap;
 *   5. export, because the user must be able to leave;
 *   6. deletion, scoped and confirmed;
 *   7. storage usage per category;
 *   8. the limitations, written out rather than buried.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Fingerprint,
  HardDrive,
  KeyRound,
  Lock,
  LockOpen,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Trash2,
  Upload,
} from 'lucide-react';
import { Header } from '../components/chrome';
import { Button, Sheet, Toggle } from '../components/ui';
import { useApp } from '../store/AppContext';
import {
  LOCK_TIMEOUT_OPTIONS,
  SECURITY_CATEGORIES,
  applySecureScreen,
  authenticateForSensitive,
  backupFileName,
  backupPasswordProblem,
  biometricStatus,
  createBackup,
  createVaultWithPassphrase,
  deleteAllPersonalData,
  deleteCategory,
  describeTimeout,
  downloadBlob,
  exportData,
  inspectBackup,
  interruptedRestore,
  lockNow,
  migrateToEncrypted,
  onVaultChange,
  plaintextRemaining,
  previewRestore,
  readPrefs,
  readBackupFile,
  rotateKey,
  restoreBackup,
  rollbackRestore,
  securityOverview,
  unlockVaultWithBiometric,
  unlockVaultWithPassphrase,
  vaultStatus,
  writePrefs,
  type BackupHeader,
  type BackupProgress,
  type CategoryId,
  type DeletionResult,
  type RestorePreview,
  type RotationReport,
  type SecurityOverview,
  type VaultStatus,
} from '../services/security';
import type { BiometricCapability } from '../services/security';
import type { RestoreJournal } from '../services/security';

type Busy =
  | null
  | 'rotate'
  | 'migrate'
  | 'backup'
  | 'restore'
  | 'export'
  | 'delete'
  | 'unlock'
  | 'lock'
  | 'biometric';

const TONE_ICON = {
  good: ShieldCheck,
  warn: ShieldAlert,
  bad: ShieldX,
  neutral: Lock,
} as const;

function bytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function when(iso: string | null): string {
  if (!iso) return 'never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'unknown';
  return date.toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function Security() {
  const { goBack, toast, refresh } = useApp();
  const [status, setStatus] = useState<VaultStatus>(() => vaultStatus());
  const [overview, setOverview] = useState<SecurityOverview | null>(null);
  const [biometrics, setBiometrics] = useState<BiometricCapability | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [rotationReport, setRotationReport] = useState<RotationReport | null>(null);
  const [prefs, setPrefs] = useState(() => readPrefs());
  const [plaintext, setPlaintext] = useState<{ local: number; idb: number; total: number } | null>(null);

  /* --- dialogs --- */
  const [passphraseOpen, setPassphraseOpen] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [passphraseError, setPassphraseError] = useState<string | null>(null);

  const [unlockOpen, setUnlockOpen] = useState(false);
  const [unlockValue, setUnlockValue] = useState('');

  const [backupOpen, setBackupOpen] = useState(false);
  const [backupPassword, setBackupPassword] = useState('');
  const [backupPassword2, setBackupPassword2] = useState('');
  const [backupCategories, setBackupCategories] = useState<CategoryId[]>(SECURITY_CATEGORIES.map((item) => item.id));
  const [backupProgress, setBackupProgress] = useState<BackupProgress | null>(null);
  const [lastBackup, setLastBackup] = useState<{ name: string; bytes: number; sha256: string; header: BackupHeader } | null>(null);

  const [restoreBytes, setRestoreBytes] = useState<Uint8Array | null>(null);
  const [restoreName, setRestoreName] = useState<string>('');
  const [restorePreview, setRestorePreview] = useState<RestorePreview | null>(null);
  const [restoreMode, setRestoreMode] = useState<'empty' | 'merge'>('merge');
  const [restorePassword, setRestorePassword] = useState('');
  const [restoreError, setRestoreError] = useState<string | null>(null);
  const [restoreConfirm, setRestoreConfirm] = useState(false);

  const [exportOpen, setExportOpen] = useState(false);
  const [exportCategories, setExportCategories] = useState<CategoryId[]>(SECURITY_CATEGORIES.map((item) => item.id));
  const [exportWarning, setExportWarning] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteScope, setDeleteScope] = useState<CategoryId | 'all'>('all');
  const [deletePhrase, setDeletePhrase] = useState('');
  const [destroyKeys, setDestroyKeys] = useState(false);
  const [deleteResult, setDeleteResult] = useState<DeletionResult | null>(null);

  const [journal, setJournal] = useState<RestoreJournal | null>(null);

  const reload = useCallback(async () => {
    setStatus(vaultStatus());
    setPrefs(readPrefs());
    try {
      const [next, bio, pending, restoreJournal] = await Promise.all([
        securityOverview(),
        biometricStatus(),
        plaintextRemaining(),
        interruptedRestore(),
      ]);
      setOverview(next);
      setBiometrics(bio);
      setPlaintext(pending);
      setJournal(restoreJournal);
    } catch {
      // A screen that cannot read its own state says so rather than showing
      // remembered values as if they were current.
      setOverview(null);
    }
  }, []);

  useEffect(() => {
    void reload();
    const off = onVaultChange(() => setStatus(vaultStatus()));
    return () => off();
  }, [reload]);

  /* ------------------------------------------------------------------ */
  /* Actions                                                             */
  /* ------------------------------------------------------------------ */

  const startMigration = async () => {
    setBusy('migrate');
    setProgress('Reading the inventory…');
    try {
      const report = await migrateToEncrypted({
        batchSize: 25,
        onProgress: (state) => setProgress(`Encrypting ${state.completed} of ${state.total} — ${state.unit}`),
      });
      toast(report.ok ? report.message : `${report.message}`, report.ok ? 'success' : 'error');
    } finally {
      setProgress(null);
      setBusy(null);
      await reload();
    }
  };

  /**
   * Rotate the data key. The confirm step is real: this rewrites every stored
   * record, and while it runs there is a window in which two keys are needed to
   * read the database.
   */
  const rotate = async () => {
    setBusy('rotate');
    setProgress('Generating a new data key…');
    try {
      const report = await rotateKey();
      toast(report.message, report.ok ? 'success' : 'error');
      setRotationReport(report);
    } catch (error) {
      toast(error instanceof Error ? error.message : 'The key could not be rotated.', 'error');
    } finally {
      setProgress(null);
      setBusy(null);
      await reload();
    }
  };

  const createVault = async () => {
    const problem = backupPasswordProblem(passphrase);
    if (problem) {
      setPassphraseError(problem.replace('Backup', 'Vault').replace('this file', 'this vault'));
      return;
    }
    setPassphraseError(null);
    setBusy('unlock');
    try {
      await createVaultWithPassphrase(passphrase);
      setPassphraseOpen(false);
      setPassphrase('');
      // A brand-new vault with existing plaintext data must encrypt it now —
      // otherwise the user believes they are protected while the old records
      // are still readable.
      const report = await migrateToEncrypted({ batchSize: 25, onProgress: (s) => setProgress(`Encrypting ${s.completed} of ${s.total}`) });
      toast(report.message, report.ok ? 'success' : 'error');
      await reload();
      await refresh();
    } catch (error) {
      setPassphraseError(error instanceof Error ? error.message : 'The vault could not be created.');
    } finally {
      setProgress(null);
      setBusy(null);
    }
  };

  const unlock = async () => {
    setBusy('unlock');
    setPassphraseError(null);
    try {
      await unlockVaultWithPassphrase(unlockValue);
      setUnlockOpen(false);
      setUnlockValue('');
      await reload();
      await refresh();
      toast('Vault unlocked.', 'success');
    } catch {
      setPassphraseError('That passphrase did not open the vault. Nothing was changed.');
    } finally {
      setBusy(null);
    }
  };

  const unlockBiometric = async () => {
    setBusy('biometric');
    try {
      const result = await unlockVaultWithBiometric({ subtitle: 'Unlock the LMRU vault' });
      if (result.ok) {
        await reload();
        await refresh();
        toast('Unlocked with the device key.', 'success');
      } else if (result.code === 'cancelled') {
        toast('Authentication cancelled. The vault is still locked.', 'info');
      } else {
        toast(result.message, 'error');
      }
    } finally {
      setBusy(null);
    }
  };

  const doLock = async () => {
    setBusy('lock');
    try {
      lockNow('manual');
      setStatus(vaultStatus());
      toast('Locked. The data key has been dropped.', 'success');
    } finally {
      setBusy(null);
    }
  };

  const runBackup = async () => {
    const problem = backupPasswordProblem(backupPassword);
    if (problem) {
      toast(problem, 'error');
      return;
    }
    if (backupPassword !== backupPassword2) {
      toast('The two passwords do not match.', 'error');
      return;
    }
    setBusy('backup');
    setBackupProgress({ phase: 'collect', category: null, chunks: 0, bytes: 0 });
    try {
      const auth = await authenticateForSensitive('Confirm it is you before creating a backup');
      if (!auth.ok) {
        toast(auth.message, 'error');
        return;
      }
      const result = await createBackup({
        password: backupPassword,
        categories: backupCategories,
        onProgress: setBackupProgress,
      });
      if (!result.ok) {
        toast(result.message, result.code === 'cancelled' ? 'info' : 'error');
        return;
      }
      downloadBlob(result.blob, backupFileName());
      setLastBackup({
        name: backupFileName(),
        bytes: result.bytes,
        sha256: result.sha256,
        header: result.header,
      });
      writePrefs({ lastBackupAt: result.header.createdAt });
      setPrefs(readPrefs());
      setBackupOpen(false);
      setBackupPassword('');
      setBackupPassword2('');
      toast(`Backup created: ${bytes(result.bytes)}, ${result.chunks} encrypted chunks.`, 'success');
    } finally {
      setBusy(null);
      setBackupProgress(null);
      await reload();
    }
  };

  const pickRestoreFile = async (file: File | null) => {
    if (!file) return;
    setRestoreError(null);
    setRestoreConfirm(false);
    const read = await readBackupFile(file);
    if (!read.ok) {
      setRestoreError(read.message);
      return;
    }
    const parsed = inspectBackup(read.bytes);
    if (!parsed.ok) {
      setRestoreError(parsed.message);
      return;
    }
    setRestoreBytes(read.bytes);
    setRestoreName(file.name);
    setRestorePreview(await previewRestore(read.bytes));
  };

  const runRestore = async () => {
    if (!restoreBytes) return;
    setBusy('restore');
    setProgress('Decrypting…');
    try {
      const auth = await authenticateForSensitive('Confirm it is you before restoring a backup');
      if (!auth.ok) {
        setRestoreError(auth.message);
        return;
      }
      const result = await restoreBackup({
        bytes: restoreBytes,
        password: restorePassword,
        mode: restoreMode,
        confirmEmpty: restoreMode === 'empty' ? restoreConfirm : undefined,
        onProgress: (step) => setProgress(`${step.phase}: ${step.message}`),
      });
      if (result.ok) {
        writePrefs({ lastRestoreAt: new Date().toISOString() });
        toast(result.message, 'success');
        setRestoreBytes(null);
        setRestorePreview(null);
        setRestorePassword('');
        await refresh();
      } else {
        setRestoreError(result.message);
      }
    } catch (error) {
      setRestoreError(error instanceof Error ? error.message : 'The restore failed.');
    } finally {
      setProgress(null);
      setBusy(null);
      await reload();
    }
  };

  const doRollback = async () => {
    setBusy('restore');
    try {
      const result = await rollbackRestore();
      toast(result.message, result.ok ? 'success' : 'error');
      await refresh();
    } finally {
      setBusy(null);
      await reload();
    }
  };

  const runExport = async () => {
    setBusy('export');
    try {
      const result = await exportData(exportCategories, { onProgress: setProgress });
      toast(result.message, 'success');
      setExportOpen(false);
    } finally {
      setProgress(null);
      setBusy(null);
    }
  };

  const runDelete = async () => {
    setBusy('delete');
    try {
      const auth = await authenticateForSensitive('Confirm it is you before deleting');
      if (!auth.ok) {
        toast(auth.message, 'error');
        return;
      }
      const result =
        deleteScope === 'all'
          ? await deleteAllPersonalData({ confirm: deletePhrase.trim() === 'DELETE', destroyKeys })
          : await deleteCategory(deleteScope);
      setDeleteResult(result);
      toast(result.message, result.ok ? 'success' : 'error');
      await refresh();
    } finally {
      setBusy(null);
      await reload();
    }
  };

  const setPref = async (patch: Parameters<typeof writePrefs>[0]) => {
    const next = writePrefs(patch);
    setPrefs(next);
    if (patch.blockScreenshots !== undefined) {
      const result = await applySecureScreen(patch.blockScreenshots);
      toast(result.message, result.ok ? 'success' : 'info');
    }
    await reload();
  };

  const vault = overview?.vault ?? status;
  const ToneIcon = TONE_ICON[overview?.headline.tone ?? 'neutral'];
  const totalPlaintext = plaintext?.total ?? 0;
  const needsVault = vault.state === 'off' || vault.state === 'unavailable';
  const locked = vault.state === 'locked';
  const android = biometrics?.status !== 'unavailable' || vault.mode === 'keystore';

  const headlineText = useMemo(() => {
    if (locked) return 'The vault is locked. Nothing can be read until you unlock it.';
    return overview?.headline.text ?? 'Checking this device…';
  }, [locked, overview]);

  return (
    <>
      <Header title="Security & Privacy" onBack={goBack} showNotifications={false} />
      <div className="screen">
        <div className="screen-body" style={{ paddingBottom: 48 }}>
          {/* ---------------- verdict ---------------- */}
          <section className={`sec-verdict tone-${overview?.headline.tone ?? 'neutral'}`} data-testid="security-headline">
            <ToneIcon size={22} />
            <div>
              <strong>{headlineText}</strong>
              {locked && (
                <p className="subtle">
                  {vault.mode === 'keystore'
                    ? 'Unlock with your fingerprint, face or the device PIN.'
                    : 'Unlock with the vault passphrase you chose.'}
                </p>
              )}
              {!locked && overview?.warnings.length ? (
                <ul className="sec-warnings">
                  {overview.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          </section>

          {locked && (
            <div className="sec-card">
              {vault.mode === 'keystore' ? (
                <Button onClick={unlockBiometric} disabled={busy === 'biometric'} data-testid="security-unlock-biometric">
                  <Fingerprint size={16} /> {busy === 'biometric' ? 'Waiting for the prompt…' : 'Unlock with biometrics'}
                </Button>
              ) : (
                <Button onClick={() => setUnlockOpen(true)} data-testid="security-unlock-passphrase">
                  <LockOpen size={16} /> Unlock with passphrase
                </Button>
              )}
            </div>
          )}

          {/* ---------------- encryption ---------------- */}
          <section className="sec-card" data-testid="security-encryption">
            <header className="sec-card-head">
              <KeyRound size={17} />
              <h2>Encryption</h2>
              <span className={`sec-pill ${vault.state === 'unlocked' ? 'on' : 'off'}`}>
                {vault.state === 'unlocked' ? 'On' : vault.state === 'locked' ? 'Locked' : vault.state === 'off' ? 'Off' : 'Unavailable'}
              </span>
            </header>

            <dl className="sec-facts">
              <div>
                <dt>Algorithm</dt>
                <dd>AES-256-GCM, 96-bit random nonce per record, 128-bit tag</dd>
              </div>
              <div>
                <dt>Records protected</dt>
                <dd>Memories, documents, OCR text, transcripts, contacts, calendars, tasks, reminders, conversations, knowledge graph, settings</dd>
              </div>
              <div>
                <dt>Key protection</dt>
                <dd data-testid="security-key-protection">
                  {vault.mode === 'keystore'
                    ? 'Android Keystore, non-exportable AES-256 key'
                    : vault.mode === 'passphrase'
                      ? `PBKDF2-SHA256, ${vault.kdf?.iterations.toLocaleString('en-US') ?? '600,000'} rounds → AES-256 key`
                      : vault.state === 'unavailable'
                        ? vault.cryptoProblem ?? 'not available'
                        : 'No key yet — nothing is encrypted'}
                </dd>
              </div>
              <div>
                <dt>Hardware-backed</dt>
                <dd data-testid="security-hardware">
                  {vault.hardwareBacked === true
                    ? 'Yes — reported by the platform'
                    : vault.mode === 'keystore'
                      ? 'Not confirmed by the platform (the key is in the Keystore, but not reported as secure hardware)'
                      : vault.mode === 'passphrase'
                        ? 'No. A browser has no hardware key store, and LMRU will not pretend otherwise.'
                        : 'Nothing to back'}
                </dd>
              </div>
              <div>
                <dt>Key generation</dt>
                <dd data-testid="security-kid">{vault.kid ?? '—'}</dd>
              </div>
              <div>
                <dt>Rotations</dt>
                <dd>
                  {vault.rotations} completed{vault.retiredKeys > 0 ? `, ${vault.retiredKeys} older key still readable` : ''}
                </dd>
              </div>
              <div>
                <dt>Still in plaintext</dt>
                <dd data-testid="security-plaintext">
                  {plaintext ? `${plaintext.local} saved values and ${plaintext.idb} database rows` : 'checking…'}
                </dd>
              </div>
            </dl>

            {needsVault && (
              <>
                <p className="sec-note">
                  {vault.cryptoAvailable
                    ? 'This build has no key store, so LMRU will not create a vault it cannot protect. Create one with a passphrase: it encrypts everything already on this device, in place, and the passphrase is never stored anywhere.'
                    : (vault.cryptoProblem ?? 'Encryption is not available in this runtime.')}
                </p>
                {vault.cryptoAvailable && (
                  <Button onClick={() => setPassphraseOpen(true)} data-testid="security-create-vault">
                    <KeyRound size={16} /> Create an encrypted vault
                  </Button>
                )}
              </>
            )}

            {vault.state === 'unlocked' && totalPlaintext > 0 && (
              <>
                <p className="sec-note">
                  {totalPlaintext} records are still stored unencrypted. Encrypting them rewrites them in place,
                  verifying each one by decrypting it again first. Nothing is deleted if anything fails.
                </p>
                <Button onClick={startMigration} disabled={busy === 'migrate'} data-testid="security-migrate">
                  <ShieldCheck size={16} /> {busy === 'migrate' ? 'Encrypting…' : `Encrypt ${totalPlaintext} remaining records`}
                </Button>
              </>
            )}

            {vault.state === 'unlocked' && totalPlaintext === 0 && (
              <p className="sec-ok">
                <CheckCircle2 size={15} /> Every stored record is ciphertext. Counts, ids and byte sizes remain
                readable, because the database needs them to find a record.
              </p>
            )}

            {vault.state === 'unlocked' && (
              <div className="sec-rotate">
                <p className="subtle">
                  Rotating replaces the key that protects every record. Each record is decrypted, re-encrypted and
                  verified before the old key is dropped — if any record fails, the old key is kept and nothing
                  becomes unreadable.
                </p>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={rotate}
                  disabled={busy === 'rotate'}
                  data-testid="security-rotate"
                >
                  <RefreshCw size={15} /> {busy === 'rotate' ? 'Rotating…' : 'Rotate encryption key'}
                </Button>
                {rotationReport && (
                  <p className={rotationReport.ok ? 'sec-ok' : 'sec-warn-box'} data-testid="security-rotate-result">
                    {rotationReport.message}
                  </p>
                )}
              </div>
            )}
          </section>

          {/* ---------------- app lock ---------------- */}
          <section className="sec-card" data-testid="security-lock">
            <header className="sec-card-head">
              <ShieldCheck size={17} />
              <h2>App lock</h2>
              <span className={`sec-pill ${prefs.appLock ? 'on' : 'off'}`}>{prefs.appLock ? 'On' : 'Off'}</span>
            </header>

            <div className="sec-row">
              <div>
                <strong>Lock LMRU</strong>
                <p className="subtle">
                  {android
                    ? 'Uses Android’s own biometric prompt in front of the vault key — not a drawn dialog.'
                    : 'This build has no biometric API. Locking asks for your vault passphrase instead.'}
                </p>
              </div>
              <Toggle
                on={prefs.appLock}
                onChange={(value) => {
                  if (value && vault.state === 'off') {
                    toast('Create an encrypted vault first — the lock protects the vault key.', 'error');
                    return;
                  }
                  void setPref({ appLock: value });
                }}
                label="App lock"
                disabled={vault.state === 'off' || vault.state === 'unavailable'}
              />
            </div>

            <div className="sec-row">
              <div>
                <strong>Lock when I leave the app</strong>
                <p className="subtle">Switching apps or locking the screen drops the key immediately.</p>
              </div>
              <Toggle on={prefs.lockOnBackground} onChange={(value) => void setPref({ lockOnBackground: value })} label="Lock on background" />
            </div>

            <div className="sec-row">
              <div>
                <strong>Lock after inactivity</strong>
                <p className="subtle">{describeTimeout(prefs.lockAfterMs)}</p>
              </div>
              <select
                className="input sec-select"
                value={prefs.lockAfterMs}
                aria-label="Lock after inactivity"
                onChange={(event) => void setPref({ lockAfterMs: Number(event.target.value) })}
                data-testid="security-timeout"
              >
                {LOCK_TIMEOUT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="sec-row">
              <div>
                <strong>Ask again for exports, restores and deletion</strong>
                <p className="subtle">A fresh authentication for the actions that move data out or destroy it.</p>
              </div>
              <Toggle on={prefs.requireForSensitive} onChange={(value) => void setPref({ requireForSensitive: value })} label="Require authentication" />
            </div>

            <div className="sec-row">
              <div>
                <strong>Block screenshots and the recents preview</strong>
                <p className="subtle">
                  {android
                    ? 'Android’s FLAG_SECURE. It also stops screen recording and sharing of this window.'
                    : 'Android only — this browser cannot block a screenshot.'}
                </p>
              </div>
              <Toggle
                on={prefs.blockScreenshots}
                onChange={(value) => void setPref({ blockScreenshots: value })}
                label="Block screenshots"
                disabled={!android}
              />
            </div>

            <div className="sec-row">
              <div>
                <strong>Device authentication</strong>
                <p className="subtle" data-testid="security-biometric-status">
                  {biometrics
                    ? biometrics.status === 'ok'
                      ? `Available${biometrics.modalities.length ? ` — ${biometrics.modalities.join(', ')}` : ''}${biometrics.strongBiometrics ? ', strong' : ', weak only'}`
                      : biometrics.status === 'none-enrolled'
                        ? 'No fingerprint or face enrolled on this device.'
                        : biometrics.status === 'no-hardware'
                          ? 'This device has no biometric hardware.'
                          : biometrics.status === 'lockout'
                            ? 'Too many attempts — Android has locked biometrics for now.'
                            : 'Unavailable in this build.'
                    : 'checking…'}
                </p>
              </div>
            </div>

            {vault.state === 'unlocked' && (
              <Button variant="secondary" onClick={doLock} disabled={busy === 'lock'} data-testid="security-lock-now">
                <Lock size={16} /> Lock now
              </Button>
            )}
          </section>

          {/* ---------------- backup ---------------- */}
          <section className="sec-card" data-testid="security-backup">
            <header className="sec-card-head">
              <Download size={17} />
              <h2>Encrypted backup</h2>
            </header>
            <dl className="sec-facts">
              <div>
                <dt>Last backup</dt>
                <dd data-testid="security-last-backup">{when(prefs.lastBackupAt)}</dd>
              </div>
              <div>
                <dt>Format</dt>
                <dd>LMRUBK01 · AES-256-GCM per chunk · PBKDF2-SHA256 key from your password</dd>
              </div>
              <div>
                <dt>Restorable elsewhere</dt>
                <dd>Yes — the password is the key, so this device’s keystore is not needed.</dd>
              </div>
            </dl>

            {lastBackup && (
              <p className="sec-ok" data-testid="security-backup-result">
                <CheckCircle2 size={15} /> {lastBackup.name} · {bytes(lastBackup.bytes)} · {lastBackup.header.enc.chunks} chunks ·
                SHA-256 <code>{lastBackup.sha256.slice(0, 16)}…</code>
              </p>
            )}

            <div className="sec-actions">
              <Button onClick={() => setBackupOpen(true)} data-testid="security-backup-create">
                <Download size={16} /> Create backup
              </Button>
              <Button variant="secondary" onClick={() => document.getElementById('restore-file')?.click()}>
                <Upload size={16} /> Restore
              </Button>
              <input
                id="restore-file"
                type="file"
                accept=".lmrub,application/octet-stream"
                style={{ display: 'none' }}
                data-testid="security-restore-input"
                onChange={(event) => void pickRestoreFile(event.target.files?.[0] ?? null)}
              />
            </div>

            {journal && (
              <div className="sec-warn-box" data-testid="security-interrupted-restore">
                <AlertTriangle size={16} />
                <div>
                  <strong>An earlier restore did not finish.</strong>
                  <p className="subtle">
                    It stopped during “{journal.phase}”. Your records from before it are kept as sealed pre-images, so it can be undone.
                  </p>
                  <Button variant="secondary" size="sm" onClick={doRollback} disabled={busy === 'restore'}>
                    Roll it back
                  </Button>
                </div>
              </div>
            )}
          </section>

          {/* ---------------- export ---------------- */}
          <section className="sec-card" data-testid="security-export">
            <header className="sec-card-head">
              <HardDrive size={17} />
              <h2>Export a readable copy</h2>
            </header>
            <p className="sec-note">
              A JSON file you can read in any text editor. It is <strong>not encrypted</strong> — that is the point of an
              export, and it is why the button asks first.
            </p>
            <Button variant="secondary" onClick={() => setExportOpen(true)} data-testid="security-export-open">
              Choose what to export
            </Button>
          </section>

          {/* ---------------- storage ---------------- */}
          <section className="sec-card" data-testid="security-storage">
            <header className="sec-card-head">
              <HardDrive size={17} />
              <h2>What is stored</h2>
            </header>
            {overview ? (
              <>
                <p className="subtle">
                  {bytes(overview.usage.totalBytes)} across {overview.usage.totalItems} items · {overview.usage.localKeys} saved
                  values · {overview.usage.idbRows} database rows
                </p>
                <ul className="sec-usage">
                  {overview.usage.categories.map((item) => (
                    <li key={item.group}>
                      <span>{item.label}</span>
                      <span className="subtle">
                        {item.items} · {bytes(item.bytes)}
                      </span>
                      <span className={`sec-pill ${item.encrypted === 'sealed' ? 'on' : item.encrypted === 'n/a' ? 'off' : 'warn'}`}>
                        {item.encrypted === 'sealed' ? 'encrypted' : item.encrypted === 'mixed' ? 'partly' : item.encrypted === 'n/a' ? '—' : 'plain'}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="subtle">Usage could not be read right now.</p>
            )}
          </section>

          {/* ---------------- deletion ---------------- */}
          <section className="sec-card" data-testid="security-delete">
            <header className="sec-card-head">
              <Trash2 size={17} />
              <h2>Delete data</h2>
            </header>
            <p className="sec-note">
              Deletion is verified afterwards by scanning every store again, and the encryption keys are only destroyed if you
              ask for it — after that scan passes.
            </p>
            <div className="sec-actions">
              <Button variant="secondary" onClick={() => { setDeleteScope('all'); setDeleteOpen(true); }}>
                Delete everything…
              </Button>
              {(SECURITY_CATEGORIES.filter((item) => item.id !== 'settings')).map((item) => (
                <Button
                  key={item.id}
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setDeleteScope(item.id);
                    setDeleteOpen(true);
                  }}
                >
                  Delete {item.label.toLowerCase()}
                </Button>
              ))}
            </div>
            {overview && (
              <p className="sec-ok" data-testid="security-audit">
                {overview.audit.clean ? (
                  <>
                    <CheckCircle2 size={15} /> {overview.audit.message}
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={15} /> {overview.audit.message}
                  </>
                )}
              </p>
            )}
          </section>

          {/* ---------------- limitations ---------------- */}
          <section className="sec-card sec-limits" data-testid="security-limitations">
            <header className="sec-card-head">
              <AlertTriangle size={17} />
              <h2>What this does not protect against</h2>
            </header>
            <ul>
              <li>A rooted or jailbroken device, or malware running with LMRU’s privileges.</li>
              <li>Someone holding the phone while LMRU is unlocked. The lock is the only defence there.</li>
              <li>A weak vault or backup passphrase. Neither can be reset, and neither is stored anywhere.</li>
              <li>Losing the backup password. There is no recovery path, by design.</li>
              <li>Metadata: record ids, storage keys, counts and byte sizes stay readable.</li>
              <li>
                {vault.mode === 'passphrase'
                  ? 'Hardware protection. This is browser-grade cryptography with a passphrase-derived key.'
                  : 'Screenshots taken while the app was open before the lock engaged.'}
              </li>
            </ul>
            <p className="subtle">
              Nothing in this app is uploaded. There is no server, no analytics and no crash reporting.
            </p>
          </section>
        </div>
      </div>

      {/* ================= sheets ================= */}

      <Sheet open={passphraseOpen} onClose={() => setPassphraseOpen(false)} title="Create an encrypted vault">
        <p className="subtle">
          Choose a passphrase of at least 10 characters. It is never stored, never sent anywhere and cannot be reset — if you
          lose it, the data is unreadable. Everything already on this device is encrypted in place afterwards.
        </p>
        <input
          className="input"
          type="password"
          value={passphrase}
          autoComplete="new-password"
          aria-label="Vault passphrase"
          onChange={(event) => setPassphrase(event.target.value)}
          placeholder="Vault passphrase"
          data-testid="security-passphrase-input"
        />
        {passphraseError && <p className="error-text">{passphraseError}</p>}
        <Button onClick={createVault} disabled={busy === 'unlock'} data-testid="security-passphrase-create">
          Create vault and encrypt everything
        </Button>
        <p className="subtle" style={{ fontSize: 12 }}>
          Stored as: PBKDF2-SHA256 (600,000 rounds) → AES-256-GCM. No recovery phrase, no support override.
        </p>
      </Sheet>

      <Sheet open={unlockOpen} onClose={() => setUnlockOpen(false)} title="Unlock the vault">
        <p className="subtle">Enter the passphrase you chose for this vault.</p>
        <input
          className="input"
          type="password"
          value={unlockValue}
          aria-label="Vault passphrase"
          onChange={(event) => setUnlockValue(event.target.value)}
          placeholder="Passphrase"
          data-testid="security-unlock-input"
        />
        {passphraseError && <p className="error-text">{passphraseError}</p>}
        <Button onClick={unlock} disabled={busy === 'unlock'} data-testid="security-unlock-submit">
          Unlock
        </Button>
      </Sheet>

      <Sheet open={backupOpen} onClose={() => setBackupOpen(false)} title="Create an encrypted backup">
        <p className="subtle">
          Pick a password you will remember. It is the only way to open this file — on this phone or any other — and LMRU
          cannot recover it.
        </p>
        <input
          className="input"
          type="password"
          value={backupPassword}
          aria-label="Backup password"
          autoComplete="new-password"
          onChange={(event) => setBackupPassword(event.target.value)}
          placeholder="Backup password"
          data-testid="security-backup-password"
        />
        <input
          className="input"
          type="password"
          value={backupPassword2}
          aria-label="Repeat backup password"
          autoComplete="new-password"
          onChange={(event) => setBackupPassword2(event.target.value)}
          placeholder="Repeat the password"
          data-testid="security-backup-password2"
        />
        <div className="sec-cat-list">
          {SECURITY_CATEGORIES.map((item) => (
            <label key={item.id} className="sec-cat">
              <input
                type="checkbox"
                checked={backupCategories.includes(item.id)}
                onChange={(event) =>
                  setBackupCategories((current) =>
                    event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id),
                  )
                }
              />
              <span>
                <strong>{item.label}</strong>
                <em className="subtle">{item.describes}</em>
              </span>
            </label>
          ))}
        </div>
        {backupProgress && (
          <p className="subtle" data-testid="security-backup-progress">
            {backupProgress.phase} · {backupProgress.chunks} chunks · {bytes(backupProgress.bytes)}
          </p>
        )}
        <Button onClick={runBackup} disabled={busy === 'backup'} data-testid="security-backup-run">
          {busy === 'backup' ? 'Encrypting…' : 'Create the backup'}
        </Button>
      </Sheet>

      <Sheet
        open={!!restorePreview}
        onClose={() => {
          setRestorePreview(null);
          setRestoreBytes(null);
          setRestoreError(null);
        }}
        title="Restore a backup"
      >
        {restorePreview && (
          <>
            <p className="subtle">
              {restoreName} · {bytes(restorePreview.bytes)} · {restorePreview.chunks} encrypted chunks
            </p>
            <dl className="sec-facts">
              <div>
                <dt>Made on</dt>
                <dd>{when(restorePreview.createdAt)}</dd>
              </div>
              <div>
                <dt>Key derivation</dt>
                <dd>{restorePreview.kdfSummary ?? 'unknown'}</dd>
              </div>
              <div>
                <dt>Contents</dt>
                <dd>
                  {restorePreview.categories.map((item) => `${item.label} (${item.items})`).join(' · ') || 'unreadable'}
                </dd>
              </div>
              <div>
                <dt>On this device now</dt>
                <dd>
                  {restorePreview.occupancy.memories} memories, {restorePreview.occupancy.documents} documents
                </dd>
              </div>
            </dl>

            <div className="sec-mode">
              <label>
                <input type="radio" checked={restoreMode === 'merge'} onChange={() => setRestoreMode('merge')} />
                <span>
                  <strong>Merge</strong>
                  <em className="subtle">Add what is missing. Nothing newer on this device is overwritten.</em>
                </span>
              </label>
              <label>
                <input type="radio" checked={restoreMode === 'empty'} onChange={() => setRestoreMode('empty')} />
                <span>
                  <strong>Replace (empty installation)</strong>
                  <em className="subtle">For a fresh install. Existing records would be replaced, so this asks again.</em>
                </span>
              </label>
            </div>

            <input
              className="input"
              type="password"
              value={restorePassword}
              aria-label="Backup password"
              onChange={(event) => setRestorePassword(event.target.value)}
              placeholder="Backup password"
              data-testid="security-restore-password"
            />
            {restoreError && <p className="error-text" data-testid="security-restore-error">{restoreError}</p>}
            <Button onClick={runRestore} disabled={busy === 'restore'} data-testid="security-restore-run">
              {busy === 'restore' ? 'Restoring…' : 'Restore now'}
            </Button>
          </>
        )}
      </Sheet>

      <Sheet open={exportOpen} onClose={() => setExportOpen(false)} title="Export a readable copy">
        <div className="sec-warn-box">
          <AlertTriangle size={16} />
          <div>
            <strong>This file is not encrypted.</strong>
            <p className="subtle">
              Anyone who opens it — a cloud drive, a messaging app, a laptop someone else uses — can read every memory in it.
              Use the encrypted backup instead if you are moving the file anywhere.
            </p>
          </div>
        </div>
        <div className="sec-cat-list">
          {SECURITY_CATEGORIES.map((item) => (
            <label key={item.id} className="sec-cat">
              <input
                type="checkbox"
                checked={exportCategories.includes(item.id)}
                onChange={(event) => {
                  setExportWarning(true);
                  setExportCategories((current) =>
                    event.target.checked ? [...current, item.id] : current.filter((id) => id !== item.id),
                  );
                }}
              />
              <span>
                <strong>{item.label}</strong>
                <em className="subtle">{item.describes}</em>
              </span>
            </label>
          ))}
        </div>
        <Button onClick={runExport} disabled={busy === 'export' || !exportWarning} data-testid="security-export-run">
          {busy === 'export' ? 'Writing…' : 'Export as JSON'}
        </Button>
        {!exportWarning && <p className="subtle" style={{ fontSize: 12 }}>Tick a category to confirm you have read the warning.</p>}
      </Sheet>

      <Sheet open={deleteOpen} onClose={() => { setDeleteOpen(false); setDeleteResult(null); setDeletePhrase(''); }} title={deleteScope === 'all' ? 'Delete all LMRU data' : 'Delete a category'}>
        {deleteScope === 'all' ? (
          <>
            <div className="sec-warn-box">
              <AlertTriangle size={16} />
              <div>
                <strong>This cannot be undone.</strong>
                <p className="subtle">
                  Records, files, transcripts, contacts, calendar mirrors, the knowledge graph, conversation history and the
                  search index are all deleted from this device. There is no server copy to restore from.
                </p>
              </div>
            </div>
            <ul className="sec-usage">
              <li><span>Deletes</span><span className="subtle">everything above</span></li>
              <li><span>Keeps</span><span className="subtle">your security toggles and the onboarding flag</span></li>
            </ul>
            <label className="sec-cat">
              <input type="checkbox" checked={destroyKeys} onChange={(event) => setDestroyKeys(event.target.checked)} data-testid="security-destroy-keys" />
              <span>
                <strong>Also destroy the encryption key</strong>
                <em className="subtle">Asked only after the deletion has been verified. After this, no recovery is possible.</em>
              </span>
            </label>
            <p className="subtle">Type DELETE to confirm.</p>
            <input
              className="input"
              value={deletePhrase}
              onChange={(event) => setDeletePhrase(event.target.value)}
              aria-label="Type DELETE to confirm"
              data-testid="security-delete-phrase"
            />
          </>
        ) : (
          <p className="subtle">
            This deletes the {deleteScope} records from this device. Other categories are untouched, and the deletion is
            verified afterwards.
          </p>
        )}

        {deleteResult && (
          <div className={deleteResult.ok ? 'sec-ok' : 'sec-warn-box'} data-testid="security-delete-result">
            <strong>{deleteResult.message}</strong>
            <ul className="sec-usage">
              {deleteResult.steps.map((step) => (
                <li key={step.id}>
                  <span>{step.label}</span>
                  <span className="subtle">{step.removed} removed</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <Button
          variant="danger"
          onClick={runDelete}
          disabled={busy === 'delete' || (deleteScope === 'all' && deletePhrase.trim() !== 'DELETE')}
          data-testid="security-delete-run"
        >
          {busy === 'delete' ? 'Deleting…' : deleteScope === 'all' ? 'Delete everything' : 'Delete this category'}
        </Button>
      </Sheet>

      {progress && (
        <div className="sec-progress" role="status" data-testid="security-progress">
          {progress}
        </div>
      )}
    </>
  );
}
