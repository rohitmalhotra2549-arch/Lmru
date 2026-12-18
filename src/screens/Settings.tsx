import { useEffect, useRef, useState } from 'react';
import {
  BrainCircuit,
  ChevronRight,
  Database,
  Download,
  FileText,
  FlaskConical,
  Mic,
  HardDrive,
  Plug,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { storageKey, storagePrefix } from '../services/local/storage';
import { services } from '../services';
import { Header } from '../components/chrome';
import { Button, DemoNotice, Sheet, Toggle } from '../components/ui';
import type { BackupValidation, IntegrationStatus, StorageHealth } from '../types';
import { formatBytes } from '../lib/image';

const PREF_KEY = 'settings';

interface Prefs {
  notifications: boolean;
  reminderSounds: boolean;
  dailyDigest: boolean;
  biometricLock: boolean;
}

const DEFAULT_PREFS: Prefs = {
  notifications: true,
  reminderSounds: true,
  dailyDigest: false,
  biometricLock: false,
};

function loadPrefs(): Prefs {
  try {
    const raw = window.localStorage.getItem(storageKey(PREF_KEY));
    return raw ? { ...DEFAULT_PREFS, ...JSON.parse(raw) } : DEFAULT_PREFS;
  } catch {
    return DEFAULT_PREFS;
  }
}

const ICONS: Record<string, React.ReactNode> = {
  'supabase-auth': <Database size={17} color="var(--blue)" />,
  'supabase-db': <Database size={17} color="var(--blue)" />,
  'ai-retrieval': <Sparkles size={17} color="var(--violet)" />,
  native: <Smartphone size={17} color="var(--blue)" />,
  'external-api': <Plug size={17} color="var(--blue)" />,
};

export default function Settings() {
  const {
    toast,
    signOut,
    goBack,
    refresh,
    openSources,
    openIntelligence,
    openAi,
    openNativeStatus,
    openDataHealth,
    openDocuments,
    openAudio,
    navigate,
  } = useApp();
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  const [statuses, setStatuses] = useState<IntegrationStatus[]>([]);
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [health, setHealth] = useState<StorageHealth | null>(null);
  const [report, setReport] = useState<{ ok: boolean; lines: string[] } | null>(null);
  const [pendingImport, setPendingImport] = useState<{
    raw: unknown;
    validation: BackupValidation;
  } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    // Each panel fails independently: a refused storage probe must not leave
    // the integration list or the demo state permanently blank.
    services.backup
      .health()
      .then((next) => alive && setHealth(next))
      .catch(() => alive && setHealth(null));
    services.integrations
      .listStatuses()
      .then((next) => alive && setStatuses(next))
      .catch(() => alive && setStatuses([]));
    return () => {
      alive = false;
    };
  }, []);

  const setPref = (key: keyof Prefs, value: boolean) => {
    const next = { ...prefs, [key]: value };
    setPrefs(next);
    window.localStorage.setItem(storageKey(PREF_KEY), JSON.stringify(next));
    if (value) toast('Preference saved on this device (demo).', 'info');
  };

  /* ---------------- v1.3: backup, restore & storage health ---------------- */

  const exportBackup = async () => {
    const bundle = await services.backup.exportAll();
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = `lmru-backup-${stamp}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    const memories = bundle.counts.memories ?? 0;
    setReport({
      ok: true,
      lines: [
        `Backup downloaded: ${memories} memorie${memories === 1 ? 'y' : 's'}, ${bundle.counts.reminders ?? 0} reminders, ${bundle.counts.tasks ?? 0} tasks.`,
        'The file stays on your device — nothing was uploaded.',
      ],
    });
    setHealth(await services.backup.health());
  };

  const pickFile = () => fileRef.current?.click();

  const readFile = async (file: File) => {
    try {
      const text = await file.text();
      const raw = JSON.parse(text) as unknown;
      const validation = services.backup.validate(raw);
      setPendingImport(validation.ok ? { raw, validation } : null);
      setReport({
        ok: validation.ok,
        lines: [
          ...validation.errors,
          ...validation.warnings,
          ...(validation.ok
            ? [
                `Ready to import ${Object.entries(validation.counts)
                  .map(([key, count]) => `${count} ${key}`)
                  .join(', ')}.`,
              ]
            : []),
        ],
      });
    } catch {
      setPendingImport(null);
      setReport({
        ok: false,
        lines: ['That file is not valid JSON, so it cannot be imported. Nothing was changed.'],
      });
    }
  };

  const runImport = async (mode: 'merge' | 'replace') => {
    if (!pendingImport) return;
    const summary = await services.backup.importBackup(pendingImport.raw, mode);
    setReport({ ok: summary.ok, lines: [summary.message] });
    setPendingImport(null);
    setConfirmReplace(false);
    await refresh();
    toast(summary.ok ? 'Backup imported.' : 'Import failed — nothing was changed.', summary.ok ? 'success' : 'error');
    setHealth(await services.backup.health());
  };

  const resetLocalData = async () => {
    await services.auth.signOut();
    Object.keys(window.localStorage)
      .filter((k) => k.startsWith(storagePrefix()))
      .forEach((k) => window.localStorage.removeItem(k));
    setConfirmReset(false);
    toast('All local demo data cleared.');
    await signOut();
  };

  return (
    <div className="screen">
      <Header title="Settings" onBack={goBack} showNotifications={false} />
      <div className="screen-body">
        <p className="section-title">Notifications</p>
        <div className="list">
          <div className="list-item static">
            <span className="li-label">In-app notifications</span>
            <Toggle on={prefs.notifications} onChange={(v) => setPref('notifications', v)} label="In-app notifications" />
          </div>
          <div className="list-item static">
            <span className="li-label">Reminder sounds</span>
            <Toggle on={prefs.reminderSounds} onChange={(v) => setPref('reminderSounds', v)} label="Reminder sounds" />
          </div>
          <div className="list-item static">
            <span className="li-label">Daily digest</span>
            <Toggle on={prefs.dailyDigest} onChange={(v) => setPref('dailyDigest', v)} label="Daily digest" />
          </div>
        </div>
        <p className="subtle" style={{ fontSize: 12, paddingLeft: 2 }}>
          These preferences are stored locally. Push delivery and sound playback are not implemented in
          this build.
        </p>

        <p className="section-title">Privacy & security</p>
        <div className="list">
          <button className="list-item" onClick={() => navigate('security')} data-nav="security">
            <ShieldCheck size={18} color="var(--violet)" />
            <span className="li-label">Security &amp; privacy</span>
            <span className="li-value">{prefs.biometricLock ? 'Lock on' : 'Encryption, lock, backup'}</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
        </div>
        <DemoNotice>
          {prefs.biometricLock
            ? 'The app-lock switch here is a reminder only — the real lock lives in Security & privacy, where it is tied to the encryption key.'
            : 'Encryption, the app lock, encrypted backup and deletion all live in Security & privacy.'}
        </DemoNotice>

        <p className="section-title">Connections</p>
        <div className="list">
          <button className="list-item" onClick={openDocuments} data-nav="documents">
            <FileText size={18} color="var(--violet)" />
            <span className="li-label">Documents &amp; files</span>
            <span className="li-value">Import &amp; review</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={openAudio} data-nav="audio">
            <Mic size={18} color="var(--violet)" />
            <span className="li-label">Audio &amp; transcripts</span>
            <span className="li-value">Record &amp; import</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={openSources}>
            <Plug size={18} color="var(--violet)" />
            <span className="li-label">Sources & connections</span>
            <span className="li-value">Manage</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={openIntelligence}>
            <BrainCircuit size={18} color="var(--violet)" />
            <span className="li-label">Memory intelligence</span>
            <span className="li-value">Entities & facts</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={openAi} data-nav="ai-providers">
            <Sparkles size={18} color="var(--violet)" />
            <span className="li-label">AI providers & privacy</span>
            <span className="li-value">No provider</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={openNativeStatus} data-nav="native-status">
            <Smartphone size={18} color="var(--blue)" />
            <span className="li-label">Native capabilities</span>
            <span className="li-value">Android build</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          {statuses.map((s) => (
            <div key={s.kind} className="list-item static" style={{ alignItems: 'flex-start' }}>
              <span style={{ marginTop: 2 }}>{ICONS[s.kind]}</span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="row-between">
                  <span className="li-label">{s.label}</span>
                  <span className={`badge ${s.connected ? 'badge-success' : 'badge-muted'}`}>
                    {s.connected ? 'Connected' : 'Not connected'}
                  </span>
                </div>
                <p className="subtle" style={{ fontSize: 12, marginTop: 3, lineHeight: 1.5 }}>
                  {s.detail}
                </p>
              </div>
            </div>
          ))}
        </div>

        <p className="section-title">Sample data</p>
        <div className="list">
          <div className="list-item static" style={{ alignItems: 'flex-start' }}>
            <FlaskConical size={18} color="var(--text-faint)" style={{ marginTop: 2 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="row-between">
                <span className="li-label">Demo records</span>
                <span className="badge badge-muted">Removed</span>
              </div>
              <p className="subtle" style={{ fontSize: 12, marginTop: 3, lineHeight: 1.5 }}>
                This build has no sample library. There is nothing to load, and anything a previous
                build left behind is removed automatically the first time the app opens (only records
                that are provably demo data — your own records are never touched).
              </p>
            </div>
          </div>
        </div>

        <p className="section-title">Backup &amp; recovery</p>
        <div className="list">
          <button className="list-item" onClick={() => void exportBackup()} data-nav="export-backup">
            <Download size={18} color="var(--green)" />
            <span className="li-label">Export a backup</span>
            <span className="li-value">JSON file</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button
            className="list-item"
            onClick={() => openDataHealth()}
            data-nav="data-health"
          >
            <ShieldAlert size={18} color="var(--violet)" />
            <span className="li-label">Data &amp; recovery</span>
            <span className="li-value">
              {health?.corruptKeys?.length ? `${health.corruptKeys.length} unreadable` : 'Check data'}
            </span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={pickFile} data-nav="import-backup">
            <Upload size={18} color="var(--blue)" />
            <span className="li-label">Import a backup</span>
            <span className="li-value">Validated first</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <div className="list-item static" style={{ alignItems: 'flex-start' }}>
            <HardDrive size={18} color="var(--text-faint)" style={{ marginTop: 2 }} />
            <div className="storage-health" style={{ flex: 1, minWidth: 0 }}>
              <div className="row-between">
                <span className="li-label">This device</span>
                <span className={`badge ${health?.lastError ? 'badge-warning' : 'badge-success'}`}>
                  {health?.lastError ? 'Write failed' : 'Storing normally'}
                </span>
              </div>
              <span>
                Stored locally: <strong>{formatBytes(health?.approxBytes ?? 0)}</strong> ·{' '}
                {health?.failedWrites ?? 0} failed write{(health?.failedWrites ?? 0) === 1 ? '' : 's'}
              </span>
              {health?.lastError && (
                <span style={{ color: 'var(--warning)' }}>
                  Last error {health.lastErrorAt ? new Date(health.lastErrorAt).toLocaleString() : ''}:{' '}
                  {health.lastError}
                </span>
              )}
              {!health?.available && (
                <span style={{ color: 'var(--danger)' }}>
                  This browser is blocking local storage (private mode). Nothing can be saved until
                  that changes.
                </span>
              )}
            </div>
          </div>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          style={{ display: 'none' }}
          data-testid="backup-file-input"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) void readFile(file);
          }}
        />
        {report && (
          <div className={`backup-report ${report.ok ? 'is-ok' : 'is-error'}`} role="status">
            <strong>{report.ok ? 'Ready' : 'Not imported'}</strong>
            <ul>
              {report.lines.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
            {pendingImport && (
              <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                <Button variant="secondary" style={{ flex: 1 }} onClick={() => void runImport('merge')}>
                  Merge
                </Button>
                <Button variant="danger" style={{ flex: 1 }} onClick={() => setConfirmReplace(true)}>
                  Replace
                </Button>
              </div>
            )}
          </div>
        )}
        <p className="subtle" style={{ fontSize: 11.5, lineHeight: 1.6, paddingLeft: 2 }}>
          Merge adds records that are missing and never overwrites one you already have. Replace
          rewrites this device's copy of every LMRU key from the file.
        </p>

        <p className="section-title">Data</p>
        <div className="list">
          <button className="list-item" onClick={() => setConfirmReset(true)}>
            <Trash2 size={18} color="var(--danger)" />
            <span className="li-label" style={{ color: 'var(--danger)' }}>Clear all local data</span>
          </button>
        </div>

        <p style={{ fontSize: 11.5, color: 'var(--text-faint)', textAlign: 'center', lineHeight: 1.6 }}>
          LMRU · Local demo build · v0.1.0
          <br />
          No Supabase, AI or native services are connected yet.
        </p>
      </div>

      <Sheet
        open={confirmReplace}
        onClose={() => setConfirmReplace(false)}
        title="Replace this device's data?"
      >
        <p className="subtle" style={{ marginBottom: 16 }}>
          Every LMRU record on this device will be rewritten from the backup file. Records added after
          that backup was made will be lost. Export a backup first if you are unsure.
        </p>
        <div style={{ display: 'flex', gap: 10 }}>
          <Button variant="secondary" style={{ flex: 1 }} onClick={() => setConfirmReplace(false)}>
            Cancel
          </Button>
          <Button variant="danger" style={{ flex: 1 }} onClick={() => void runImport('replace')}>
            Replace data
          </Button>
        </div>
      </Sheet>

      <Sheet open={confirmReset} onClose={() => setConfirmReset(false)} title="Clear all local data?">
        <p className="subtle" style={{ marginBottom: 16 }}>
          This removes every memory, reminder and setting stored on this device and signs you out. It
          cannot be undone.
        </p>
        <div style={{ display: 'flex', gap: 10 }}>
          <Button variant="secondary" style={{ flex: 1 }} onClick={() => setConfirmReset(false)}>
            Cancel
          </Button>
          <Button variant="danger" style={{ flex: 1 }} onClick={resetLocalData}>
            Clear data
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
