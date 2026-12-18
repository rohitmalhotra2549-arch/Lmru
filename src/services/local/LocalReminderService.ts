/**
 * Local reminder storage (browser localStorage).
 * Snoozing adjusts the local due time only — no real push notification is
 * scheduled in this phase. Replaced by Supabase + native scheduling later.
 */

import type { ReminderService } from '../interfaces';
import type { CreateReminderInput, Reminder } from '../../types';
import { nowISO, read, uid, write } from './storage';

const KEY = 'reminders';

/**
 * Nothing is seeded on first run: a brand-new user sees honest empty states.
 * Sample records are inserted explicitly through the demo-data service, and
 * every one of them carries `isDemo: true`.
 */
function load(): Reminder[] {
  return read<Reminder[]>(KEY, []).map(normalise);
}

function save(reminders: Reminder[]): void {
  const ok = write(KEY, reminders);
  if (!ok) {
    throw new Error(
      'This reminder could not be written to this device. Free some space (or export a backup first) and try again.',
    );
  }
}

/** Fields added after the first release are filled in on read. */
function normalise(reminder: Reminder): Reminder {
  return {
    ...reminder,
    priority: reminder.priority ?? 'medium',
    category: reminder.category ?? 'other',
    frequency: reminder.frequency ?? 'once',
    status: reminder.status ?? 'active',
  };
}

/** Next occurrence of a repeating reminder (local time arithmetic). */
function nextOccurrence(
  dueAt: string,
  frequency: Reminder['frequency'],
  everyDays?: number,
): string | null {
  const d = new Date(dueAt);
  switch (frequency) {
    case 'daily':
      d.setDate(d.getDate() + 1);
      return d.toISOString();
    case 'weekly':
      d.setDate(d.getDate() + 7);
      return d.toISOString();
    case 'monthly':
      d.setMonth(d.getMonth() + 1);
      return d.toISOString();
    case 'yearly':
      d.setFullYear(d.getFullYear() + 1);
      return d.toISOString();
    case 'custom': {
      const step = Math.max(1, Math.round(everyDays ?? 1));
      d.setDate(d.getDate() + step);
      return d.toISOString();
    }
    default:
      return null;
  }
}

export class LocalReminderService implements ReminderService {
  async list(): Promise<Reminder[]> {
    return [...load()].sort((a, b) => a.dueAt.localeCompare(b.dueAt));
  }

  async create(input: CreateReminderInput): Promise<Reminder> {
    const reminder: Reminder = {
      id: uid('rem'),
      memoryId: input.memoryId,
      title: input.title.trim(),
      description: input.description?.trim() || undefined,
      dueAt: input.dueAt,
      frequency: input.frequency ?? 'once',
      status: 'active',
      priority: input.priority ?? 'medium',
      category: input.category ?? 'other',
      notes: input.notes?.trim() || undefined,
      repeatEveryDays: input.frequency === 'custom' ? Math.max(1, Math.round(input.repeatEveryDays ?? 1)) : undefined,
      isDemo: false,
      createdAt: nowISO(),
      updatedAt: nowISO(),
    };
    const all = load();
    all.push(reminder);
    save(all);
    return reminder;
  }

  async update(id: string, patch: Partial<Reminder>): Promise<Reminder> {
    const all = load();
    const idx = all.findIndex((r) => r.id === id);
    if (idx === -1) throw new Error('Reminder not found.');
    const updated = { ...all[idx], ...patch, updatedAt: nowISO() };
    all[idx] = updated;
    save(all);
    return updated;
  }

  async complete(id: string): Promise<void> {
    const all = load();
    const current = all.find((r) => r.id === id);
    if (!current) throw new Error('Reminder not found.');

    // Re-opening an already completed reminder simply reactivates it.
    if (current.status === 'completed') {
      await this.update(id, { status: 'active', completedAt: undefined });
      return;
    }

    // A repeating reminder is ONE record that rolls forward. Completing it
    // advances its own due date to the next future occurrence and remembers how
    // many times it has been completed — it never spawns a duplicate record.
    if (current.frequency !== 'once') {
      let next = nextOccurrence(current.dueAt, current.frequency, current.repeatEveryDays);
      // Catch up if several occurrences were missed, so it never lands in the past.
      for (let guard = 0; next && new Date(next).getTime() <= Date.now() && guard < 400; guard += 1) {
        next = nextOccurrence(next, current.frequency, current.repeatEveryDays);
      }
      if (next) {
        await this.update(id, {
          dueAt: next,
          status: 'active',
          completedAt: undefined,
          notifiedAt: undefined,
          lastCompletedAt: nowISO(),
          completedCount: (current.completedCount ?? 0) + 1,
        });
        return;
      }
    }

    await this.update(id, { status: 'completed', completedAt: nowISO() });
  }

  async snooze(id: string, minutes = 60): Promise<Reminder> {
    const all = load();
    const current = all.find((r) => r.id === id);
    if (!current) throw new Error('Reminder not found.');
    // Snoozing is measured from now (that is what the user asked for: "in 10
    // minutes"), never from a due time that may already be in the future.
    const next = new Date(Date.now() + minutes * 60_000).toISOString();
    return this.update(id, { dueAt: next, status: 'snoozed' });
  }

  async snoozeUntil(id: string, iso: string): Promise<Reminder> {
    return this.update(id, { dueAt: iso, status: 'snoozed', notifiedAt: undefined });
  }

  async remove(id: string): Promise<void> {
    save(load().filter((r) => r.id !== id));
  }

  async unlinkMemory(memoryId: string): Promise<void> {
    const all = load();
    let changed = false;
    const next = all.map((r) => {
      if (r.memoryId !== memoryId) return r;
      changed = true;
      return { ...r, memoryId: undefined };
    });
    if (changed) save(next);
  }
}
