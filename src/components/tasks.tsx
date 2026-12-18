/**
 * Task UI: the task row, the progress bar and the create/edit sheet.
 *
 * Completion is a state change on the task itself — a completed task is never
 * counted as pending and reopening it makes it pending again.
 */

import { useEffect, useState } from 'react';
import { CalendarClock, Check, CircleDot, Pencil, Play, RotateCcw, Trash2 } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { captureDeletion } from '../services/data/deletions';
import type { ReminderCategory, ReminderPriority, Task, TaskStatus } from '../types';
import { Button, DemoBadge, Sheet } from './ui';
import { PRIORITIES, REMINDER_CATEGORIES, priorityMeta } from '../lib/reminders';
import { TASK_STATE_LABEL, TASK_STATUS_META, isOverdue, taskState } from '../lib/tasks';

function deadlineLabel(task: Task): string {
  if (!task.deadline) return 'No deadline';
  const d = new Date(task.deadline);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function TaskProgressBar({
  completed,
  total,
  percent,
  overdue,
}: {
  completed: number;
  total: number;
  percent: number;
  overdue: number;
}) {
  return (
    <section className="task-progress" aria-label="Task progress">
      <div className="task-progress-head">
        <strong>
          {completed} of {total} done
        </strong>
        <span>{percent}%</span>
      </div>
      <div className="task-progress-track">
        <div className="task-progress-fill" style={{ width: `${percent}%` }} />
      </div>
      <p>
        {total === 0
          ? 'No tasks yet — add one to start tracking progress.'
          : overdue > 0
            ? `${overdue} overdue · ${total - completed - overdue} still upcoming`
            : completed === total
              ? 'Everything is done. Nicely played.'
              : 'Nothing is overdue.'}
      </p>
    </section>
  );
}

export function TaskCard({ task, onEdit }: { task: Task; onEdit: () => void }) {
  const { refresh, toast } = useApp();
  const [busy, setBusy] = useState(false);
  const done = task.status === 'completed';
  const state = taskState(task);

  const run = async (fn: () => Promise<void>, message: string) => {
    setBusy(true);
    try {
      await fn();
      await refresh();
      toast(message);
    } catch {
      toast('Could not update this task', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <article className={`card task-card ${done ? 'done' : ''} state-${state}`}>
      <button
        className={`rc-check ${done ? 'done' : ''}`}
        onClick={() =>
          run(
            () => (done ? services.tasks.reopen(task.id) : services.tasks.complete(task.id)),
            done ? 'Task reopened' : 'Task completed',
          )
        }
        aria-label={done ? `Reopen ${task.title}` : `Complete ${task.title}`}
        aria-pressed={done}
        disabled={busy}
      >
        <Check size={15} strokeWidth={3.5} />
      </button>

      <div className="task-card-body">
        <button className="task-main" onClick={onEdit} aria-label={`Edit ${task.title}`}>
          <span className="rm-top">
            <span className={`task-title ${done ? 'done' : ''}`}>{task.title}</span>
            {task.isDemo && <DemoBadge />}
          </span>
          {task.description && <span className="rc-sub">{task.description}</span>}
        </button>

        <div className="rm-meta">
          <span
            className={`due-label ${done ? 'completed' : !task.deadline ? 'none' : state === 'overdue' ? 'overdue' : 'today'}`}
          >
            <CalendarClock size={12} />
            {done ? TASK_STATE_LABEL.completed : deadlineLabel(task)}
          </span>
          <span
            className="rm-chip rm-prio"
            style={{
              background: priorityMeta(task.priority).tint,
              color: priorityMeta(task.priority).accent,
            }}
          >
            <i className="rm-dot" style={{ background: priorityMeta(task.priority).accent }} />
            {priorityMeta(task.priority).label}
          </span>
          <span className="rm-chip rm-cat">
            <i
              className="rm-dot"
              style={{ background: REMINDER_CATEGORIES.find((c) => c.id === task.category)?.accent ?? '#94a3b8' }}
            />
            {REMINDER_CATEGORIES.find((c) => c.id === task.category)?.label ?? 'Other'}
          </span>
          {/* Overdue already says the task is open, so the status chip would
              just repeat itself. */}
          {!done && !isOverdue(task) && (
            <span className={`rm-chip rm-status ${TASK_STATUS_META[task.status].tone}`}>
              {TASK_STATUS_META[task.status].label}
            </span>
          )}
          {!done && isOverdue(task) && <span className="rm-chip rm-state overdue">Overdue</span>}
        </div>

        <div className="rc-actions">
          {!done && task.status === 'pending' && (
            <button
              className="btn btn-secondary btn-sm"
              onClick={() =>
                run(async () => {
                  await services.tasks.update(task.id, { status: 'in_progress' });
                }, 'Task started')
              }
              disabled={busy}
            >
              <Play size={12} /> Start
            </button>
          )}
          {!done && task.status === 'in_progress' && (
            <button
              className="btn btn-secondary btn-sm"
              onClick={() =>
                run(async () => {
                  await services.tasks.update(task.id, { status: 'pending' });
                }, 'Task paused')
              }
              disabled={busy}
            >
              <CircleDot size={12} /> Pause
            </button>
          )}
          {done && (
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => run(() => services.tasks.reopen(task.id), 'Task reopened')}
              disabled={busy}
            >
              <RotateCcw size={12} /> Reopen
            </button>
          )}
          <button className="btn btn-ghost btn-sm" onClick={onEdit}>
            <Pencil size={12} /> Edit
          </button>
        </div>
      </div>
    </article>
  );
}

/* ---------------- editor ---------------- */

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function defaultDeadline(): { date: string; time: string } {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(18, 0, 0, 0);
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: '18:00',
  };
}

function partsOf(iso?: string): { date: string; time: string } {
  if (!iso) return { date: '', time: '' };
  const d = new Date(iso);
  return {
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
    time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
  };
}

export function TaskEditorSheet({
  open,
  task,
  onClose,
}: {
  open: boolean;
  task: Task | null;
  onClose: () => void;
}) {
  const { refresh, toast, undoDelete } = useApp();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [date, setDate] = useState('');
  const [time, setTime] = useState('');
  const [hasDeadline, setHasDeadline] = useState(true);
  const [priority, setPriority] = useState<ReminderPriority>('medium');
  const [category, setCategory] = useState<ReminderCategory>('other');
  const [status, setStatus] = useState<TaskStatus>('pending');
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const defaults = task ? partsOf(task.deadline) : defaultDeadline();
    setTitle(task?.title ?? '');
    setDescription(task?.description ?? '');
    setDate(defaults.date);
    setTime(defaults.time);
    setHasDeadline(task ? Boolean(task.deadline) : true);
    setPriority(task?.priority ?? 'medium');
    setCategory(task?.category ?? 'other');
    setStatus(task?.status ?? 'pending');
    setError(null);
    setConfirmDelete(false);
  }, [open, task]);

  const deadlineIso = (): string | undefined => {
    if (!hasDeadline) return undefined;
    if (!date || !time) return undefined;
    const d = new Date(`${date}T${time}:00`);
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
  };

  const save = async () => {
    if (!title.trim()) {
      setError('Give your task a title.');
      return;
    }
    if (hasDeadline && (!date || !time)) {
      setError('Pick both a date and a time for the deadline, or turn the deadline off.');
      return;
    }
    if (hasDeadline && !deadlineIso()) {
      setError('That deadline could not be understood.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      if (task) {
        await services.tasks.update(task.id, {
          title: title.trim(),
          description: description.trim() || undefined,
          deadline: deadlineIso(),
          priority,
          category,
          status,
          ...(status === 'completed' ? { completedAt: task.completedAt ?? new Date().toISOString() } : {}),
        });
        toast('Task updated');
      } else {
        await services.tasks.create({
          title: title.trim(),
          description: description.trim() || undefined,
          deadline: deadlineIso(),
          priority,
          category,
        });
        toast('Task added');
      }
      await refresh();
      onClose();
    } catch {
      toast('Could not save the task', 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!task) return;
    setBusy(true);
    const snapshot = captureDeletion({ kind: 'task', tasks: [task] });
    try {
      await services.tasks.remove(task.id);
      await refresh();
      onClose();
      toast('Task deleted.', 'success', {
        label: 'Undo',
        run: () => void undoDelete(snapshot.id),
      });
    } catch {
      toast('Could not delete the task — this device refused the change.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title={task ? 'Edit task' : 'New task'}>
      <div className="task-editor">
        <div className="field">
          <label htmlFor="task-title">Task</label>
          <input
            id="task-title"
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="What needs doing?"
          />
        </div>

        <div className="field">
          <label htmlFor="task-desc">Description (optional)</label>
          <textarea
            id="task-desc"
            className="textarea"
            style={{ minHeight: 64 }}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Details, links, the next step…"
          />
        </div>

        <div className="rm-editor-grid">
          <div className="field">
            <label htmlFor="task-date">Deadline date</label>
            <input
              id="task-date"
              type="date"
              className="input"
              value={date}
              disabled={!hasDeadline}
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="task-time">Deadline time</label>
            <input
              id="task-time"
              type="time"
              className="input"
              value={time}
              disabled={!hasDeadline}
              onChange={(e) => setTime(e.target.value)}
            />
          </div>
        </div>

        <label className="task-toggle">
          <input
            type="checkbox"
            checked={!hasDeadline}
            onChange={(e) => setHasDeadline(!e.target.checked)}
          />
          This task has no deadline
        </label>

        <div className="field">
          <label>Priority</label>
          <div className="chip-row" role="group" aria-label="Task priority">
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
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <label htmlFor="task-category">Category</label>
          <select
            id="task-category"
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

        {task && (
          <div className="field">
            <label htmlFor="task-status">Status</label>
            <select
              id="task-status"
              className="select"
              value={status}
              onChange={(e) => setStatus(e.target.value as TaskStatus)}
            >
              <option value="pending">Pending</option>
              <option value="in_progress">In progress</option>
              <option value="completed">Completed</option>
            </select>
          </div>
        )}

        {error && (
          <p className="field-error" role="alert">
            {error}
          </p>
        )}

        <Button onClick={save} disabled={busy}>
          <Check size={16} /> {busy ? 'Saving…' : task ? 'Save changes' : 'Add task'}
        </Button>

        {task &&
          (confirmDelete ? (
            <div className="task-delete-confirm">
              <p>Delete “{task.title}” permanently?</p>
              <div className="rm-detail-actions">
                <Button size="sm" variant="danger" onClick={remove} disabled={busy}>
                  <Trash2 size={14} /> Delete permanently
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                  Keep it
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="ghost" className="tlx-danger" onClick={() => setConfirmDelete(true)}>
              <Trash2 size={15} /> Delete task
            </Button>
          ))}
      </div>
    </Sheet>
  );
}
