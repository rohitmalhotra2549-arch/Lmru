/**
 * Background task bridge.
 *
 * Android: inexact alarms via `AlarmManager.setAndAllowWhileIdle`. That choice
 * is deliberate — exact alarms need `SCHEDULE_EXACT_ALARM`, a restricted
 * permission Google expects apps to justify, and a reminder that fires within a
 * few minutes of its time does not need it. The capability report says
 * "inexact" in those words rather than pretending otherwise.
 *
 * There is no continuous background execution: no foreground service, no
 * periodic scanning. When the app is open the app itself schedules what it
 * needs; when it is closed, only the alarms the user's own reminders produced
 * exist.
 *
 * Browser: a `setTimeout` that lives and dies with the tab. The report is
 * explicit that nothing survives closing the browser.
 */

import { callNative, nativeRuntime } from './bridge';
import {
  bridgeFail,
  bridgeOk,
  type BackgroundCapabilityReport,
  type BackgroundTaskBridge,
  type ReminderRearmReport,
  type ScheduledBackgroundTask,
} from './types';

export const backgroundTaskBridge: BackgroundTaskBridge = {
  async capability() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      return bridgeOk<BackgroundCapabilityReport>(
        {
          inexactAlarms: false,
          exactAlarms: false,
          continuousExecution: false,
          notes: [
            'A browser tab cannot schedule anything after it closes.',
            'The Android build adds AlarmManager alarms, so a reminder can fire with the app closed.',
          ],
        },
        'browser',
      );
    }
    return callNative<BackgroundCapabilityReport>('backgroundCapability', undefined, (raw) => {
      const value = raw as Partial<BackgroundCapabilityReport> | null;
      if (!value || typeof value.inexactAlarms !== 'boolean') {
        throw new Error('backgroundCapability returned an unexpected shape');
      }
      return {
        inexactAlarms: value.inexactAlarms,
        exactAlarms: Boolean(value.exactAlarms),
        continuousExecution: Boolean(value.continuousExecution),
        notes: value.notes ?? [],
      };
    });
  },

  async schedule(input: ScheduledBackgroundTask) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      return {
        ok: false as const,
        source: 'browser' as const,
        error: {
          code: 'unsupported' as const,
          message: 'Scheduling while the app is closed needs the Android app.',
        },
      };
    }
    return callNative<ScheduledBackgroundTask>(
      'scheduleBackgroundTask',
      input as unknown as Record<string, unknown>,
      (raw) => {
      const value = raw as Partial<ScheduledBackgroundTask> | null;
      if (!value?.id) throw new Error('scheduleBackgroundTask returned no id');
      return { id: value.id, atIso: value.atIso ?? input.atIso, title: value.title ?? input.title, body: value.body ?? input.body };
      },
    );
  },

  async cancel(id: string) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      return bridgeOk({ cancelled: true as const }, 'browser');
    }
    return callNative<{ cancelled: true }>('cancelBackgroundTask', { id }, (raw) => {
      const value = raw as { cancelled?: unknown } | null;
      // The alarm manager cancels unknown ids silently, so a `false` here means
      // the request never reached the OS — reported, not swallowed.
      if (value?.cancelled !== true) throw new Error('This device did not cancel that reminder.');
      return { cancelled: true as const };
    });
  },

  async cancelAll() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      return bridgeOk({ cancelled: 0 }, 'browser');
    }
    return callNative<{ cancelled: number }>('cancelAllBackgroundTasks', undefined, (raw) => {
      const value = raw as { cancelled?: number } | null;
      return { cancelled: typeof value?.cancelled === 'number' ? value.cancelled : 0 };
    });
  },

  /**
   * Re-arm every stored alarm still ahead of now.
   *
   * Boot recovery, the update receiver and the WorkManager job all call the same
   * native function, so there is one definition of "restore what is still ahead".
   */
  async rearm() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      return bridgeOk<ReminderRearmReport>(
        { ok: false, restored: 0, overdue: 0, stored: 0, reason: 'A browser cannot keep alarms after it closes.' },
        'browser',
      );
    }
    return callNative<ReminderRearmReport>('rearmReminders', undefined, (raw) => {
      const value = raw as Partial<ReminderRearmReport> | null;
      if (!value || typeof value.ok !== 'boolean') throw new Error('rearmReminders returned an unexpected shape');
      return {
        ok: value.ok,
        restored: typeof value.restored === 'number' ? value.restored : 0,
        overdue: typeof value.overdue === 'number' ? value.overdue : 0,
        stored: typeof value.stored === 'number' ? value.stored : 0,
        reason: typeof value.reason === 'string' ? value.reason : undefined,
      };
    });
  },

  /** Move one scheduled reminder later. The web layer applies the same shift. */
  async snooze(id: string, minutes: number) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      return bridgeFail('unsupported', 'Snoozing in the background needs the Android app.', 'browser');
    }
    return callNative<{ id: string; atIso: string }>(
      'snoozeReminder',
      { id, minutes: Math.max(1, Math.round(minutes)) },
      (raw) => {
        const value = raw as { id?: string; atIso?: string } | null;
        if (!value?.atIso) throw new Error('This device did not reschedule that reminder.');
        return { id: value.id ?? id, atIso: value.atIso };
      },
    );
  },

  async list() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return bridgeOk<ScheduledBackgroundTask[]>([], 'browser');
    return callNative<ScheduledBackgroundTask[]>('listBackgroundTasks', undefined, (raw) => {
      const items = (raw as { items?: ScheduledBackgroundTask[] })?.items;
      if (!Array.isArray(items)) throw new Error('listBackgroundTasks returned no items');
      return items;
    });
  },
};
