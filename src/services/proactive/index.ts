/**
 * The proactive assistant, as one facade.
 *
 * Everything below is computed from records that are already on the device and
 * already unlocked. There is no background scan, no timer, no network call and no
 * second copy of the memory index: the commitment detector reads the corpus the
 * memory engine builds, and the briefing reads the services the screens read.
 *
 * The approval path is the one place where the assistant can change something,
 * and it is deliberately narrow:
 *
 *   · a detection is created as `suggested` and stays that way until the user
 *     approves it;
 *   · approving creates a task (or, for an explicit "remind me" sentence, a
 *     reminder) through the existing services, with the evidence attached;
 *   * a duplicate is never created — the same obligation approved twice returns
 *     the task that already exists.
 */

import type { Memory, Reminder, Task } from '../../types';
import { syncMemories, type CorpusRecord } from '../memory';
import { searchableRecords } from '../documents/repo';
import type { DocumentRecord } from '../documents/types';
import { loadEntities } from '../intelligence/store';
import { buildCorpus } from '../memory/normalize';

import { detectCommitments, type CommitmentDetection } from './detect';
import { documentDatesFor, type DocDate } from './docDates';
import { buildAlerts, type ProactiveAlert } from './alerts';
import { buildDailyBriefing, type BriefingEvent, type DailyBriefing } from './briefing';
import { buildDossier, completionCandidates, type Dossier } from './dossier';
import {
  clearAll,
  deleteAllDetections,
  detectionFingerprint,
  getScan,
  isTombstoned,
  loadAlertStates,
  getSettings,
  loadDetections,
  mergeDetections,
  markDetection,
  findDetection,
  deleteDetection,
  purgeMemory,
  saveScan,
  saveSettings,
  setAlertState,
  type ProactiveSettings,
  type ScanRecord,
} from './store';

export interface ProactiveContext {
  memories: Memory[];
  tasks: Task[];
  reminders: Reminder[];
  documents: DocumentRecord[];
  events: BriefingEvent[];
  corpus: CorpusRecord[];
  detections: CommitmentDetection[];
  docDates: DocDate[];
  now: Date;
}

export interface ScanOutcome {
  ran: boolean;
  reason: string;
  recordsScanned: number;
  found: number;
  added: number;
  updated: number;
  keptDecisions: number;
  skippedSources: number;
  scan: ScanRecord;
}

/* ------------------------------------------------------------------ */
/* loading                                                             */
/* ------------------------------------------------------------------ */

/**
 * Load everything the proactive layer reads.
 *
 * A failure to load one source never takes down the rest: the vault being locked
 * produces empty lists, and an empty list produces an empty briefing rather than
 * an error page.
 */
export async function loadContext(now = new Date()): Promise<ProactiveContext> {
  const { services } = await import('../index');
  const [memories, tasks, reminders] = await Promise.all([
    services.memories.list().catch(() => [] as Memory[]),
    services.tasks.list().catch(() => [] as Task[]),
    services.reminders.list().catch(() => [] as Reminder[]),
  ]);

  let documents: DocumentRecord[] = [];
  try {
    documents = searchableRecords();
  } catch {
    documents = [];
  }

  let events: BriefingEvent[] = [];
  try {
    events = services.calendar.upcoming(40, now).map((event) => ({
      id: event.id,
      title: event.title,
      startIso: event.startIso,
      allDay: event.allDay,
      location: event.location || undefined,
      calendarName: event.calendarName || undefined,
    }));
  } catch {
    events = [];
  }

  const settings = getSettings();
  const excluded = new Set(settings.excludedSourceIds);
  const visibleMemories = memories.filter((memory) => !memory.isDemo);
  const visibleDocuments = documents.filter((document) => !excluded.has(document.id));

  const corpus = buildCorpus({ memories: visibleMemories, documents: visibleDocuments });
  const detections = loadDetections();
  const docDates = documentDatesFor(visibleDocuments, now);

  return {
    memories: visibleMemories,
    tasks,
    reminders,
    documents: visibleDocuments,
    events,
    corpus,
    detections,
    docDates,
    now,
  };
}

/* ------------------------------------------------------------------ */
/* scanning                                                            */
/* ------------------------------------------------------------------ */

/**
 * Scan the library for commitments.
 *
 * This is the only expensive operation in the proactive layer, it is bounded
 * (400 records by default), and it is idempotent: a second scan over unchanged
 * records updates evidence and keeps every user decision.
 */
export function scan(context: ProactiveContext, options: { maxRecords?: number } = {}): ScanOutcome {
  const settings = getSettings();
  const scannedAt = new Date().toISOString();

  if (!settings.enabled) {
    return {
      ran: false,
      reason: 'Proactive analysis is switched off in settings.',
      recordsScanned: 0,
      found: 0,
      added: 0,
      updated: 0,
      keptDecisions: 0,
      skippedSources: settings.excludedSourceIds.length,
      scan: getScan(),
    };
  }

  const fresh = detectCommitments(context.corpus, context.memories, {
    now: context.now,
    maxRecords: options.maxRecords ?? 400,
  });
  // Deleted suggestions stay deleted: a tombstone suppresses the same sentence
  // until the record itself is removed (which also removes its tombstones).
  const survivors = fresh.filter((detection) => !isTombstoned(detectionFingerprint(detection)));
  const merged = mergeDetections(survivors, loadDetections());
  const scanRecord = saveScan({
    lastScanAt: scannedAt,
    recordsScanned: context.corpus.length,
    detectionsFound: survivors.length,
    scannedMemoryIds: context.memories.map((memory) => memory.id).slice(0, 2000),
  });

  return {
    ran: true,
    reason: 'scanned',
    recordsScanned: context.corpus.length,
    found: survivors.length,
    added: merged.added,
    updated: merged.updated,
    keptDecisions: merged.keptDecisions,
    skippedSources: settings.excludedSourceIds.length,
    scan: scanRecord,
  };
}

/** Bring the semantic index and the detections up to date in one call. */
export async function refresh(options: { now?: Date } = {}): Promise<{
  scan: ScanOutcome;
  context: ProactiveContext;
}> {
  const context = await loadContext(options.now ?? new Date());
  // Keep the semantic index in step; it is what Ask uses to find evidence.
  try {
    syncMemories(context.memories, { documents: context.documents });
  } catch {
    /* A missing index must not stop the scan. */
  }
  const outcome = scan(context);
  const updated = await loadContext(options.now ?? new Date());
  return { scan: outcome, context: updated };
}

/* ------------------------------------------------------------------ */
/* approvals                                                           */
/* ------------------------------------------------------------------ */

export type ApprovalResult =
  | { ok: true; kind: 'task'; task: Task; alreadyExisted: boolean }
  | { ok: true; kind: 'reminder'; reminder: Reminder; alreadyExisted: boolean }
  | { ok: false; reason: string };

/** Local end-of-day timestamp for a day-only due date. */
function dueAtFor(iso: string, atIso: string | null): string {
  if (atIso) return atIso;
  return `${iso}T23:59:00`;
}

/**
 * Turn a suggestion into a confirmed task or reminder.
 *
 * "Explicit-reminder" detections become reminders, because that is what the user
 * asked for in the sentence. Everything else becomes a task — a task is work to
 * do, a reminder is a nudge at a time, and inferring the second from the first
 * would be the assistant deciding when to interrupt.
 */
export async function approve(
  detectionId: string,
  options: { kind?: 'task' | 'reminder' } = {},
): Promise<ApprovalResult> {
  const detection = findDetection(detectionId);
  if (!detection) return { ok: false, reason: 'That suggestion is no longer in the library.' };
  if (detection.status === 'dismissed') {
    return { ok: false, reason: 'You dismissed this one. Restore it first if you changed your mind.' };
  }
  if (detection.className === 'general-intention' || detection.className === 'completed-commitment') {
    return {
      ok: false,
      reason:
        detection.className === 'general-intention'
          ? 'This is an intention with no date, so it is kept as a note rather than scheduled.'
          : 'This one already describes something done, so there is nothing to schedule.',
    };
  }

  const { services } = await import('../index');
  const wantsReminder = options.kind ? options.kind === 'reminder' : detection.className === 'explicit-reminder';

  // Already approved once: return the record instead of making a second one.
  if (detection.linkedTaskId) {
    const task = await services.tasks.get(detection.linkedTaskId).catch(() => null);
    if (task) return { ok: true, kind: 'task', task, alreadyExisted: true };
  }
  if (detection.linkedReminderId) {
    const existing = (await services.reminders.list().catch(() => [] as Reminder[])).find(
      (reminder) => reminder.id === detection.linkedReminderId,
    );
    if (existing) return { ok: true, kind: 'reminder', reminder: existing, alreadyExisted: true };
  }

  const dueIso = detection.when?.iso ?? null;

  if (wantsReminder) {
    if (!dueIso) {
      return { ok: false, reason: 'A reminder needs a date. Set one for this suggestion first.' };
    }
    // The same obligation must not become two reminders because it appeared twice.
    const existing = (await services.reminders.list()).find(
      (reminder) =>
        reminder.memoryId === detection.memoryId &&
        reminder.title.trim().toLowerCase() === detection.title.trim().toLowerCase(),
    );
    if (existing) {
      markDetection(detection.id, {
        status: 'approved',
        linkedReminderId: existing.id,
        approvedAt: new Date().toISOString(),
      });
      return { ok: true, kind: 'reminder', reminder: existing, alreadyExisted: true };
    }

    const reminder = await services.reminders.create({
      title: detection.title,
      description: detection.excerpt,
      dueAt: dueAtFor(dueIso, detection.when?.atIso ?? null),
      memoryId: detection.memoryId,
      priority: detection.confidence >= 0.8 ? 'high' : 'medium',
      category: 'followups',
      notes: `From: ${detection.source.label}. You wrote: “${detection.excerpt}”`,
    });
    markDetection(detection.id, {
      status: 'approved',
      linkedReminderId: reminder.id,
      approvedAt: new Date().toISOString(),
    });
    return { ok: true, kind: 'reminder', reminder, alreadyExisted: false };
  }

  const existingTask = (await services.tasks.list()).find(
    (task) => task.detectionId === detection.id,
  );
  if (existingTask) {
    markDetection(detection.id, { status: 'approved', linkedTaskId: existingTask.id });
    return { ok: true, kind: 'task', task: existingTask, alreadyExisted: true };
  }

  const task = await services.tasks.create({
    title: detection.title,
    description: detection.excerpt,
    deadline: dueIso ? dueAtFor(dueIso, detection.when?.atIso ?? null) : undefined,
    priority: detection.confidence >= 0.8 ? 'high' : 'medium',
    category: detection.kind === 'renewal' ? 'dates' : detection.kind === 'follow-up' ? 'followups' : 'work',
  });
  // The evidence link is written straight after creation so an older stored task
  // (created before these fields existed) is still valid.
  const linked = await services.tasks.update(task.id, {
    memoryId: detection.memoryId,
    sourceLabel: detection.source.label,
    evidenceExcerpt: detection.excerpt,
    person: detection.person ?? undefined,
    project: detection.project ?? undefined,
    detectionId: detection.id,
  });
  markDetection(detection.id, {
    status: 'approved',
    linkedTaskId: task.id,
    approvedAt: new Date().toISOString(),
  });
  return { ok: true, kind: 'task', task: linked, alreadyExisted: false };
}

export function dismiss(detectionId: string): CommitmentDetection | null {
  return markDetection(detectionId, { status: 'dismissed', dismissedAt: new Date().toISOString() });
}

export function restore(detectionId: string): CommitmentDetection | null {
  return markDetection(detectionId, { status: 'suggested', dismissedAt: undefined });
}

export function remove(detectionId: string): boolean {
  return deleteDetection(detectionId);
}

/* ------------------------------------------------------------------ */
/* alerts                                                              */
/* ------------------------------------------------------------------ */

export function alertsFor(context: ProactiveContext): ProactiveAlert[] {
  return buildAlerts({
    detections: context.detections,
    tasks: context.tasks,
    reminders: context.reminders,
    docDates: context.docDates,
    now: context.now,
  });
}

export function snoozeAlert(key: string, days = 3): void {
  const until = new Date(Date.now() + days * 86_400_000).toISOString();
  setAlertState(key, { snoozedUntil: until, dismissedAt: null });
}

export function dismissAlert(key: string): void {
  setAlertState(key, { dismissedAt: new Date().toISOString() });
}

export function muteAlertKind(kind: string): ProactiveSettings {
  const settings = getSettings();
  return saveSettings({
    mutedAlertKinds: [...new Set([...settings.mutedAlertKinds, kind])],
  });
}

export function unmuteAlertKind(kind: string): ProactiveSettings {
  const settings = getSettings();
  return saveSettings({ mutedAlertKinds: settings.mutedAlertKinds.filter((entry) => entry !== kind) });
}

export function raiseAlert(key: string): void {
  setAlertState(key, { priority: 'high' });
}

/* ------------------------------------------------------------------ */
/* briefing, dossiers                                                  */
/* ------------------------------------------------------------------ */

export function briefingFor(context: ProactiveContext, userName?: string): DailyBriefing {
  return buildDailyBriefing({
    memories: context.memories,
    tasks: context.tasks,
    reminders: context.reminders,
    detections: context.detections,
    docDates: context.docDates,
    events: context.events,
    now: context.now,
    userName,
  });
}

export async function briefing(now = new Date(), userName?: string): Promise<DailyBriefing> {
  return briefingFor(await loadContext(now), userName);
}

/**
 * Every subject the library knows, for the dossier picker.
 *
 * Two independent sources, merged: the intelligence engine's entities (which
 * need a processing pass) and the people and projects named in detections (which
 * exist the moment a scan runs). Merging means the project and people views are
 * useful on a fresh device, without inventing a subject the notes do not name.
 */
export function subjects(): {
  id: string;
  name: string;
  type: string;
  memories: number;
  detections: number;
  outstanding: number;
}[] {
  const merged = new Map<string, { id: string; name: string; type: string; memories: number; detections: number; outstanding: number }>();

  const add = (label: string, type: string, id: string | null, patch: Partial<{ memories: number; detections: number; outstanding: number }>) => {
    const key = `${type}:${label.trim().toLowerCase()}`;
    const existing = merged.get(key) ?? {
      id: id ?? key,
      name: label.trim(),
      type,
      memories: 0,
      detections: 0,
      outstanding: 0,
    };
    merged.set(key, {
      ...existing,
      memories: existing.memories + (patch.memories ?? 0),
      detections: existing.detections + (patch.detections ?? 0),
      outstanding: existing.outstanding + (patch.outstanding ?? 0),
    });
  };

  for (const entity of loadEntities()) {
    if (!entity.memoryIds.length) continue;
    add(entity.name, entity.type === 'person' ? 'person' : 'project', entity.id, { memories: entity.memoryIds.length });
  }

  const seen = new Set<string>();
  for (const detection of loadDetections()) {
    if (detection.status === 'dismissed') continue;
    const open = detection.status === 'approved' && detection.className !== 'completed-commitment' ? 1 : 0;
    const suggestion = detection.status === 'suggested' ? 1 : 0;
    const pairs: [string | null, string][] = [
      [detection.person, 'person'],
      [detection.project, 'project'],
    ];
    for (const [label, type] of pairs) {
      if (!label) continue;
      const key = `${type}:${label.toLowerCase()}:${detection.memoryId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      add(label, type, null, { detections: 1, outstanding: open + suggestion });
    }
  }

  return [...merged.values()]
    .filter((subject) => subject.memories > 0 || subject.detections > 0)
    .sort((a, b) => b.outstanding - a.outstanding || b.memories - a.memories || a.name.localeCompare(b.name));
}

export function dossierFor(context: ProactiveContext, label: string, kind: 'project' | 'person'): Dossier {
  const entity = loadEntities().find(
    (entry) => entry.name.toLowerCase() === label.toLowerCase() && (kind === 'person' ? entry.type === 'person' : entry.type !== 'person'),
  );
  return buildDossier({
    label,
    kind,
    entityId: entity?.id ?? null,
    records: context.corpus,
    detections: context.detections,
    tasks: context.tasks,
    memories: context.memories,
    documents: context.documents.map((document) => ({
      id: document.id,
      title: document.title || document.fileName,
      memoryId: document.memoryId,
      textAvailable: document.textAvailable,
    })),
  });
}

/** Later notes that may show a task was finished — for the user to confirm. */
export function completionEvidence(
  task: Task,
  context: ProactiveContext,
): ReturnType<typeof completionCandidates> {
  return completionCandidates(task, context.corpus);
}

/* ------------------------------------------------------------------ */
/* lifecycle                                                           */
/* ------------------------------------------------------------------ */

/** Called when a memory is deleted: its suggestions and alerts go with it. */
export function purgeForMemory(memoryId: string): { detections: number; alerts: number } {
  return purgeMemory(memoryId);
}

/** Delete every detection and its alert ledger, tombstoning each one. */
export function forgetAll(): number {
  return deleteAllDetections();
}

/** Full reset, for a wiped device or a QA run starting over. */
export function resetAll(): void {
  clearAll();
}

export {
  getSettings,
  saveSettings as updateSettings,
  getScan,
  loadDetections,
  loadAlertStates,
  findDetection,
};

export {
  briefingAlarmState,
  deliverAlertNotifications,
  nextBriefingAt,
  syncBriefingAlarm,
  BRIEFING_ALARM_ID,
  BRIEFING_ROUTE,
} from './briefingAlarm';

export type {
  CommitmentDetection,
  ProactiveAlert,
  DailyBriefing,
  Dossier,
  DocDate,
  ProactiveSettings,
  ScanRecord,
};
