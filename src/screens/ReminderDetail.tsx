/**
 * Reminder detail — everything stored about one reminder, with the actions that
 * make sense for its real state: complete/reopen, snooze, edit, delete.
 */

import { useState } from 'react';
import {
  BellRing,
  CalendarDays,
  Check,
  Clock3,
  Link2,
  Pencil,
  Repeat,
  Trash2,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Header } from '../components/chrome';
import { Button, DemoBadge, EmptyState } from '../components/ui';
import { DeleteReminderSheet, SnoozeSheet, StateChip, PriorityChip, CategoryChip } from '../components/reminders';
import { priorityOf, reminderState, repeatLabel, STATE_LABEL } from '../lib/reminders';
import type { Reminder } from '../types';

function longDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export default function ReminderDetail() {
  const { reminders, selectedReminderId, goBack, editReminder, openMemory, refresh, toast, navigate } =
    useApp();
  const reminder: Reminder | undefined = reminders.find((r) => r.id === selectedReminderId);
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!reminder) {
    return (
      <div className="screen">
        <Header title="Reminder" onBack={goBack} showNotifications={false} />
        <div className="screen-body">
          <EmptyState
            icon={<BellRing size={26} />}
            title="This reminder is gone"
            body="It may have been deleted from this device. Your other reminders are still here."
            action={
              <Button size="sm" variant="secondary" onClick={() => navigate('reminders')}>
                Back to reminders
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  const state = reminderState(reminder);
  const done = reminder.status === 'completed';

  const toggleComplete = async () => {
    setBusy(true);
    try {
      await services.reminders.complete(reminder.id);
      await refresh();
      toast(done ? 'Reminder reopened' : 'Reminder completed');
    } catch {
      toast('Could not update this reminder', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="screen rm-detail-screen">
      <Header title="Reminder" onBack={goBack} showNotifications={false} />

      <div className="screen-body rm-detail">
        <section className="rm-detail-hero">
          <div className="rm-detail-chips">
            <StateChip state={state} />
            <PriorityChip priority={priorityOf(reminder)} />
            {reminder.isDemo && <DemoBadge />}
          </div>
          <h2 className={done ? 'done' : ''}>{reminder.title}</h2>
          {reminder.description && <p className="rm-detail-desc">{reminder.description}</p>}
        </section>

        <section className="rm-detail-card">
          <div className="rm-detail-row">
            <span className="rm-detail-label">
              <CalendarDays size={14} /> Date
            </span>
            <span className="rm-detail-value">{longDate(reminder.dueAt)}</span>
          </div>
          <div className="rm-detail-row">
            <span className="rm-detail-label">
              <Clock3 size={14} /> Time
            </span>
            <span className="rm-detail-value">{clock(reminder.dueAt)}</span>
          </div>
          <div className="rm-detail-row">
            <span className="rm-detail-label">
              <Repeat size={14} /> Repeat
            </span>
            <span className="rm-detail-value">{repeatLabel(reminder)}</span>
          </div>
          {reminder.frequency !== 'once' && (
            <div className="rm-detail-note">
              Completing it moves this same reminder to its next date — no second copy is created.
            </div>
          )}
          {!!reminder.completedCount && (
            <div className="rm-detail-row">
              <span className="rm-detail-label">Done before</span>
              <span className="rm-detail-value">
                {reminder.completedCount}×
                {reminder.lastCompletedAt ? ` · last ${longDate(reminder.lastCompletedAt)}` : ''}
              </span>
            </div>
          )}
          <div className="rm-detail-row">
            <span className="rm-detail-label">Category</span>
            <span className="rm-detail-value">
              <CategoryChip category={reminder.category} />
            </span>
          </div>
          <div className="rm-detail-row">
            <span className="rm-detail-label">Status</span>
            <span className="rm-detail-value">
              {done ? `Completed${reminder.completedAt ? ` · ${longDate(reminder.completedAt)}` : ''}` : STATE_LABEL[state]}
            </span>
          </div>
          <div className="rm-detail-row">
            <span className="rm-detail-label">Created</span>
            <span className="rm-detail-value">{longDate(reminder.createdAt)}</span>
          </div>
        </section>

        {reminder.notes && (
          <section className="rm-detail-notes">
            <h3>Notes</h3>
            <p>{reminder.notes}</p>
          </section>
        )}

        {reminder.memoryId && (
          <button className="rm-detail-link" onClick={() => openMemory(reminder.memoryId!)}>
            <Link2 size={15} /> Open the linked memory
          </button>
        )}

        <div className="rm-detail-actions">
          <Button onClick={toggleComplete} disabled={busy}>
            <Check size={16} /> {done ? 'Reopen reminder' : 'Mark complete'}
          </Button>
          {!done && (
            <Button variant="secondary" onClick={() => setSnoozeOpen(true)}>
              <Clock3 size={16} /> Snooze
            </Button>
          )}
          <Button variant="secondary" onClick={() => editReminder(reminder.id)}>
            <Pencil size={16} /> Edit
          </Button>
          <Button variant="ghost" className="tlx-danger" onClick={() => setDeleteOpen(true)}>
            <Trash2 size={16} /> Delete
          </Button>
        </div>

        <p className="rm-foot">
          Stored on this device only. No system alarm is scheduled — see the notification status on
          the reminders screen.
        </p>
      </div>

      <SnoozeSheet reminder={reminder} open={snoozeOpen} onClose={() => setSnoozeOpen(false)} />
      <DeleteReminderSheet
        reminder={deleteOpen ? reminder : null}
        onClose={() => setDeleteOpen(false)}
      />
    </div>
  );
}
