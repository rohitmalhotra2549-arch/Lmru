/**
 * Upcoming & important: tasks with deadlines, reminders that are due, upcoming
 * reminders, memory deadlines and expiring warranties. Tasks can be completed
 * inline; everything opens its own screen.
 *
 * Reminders and tasks are shown as what they are — a task is never labelled as a
 * reminder and vice versa.
 */

import type { ReactNode } from 'react';
import { BellRing, CalendarCheck2, Check, ChevronRight, ShieldAlert, Star } from 'lucide-react';
import type { Reminder, Task } from '../../types';
import { EmptyState, FreqBadge } from '../ui';
import { clockTime, relativeDay, shortDate, type ImportantItem } from './homeUtils';

function Section({
  title,
  icon,
  count,
  children,
}: {
  title: string;
  icon: ReactNode;
  count?: number;
  children: ReactNode;
}) {
  return (
    <div className="ui-section">
      <div className="ui-section-head">
        <span className="ui-section-title">
          {icon}
          {title}
        </span>
        {typeof count === 'number' && <span className="ui-count">{count}</span>}
      </div>
      <div className="ui-rows">{children}</div>
    </div>
  );
}

function TaskRow({
  task,
  onComplete,
  onOpen,
}: {
  task: Task;
  onComplete: (id: string) => void;
  onOpen: () => void;
}) {
  const overdue = Boolean(task.deadline) && new Date(task.deadline!).getTime() < Date.now();
  return (
    <div className="task-row">
      <button
        className="task-check"
        onClick={() => onComplete(task.id)}
        aria-label={`Mark “${task.title}” complete`}
        aria-pressed={false}
      >
        <Check size={14} strokeWidth={3.4} />
      </button>
      <button className="task-body" onClick={onOpen}>
        <span className="task-title">{task.title}</span>
        <span className={`task-meta ${overdue ? 'overdue' : ''}`}>
          {!task.deadline
            ? 'No deadline'
            : `${overdue ? 'Overdue' : relativeDay(task.deadline)} · ${clockTime(task.deadline)}`}
          {task.isDemo && <em className="task-demo">demo</em>}
        </span>
      </button>
      <ChevronRight size={15} color="var(--text-faint)" />
    </div>
  );
}

function ReminderDueRow({ reminder, onOpen }: { reminder: Reminder; onOpen: () => void }) {
  const overdue = new Date(reminder.dueAt).getTime() < Date.now();
  return (
    <button className="rem-row" onClick={onOpen}>
      <span className={`rem-time ${overdue ? 'overdue' : ''}`}>
        <strong>{overdue ? 'Overdue' : relativeDay(reminder.dueAt)}</strong>
        <span>{clockTime(reminder.dueAt)}</span>
      </span>
      <span className="rem-body">
        <span className="task-title">{reminder.title}</span>
        <span className="task-meta">
          <FreqBadge frequency={reminder.frequency} />
          {reminder.isDemo && <em className="task-demo">demo</em>}
        </span>
      </span>
      <ChevronRight size={15} color="var(--text-faint)" />
    </button>
  );
}

function ImportantRow({ item, onOpen }: { item: ImportantItem; onOpen: () => void }) {
  const urgent = item.daysAway <= 3;
  return (
    <button className="imp-row" onClick={onOpen}>
      <span className={`imp-icon ${urgent ? 'urgent' : ''}`}>
        {item.kind === 'warranty' ? <ShieldAlert size={15} /> : <Star size={15} />}
      </span>
      <span className="imp-body">
        <span className="task-title">{item.memory.title}</span>
        <span className="task-meta">
          {item.label} · {shortDate(item.date)}
          {item.memory.isDemo && <em className="task-demo">demo</em>}
        </span>
      </span>
      <span className={`imp-days ${urgent ? 'urgent' : ''}`}>
        {item.daysAway === 0 ? 'today' : `${item.daysAway}d`}
      </span>
    </button>
  );
}

export function UpcomingImportant({
  tasks,
  remindersDue,
  upcoming,
  deadlines,
  warranties,
  onCompleteTask,
  onOpenTasks,
  onOpenReminders,
  onOpenMemory,
  onAddReminder,
}: {
  tasks: Task[];
  remindersDue: Reminder[];
  upcoming: Reminder[];
  deadlines: ImportantItem[];
  warranties: ImportantItem[];
  onCompleteTask: (id: string) => void;
  onOpenTasks: () => void;
  onOpenReminders: () => void;
  onOpenMemory: (id: string) => void;
  onAddReminder: () => void;
}) {
  const nothing =
    tasks.length === 0 &&
    remindersDue.length === 0 &&
    upcoming.length === 0 &&
    deadlines.length === 0 &&
    warranties.length === 0;

  return (
    <section>
      <div className="section-title" style={{ marginBottom: 10 }}>
        Upcoming &amp; important
        <button onClick={onOpenReminders}>Reminders</button>
      </div>

      {nothing ? (
        <EmptyState
          icon={<CalendarCheck2 size={26} />}
          title="Nothing coming up"
          body="Tasks, reminders, deadlines and warranty dates you add will appear here so nothing slips."
          action={
            <button className="btn btn-secondary btn-sm" onClick={onAddReminder}>
              Add a reminder
            </button>
          }
        />
      ) : (
        <div className="ui-card">
          {tasks.length > 0 && (
            <Section
              title="Tasks due"
              icon={<CalendarCheck2 size={14} color="var(--blue)" />}
              count={tasks.length}
            >
              {tasks.slice(0, 3).map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  onComplete={onCompleteTask}
                  onOpen={onOpenTasks}
                />
              ))}
            </Section>
          )}

          {remindersDue.length > 0 && (
            <Section
              title="Reminders due"
              icon={<BellRing size={14} color="var(--violet)" />}
              count={remindersDue.length}
            >
              {remindersDue.slice(0, 3).map((reminder) => (
                <ReminderDueRow key={reminder.id} reminder={reminder} onOpen={onOpenReminders} />
              ))}
            </Section>
          )}

          {upcoming.length > 0 && (
            <Section
              title="Upcoming reminders"
              icon={<BellRing size={14} color="var(--violet)" />}
              count={upcoming.length}
            >
              {upcoming.map((r) => (
                <button key={r.id} className="rem-row" onClick={onOpenReminders}>
                  <span className="rem-time">
                    <strong>{relativeDay(r.dueAt)}</strong>
                    <span>{clockTime(r.dueAt)}</span>
                  </span>
                  <span className="rem-body">
                    <span className="task-title">{r.title}</span>
                    <span className="task-meta">
                      <FreqBadge frequency={r.frequency} />
                      {r.isDemo && <em className="task-demo">demo</em>}
                    </span>
                  </span>
                  <ChevronRight size={15} color="var(--text-faint)" />
                </button>
              ))}
            </Section>
          )}

          {deadlines.length > 0 && (
            <Section
              title="Deadlines"
              icon={<Star size={14} color="var(--warning)" />}
              count={deadlines.length}
            >
              {deadlines.slice(0, 3).map((i) => (
                <ImportantRow key={i.memory.id} item={i} onOpen={() => onOpenMemory(i.memory.id)} />
              ))}
            </Section>
          )}

          {warranties.length > 0 && (
            <Section
              title="Warranties expiring"
              icon={<ShieldAlert size={14} color="var(--danger)" />}
              count={warranties.length}
            >
              {warranties.slice(0, 3).map((i) => (
                <ImportantRow key={i.memory.id} item={i} onOpen={() => onOpenMemory(i.memory.id)} />
              ))}
            </Section>
          )}
        </div>
      )}
    </section>
  );
}
