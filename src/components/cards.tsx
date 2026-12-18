/**
 * Domain cards: memory + reminder. Used across Home, Memories, Search,
 * Reminders and detail screens so the experience stays consistent.
 */

import { Bell, Check, Clock, Trash2 } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import type { Memory, Reminder } from '../types';
import { DemoBadge, FreqBadge, reminderStatusLabel } from './ui';
import { MemoryListCard } from './memoryCards';

/* ---------------- Memory card ---------------- */

export function MemoryCard({ memory }: { memory: Memory }) {
  return <MemoryListCard memory={memory} />;
}

/* ---------------- Reminder card ---------------- */

export function ReminderCard({
  reminder,
  showActions = true,
  onDelete,
  onOpen,
}: {
  reminder: Reminder;
  showActions?: boolean;
  /** Optional delete handler; when provided a delete control is rendered in the card. */
  onDelete?: () => void;
  /** Optional tap handler for the card body (opens details/actions). */
  onOpen?: () => void;
}) {
  const { refresh, toast, openMemory } = useApp();
  const status = reminderStatusLabel(reminder);
  const done = reminder.status === 'completed';

  const handleComplete = async () => {
    await services.reminders.complete(reminder.id);
    await refresh();
    toast(done ? 'Reminder reopened.' : 'Reminder completed.');
  };

  const handleSnooze = async () => {
    await services.reminders.snooze(reminder.id, 60);
    await refresh();
    toast('Snoozed for 1 hour (local demo).', 'info');
  };

  return (
    <article className={`card reminder-card ${done ? 'done' : ''}`}>
      <button
        className={`rc-check ${done ? 'done' : ''}`}
        onClick={handleComplete}
        aria-label={done ? 'Mark as not done' : 'Mark complete'}
      >
        <Check size={15} strokeWidth={3.5} />
      </button>
      <div style={{ flex: 1, minWidth: 0 }}>
        <button
          className={`rc-main ${onOpen ? 'tappable' : ''}`}
          onClick={onOpen}
          disabled={!onOpen}
          aria-label={onOpen ? `Open actions for ${reminder.title}` : undefined}
        >
          <div className="row-between">
            <h3>{reminder.title}</h3>
            {reminder.isDemo && <DemoBadge />}
          </div>
          {reminder.description && <p className="rc-sub">{reminder.description}</p>}
        </button>
        <div className="mc-meta" style={{ marginTop: 8 }}>
          <span className={`due-label ${status.tone}`}>
            {done ? <Check size={12} /> : <Clock size={12} />} {status.text}
          </span>
          <FreqBadge frequency={reminder.frequency} />
          {reminder.memoryId && (
            <button
              className="btn btn-ghost btn-sm"
              style={{ padding: '2px 6px' }}
              onClick={() => openMemory(reminder.memoryId!)}
            >
              <Bell size={12} /> View memory
            </button>
          )}
        </div>
        {((showActions && !done) || onDelete) && (
          <div className="rc-actions">
            {showActions && !done && (
              <button className="btn btn-secondary btn-sm" onClick={handleSnooze}>
                Snooze 1h
              </button>
            )}
            {onDelete && (
              <button className="rc-delete" onClick={onDelete} aria-label={`Delete reminder: ${reminder.title}`}>
                <Trash2 size={15} />
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
