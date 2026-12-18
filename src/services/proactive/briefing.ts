/**
 * The daily briefing.
 *
 * Three sections, and every row is a fact with a source attached:
 *
 *   **Today**    — what is on the calendar, what is due, what has slipped.
 *   **Remember** — commitments and document dates that are coming up.
 *   **Recently** — what was saved lately, and what was noticed in it.
 *
 * The rule that governs this file: *an empty briefing is a correct briefing*.
 * If nothing is saved, or nothing is due, the screen says so in one sentence and
 * shows no rows. There is no filler, no encouragement copy pretending to be
 * content, and no sample data.
 *
 * A briefing is built from data the caller has already loaded. It never triggers
 * a scan, never runs while the vault is locked, and never reaches the network.
 */

import type { Memory, Reminder, Task } from '../../types';
import type { CommitmentDetection } from './detect';
import type { DocDate } from './docDates';
import { docDateNoun, isDeadline } from './docDates';
import { getSettings, loadAlertStates, type ProactiveSettings } from './store';

export type BriefingSectionId = 'today' | 'remember' | 'recently';

export type BriefingItemKind =
  | 'calendar-event'
  | 'reminder'
  | 'task'
  | 'commitment'
  | 'document-date'
  | 'memory'
  | 'follow-up';

export interface BriefingEvidence {
  label: string;
  excerpt: string | null;
  memoryId: string | null;
  documentId: string | null;
}

export interface BriefingItem {
  id: string;
  section: BriefingSectionId;
  kind: BriefingItemKind;
  title: string;
  detail: string;
  /** `HH:MM` when a time is known, otherwise null (a whole-day item). */
  timeLabel: string | null;
  atIso: string | null;
  evidence: BriefingEvidence | null;
  refs: {
    memoryId?: string;
    documentId?: string;
    taskId?: string;
    reminderId?: string;
    detectionId?: string;
    eventId?: string;
  };
  priority: 'high' | 'normal' | 'low';
  /** Kept so the UI can say "suggested" rather than implying it is confirmed. */
  status?: string;
}

export interface BriefingSection {
  id: BriefingSectionId;
  title: string;
  subtitle: string;
  items: BriefingItem[];
}

export interface BriefingEvent {
  id: string;
  title: string;
  startIso: string;
  allDay: boolean;
  location?: string;
  calendarName?: string;
}

export interface DailyBriefing {
  generatedAt: string;
  /** The line under the greeting. Describes the day, never invents one. */
  headline: string;
  sections: BriefingSection[];
  counts: { today: number; remember: number; recently: number; total: number };
  isEmpty: boolean;
  /** Why it is empty, in the user's words rather than "no data". */
  emptyReason: string;
  /** How many distinct records stand behind the briefing. */
  sourceCount: number;
  /** True when the user switched the briefing off. */
  disabled: boolean;
}

export interface BuildBriefingInput {
  memories: Memory[];
  tasks: Task[];
  reminders: Reminder[];
  detections: CommitmentDetection[];
  docDates: DocDate[];
  events?: BriefingEvent[];
  now?: Date;
  settings?: ProactiveSettings;
  /** The user's name, for the greeting line. */
  userName?: string;
}

const DAY_MS = 86_400_000;

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function dayNumber(iso: string | null, now: Date): number | null {
  if (!iso) return null;
  const date = new Date(`${iso.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  return Math.round((date.getTime() - startOfDay(now).getTime()) / DAY_MS);
}

function timeLabel(of: Date): string {
  return of.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: true });
}

function dayWords(days: number | null): string {
  if (days === null) return 'sometime';
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  if (days > 1) return `in ${days} days`;
  return `${Math.abs(days)} days ago`;
}

function greetingFor(now: Date): string {
  const hour = now.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

function isOpenTask(task: Task): boolean {
  return task.status === 'pending' || task.status === 'in_progress';
}

/**
 * Build the briefing.
 *
 * `today` rows come first within a section — a meeting at 10:30 should be the
 * first thing read, not a memory saved at 16:00 yesterday.
 */
export function buildDailyBriefing(input: BuildBriefingInput): DailyBriefing {
  const now = input.now ?? new Date();
  const settings = input.settings ?? getSettings();
  const excluded = new Set(settings.excludedSourceIds);
  const generatedAt = now.toISOString();

  if (!settings.enabled || !settings.briefingEnabled) {
    return {
      generatedAt,
      headline: 'The daily briefing is switched off.',
      sections: [],
      counts: { today: 0, remember: 0, recently: 0, total: 0 },
      isEmpty: true,
      emptyReason: 'You turned the briefing off in settings. Everything is still saved — this is a preference, not a failure.',
      sourceCount: 0,
      disabled: true,
    };
  }

  const today: BriefingItem[] = [];
  const remember: BriefingItem[] = [];
  const recently: BriefingItem[] = [];

  /* ---------------- Today: calendar ---------------- */

  for (const event of input.events ?? []) {
    const days = dayNumber(event.startIso, now);
    if (days !== 0) continue;
    const start = new Date(event.startIso);
    today.push({
      id: `event:${event.id}`,
      section: 'today',
      kind: 'calendar-event',
      title: event.title || 'Untitled event',
      detail: [event.calendarName, event.location].filter(Boolean).join(' · ') || 'From your calendar',
      timeLabel: event.allDay ? null : timeLabel(start),
      atIso: event.startIso,
      evidence: null,
      refs: { eventId: event.id },
      priority: 'normal',
      status: 'confirmed',
    });
  }

  /* ---------------- Today: reminders ---------------- */

  for (const reminder of input.reminders) {
    if (reminder.isDemo || reminder.status === 'completed') continue;
    if (reminder.memoryId && excluded.has(reminder.memoryId)) continue;
    const days = dayNumber(reminder.dueAt, now);
    if (days === null) continue;
    if (days > 0) continue;
    const overdue = days < 0;
    today.push({
      id: `reminder:${reminder.id}`,
      section: 'today',
      kind: 'reminder',
      title: reminder.title,
      detail: overdue ? `Reminder was due ${dayWords(days)}` : 'Reminder due today',
      timeLabel: timeLabel(new Date(reminder.dueAt)),
      atIso: reminder.dueAt,
      evidence: reminder.memoryId
        ? { label: 'Saved note', excerpt: null, memoryId: reminder.memoryId, documentId: null }
        : null,
      refs: { reminderId: reminder.id, memoryId: reminder.memoryId },
      priority: overdue ? 'high' : 'normal',
      status: 'confirmed',
    });
  }

  /* ---------------- Today: tasks ---------------- */

  for (const task of input.tasks) {
    if (task.isDemo || !isOpenTask(task)) continue;
    if (task.memoryId && excluded.has(task.memoryId)) continue;
    const days = dayNumber(task.deadline ?? null, now);
    if (days === null || days > 0) continue;
    today.push({
      id: `task:${task.id}`,
      section: 'today',
      kind: 'task',
      title: task.title,
      detail: days < 0 ? `Deadline passed ${dayWords(days)}` : 'Due today',
      timeLabel: null,
      atIso: task.deadline ?? null,
      evidence: task.memoryId
        ? { label: task.sourceLabel ?? 'Saved note', excerpt: task.evidenceExcerpt ?? null, memoryId: task.memoryId, documentId: null }
        : null,
      refs: { taskId: task.id, memoryId: task.memoryId },
      priority: days < 0 ? 'high' : 'normal',
      status: 'confirmed',
    });
  }

  /* ---------------- Remember: commitments ---------------- */

  for (const detection of input.detections) {
    if (detection.status === 'dismissed') continue;
    if (detection.className === 'completed-commitment') continue;
    if (detection.source.memoryId && excluded.has(detection.source.memoryId)) continue;
    const days = dayNumber(detection.when?.iso ?? null, now);
    const isDated = days !== null;
    const inWindow = !isDated || (days >= -7 && days <= 14);
    if (!inWindow) continue;
    // Already visible under Today as a task? Then do not repeat it here.
    if (detection.linkedTaskId) continue;

    const suggestion = detection.status === 'suggested';
    const intention = detection.className === 'general-intention';
    remember.push({
      id: `commitment:${detection.id}`,
      section: 'remember',
      kind: detection.kind === 'follow-up' || detection.kind === 'waiting-on' ? 'follow-up' : 'commitment',
      title: detection.title,
      detail: [
        isDated ? `Due ${dayWords(days)}` : 'No date in the record',
        // An intention is never a task and never schedulable, so it does not get
        // the "suggested" wording that implies an approval prompt.
        intention
          ? 'An intention — kept for reference, never scheduled'
          : suggestion
            ? 'Suggested — not a task yet'
            : 'You approved this',
        detection.person ? `with ${detection.person}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
      timeLabel: null,
      atIso: detection.when?.atIso ?? detection.when?.iso ?? null,
      evidence: {
        label: detection.source.label,
        excerpt: detection.excerpt,
        memoryId: detection.source.memoryId,
        documentId: detection.source.documentId,
      },
      refs: {
        detectionId: detection.id,
        memoryId: detection.source.memoryId ?? undefined,
        documentId: detection.source.documentId ?? undefined,
        taskId: detection.linkedTaskId,
      },
      priority: isDated && days !== null && days <= 2 ? 'high' : 'normal',
      // An intention is neither confirmed work nor a suggested task: it is a
      // note the user asked to keep, so it gets its own label.
      status: intention ? 'noted' : detection.status,
    });
  }

  /* ---------------- Remember: document dates ---------------- */

  for (const date of input.docDates) {
    if (!isDeadline(date)) continue;
    if (date.memoryId && excluded.has(date.memoryId)) continue;
    if (date.daysAway === null || date.daysAway < -7 || date.daysAway > 45) continue;
    remember.push({
      id: `docdate:${date.documentId}:${date.kind}:${date.iso}`,
      section: 'remember',
      kind: 'document-date',
      title: `${date.documentTitle} — ${docDateNoun(date.kind)}`,
      detail: `${date.label} (${date.iso}) · ${dayWords(date.daysAway)} · read from the document`,
      timeLabel: null,
      atIso: `${date.iso}T00:00:00`,
      evidence: { label: date.fileName, excerpt: date.evidence, memoryId: date.memoryId, documentId: date.documentId },
      refs: { documentId: date.documentId, memoryId: date.memoryId ?? undefined },
      priority: date.daysAway <= 7 ? 'high' : 'normal',
      status: 'extracted',
    });
  }

  /* ---------------- Recently ---------------- */

  const weekAgo = now.getTime() - 7 * DAY_MS;
  const recentMemories = input.memories
    .filter((memory) => !memory.isDemo && new Date(memory.createdAt).getTime() >= weekAgo)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 3);

  for (const memory of recentMemories) {
    recently.push({
      id: `memory:${memory.id}`,
      section: 'recently',
      kind: 'memory',
      title: memory.title || '(untitled)',
      detail: `Saved ${dayWords(dayNumber(memory.createdAt, now))}`,
      timeLabel: null,
      atIso: memory.createdAt,
      evidence: { label: memory.title || 'Saved note', excerpt: null, memoryId: memory.id, documentId: null },
      refs: { memoryId: memory.id },
      priority: 'low',
      status: 'confirmed',
    });
  }

  // Commitments noticed in the last week that are still undated and unapproved.
  const noticedRecently = input.detections
    .filter(
      (detection) =>
        detection.status === 'suggested' &&
        !detection.linkedTaskId &&
        !detection.when?.iso &&
        new Date(detection.createdAt).getTime() >= weekAgo,
    )
    .slice(0, 2);

  for (const detection of noticedRecently) {
    recently.push({
      id: `noticed:${detection.id}`,
      section: 'recently',
      kind: 'commitment',
      title: `Noticed in “${detection.source.label}”`,
      detail: detection.excerpt.length > 100 ? `${detection.excerpt.slice(0, 97)}…` : detection.excerpt,
      timeLabel: null,
      atIso: detection.createdAt,
      evidence: {
        label: detection.source.label,
        excerpt: detection.excerpt,
        memoryId: detection.source.memoryId,
        documentId: detection.source.documentId,
      },
      refs: {
        detectionId: detection.id,
        memoryId: detection.source.memoryId ?? undefined,
        documentId: detection.source.documentId ?? undefined,
      },
      priority: 'low',
      status: 'suggested',
    });
  }

  /* ---------------- assemble ---------------- */

  const byTime = (a: BriefingItem, b: BriefingItem): number => {
    if (a.timeLabel && b.timeLabel) return a.timeLabel.localeCompare(b.timeLabel);
    if (a.timeLabel) return -1;
    if (b.timeLabel) return 1;
    return (a.atIso ?? '').localeCompare(b.atIso ?? '');
  };

  const allSections: BriefingSection[] = [
    { id: 'today', title: 'Today', subtitle: 'What is on and what is due', items: today.sort(byTime) },
    { id: 'remember', title: 'Remember', subtitle: 'Commitments and dates worth watching', items: remember.sort(byTime) },
    { id: 'recently', title: 'Recently', subtitle: 'What you saved, and what was noticed', items: recently.sort(byTime) },
  ];
  const sections = allSections.filter((section) => settings.briefingSections.includes(section.id));

  const counts = {
    today: today.length,
    remember: remember.length,
    recently: recently.length,
    total: today.length + remember.length + recently.length,
  };

  const dismissed = new Set(
    loadAlertStates()
      .filter((row) => row.dismissedAt)
      .map((row) => row.key),
  );
  void dismissed; // dismissals are applied to alerts; the briefing always shows records

  const sourceCount = new Set(
    sections
      .flatMap((section) => section.items)
      .map((item) => item.refs.memoryId ?? item.refs.documentId ?? item.refs.taskId ?? item.refs.reminderId ?? item.refs.eventId)
      .filter(Boolean),
  ).size;

  const nothingSaved =
    input.memories.filter((memory) => !memory.isDemo).length === 0 &&
    input.tasks.length === 0 &&
    input.reminders.length === 0 &&
    (input.events ?? []).length === 0;

  const emptyReason = nothingSaved
    ? 'Nothing is saved yet. Add a note, a reminder or a document and this page will fill itself in.'
    : counts.total === 0
      ? 'Nothing is due today and nothing new was noticed. Your saved records are still there — this is a quiet day, not a missing one.'
      : '';

  return {
    generatedAt,
    headline:
      counts.total === 0
        ? `${greetingFor(now)}. Nothing urgent is waiting today.`
        : `${greetingFor(now)}. Here is what needs your attention today.`,
    sections,
    counts,
    isEmpty: counts.total === 0,
    emptyReason,
    sourceCount,
    disabled: false,
  };
}

/** Compact one-liner for a notification body. */
export function briefingSummary(briefing: DailyBriefing): { title: string; body: string } {
  if (briefing.isEmpty) {
    return { title: 'Your LMRU briefing', body: 'Nothing needs your attention today.' };
  }
  const parts = briefing.sections
    .filter((section) => section.items.length > 0)
    .map((section) => `${section.items.length} ${section.title.toLowerCase()}`);
  return {
    title: 'Your LMRU briefing',
    body: `${briefing.counts.total} item${briefing.counts.total === 1 ? '' : 's'}: ${parts.join(', ')}.`,
  };
}
