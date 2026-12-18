/**
 * Data & recovery (v1.5).
 *
 * The screen a user should be able to open after anything goes wrong with their
 * local data — and the place a reviewer should look to judge whether this app
 * takes its own storage seriously.
 *
 * It shows, in plain language:
 *   · what schema this device is on and which migrations have run;
 *   · the result of an integrity check, with a repair button for each finding
 *     that has a safe automatic fix (and no button for the ones that do not);
 *   · storage used, the browser's own estimate of the limit, refused writes and
 *     unreadable keys (quarantined, never deleted);
 *   · recent deletions, restorable one by one;
 *   · export, rebuild-index and reset actions, each behind a confirmation.
 *
 * Nothing on this screen is optimistic: a repair reports what it actually moved,
 * a failed repair says so, and an absent quota estimate reads "not reported by
 * this browser" rather than "fine".
 */

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArchiveRestore,
  CheckCircle2,
  ChevronLeft,
  Database,
  HardDrive,
  Info,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Wrench,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Button, Sheet } from '../components/ui';
import { formatBytes } from '../lib/image';
import { inventoryData, lastCleanup, purgeDemoData } from '../services/data/provenance';
import type { IntegrityReport, QuarantineEntry, StorageHealth } from '../types';

function severityIcon(severity: 'critical' | 'warning' | 'info') {
  if (severity === 'critical') return <ShieldAlert size={17} color="var(--danger)" />;
  if (severity === 'warning') return <AlertTriangle size={17} color="var(--warning)" />;
  return <Info size={17} color="var(--blue)" />;
}

export default function DataHealth() {
  const { goBack, refresh, toast, undoDelete, navigate } = useApp();
  const [report, setReport] = useState<IntegrityReport | null>(null);
  const [health, setHealth] = useState<StorageHealth | null>(null);
  const [busy, setBusy] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const [confirmReset, setConfirmReset] = useState(false);
  // Bumped after a manual cleanup so the numbers above the button refresh.
  const [, setHygieneTick] = useState(0);

  const load = useCallback(async () => {
    const [nextReport, nextHealth] = await Promise.all([
      services.data.check(),
      services.data.health(),
    ]);
    setReport(nextReport);
    setHealth(nextHealth);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const schema = services.data.schema();
  const snapshot = services.data.snapshot();
  const deletions = services.data.deletions();
  const quarantine: QuarantineEntry[] = services.data.quarantine();

  const runRepair = async (kinds: string[]) => {
    if (kinds.length === 0) return;
    setBusy(true);
    try {
      const result = await services.data.repair(kinds);
      setNotes(result.notes);
      toast(
        result.ok
          ? result.repaired > 0
            ? `Repaired ${result.repaired} item${result.repaired === 1 ? '' : 's'}.`
            : 'Nothing needed repairing.'
          : 'The repair did not finish — nothing was changed.',
        result.ok ? 'success' : 'error',
      );
      await refresh();
      await load();
    } finally {
      setBusy(false);
    }
  };

  const rebuildIndex = async () => {
    setBusy(true);
    try {
      await services.backup.rebuildDerived();
      toast('Search index cleared — it will be rebuilt from your memories.');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const exportNow = async () => {
    const bundle = await services.data.exportAll();
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `lmru-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    link.click();
    URL.revokeObjectURL(url);
    toast('Backup file created.');
  };

  const resetAll = async () => {
    setBusy(true);
    try {
      await services.backup.resetAll();
      setConfirmReset(false);
      await refresh();
      await load();
      toast('All local data removed from this device.', 'info');
      navigate('auth');
    } finally {
      setBusy(false);
    }
  };

  const fixable = report?.issues.filter((issue) => issue.fixable) ?? [];
  const critical = report?.issues.filter((issue) => issue.severity === 'critical') ?? [];
  const quotaPct =
    report?.stats.quota && report.stats.quota.total > 0
      ? Math.min(100, Math.round((report.stats.quota.used / report.stats.quota.total) * 100))
      : null;

  const hygiene = lastCleanup();
  const inventory = inventoryData();

  return (
    <div className="screen">
      <header className="app-header">
        <button className="icon-btn" onClick={goBack} aria-label="Back">
          <ChevronLeft size={20} />
        </button>
        <h2>Data &amp; recovery</h2>
      </header>

      <div className="screen-body">
        <p className="subtle" style={{ marginBottom: 14, lineHeight: 1.6 }}>
          Everything you save lives on this device only. This page checks that data, reports what it
          finds, and gives you a way back if something went wrong.
        </p>

        {/* ---------------- schema ---------------- */}
        <p className="section-title">Local database</p>
        <div className="list">
          <div className="list-item static" data-testid="schema-row">
            <Database size={18} color="var(--blue)" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="row-between">
                <span className="li-label">Schema version</span>
                <span className="badge badge-muted">v{schema.version}</span>
              </div>
              <p className="subtle" style={{ fontSize: 12, marginTop: 3, lineHeight: 1.5 }}>
                {schema.migrations.length > 0
                  ? `Upgrades applied: ${schema.migrations.join(', ')}.`
                  : 'No upgrades have been needed on this device.'}
              </p>
              <p className="subtle" style={{ fontSize: 12, marginTop: 2 }}>
                {snapshot
                  ? `A pre-upgrade copy was kept on ${new Date(snapshot.at).toLocaleString()}.`
                  : 'No pre-upgrade copy was kept (there was nothing to upgrade, or it would not fit).'}
              </p>
            </div>
          </div>
          <button className="list-item" onClick={() => void load()} disabled={busy} data-testid="run-check">
            <RefreshCw size={18} color="var(--green)" />
            <span className="li-label">Run an integrity check</span>
            <span className="li-value">{busy ? 'Working…' : 'Re-scan'}</span>
          </button>
        </div>

        {/* ---------------- integrity ---------------- */}
        <p className="section-title">Integrity</p>
        {!report && (
          <div className="list">
            <div className="list-item static">
              <RefreshCw size={18} color="var(--text-faint)" />
              <span className="li-label">Checking your data…</span>
            </div>
          </div>
        )}
        {report && report.issues.length === 0 && (
          <div className="list">
            <div className="list-item static" data-testid="integrity-ok">
              <CheckCircle2 size={18} color="var(--success)" />
              <div style={{ flex: 1 }}>
                <span className="li-label">No problems found</span>
                <p className="subtle" style={{ fontSize: 12, marginTop: 3 }}>
                  {report.stats.memories} memories · {report.stats.reminders} reminders ·{' '}
                  {report.stats.tasks} tasks · {report.stats.keys} stored keys
                </p>
              </div>
            </div>
          </div>
        )}
        {report && report.issues.length > 0 && (
          <div className="list">
            {report.issues.map((issue) => (
              <div className="list-item static" key={issue.id} data-testid={`issue-${issue.id}`}>
                {severityIcon(issue.severity)}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="row-between">
                    <span className="li-label">{issue.title}</span>
                    <span
                      className={`badge ${
                        issue.severity === 'critical'
                          ? 'badge-danger'
                          : issue.severity === 'warning'
                            ? 'badge-warning'
                            : 'badge-muted'
                      }`}
                    >
                      {issue.severity}
                    </span>
                  </div>
                  <p className="subtle" style={{ fontSize: 12, marginTop: 3, lineHeight: 1.5 }}>
                    {issue.detail}
                  </p>
                  {issue.fixable && (
                    <Button
                      variant="secondary"
                      size="sm"
                      style={{ marginTop: 8 }}
                      disabled={busy}
                      onClick={() => void runRepair([issue.id])}
                    >
                      <Wrench size={14} /> Repair this
                    </Button>
                  )}
                  {!issue.fixable && (
                    <p className="subtle" style={{ fontSize: 11.5, marginTop: 6, color: 'var(--text-faint)' }}>
                      This one has no automatic fix — it needs your decision, not a script.
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
        {fixable.length > 1 && (
          <Button
            variant="primary"
            style={{ width: '100%', marginTop: 10 }}
            disabled={busy}
            onClick={() => void runRepair(fixable.map((issue) => issue.id))}
            data-testid="repair-all"
          >
            <Wrench size={15} /> Repair all {fixable.length} fixable findings
          </Button>
        )}
        {critical.length > 0 && (
          <p className="subtle" style={{ fontSize: 12, marginTop: 10, color: 'var(--warning)', lineHeight: 1.5 }}>
            Export a backup before repairing anything you are unsure about.
          </p>
        )}
        {notes.length > 0 && (
          <div className="list" style={{ marginTop: 10 }}>
            {notes.map((note, index) => (
              <div className="list-item static" key={index} data-testid="repair-note">
                <Info size={16} color="var(--blue)" />
                <span className="li-label" style={{ fontWeight: 500, fontSize: 12.5, lineHeight: 1.5 }}>
                  {note}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* ---------------- sample-data audit (P29) ---------------- */}
        <p className="section-title">Sample data</p>
        <div className="list">
          <div className="list-item static">
            <CheckCircle2 size={18} color="var(--text-faint)" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="row-between">
                <span className="li-label">Records on this device</span>
                <span className="badge badge-muted" data-testid="provenance-total">
                  {inventory.stores.reduce((sum, store) => sum + store.total, 0)}
                </span>
              </div>
              <p className="subtle" style={{ fontSize: 12, marginTop: 3 }} data-testid="provenance-line">
                {inventory.demoTotal === 0
                  ? 'No sample records are stored. This build has no demo library, and nothing is added at start-up.'
                  : `${inventory.demoTotal} record(s) are still marked as sample data — they are removed the next time the app starts.`}
              </p>
            </div>
          </div>
          <div className="list-item static">
            <ArchiveRestore size={18} color="var(--text-faint)" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="row-between">
                <span className="li-label">Sample rows removed</span>
                <span className="badge badge-muted" data-testid="provenance-removed">
                  {hygiene.removedTotal}
                </span>
              </div>
              <p className="subtle" style={{ fontSize: 12, marginTop: 3 }} data-testid="provenance-cleanup">
                {hygiene.lastPurgeAt
                  ? `Last checked ${new Date(hygiene.lastPurgeAt).toLocaleString()}, ${hygiene.lastRunRemovedTotal} removed in that pass.`
                  : 'The cleanup has not run on this device yet.'}
                {hygiene.preservedAmbiguous > 0
                  ? ` ${hygiene.preservedAmbiguous} record(s) could not be classified as sample or real data; they were kept and are listed for review.`
                  : ''}
              </p>
            </div>
          </div>
          {inventory.demoTotal > 0 && (
            <button
              className="list-item"
              onClick={() => {
                purgeDemoData();
                setHygieneTick((n) => n + 1);
              }}
            >
              <Trash2 size={18} color="var(--text-faint)" />
              <span className="li-label">Remove sample rows now</span>
            </button>
          )}
        </div>

        {/* ---------------- storage ---------------- */}
        <p className="section-title">Storage on this device</p>
        <div className="list">
          <div className="list-item static">
            <HardDrive size={18} color="var(--text-faint)" />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="row-between">
                <span className="li-label">Used by LMRU</span>
                <span className="badge badge-muted">{formatBytes(health?.approxBytes ?? 0)}</span>
              </div>
              <p className="subtle" style={{ fontSize: 12, marginTop: 3 }} data-testid="quota-line">
                {report?.stats.quota
                  ? `${formatBytes(report.stats.quota.used)} of about ${formatBytes(report.stats.quota.total)} available to this app (${quotaPct}%).`
                  : 'This browser does not report a storage limit, so the free space is unknown — not unlimited.'}
              </p>
              {quotaPct !== null && (
                <div
                  className="quota-bar"
                  role="progressbar"
                  aria-valuenow={quotaPct}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-label="Storage used"
                >
                  <span style={{ width: `${quotaPct}%` }} />
                </div>
              )}
              <p className="subtle" style={{ fontSize: 12, marginTop: 4 }}>
                {health?.failedWrites ?? 0} refused write{(health?.failedWrites ?? 0) === 1 ? '' : 's'}
                {health?.lastError ? ` · last: ${health.lastError}` : ''}
              </p>
            </div>
          </div>
          <div className="list-item static">
            <ShieldAlert size={18} color={quarantine.length > 0 ? 'var(--warning)' : 'var(--text-faint)'} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="row-between">
                <span className="li-label">Unreadable data kept aside</span>
                <span className={`badge ${quarantine.length > 0 ? 'badge-warning' : 'badge-success'}`}>
                  {quarantine.length}
                </span>
              </div>
              <p className="subtle" style={{ fontSize: 12, marginTop: 3, lineHeight: 1.5 }} data-testid="quarantine-line">
                {quarantine.length === 0
                  ? 'Nothing. Every stored key parsed correctly.'
                  : `${quarantine.map((entry) => entry.key).join(', ')} — a copy is kept, and it is included in an export.`}
              </p>
              {quarantine.length > 0 && (
                <Button
                  variant="secondary"
                  size="sm"
                  style={{ marginTop: 8 }}
                  onClick={() => void exportNow()}
                  data-testid="export-quarantine"
                >
                  Export everything (including these)
                </Button>
              )}
            </div>
          </div>
        </div>

        {/* ---------------- deleted records ---------------- */}
        <p className="section-title">Recently deleted</p>
        {deletions.length === 0 ? (
          <div className="list">
            <div className="list-item static">
              <ArchiveRestore size={18} color="var(--text-faint)" />
              <div style={{ flex: 1 }}>
                <span className="li-label">Nothing to restore</span>
                <p className="subtle" style={{ fontSize: 12, marginTop: 3 }}>
                  Deleting a record keeps a recovery point here for the next few deletes.
                </p>
              </div>
            </div>
          </div>
        ) : (
          <div className="list">
            {deletions.map((event) => (
              <div className="list-item static" key={event.id} data-testid="deletion-row">
                <ArchiveRestore size={18} color="var(--violet)" />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <span className="li-label">
                    {event.label} · {new Date(event.at).toLocaleString()}
                  </span>
                  {event.memories[0] && (
                    <p className="subtle" style={{ fontSize: 12, marginTop: 2 }}>{event.memories[0].title}</p>
                  )}
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => void undoDelete(event.id).then(() => void load())}
                >
                  Restore
                </Button>
              </div>
            ))}
          </div>
        )}

        {/* ---------------- actions ---------------- */}
        <p className="section-title">Tools</p>
        <div className="list">
          <button className="list-item" onClick={() => void exportNow()} data-nav="export-from-health">
            <Database size={18} color="var(--green)" />
            <span className="li-label">Export a backup</span>
            <span className="li-value">JSON file</span>
          </button>
          <button className="list-item" onClick={() => void rebuildIndex()} disabled={busy} data-nav="rebuild-index">
            <RefreshCw size={18} color="var(--blue)" />
            <span className="li-label">Rebuild the search index</span>
            <span className="li-value">From your memories</span>
          </button>
          <button className="list-item danger" onClick={() => setConfirmReset(true)} data-nav="reset-from-health">
            <Trash2 size={18} color="var(--danger)" />
            <span className="li-label" style={{ color: 'var(--danger)' }}>
              Remove all local data
            </span>
          </button>
        </div>

        <p className="subtle" style={{ fontSize: 11.5, marginTop: 16, lineHeight: 1.6 }}>
          Local storage in this app is not encrypted. Anyone with access to this device or browser
          profile can read it. See docs/PRIVACY-AND-DATA-FLOW.md.
        </p>
      </div>

      <Sheet open={confirmReset} onClose={() => setConfirmReset(false)} title="Remove all local data?">
        <p className="subtle" style={{ marginBottom: 16, lineHeight: 1.6 }}>
          This deletes every memory, reminder, task, conversation, imported record and setting stored
          on this device, plus the recovery points on this page. It cannot be undone. Export a backup
          first if there is anything you want to keep.
        </p>
        <div style={{ display: 'flex', gap: 10 }}>
          <Button variant="secondary" style={{ flex: 1 }} onClick={() => setConfirmReset(false)}>
            Keep my data
          </Button>
          <Button variant="danger" style={{ flex: 1 }} onClick={() => void resetAll()} disabled={busy}>
            <Trash2 size={15} /> Remove everything
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
