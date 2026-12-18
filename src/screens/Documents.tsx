/**
 * Documents — v1.6.
 *
 * The library of imported files: what was read, what could not be read, and what
 * is waiting for the user's approval before it becomes a memory.
 *
 * The screen is deliberately blunt about limits:
 *   · the capability banner says, before anything is imported, which formats
 *     this build can actually extract text from;
 *   · a file whose text could not be read says so on its row — it is not shown
 *     with an empty preview that looks like an empty document;
 *   · the queue banner shows real progress and can be paused or cancelled, and
 *     says "paused while the app is in the background" rather than pretending to
 *     process in the background.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  FileText,
  Image as ImageIcon,
  Music,
  Database,
  Download,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Upload,
  Video,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Button, Sheet } from '../components/ui';
import { Header } from '../components/chrome';
import { formatBytes } from '../services/documents';
import { categoryLabelFor } from '../services/documents/classify';
import type { DocumentCapabilities } from '../services/documents/capabilities';
import type { DocumentRecord, QueueState } from '../services/documents/types';
import type { MigrationState } from '../services/documents/store';
import type { RepositoryStats } from '../services/documents/repo';
import { isAndroidShell } from '../services/native/bridge';
import '../documents.css';

const STATUS_LABEL: Record<DocumentRecord['status'], string> = {
  queued: 'Queued',
  processing: 'Reading…',
  done: 'Ready to review',
  partial: 'Partly read',
  unsupported: 'Kept, not read',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

function KindIcon({ kind }: { kind: DocumentRecord['kind'] }) {
  if (kind === 'image') return <ImageIcon size={16} />;
  if (kind === 'audio') return <Music size={16} />;
  if (kind === 'video') return <Video size={16} />;
  return <FileText size={16} />;
}

export default function Documents() {
  const { goBack, openDocument, toast } = useApp();
  const [records, setRecords] = useState<DocumentRecord[]>([]);
  const [queue, setQueue] = useState<QueueState | null>(null);
  const [caps, setCaps] = useState<DocumentCapabilities | null>(null);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorCount, setErrorCount] = useState(0);
  const [capsOpen, setCapsOpen] = useState(false);
  const [mig, setMig] = useState<MigrationState | null>(null);
  const [storage, setStorage] = useState<RepositoryStats | null>(null);
  const [retrying, setRetrying] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const reload = useCallback(() => {
    setRecords(services.documents.list());
    setErrorCount(services.documents.errors().length);
    setMig(services.documents.migrationState());
    void services.documents.storageInfo().then(setStorage);
  }, []);

  useEffect(() => {
    let alive = true;
    // The repository loads (and migrates) before the first read, so what is shown
    // is what is actually stored.
    void services.documents.init().then((state) => {
      if (!alive) return;
      setMig(state);
      reload();
    });
    void services.documents.capabilities().then((next) => alive && setCaps(next));
    const unsubscribe = services.documents.onQueue((state, next) => {
      setQueue(state);
      setRecords(next);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, [reload]);

  const groups = useMemo(() => {
    const pending = records.filter((record) => !record.reviewed && record.status !== 'failed');
    const failed = records.filter((record) => record.status === 'failed');
    const saved = records.filter((record) => record.reviewed);
    return { pending, failed, saved };
  }, [records]);

  /** On Android the SAF picker supplies the bytes; in a browser the input does. */
  const startImport = async () => {
    if (importing) return;
    if (!isAndroidShell()) {
      inputRef.current?.click();
      return;
    }
    setImporting(true);
    setNotice(null);
    try {
      const result = await services.documents.importViaPicker();
      if (result.failed.length > 0) {
        setNotice(
          `${result.failed.length} file${result.failed.length === 1 ? '' : 's'} could not be read: ${result.failed[0].reason}`,
        );
      } else if (result.queued === 0) {
        setNotice(result.reasons[0] ?? 'Nothing was added.');
      } else if (result.skipped > 0) {
        setNotice(
          `${result.queued} file${result.queued === 1 ? '' : 's'} added; ${result.skipped} already in the library.`,
        );
      } else {
        toast(`${result.queued} file${result.queued === 1 ? '' : 's'} queued for reading.`);
      }
      reload();
    } catch {
      toast('The picker could not be opened. Nothing was imported.', 'error');
    } finally {
      setImporting(false);
    }
  };

  const retryMigration = async () => {
    setRetrying(true);
    try {
      const state = await services.documents.retryMigration();
      setMig(state);
      reload();
      toast(
        state.status === 'done'
          ? 'Documents moved to the new storage.'
          : `Migration did not finish: ${state.error ?? 'unknown reason'}`,
        state.status === 'done' ? 'success' : 'error',
      );
    } finally {
      setRetrying(false);
    }
  };

  const exportDocuments = async () => {
    const bundle = await services.documents.exportBundle();
    const blob = new Blob([bundle.json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = bundle.filename;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast(
      bundle.documents === 0
        ? 'There are no documents to export yet.'
        : `Exported ${bundle.documents} document${bundle.documents === 1 ? '' : 's'} (text only, no original files).`,
      bundle.documents === 0 ? 'info' : 'success',
    );
  };

  const onPickFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setImporting(true);
    setNotice(null);
    try {
      const result = await services.documents.addFiles(Array.from(files));
      if (result.queued === 0) {
        setNotice(
          result.reasons[0] ??
            'Nothing was added: the chosen file is already in the library, byte for byte.',
        );
      } else if (result.skipped > 0) {
        setNotice(
          `${result.queued} file${result.queued === 1 ? '' : 's'} added; ${result.skipped} already in the library.`,
        );
      } else {
        toast(`${result.queued} file${result.queued === 1 ? '' : 's'} queued for reading.`);
      }
      reload();
    } catch {
      toast('Those files could not be read. Nothing was imported.', 'error');
    } finally {
      setImporting(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const queueBusy = queue?.running ?? false;
  const progressTotal = queue?.total ?? 0;
  const progressDone = (queue?.completed ?? 0) + (queue?.failed ?? 0);

  return (
    <div className="screen documents-screen">
      <Header title="Documents" onBack={() => goBack()} showNotifications={false} />

      <div className="screen-body">
        <section className="doc-hero">
          <span className="doc-hero-icon">
            <FileText size={20} />
          </span>
          <div>
            <h2>Read what your files actually say</h2>
            <p>
              PDF, Word, text and Markdown are read on this device. Pictures, audio and video are kept
              with their own metadata only — no text is invented for them.
            </p>
          </div>
        </section>

        <div className="doc-actions">
          <Button onClick={() => void startImport()} disabled={importing} data-testid="document-import">
            <Upload size={15} /> {importing ? 'Importing…' : 'Import files'}
          </Button>
          <button className="doc-link" onClick={() => setCapsOpen(true)} type="button">
            What this build can read
          </button>
        </div>

        <input
          ref={inputRef}
          type="file"
          multiple
          hidden
          accept=".pdf,.docx,.txt,.md,.markdown,.jpg,.jpeg,.png,.webp,.gif,.mp3,.m4a,.wav,.ogg,.flac,.mp4,.webm,.mov"
          onChange={(event) => void onPickFiles(event.target.files)}
          data-testid="document-input"
        />

        {notice && (
          <div className="doc-notice" role="status">
            <AlertTriangle size={14} /> {notice}
          </div>
        )}

        {mig?.status === 'failed' && (
          <div className="doc-notice" role="status" data-migration="failed">
            <AlertTriangle size={14} />
            <span>
              Moving documents to the new storage did not finish ({mig.error ?? 'unknown reason'}). Every
              original record is still where it was.
            </span>
            <button className="doc-chip" type="button" onClick={() => void retryMigration()} disabled={retrying}>
              {retrying ? 'Retrying…' : 'Try again'}
            </button>
          </div>
        )}

        {queueBusy && (
          <div className="doc-queue" data-testid="document-queue">
            <div className="doc-queue-head">
              <strong>
                Reading {queue?.currentName ?? 'files'}…
              </strong>
              <span className="subtle">
                {progressDone}/{Math.max(progressTotal, progressDone)} processed
              </span>
            </div>
            <div className="doc-queue-bar" aria-hidden="true">
              <span
                style={{
                  width: `${progressTotal > 0 ? Math.min(100, (progressDone / progressTotal) * 100) : 0}%`,
                }}
              />
            </div>
            <div className="doc-queue-actions">
              {queue?.paused ? (
                <button className="doc-chip" onClick={() => services.documents.resume()} type="button">
                  <Play size={12} /> Resume
                </button>
              ) : (
                <button className="doc-chip" onClick={() => services.documents.pause()} type="button">
                  <Pause size={12} /> Pause
                </button>
              )}
              <button
                className="doc-chip is-danger"
                onClick={() => {
                  services.documents.cancel();
                  setNotice('Queue cancelled. Files already read are kept.');
                }}
                type="button"
              >
                <Ban size={12} /> Cancel
              </button>
              <span className="subtle doc-queue-hint">
                Processing pauses while the app is in the background. It is not an Android background job.
              </span>
            </div>
          </div>
        )}

        {records.length === 0 && !queueBusy && (
          <div className="doc-empty">
            <FileText size={22} />
            <p>No documents yet.</p>
            <span className="subtle">
              Import a bill, receipt, ticket or note. You will see exactly what was read before anything is
              saved.
            </span>
          </div>
        )}

        {groups.pending.length > 0 && (
          <section className="doc-group" data-group="pending">
            <h3>
              Waiting for you <span className="doc-count">{groups.pending.length}</span>
            </h3>
            {groups.pending.map((record) => (
              <button
                key={record.id}
                className="doc-row"
                onClick={() => openDocument(record.id)}
                data-doc-id={record.id}
                data-status={record.status}
                type="button"
              >
                <span className={`doc-row-icon ${record.textAvailable ? '' : 'is-muted'}`}>
                  <KindIcon kind={record.kind} />
                </span>
                <span className="doc-row-body">
                  <span className="doc-row-top">
                    <span className="doc-row-title">{record.title}</span>
                    <em className={`doc-status ${record.status}`}>{STATUS_LABEL[record.status]}</em>
                  </span>
                  <span className="doc-row-meta">
                    {categoryLabelFor(record.category)} · {record.label} · {formatBytes(record.sizeBytes)}
                    {record.pageCount ? ` · ${record.pageCount} pages` : ''}
                    {record.excluded ? ' · excluded from search' : ''}
                  </span>
                  <span className={`doc-row-preview ${record.textAvailable ? '' : 'is-muted'}`}>
                    {services.documents.previewFor(record)}
                  </span>
                </span>
              </button>
            ))}
          </section>
        )}

        {groups.failed.length > 0 && (
          <section className="doc-group" data-group="failed">
            <h3>Could not be read</h3>
            {groups.failed.map((record) => (
              <button
                key={record.id}
                className="doc-row"
                onClick={() => openDocument(record.id)}
                data-doc-id={record.id}
                data-status="failed"
                type="button"
              >
                <span className="doc-row-icon is-muted">
                  <AlertTriangle size={16} />
                </span>
                <span className="doc-row-body">
                  <span className="doc-row-top">
                    <span className="doc-row-title">{record.fileName}</span>
                    <em className="doc-status failed">Failed</em>
                  </span>
                  <span className="doc-row-meta">{record.reason ?? 'Processing stopped.'}</span>
                </span>
              </button>
            ))}
          </section>
        )}

        {groups.saved.length > 0 && (
          <section className="doc-group" data-group="saved">
            <h3>
              Saved <span className="doc-count">{groups.saved.length}</span>
            </h3>
            {groups.saved.map((record) => (
              <button
                key={record.id}
                className="doc-row"
                onClick={() => openDocument(record.id)}
                data-doc-id={record.id}
                type="button"
              >
                <span className="doc-row-icon">
                  <CheckCircle2 size={16} />
                </span>
                <span className="doc-row-body">
                  <span className="doc-row-top">
                    <span className="doc-row-title">{record.title}</span>
                    <em className="doc-status done">Saved</em>
                  </span>
                  <span className="doc-row-meta">
                    {categoryLabelFor(record.category)} · {record.label} · {formatBytes(record.sizeBytes)}
                  </span>
                </span>
              </button>
            ))}
          </section>
        )}

        {records.length > 0 && (
          <section className="doc-group">
            <h3>Processing log</h3>
            <p className="subtle doc-log-line">
              {errorCount === 0
                ? 'No errors recorded. The log stores a reason and a document id — never document text.'
                : `${errorCount} error${errorCount === 1 ? '' : 's'} recorded (codes only, no document text).`}
            </p>
            {errorCount > 0 && (
              <button
                className="doc-link"
                type="button"
                onClick={() => {
                  services.documents.clearErrors();
                  reload();
                  toast('Processing log cleared.');
                }}
              >
                Clear the log
              </button>
            )}
          </section>
        )}

        <section className="doc-group" data-testid="doc-storage">
          <h3>Storage</h3>
          <p className="subtle doc-log-line">
            <Database size={12} />{' '}
            {storage
              ? `${
                  storage.strategy === 'indexeddb' ? 'IndexedDB' : 'localStorage (fallback)'
                } · ${storage.documents} document${storage.documents === 1 ? '' : 's'} · ${storage.characters.toLocaleString()} characters${
                  storage.blobs > 0 ? ` · ${storage.blobs} kept original${storage.blobs === 1 ? '' : 's'}` : ''
                }${storage.quota && storage.quota.quota > 0 ? ` · ${Math.round((storage.quota.usage / storage.quota.quota) * 100)}% of the browser quota` : ''}`
              : 'Checking where documents are stored…'}
          </p>
          {storage?.unavailableReason && <p className="subtle doc-log-line">{storage.unavailableReason}</p>}
          <button className="doc-link" type="button" onClick={() => void exportDocuments()} data-testid="doc-export">
            <Download size={12} /> Export document memories
          </button>
        </section>

        <p className="doc-footer">
          <ShieldCheck size={13} /> Files stay where they are. LMRU never uploads a document, and no storage
          permission is requested — the system file picker hands over only the files you choose.
        </p>
      </div>

      <Sheet open={capsOpen} onClose={() => setCapsOpen(false)} title="What this build can read">
        {caps ? (
          <div className="doc-caps">
            <div className={`doc-cap ${caps.pdfText.available ? 'ok' : 'no'}`}>
              <strong>PDF text</strong>
              <span>{caps.pdfText.reason}</span>
            </div>
            <div className={`doc-cap ${caps.docxText.available ? 'ok' : 'no'}`}>
              <strong>Word (.docx)</strong>
              <span>{caps.docxText.reason}</span>
            </div>
            <div className="doc-cap ok">
              <strong>Text &amp; Markdown</strong>
              <span>Read as UTF-8. A non-UTF-8 file is decoded as Windows-1252 and the fallback is reported.</span>
            </div>
            <div className={`doc-cap ${caps.ocr.available ? 'ok' : 'no'}`}>
              <strong>Pictures &amp; scans (text recognition)</strong>
              <span>{caps.ocr.reason}</span>
            </div>
            <div className={`doc-cap ${caps.transcription.available ? 'ok' : 'no'}`}>
              <strong>Audio &amp; video transcripts</strong>
              <span>{caps.transcription.reason}</span>
            </div>
            <div className="doc-cap ok">
              <strong>Audio, video &amp; picture metadata</strong>
              <span>Duration, dimensions and a video thumbnail are read from the file itself.</span>
            </div>
            <p className="subtle">{caps.notes.join(' ')}</p>
          </div>
        ) : (
          <p className="subtle">
            <RefreshCw size={13} /> Checking what this device can do…
          </p>
        )}
      </Sheet>
    </div>
  );
}
