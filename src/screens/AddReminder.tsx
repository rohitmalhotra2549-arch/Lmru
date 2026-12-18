/**
 * Create or edit a reminder.
 *
 * The same screen does both jobs: `reminderEditSeed` in the app context decides
 * which. Validation happens before anything is written, and an invalid
 * date/time combination is refused rather than silently corrected.
 */

import { useMemo, useState } from 'react';
import { BellRing, CalendarDays, Check, Clock3 } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Header } from '../components/chrome';
import { Button, DemoNotice } from '../components/ui';
import {
  PRIORITIES,
  REMINDER_CATEGORIES,
  REPEAT_OPTIONS,
  categoryMeta,
  priorityMeta,
  repeatLabel,
} from '../lib/reminders';
import type { ReminderCategory, ReminderFrequency, ReminderPriority } from '../types';

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function defaultParts(): { date: string; time: string } {
  const d = new Date();
  d.setMinutes(d.getMinutes() + 60, 0, 0);
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

function partsOf(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

export default function AddReminder() {
  const {
    reminders,
    memories,
    refresh,
    toast,
    goBack,
    reminderMemorySeed,
    clearReminderSeed,
    reminderEditSeed,
    clearReminderEditSeed,
  } = useApp();

  const editing = reminderEditSeed ? reminders.find((r) => r.id === reminderEditSeed) : undefined;
  const initial = editing ? partsOf(editing.dueAt) : defaultParts();

  const [title, setTitle] = useState(editing?.title ?? '');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [notes, setNotes] = useState(editing?.notes ?? '');
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [frequency, setFrequency] = useState<ReminderFrequency>(editing?.frequency ?? 'once');
  const [repeatDays, setRepeatDays] = useState(String(editing?.repeatEveryDays ?? 2));
  const [priority, setPriority] = useState<ReminderPriority>(editing?.priority ?? 'medium');
  const [category, setCategory] = useState<ReminderCategory>(editing?.category ?? 'other');
  const [memoryId, setMemoryId] = useState(editing?.memoryId ?? reminderMemorySeed ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const dueAt = useMemo(() => {
    if (!date || !time) return null;
    const d = new Date(`${date}T${time}:00`);
    return Number.isNaN(d.getTime()) ? null : d;
  }, [date, time]);

  const preview = useMemo(() => {
    if (!dueAt) return null;
    return dueAt.toLocaleString(undefined, {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
    });
  }, [dueAt]);

  /** Validate every field combination before writing. */
  const validate = (): string | null => {
    if (!title.trim()) return 'Give your reminder a title.';
    if (!date) return 'Pick a date.';
    if (!time) return 'Pick a time.';
    if (!dueAt) return 'That date and time could not be understood.';
    if (frequency === 'custom') {
      const days = Number(repeatDays);
      if (!Number.isFinite(days) || days < 1 || days > 365) {
        return 'Custom repeat must be between 1 and 365 days.';
      }
    }
    // A brand-new reminder must be in the future. Editing an existing one is
    // allowed to keep its original (possibly overdue) time.
    if (!editing && dueAt.getTime() < Date.now()) {
      return 'That date and time has already passed. Choose a future time.';
    }
    return null;
  };

  const save = async () => {
    const problem = validate();
    setError(problem);
    if (problem) {
      toast(problem, 'error');
      return;
    }
    if (!dueAt) return;
    setBusy(true);
    try {
      const payload = {
        title: title.trim(),
        description: description.trim() || undefined,
        notes: notes.trim() || undefined,
        dueAt: dueAt.toISOString(),
        frequency,
        repeatEveryDays: frequency === 'custom' ? Number(repeatDays) : undefined,
        priority,
        category,
        memoryId: memoryId || undefined,
      };
      if (editing) {
        await services.reminders.update(editing.id, payload);
        toast('Reminder updated');
      } else {
        await services.reminders.create(payload);
        toast('Reminder set');
      }
      await refresh();
      clearReminderSeed();
      clearReminderEditSeed();
      goBack();
    } catch {
      toast('Could not save the reminder', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="screen rm-editor-screen">
      <Header
        title={editing ? 'Edit reminder' : 'New reminder'}
        onBack={() => {
          clearReminderSeed();
          clearReminderEditSeed();
          goBack();
        }}
        showNotifications={false}
      />

      <div className="screen-body rm-editor">
        <DemoNotice>
          Reminders live on this device. Browser notifications can fire while the app is open;
          background delivery needs the native Android build.
        </DemoNotice>

        <div className="field">
          <label htmlFor="rem-title">Reminder</label>
          <input
            id="rem-title"
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="What should I remind you about?"
            autoFocus
          />
        </div>

        <div className="field">
          <label htmlFor="rem-desc">Description (optional)</label>
          <textarea
            id="rem-desc"
            className="textarea"
            style={{ minHeight: 70 }}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Anything else to know?"
          />
        </div>

        <div className="rm-editor-grid">
          <div className="field">
            <label htmlFor="rem-date">
              <CalendarDays size={13} /> Date
            </label>
            <input
              id="rem-date"
              className="input"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="rem-time">
              <Clock3 size={13} /> Time
            </label>
            <input
              id="rem-time"
              className="input"
              type="time"
              value={time}
              onChange={(e) => setTime(e.target.value)}
            />
          </div>
        </div>

        <div className="field">
          <label>Repeat</label>
          <div className="chip-row rm-repeat-row" role="group" aria-label="Repeat">
            {REPEAT_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                className={`chip ${frequency === option.id ? 'active' : ''}`}
                onClick={() => setFrequency(option.id)}
                aria-pressed={frequency === option.id}
              >
                {option.label}
              </button>
            ))}
          </div>
          {frequency === 'custom' && (
            <div className="rm-repeat-custom">
              <label htmlFor="rem-repeat-days">Every</label>
              <input
                id="rem-repeat-days"
                className="input"
                type="number"
                min={1}
                max={365}
                value={repeatDays}
                onChange={(e) => setRepeatDays(e.target.value)}
              />
              <span>days</span>
            </div>
          )}
        </div>

        <div className="field">
          <label>Priority</label>
          <div className="chip-row" role="group" aria-label="Priority">
            {PRIORITIES.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`chip prio-chip ${priority === p.id ? 'active' : ''}`}
                style={
                  priority === p.id
                    ? { background: p.accent, borderColor: 'transparent', color: '#0a0f1e' }
                    : { color: p.accent }
                }
                onClick={() => setPriority(p.id)}
                aria-pressed={priority === p.id}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label htmlFor="rem-category">Category</label>
          <select
            id="rem-category"
            className="select"
            value={category}
            onChange={(e) => setCategory(e.target.value as ReminderCategory)}
          >
            {REMINDER_CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="rem-notes">Notes (optional)</label>
          <textarea
            id="rem-notes"
            className="textarea"
            style={{ minHeight: 60 }}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Phone number, address, anything to have ready"
          />
        </div>

        <div className="field">
          <label htmlFor="rem-memory">Link to a memory (optional)</label>
          <select
            id="rem-memory"
            className="select"
            value={memoryId}
            onChange={(e) => setMemoryId(e.target.value)}
          >
            <option value="">No linked memory</option>
            {memories.map((m) => (
              <option key={m.id} value={m.id}>
                {m.title}
              </option>
            ))}
          </select>
        </div>

        <div className="rm-preview" aria-live="polite">
          <span className="rm-preview-head">
            <BellRing size={13} /> Will appear as
          </span>
          <strong>{title.trim() || 'Untitled reminder'}</strong>
          <span className="rm-preview-meta">
            {preview ?? 'Pick a date and time'} · {priorityMeta(priority).label} priority ·{' '}
            {categoryMeta(category).label} ·{' '}
            {repeatLabel({ frequency, repeatEveryDays: Number(repeatDays) })}
          </span>
          {dueAt && dueAt.getTime() < Date.now() && (
            <span className="rm-preview-warn">
              This time is already in the past — the reminder will show as overdue.
            </span>
          )}
        </div>

        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}

        <Button onClick={save} disabled={busy}>
          <Check size={17} /> {busy ? 'Saving…' : editing ? 'Save changes' : 'Set reminder'}
        </Button>
      </div>
    </div>
  );
}
