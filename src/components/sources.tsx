/**
 * Sources & connections UI primitives.
 *
 * Everything here renders from evidence the services returned: a status the
 * connection manager derived, a count the repository actually holds, a date an
 * import really happened. No component in this file invents a number.
 *
 * Each action either does something real (opens the system file picker, saves a
 * link, pauses imports, deletes imported memories) or explains precisely why it
 * cannot — there are no decorative buttons.
 */

import { useRef, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  CalendarDays,
  CheckCircle2,
  Cloud,
  Contact,
  Download,
  FileText,
  FolderOpen,
  Globe,
  HardDrive,
  Image as ImageIcon,
  Inbox,
  Link2,
  Lock,
  Mic,
  Music,
  Pause,
  Play,
  Plug,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  Users,
  Video,
  X,
} from 'lucide-react';
import type {
  ImportEvent,
  ImportEventType,
  ImportedItem,
  SourceDefinition,
  SourceId,
  SourceState,
  SourceStatus,
} from '../types';
import type { ImportResult, PrivacySummary } from '../services/interfaces';
import { services } from '../services';
import { Button, Sheet, Toggle, formatRelative } from './ui';
import { ANDROID_SETTINGS_PATH, describePermissionOutcome, permissionLabel } from '../services/sources/permissions';
import { NATIVE_SOURCE_REQUIREMENTS } from '../services/sources/native';

/* ---------------- icons ---------------- */

export const SOURCE_ICONS: Record<SourceId, React.ReactNode> = {
  photos: <ImageIcon size={18} />,
  videos: <Video size={18} />,
  audio: <Mic size={18} />,
  documents: <FileText size={18} />,
  downloads: <Download size={18} />,
  notes: <FileText size={18} />,
  contacts: <Contact size={18} />,
  calendar: <CalendarDays size={18} />,
  reminders: <BellRing size={18} />,
  'google-account': <Users size={18} />,
  'google-search': <Globe size={18} />,
  gmail: <Inbox size={18} />,
  drive: <HardDrive size={18} />,
  'google-photos': <ImageIcon size={18} />,
  'web-links': <Link2 size={18} />,
  'imported-files': <FolderOpen size={18} />,
  future: <Sparkles size={18} />,
};

const GROUP_ICONS: Record<string, React.ReactNode> = {
  phone: <Smartphone size={15} />,
  personal: <Users size={15} />,
  online: <Cloud size={15} />,
  other: <Plug size={15} />,
};

export function groupIcon(id: string) {
  return GROUP_ICONS[id] ?? <Plug size={15} />;
}

/* ---------------- status ---------------- */

export const STATUS_META: Record<SourceStatus, { label: string; className: string }> = {
  connected: { label: 'Connected', className: 'badge-success' },
  'not-connected': { label: 'Not connected', className: 'badge-muted' },
  'permission-required': { label: 'Permission required', className: 'badge-warning' },
  partial: { label: 'Limited access', className: 'badge-warning' },
  paused: { label: 'Paused', className: 'badge-muted' },
  unavailable: { label: 'Unavailable', className: 'badge-warning' },
  'coming-soon': { label: 'Coming soon', className: 'badge-violet' },
};

export function StatusBadge({ state }: { state: SourceState }) {
  const meta = STATUS_META[state.status];
  return (
    <span className={`badge ${meta.className} src-badge`} data-status={state.status}>
      {meta.label}
    </span>
  );
}

/* ---------------- file picker ---------------- */

/**
 * Real import path: the browser's own file picker. The same component is used
 * for documents, media and manual imports, with the source's accept list.
 */
export function ImportFilesButton({
  def,
  onResult,
  label,
  variant = 'secondary',
  size = 'sm',
}: {
  def: SourceDefinition;
  onResult: (result: ImportResult) => void;
  label?: string;
  variant?: 'primary' | 'secondary';
  size?: 'md' | 'sm';
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  return (
    <>
      <Button
        variant={variant}
        size={size}
        disabled={busy}
        onClick={() => input.current?.click()}
        data-import-source={def.id}
      >
        <FolderOpen size={14} /> {busy ? 'Importing…' : (label ?? 'Import files')}
      </Button>
      <input
        ref={input}
        type="file"
        accept={def.accept}
        multiple={def.multiple !== false}
        hidden
        data-testid={`import-${def.id}`}
        onChange={async (e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length === 0) return;
          setBusy(true);
          try {
            onResult(await services.imports.importFiles(def.id, files));
          } finally {
            setBusy(false);
          }
        }}
      />
    </>
  );
}

/* ---------------- source card ---------------- */

export function SourceCard({
  def,
  state,
  onConnect,
  onManage,
  onImportResult,
  onPause,
  onResume,
  onExplain,
  onAddLink,
  onOpenBuiltIn,
}: {
  def: SourceDefinition;
  state: SourceState;
  onConnect: () => void;
  onManage: () => void;
  onImportResult: (r: ImportResult) => void;
  onPause: () => void;
  onResume: () => void;
  onExplain: () => void;
  onAddLink: () => void;
  onOpenBuiltIn: () => void;
}) {
  const canPickFiles = Boolean(def.accept);
  const isShare = def.access === 'share';
  const isNative = def.access === 'native-permission';
  const notAvailable = state.status === 'coming-soon' || state.status === 'unavailable';

  return (
    <article className="src-card" data-source={def.id} data-status={state.status}>
      <div className="src-card-head">
        <span className={`src-icon src-icon-${def.group}`}>{SOURCE_ICONS[def.id]}</span>
        <div className="src-head-text">
          <div className="src-title-row">
            <h3 className="src-name">{def.name}</h3>
            <StatusBadge state={state} />
          </div>
          <p className="src-summary">{def.summary}</p>
        </div>
      </div>

      <div className="src-meta">
        {state.lastSyncAt && (
          <span className="src-meta-item">
            <RefreshCw size={12} /> Last import {formatRelative(state.lastSyncAt)}
          </span>
        )}
        {state.importedCount > 0 && (
          <span className="src-meta-item">
            <Inbox size={12} /> {state.importedCount} {state.builtIn ? 'in LMRU' : 'imported'}
          </span>
        )}
        {state.scope === 'selected' && (
          <span className="src-meta-item">
            <CheckCircle2 size={12} /> Selected files only
          </span>
        )}
        {isNative && state.status !== 'connected' && (
          <span className="src-meta-item">
            <Smartphone size={12} /> Native Android
          </span>
        )}
        {state.builtIn && (
          <span className="src-meta-item">
            <ShieldCheck size={12} /> Built into LMRU
          </span>
        )}
        {def.statusNote && <span className="src-meta-item src-note">{def.statusNote}</span>}
      </div>

      <div className="src-actions">
        {state.status === 'connected' && !state.builtIn && (
          <>
            <Button variant="secondary" size="sm" onClick={onPause}>
              <Pause size={14} /> Pause
            </Button>
            <Button variant="ghost" size="sm" onClick={onManage}>
              Manage
            </Button>
          </>
        )}

        {state.status === 'paused' && (
          <>
            <Button variant="secondary" size="sm" onClick={onResume}>
              <Play size={14} /> Resume
            </Button>
            <Button variant="ghost" size="sm" onClick={onManage}>
              Manage
            </Button>
          </>
        )}

        {state.status === 'permission-required' && (
          <>
            <Button variant="primary" size="sm" onClick={onConnect}>
              <Plug size={14} /> Connect
            </Button>
            {canPickFiles && <ImportFilesButton def={def} onResult={onImportResult} />}
          </>
        )}

        {state.status === 'not-connected' && (
          <>
            {canPickFiles && (
              <ImportFilesButton def={def} onResult={onImportResult} variant="primary" />
            )}
            {isShare && (
              <Button variant="primary" size="sm" onClick={onAddLink}>
                <Link2 size={14} /> Add a link
              </Button>
            )}
            {state.importedCount > 0 && (
              <Button variant="ghost" size="sm" onClick={onManage}>
                Manage
              </Button>
            )}
          </>
        )}

        {state.builtIn && (
          <Button variant="secondary" size="sm" onClick={onOpenBuiltIn}>
            <BellRing size={14} /> Open
          </Button>
        )}

        {notAvailable && (
          <Button variant="secondary" size="sm" onClick={onExplain}>
            <Lock size={14} /> Why not?
          </Button>
        )}

        {isShare && state.status === 'connected' && (
          <Button variant="secondary" size="sm" onClick={onAddLink}>
            <Link2 size={14} /> Add another
          </Button>
        )}
      </div>
    </article>
  );
}

/* ---------------- permission explainer ---------------- */

/**
 * The permission flow: why → request → outcome.
 *
 * The request only happens on the middle tap, and the outcome is whatever the
 * platform actually returned. On the web that is always "Native Android
 * integration required" — never a simulated grant.
 */
export function PermissionSheet({
  open,
  def,
  onClose,
  onChanged,
  onImportResult,
}: {
  open: boolean;
  def: SourceDefinition | null;
  onClose: () => void;
  onChanged: () => void;
  onImportResult: (r: ImportResult) => void;
}) {
  const [phase, setPhase] = useState<'why' | 'result'>('why');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ title: string; detail: string; nativeRequired: boolean; fallback: boolean } | null>(null);

  if (!def) return null;
  const permission = def.nativePermission ?? '';

  const reset = () => {
    setPhase('why');
    setResult(null);
    setBusy(false);
  };

  const request = async () => {
    setBusy(true);
    try {
      const outcome = await services.connections.connect(def.id);
      const report = await services.permissions.status(permission);
      const copy = describePermissionOutcome(permission, report.state, {
        sourceName: def.name,
        hasPickerFallback: Boolean(def.accept),
      });
      setResult({
        title: copy.nativeRequired ? copy.title : outcome.ok ? copy.title : copy.title,
        detail: copy.detail,
        nativeRequired: copy.nativeRequired,
        fallback: copy.offerPickerFallback,
      });
      setPhase('result');
      onChanged();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={() => {
        reset();
        onClose();
      }}
      title={phase === 'why' ? `Connect ${def.name}` : 'Permission result'}
    >
      {phase === 'why' ? (
        <div className="src-sheet">
          <p className="src-sheet-lead">{def.summary}</p>

          <div className="src-why">
            <div className="src-why-row">
              <ShieldCheck size={15} color="var(--blue)" />
              <div>
                <strong>What LMRU would read</strong>
                <span>{def.readNote ?? 'Only the items you choose to import.'}</span>
              </div>
            </div>
            <div className="src-why-row">
              <Smartphone size={15} color="var(--violet)" />
              <div>
                <strong>What Android would ask for</strong>
                <span>
                  {permission} — access to {permissionLabel(permission)}. Asked only when you tap
                  Request access, and you can decline.
                </span>
              </div>
            </div>
            <div className="src-why-row">
              <Lock size={15} color="var(--text-muted)" />
              <div>
                <strong>What LMRU never does</strong>
                <span>
                  No background scanning, no uploads, and no access beyond the permission you grant.
                </span>
              </div>
            </div>
          </div>

          {def.limits && (
            <ul className="src-limits">
              {def.limits.map((limit) => (
                <li key={limit}>{limit}</li>
              ))}
            </ul>
          )}

          <Button onClick={request} disabled={busy}>
            <Plug size={15} /> {busy ? 'Requesting…' : 'Request access'}
          </Button>
          {def.accept && (
            <p className="src-fine">
              Prefer not to grant access? You can import individual files instead — that path works
              right now.
            </p>
          )}
        </div>
      ) : (
        <div className="src-sheet" data-permission-outcome={result?.nativeRequired ? 'native' : 'granted'}>
          <div className={`src-outcome ${result?.nativeRequired ? 'is-native' : 'is-ok'}`}>
            {result?.nativeRequired ? <Smartphone size={18} /> : <CheckCircle2 size={18} />}
            <div>
              <strong>{result?.title}</strong>
              <span>{result?.detail}</span>
            </div>
          </div>

          {result?.nativeRequired && (
            <>
              <div className="src-native-box">
                <p className="src-native-title">
                  <AlertTriangle size={14} /> What the Android build will add
                </p>
                <p className="src-fine">
                  Native code can hold Android’s {permissionLabel(permission)} permission. The
                  Android build implements it through:
                </p>
                <ul className="src-limits">
                  {NATIVE_SOURCE_REQUIREMENTS.slice(1, 4).map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
                <p className="src-fine">
                  Where to change it later on a phone:{' '}
                  <span className="src-path">{ANDROID_SETTINGS_PATH}</span>
                </p>
              </div>
              {result.fallback && (
                <ImportFilesButton def={def} onResult={onImportResult} variant="primary" size="md" />
              )}
            </>
          )}

          <Button
            variant="secondary"
            onClick={() => {
              reset();
              onClose();
            }}
          >
            <X size={15} /> Close
          </Button>
        </div>
      )}
    </Sheet>
  );
}

/* ---------------- explanation sheet (coming soon / unavailable) ---------------- */

export function ExplainerSheet({
  open,
  def,
  onClose,
  onAddLink,
  onImportResult,
}: {
  open: boolean;
  def: SourceDefinition | null;
  onClose: () => void;
  onAddLink: () => void;
  onImportResult: (r: ImportResult) => void;
}) {
  if (!def) return null;
  return (
    <Sheet open={open} onClose={onClose} title={def.name}>
      <div className="src-sheet">
        <div className="src-outcome is-native">
          <Lock size={18} />
          <div>
            <strong>{def.statusNote ?? 'Not available in this build'}</strong>
            <span>{def.blockedReason ?? 'LMRU cannot connect this source yet.'}</span>
          </div>
        </div>

        {def.id === 'google-search' && (
          <div className="src-alt">
            <p className="src-alt-title">What works today instead</p>
            <ul className="src-limits">
              <li>Share or paste a search result link — it becomes a memory with its address kept.</li>
              <li>Import a file you exported yourself (for example a Takeout archive you downloaded).</li>
            </ul>
            <div className="src-actions">
              <Button size="sm" onClick={onAddLink}>
                <Link2 size={14} /> Save a link instead
              </Button>
            </div>
            <ImportFilesButton
              def={{ ...def, id: 'imported-files', accept: '.json,.csv,.html,.txt', multiple: false }}
              onResult={onImportResult}
              label="Import an exported file"
            />
          </div>
        )}

        {def.limits && (
          <ul className="src-limits">
            {def.limits.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        )}

        {def.accept && <ImportFilesButton def={def} onResult={onImportResult} variant="secondary" size="md" />}

        <Button variant="secondary" onClick={onClose}>
          <X size={15} /> Close
        </Button>
      </div>
    </Sheet>
  );
}

/* ---------------- link sheet ---------------- */

export function LinkSheet({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved: (r: ImportResult) => void;
}) {
  const [url, setUrl] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    setError('');
    setBusy(true);
    try {
      const result = await services.imports.importLink('web-links', url);
      if (!result.ok && result.skipped === 0) {
        setError(result.message);
        return;
      }
      setUrl('');
      onSaved(result);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open={open}
      onClose={() => {
        setUrl('');
        setError('');
        onClose();
      }}
      title="Save a link"
    >
      <div className="src-sheet">
        <div className="field">
          <label htmlFor="src-link-url">Web address</label>
          <input
            id="src-link-url"
            className="input"
            value={url}
            placeholder="https://example.com/article"
            onChange={(e) => setUrl(e.target.value)}
            autoFocus
          />
        </div>
        {error && <p className="field-error">{error}</p>}
        <p className="src-fine">
          LMRU stores the address and a title you can edit later. The page itself is not fetched or
          read.
        </p>
        <Button onClick={save} disabled={busy || !url.trim()}>
          <Link2 size={15} /> {busy ? 'Saving…' : 'Save link'}
        </Button>
      </div>
    </Sheet>
  );
}

/* ---------------- imported items list ---------------- */

export function ImportedItemsList({
  items,
  onOpenMemory,
  onRemove,
  emptyCopy,
}: {
  items: ImportedItem[];
  onOpenMemory: (memoryId: string) => void;
  onRemove: (item: ImportedItem) => void;
  emptyCopy: string;
}) {
  if (items.length === 0) {
    return (
      <p className="src-fine" data-empty="imported">
        {emptyCopy}
      </p>
    );
  }
  return (
    <ul className="src-items">
      {items.map((item) => (
        <li key={item.memoryId} className="src-item" data-memory={item.memoryId}>
          <button className="src-item-main" onClick={() => onOpenMemory(item.memoryId)}>
            <span className="src-item-name">{item.originalName}</span>
            <span className="src-item-meta">
              {item.kind === 'link' ? 'Link' : item.kind === 'record' ? 'Record' : 'File'} · imported{' '}
              {formatRelative(item.importedAt)}
              {item.bytes ? ` · ${Math.max(1, Math.round(item.bytes / 1024))} KB` : ''}
            </span>
          </button>
          <button
            className="icon-btn src-item-remove"
            aria-label={`Remove ${item.originalName} from LMRU`}
            onClick={() => onRemove(item)}
          >
            <Trash2 size={15} />
          </button>
        </li>
      ))}
    </ul>
  );
}

/* ---------------- activity ---------------- */

const ACTIVITY_META: Record<ImportEventType, { icon: React.ReactNode; tone: string; label: string }> = {
  connected: { icon: <CheckCircle2 size={13} />, tone: 'ok', label: 'Connected' },
  permission: { icon: <ShieldCheck size={13} />, tone: 'warn', label: 'Permission' },
  'import-started': { icon: <Download size={13} />, tone: 'info', label: 'Import started' },
  'import-completed': { icon: <Inbox size={13} />, tone: 'ok', label: 'Import completed' },
  'import-failed': { icon: <AlertTriangle size={13} />, tone: 'bad', label: 'Import failed' },
  paused: { icon: <Pause size={13} />, tone: 'muted', label: 'Paused' },
  resumed: { icon: <Play size={13} />, tone: 'ok', label: 'Resumed' },
  disconnected: { icon: <Plug size={13} />, tone: 'muted', label: 'Disconnected' },
  'memory-deleted': { icon: <Trash2 size={13} />, tone: 'bad', label: 'Memory deleted' },
};

export function ActivityList({
  events,
  sourceNames,
}: {
  events: ImportEvent[];
  sourceNames: Record<string, string>;
}) {
  if (events.length === 0) {
    return (
      <div className="empty" data-empty="activity">
        <div className="empty-icon">
          <RefreshCw size={22} />
        </div>
        <h3>No activity yet</h3>
        <p>
          Connecting a source, requesting a permission or importing a file is recorded here — nothing
          is written in advance.
        </p>
      </div>
    );
  }

  return (
    <ul className="act-list">
      {events.map((event) => {
        const meta = ACTIVITY_META[event.type];
        return (
          <li key={event.id} className={`act-row act-${meta.tone}`} data-event={event.type}>
            <span className="act-icon">{meta.icon}</span>
            <div className="act-body">
              <div className="act-top">
                <strong>{meta.label}</strong>
                <span className="act-source">{sourceNames[event.sourceId] ?? event.sourceId}</span>
              </div>
              <p className="act-msg">{event.message}</p>
              <span className="act-time" title={new Date(event.at).toLocaleString()}>
                {formatRelative(event.at)}
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/* ---------------- confirmations ---------------- */

/**
 * Confirmation for anything destructive. When `requireWord` is set the user has
 * to type it — used for the full local wipe, which is irreversible.
 */
export function DangerConfirmSheet({
  open,
  title,
  body,
  confirmLabel,
  requireWord,
  onConfirm,
  onClose,
  busy,
}: {
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  requireWord?: string;
  onConfirm: () => void;
  onClose: () => void;
  busy?: boolean;
}) {
  const [word, setWord] = useState('');
  const ready = !requireWord || word.trim().toUpperCase() === requireWord.toUpperCase();

  return (
    <Sheet
      open={open}
      onClose={() => {
        setWord('');
        onClose();
      }}
      title={title}
    >
      <div className="src-sheet">
        <p className="src-sheet-lead">{body}</p>
        {requireWord && (
          <div className="field">
            <label htmlFor="src-confirm-word">
              Type <strong>{requireWord}</strong> to confirm
            </label>
            <input
              id="src-confirm-word"
              className="input"
              value={word}
              onChange={(e) => setWord(e.target.value)}
              placeholder={requireWord}
              autoFocus
            />
          </div>
        )}
        <div className="src-actions">
          <Button
            variant="secondary"
            onClick={() => {
              setWord('');
              onClose();
            }}
          >
            Cancel
          </Button>
          <Button variant="danger" disabled={!ready || busy} onClick={onConfirm}>
            <Trash2 size={15} /> {busy ? 'Working…' : confirmLabel}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

/* ---------------- privacy panel ---------------- */

export function PrivacyPanel({
  summary,
  onRefresh,
  onExport,
  onDeleteImported,
  onWipe,
  items,
  onOpenMemory,
  onRemoveItem,
}: {
  summary: PrivacySummary | null;
  onRefresh: () => void;
  onExport: () => void;
  onDeleteImported: () => void;
  onWipe: () => void;
  items: ImportedItem[];
  onOpenMemory: (memoryId: string) => void;
  onRemoveItem: (item: ImportedItem) => void;
}) {
  const [pausedBusy, setPausedBusy] = useState(false);

  if (!summary) {
    return <div className="skel skel-card" />;
  }

  const togglePauseAll = async (next: boolean) => {
    setPausedBusy(true);
    try {
      await services.connections.setGlobalPause(next);
      onRefresh();
    } finally {
      setPausedBusy(false);
    }
  };

  return (
    <div className="priv">
      <section className="card priv-card">
        <h3 className="priv-title">
          <ShieldCheck size={15} color="var(--success)" /> What LMRU can access
        </h3>
        {summary.connected.length === 0 && summary.importedTotal === 0 ? (
          <p className="priv-line">
            Nothing is connected. LMRU holds only the records you created inside the app.
          </p>
        ) : (
          <ul className="priv-list">
            {summary.connected.map((s) => (
              <li key={s.id}>
                <span>{s.name}</span>
                <span className="priv-count">
                  {s.items} {s.items === 1 ? 'item' : 'items'}
                </span>
              </li>
            ))}
          </ul>
        )}
        {summary.pending.length > 0 && (
          <p className="priv-line">
            Waiting on the Android build: {summary.pending.map((p) => p.name).join(', ')}.
          </p>
        )}
      </section>

      <section className="card priv-card">
        <h3 className="priv-title">
          <Inbox size={15} color="var(--blue)" /> What has been imported
        </h3>
        <p className="priv-line">
          {summary.importedTotal === 0
            ? 'No imported records yet.'
            : `${summary.importedTotal} imported ${summary.importedTotal === 1 ? 'memory' : 'memories'} stored on this device.`}
        </p>
        <p className="priv-line subtle">
          Your library also holds {summary.localRecords.memories}{' '}
          {summary.localRecords.memories === 1 ? 'memory' : 'memories'}, {summary.localRecords.reminders}{' '}
          {summary.localRecords.reminders === 1 ? 'reminder' : 'reminders'} and{' '}
          {summary.localRecords.tasks} {summary.localRecords.tasks === 1 ? 'task' : 'tasks'}.
        </p>
        <ImportedItemsList
          items={items}
          onOpenMemory={onOpenMemory}
          onRemove={onRemoveItem}
          emptyCopy="Nothing has been imported from a source yet."
        />
      </section>

      <section className="card priv-card">
        <div className="priv-row">
          <div>
            <h3 className="priv-title">
              <Pause size={15} color="var(--warning)" /> Pause all future imports
            </h3>
            <p className="priv-line subtle">
              Stops every source from importing anything new. Nothing is deleted, and nothing is
              scanned while paused.
            </p>
          </div>
          <Toggle
            on={summary.pausedAll}
            onChange={(v) => {
              if (!pausedBusy) void togglePauseAll(v);
            }}
            label="Pause all future imports"
          />
        </div>
      </section>

      <section className="card priv-card">
        <h3 className="priv-title">
          <Download size={15} color="var(--blue)" /> Your data
        </h3>
        <p className="priv-line subtle">
          Export builds a single JSON file from what is stored in this browser and hands it to your
          device’s downloads. Nothing is uploaded anywhere.
        </p>
        <div className="src-actions">
          <Button variant="secondary" size="sm" onClick={onExport}>
            <Download size={14} /> Export local data
          </Button>
          <Button variant="secondary" size="sm" onClick={onDeleteImported} disabled={summary.importedTotal === 0}>
            <Trash2 size={14} /> Delete imported memories
          </Button>
        </div>
        <p className="priv-note">
          Deleting a memory inside LMRU never deletes the original file from your phone — LMRU only
          ever stored a reference to it.
        </p>
      </section>

      <section className="card priv-card priv-danger">
        <h3 className="priv-title">
          <AlertTriangle size={15} color="var(--danger)" /> Delete all local data
        </h3>
        <p className="priv-line subtle">
          Removes every memory, reminder, task, source and activity record stored in this browser and
          signs you out. It cannot be undone and there is no cloud copy.
        </p>
        <Button variant="danger" size="sm" onClick={onWipe}>
          <Trash2 size={14} /> Delete everything
        </Button>
      </section>
    </div>
  );
}

/* ---------------- misc ---------------- */

export function SourceNote({ children }: { children: React.ReactNode }) {
  return (
    <p className="src-fine src-note-row">
      <Lock size={12} /> {children}
    </p>
  );
}

export function sourceKindLabel(def: SourceDefinition): string {
  switch (def.access) {
    case 'native-permission':
      return 'Android permission';
    case 'system-picker':
      return 'System file picker';
    case 'share':
      return 'You share it in';
    case 'oauth':
      return 'Official API needed';
    case 'internal':
      return 'Built into LMRU';
    default:
      return 'Not available';
  }
}

export const SOURCE_MUSIC_ICON = <Music size={14} />;
