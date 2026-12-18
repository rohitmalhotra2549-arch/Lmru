/**
 * Document review — v1.6.
 *
 * The screen where an imported file becomes — or does not become — a memory.
 *
 * Everything is shown before anything is saved:
 *   · the original file's own metadata (name, type, size, pages or duration);
 *   · the extracted text, with page markers, exactly as read;
 *   · the fields the rules found, each with its confidence and the verbatim
 *     quote it came from;
 *   · the suggested title and type, editable in place;
 *   · reminders the rules *propose* — none are created unless ticked.
 *
 * If a file yielded no text, the screen says why and offers no preview at all,
 * rather than an empty box that could be mistaken for an empty document.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  FileText,
  Image as ImageIcon,
  Music,
  Pencil,
  RefreshCw,
  ScanText,
  ShieldOff,
  Trash2,
  Video,
  X,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Button, Sheet } from '../components/ui';
import { Header } from '../components/chrome';
import { formatBytes } from '../services/documents';
import { fieldLabel } from '../services/documents/askBridge';
import { DOCUMENT_CATEGORIES, type DocumentCategory, type DocumentField, type DocumentRecord } from '../services/documents/types';
import '../documents.css';

const PREVIEW_LINES = 24;

function KindIcon({ kind }: { kind: DocumentRecord['kind'] }) {
  if (kind === 'image') return <ImageIcon size={15} />;
  if (kind === 'audio') return <Music size={15} />;
  if (kind === 'video') return <Video size={15} />;
  return <FileText size={15} />;
}

function confidenceWord(score: number): string {
  if (score >= 80) return 'high';
  if (score >= 60) return 'medium';
  return 'low';
}

interface Proposal {
  id: string;
  title: string;
  dueAt: string;
  label: string;
  field: DocumentField;
}

function proposalsFor(record: DocumentRecord): Proposal[] {
  const proposals: Proposal[] = [];
  const seen = new Set<string>();
  for (const field of record.fields) {
    if (field.type !== 'warranty-expiry' && field.type !== 'date') continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(field.normalised)) continue;
    const due = new Date(`${field.normalised}T09:00:00`);
    if (Number.isNaN(due.getTime())) continue;
    // A past date cannot become a reminder — proposing one would be noise.
    if (due.getTime() < Date.now()) continue;
    if (seen.has(field.normalised)) continue;
    seen.add(field.normalised);
    proposals.push({
      id: `proposal_${field.id}`,
      title:
        field.type === 'warranty-expiry'
          ? `Warranty expires — ${record.title}`
          : `${field.value} — ${record.title}`,
      dueAt: due.toISOString(),
      label: field.type === 'warranty-expiry' ? 'Warranty expiry' : 'Date in this document',
      field,
    });
    if (proposals.length >= 3) break;
  }
  return proposals;
}

export default function DocumentDetail() {
  const { goBack, toast, refresh, openMemory, selectedDocumentId, openDocuments } = useApp();
  const [record, setRecord] = useState<DocumentRecord | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<DocumentCategory>('other');
  const [includedFields, setIncludedFields] = useState<Set<string>>(new Set());
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmText, setConfirmText] = useState(false);
  const [showCues, setShowCues] = useState(false);
  const [editedText, setEditedText] = useState('');
  const [textDirty, setTextDirty] = useState(false);
  const [editing, setEditing] = useState(false);

  const load = useCallback(() => {
    if (!selectedDocumentId) return;
    const found = services.documents.get(selectedDocumentId);
    setRecord(found);
    if (found) {
      setTitle(found.title);
      setCategory(found.category);
      setEditedText(found.text ?? '');
      setTextDirty(false);
      setEditing(false);
      setIncludedFields(new Set(found.fields.filter((field) => field.confidence >= 50).map((field) => field.id)));
    }
  }, [selectedDocumentId]);

  useEffect(() => {
    load();
  }, [load]);

  const proposals = useMemo(() => (record ? proposalsFor(record) : []), [record]);

  if (!record) {
    return (
      <div className="screen">
        <Header title="Document" onBack={() => goBack()} showNotifications={false} />
        <div className="screen-body">
          <p className="subtle">This document is no longer in the library.</p>
          <Button variant="secondary" onClick={() => openDocuments()}>
            Back to documents
          </Button>
        </div>
      </div>
    );
  }

  const lines = record.text ? record.text.split('\n') : [];
  const shown = expanded ? lines : lines.slice(0, PREVIEW_LINES);
  const canSave = record.status !== 'processing' && !busy;
  const alreadySaved = record.reviewed && Boolean(record.memoryId);

  const save = async () => {
    setBusy(true);
    try {
      const chosenFields = record.fields.filter((field) => includedFields.has(field.id));
      const reminder = proposals.find((proposal) => ticked.has(`reminder:${proposal.id}`));
      const important = proposals.find((proposal) => ticked.has(`date:${proposal.id}`));
      const result = await services.documents.approve(record.id, {
        title: title.trim() || record.title,
        category,
        fields: chosenFields,
        createMemory: true,
        editedText: textDirty ? editedText : undefined,
        reminder: reminder ? { title: reminder.title, dueAt: reminder.dueAt } : null,
        importantDate: important
          ? { iso: important.dueAt, label: important.label }
          : undefined,
      });
      if (!result) {
        toast('This document could not be saved.', 'error');
        return;
      }
      await refresh();
      load();
      if (result.duplicate) {
        toast('That memory already exists — nothing was duplicated.', 'info');
        if (result.memory) openMemory(result.memory.id);
        return;
      }
      if (!result.memory) {
        toast('The document was saved, but the memory could not be created.', 'error');
        return;
      }
      toast(
        reminder
          ? 'Memory saved, with the reminder you ticked.'
          : 'Memory created from the document. You can edit it like any other.',
      );
      openMemory(result.memory.id);
    } finally {
      setBusy(false);
    }
  };

  const removeDocument = async () => {
    setBusy(true);
    try {
      const removed = await services.documents.remove(record.id, { deleteMemory: false });
      if (removed) {
        toast('Document removed. Any memory it created is still in your library.', 'info');
        openDocuments();
      } else {
        toast('The document could not be removed.', 'error');
      }
    } finally {
      setBusy(false);
      setConfirmDelete(false);
    }
  };

  return (
    <div className="screen document-detail-screen">
      <Header title="Review document" onBack={() => goBack()} showNotifications={false} />

      <div className="screen-body">
        {/* ---------- the original ---------- */}
        <section className="doc-card" data-testid="doc-original">
          <div className="doc-card-head">
            <span className="doc-row-icon">
              <KindIcon kind={record.kind} />
            </span>
            <div>
              <h3>{record.fileName}</h3>
              <p className="subtle">
                {record.label} · {formatBytes(record.sizeBytes)} · {record.summary}
              </p>
            </div>
          </div>
          <p className="doc-hint">
            The original file stays in your own storage. LMRU stores a reference to it, the text it read, and
            nothing else.
          </p>
          <div className="doc-badges">
            <em className={`doc-status ${record.status}`}>{record.status === 'done' ? 'Read' : record.status}</em>
            {record.pageCount !== null && <em className="doc-badge">{record.pageCount} pages</em>}
            {record.durationMs !== null && <em className="doc-badge">read in {record.durationMs} ms</em>}
            {record.extractedAt && (
              <em className="doc-badge">
                {new Date(record.extractedAt).toLocaleDateString(undefined, {
                  day: 'numeric',
                  month: 'short',
                  year: 'numeric',
                })}
              </em>
            )}
          </div>
        </section>

        {/* ---------- extraction result ---------- */}
        {record.textAvailable ? (
          <section className="doc-card" data-testid="doc-text">
            <div className="doc-card-head">
              <h3>Extracted text</h3>
              <span className="subtle">{record.text.length.toLocaleString()} characters</span>
            </div>
            <pre className="doc-text-preview">
              {shown.map((line, index) => (
                <span key={index} className={line.startsWith('[page ') ? 'doc-page-marker' : undefined}>
                  {line}
                  {'\n'}
                </span>
              ))}
            </pre>
            {lines.length > PREVIEW_LINES && (
              <button className="doc-link" onClick={() => setExpanded((value) => !value)} type="button">
                {expanded ? (
                  <>
                    <ChevronUp size={12} /> Show less
                  </>
                ) : (
                  <>
                    <ChevronDown size={12} /> Show all {lines.length} lines
                  </>
                )}
              </button>
            )}
          </section>
        ) : (
          <section className="doc-card is-warn" data-testid="doc-no-text">
            <div className="doc-card-head">
              <AlertTriangle size={16} />
              <h3>Content extraction unavailable</h3>
            </div>
            <p>{record.reason ?? 'Nothing could be read from this file.'}</p>
            <p className="subtle">
              The file is still saved as a document, with its own metadata. No text was invented for it.
            </p>
            {record.notes.length > 0 && (
              <ul className="doc-notes">
                {record.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            )}
          </section>
        )}

        {/* ---------- what text recognition did ---------- */}
        {record.ocr && (record.ocr.used || record.needsTextRecognition) && (
          <section className={`doc-card ${record.ocr.used ? '' : 'is-warn'}`} data-testid="doc-ocr">
            <div className="doc-card-head">
              <ScanText size={15} />
              <h3>{record.ocr.used ? 'Read with text recognition' : 'Text recognition did not run'}</h3>
            </div>
            {record.ocr.used ? (
              <>
                <p className="doc-hint">
                  {record.ocr.pages.length === 1 ? 'Page' : 'Pages'} {record.ocr.pages.join(', ')} ·{' '}
                  {record.ocr.engine ?? 'on-device recogniser'}
                  {record.ocr.confidence !== null ? ` · ${record.ocr.confidence}% mean confidence` : ' · confidence not reported'}
                </p>
                <p>
                  These words were recognised from a picture or a scanned page, so spelling and layout can
                  differ from the original. Check anything that matters — you can correct the text here before
                  saving.
                </p>
                <button
                  className="doc-link"
                  type="button"
                  data-testid="doc-ocr-edit"
                  onClick={() => setEditing((value) => !value)}
                >
                  {editing ? <Check size={12} /> : <Pencil size={12} />}
                  {editing ? 'Done correcting' : 'Correct the recognised text'}
                </button>
                {editing && (
                  <textarea
                    className="doc-text-edit"
                    aria-label="Corrected text"
                    value={editedText}
                    onChange={(event) => {
                      setEditedText(event.target.value);
                      setTextDirty(true);
                    }}
                    rows={10}
                  />
                )}
                {textDirty && <p className="subtle">Your corrected text is what will be saved in the memory.</p>}
              </>
            ) : (
              <>
                <p>{record.ocr.reason ?? 'No on-device text recogniser was available for this file.'}</p>
                <p className="subtle">
                  The file is kept with its own metadata; no text has been invented for it.
                </p>
              </>
            )}
          </section>
        )}

        {/* ---------- title + type ---------- */}
        <section className="doc-card" data-testid="doc-details">
          <div className="doc-card-head">
            <h3>How it will be saved</h3>
          </div>
          <label className="doc-field">
            <span>Title</span>
            <input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={90} />
          </label>
          <label className="doc-field">
            <span>Type</span>
            <select value={category} onChange={(event) => setCategory(event.target.value as DocumentCategory)}>
              {DOCUMENT_CATEGORIES.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <button className="doc-link" type="button" onClick={() => setShowCues((value) => !value)}>
            {showCues ? <ChevronUp size={12} /> : <ChevronDown size={12} />} Why this type?
          </button>
          {showCues && (
            <p className="subtle doc-cues">
              {record.categoryOrigin === 'rule'
                ? `Chosen by rules from the text itself${
                    record.fields.length > 0 ? ' and the values found' : ''
                  }. You can change it — your choice replaces the rule.`
                : 'You chose this type.'}
            </p>
          )}
        </section>

        {/* ---------- fields ---------- */}
        {record.fields.length > 0 && (
          <section className="doc-card" data-testid="doc-fields">
            <div className="doc-card-head">
              <h3>What the rules found</h3>
              <span className="subtle">{includedFields.size} kept</span>
            </div>
            <p className="doc-hint">
              Rule-based, not a language model. Each row quotes the exact text it came from.
            </p>
            <ul className="doc-field-list">
              {record.fields.slice(0, 24).map((field) => {
                const included = includedFields.has(field.id);
                return (
                  <li key={field.id} className={`doc-field-row ${included ? 'is-in' : ''}`}>
                    <button
                      className="doc-check"
                      type="button"
                      aria-pressed={included}
                      aria-label={`${included ? 'Exclude' : 'Include'} ${fieldLabel(field.type)}`}
                      onClick={() =>
                        setIncludedFields((current) => {
                          const next = new Set(current);
                          if (next.has(field.id)) next.delete(field.id);
                          else next.add(field.id);
                          return next;
                        })
                      }
                    >
                      {included && <Check size={11} />}
                    </button>
                    <span className="doc-field-body">
                      <span className="doc-field-top">
                        <strong>{fieldLabel(field.type)}</strong>
                        <span className="doc-field-value">{field.value}</span>
                        <em className={`doc-conf ${confidenceWord(field.confidence)}`}>
                          {field.confidence}%
                        </em>
                      </span>
                      <span className="doc-evidence">
                        “{field.evidence.text}”
                        {field.evidence.page !== null ? ` · page ${field.evidence.page}` : ''}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* ---------- proposed reminders ---------- */}
        {proposals.length > 0 && (
          <section className="doc-card" data-testid="doc-proposals">
            <div className="doc-card-head">
              <Clock size={15} />
              <h3>Suggested reminders</h3>
            </div>
            <p className="doc-hint">
              Nothing is created unless you tick it. Dates are taken from the document, not guessed.
            </p>
            <ul className="doc-field-list">
              {proposals.map((proposal) => (
                <li key={proposal.id} className="doc-field-row is-in">
                  <button
                    className="doc-check"
                    type="button"
                    aria-pressed={ticked.has(`reminder:${proposal.id}`)}
                    aria-label={`Create reminder for ${proposal.label}`}
                    onClick={() =>
                      setTicked((current) => {
                        const next = new Set(current);
                        const key = `reminder:${proposal.id}`;
                        if (next.has(key)) next.delete(key);
                        else next.add(key);
                        return next;
                      })
                    }
                  >
                    {ticked.has(`reminder:${proposal.id}`) && <Check size={11} />}
                  </button>
                  <span className="doc-field-body">
                    <span className="doc-field-top">
                      <strong>{proposal.label}</strong>
                      <span className="doc-field-value">
                        {new Date(proposal.dueAt).toLocaleDateString(undefined, {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </span>
                    </span>
                    <span className="doc-evidence">“{proposal.field.evidence.text}”</span>
                  </span>
                  <button
                    className="doc-chip"
                    type="button"
                    aria-pressed={ticked.has(`date:${proposal.id}`)}
                    onClick={() =>
                      setTicked((current) => {
                        const next = new Set(current);
                        const key = `date:${proposal.id}`;
                        if (next.has(key)) next.delete(key);
                        else next.add(key);
                        return next;
                      })
                    }
                  >
                    {ticked.has(`date:${proposal.id}`) ? 'Set as memory date' : 'Memory date'}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* ---------- actions ---------- */}
        <div className="doc-save">
          {alreadySaved ? (
            <>
              <Button onClick={() => openMemory(record.memoryId!)}>Open the memory</Button>
              <p className="subtle">
                Saved as a memory. The document stays linked, so Ask AI can quote it by page.
              </p>
            </>
          ) : (
            <>
              <Button onClick={() => void save()} disabled={!canSave}>
                {busy ? 'Saving…' : 'Approve and save as memory'}
              </Button>
              <p className="subtle">
                Nothing has been saved as a memory yet. This is the only step that creates one.
              </p>
            </>
          )}
        </div>

        <section className="doc-card is-quiet">
          <h3>Controls</h3>
          <button
            className="doc-link"
            type="button"
            onClick={() => {
              void services.documents.exclude(record.id, !record.excluded).then((next) => {
                if (next) setRecord(next);
                toast(
                  record.excluded
                    ? 'Included in Ask AI search again.'
                    : 'Excluded from search. The file and its memory are unchanged.',
                  'info',
                );
              });
            }}
          >
            {record.excluded ? <Check size={12} /> : <ShieldOff size={12} />}
            {record.excluded ? 'Include in Ask AI search' : 'Exclude from Ask AI search'}
          </button>
          {record.textAvailable && (
            <button className="doc-link is-danger" type="button" onClick={() => setConfirmText(true)}>
              <Trash2 size={12} /> Delete extracted text
            </button>
          )}
          <button
            className="doc-link"
            type="button"
            data-testid="doc-retry"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              void services.documents
                .retryRecord(record.id)
                .then((result) => {
                  if (result.record) {
                    setRecord(result.record);
                    setIncludedFields(
                      new Set(result.record.fields.filter((field) => field.confidence >= 50).map((field) => field.id)),
                    );
                  }
                  toast(
                    result.ok
                      ? 'Read again. Check the result before saving.'
                      : (result.reason ?? 'This document could not be read again.'),
                    result.ok ? 'success' : 'error',
                  );
                })
                .finally(() => setBusy(false));
            }}
          >
            <RefreshCw size={12} /> Read this file again
          </button>
          <button className="doc-link is-danger" type="button" onClick={() => setConfirmDelete(true)}>
            <Trash2 size={12} /> Remove this document
          </button>
        </section>
      </div>

      <Sheet open={confirmText} onClose={() => setConfirmText(false)} title="Delete extracted text?">
        <p>
          The text and the fields read from this file will be deleted, so Ask AI can no longer quote them. The
          document row and any memory it created stay.
        </p>
        <div className="doc-sheet-actions">
          <Button
            variant="danger"
            onClick={() => {
              void services.documents.deleteText(record.id).then((next) => {
                setConfirmText(false);
                if (!next) {
                  toast('The text could not be deleted.', 'error');
                  return;
                }
                setRecord(next);
                setIncludedFields(new Set());
                setEditedText('');
                toast('Extracted text deleted. The file and memory are unchanged.', 'info');
              });
            }}
          >
            Delete the text
          </Button>
          <Button variant="secondary" onClick={() => setConfirmText(false)}>
            <X size={13} /> Keep it
          </Button>
        </div>
      </Sheet>

      <Sheet open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Remove this document?">
        <p>
          The document record is removed from LMRU. Any memory created from it stays in your library; the
          original file is untouched.
        </p>
        <div className="doc-sheet-actions">
          <Button variant="danger" onClick={() => void removeDocument()} disabled={busy}>
            Remove the document
          </Button>
          <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
            <X size={13} /> Cancel
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
