/**
 * Sources & Connections Centre.
 *
 * One screen, three honest tabs:
 *   • Sources  — every known source, grouped, with its real status and actions.
 *   • Activity — only events that actually happened, newest first.
 *   • Privacy  — what LMRU can access, what it holds, and the controls to stop
 *                or delete it.
 *
 * Nothing on this screen is optimistic: statuses come from the connection
 * manager (derived from real imports), counts from the repository, and every
 * action either works or explains why it cannot.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Plug, ShieldCheck, Smartphone, Sparkles } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Header } from '../components/chrome';
import { Button, DemoNotice } from '../components/ui';
import {
  ActivityList,
  DangerConfirmSheet,
  ExplainerSheet,
  LinkSheet,
  PermissionSheet,
  PrivacyPanel,
  SourceCard,
  groupIcon,
} from '../components/sources';
import type {
  ImportEvent,
  ImportedItem,
  SourceDefinition,
  SourceGroup,
  SourceId,
  SourceState,
} from '../types';
import type { ImportResult, PrivacySummary } from '../services/interfaces';

type Tab = 'sources' | 'activity' | 'privacy';

export default function Sources() {
  const { toast, refresh, goBack, openMemory, openSource, signOut, openContacts, openCalendar } = useApp();

  const [tab, setTab] = useState<Tab>('sources');
  const [groups, setGroups] = useState<SourceGroup[]>([]);
  const [states, setStates] = useState<Record<string, SourceState>>({});
  const [events, setEvents] = useState<ImportEvent[]>([]);
  const [items, setItems] = useState<ImportedItem[]>([]);
  const [summary, setSummary] = useState<PrivacySummary | null>(null);
  const [loading, setLoading] = useState(true);

  const [permissionFor, setPermissionFor] = useState<SourceDefinition | null>(null);
  const [explainFor, setExplainFor] = useState<SourceDefinition | null>(null);
  const [linkOpen, setLinkOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [busy, setBusy] = useState(false);
  /**
   * v1.9: the two sources that are real on this device but live on their own
   * screens. The panel below reports what those services actually hold — it is not
   * the connection-manager's v1.3 placeholder state.
   */
  const [deviceSources, setDeviceSources] = useState<
    { id: 'contacts' | 'calendar'; name: string; available: boolean; granted: boolean; imported: number; lastSync: string | null; note: string }[]
  >([]);

  const loadDeviceSources = useCallback(async () => {
    const [contactsCap, contactsStats, calendarCap, calendarStats] = await Promise.all([
      services.contacts.capability(),
      services.contacts.stats(),
      services.calendar.capability(),
      services.calendar.stats(),
    ]);
    setDeviceSources([
      {
        id: 'contacts',
        name: 'Contacts',
        available: contactsCap.available,
        granted: contactsCap.canRead,
        imported: contactsStats.contacts,
        lastSync: contactsStats.lastSyncAt,
        note: contactsCap.available
          ? contactsCap.canRead
            ? 'Read-only. Only the contacts you selected were copied.'
            : 'Needs contacts permission — nothing has been read.'
          : contactsCap.reason ?? 'No address book to read on this device.',
      },
      {
        id: 'calendar',
        name: 'Calendar',
        available: calendarCap.available,
        granted: calendarCap.canRead,
        imported: calendarStats.events,
        lastSync: calendarStats.lastSyncAt,
        note: calendarCap.available
          ? calendarStats.selectedCalendars > 0
            ? `${calendarStats.selectedCalendars} calendar${calendarStats.selectedCalendars === 1 ? '' : 's'} selected, read-only.`
            : 'Needs a calendar switched on — nothing has been read.'
          : calendarCap.reason ?? 'No calendar provider on this device.',
      },
    ]);
  }, []);

  const load = useCallback(async () => {
    void loadDeviceSources();
    const [groupList, stateList, eventList, itemList, privacySummary] = await Promise.all([
      services.sources.groups(),
      services.connections.list(),
      services.importHistory.list(60),
      services.sourceData.listAll(),
      services.privacy.summary(),
    ]);
    setGroups(groupList);
    setStates(Object.fromEntries(stateList.map((s) => [s.id, s])));
    setEvents(eventList);
    setItems(itemList);
    setSummary(privacySummary);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const defs = useMemo(() => groups.flatMap((g) => g.sources), [groups]);
  const stateList = useMemo(() => defs.map((d) => states[d.id]).filter(Boolean), [defs, states]);

  const counts = useMemo(() => {
    const connected = stateList.filter((s) => s.status === 'connected').length;
    const needsPermission = stateList.filter((s) => s.status === 'permission-required').length;
    const comingSoon = stateList.filter(
      (s) => s.status === 'coming-soon' || s.status === 'unavailable',
    ).length;
    return { connected, needsPermission, comingSoon, total: stateList.length };
  }, [stateList]);

  const sourceNames = useMemo(
    () => Object.fromEntries(defs.map((d) => [d.id, d.name])),
    [defs],
  );

  /* ---------------- actions ---------------- */

  const afterImport = useCallback(
    async (result: ImportResult) => {
      toast(result.message, result.ok ? 'success' : result.skipped > 0 ? 'info' : 'error');
      await refresh();
      await load();
    },
    [toast, refresh, load],
  );

  const pause = async (id: SourceId) => {
    const outcome = await services.connections.pause(id);
    toast(outcome.message, outcome.ok ? 'info' : 'error');
    await load();
  };

  const resume = async (id: SourceId) => {
    const outcome = await services.connections.resume(id);
    toast(outcome.message, outcome.ok ? 'success' : 'error');
    await load();
  };

  /** Remove exactly one imported record — never the whole source. */
  const removeItem = async (item: ImportedItem) => {
    await services.memories.remove(item.memoryId);
    await services.sourceData.forgetMemory(item.memoryId);
    await services.importHistory.record({
      sourceId: item.sourceId,
      type: 'memory-deleted',
      message: `“${item.originalName}” deleted from your library. The original file was not touched.`,
      count: 1,
    });
    toast('Removed from LMRU. Your original file is untouched.', 'info');
    await refresh();
    await load();
  };

  const exportData = async () => {
    const { filename, json, bytes } = await services.privacy.exportData();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast(`Exported ${filename} (${Math.max(1, Math.round(bytes / 1024))} KB) to your downloads.`);
  };

  const deleteImported = async () => {
    setBusy(true);
    try {
      const result = await services.privacy.deleteImported();
      setConfirmDelete(false);
      toast(result.message, result.deleted > 0 ? 'success' : 'info');
      await refresh();
      await load();
    } finally {
      setBusy(false);
    }
  };

  const wipe = async () => {
    setBusy(true);
    try {
      await services.privacy.deleteAllLocalData();
      setConfirmWipe(false);
      toast('All local data deleted.', 'info');
      await signOut();
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- render ---------------- */

  const pausedAll = summary?.pausedAll ?? false;

  return (
    <div className="screen sources-screen">
      <Header title="Sources" onBack={goBack} showNotifications={false} />
      <div className="screen-body">
        <section className="src-hero">
          <span className="src-hero-icon">
            <Plug size={20} />
          </span>
          <div>
            <h2>What LMRU can remember for you</h2>
            <p>
              LMRU only reads what you hand it. Nothing is scanned in the background, and every
              import stays on this device.
            </p>
          </div>
        </section>

        <div className="src-stats">
          <div className="src-stat">
            <strong>{counts.connected}</strong>
            <span>Connected</span>
          </div>
          <div className="src-stat">
            <strong>{counts.needsPermission}</strong>
            <span>Need permission</span>
          </div>
          <div className="src-stat">
            <strong>{counts.comingSoon}</strong>
            <span>Not available</span>
          </div>
        </div>

        {pausedAll && (
          <div className="src-banner" data-banner="paused-all">
            <ShieldCheck size={15} />
            <span>
              All future imports are paused. Existing memories are kept.
            </span>
            <button
              className="src-banner-action"
              onClick={async () => {
                await services.connections.setGlobalPause(false);
                toast('Future imports resumed.', 'info');
                await load();
              }}
            >
              Resume
            </button>
          </div>
        )}

        <div className="src-tabs" role="tablist" aria-label="Sources sections">
          <button
            role="tab"
            aria-selected={tab === 'sources'}
            className={`src-tab ${tab === 'sources' ? 'on' : ''}`}
            data-tab="sources"
            onClick={() => setTab('sources')}
          >
            Sources
          </button>
          <button
            role="tab"
            aria-selected={tab === 'activity'}
            className={`src-tab ${tab === 'activity' ? 'on' : ''}`}
            data-tab="activity"
            onClick={() => setTab('activity')}
          >
            Activity
            {events.length > 0 && <span className="src-tab-count">{events.length}</span>}
          </button>
          <button
            role="tab"
            aria-selected={tab === 'privacy'}
            className={`src-tab ${tab === 'privacy' ? 'on' : ''}`}
            data-tab="privacy"
            onClick={() => setTab('privacy')}
          >
            Privacy
          </button>
        </div>

        {tab === 'sources' && (
          <>
            {/* v1.9: what is actually connected on this phone, with real counts. */}
            {deviceSources.length > 0 && (
              <section className="src-group" data-group="device" aria-label="On this device">
                <div className="src-group-head">
                  <span className="src-group-icon">
                    <Smartphone size={15} />
                  </span>
                  <div>
                    <h3>On this device</h3>
                    <p>Read-only sources with their own screens and their own controls</p>
                  </div>
                </div>
                <div className="src-cards">
                  {deviceSources.map((source) => (
                    <div key={source.id} className="card" style={{ padding: 14 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <strong style={{ fontSize: 14 }}>{source.name}</strong>
                        <span className={`chip ${source.granted ? 'ok' : ''}`}>
                          {source.granted ? 'connected' : source.available ? 'permission required' : 'unsupported'}
                        </span>
                      </div>
                      <p className="subtle" style={{ fontSize: 12, margin: '6px 0 0' }}>{source.note}</p>
                      <p className="subtle" style={{ fontSize: 11, margin: '4px 0 0' }}>
                        {source.imported} record{source.imported === 1 ? '' : 's'} held ·{' '}
                        {source.lastSync ? `last read ${new Date(source.lastSync).toLocaleString()}` : 'never read'}
                      </p>
                      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => (source.id === 'contacts' ? openContacts() : openCalendar())}
                        >
                          Open {source.name.toLowerCase()}
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {loading ? (
              <div className="skeleton-list">
                <div className="skel-row" />
                <div className="skel-row" />
                <div className="skel-row" />
              </div>
            ) : (
              groups.map((group) => (
                <section key={group.id} className="src-group" data-group={group.id}>
                  <div className="src-group-head">
                    <span className="src-group-icon">{groupIcon(group.id)}</span>
                    <div>
                      <h3>{group.label}</h3>
                      <p>{group.hint}</p>
                    </div>
                  </div>
                  <div className="src-cards">
                    {group.sources.map((def) => {
                      const state = states[def.id];
                      if (!state) return null;
                      return (
                        <SourceCard
                          key={def.id}
                          def={def}
                          state={state}
                          onConnect={() => setPermissionFor(def)}
                          onManage={() => openSource(def.id)}
                          onImportResult={afterImport}
                          onPause={() => void pause(def.id)}
                          onResume={() => void resume(def.id)}
                          onExplain={() => setExplainFor(def)}
                          onAddLink={() => setLinkOpen(true)}
                          onOpenBuiltIn={() => openSource(def.id)}
                        />
                      );
                    })}
                  </div>
                </section>
              ))
            )}

            <DemoNotice>
              Browser build: Android permissions and Google APIs are not available here, so those
              cards explain what a native build would need instead of pretending to connect.
            </DemoNotice>
          </>
        )}

        {tab === 'activity' && (
          <section className="src-group">
            <div className="src-group-head">
              <span className="src-group-icon">
                <Sparkles size={15} />
              </span>
              <div>
                <h3>Import activity</h3>
                <p>Recorded on this device as things actually happen</p>
              </div>
            </div>
            <ActivityList events={events} sourceNames={sourceNames} />
          </section>
        )}

        {tab === 'privacy' && (
          <PrivacyPanel
            summary={summary}
            onRefresh={() => void load()}
            onExport={() => void exportData()}
            onDeleteImported={() => setConfirmDelete(true)}
            onWipe={() => setConfirmWipe(true)}
            items={items}
            onOpenMemory={openMemory}
            onRemoveItem={(item) => void removeItem(item)}
          />
        )}

        <p className="src-footer">
          <Smartphone size={12} /> Android permissions need the native build. No Google account is
          connected and no credentials are ever requested.
        </p>
      </div>

      <PermissionSheet
        open={permissionFor !== null}
        def={permissionFor}
        onClose={() => setPermissionFor(null)}
        onChanged={() => void load()}
        onImportResult={afterImport}
      />

      <ExplainerSheet
        open={explainFor !== null}
        def={explainFor}
        onClose={() => setExplainFor(null)}
        onAddLink={() => {
          setExplainFor(null);
          setLinkOpen(true);
        }}
        onImportResult={afterImport}
      />

      <LinkSheet open={linkOpen} onClose={() => setLinkOpen(false)} onSaved={afterImport} />

      <DangerConfirmSheet
        open={confirmDelete}
        title="Delete imported memories?"
        body={`This deletes ${summary?.importedTotal ?? 0} imported ${summary?.importedTotal === 1 ? 'memory' : 'memories'} from LMRU. The original files on your device are not deleted, and the sources stay connected.`}
        confirmLabel="Delete imported"
        busy={busy}
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => void deleteImported()}
      />

      <DangerConfirmSheet
        open={confirmWipe}
        title="Delete all local data?"
        body="This removes every memory, reminder, task, source and activity record stored in this browser and signs you out. There is no cloud copy and it cannot be undone."
        confirmLabel="Delete everything"
        requireWord="DELETE"
        busy={busy}
        onClose={() => setConfirmWipe(false)}
        onConfirm={() => void wipe()}
      />
    </div>
  );
}

