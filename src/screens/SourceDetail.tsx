/**
 * One source, managed.
 *
 * Shows the honest status, what LMRU can and cannot read, the permission the
 * Android build would need, every record imported from this source (with its
 * import date), and the controls that really exist: import more, pause, resume,
 * disconnect, remove one item, or delete everything this source brought in.
 *
 * Disconnecting never deletes memories, and deleting memories never deletes the
 * original files — both are stated on screen before the action.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Link2,
  Lock,
  Pause,
  Play,
  Plug,
  ShieldCheck,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Header } from '../components/chrome';
import { Button } from '../components/ui';
import {
  DangerConfirmSheet,
  ImportFilesButton,
  ImportedItemsList,
  LinkSheet,
  SOURCE_ICONS,
  StatusBadge,
  sourceKindLabel,
} from '../components/sources';
import { ANDROID_SETTINGS_PATH, permissionLabel } from '../services/sources/permissions';
import { NATIVE_SOURCE_REQUIREMENTS, OAUTH_REQUIREMENTS } from '../services/sources/native';
import type { ImportedItem, SourceDefinition, SourceState } from '../types';
import type { ImportResult } from '../services/interfaces';

export default function SourceDetail() {
  const { selectedSourceId, goBack, toast, refresh, openMemory } = useApp();
  const [def, setDef] = useState<SourceDefinition | null>(null);
  const [state, setState] = useState<SourceState | null>(null);
  const [items, setItems] = useState<ImportedItem[]>([]);
  const [linkOpen, setLinkOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!selectedSourceId) return;
    const [definition, current, itemList] = await Promise.all([
      services.sources.get(selectedSourceId),
      services.connections.get(selectedSourceId as never),
      services.sourceData.listBySource(selectedSourceId as never),
    ]);
    setDef(definition);
    setState(current);
    setItems(itemList);
  }, [selectedSourceId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!def || !state) {
    return (
      <div className="screen">
        <Header title="Source" onBack={goBack} showNotifications={false} />
        <div className="screen-body">
          <div className="skeleton-list">
            <div className="skel-row" />
            <div className="skel-row" />
          </div>
        </div>
      </div>
    );
  }

  const afterImport = async (result: ImportResult) => {
    toast(result.message, result.ok ? 'success' : result.skipped ? 'info' : 'error');
    await refresh();
    await load();
  };

  const act = async (kind: 'pause' | 'resume' | 'disconnect') => {
    setBusy(true);
    try {
      const outcome =
        kind === 'pause'
          ? await services.connections.pause(def.id)
          : kind === 'resume'
            ? await services.connections.resume(def.id)
            : await services.connections.disconnect(def.id);
      toast(outcome.message, outcome.ok ? 'success' : 'error');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const removeItem = async (item: ImportedItem) => {
    await services.memories.remove(item.memoryId);
    await services.sourceData.forgetMemory(item.memoryId);
    await services.importHistory.record({
      sourceId: def.id,
      type: 'memory-deleted',
      message: `“${item.originalName}” deleted from your library. The original file was not touched.`,
      count: 1,
    });
    toast('Removed from LMRU. Your original file is untouched.', 'info');
    await refresh();
    await load();
  };

  const deleteAll = async () => {
    setBusy(true);
    try {
      const result = await services.privacy.deleteImported(def.id);
      setConfirmDelete(false);
      toast(result.message, result.deleted > 0 ? 'success' : 'info');
      await refresh();
      await load();
    } finally {
      setBusy(false);
    }
  };

  const isPausable = def.access === 'native-permission' || def.access === 'system-picker' || def.access === 'share';
  const isOauth = def.access === 'oauth';
  const canPick = Boolean(def.accept);

  return (
    <div className="screen source-detail" data-source={def.id}>
      <Header title={def.name} onBack={goBack} showNotifications={false} />
      <div className="screen-body">
        <section className="src-detail-hero">
          <div className="src-detail-top">
            <span className={`src-icon src-icon-${def.group}`} style={{ width: 42, height: 42 }}>
              {SOURCE_ICONS[def.id]}
            </span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="src-title-row">
                <h2 className="src-name">{def.name}</h2>
                <StatusBadge state={state} />
              </div>
              <p className="src-summary">{def.summary}</p>
            </div>
          </div>

          <div className="src-detail-facts">
            <div className="src-fact">
              <span>How LMRU reaches it</span>
              <strong>{sourceKindLabel(def)}</strong>
            </div>
            {state.connectedVia && (
              <div className="src-fact">
                <span>Connected via</span>
                <strong>{state.connectedVia}</strong>
              </div>
            )}
            {state.connectedAt && (
              <div className="src-fact">
                <span>First connected</span>
                <strong>{new Date(state.connectedAt).toLocaleDateString()}</strong>
              </div>
            )}
            {state.lastSyncAt && (
              <div className="src-fact">
                <span>Last successful import</span>
                <strong>
                  {new Date(state.lastSyncAt).toLocaleString(undefined, {
                    day: 'numeric',
                    month: 'short',
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </strong>
              </div>
            )}
            <div className="src-fact">
              <span>Imported records</span>
              <strong>{state.importedCount}</strong>
            </div>
          </div>
        </section>

        {/* ---- what it reads ---- */}
        <section className="card src-section">
          <h3 className="priv-title">
            <ShieldCheck size={15} color="var(--blue)" /> What LMRU reads
          </h3>
          <p className="priv-line">{def.readNote ?? def.summary}</p>
          {def.limits && (
            <ul className="src-limits">
              {def.limits.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          )}
        </section>

        {/* ---- permissions ---- */}
        <section className="card src-section" data-section="permissions">
          <h3 className="priv-title">
            <Lock size={15} color="var(--violet)" /> Permissions
          </h3>
          {def.nativePermission ? (
            <>
              <div className="src-perm-row">
                <code className="src-code">{def.nativePermission}</code>
                <span className="badge badge-warning">Native Android integration required</span>
              </div>
              <p className="priv-line subtle">
                This build cannot hold Android’s {permissionLabel(def.nativePermission)} permission,
                so it has not been requested and nothing has been granted. On a phone the app would
                ask only when you tap Connect.
              </p>
              <p className="priv-line subtle">
                To change it later: <span className="src-path">{ANDROID_SETTINGS_PATH}</span>
              </p>
            </>
          ) : isOauth ? (
            <>
              <div className="src-perm-row">
                <code className="src-code">OAuth 2.0</code>
                <span className="badge badge-violet">Not implemented</span>
              </div>
              <ul className="src-limits">
                {(OAUTH_REQUIREMENTS[def.id] ?? ['An official API integration']).map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              <p className="priv-line subtle">
                LMRU never asks for a password, an API key or a token. This card stays inactive until
                a real integration exists.
              </p>
            </>
          ) : def.access === 'internal' ? (
            <p className="priv-line">
              <CheckCircle2 size={13} color="var(--success)" /> No permission needed — these records
              live inside LMRU.
            </p>
          ) : (
            <p className="priv-line">
              No system permission is involved. The operating system’s file picker gives LMRU access
              to the one file you choose, and nothing else.
            </p>
          )}
        </section>

        {/* ---- imported items ---- */}
        <section className="card src-section" data-section="items">
          <h3 className="priv-title">
            <Plug size={15} color="var(--blue)" /> Imported items
          </h3>
          <p className="priv-line subtle">
            Remove an item to exclude it from LMRU — it disappears from search, Ask and the timeline.
          </p>
          <ImportedItemsList
            items={items}
            onOpenMemory={openMemory}
            onRemove={(item) => void removeItem(item)}
            emptyCopy={
              def.id === 'reminders'
                ? 'Nothing imported — LMRU reads your reminder records directly. Open Reminders to see them.'
                : 'Nothing has been imported from this source yet.'
            }
          />
          {items.length > 0 && (
            <p className="priv-note">
              Removing a memory here never deletes the original file from your phone.
            </p>
          )}
        </section>

        {/* ---- actions ---- */}
        <section className="card src-section">
          <h3 className="priv-title">
            <Plug size={15} color="var(--blue)" /> Manage
          </h3>

          <div className="src-actions src-actions-wrap">
            {canPick && <ImportFilesButton def={def} onResult={afterImport} variant="primary" size="md" />}
            {def.access === 'share' && (
              <Button variant={items.length ? 'secondary' : 'primary'} onClick={() => setLinkOpen(true)}>
                <Link2 size={15} /> Add a link
              </Button>
            )}
            {isPausable && state.status !== 'paused' && (
              <Button variant="secondary" disabled={busy} onClick={() => void act('pause')}>
                <Pause size={15} /> Pause imports
              </Button>
            )}
            {isPausable && (state.status === 'paused' || state.paused) && (
              <Button variant="secondary" disabled={busy} onClick={() => void act('resume')}>
                <Play size={15} /> Resume imports
              </Button>
            )}
            {isPausable && state.status !== 'not-connected' && (
              <Button variant="secondary" disabled={busy} onClick={() => void act('disconnect')}>
                <Plug size={15} /> Disconnect
              </Button>
            )}
            {items.length > 0 && (
              <Button variant="danger" disabled={busy} onClick={() => setConfirmDelete(true)}>
                <Trash2 size={15} /> Delete imported memories
              </Button>
            )}
          </div>

          {!canPick && !isPausable && def.access !== 'share' && (
            <p className="priv-line subtle">
              {def.statusNote
                ? `${def.statusNote}. ${def.blockedReason ?? ''}`
                : 'No action is available for this source in this build.'}
            </p>
          )}

          {isPausable && state.status === 'not-connected' && items.length === 0 && (
            <p className="priv-line subtle">
              Not connected yet — import a file{def.access === 'share' ? '' : ' or connect'} to start.
            </p>
          )}

          {isPausable && state.status === 'not-connected' && items.length > 0 && (
            <p className="priv-line subtle">
              Disconnected. The {items.length} {items.length === 1 ? 'memory' : 'memories'} imported
              earlier are kept and no new imports will happen.
            </p>
          )}
        </section>

        {def.nativePermission && (
          <section className="card src-section src-native">
            <h3 className="priv-title">
              <Smartphone size={15} color="var(--warning)" /> Native Android requirements
            </h3>
            <ul className="src-limits">
              {NATIVE_SOURCE_REQUIREMENTS.slice(0, 5).map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </section>
        )}

        <p className="src-footer">
          <AlertTriangle size={12} /> Deleting a memory inside LMRU does not delete its original file
          from your phone.
        </p>

        <Button variant="secondary" onClick={goBack}>
          <ArrowLeft size={15} /> Back to sources
        </Button>
      </div>

      <LinkSheet open={linkOpen} onClose={() => setLinkOpen(false)} onSaved={afterImport} />

      <DangerConfirmSheet
        open={confirmDelete}
        title={`Delete memories imported from ${def.name}?`}
        body={`This deletes ${items.length} ${items.length === 1 ? 'memory' : 'memories'} from your library. Original files on your device are not deleted, and the source stays as it is.`}
        confirmLabel="Delete imported"
        busy={busy}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => void deleteAll()}
      />
    </div>
  );
}
