/**
 * Reminder UI pieces shared by the Reminders screen, the detail screen and the
 * Home briefing: priority / category / state chips, the reminder row, the snooze
 * sheet and the notification capability panel.
 */

import { useEffect, useMemo, useState } from 'react';
import { BellRing, Check, Clock3, ShieldCheck, Sparkles, Trash2, TriangleAlert } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { captureDeletion } from '../services/data/deletions';
import type { NotificationCapability, Reminder } from '../types';
import { Button, DemoBadge, Sheet, reminderStatusLabel } from './ui';
import {
  categoryMeta,
  priorityMeta,
  priorityOf,
  repeatLabel,
  isRepeating,
  reminderState,
  STATE_LABEL,
} from '../lib/reminders';

/* ---------------- chips ---------------- */

export function PriorityChip({ priority }: { priority: Reminder['priority'] }) {
  const meta = priorityMeta(priority);
  return (
    <span className="rm-chip rm-prio" style={{ background: meta.tint, color: meta.accent }}>
      <i className="rm-dot" style={{ background: meta.accent }} />
      {meta.label}
    </span>
  );
}

export function CategoryChip({ category }: { category: Reminder['category'] }) {
  const meta = categoryMeta(category);
  return (
    <span className="rm-chip rm-cat">
      <i className="rm-dot" style={{ background: meta.accent }} />
      {meta.label}
    </span>
  );
}

export function StateChip({ state }: { state: ReturnType<typeof reminderState> }) {
  return <span className={`rm-chip rm-state ${state}`}>{STATE_LABEL[state]}</span>;
}

/* ---------------- reminder row ---------------- */

export function ReminderRow({
  reminder,
  onOpen,
  showActions = true,
}: {
  reminder: Reminder;
  onOpen: () => void;
  showActions?: boolean;
}) {
  const { refresh, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const done = reminder.status === 'completed';
  const status = reminderStatusLabel(reminder);
  const state = reminderState(reminder);

  const complete = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await services.reminders.complete(reminder.id);
      await refresh();
      toast(done ? 'Reminder reopened' : 'Reminder completed');
    } finally {
      setBusy(false);
    }
  };

  const snooze = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await services.reminders.snooze(reminder.id, 60);
      await refresh();
      toast('Snoozed for 1 hour', 'info');
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className={`card reminder-card rm-card ${done ? 'done' : ''} state-${state}`}>
      <button
        className={`rc-check ${done ? 'done' : ''}`}
        onClick={complete}
        aria-label={done ? `Reopen ${reminder.title}` : `Complete ${reminder.title}`}
        aria-pressed={done}
      >
        <Check size={15} strokeWidth={3.5} />
      </button>

      <div className="rm-card-body">
        <button className="rc-main" onClick={onOpen} aria-label={`Open details for ${reminder.title}`}>
          <span className="rm-top">
            <span className="rm-title">{reminder.title}</span>
            {reminder.isDemo && <DemoBadge />}
          </span>
          {reminder.description && <span className="rc-sub">{reminder.description}</span>}
        </button>

        <div className="rm-meta">
          <span className={`due-label ${status.tone}`}>
            {done ? <Check size={12} /> : <Clock3 size={12} />} {status.text}
          </span>
          <PriorityChip priority={priorityOf(reminder)} />
          <CategoryChip category={reminder.category} />
          {isRepeating(reminder) && <span className="rm-chip rm-repeat">{repeatLabel(reminder)}</span>}
          {!done && !!reminder.completedCount && (
            <span className="rm-chip rm-hist">
              Done {reminder.completedCount}×
              {reminder.lastCompletedAt
                ? ` · last ${new Date(reminder.lastCompletedAt).toLocaleDateString([], {
                    month: 'short',
                    day: 'numeric',
                  })}`
                : ''}
            </span>
          )}
        </div>

        {showActions && (
          <div className="rc-actions">
            {!done && (
              <button className="btn btn-secondary btn-sm" onClick={snooze} disabled={busy}>
                Snooze 1h
              </button>
            )}
            <button className="btn btn-ghost btn-sm" onClick={onOpen}>
              {done ? 'View' : 'Details'}
            </button>
            {reminder.notes && (
              <span className="rm-note-flag">
                <Sparkles size={11} /> has notes
              </span>
            )}
          </div>
        )}
      </div>
    </article>
  );
}

/* ---------------- snooze ---------------- */

export const SNOOZE_OPTIONS: { id: string; label: string; minutes?: number; tomorrow?: boolean }[] = [
  { id: '10m', label: '10 minutes', minutes: 10 },
  { id: '30m', label: '30 minutes', minutes: 30 },
  { id: '1h', label: '1 hour', minutes: 60 },
  { id: 'tomorrow', label: 'Tomorrow 9am', tomorrow: true },
  { id: 'custom', label: 'Choose custom time' },
];

function tomorrowAtNine(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.toISOString();
}

function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function SnoozeSheet({
  reminder,
  open,
  onClose,
}: {
  reminder: Reminder | null;
  open: boolean;
  onClose: () => void;
}) {
  const { refresh, toast } = useApp();
  const [custom, setCustom] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !reminder) return;
    // Default the custom picker to one hour from now (rounded up to the next
    // quarter hour) so it is never pre-filled with a time in the past.
    const next = new Date(Date.now() + 60 * 60 * 1000);
    next.setSeconds(0, 0);
    next.setMinutes(Math.ceil(next.getMinutes() / 15) * 15);
    setCustom(toLocalInput(next.toISOString()));
  }, [open, reminder]);

  const apply = async (minutes?: number, iso?: string) => {
    if (!reminder) return;
    setBusy(true);
    try {
      if (iso) await services.reminders.snoozeUntil(reminder.id, iso);
      else await services.reminders.snooze(reminder.id, minutes ?? 60);
      await refresh();
      toast(iso ? 'Reminder moved to that time' : 'Reminder snoozed', 'info');
      onClose();
    } catch {
      toast('Could not snooze this reminder', 'error');
    } finally {
      setBusy(false);
    }
  };

  const customIso = useMemo(() => {
    if (!custom) return null;
    const d = new Date(custom);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }, [custom]);

  const customInPast = !!customIso && new Date(customIso).getTime() <= Date.now();

  return (
    <Sheet open={open} onClose={onClose} title="Snooze reminder">
      {reminder && (
        <div className="rm-snooze">
          <p className="rm-sheet-sub">
            {reminder.title} · {reminderStatusLabel(reminder).text}
          </p>
          <div className="rm-snooze-grid">
            {SNOOZE_OPTIONS.filter((o) => o.id !== 'custom').map((option) => (
              <button
                key={option.id}
                className="rm-snooze-btn"
                disabled={busy}
                onClick={() =>
                  option.tomorrow ? apply(undefined, tomorrowAtNine()) : apply(option.minutes)
                }
              >
                <Clock3 size={15} />
                {option.label}
              </button>
            ))}
          </div>

          <div className="rm-snooze-custom">
            <label htmlFor="snooze-custom">
              Choose custom time
              <input
                id="snooze-custom"
                type="datetime-local"
                className="input"
                value={custom}
                onChange={(e) => setCustom(e.target.value)}
              />
            </label>
            <Button
              size="sm"
              disabled={busy || !customIso || customInPast}
              onClick={() => customIso && apply(undefined, customIso)}
            >
              Snooze to this time
            </Button>
            {customInPast && (
              <p className="rm-preview-warn">Pick a time in the future to snooze.</p>
            )}
          </div>
          <p className="field-hint">
            Snoozing only moves the stored due time on this device. No system alarm is scheduled in
            this build.
          </p>
        </div>
      )}
    </Sheet>
  );
}

/* ---------------- notification capability ---------------- */

export function NotificationPanel() {
  const { toast } = useApp();
  const [cap, setCap] = useState<NotificationCapability | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    services.notifications.capability().then((c) => alive && setCap(c));
    return () => {
      alive = false;
    };
  }, []);

  const ask = async () => {
    setBusy(true);
    try {
      const next = await services.notifications.requestPermission();
      setCap(next);
      toast(
        next.permission === 'granted' ? 'Browser notifications enabled' : 'Permission not granted',
        next.permission === 'granted' ? 'success' : 'info',
      );
    } finally {
      setBusy(false);
    }
  };

  const test = async () => {
    setBusy(true);
    try {
      const res = await services.notifications.show({
        title: 'Let Me Remind You',
        body: 'This is a test notification from your reminders.',
      });
      setResult(res.reason);
      toast(res.shown ? 'Test notification sent' : 'Saved to your in-app inbox', 'info');
    } finally {
      setBusy(false);
    }
  };

  if (!cap) return null;

  const granted = cap.permission === 'granted';
  const tone = granted ? 'ok' : cap.permission === 'denied' ? 'blocked' : 'idle';

  return (
    <section className={`rm-notif ${tone}`} aria-label="Notification status">
      <div className="rm-notif-head">
        {granted ? <ShieldCheck size={15} /> : <BellRing size={15} />}
        <div>
          <strong>
            {granted
              ? 'Browser notifications are on'
              : cap.permission === 'denied'
                ? 'Browser notifications are blocked'
                : cap.permission === 'unsupported'
                  ? 'Notifications are not available in this browser'
                  : 'Browser notifications are off'}
          </strong>
          <span>
            They can only fire <em>while this app is open</em>. Nothing is scheduled in the background
            yet.
          </span>
        </div>
      </div>

      <div className="rm-notif-actions">
        {!granted && cap.browserSupported && cap.permission !== 'denied' && (
          <Button size="sm" variant="secondary" onClick={ask} disabled={busy}>
            Enable notifications
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={test} disabled={busy}>
          Send a test
        </Button>
      </div>

      {result && <p className="rm-notif-result">{result}</p>}

      <details className="rm-notif-native">
        <summary>
          <TriangleAlert size={12} /> Background notifications need the native Android build
        </summary>
        <ul>
          {cap.nativeRequirements.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p>
          This build has no service worker, no OS alarm and no Android project — closing the app
          means nothing fires.
        </p>
      </details>
    </section>
  );
}

/* ---------------- delete confirmation ---------------- */

export function DeleteReminderSheet({
  reminder,
  onClose,
}: {
  reminder: Reminder | null;
  onClose: () => void;
}) {
  const { refresh, toast, goBack, undoDelete } = useApp();
  const [busy, setBusy] = useState(false);

  const remove = async () => {
    if (!reminder) return;
    setBusy(true);
    // v1.5: capture the record first, and report a refusal instead of leaving
    // an unhandled rejection behind a "deleted" toast that never happened.
    const snapshot = captureDeletion({ kind: 'reminder', reminders: [reminder] });
    try {
      await services.reminders.remove(reminder.id);
      await refresh();
      onClose();
      goBack();
      toast('Reminder deleted.', 'success', {
        label: 'Undo',
        run: () => void undoDelete(snapshot.id),
      });
    } catch (error) {
      toast(
        error instanceof Error ? error.message : 'This reminder could not be deleted.',
        'error',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={Boolean(reminder)} onClose={onClose} title="Delete this reminder?">
      <p className="subtle" style={{ marginBottom: 16 }}>
        “{reminder?.title}” will be removed from this device. You can undo this straight after from
        the message that appears, or later from Settings → Data &amp; recovery.
      </p>
      <div style={{ display: 'flex', gap: 10 }}>
        <Button variant="secondary" style={{ flex: 1 }} onClick={onClose}>
          Keep it
        </Button>
        <Button variant="danger" style={{ flex: 1 }} onClick={remove} disabled={busy}>
          <Trash2 size={15} /> Delete
        </Button>
      </div>
    </Sheet>
  );
}
