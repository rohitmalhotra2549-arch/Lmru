/**
 * Smart add — type a sentence, see exactly what the app understood, confirm.
 *
 * The parser is local and deterministic (`src/lib/smartReminder.ts`). When a
 * date or time is missing or ambiguous the sheet asks instead of guessing, and
 * nothing is saved until the user confirms the interpreted details.
 */

import { useMemo, useState } from 'react';
import { Sparkles, Wand2 } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Button, Sheet } from './ui';
import { parseReminderText, type SmartParseResult } from '../lib/smartReminder';
import { REPEAT_OPTIONS, categoryMeta, priorityMeta } from '../lib/reminders';
import type { ReminderCategory, ReminderFrequency, ReminderPriority } from '../types';

const EXAMPLES = [
  'Remind me tomorrow at 10 AM to call the electrician.',
  'Pay electricity bill on December 13 at 6 PM.',
  'Remind me every month to pay rent.',
  'Remind me next Monday at 9 AM to follow up with the client.',
];

function toDateInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function toTimeInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function dueLabel(dueAt: string): string {
  return new Date(dueAt).toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

interface Confirmed {
  title: string;
  date: string;
  time: string;
  frequency: ReminderFrequency;
  repeatEveryDays?: number;
  priority: ReminderPriority;
  category: ReminderCategory;
  matched: string[];
}

export function SmartAddSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { refresh, toast } = useApp();
  const [text, setText] = useState('');
  const [parsed, setParsed] = useState<SmartParseResult | null>(null);
  const [draft, setDraft] = useState<Confirmed | null>(null);
  const [needsAnswer, setNeedsAnswer] = useState(false);
  const [showPicker, setShowPicker] = useState(false);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setText('');
    setParsed(null);
    setDraft(null);
    setNeedsAnswer(false);
    setShowPicker(false);
  };

  const close = () => {
    reset();
    onClose();
  };

  const interpret = (value = text) => {
    const result = parseReminderText(value);
    setParsed(result);
    if (!result.draft) {
      setDraft(null);
      return;
    }
    setDraft({
      title: result.draft.title,
      date: toDateInput(result.draft.dueAt),
      time: result.draft.hasTime ? toTimeInput(result.draft.dueAt) : '',
      frequency: result.draft.frequency,
      repeatEveryDays: result.draft.repeatEveryDays,
      priority: result.draft.priority,
      category: result.draft.category,
      matched: result.draft.matched,
    });
    setNeedsAnswer(result.status !== 'ready');
    setShowPicker(false);
  };

  const dueAt = useMemo(() => {
    if (!draft || !draft.date) return null;
    const time = draft.time || '09:00';
    const iso = new Date(`${draft.date}T${time}:00`);
    return Number.isNaN(iso.getTime()) ? null : iso.toISOString();
  }, [draft]);

  const canSave = Boolean(draft && dueAt && draft.title.trim());

  const save = async () => {
    if (!draft || !dueAt) return;
    setBusy(true);
    try {
      await services.reminders.create({
        title: draft.title,
        dueAt,
        frequency: draft.frequency,
        repeatEveryDays: draft.repeatEveryDays,
        priority: draft.priority,
        category: draft.category,
      });
      await refresh();
      toast('Reminder created from your sentence');
      close();
    } catch {
      toast('Could not create that reminder', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={close} title="Smart add">
      <div className="smart">
        <p className="smart-lead">
          Write it the way you'd say it. Everything is parsed on this device — the confirmation below
          is exactly what will be saved.
        </p>

        <textarea
          id="smart-input"
          className="textarea smart-input"
          placeholder="Remind me tomorrow at 10 AM to call the electrician."
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setParsed(null);
            setDraft(null);
          }}
          rows={3}
        />

        <div className="smart-examples">
          {EXAMPLES.map((example) => (
            <button
              key={example}
              className="smart-example"
              onClick={() => {
                setText(example);
                interpret(example);
              }}
            >
              {example}
            </button>
          ))}
        </div>

        <Button onClick={() => interpret()} disabled={!text.trim()}>
          <Wand2 size={16} /> Interpret sentence
        </Button>

        {parsed && !parsed.draft && (
          <div className="smart-ask">
            <strong>I need a little more</strong>
            <p>{parsed.question}</p>
          </div>
        )}

        {draft && parsed && (
          <div className="smart-card" data-status={parsed.status}>
            <div className="smart-card-head">
              <Sparkles size={14} />
              <span>{parsed.status === 'ready' ? 'Here is what I understood' : 'Almost there'}</span>
            </div>

            <label className="smart-field">
              Reminder
              <input
                id="smart-title"
                className="input"
                value={draft.title}
                onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              />
            </label>

            <div className="smart-row">
              <label className="smart-field">
                Date
                <input
                  id="smart-date"
                  type="date"
                  className="input"
                  value={draft.date}
                  onChange={(e) => {
                    setDraft({ ...draft, date: e.target.value });
                    setNeedsAnswer(false);
                  }}
                />
              </label>
              <label className="smart-field">
                Time
                <input
                  id="smart-time"
                  type="time"
                  className="input"
                  value={draft.time}
                  onChange={(e) => {
                    setDraft({ ...draft, time: e.target.value });
                    setNeedsAnswer(false);
                  }}
                />
              </label>
            </div>

            <div className="smart-facts">
              <span className="rm-chip rm-prio" style={{ background: priorityMeta(draft.priority).tint, color: priorityMeta(draft.priority).accent }}>
                {priorityMeta(draft.priority).label} priority
              </span>
              <span className="rm-chip rm-cat">
                <i className="rm-dot" style={{ background: categoryMeta(draft.category).accent }} />
                {categoryMeta(draft.category).label}
              </span>
              <span className="rm-chip rm-repeat">
                {REPEAT_OPTIONS.find((r) => r.id === draft.frequency)?.label ?? 'Never'}
                {draft.frequency === 'custom' && draft.repeatEveryDays
                  ? ` · every ${draft.repeatEveryDays} days`
                  : ''}
              </span>
            </div>

            {dueAt && (
              <p className="smart-due">
                Will fire on <strong>{dueLabel(dueAt)}</strong>
              </p>
            )}

            {parsed.notes.map((note) => (
              <p key={note} className="smart-note">
                {note}
              </p>
            ))}

            {needsAnswer && (
              <div className="smart-ask">
                <strong>{parsed.question ?? 'Can you clarify the date and time?'}</strong>
                <div className="smart-choices">
                  {parsed.choices.map((choice) => (
                    <button
                      key={choice.id}
                      className="smart-choice"
                      onClick={() => {
                        if (choice.iso) {
                          setDraft({
                            ...draft,
                            date: toDateInput(choice.iso),
                            time: toTimeInput(choice.iso),
                          });
                          setNeedsAnswer(false);
                          setShowPicker(false);
                        } else {
                          setShowPicker(true);
                        }
                      }}
                    >
                      {choice.label}
                    </button>
                  ))}
                </div>
                {showPicker && (
                  <p className="smart-note">
                    Pick the exact date and time above — the fields are editable.
                  </p>
                )}
              </div>
            )}

            <Button onClick={save} disabled={busy || !canSave || needsAnswer}>
              Save reminder
            </Button>
            {!dueAt && <p className="field-error">Choose a date before saving.</p>}
          </div>
        )}
      </div>
    </Sheet>
  );
}
