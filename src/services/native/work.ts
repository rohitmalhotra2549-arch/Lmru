/**
 * WorkManager bridge (v1.9).
 *
 * Three jobs exist, and each one is *native maintenance*, not a hidden web task:
 *
 *   · `schedule-rearm`   — put back the alarms Android cleared on reboot.
 *   · `missed-reminders` — one quiet summary for reminders that came due while the
 *                          app was closed.
 *   · `integrity-check`  — validate and repair the alarm ledger.
 *
 * A `Worker` cannot run JavaScript, so nothing about documents, audio or answers
 * happens here. Saying otherwise would be a claim the platform cannot keep.
 *
 * Browser: there is no WorkManager, and the report says exactly that. A browser tab
 * stops the moment it closes.
 */

import { callNative, isAndroidShell } from './bridge';
import { bridgeFail, bridgeOk, type BridgeResult } from './types';

export type WorkKind = 'schedule-rearm' | 'missed-reminders' | 'integrity-check';

export const WORK_KINDS: WorkKind[] = ['schedule-rearm', 'missed-reminders', 'integrity-check'];

export interface WorkCapability {
  available: boolean;
  uniqueWork: boolean;
  constraints: string[];
  retry: boolean;
  kinds: string[];
  notes: string[];
  reason?: string;
}

export interface WorkJobStatus {
  kind: string;
  /** WorkManager's own state, or NOT_ENQUEUED. */
  state: string;
  attempts: number;
  enqueuedAt: string | null;
  lastStatus: string | null;
  lastDetail: string | null;
  lastRunIso: string | null;
}

export interface WorkStatusReport {
  jobs: WorkJobStatus[];
  available: boolean;
}

const BROWSER_CAPABILITY: WorkCapability = {
  available: false,
  uniqueWork: false,
  constraints: [],
  retry: false,
  kinds: [...WORK_KINDS],
  notes: [
    'A browser cannot run work after the tab closes.',
    'The Android app uses WorkManager for deferrable maintenance and AlarmManager for reminders.',
  ],
  reason: 'Background jobs need the Android app.',
};

export const workBridge = {
  async capability(): Promise<BridgeResult<WorkCapability>> {
    if (!isAndroidShell()) {
      return bridgeOk<WorkCapability>(BROWSER_CAPABILITY, 'browser');
    }
    return callNative<WorkCapability>('workCapability', undefined, (raw) => {
      const value = raw as Partial<WorkCapability> | null;
      if (!value || typeof value.available !== 'boolean') {
        throw new Error('workCapability returned an unexpected shape');
      }
      return {
        available: value.available,
        uniqueWork: value.uniqueWork === true,
        constraints: Array.isArray(value.constraints)
          ? value.constraints.filter((entry) => typeof entry === 'string')
          : [],
        retry: value.retry === true,
        kinds: Array.isArray(value.kinds) ? value.kinds.filter((entry) => typeof entry === 'string') : [],
        notes: Array.isArray(value.notes) ? value.notes.filter((entry) => typeof entry === 'string') : [],
      };
    });
  },

  async enqueue(input: {
    kind: WorkKind;
    requiresCharging?: boolean;
    requiresBatteryNotLow?: boolean;
    delayMinutes?: number;
  }): Promise<BridgeResult<{ kind: string }>> {
    if (!isAndroidShell()) {
      return bridgeFail('unsupported', BROWSER_CAPABILITY.reason ?? 'Background jobs need Android.', 'browser');
    }
    return callNative<{ kind: string }>(
      'workEnqueue',
      {
        kind: input.kind,
        requiresCharging: input.requiresCharging === true,
        requiresBatteryNotLow: input.requiresBatteryNotLow === true,
        delayMinutes: Math.max(0, Math.round(input.delayMinutes ?? 0)),
      },
      (raw) => {
        const value = raw as { ok?: boolean; kind?: string; reason?: string } | null;
        if (!value?.ok) throw new Error(value?.reason ?? 'The job could not be scheduled.');
        return { kind: value.kind ?? input.kind };
      },
    );
  },

  async cancel(kind: WorkKind): Promise<BridgeResult<{ kind: string }>> {
    if (!isAndroidShell()) {
      return bridgeFail('unsupported', 'Background jobs need the Android app.', 'browser');
    }
    return callNative<{ kind: string }>('workCancel', { kind }, (raw) => {
      const value = raw as { ok?: boolean; kind?: string; reason?: string } | null;
      if (!value?.ok) throw new Error(value?.reason ?? 'The job could not be cancelled.');
      return { kind: value.kind ?? kind };
    });
  },

  async status(): Promise<BridgeResult<WorkStatusReport>> {
    if (!isAndroidShell()) {
      return bridgeOk<WorkStatusReport>({ jobs: [], available: false }, 'browser');
    }
    return callNative<WorkStatusReport>('workStatus', undefined, (raw) => {
      const value = raw as { ok?: boolean; jobs?: Partial<WorkJobStatus>[] } | null;
      if (!value?.ok) throw new Error('The background jobs could not be read.');
      return {
        available: true,
        jobs: Array.isArray(value.jobs)
          ? value.jobs.map((row) => ({
              kind: String(row.kind ?? ''),
              state: String(row.state ?? 'NOT_ENQUEUED'),
              attempts: typeof row.attempts === 'number' ? row.attempts : 0,
              enqueuedAt: row.enqueuedAt ?? null,
              lastStatus: row.lastStatus ?? null,
              lastDetail: row.lastDetail ?? null,
              lastRunIso: row.lastRunIso ?? null,
            }))
          : [],
      };
    });
  },
};
