/**
 * Background jobs — deferrable maintenance, and nothing else.
 *
 * What WorkManager is used for here, all of it cheap and idempotent:
 *
 *   · `schedule-rearm`   — put back alarms Android cleared on a reboot.
 *   · `missed-reminders` — one quiet summary of what came due while the app was shut.
 *   · `integrity-check`  — drop unparseable or duplicated alarm entries.
 *
 * What it is **not** used for: reminders (those are AlarmManager alarms, because
 * WorkManager has no time guarantee), transcription, OCR, or anything that needs
 * JavaScript — a native `Worker` cannot run the web app. The JS side of
 * maintenance (re-linking contacts, validating the request mirror against the
 * reminder list) happens when the app is open, in `runOpenAppMaintenance()`.
 *
 * No polling anywhere: a job is enqueued when something happens (boot, app start,
 * an import), not on a timer.
 */

import { getAllRows, putRow } from '../documents/idb';
import { isAndroidShell } from '../native/bridge';
import { workBridge, WORK_KINDS, type WorkCapability, type WorkJobStatus, type WorkKind } from '../native/work';

export interface JobRecord {
  /** The job kind is the key: only one of each exists at a time. */
  kind: WorkKind;
  state: string;
  attempts: number;
  enqueuedAt: string | null;
  lastStatus: string | null;
  lastDetail: string | null;
  lastRunIso: string | null;
  /** When the app last looked at this job. */
  checkedAt: string;
  /** What the app itself did, when the work was JS-side. */
  appNote: string | null;
}

export interface MaintenanceReport {
  ok: boolean;
  ranAt: string;
  notes: string[];
  /** Jobs the app enqueued on this run. */
  enqueued: WorkKind[];
  /** Jobs skipped because the platform has no WorkManager (browser). */
  skipped: WorkKind[];
  errors: string[];
}

const records = new Map<WorkKind, JobRecord>();

function emptyRecord(kind: WorkKind): JobRecord {
  return {
    kind,
    state: 'UNKNOWN',
    attempts: 0,
    enqueuedAt: null,
    lastStatus: null,
    lastDetail: null,
    lastRunIso: null,
    checkedAt: new Date().toISOString(),
    appNote: null,
  };
}

export function jobRecords(): JobRecord[] {
  return WORK_KINDS.map((kind) => records.get(kind) ?? emptyRecord(kind));
}

export function jobRecord(kind: WorkKind): JobRecord {
  return records.get(kind) ?? emptyRecord(kind);
}

/** Load what was persisted, then ask the platform for the live state. */
export async function refreshJobs(): Promise<{ ok: boolean; jobs: JobRecord[]; capability: WorkCapability | null; error: string | null }> {
  if (isAndroidShell()) {
    try {
      const stored = await getAllRows<JobRecord>('jobs');
      for (const row of stored) {
        if ((WORK_KINDS as string[]).includes(row.kind)) records.set(row.kind, row);
      }
    } catch {
      /* A missing mirror is not an error; the platform read below is authoritative. */
    }
  }

  const capability = await workBridge.capability();
  if (!capability.ok) {
    return { ok: false, jobs: jobRecords(), capability: null, error: capability.error.message };
  }

  const status = await workBridge.status();
  if (!status.ok) {
    return { ok: false, jobs: jobRecords(), capability: capability.data, error: status.error.message };
  }

  const checkedAt = new Date().toISOString();
  for (const live of status.data.jobs as WorkJobStatus[]) {
    const kind = live.kind as WorkKind;
    if (!(WORK_KINDS as string[]).includes(kind)) continue;
    const previous = records.get(kind);
    const next: JobRecord = {
      kind,
      state: live.state,
      attempts: live.attempts,
      enqueuedAt: live.enqueuedAt,
      lastStatus: live.lastStatus,
      lastDetail: live.lastDetail,
      lastRunIso: live.lastRunIso,
      checkedAt,
      appNote: previous?.appNote ?? null,
    };
    records.set(kind, next);
    if (isAndroidShell()) {
      try {
        await putRow('jobs', next);
      } catch {
        /* The live read already succeeded; the mirror is a convenience. */
      }
    }
  }
  return { ok: true, jobs: jobRecords(), capability: capability.data, error: null };
}

export async function enqueueJob(
  kind: WorkKind,
  options: { requiresCharging?: boolean; requiresBatteryNotLow?: boolean; delayMinutes?: number } = {},
): Promise<{ ok: boolean; error: string | null; job: JobRecord }> {
  const result = await workBridge.enqueue({
    kind,
    requiresCharging: options.requiresCharging,
    requiresBatteryNotLow: options.requiresBatteryNotLow ?? true,
    delayMinutes: options.delayMinutes,
  });
  if (!result.ok) {
    return { ok: false, error: result.error.message, job: jobRecord(kind) };
  }
  const next: JobRecord = {
    ...jobRecord(kind),
    state: 'ENQUEUED',
    enqueuedAt: new Date().toISOString(),
    checkedAt: new Date().toISOString(),
  };
  records.set(kind, next);
  if (isAndroidShell()) {
    try {
      await putRow('jobs', next);
    } catch {
      /* ignored — the job is enqueued regardless */
    }
  }
  return { ok: true, error: null, job: next };
}

export async function cancelJob(kind: WorkKind): Promise<boolean> {
  const result = await workBridge.cancel(kind);
  if (!result.ok) return false;
  const next: JobRecord = { ...jobRecord(kind), state: 'CANCELLED', checkedAt: new Date().toISOString() };
  records.set(kind, next);
  if (isAndroidShell()) {
    try {
      await putRow('jobs', next);
    } catch {
      /* ignored */
    }
  }
  return true;
}

/**
 * Everything that should be true whenever the app opens.
 *
 * In the browser each step reports that it was skipped, with the reason, so the
 * status screen can show "not available in a browser" rather than a tick.
 */
export async function runOpenAppMaintenance(): Promise<MaintenanceReport> {
  const report: MaintenanceReport = {
    ok: true,
    ranAt: new Date().toISOString(),
    notes: [],
    enqueued: [],
    skipped: [],
    errors: [],
  };

  if (!isAndroidShell()) {
    report.skipped.push(...WORK_KINDS);
    report.notes.push('A browser tab cannot run work in the background; nothing was enqueued.');
    report.ok = false;
    return report;
  }

  // 1. Re-arm: put back whatever the OS cleared. Idempotent by design.
  for (const [kind, delay] of [
    ['schedule-rearm', 0],
    ['integrity-check', 120],
  ] as [WorkKind, number][]) {
    const result = await enqueueJob(kind, {
      requiresCharging: false,
      requiresBatteryNotLow: true,
      delayMinutes: delay,
    });
    if (result.ok) report.enqueued.push(kind);
    else report.errors.push(result.error ?? `${kind} could not be enqueued.`);
  }

  const refreshed = await refreshJobs();
  if (!refreshed.ok && refreshed.error) report.errors.push(refreshed.error);
  if (report.errors.length > 0) report.ok = false;
  return report;
}
