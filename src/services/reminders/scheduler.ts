/**
 * Keeping the phone's inexact alarms in step with the reminder list.
 *
 * The division of labour matters and is deliberate:
 *
 *   · **AlarmManager (inexact)** is what makes a reminder arrive when the app is
 *     closed. It is not exact — Android may deliver it minutes late, and this module
 *     says so in its report rather than pretending otherwise.
 *   · **WorkManager** is *not* used for reminders. It is for deferrable maintenance
 *     (see `services/jobs`), because WorkManager's guarantees are far weaker than an
 *     alarm's and mixing the two is how apps end up with reminders that fire at
 *     3 a.m. or not at all.
 *   · **The mirror in IndexedDB (`reminderSchedule`)** records what the app believes
 *     it scheduled, so `NativeStatus` can show the truth and a re-arm can be
 *     verified instead of assumed.
 *
 * Every call is idempotent: scheduling the same reminder for the same due time
 * twice results in one alarm (the native side keys on `dedupeKey`), and cancelling
 * an alarm that does not exist is not an error.
 */

import { putRow, getAllRows } from '../documents/idb';
import { backgroundTaskBridge } from '../native/background';
import { isAndroidShell } from '../native/bridge';
import type { Reminder } from '../../types';

export type ScheduleState = 'scheduled' | 'fired' | 'overdue' | 'cancelled' | 'failed' | 'unsupported';

export interface ReminderScheduleRow {
  /** One row per reminder: the current occurrence is what matters. */
  id: string;
  reminderId: string;
  alarmId: string;
  atIso: string;
  route: string;
  dedupeKey: string;
  state: ScheduleState;
  updatedAt: string;
  error: string | null;
  /** Times this reminder has been re-armed after a reboot or time change. */
  rearmCount: number;
}

export interface ScheduleReport {
  attempted: number;
  scheduled: number;
  cancelled: number;
  skipped: number;
  failed: number;
  /** True when the app is not the Android shell, so nothing was actually armed. */
  unsupported: boolean;
  notes: string[];
}

const rows = new Map<string, ReminderScheduleRow>();
let loaded = false;

export async function loadSchedules(): Promise<ReminderScheduleRow[]> {
  if (!loaded && isAndroidShell()) {
    try {
      const stored = await getAllRows<ReminderScheduleRow>('reminderSchedule');
      for (const row of stored) rows.set(row.id, row);
    } catch {
      /* An unreadable mirror just means the next sync re-creates it. */
    }
  }
  loaded = true;
  return [...rows.values()];
}

export function schedules(): ReminderScheduleRow[] {
  return [...rows.values()];
}

export function scheduleFor(reminderId: string): ReminderScheduleRow | null {
  return rows.get(reminderId) ?? null;
}

async function persist(row: ReminderScheduleRow): Promise<void> {
  rows.set(row.id, row);
  if (!isAndroidShell()) return;
  try {
    await putRow('reminderSchedule', row);
  } catch {
    /* The alarm exists; only the mirror did not persist. Reported by the caller. */
  }
}

/** The route a tap on this reminder's notification should open. */
export function routeForReminder(reminderId: string): string {
  return `reminder:${reminderId}`;
}

/** Notification text that does not put the reminder's content on the lock screen. */
export function safeNotificationText(reminder: Reminder): { title: string; body: string } {
  return {
    title: 'Reminder',
    body: `You asked to be reminded at ${new Date(reminder.dueAt).toLocaleTimeString(undefined, {
      hour: 'numeric',
      minute: '2-digit',
    })}. Open Let Me Remind You to see it.`,
  };
}

function isEligible(reminder: Reminder): boolean {
  if (reminder.status !== 'active' && reminder.status !== 'snoozed') return false;
  return Number.isFinite(new Date(reminder.dueAt).getTime());
}

/**
 * Schedule everything that should be armed: one alarm per active reminder, at its
 * current due time. Reminders already correctly armed are skipped, not re-armed.
 */
export async function syncReminders(reminders: Reminder[]): Promise<ScheduleReport> {
  const report: ScheduleReport = {
    attempted: 0,
    scheduled: 0,
    cancelled: 0,
    skipped: 0,
    failed: 0,
    unsupported: false,
    notes: [],
  };
  await loadSchedules();

  const active = new Set<string>();

  for (const reminder of reminders) {
    if (!isEligible(reminder)) continue;
    active.add(reminder.id);
    const dueMs = new Date(reminder.dueAt).getTime();
    if (dueMs <= Date.now()) {
      // A reminder in the past is not scheduled: it is shown in the app as overdue.
      const existing = scheduleFor(reminder.id);
      if (existing) {
        await persist({ ...existing, state: 'overdue', updatedAt: new Date().toISOString() });
      }
      report.skipped += 1;
      continue;
    }

    const current = scheduleFor(reminder.id);
    const dedupeKey = `${reminder.id}@${reminder.dueAt}`;
    if (current && current.state === 'scheduled' && current.dedupeKey === dedupeKey) {
      report.skipped += 1;
      continue;
    }

    report.attempted += 1;
    const text = safeNotificationText(reminder);
    const result = await backgroundTaskBridge.schedule({
      id: `rem_${reminder.id}`,
      atIso: reminder.dueAt,
      title: text.title,
      body: text.body,
      route: routeForReminder(reminder.id),
      dedupeKey,
    });

    if (!result.ok) {
      report.failed += 1;
      report.notes.push(result.error.message);
      await persist({
        id: reminder.id,
        reminderId: reminder.id,
        alarmId: `rem_${reminder.id}`,
        atIso: reminder.dueAt,
        route: routeForReminder(reminder.id),
        dedupeKey,
        state: isAndroidShell() ? 'failed' : 'unsupported',
        updatedAt: new Date().toISOString(),
        error: result.error.message,
        rearmCount: current?.rearmCount ?? 0,
      });
      if (!isAndroidShell()) report.unsupported = true;
      continue;
    }

    report.scheduled += 1;
    await persist({
      id: reminder.id,
      reminderId: reminder.id,
      alarmId: result.data.id,
      atIso: reminder.dueAt,
      route: routeForReminder(reminder.id),
      dedupeKey,
      state: 'scheduled',
      updatedAt: new Date().toISOString(),
      error: null,
      rearmCount: current?.rearmCount ?? 0,
    });
  }

  // Anything armed for a reminder that is no longer active is cancelled.
  for (const row of [...rows.values()]) {
    if (active.has(row.reminderId)) continue;
    if (row.state === 'cancelled') continue;
    await backgroundTaskBridge.cancel(row.alarmId);
    report.cancelled += 1;
    await persist({ ...row, state: 'cancelled', updatedAt: new Date().toISOString() });
  }

  if (!isAndroidShell()) {
    report.unsupported = true;
    report.notes.push('In a browser nothing was armed: a closed tab cannot wake itself.');
  }
  return report;
}

/** Cancel one reminder's alarm, for a delete or a completion. */
export async function cancelReminder(reminderId: string): Promise<boolean> {
  await loadSchedules();
  const row = scheduleFor(reminderId);
  if (!row) return true;
  const result = await backgroundTaskBridge.cancel(row.alarmId);
  await persist({ ...row, state: 'cancelled', updatedAt: new Date().toISOString() });
  return result.ok || !isAndroidShell();
}

/** Move one reminder's alarm later without touching the reminder record. */
export async function snoozeAlarm(reminderId: string, minutes = 10): Promise<{ ok: boolean; atIso: string | null }> {
  const result = await backgroundTaskBridge.snooze(`rem_${reminderId}`, minutes);
  if (!result.ok) return { ok: false, atIso: null };
  const row = scheduleFor(reminderId);
  if (row) {
    await persist({
      ...row,
      atIso: result.data.atIso,
      dedupeKey: `${reminderId}@${result.data.atIso}`,
      state: 'scheduled',
      updatedAt: new Date().toISOString(),
    });
  }
  return { ok: true, atIso: result.data.atIso };
}

/**
 * Re-arm everything still ahead of now.
 *
 * Called on app start, after a time or time-zone change, and by the boot receiver's
 * WorkManager job. Never re-fires an occurrence that already passed: those are
 * reported as overdue and left for the app to show.
 */
export async function rearmAll(reminders: Reminder[]): Promise<{
  restored: number;
  overdue: number;
  stored: number;
  unsupported: boolean;
  notes: string[];
}> {
  await loadSchedules();
  const report = await backgroundTaskBridge.rearm();
  const notes: string[] = [];
  if (!report.ok) return { restored: 0, overdue: 0, stored: 0, unsupported: !isAndroidShell(), notes: [report.error.message] };

  const overdue = reminders.filter(
    (reminder) => isEligible(reminder) && new Date(reminder.dueAt).getTime() <= Date.now(),
  ).length;
  if (report.data.reason) notes.push(report.data.reason);

  // Re-arm in the mirror too, so the status screen reflects the re-arm rather than
  // the pre-boot schedule.
  for (const reminder of reminders) {
    if (!isEligible(reminder)) continue;
    const row = scheduleFor(reminder.id);
    if (!row) continue;
    await persist({ ...row, state: 'scheduled', updatedAt: new Date().toISOString(), rearmCount: row.rearmCount + 1 });
  }

  return {
    restored: report.data.restored,
    overdue: report.data.overdue || overdue,
    stored: report.data.stored,
    unsupported: !isAndroidShell(),
    notes,
  };
}

export interface ReminderActionResult {
  applied: number;
  snoozed: string[];
  completed: string[];
  skipped: string[];
}

/**
 * Apply Snooze/Done presses made from a notification while the app was closed.
 *
 * The action carries the alarm id, not the reminder title, so nothing personal is
 * kept in the notification ledger. An action for an unknown reminder is skipped
 * and reported rather than guessed at.
 */
export async function applyNotificationActions(
  service: { complete(id: string): Promise<void>; snooze(id: string, minutes?: number): Promise<Reminder> },
  reminders: Reminder[],
  minutes = 10,
): Promise<ReminderActionResult> {
  const result: ReminderActionResult = { applied: 0, snoozed: [], completed: [], skipped: [] };
  const actions = await (await import('../native/notifications')).notificationBridge.takeActions();
  if (!actions.ok || actions.data.length === 0) return result;

  const byAlarm = new Map(reminders.map((reminder) => [`rem_${reminder.id}`, reminder]));
  for (const action of actions.data) {
    const reminder = byAlarm.get(action.alarmId);
    if (!reminder) {
      result.skipped.push(action.alarmId);
      continue;
    }
    if (action.action === 'snooze') {
      await service.snooze(reminder.id, minutes);
      result.snoozed.push(reminder.id);
    } else {
      await service.complete(reminder.id);
      result.completed.push(reminder.id);
    }
    result.applied += 1;
  }
  return result;
}
