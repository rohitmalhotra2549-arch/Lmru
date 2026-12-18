/**
 * Proactive alerts — what may need attention, and how often it says so.
 *
 * Three rules shape every sentence this file produces:
 *
 *   1. **It never claims the user forgot.** "This may need your attention", not
 *      "you forgot". The app cannot know what the user did away from it.
 *   2. **It never states something is undone as a fact.** "You mentioned
 *      contacting Rahul. I could not find a completion record." The absence of
 *      evidence is reported as absence, not as proof.
 *   3. **It says each thing once.** Every alert has a stable key; snoozing,
 *      dismissing and notification cooldowns are keyed on it, so the same
 *      invoice does not arrive three mornings running.
 *
 * Alerts are computed on demand from stored records — nothing here runs in the
 * background, and nothing here reads a locked vault (`buildAlerts` is only called
 * with data the caller already had permission to load).
 */

import type { Reminder, Task } from '../../types';
import type { CommitmentDetection } from './detect';
import type { DocDate } from './docDates';
import { docDateNoun, isDeadline } from './docDates';
import { getSettings, loadAlertStates, type AlertState, type ProactiveSettings } from './store';

export type AlertKind =
  | 'deadline-soon'
  | 'deadline-overdue'
  | 'task-overdue'
  | 'reminder-overdue'
  | 'followup-unfinished'
  | 'document-expiry'
  | 'postponed'
  | 'unresolved-decision';

export type AlertPriority = 'low' | 'normal' | 'high';

export interface AlertEvidence {
  label: string;
  excerpt: string | null;
  memoryId: string | null;
  documentId: string | null;
}

export interface ProactiveAlert {
  /** Stable identity: kind + what it is about. */
  key: string;
  kind: AlertKind;
  title: string;
  body: string;
  evidence: AlertEvidence | null;
  /** The day the alert is about, when it has one. */
  dueIso: string | null;
  daysAway: number | null;
  priority: AlertPriority;
  detectionId: string | null;
  taskId: string | null;
  reminderId: string | null;
  /** What the user can do about it, in the order the sheet shows them. */
  actions: ('open-source' | 'approve' | 'snooze' | 'dismiss' | 'complete')[];
}

export interface BuildAlertsInput {
  detections: CommitmentDetection[];
  tasks: Task[];
  reminders: Reminder[];
  docDates: DocDate[];
  now?: Date;
  settings?: ProactiveSettings;
}

/** Alert kinds that are worth a notification; the rest are in-app only. */
const NOTIFIABLE: AlertKind[] = [
  'deadline-soon',
  'deadline-overdue',
  'task-overdue',
  'document-expiry',
];

/** Minimum gap between two notifications for the same alert. */
const COOLDOWN_MS: Record<AlertKind, number> = {
  'deadline-soon': 12 * 60 * 60 * 1000,
  'deadline-overdue': 24 * 60 * 60 * 1000,
  'task-overdue': 24 * 60 * 60 * 1000,
  'reminder-overdue': 24 * 60 * 60 * 1000,
  'followup-unfinished': 72 * 60 * 60 * 1000,
  'document-expiry': 7 * 24 * 60 * 60 * 1000,
  postponed: 72 * 60 * 60 * 1000,
  'unresolved-decision': 7 * 24 * 60 * 60 * 1000,
};

function dayNumber(iso: string | null, now: Date): number | null {
  if (!iso) return null;
  const date = new Date(`${iso.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((date.getTime() - today.getTime()) / 86_400_000);
}

function dayLabel(iso: string): string {
  const date = new Date(`${iso.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function relative(days: number | null): string {
  if (days === null) return '';
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  if (days > 1) return `in ${days} days`;
  return `${Math.abs(days)} days ago`;
}

function isOpenTask(task: Task): boolean {
  return task.status === 'pending' || task.status === 'in_progress';
}

/**
 * Build the alert list.
 *
 * Ordering is by closeness and by how much the user could still act: something
 * due today outranks something due next week, and a missed task outranks a
 * document renewal three months out.
 */
export function buildAlerts(input: BuildAlertsInput): ProactiveAlert[] {
  const now = input.now ?? new Date();
  const settings = input.settings ?? getSettings();
  if (!settings.enabled || !settings.alertsEnabled) return [];

  const excluded = new Set(settings.excludedSourceIds);
  const muted = new Set(settings.mutedAlertKinds);
  const alerts: ProactiveAlert[] = [];

  /* ---- commitments with a date ---- */
  for (const detection of input.detections) {
    if (detection.status === 'dismissed') continue;
    if (detection.className === 'completed-commitment' || detection.className === 'general-intention') continue;
    if (detection.source.memoryId && excluded.has(detection.source.memoryId)) continue;
    const days = dayNumber(detection.when?.iso ?? null, now);
    if (days === null) continue;
    // A date the app is not sure about is never the basis of an alert.
    if (detection.when?.needsConfirmation) continue;

    const evidence: AlertEvidence = {
      label: detection.source.label,
      excerpt: detection.excerpt,
      memoryId: detection.source.memoryId,
      documentId: detection.source.documentId,
    };

    if (days < 0) {
      alerts.push({
        key: `deadline-overdue:${detection.id}`,
        kind: 'deadline-overdue',
        title: `“${detection.title}” was due ${relative(days)}`,
        body: `This came from ${detection.source.label}. I have no record that it was finished, so it may still need doing.`,
        evidence,
        dueIso: detection.when?.iso ?? null,
        daysAway: days,
        priority: 'high',
        detectionId: detection.id,
        taskId: null,
        reminderId: null,
        actions: ['open-source', 'approve', 'dismiss', 'snooze'],
      });
      continue;
    }

    if (days <= 3) {
      alerts.push({
        key: `deadline-soon:${detection.id}`,
        kind: 'deadline-soon',
        title: `“${detection.title}” is due ${relative(days)}`,
        body: `This may need your attention — it comes from ${detection.source.label}.`,
        evidence,
        dueIso: detection.when?.iso ?? null,
        daysAway: days,
        priority: days <= 1 ? 'high' : 'normal',
        detectionId: detection.id,
        taskId: null,
        reminderId: null,
        actions: ['open-source', 'approve', 'snooze', 'dismiss'],
      });
    }
  }

  /* ---- overdue tasks ---- */
  for (const task of input.tasks) {
    if (!isOpenTask(task) || !task.deadline || task.isDemo) continue;
    const days = dayNumber(task.deadline, now);
    if (days === null || days >= 0) continue;
    alerts.push({
      key: `task-overdue:${task.id}`,
      kind: 'task-overdue',
      title: `“${task.title}” passed its deadline ${relative(days)}`,
      body: task.memoryId
        ? `It is still open. The note it came from is in your library if you want to check.`
        : 'It is still open and has no completion record.',
      // A task the user typed has no note behind it. The evidence object still
      // says where it came from, so every alert can answer "why am I seeing this?"
      evidence: task.memoryId
        ? { label: task.sourceLabel ?? 'Saved note', excerpt: task.evidenceExcerpt ?? null, memoryId: task.memoryId, documentId: null }
        : { label: 'Your tasks', excerpt: null, memoryId: null, documentId: null },
      dueIso: task.deadline,
      daysAway: days,
      priority: 'high',
      detectionId: null,
      taskId: task.id,
      reminderId: null,
      actions: ['complete', 'snooze', 'dismiss'],
    });
  }

  /* ---- overdue reminders ---- */
  for (const reminder of input.reminders) {
    if (reminder.status !== 'active' || reminder.isDemo) continue;
    const days = dayNumber(reminder.dueAt, now);
    if (days === null || days > -1) continue;
    if (days > -14) continue; // older than two weeks is history, not a nudge
    alerts.push({
      key: `reminder-overdue:${reminder.id}`,
      kind: 'reminder-overdue',
      title: `“${reminder.title}” was due ${relative(days)}`,
      body: 'The reminder is still active. Complete it, or move it to a time that works.',
      evidence: reminder.memoryId
        ? { label: 'Saved note', excerpt: null, memoryId: reminder.memoryId, documentId: null }
        : null,
      dueIso: reminder.dueAt,
      daysAway: days,
      priority: 'normal',
      detectionId: null,
      taskId: null,
      reminderId: reminder.id,
      actions: ['complete', 'snooze', 'dismiss'],
    });
  }

  /* ---- unfinished follow-ups ---- */
  for (const detection of input.detections) {
    if (detection.status === 'dismissed') continue;
    if (detection.kind !== 'follow-up' && detection.kind !== 'waiting-on') continue;
    if (detection.when?.iso) continue; // dated ones are covered above
    if (detection.source.memoryId && excluded.has(detection.source.memoryId)) continue;
    const age = dayNumber(detection.createdAt, now);
    if (age === null || age > -3) continue; // give it a few days first
    alerts.push({
      key: `followup-unfinished:${detection.id}`,
      kind: 'followup-unfinished',
      title: `You mentioned following up${detection.person ? ` with ${detection.person}` : ''}`,
      body: `I could not find a completion record. This may still be open — it comes from ${detection.source.label}.`,
      evidence: {
        label: detection.source.label,
        excerpt: detection.excerpt,
        memoryId: detection.source.memoryId,
        documentId: detection.source.documentId,
      },
      dueIso: null,
      daysAway: null,
      priority: 'normal',
      detectionId: detection.id,
      taskId: null,
      reminderId: null,
      actions: ['open-source', 'approve', 'snooze', 'dismiss'],
    });
  }

  /* ---- document dates ---- */
  for (const date of input.docDates) {
    if (!isDeadline(date)) continue;
    if (date.memoryId && excluded.has(date.memoryId)) continue;
    if (date.daysAway === null) continue;
    // Only what is coming up, or recently missed. A 2029 expiry is not news.
    if (date.daysAway > 30 || date.daysAway < -7) continue;
    alerts.push({
      key: `document-expiry:${date.documentId}:${date.kind}:${date.iso}`,
      kind: 'document-expiry',
      title: `${date.documentTitle}: ${docDateNoun(date.kind)} ${relative(date.daysAway)}`,
      body: `The document says “${date.label}” — ${dayLabel(date.iso)}. This is read from the file, not entered by hand.`,
      evidence: {
        label: date.fileName,
        excerpt: date.evidence,
        memoryId: date.memoryId,
        documentId: date.documentId,
      },
      dueIso: date.iso,
      daysAway: date.daysAway,
      priority: date.daysAway <= 7 ? 'high' : 'normal',
      detectionId: null,
      taskId: null,
      reminderId: null,
      actions: ['open-source', 'approve', 'dismiss'],
    });
  }

  /* ---- unresolved decisions ---- */
  for (const detection of input.detections) {
    if (detection.status === 'dismissed') continue;
    if (detection.kind !== 'decision') continue;
    if (detection.when?.iso) continue;
    const age = dayNumber(detection.createdAt, now);
    if (age === null || age > -7) continue;
    alerts.push({
      key: `unresolved-decision:${detection.id}`,
      kind: 'unresolved-decision',
      title: 'A decision you left open',
      body: `“${detection.excerpt}” — from ${detection.source.label}. Nothing later in your library says how it was settled.`,
      evidence: {
        label: detection.source.label,
        excerpt: detection.excerpt,
        memoryId: detection.source.memoryId,
        documentId: detection.source.documentId,
      },
      dueIso: null,
      daysAway: null,
      priority: 'low',
      detectionId: detection.id,
      taskId: null,
      reminderId: null,
      actions: ['open-source', 'dismiss', 'approve'],
    });
  }

  /* ---- filter: user's choices, snoozes and dismissals ---- */
  const states = new Map(loadAlertStates().map((row) => [row.key, row]));
  const nowMs = now.getTime();
  const visible = alerts.filter((alert) => {
    if (muted.has(alert.kind)) return false;
    const state = states.get(alert.key);
    if (!state) return true;
    if (state.dismissedAt) return { ...alert }.key ? false : true;
    if (state.snoozedUntil && new Date(state.snoozedUntil).getTime() > nowMs) return false;
    return true;
  });

  return visible
    .map((alert) => {
      const state = states.get(alert.key);
      return state?.priority === 'high'
        ? { ...alert, priority: 'high' as AlertPriority }
        : alert;
    })
    .sort((a, b) => {
      const weight = (alert: ProactiveAlert) =>
        (alert.priority === 'high' ? 0 : alert.priority === 'normal' ? 10 : 20) +
        (alert.daysAway === null ? 5 : Math.min(4, Math.max(-3, alert.daysAway)));
      return weight(a) - weight(b) || a.title.localeCompare(b.title);
    });
}

/**
 * Whether an alert should raise a notification now.
 *
 * Cooldowns are per alert, and capped: three notifications about one invoice is
 * the most a well-behaved assistant should ever send.
 */
export function shouldNotify(
  alert: ProactiveAlert,
  now = new Date(),
  /** Caller-supplied settings, so a preview can ask "would this be sent?" without
   *  changing the user's switches. Falls back to the stored settings. */
  override?: ProactiveSettings,
): { notify: boolean; reason: string } {
  const settings = override ?? getSettings();
  if (!settings.enabled || !settings.alertsEnabled || !settings.notifications) {
    return { notify: false, reason: 'notifications are switched off for alerts' };
  }
  if (!NOTIFIABLE.includes(alert.kind)) {
    return { notify: false, reason: 'this kind of alert stays in the app' };
  }
  const state = loadAlertStates().find((row) => row.key === alert.key) as AlertState | undefined;
  if (state?.dismissedAt) return { notify: false, reason: 'the user dismissed it' };
  if (state?.snoozedUntil && new Date(state.snoozedUntil).getTime() > now.getTime()) {
    return { notify: false, reason: 'the user snoozed it' };
  }
  if (state && state.notifiedCount >= 3) {
    return { notify: false, reason: 'it has already been sent three times' };
  }
  if (state?.lastNotifiedAt) {
    const gap = now.getTime() - new Date(state.lastNotifiedAt).getTime();
    if (gap < COOLDOWN_MS[alert.kind]) return { notify: false, reason: 'within its quiet period' };
  }
  return { notify: true, reason: 'due to be sent' };
}

/** What a notification may say, given the user's privacy choice. */
export function notificationText(
  alert: ProactiveAlert,
  detail: ProactiveSettings['notificationDetail'],
): { title: string; body: string } {
  if (detail === 'private') {
    // Nothing personal on a lock screen: not the title, not the person's name.
    return {
      title: 'LMRU has something for your attention',
      body: 'Open the app to see what it is. Lock-screen detail is off in your settings.',
    };
  }
  return { title: alert.title, body: alert.body };
}

/** A one-line summary for the in-app inbox. */
export function alertSummary(alerts: ProactiveAlert[]): string {
  if (alerts.length === 0) return 'Nothing needs your attention right now.';
  const high = alerts.filter((alert) => alert.priority === 'high').length;
  return `${alerts.length} thing${alerts.length === 1 ? '' : 's'} may need your attention${high > 0 ? `, ${high} of them soon` : ''}.`;
}
