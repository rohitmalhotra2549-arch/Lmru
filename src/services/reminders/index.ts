/**
 * A `ReminderService` that also keeps the phone's alarms in step.
 *
 * Every mutation goes to the local reminder store first and then to the scheduler,
 * in that order, deliberately: the record is the truth, and the alarm is a delivery
 * mechanism. If the alarm cannot be armed (a browser, a revoked notification
 * permission, a failed schedule) the reminder still exists and the app still shows
 * it — it just will not arrive while the app is closed, and `NativeStatus` says so.
 *
 * This wrapper is what makes the existing screens work unchanged: they call
 * `create`, `complete`, `snooze`, `remove` and never think about alarms.
 */

import type { CreateReminderInput, Reminder } from '../../types';
import type { ReminderService } from '../interfaces';
import { cancelReminder, syncReminders } from './scheduler';

export class ScheduledReminderService implements ReminderService {
  private inner: ReminderService;
  private lastReport: Awaited<ReturnType<typeof syncReminders>> | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(inner: ReminderService) {
    this.inner = inner;
  }

  /** Serialised so two quick taps cannot schedule the same reminder twice. */
  private after<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    // Keep the chain alive regardless of a failure in one step.
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async schedule(reschedule = true): Promise<void> {
    if (!reschedule) return;
    const all = await this.inner.list();
    this.lastReport = await syncReminders(all);
  }

  async list(): Promise<Reminder[]> {
    return this.inner.list();
  }

  async create(input: CreateReminderInput): Promise<Reminder> {
    return this.after(async () => {
      const reminder = await this.inner.create(input);
      await this.schedule();
      return reminder;
    });
  }

  async update(id: string, patch: Partial<Reminder>): Promise<Reminder> {
    return this.after(async () => {
      const reminder = await this.inner.update(id, patch);
      await this.schedule();
      return reminder;
    });
  }

  async complete(id: string): Promise<void> {
    return this.after(async () => {
      await this.inner.complete(id);
      const all = await this.inner.list();
      const still = all.find((reminder) => reminder.id === id);
      // A repeating reminder rolls forward, so its alarm is re-armed rather than
      // cancelled; a finished one is cancelled.
      if (still && (still.status === 'active' || still.status === 'snoozed')) {
        this.lastReport = await syncReminders(all);
      } else {
        await cancelReminder(id);
        this.lastReport = await syncReminders(all);
      }
    });
  }

  async snooze(id: string, minutes = 60): Promise<Reminder> {
    return this.after(async () => {
      const reminder = await this.inner.snooze(id, minutes);
      await this.schedule();
      return reminder;
    });
  }

  async snoozeUntil(id: string, iso: string): Promise<Reminder> {
    return this.after(async () => {
      const reminder = await this.inner.snoozeUntil(id, iso);
      await this.schedule();
      return reminder;
    });
  }

  async remove(id: string): Promise<void> {
    return this.after(async () => {
      await this.inner.remove(id);
      await cancelReminder(id);
      await this.schedule();
    });
  }

  async unlinkMemory(memoryId: string): Promise<void> {
    return this.inner.unlinkMemory(memoryId);
  }

  /** What the last scheduling pass actually did — read by `NativeStatus`. */
  lastScheduleReport() {
    return this.lastReport;
  }

  /** Re-arm everything still ahead, e.g. after the device changed its clock. */
  async rearm(): Promise<void> {
    await this.after(async () => {
      await this.schedule();
    });
  }
}
