/**
 * Phone gallery — P28.
 *
 * The screen that finally lets a person see what this build can and cannot do
 * with their photos. It is built around one rule: **never show a number the
 * phone did not give**. Every count on this page is either read from MediaStore,
 * counted from the encrypted index, or shown as a sentence explaining why it is
 * missing.
 *
 * What it does:
 *   · shows the access ladder in plain words, and offers the two legal ways in
 *     (whole gallery / system picker) plus Settings, without ever prompting by
 *     itself;
 *   · shows MediaStore's own total when it will answer, and says so when it will
 *     not;
 *   · runs the existing P27 scanner with pause / resume / cancel and reports the
 *     real items-processed number as it goes;
 *   · shows the encrypted index's contents by status, and the picked-photo ledger
 *     kept separately.
 *
 * What it deliberately does not do: read a photo's contents, create fake items,
 * scan in the background, or claim a scan finished when it stopped early.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock3,
  Database,
  FolderOpen,
  Image as ImageIcon,
  Lock,
  Pause,
  Play,
  RefreshCw,
  Settings as SettingsIcon,
  ShieldCheck,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import { Header } from '../components/chrome';
import { Button } from '../components/ui';
import { useApp } from '../store/AppContext';
import {
  ACCESS_COPY,
  SCAN_STATUS_COPY,
  askForGalleryAccess,
  cancelGalleryScan,
  openAndroidAppSettings,
  pauseGalleryScan,
  pickPhotosFromDevice,
  readGalleryReadout,
  resumeGalleryScan,
  scanGate,
  startGalleryScan,
  type GalleryReadout,
} from '../services/gallery/ui';
import { clearImports, recordPicked, removeImport } from '../services/gallery/imports';
import { STATUS_COPY } from '../services/gallery/sync';
import { formatBytes } from '../lib/image';

/**
 * A manual run is bounded on purpose: it stops after this many items and says so.
 * The cursor is kept, so the next run continues instead of starting over.
 */
const RUN_LIMIT = 500;

function relativeTime(iso: string | null): string {
  if (!iso) return 'never';
  const when = new Date(iso).getTime();
  if (!Number.isFinite(when)) return 'unknown';
  const minutes = Math.round((Date.now() - when) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

export default function Gallery() {
  const { goBack, toast } = useApp();
  const [readout, setReadout] = useState<GalleryReadout | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [liveProcessed, setLiveProcessed] = useState<number | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    const next = await readGalleryReadout();
    if (alive.current) setReadout(next);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const onAllowFull = async () => {
    setBusy('allow');
    try {
      const access = await askForGalleryAccess();
      if (access.level === 'full') toast('Gallery access granted.');
      else if (access.level === 'partial') toast('You allowed selected photos only. You can pick more any time.');
      else if (access.level === 'permanently-denied') toast('Blocked in Settings — open Settings to allow photos.', 'info');
      else toast(access.reason, 'info');
      await refresh();
    } finally {
      setBusy(null);
    }
  };

  const onPick = async () => {
    setBusy('pick');
    setPickError(null);
    try {
      const picked = await pickPhotosFromDevice(true);
      if (!picked.ok) {
        setPickError(picked.message);
        return;
      }
      if (picked.items.length === 0) {
        toast('Nothing was picked.', 'info');
        return;
      }
      const result = recordPicked(picked.items);
      if (!result.stored) {
        toast('The vault is locked, so the pick could not be saved to the ledger.', 'error');
      } else if (result.added === 0) {
        toast(`Already in your import list (${result.duplicates} duplicate${result.duplicates === 1 ? '' : 's'}).`, 'info');
      } else {
        toast(`Added ${result.added} photo${result.added === 1 ? '' : 's'} to the import list.`);
      }
      await refresh();
    } finally {
      setBusy(null);
    }
  };

  const onSettings = async () => {
    const opened = await openAndroidAppSettings();
    if (!opened) toast('App settings are not available here.', 'info');
  };

  const onScan = async (mode: 'start' | 'resume') => {
    if (!readout) return;
    const gate = scanGate(readout.access, readout);
    if (!gate.ok && mode === 'start') {
      toast(gate.reason, 'info');
      return;
    }
    setRunning(true);
    setLiveProcessed(0);
    try {
      const summary = await startGalleryScan({
        maxItems: RUN_LIMIT,
        onProgress: (progress) => {
          if (alive.current) setLiveProcessed(progress.itemsDiscovered);
        },
      });
      const label =
        summary.status === 'complete'
          ? 'Scan finished — the whole library was read.'
          : summary.status === 'partial'
            ? 'Scan stopped early. Run again to continue.'
            : summary.status === 'blocked'
              ? `Scan blocked: ${summary.blockedReason ?? 'not permitted'}`
              : `Scan ${summary.status}.`;
      toast(label, summary.status === 'blocked' ? 'error' : 'success');
    } catch {
      toast('The scan could not run.', 'error');
    } finally {
      if (alive.current) {
        setRunning(false);
        setLiveProcessed(null);
      }
      await refresh();
    }
  };

  if (!readout) {
    return (
      <div className="screen">
        <Header title="Phone gallery" onBack={goBack} showNotifications={false} />
        <div className="screen-body">
          <p className="gal-loading">Reading what this device allows…</p>
        </div>
      </div>
    );
  }

  const { access, capability, count, countExact, index, scan, control, imports, importStats } = readout;
  const gate = scanGate(access, readout);
  const processed = liveProcessed ?? scan.itemsDiscovered;

  return (
    <div className="screen">
      <Header title="Phone gallery" onBack={goBack} showNotifications={false} />

      <div className="screen-body gal-body">
        {/* ---------- what this is ---------- */}
        <section className="gal-intro">
          <h1 className="lib-title">Photos on this phone</h1>
          <p className="lib-sub">
            LMRU can list the photos and screenshots you allow it to see, and keep a private index of
            what it found. It does not read what is inside a picture in this build.
          </p>
        </section>

        {/* ---------- permission ---------- */}
        <section className="gal-card" aria-labelledby="gal-perm-title">
          <div className="gal-card-head">
            <span className="gal-icon" style={{ background: 'rgba(79,124,255,0.14)', color: '#4f7cff' }}>
              <ShieldCheck size={17} />
            </span>
            <h2 id="gal-perm-title">Gallery access</h2>
          </div>

          <div className="gal-row" data-testid="gal-access">
            <span className="gal-row-label">Right now</span>
            <strong className="gal-row-value" data-testid="gal-access-level">
              {ACCESS_COPY[access.level]}
            </strong>
          </div>
          <p className="gal-note" data-testid="gal-access-reason">
            {access.reason}
          </p>

          {capability && (
            <p className="gal-note" data-testid="gal-capability">
              Android {capability.sdkInt} · {capability.canQuery ? 'can query the gallery' : 'cannot query the gallery'}
              {capability.partial ? ' · selected photos only' : ''}
            </p>
          )}
          {readout.capabilityMissing && (
            <p className="gal-note gal-note-warn" data-testid="gal-capability-missing">
              {readout.capabilityMissing.message}
            </p>
          )}

          <div className="gal-actions">
            <Button onClick={onAllowFull} disabled={busy !== null || access.level === 'unavailable'}>
              {busy === 'allow' ? 'Asking…' : 'Allow gallery access'}
            </Button>
            <Button variant="ghost" onClick={onPick} disabled={busy !== null} data-testid="gal-pick">
              <Camera size={15} /> Choose photos
            </Button>
            <Button variant="ghost" onClick={onSettings} data-testid="gal-settings">
              <SettingsIcon size={15} /> Android settings
            </Button>
            <Button variant="ghost" onClick={() => void refresh()} data-testid="gal-recheck">
              <RefreshCw size={15} /> Check again
            </Button>
          </div>

          <p className="gal-fineprint">
            Revoking access is done in Android settings; LMRU never asks for more than you granted, and a
            revocation deletes nothing you saved.
          </p>
        </section>

        {/* ---------- counts ---------- */}
        <section className="gal-card" aria-labelledby="gal-count-title">
          <div className="gal-card-head">
            <span className="gal-icon" style={{ background: 'rgba(56,189,248,0.14)', color: '#38bdf8' }}>
              <ImageIcon size={17} />
            </span>
            <h2 id="gal-count-title">What is there</h2>
          </div>

          <div className="gal-stats">
            <div className="gal-stat">
              <span className="gal-stat-value" data-testid="gal-count">
                {count === null ? '—' : count.toLocaleString('en-IN')}
              </span>
              <span className="gal-stat-label">
                photos LMRU can see{count === null ? ' — unknown' : countExact ? ' (screenshots included)' : ' (reported)'}
              </span>
            </div>
            <div className="gal-stat">
              <span className="gal-stat-value" data-testid="gal-indexed">
                {index.total.toLocaleString('en-IN')}
              </span>
              <span className="gal-stat-label">in your private index</span>
            </div>
            <div className="gal-stat">
              <span className="gal-stat-value" data-testid="gal-imported">{importStats.total}</span>
              <span className="gal-stat-label">chosen by you</span>
            </div>
          </div>

          {count === null && readout.countMissing && (
            <p className="gal-note" data-testid="gal-count-missing">
              {readout.countMissing.message}
            </p>
          )}
          {index.total > 0 && (
            <ul className="gal-status-list" data-testid="gal-index-status">
              {(Object.keys(STATUS_COPY) as Array<keyof typeof STATUS_COPY>)
                .filter((status) => index.byStatus[status] > 0)
                .map((status) => (
                  <li key={status}>
                    <span>{STATUS_COPY[status]}</span>
                    <strong>{index.byStatus[status]}</strong>
                  </li>
                ))}
            </ul>
          )}
          <p className="gal-fineprint" data-testid="gal-index-fineprint">
            The index stores ids, names, sizes and dates — never the picture itself. {index.fingerprinted} of{' '}
            {index.total} entries carry a full SHA-256 fingerprint.
          </p>
        </section>

        {/* ---------- discovery run ---------- */}
        <section className="gal-card" aria-labelledby="gal-scan-title">
          <div className="gal-card-head">
            <span className="gal-icon" style={{ background: 'rgba(52,211,153,0.14)', color: '#34d399' }}>
              <Database size={17} />
            </span>
            <h2 id="gal-scan-title">Discovery</h2>
          </div>

          <div className="gal-row">
            <span className="gal-row-label">Status</span>
            <strong className="gal-row-value" data-testid="gal-scan-status">
              {SCAN_STATUS_COPY[scan.status]}
            </strong>
          </div>
          <div className="gal-stats gal-stats-tight">
            <div className="gal-stat">
              <span className="gal-stat-value" data-testid="gal-processed">{processed.toLocaleString('en-IN')}</span>
              <span className="gal-stat-label">items processed</span>
            </div>
            <div className="gal-stat">
              <span className="gal-stat-value">{scan.pagesProcessed}</span>
              <span className="gal-stat-label">pages read</span>
            </div>
            <div className="gal-stat">
              <span className="gal-stat-value" data-testid="gal-skipped">{scan.itemsSkipped}</span>
              <span className="gal-stat-label">already known</span>
            </div>
          </div>

          <div className="gal-row">
            <span className="gal-row-label">Last run</span>
            <span className="gal-row-value gal-muted" data-testid="gal-last-scan">
              {scan.lastScanAt ? relativeTime(scan.lastScanAt) : 'never'}
            </span>
          </div>
          <div className="gal-row">
            <span className="gal-row-label">Resumes from</span>
            <span className="gal-row-value gal-muted" data-testid="gal-cursor">
              {scan.cursor ? 'a saved position' : 'the newest photo'}
            </span>
          </div>

          {scan.blockedReason && (
            <p className="gal-note gal-note-warn" data-testid="gal-blocked">
              <AlertTriangle size={14} /> {scan.blockedReason}
            </p>
          )}

          <div className="gal-actions">
            {!running && !control.paused && (
              <Button onClick={() => void onScan('start')} disabled={!gate.ok} data-testid="gal-start">
                <Play size={15} /> Start discovery
              </Button>
            )}
            {!running && control.paused && (
              <Button
                onClick={() => {
                  resumeGalleryScan();
                  void onScan('resume');
                }}
                data-testid="gal-resume"
              >
                <Play size={15} /> Resume
              </Button>
            )}
            {running && (
              <Button
                variant="ghost"
                onClick={() => {
                  pauseGalleryScan();
                  toast('Pausing — this page keeps your place.', 'info');
                }}
                data-testid="gal-pause"
              >
                <Pause size={15} /> Pause
              </Button>
            )}
            <Button
              variant="ghost"
              onClick={() => {
                cancelGalleryScan();
                toast('Cancelling after the current page.', 'info');
              }}
              data-testid="gal-cancel"
            >
              <Square size={14} /> Cancel
            </Button>
          </div>

          {!gate.ok && (
            <p className="gal-note" data-testid="gal-gate-reason">
              {gate.reason}
            </p>
          )}
          <p className="gal-fineprint" data-testid="gal-run-limit">
            One run stops after {RUN_LIMIT} items and says so. Running it again continues from the saved
            position instead of starting over. Nothing is scheduled and nothing runs in the background.
          </p>
        </section>

        {/* ---------- picked photos ---------- */}
        <section className="gal-card" aria-labelledby="gal-pick-title">
          <div className="gal-card-head">
            <span className="gal-icon" style={{ background: 'rgba(167,139,250,0.14)', color: '#a78bfa' }}>
              <FolderOpen size={17} />
            </span>
            <h2 id="gal-pick-title">Photos you chose</h2>
          </div>

          {pickError && (
            <p className="gal-note gal-note-warn" data-testid="gal-pick-error">
              {pickError}
            </p>
          )}

          {imports.length === 0 ? (
            <p className="gal-note" data-testid="gal-import-empty">
              Nothing picked yet. Choosing photos uses Android’s own picker: it hands over exactly the files
              you tap, and nothing else.
            </p>
          ) : (
            <>
              <ul className="gal-import-list" data-testid="gal-import-list">
                {imports.slice(0, 12).map((row) => (
                  <li key={row.id}>
                    <span className="gal-import-name">{row.displayName ?? 'Unnamed photo'}</span>
                    <span className="gal-import-meta">
                      {row.mimeType ?? 'image'} · {row.sizeBytes === null ? 'size not reported' : formatBytes(row.sizeBytes)}
                      {row.persisted ? '' : ' · this session only'}
                    </span>
                    <button
                      className="icon-btn"
                      aria-label={`Remove ${row.displayName ?? 'photo'} from the list`}
                      onClick={() => {
                        removeImport(row.id);
                        void refresh();
                      }}
                    >
                      <Trash2 size={14} />
                    </button>
                  </li>
                ))}
              </ul>
              {imports.length > 12 && (
                <p className="gal-fineprint">Showing 12 of {imports.length}.</p>
              )}
              <div className="gal-actions">
                <Button
                  variant="ghost"
                  data-testid="gal-clear-imports"
                  onClick={() => {
                    clearImports();
                    void refresh();
                    toast('Import list cleared. The photos are untouched.');
                  }}
                >
                  Clear the list
                </Button>
              </div>
            </>
          )}
          <p className="gal-fineprint" data-testid="gal-import-copy">
            LMRU keeps only what the picker reports — name, type, size, date. No image bytes, no thumbnail,
            no file path. Clearing this list does not delete a single photo.
          </p>
        </section>

        {/* ---------- honesty block ---------- */}
        <section className="gal-card gal-card-quiet">
          <div className="gal-card-head">
            <span className="gal-icon" style={{ background: 'rgba(148,163,184,0.16)', color: '#94a3b8' }}>
              <Lock size={17} />
            </span>
            <h2>What is not happening</h2>
          </div>
          <ul className="gal-not-list" data-testid="gal-not-list">
            <li>
              <CheckCircle2 size={13} /> No photo is uploaded, and no external AI provider is connected.
            </li>
            <li>
              <CheckCircle2 size={13} /> No picture is copied into LMRU’s storage; the gallery stays the
              gallery.
            </li>
            <li>
              <CheckCircle2 size={13} /> This build does not read what is inside an image — no OCR, no
              classification, no visual search.
            </li>
            <li>
              <CheckCircle2 size={13} /> <Clock3 size={13} /> Nothing scans while the app is closed.
            </li>
          </ul>
        </section>

        <div className="gal-actions gal-actions-end">
          <Button onClick={onPick} disabled={busy !== null} data-testid="gal-import-cta">
            <Upload size={15} /> Import from phone
          </Button>
          <Button variant="ghost" onClick={goBack} data-testid="gal-back-to-library">
            Back to my library
          </Button>
        </div>
      </div>
    </div>
  );
}
