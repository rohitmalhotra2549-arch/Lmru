/**
 * Memory detail — view, edit, star, relate and delete a single memory.
 *
 * Relations are computed from real local data only (linked reminders, shared
 * tags, identical saved links). If nothing relates, the section is absent.
 */

import { useEffect, useState } from 'react';
import {
  BellRing,
  CalendarClock,
  Clock3,
  ExternalLink,
  FileText,
  Hash,
  Link2,
  MapPin,
  Mic,
  Paperclip,
  Pencil,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { captureDeletion } from '../services/data/deletions';
import { externalHost, safeExternalUrl } from '../lib/urls';
import { Header } from '../components/chrome';
import { Button, DemoBadge, EmptyState, Sheet, Toggle, formatDueLabel, formatRelative } from '../components/ui';
import { RelatedMemoryRow } from '../components/memoryCards';
import { EntityChip, RuleBasedNote, StatusBadge } from '../components/intelligence';
import { CATEGORIES, categoryMeta, categoryOf, sourceLabel } from '../lib/categories';
import { formatAddedDate, formatMemoryDate, isImportant, memoryDateOf, relatedMemories } from '../lib/memoryUtils';
import type { MemoryCategory, MemoryIntelligence } from '../types';

function formatBytes(bytes?: number): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export default function MemoryDetail() {
  const {
    selectedMemoryId,
    memories,
    reminders,
    refresh,
    goBack,
    toast,
    undoDelete,
    navigate,
    addReminderFor,
    openMemories,
    openCategory,
  } = useApp();

  const memory = memories.find((m) => m.id === selectedMemoryId);

  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('notes');
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [memoryDate, setMemoryDate] = useState('');
  const [important, setImportant] = useState(false);
  const [record, setRecord] = useState<MemoryIntelligence | null>(null);

  /**
   * Intelligence is derived data, so it is read (and, only if missing, produced)
   * when the memory is opened. A memory saved before v1.0 gets indexed on first
   * view — that is a real local run, not a fake progress state.
   */
  const memoryId = memory?.id ?? '';
  useEffect(() => {
    if (!memoryId) return;
    let cancelled = false;
    const run = async () => {
      const existing = services.processor.get(memoryId);
      if (existing) {
        if (!cancelled) setRecord(existing);
        return;
      }
      const produced = await services.processor.process(memoryId);
      if (!cancelled) setRecord(produced);
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [memoryId]);

  if (!memory) {
    return (
      <div className="screen">
        <Header title="Memory" onBack={goBack} showNotifications={false} />
        <div className="screen-body">
          <EmptyState
            icon={<FileText size={28} />}
            title="Memory not found"
            body="It may have been deleted."
            action={
              <Button size="sm" onClick={goBack}>
                Go back
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  const meta = categoryMeta(categoryOf(memory));
  const starred = isImportant(memory);
  const { memories: related, reminders: linkedReminders } = relatedMemories(memory, memories, reminders);
  const showRelated = related.length > 0 || linkedReminders.length > 0;

  const startEdit = () => {
    setTitle(memory.title);
    setContent(memory.content);
    setCategory(categoryOf(memory));
    setTags(memory.tags);
    setTagDraft('');
    setMemoryDate(memory.memoryDate ? memory.memoryDate.slice(0, 10) : '');
    setImportant(starred);
    setEditing(true);
  };

  const saveEdit = async () => {
    if (!title.trim()) {
      toast('Title cannot be empty.', 'error');
      return;
    }
    await services.memories.update(memory.id, {
      title: title.trim(),
      content: content.trim(),
      category,
      tags,
      isImportant: important,
      isFavorite: important,
      memoryDate: memoryDate ? new Date(`${memoryDate}T09:00:00`).toISOString() : undefined,
    });
    await refresh();
    setEditing(false);
    toast('Memory updated.');
  };

  const toggleStar = async () => {
    await services.memories.update(memory.id, { isImportant: !starred, isFavorite: !starred });
    await refresh();
    toast(starred ? 'Removed from important.' : 'Marked as important.');
  };

  const addTag = () => {
    const clean = tagDraft.trim().replace(/^#/, '').replace(/,/g, '');
    if (!clean) return;
    if (tags.some((t) => t.toLowerCase() === clean.toLowerCase())) {
      setTagDraft('');
      return;
    }
    setTags([...tags, clean]);
    setTagDraft('');
  };

  const doDelete = async () => {
    // v1.5: capture a recovery point BEFORE deleting, so Undo is real even
    // after the toast has gone (Settings → Data & recovery lists it).
    const linked = reminders.filter((reminder) => reminder.memoryId === memory.id);
    const snapshot = captureDeletion({ kind: 'memory', memories: [memory], reminders: linked });
    try {
      await services.reminders.unlinkMemory(memory.id);
      await services.memories.remove(memory.id);
    } catch (error) {
      toast(
        error instanceof Error ? error.message : 'This memory could not be deleted.',
        'error',
      );
      setConfirmDelete(false);
      return;
    }
    await refresh();
    setConfirmDelete(false);
    goBack();
    toast('Memory deleted.', 'success', {
      label: 'Undo',
      run: () => void undoDelete(snapshot.id),
    });
  };

  return (
    <div className="screen">
      <Header
        title="Memory"
        onBack={goBack}
        showNotifications={false}
        children={
          <button
            className={`mem-star header-star ${starred ? 'on' : ''}`}
            onClick={toggleStar}
            aria-label={starred ? 'Remove from important' : 'Mark as important'}
            aria-pressed={starred}
          >
            <Sparkles size={18} fill={starred ? 'currentColor' : 'none'} />
          </button>
        }
      />
      <div className="screen-body detail-body">
        {memory.imageUrl && (
          <div className="detail-hero">
            <img src={memory.imageUrl} alt={memory.title} />
          </div>
        )}

        <div className="detail-head">
          <div className="row-between" style={{ alignItems: 'flex-start', gap: 10 }}>
            <h1 className="detail-title">{memory.title}</h1>
            {memory.isDemo && <DemoBadge />}
          </div>
          <div className="detail-chips">
            <button
              className="badge"
              style={{ background: meta.tint, color: meta.accent, border: `1px solid ${meta.tint}` }}
              onClick={() => openCategory(meta.id)}
            >
              {meta.icon} {meta.label}
            </button>
            <span className="badge badge-muted">{sourceLabel(memory)}</span>
            {starred && (
              <span className="badge badge-violet">
                <Sparkles size={10} /> Important
              </span>
            )}
          </div>
        </div>

        {memory.content && <p className="detail-content">{memory.content}</p>}

        {memory.transcript && (
          <div className="transcript">
            <div className="transcript-head">
              <Mic size={14} color="var(--success)" /> Voice transcript
            </div>
            <p>{memory.transcript}</p>
            <span className="transcript-note">
              Audio recording itself is not stored in this build — only this transcript.
            </span>
          </div>
        )}

        {/* v1.5: only http(s) links become anchors. A stored value that is not
            a real web address is shown as text instead of being made clickable. */}
        {memory.url &&
          (safeExternalUrl(memory.url) ? (
            <a
              className="fact-link"
              href={safeExternalUrl(memory.url) ?? undefined}
              target="_blank"
              rel="noreferrer noopener"
            >
              <Link2 size={15} />
              <span>{(externalHost(memory.url) ?? memory.url).slice(0, 60)}</span>
              <ExternalLink size={13} />
            </a>
          ) : (
            <p className="fact-note">
              This record has a saved reference that is not a web address, so it is shown as text
              rather than a link: {memory.url.slice(0, 80)}
            </p>
          ))}

        <div className="fact-list">
          <div className="fact-row">
            <CalendarClock size={15} color="var(--blue)" />
            <span className="fact-label">Memory date</span>
            <span className="fact-value">{formatMemoryDate(memoryDateOf(memory))}</span>
          </div>
          <div className="fact-row">
            <Clock3 size={15} color="var(--violet)" />
            <span className="fact-label">Date added</span>
            <span className="fact-value">{formatAddedDate(memory.createdAt)}</span>
          </div>
          <div className="fact-row">
            <Pencil size={15} color="var(--text-muted)" />
            <span className="fact-label">Last edited</span>
            <span className="fact-value">{formatRelative(memory.updatedAt)}</span>
          </div>
          {(memory.fileName || memory.documentName) && (
            <div className="fact-row">
              <Paperclip size={15} color="var(--warning)" />
              <span className="fact-label">File reference</span>
              <span className="fact-value">
                {memory.fileName ?? memory.documentName}
                {memory.fileSize ? ` · ${formatBytes(memory.fileSize)}` : ''}
              </span>
            </div>
          )}
          {memory.importantDate && (
            <div className="fact-row">
              <Sparkles size={15} color="var(--warning)" />
              <span className="fact-label">{memory.importantDateLabel ?? 'Important date'}</span>
              <span className="fact-value">{formatMemoryDate(memory.importantDate)}</span>
            </div>
          )}
          {memory.location && (
            <div className="fact-row">
              <MapPin size={15} color="var(--text-muted)" />
              <span className="fact-label">Location</span>
              <span className="fact-value">{memory.location}</span>
            </div>
          )}
        </div>

        {memory.tags.length > 0 && (
          <div className="detail-tags">
            {memory.tags.map((t) => (
              <button key={t} className="tag tag-button" onClick={() => openMemories({ query: t })}>
                <Hash size={10} /> {t}
              </button>
            ))}
          </div>
        )}

        {record && (
          <section className="intel-detail">
            <div className="section-head">
              <h2>What LMRU read</h2>
              <StatusBadge status={record.status} />
            </div>
            <div className="intel-detail-meta">
              <span className="intel-dim">{record.contentKind.replace('-', ' ')}</span>
              <span className="intel-dim">· {record.category}</span>
              <span className="intel-dim">· {record.entities.length} entities</span>
              <span className="intel-dim">
                · {record.dates.length} date{record.dates.length === 1 ? '' : 's'}
              </span>
            </div>

            {record.entities.length > 0 && (
              <div className="intel-panel-chips">
                {record.entities.map((entity) => (
                  <EntityChip
                    key={entity.entityId}
                    entity={entity}
                    onClick={() => openMemories({ query: entity.name })}
                  />
                ))}
              </div>
            )}

            {record.dates.length > 0 && (
              <div className="intel-list">
                {record.dates.map((date) => (
                  <div key={`${date.iso}-${date.label}`} className="intel-date-row">
                    <span className="intel-date-iso">{date.iso}</span>
                    <span className="intel-date-body">
                      <strong>{date.label}</strong>
                      <span className="intel-date-context">
                        {date.context || 'found in this memory'}
                      </span>
                    </span>
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() => addReminderFor(memory.id)}
                      aria-label={`Remind me about ${date.label}`}
                    >
                      Remind me
                    </button>
                  </div>
                ))}
              </div>
            )}

            {record.notes.length > 0 && (
              <p className="intel-row-note">{record.notes[0]}</p>
            )}

            <RuleBasedNote>
              Rule-based extraction from this memory’s own text — no AI model ran, and no summary was
              generated.
            </RuleBasedNote>
          </section>
        )}

        {showRelated && (
          <section className="related-block">
            <div className="section-head">
              <h2>Connected to this memory</h2>
              <span className="section-count">
                {related.length + linkedReminders.length} linked
              </span>
            </div>

            {linkedReminders.length > 0 && (
              <div className="related-card">
                <div className="related-card-head">
                  <BellRing size={15} color="var(--blue)" />
                  <span>Reminders</span>
                </div>
                {linkedReminders.map((r) => (
                  <button key={r.id} className="rel-row" onClick={() => navigate('reminders')}>
                    <span className="rel-icon" style={{ background: 'var(--blue-soft)', color: 'var(--blue)' }}>
                      <BellRing size={14} />
                    </span>
                    <span className="rel-body">
                      <span className="rel-title">{r.title}</span>
                      <span className="rel-reason">{formatDueLabel(r.dueAt).text}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}

            {related.length > 0 && (
              <div className="related-card">
                <div className="related-card-head">
                  <Link2 size={15} color="var(--violet)" />
                  <span>Related memories</span>
                </div>
                {related.map((item) => (
                  <RelatedMemoryRow key={item.memory.id} item={item} />
                ))}
              </div>
            )}
          </section>
        )}

        <div className="detail-actions">
          <Button onClick={startEdit} style={{ flex: 1 }}>
            <Pencil size={16} /> Edit memory
          </Button>
          <Button variant="secondary" onClick={() => addReminderFor(memory.id)} style={{ flex: 1 }}>
            <BellRing size={16} /> Remind me
          </Button>
        </div>

        <Button variant="danger" onClick={() => setConfirmDelete(true)}>
          <Trash2 size={16} /> Delete memory
        </Button>
      </div>

      {/* Edit sheet */}
      <Sheet open={editing} onClose={() => setEditing(false)} title="Edit memory">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="field">
            <label htmlFor="edit-title">Title</label>
            <input id="edit-title" className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="edit-content">Description</label>
            <textarea
              id="edit-content"
              className="textarea"
              value={content}
              onChange={(e) => setContent(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="edit-category">Category</label>
            <select
              id="edit-category"
              className="select"
              value={category}
              onChange={(e) => setCategory(e.target.value as MemoryCategory)}
            >
              {CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="edit-tags">Tags</label>
            <div className="tag-editor">
              {tags.map((t) => (
                <span key={t} className="tag tag-editable">
                  #{t}
                  <button
                    aria-label={`Remove tag ${t}`}
                    onClick={() => setTags(tags.filter((x) => x !== t))}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
            <div className="tag-input-row">
              <input
                id="edit-tags"
                className="input"
                value={tagDraft}
                onChange={(e) => setTagDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ',') {
                    e.preventDefault();
                    addTag();
                  }
                }}
                placeholder="Add a tag and press Enter"
              />
              <Button variant="secondary" size="sm" onClick={addTag}>
                Add
              </Button>
            </div>
          </div>
          <div className="field">
            <label htmlFor="edit-date">Memory date</label>
            <input
              id="edit-date"
              type="date"
              className="input"
              value={memoryDate}
              onChange={(e) => setMemoryDate(e.target.value)}
            />
          </div>
          <div className="setting-row">
            <div className="sr-text">
              <h4>Important</h4>
              <p>Show this memory with a star.</p>
            </div>
            <Toggle on={important} onChange={setImportant} label="Important" />
          </div>
          <Button onClick={saveEdit}>Save changes</Button>
        </div>
      </Sheet>

      {/* Delete confirmation */}
      <Sheet open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete this memory?">
        <p className="subtle" style={{ marginBottom: 16 }}>
          “{memory.title}” will be permanently removed from this device. This cannot be undone.
        </p>
        <div style={{ display: 'flex', gap: 10 }}>
          <Button variant="secondary" style={{ flex: 1 }} onClick={() => setConfirmDelete(false)}>
            Cancel
          </Button>
          <Button variant="danger" style={{ flex: 1 }} onClick={doDelete}>
            Delete
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
