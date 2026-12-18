/**
 * Quick Capture — the global capture sheet behind the floating button.
 *
 * Six paths, each with the fewest possible steps:
 *   Write a quick note · Record a voice note · Save a text memory
 *   Create a reminder · Create a task · Save a link
 *
 * The four inline forms write straight through the local services (no extra
 * screen, no duplicate record — the same service the full screens use).
 */

import { useEffect, useState } from 'react';
import {
  BellRing,
  ChevronLeft,
  Link2,
  ListChecks,
  Mic,
  NotebookPen,
  StickyNote,
  Type,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Button, Sheet } from './ui';
import type { ReminderCategory, ReminderPriority } from '../types';

type CaptureKind = 'choose' | 'note' | 'memory' | 'reminder' | 'task' | 'link';

const OPTIONS: {
  id: Exclude<CaptureKind, 'choose'>;
  label: string;
  hint: string;
  accent: string;
  icon: React.ReactNode;
}[] = [
  {
    id: 'note',
    label: 'Write a quick note',
    hint: 'Title + text, saved instantly',
    accent: '#f472b6',
    icon: <StickyNote size={19} />,
  },
  {
    id: 'memory',
    label: 'Save a text memory',
    hint: 'Anything you want to keep',
    accent: '#34d399',
    icon: <NotebookPen size={19} />,
  },
  {
    id: 'reminder',
    label: 'Create a reminder',
    hint: 'Nudge me at a time',
    accent: '#a78bfa',
    icon: <BellRing size={19} />,
  },
  {
    id: 'task',
    label: 'Create a task',
    hint: 'Work with a deadline',
    accent: '#60a5fa',
    icon: <ListChecks size={19} />,
  },
  {
    id: 'link',
    label: 'Save a link',
    hint: 'Paste a URL to keep',
    accent: '#fbbf24',
    icon: <Link2 size={19} />,
  },
];

const pad = (n: number) => String(n).padStart(2, '0');
const toDateInput = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** The next full hour — the default can never be a time that has already passed. */
function nextHour(): Date {
  const d = new Date(Date.now() + 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  return d;
}
const defaultTime = () => `${pad(nextHour().getHours())}:00`;

export function QuickCaptureSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { refresh, toast, openVoice, navigate, openMemory, openAddMemory } = useApp();

  const [kind, setKind] = useState<CaptureKind>('choose');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [url, setUrl] = useState('');
  const [date, setDate] = useState(() => toDateInput(nextHour()));
  const [time, setTime] = useState(defaultTime);
  const [priority, setPriority] = useState<ReminderPriority>('medium');
  const [category, setCategory] = useState<ReminderCategory>('other');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setKind('choose');
    setTitle('');
    setBody('');
    setUrl('');
    setDate(toDateInput(nextHour()));
    setTime(defaultTime());
    setPriority('medium');
    setCategory('other');
    setError(null);
    setBusy(false);
  }, [open]);

  const reset = () => {
    setKind('choose');
    setTitle('');
    setBody('');
    setUrl('');
    setError(null);
  };

  const save = async () => {
    setError(null);
    if (kind === 'link') {
      if (!/^https?:\/\/\S+$/i.test(url.trim())) {
        setError('Paste a full link starting with http:// or https://');
        return;
      }
      if (!title.trim()) {
        setError('Give the link a title so you can find it later.');
        return;
      }
    } else if (!title.trim() && !(kind === 'note' && body.trim())) {
      setError('Add a title (or some text) before saving.');
      return;
    }

    setBusy(true);
    try {
      if (kind === 'note' || kind === 'memory') {
        // v1.3: never create a second copy of the same note. If it is already
        // here, open the existing record instead of duplicating it.
        const draft = {
          title: title.trim() || body.trim().slice(0, 60),
          content: body.trim(),
        };
        const duplicate = await services.memories.findDuplicate?.(draft);
        if (duplicate) {
          toast('You already saved this — opening that note instead.', 'info');
          await refresh();
          onClose();
          openMemory(duplicate.id);
          return;
        }
        const created = await services.memories.create({
          ...draft,
          type: 'note',
          category: 'notes',
          tags: ['quick-capture'],
        });
        await refresh();
        toast('Note saved');
        onClose();
        openMemory(created.id);
      } else if (kind === 'link') {
        const duplicate = await services.memories.findDuplicate?.({
          title: title.trim(),
          content: body.trim() || url.trim(),
        });
        if (duplicate) {
          toast('That link is already saved — opening it instead.', 'info');
          await refresh();
          onClose();
          openMemory(duplicate.id);
          return;
        }
        const created = await services.memories.create({
          title: title.trim(),
          content: body.trim() || url.trim(),
          type: 'link',
          category: 'notes',
          url: url.trim(),
          tags: ['quick-capture', 'link'],
        });
        await refresh();
        toast('Link saved');
        onClose();
        openMemory(created.id);
      } else if (kind === 'reminder') {
        const [h, m] = time.split(':').map(Number);
        const [y, mo, d] = date.split('-').map(Number);
        const dueAt = new Date(y, mo - 1, d, h, m);
        if (Number.isNaN(dueAt.getTime())) {
          setError('That date and time is not valid.');
          setBusy(false);
          return;
        }
        if (dueAt.getTime() < Date.now()) {
          setError('That time is in the past — choose a future time.');
          setBusy(false);
          return;
        }
        await services.reminders.create({
          title: title.trim(),
          description: body.trim() || undefined,
          dueAt: dueAt.toISOString(),
          frequency: 'once',
          priority,
          category,
        });
        await refresh();
        toast('Reminder created');
        onClose();
        navigate('reminders');
      } else if (kind === 'task') {
        let deadline: string | undefined;
        if (date) {
          const [h, m] = time.split(':').map(Number);
          const [y, mo, d] = date.split('-').map(Number);
          const at = new Date(y, mo - 1, d, h, m);
          if (!Number.isNaN(at.getTime())) deadline = at.toISOString();
        }
        await services.tasks.create({
          title: title.trim(),
          description: body.trim() || undefined,
          deadline,
          priority,
          category,
        });
        await refresh();
        toast('Task created');
        onClose();
        navigate('tasks');
      }
    } catch {
      setError('That could not be saved. Nothing was added.');
    } finally {
      setBusy(false);
    }
  };

  const voiceNote = () => {
    onClose();
    openVoice('note');
  };

  const titleFor: Record<Exclude<CaptureKind, 'choose'>, string> = {
    note: 'Quick note',
    memory: 'Text memory',
    reminder: 'New reminder',
    task: 'New task',
    link: 'Save a link',
  };

  return (
    <Sheet open={open} onClose={onClose} title={kind === 'choose' ? 'Quick capture' : titleFor[kind]}>
      {kind === 'choose' ? (
        <div className="qc">
          <p className="qc-lead">What are you capturing? Everything stays on this device.</p>
          <div className="qc-grid">
            {OPTIONS.slice(0, 1).map((option) => (
              <button
                key={option.id}
                className="qc-tile"
                onClick={() => {
                  setKind(option.id);
                  setError(null);
                }}
                data-capture={option.id}
              >
                <span className="qc-icon" style={{ background: `${option.accent}22`, color: option.accent }}>
                  {option.icon}
                </span>
                <span className="qc-text">
                  <strong>{option.label}</strong>
                  <span>{option.hint}</span>
                </span>
              </button>
            ))}

            {/* Voice opens the real assistant in voice-note mode. */}
            <button className="qc-tile" onClick={voiceNote} data-capture="voice">
              <span className="qc-icon" style={{ background: 'rgba(52,211,153,0.14)', color: '#34d399' }}>
                <Mic size={19} />
              </span>
              <span className="qc-text">
                <strong>Record a voice note</strong>
                <span>Speak it — the transcript is saved</span>
              </span>
            </button>

            {OPTIONS.slice(1).map((option) => (
              <button
                key={option.id}
                className="qc-tile"
                onClick={() => {
                  setKind(option.id);
                  setError(null);
                }}
                data-capture={option.id}
              >
                <span className="qc-icon" style={{ background: `${option.accent}22`, color: option.accent }}>
                  {option.icon}
                </span>
                <span className="qc-text">
                  <strong>{option.label}</strong>
                  <span>{option.hint}</span>
                </span>
              </button>
            ))}
          </div>
          <button
            className="qc-voice-cta"
            onClick={() => {
              onClose();
              openVoice('assistant');
            }}
          >
            <Mic size={15} /> Or use the full voice assistant
          </button>
          <button
            className="qc-more"
            onClick={() => {
              onClose();
              openAddMemory('choose');
            }}
          >
            Add a memory — photos, documents, dates, voice
          </button>
          <p className="qc-foot">
            <Type size={12} /> Microphone access is only requested when you tap a voice option.
          </p>
        </div>
      ) : (
        <div className="qc-form">
          <button className="qc-back" onClick={reset} aria-label="Back to capture options">
            <ChevronLeft size={15} /> All capture types
          </button>

          <div className="field">
            <label htmlFor="qc-title">{kind === 'link' ? 'What is this link?' : 'Title'}</label>
            <input
              id="qc-title"
              className="input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={
                kind === 'reminder'
                  ? 'Pay the electricity bill'
                  : kind === 'task'
                    ? 'Send the signed agreement'
                    : 'A short title'
              }
            />
          </div>

          {kind === 'link' && (
            <div className="field">
              <label htmlFor="qc-url">Link</label>
              <input
                id="qc-url"
                className="input"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://…"
                inputMode="url"
              />
            </div>
          )}

          {kind !== 'link' && (
            <div className="field">
              <label htmlFor="qc-body">{kind === 'note' || kind === 'memory' ? 'Details' : 'Notes (optional)'}</label>
              <textarea
                id="qc-body"
                className="textarea"
                rows={3}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder={kind === 'note' ? 'Write it down…' : 'Anything to add?'}
              />
            </div>
          )}

          {(kind === 'reminder' || kind === 'task') && (
            <>
              <div className="qc-row">
                <div className="field">
                  <label htmlFor="qc-date">{kind === 'task' ? 'Deadline (optional)' : 'Date'}</label>
                  <input
                    id="qc-date"
                    type="date"
                    className="input"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="qc-time">Time</label>
                  <input
                    id="qc-time"
                    type="time"
                    className="input"
                    value={time}
                    onChange={(e) => setTime(e.target.value)}
                  />
                </div>
              </div>

              <div className="field">
                <label>Priority</label>
                <div className="chip-row" role="group" aria-label="Priority">
                  {(['low', 'medium', 'high', 'urgent'] as ReminderPriority[]).map((p) => (
                    <button
                      key={p}
                      className={`chip ${priority === p ? 'active' : ''}`}
                      onClick={() => setPriority(p)}
                      aria-pressed={priority === p}
                    >
                      {p[0].toUpperCase() + p.slice(1)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="field">
                <label htmlFor="qc-category">Category</label>
                <select
                  id="qc-category"
                  className="select"
                  value={category}
                  onChange={(e) => setCategory(e.target.value as ReminderCategory)}
                >
                  <option value="personal">Personal</option>
                  <option value="work">Work</option>
                  <option value="bills">Bills &amp; payments</option>
                  <option value="health">Health appointments</option>
                  <option value="travel">Travel</option>
                  <option value="shopping">Shopping</option>
                  <option value="followups">Follow-ups</option>
                  <option value="dates">Important dates</option>
                  <option value="other">Other</option>
                </select>
              </div>
            </>
          )}

          {error && (
            <p className="field-error" role="alert">
              {error}
            </p>
          )}

          <div className="qc-actions">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={save} disabled={busy}>
              {busy ? 'Saving…' : kind === 'reminder' ? 'Create reminder' : kind === 'task' ? 'Create task' : 'Save'}
            </Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}
