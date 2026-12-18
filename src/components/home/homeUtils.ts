/**
 * Pure derivations behind the Home screen.
 *
 * Everything here reads ONLY the domain records the app already holds
 * (memories, reminders, integration statuses). No data is invented: if the
 * user has no records, these helpers return empty results and the UI shows an
 * honest empty state.
 */

import type { Memory, MemoryType, Reminder, SourceState, Task } from '../../types';

/* ---------------- clock & greeting ---------------- */

export function greetingWord(date: Date): string {
  const h = date.getHours();
  if (h < 5) return 'Still up';
  if (h < 12) return 'Good morning';
  if (h < 17) return 'Good afternoon';
  if (h < 22) return 'Good evening';
  return 'Good night';
}

export function capitalizeFirst(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

export function formatDateLine(date: Date): string {
  return date.toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
}

export function formatClock(date: Date): string {
  return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/* ---------------- date maths ---------------- */

const DAY_MS = 86_400_000;

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function daysUntil(iso: string, from = new Date()): number {
  return Math.round((startOfDay(new Date(iso)) - startOfDay(from)) / DAY_MS);
}

/** "Today", "Tomorrow", "in 5 days", "2 days ago". */
export function relativeDay(iso: string, from = new Date()): string {
  const diff = daysUntil(iso, from);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  if (diff > 1) return `in ${diff} days`;
  return `${Math.abs(diff)} days ago`;
}

export function shortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/* ---------------- overview ---------------- */

export interface Overview {
  memories: number;
  documents: number;
  photos: number;
  importantDates: number;
  sourcesConnected: number;
  sourcesTotal: number;
  demoMemories: number;
}

export function computeOverview(memories: Memory[], sources: SourceState[] = []): Overview {
  return {
    memories: memories.length,
    documents: memories.filter((m) => Boolean(m.documentName || m.documentUrl)).length,
    photos: memories.filter((m) => m.type === 'photo' || Boolean(m.imageUrl)).length,
    importantDates: memories.filter((m) => Boolean(m.importantDate)).length,
    sourcesConnected: sources.filter((s) => s.status === 'connected').length,
    sourcesTotal: sources.length,
    demoMemories: memories.filter((m) => m.isDemo).length,
  };
}

/* ---------------- recently remembered ---------------- */

export type MemoryFilter = 'all' | MemoryType | 'important' | 'documents';

export const MEMORY_FILTERS: { id: MemoryFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'note', label: 'Notes' },
  { id: 'photo', label: 'Photos' },
  { id: 'voice', label: 'Voice' },
  { id: 'link', label: 'Links' },
  { id: 'event', label: 'Events' },
  { id: 'documents', label: 'Documents' },
  { id: 'important', label: 'Important' },
];

export function filterMemories(memories: Memory[], filter: MemoryFilter): Memory[] {
  switch (filter) {
    case 'all':
      return memories;
    case 'documents':
      return memories.filter((m) => Boolean(m.documentName || m.documentUrl));
    case 'important':
      return memories.filter((m) => Boolean(m.importantDate));
    default:
      return memories.filter((m) => m.type === filter);
  }
}

/** Newest first — the list is already sorted pinned-first by the service. */
export function recentlyRemembered(memories: Memory[], limit = 3): Memory[] {
  return [...memories]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

/** How a record came into the app — never overstated. */
export function memorySource(memory: Memory): string {
  if (memory.isDemo) return 'Sample data';
  return 'Added by you';
}

export function memoryTypeLabel(type: MemoryType): string {
  return type.charAt(0).toUpperCase() + type.slice(1);
}

/* ---------------- reminders ---------------- */

export function activeReminders(reminders: Reminder[]): Reminder[] {
  return reminders.filter((r) => r.status !== 'completed');
}

export function dueToday(reminders: Reminder[], from = new Date()): Reminder[] {
  return activeReminders(reminders)
    .filter((r) => daysUntil(r.dueAt, from) === 0)
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
}

/**
 * Overdue is decided by the clock, not the calendar: a reminder due at 7:30 AM
 * is overdue at 8 AM the same day.
 */
export function overdueReminders(reminders: Reminder[], from = new Date()): Reminder[] {
  return activeReminders(reminders)
    .filter((r) => new Date(r.dueAt).getTime() < from.getTime())
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
}

export function upcomingReminders(reminders: Reminder[], limit = 3, from = new Date()): Reminder[] {
  return activeReminders(reminders)
    .filter((r) => daysUntil(r.dueAt, from) > 0)
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
    .slice(0, limit);
}

/**
 * Pending tasks = real tasks that are still open and whose deadline is today or
 * already past. These are the rows the user can tick off straight from Home.
 */
export function pendingTasks(tasks: Task[], from = new Date()): Task[] {
  const endOfToday = startOfDay(from) + DAY_MS;
  return tasks
    .filter(
      (t) =>
        t.status !== 'completed' &&
        Boolean(t.deadline) &&
        new Date(t.deadline!).getTime() < endOfToday,
    )
    .sort((a, b) => (a.deadline ?? '').localeCompare(b.deadline ?? ''));
}

/**
 * Reminders that are already due or due today (overdue first). A reminder whose
 * time has passed is in here — never in the upcoming list.
 */
export function dueReminders(reminders: Reminder[], from = new Date()): Reminder[] {
  return activeReminders(reminders)
    .filter((r) => new Date(r.dueAt).getTime() < startOfDay(from) + DAY_MS)
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt));
}

/* ---------------- important dates ---------------- */

export type ImportantKind = 'deadline' | 'warranty' | 'date' | 'renewal';

export interface ImportantItem {
  memory: Memory;
  date: string;
  label: string;
  kind: ImportantKind;
  daysAway: number;
}

function kindFromLabel(label: string, tags: string[]): ImportantKind {
  const haystack = `${label} ${tags.join(' ')}`.toLowerCase();
  if (haystack.includes('warrant')) return 'warranty';
  if (haystack.includes('renew')) return 'renewal';
  if (haystack.includes('due') || haystack.includes('deadline')) return 'deadline';
  return 'date';
}

/** Important dates that are still ahead of us (or today), soonest first. */
export function importantItems(memories: Memory[], withinDays = 120, from = new Date()): ImportantItem[] {
  return memories
    .filter((m) => Boolean(m.importantDate))
    .map((m) => {
      const date = m.importantDate as string;
      const label = m.importantDateLabel ?? 'Important date';
      return {
        memory: m,
        date,
        label,
        kind: kindFromLabel(label, m.tags),
        daysAway: daysUntil(date, from),
      };
    })
    .filter((item) => item.daysAway >= 0 && item.daysAway <= withinDays)
    .sort((a, b) => a.daysAway - b.daysAway);
}

export function warranties(items: ImportantItem[]): ImportantItem[] {
  return items.filter((i) => i.kind === 'warranty');
}

export function deadlines(items: ImportantItem[]): ImportantItem[] {
  return items.filter((i) => i.kind === 'deadline' || i.kind === 'renewal');
}

/** Important dates inside the next week — "needs attention" material. */
export function attentionItems(items: ImportantItem[], withinDays = 7): ImportantItem[] {
  return items.filter((i) => i.daysAway <= withinDays);
}

/* ---------------- briefing & assistant voice ---------------- */

export interface Briefing {
  /** Reminders whose time is today (kept name for the existing rows). */
  tasksToday: Reminder[];
  /** Real tasks whose deadline is today and that are still open. */
  dueTodayTasks: Task[];
  /** Tasks whose deadline has passed and that are still open. */
  overdueTasks: Task[];
  upcoming: Reminder[];
  /** The next reminder in the future, if any. */
  nextReminder: Reminder | null;
  addedThisWeek: Memory[];
  attention: ImportantItem[];
  overdue: Reminder[];
  isEmpty: boolean;
}

/** Open tasks with a deadline today, soonest first. */
export function tasksDueToday(tasks: Task[], from = new Date()): Task[] {
  return tasks
    .filter((t) => t.status !== 'completed' && t.deadline && daysUntil(t.deadline, from) === 0)
    .sort((a, b) => (a.deadline ?? '').localeCompare(b.deadline ?? ''));
}

/** Open tasks whose deadline has already passed. */
export function overdueTasks(tasks: Task[], from = new Date()): Task[] {
  return tasks
    .filter(
      (t) => t.status !== 'completed' && t.deadline && new Date(t.deadline).getTime() < from.getTime(),
    )
    .sort((a, b) => (a.deadline ?? '').localeCompare(b.deadline ?? ''));
}

export function buildBriefing(
  memories: Memory[],
  reminders: Reminder[],
  tasks: Task[] = [],
  from = new Date(),
): Briefing {
  const tasksToday = dueToday(reminders, from);
  const upcoming = upcomingReminders(reminders, 3, from);
  const dueTodayTasks = tasksDueToday(tasks, from);
  const openOverdueTasks = overdueTasks(tasks, from);
  const weekAgo = startOfDay(from) - 6 * DAY_MS;
  const addedThisWeek = [...memories]
    .filter((m) => new Date(m.createdAt).getTime() >= weekAgo)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 3);
  const attention = attentionItems(importantItems(memories, 120, from));
  const overdue = overdueReminders(reminders, from);

  return {
    tasksToday,
    dueTodayTasks,
    overdueTasks: openOverdueTasks,
    upcoming,
    nextReminder: upcoming[0] ?? null,
    addedThisWeek,
    attention,
    overdue,
    isEmpty:
      tasksToday.length === 0 &&
      dueTodayTasks.length === 0 &&
      openOverdueTasks.length === 0 &&
      upcoming.length === 0 &&
      addedThisWeek.length === 0 &&
      attention.length === 0 &&
      overdue.length === 0,
  };
}

/**
 * One calm sentence from the assistant. It only ever describes what is
 * actually in the local data — it never guesses or invents.
 */
export function assistantLine(briefing: Briefing, totalMemories: number): string {
  const { tasksToday, overdue, attention, addedThisWeek, overdueTasks: lateTasks, dueTodayTasks } =
    briefing;

  if (
    totalMemories === 0 &&
    tasksToday.length === 0 &&
    overdue.length === 0 &&
    lateTasks.length === 0 &&
    dueTodayTasks.length === 0
  ) {
    return "Your memory is empty for now. Save something and I'll keep track of it for you.";
  }
  if (lateTasks.length > 0) {
    return `${lateTasks.length} task${lateTasks.length > 1 ? 's have' : ' has'} slipped past the deadline — ${lateTasks[0].title.toLowerCase()} first?`;
  }
  if (overdue.length > 0) {
    return `${overdue.length} thing${overdue.length > 1 ? 's' : ''} slipped past — want to catch up on ${overdue[0].title.toLowerCase()}?`;
  }
  if (dueTodayTasks.length > 0) {
    return `${dueTodayTasks.length} task${dueTodayTasks.length > 1 ? 's' : ''} due today — ${dueTodayTasks[0].title.toLowerCase()} first.`;
  }
  if (tasksToday.length > 0) {
    return `${tasksToday.length} reminder${tasksToday.length > 1 ? 's' : ''} for today. The rest can wait — I'll hold onto it.`;
  }
  if (attention.length > 0) {
    return `${attention[0].memory.title} needs attention ${attention[0].daysAway === 0 ? 'today' : relativeDay(attention[0].date).toLowerCase()}.`;
  }
  if (addedThisWeek.length > 0) {
    return `Nothing due today. You saved ${addedThisWeek.length} thing${addedThisWeek.length > 1 ? 's' : ''} this week — ask me about any of it.`;
  }
  return 'Everything is quiet. Ask me anything you have saved, or add something new.';
}
