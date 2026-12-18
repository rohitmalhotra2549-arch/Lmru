/**
 * Local task storage (browser localStorage).
 *
 * Tasks are a separate collection from reminders and memories: a reminder is a
 * nudge at a time, a task is work to finish. Nothing is copied between them.
 * Replaced by a Supabase table in a later phase — the interface already looks
 * like one.
 */

import type { TaskService } from '../interfaces';
import type { CreateTaskInput, Task } from '../../types';
import { nowISO, read, uid, write } from './storage';

const KEY = 'tasks';

function normalise(task: Task): Task {
  return {
    ...task,
    priority: task.priority ?? 'medium',
    category: task.category ?? 'other',
    status: task.status ?? 'pending',
    createdAt: task.createdAt ?? nowISO(),
    updatedAt: task.updatedAt ?? task.createdAt ?? nowISO(),
  };
}

function load(): Task[] {
  return read<Task[]>(KEY, []).map(normalise);
}

function save(tasks: Task[]): void {
  const ok = write(KEY, tasks);
  if (!ok) {
    throw new Error(
      'This task could not be written to this device. Free some space (or export a backup first) and try again.',
    );
  }
}

/** Open work first, then by deadline (undated last), then by creation. */
function sortForStorage(a: Task, b: Task): number {
  const doneA = a.status === 'completed' ? 1 : 0;
  const doneB = b.status === 'completed' ? 1 : 0;
  if (doneA !== doneB) return doneA - doneB;
  if (a.deadline && b.deadline && a.deadline !== b.deadline) return a.deadline.localeCompare(b.deadline);
  if (a.deadline && !b.deadline) return -1;
  if (!a.deadline && b.deadline) return 1;
  return b.createdAt.localeCompare(a.createdAt);
}

export class LocalTaskService implements TaskService {
  async list(): Promise<Task[]> {
    return [...load()].sort(sortForStorage);
  }

  async get(id: string): Promise<Task | null> {
    return load().find((t) => t.id === id) ?? null;
  }

  async create(input: CreateTaskInput): Promise<Task> {
    const title = input.title.trim();
    if (!title) throw new Error('A task needs a title.');
    const task: Task = {
      id: uid('task'),
      title,
      description: input.description?.trim() || undefined,
      deadline: input.deadline,
      priority: input.priority ?? 'medium',
      category: input.category ?? 'other',
      status: 'pending',
      createdAt: nowISO(),
      updatedAt: nowISO(),
      isDemo: false,
    };
    const all = load();
    all.push(task);
    save(all);
    return task;
  }

  async update(id: string, patch: Partial<Task>): Promise<Task> {
    const all = load();
    const idx = all.findIndex((t) => t.id === id);
    if (idx === -1) throw new Error('Task not found.');
    const updated: Task = { ...all[idx], ...patch, updatedAt: nowISO() };
    // A completed task must never keep a stale completion stamp (and vice versa).
    if (updated.status === 'completed' && !updated.completedAt) updated.completedAt = nowISO();
    if (updated.status !== 'completed') updated.completedAt = undefined;
    all[idx] = updated;
    save(all);
    return updated;
  }

  async complete(id: string): Promise<void> {
    await this.update(id, { status: 'completed', completedAt: nowISO() });
  }

  async reopen(id: string): Promise<void> {
    await this.update(id, { status: 'pending', completedAt: undefined });
  }

  async remove(id: string): Promise<void> {
    save(load().filter((t) => t.id !== id));
  }

  /** P29: the demo-data service is gone; this filter is kept so a legacy demo row can never be kept by accident. */
  async removeDemo(): Promise<void> {
    save(load().filter((t) => !t.isDemo));
  }
}
