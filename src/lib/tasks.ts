/**
 * Task presentation logic: derived state, grouping, progress, filters and sort.
 *
 * A task's status is what the user set (pending / in progress / completed).
 * "Overdue" is derived from the deadline and the clock, so a past incomplete
 * task is always shown as overdue and a completed task is never shown as
 * pending — no matter what order the records are read in.
 */

import type { Task, TaskStatus } from '../types';
import { priorityMeta } from './reminders';

const DAY_MS = 86_400_000;

export type TaskState = 'completed' | 'overdue' | 'today' | 'upcoming' | 'open';

export const TASK_STATUS_META: Record<TaskStatus, { label: string; tone: string }> = {
  pending: { label: 'Pending', tone: 'pending' },
  in_progress: { label: 'In progress', tone: 'progress' },
  completed: { label: 'Completed', tone: 'completed' },
};

function startOfDay(value: string | number | Date): number {
  const d = new Date(value);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function taskState(task: Task, now = new Date()): TaskState {
  if (task.status === 'completed') return 'completed';
  if (!task.deadline) return 'open';
  const due = new Date(task.deadline).getTime();
  if (due < now.getTime()) return 'overdue';
  const diffDays = Math.round((startOfDay(task.deadline) - startOfDay(now)) / DAY_MS);
  if (diffDays === 0) return 'today';
  return 'upcoming';
}

export const TASK_STATE_LABEL: Record<TaskState, string> = {
  completed: 'Completed',
  overdue: 'Overdue',
  today: 'Due today',
  upcoming: 'Scheduled',
  open: 'No deadline',
};

export function isOverdue(task: Task, now = new Date()): boolean {
  return taskState(task, now) === 'overdue';
}

export function isOpen(task: Task): boolean {
  return task.status !== 'completed';
}

/* ---------------- progress ---------------- */

export interface TaskProgress {
  total: number;
  completed: number;
  open: number;
  overdue: number;
  /** 0–100, rounded. */
  percent: number;
}

export function taskProgress(tasks: Task[], now = new Date()): TaskProgress {
  const total = tasks.length;
  const completed = tasks.filter((t) => t.status === 'completed').length;
  const overdue = tasks.filter((t, ) => isOverdue(t, now)).length;
  return {
    total,
    completed,
    open: total - completed,
    overdue,
    percent: total === 0 ? 0 : Math.round((completed / total) * 100),
  };
}

/* ---------------- grouping ---------------- */

export interface TaskSection {
  id: 'overdue' | 'today' | 'upcoming' | 'nodeadline' | 'completed';
  label: string;
  hint?: string;
  items: Task[];
}

function byDeadline(a: Task, b: Task): number {
  if (a.deadline && b.deadline) return a.deadline.localeCompare(b.deadline);
  if (a.deadline) return -1;
  if (!a.deadline) return 1;
  return 0;
}

function byPriority(a: Task, b: Task): number {
  const diff = priorityMeta(b.priority).rank - priorityMeta(a.priority).rank;
  return diff !== 0 ? diff : byDeadline(a, b);
}

export function taskSections(
  tasks: Task[],
  now = new Date(),
  sort: 'deadline' | 'priority' = 'deadline',
): TaskSection[] {
  const pick = sort === 'priority' ? byPriority : byDeadline;
  const buckets: Record<TaskState, Task[]> = {
    overdue: [],
    today: [],
    upcoming: [],
    open: [],
    completed: [],
  };

  for (const task of tasks) buckets[taskState(task, now)].push(task);

  const completed = [...buckets.completed].sort((a, b) =>
    (b.completedAt ?? b.updatedAt).localeCompare(a.completedAt ?? a.updatedAt),
  );

  return [
    { id: 'overdue', label: 'Overdue', hint: 'Deadline passed and still open.', items: [...buckets.overdue].sort(pick) },
    { id: 'today', label: 'Due today', items: [...buckets.today].sort(pick) },
    { id: 'upcoming', label: 'Upcoming deadlines', items: [...buckets.upcoming].sort(pick) },
    { id: 'nodeadline', label: 'No deadline', items: [...buckets.open].sort(pick) },
    { id: 'completed', label: 'Completed', hint: 'Finished — reopen anything that comes back.', items: completed },
  ];
}

export function taskCounts(tasks: Task[], now = new Date()) {
  const sections = taskSections(tasks, now);
  const get = (id: TaskSection['id']) => sections.find((s) => s.id === id)?.items.length ?? 0;
  return {
    overdue: get('overdue'),
    today: get('today'),
    upcoming: get('upcoming'),
    noDeadline: get('nodeadline'),
    completed: get('completed'),
    open: tasks.filter(isOpen).length,
    total: tasks.length,
  };
}

/* ---------------- search / filter / sort ---------------- */

export type TaskFilter = 'all' | 'open' | 'today' | 'overdue' | 'completed' | 'high';

export const TASK_FILTERS: { id: TaskFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'open', label: 'Open' },
  { id: 'today', label: 'Due today' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'completed', label: 'Completed' },
  { id: 'high', label: 'High priority' },
];

export function matchesTaskQuery(task: Task, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [task.title, task.description ?? '', task.category, task.priority]
    .join(' ')
    .toLowerCase();
  return q.split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
}

export function filterTasks(
  tasks: Task[],
  filter: TaskFilter,
  query: string,
  now = new Date(),
): Task[] {
  return tasks.filter((task) => {
    if (!matchesTaskQuery(task, query)) return false;
    const state = taskState(task, now);
    switch (filter) {
      case 'open':
        return task.status !== 'completed';
      case 'today':
        return state === 'today';
      case 'overdue':
        return state === 'overdue';
      case 'completed':
        return state === 'completed';
      case 'high':
        return priorityMeta(task.priority).rank >= 2 && task.status !== 'completed';
      default:
        return true;
    }
  });
}
