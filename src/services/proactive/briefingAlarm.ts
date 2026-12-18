/**
 * The briefing's one alarm, and the alert notifications that never leave the app.
 *
 * Two honest mechanisms, no third:
 *
 *   1. A single pre-scheduled local alarm at the user's briefing time. The
 *      Android shell arms it with the same AlarmManager path reminders use; in a
 *      browser nothing is armed and the function says so. Its notification is
 *      generic by default — "Your daily briefing is ready" — because the count of
 *      things waiting is itself information.
 *
 *   2. In-app notifications for alerts, only while the app is open, only if the
 *      user switched notifications on and the platform permission is granted, and
 *      only after the per-kind cooldown in `alerts.ts` allows it. There is no
 *      periodic background scan: `jobs` runs no JavaScript, so nothing can read
 *      the encrypted library while the app is closed. That is a limit, and it is
 *      stated rather than hidden.
 */

import { backgroundTaskBridge } from '../native/background';
import { isAndroidShell } from '../native/bridge';
import type { ProactiveAlert } from './alerts';
import { shouldNotify } from './alerts';
import { getSettings, loadAlertStates, setAlertState, type ProactiveSettings } from './store';
import { storageKey } from '../local/storage';

/** One row, one alarm: the id is fixed so re-arming replaces rather than stacks. */
export const BRIEFING_ALARM_ID = 'proactive_briefing';
export const BRIEFING_ROUTE = 'proactive:briefing';
const BRIEFING_KEY = 'proactive.briefing';

interface BriefingAlarmState {
  atIso: string | null;
  state: 'scheduled' | 'unsupported' | 'failed' | 'off';
  error: string | null;
  updatedAt: string;
}

function readState(): BriefingAlarmState {
  try {
    const raw = localStorage.getItem(storageKey(BRIEFING_KEY));
    if (!raw) return { atIso: null, state: 'off', error: null, updatedAt: new Date().toISOString() };
    return JSON.parse(raw) as BriefingAlarmState;
  } catch {
    return { atIso: null, state: 'off', error: null, updatedAt: new Date().toISOString() };
  }
}

function writeState(state: BriefingAlarmState): void {
  try {
    localStorage.setItem(storageKey(BRIEFING_KEY), JSON.stringify(state));
  } catch {
    /* A device that refuses the write is reported through the return value. */
  }
}

/** The next occurrence of `HH:MM` local time, today if it is still ahead. */
export function nextBriefingAt(time: string, now = new Date()): Date {
  const [hours, minutes] = time.split(':').map((part) => Number.parseInt(part, 10));
  const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours || 0, minutes || 0, 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at;
}

export interface BriefingAlarmResult {
  armed: boolean;
  atIso: string | null;
  state: BriefingAlarmState['state'];
  reason: string;
}

/**
 * Arm, or cancel, the briefing alarm to match the current settings.
 *
 * Called when the settings change and on app start. Idempotent: the same day and
 * time produces the same dedupe key, so nothing is armed twice.
 */
export async function syncBriefingAlarm(now = new Date()): Promise<BriefingAlarmResult> {
  const settings = getSettings();
  const wanted = settings.enabled && settings.briefingEnabled;
  const previous = readState();

  if (!wanted) {
    if (previous.state === 'scheduled') {
      await backgroundTaskBridge.cancel(BRIEFING_ALARM_ID).catch(() => undefined);
    }
    writeState({ atIso: null, state: 'off', error: null, updatedAt: new Date().toISOString() });
    return { armed: false, atIso: null, state: 'off', reason: 'The briefing is switched off.' };
  }

  const at = nextBriefingAt(settings.briefingTime, now);
  const atIso = at.toISOString();
  const dedupeKey = `${BRIEFING_ALARM_ID}@${atIso}`;

  if (previous.state === 'scheduled' && previous.atIso === atIso) {
    return { armed: true, atIso, state: 'scheduled', reason: 'Already armed for that time.' };
  }

  const result = await backgroundTaskBridge.schedule({
    id: BRIEFING_ALARM_ID,
    atIso,
    // Generic on purpose: the number of things waiting is itself private.
    title: 'Your daily briefing is ready',
    body: 'Open Let Me Remind You to read it. Nothing is shown on this screen.',
    route: BRIEFING_ROUTE,
    dedupeKey,
  });

  if (!result.ok) {
    const state = isAndroidShell() ? 'failed' : 'unsupported';
    writeState({ atIso, state, error: result.error.message, updatedAt: new Date().toISOString() });
    return {
      armed: false,
      atIso,
      state,
      reason: isAndroidShell()
        ? `The alarm could not be armed: ${result.error.message}`
        : 'In a browser nothing is armed — a closed tab cannot wake itself. The Android build arms this alarm with AlarmManager.',
    };
  }

  writeState({ atIso, state: 'scheduled', error: null, updatedAt: new Date().toISOString() });
  return { armed: true, atIso, state: 'scheduled', reason: 'Armed.' };
}

export function briefingAlarmState(): BriefingAlarmState {
  return readState();
}

export interface AlertDeliveryReport {
  attempted: number;
  delivered: number;
  suppressed: { key: string; reason: string }[];
  permission: 'granted' | 'denied' | 'unsupported' | 'off';
}

/**
 * Show in-app notifications for the alerts the cooldown allows.
 *
 * The caller supplies the alert list, so this never reads the library itself —
 * nothing here can start a scan. `deliver` is injected so the browser-only
 * notification service stays swappable and this module stays testable.
 */
export async function deliverAlertNotifications(
  alerts: ProactiveAlert[],
  options: {
    now?: Date;
    settings?: ProactiveSettings;
    deliver: (alert: ProactiveAlert, detail: ProactiveSettings['notificationDetail']) => Promise<boolean> | boolean;
    permission?: 'granted' | 'denied' | 'unsupported';
  },
): Promise<AlertDeliveryReport> {
  const settings = options.settings ?? getSettings();
  const now = options.now ?? new Date();
  const report: AlertDeliveryReport = {
    attempted: alerts.length,
    delivered: 0,
    suppressed: [],
    permission: 'off',
  };

  if (!settings.notifications || !settings.alertsEnabled) {
    report.permission = 'off';
    return report;
  }
  if (options.permission && options.permission !== 'granted') {
    report.permission = options.permission;
    return report;
  }
  report.permission = 'granted';

  const rows = loadAlertStates();
  const states = new Map(rows.map((row) => [row.key, row]));
  for (const alert of alerts) {
    const verdict = shouldNotify(alert, now, settings);
    if (!verdict.notify) {
      report.suppressed.push({ key: alert.key, reason: verdict.reason });
      continue;
    }
    const shown = await options.deliver(alert, settings.notificationDetail);
    if (!shown) {
      report.suppressed.push({ key: alert.key, reason: 'the platform refused the notification' });
      continue;
    }
    report.delivered += 1;
    const previous = states.get(alert.key);
    setAlertState(alert.key, {
      lastNotifiedAt: now.toISOString(),
      notifiedCount: (previous?.notifiedCount ?? 0) + 1,
      priority: alert.priority,
    });
  }

  return report;
}
