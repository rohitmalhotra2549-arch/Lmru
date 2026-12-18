/**
 * Reminder presentation logic: priorities, categories, repeat labels, the
 * derived state of a reminder and the search/filter/sort pipeline used by the
 * Reminders screen and the Home briefing.
 *
 * Pure functions over the arrays the app already holds — no storage, no
 * providers. Overdue is always decided by the clock.
 */

import type { Reminder, ReminderCategory, ReminderFrequency, ReminderPriority } from '../types';

const DAY_MS = 86_400_000;

/* ---------------- priorities ---------------- */

export interface PriorityMeta {
  id: ReminderPriority;
  label: string;
  /** 0 = calm, 3 = urgent. Used for sorting and colour only. */
  rank: number;
  accent: string;
  tint: string;
}

export const PRIORITIES: PriorityMeta[] = [
  { id: 'low', label: 'Low', rank: 0, accent: '#94a3b8', tint: 'rgba(148, 163, 184, 0.14)' },
  { id: 'medium', label: 'Medium', rank: 1, accent: '#60a5fa', tint: 'rgba(96, 165, 250, 0.14)' },
  { id: 'high', label: 'High', rank: 2, accent: '#fbbf24', tint: 'rgba(251, 191, 36, 0.14)' },
  { id: 'urgent', label: 'Urgent', rank: 3, accent: '#f87171', tint: 'rgba(248, 113, 113, 0.16)' },
];

const PRIORITY_BY_ID = Object.fromEntries(PRIORITIES.map((p) => [p.id, p])) as Record<
  string,
  PriorityMeta
>;

export function priorityMeta(id: ReminderPriority | undefined): PriorityMeta {
  return PRIORITY_BY_ID[id ?? 'medium'] ?? PRIORITY_BY_ID.medium;
}

export function priorityOf(reminder: Pick<Reminder, 'priority'>): ReminderPriority {
  return reminder.priority ?? 'medium';
}

export function isHighPriority(reminder: Pick<Reminder, 'priority'>): boolean {
  const rank = priorityMeta(reminder.priority).rank;
  return rank >= 2;
}

/* ---------------- categories ---------------- */

export const REMINDER_CATEGORIES: { id: ReminderCategory; label: string; emoji: string; accent: string }[] = [
  { id: 'personal', label: 'Personal', emoji: '🏡', accent: '#60a5fa' },
  { id: 'work', label: 'Work', emoji: '💼', accent: '#2dd4bf' },
  { id: 'bills', label: 'Bills & payments', emoji: '🧾', accent: '#fbbf24' },
  { id: 'health', label: 'Health appointments', emoji: '🩺', accent: '#c084fc' },
  { id: 'travel', label: 'Travel', emoji: '✈️', accent: '#38bdf8' },
  { id: 'shopping', label: 'Shopping', emoji: '🛍️', accent: '#fb7185' },
  { id: 'followups', label: 'Follow-ups', emoji: '📞', accent: '#a78bfa' },
  { id: 'dates', label: 'Important dates', emoji: '🎂', accent: '#f472b6' },
  { id: 'other', label: 'Other', emoji: '✨', accent: '#94a3b8' },
];

const CATEGORY_BY_ID = Object.fromEntries(REMINDER_CATEGORIES.map((c) => [c.id, c]));

export function categoryMeta(id: ReminderCategory | undefined) {
  return CATEGORY_BY_ID[id ?? 'other'] ?? CATEGORY_BY_ID.other;
}

export function categoryOf(reminder: Pick<Reminder, 'category'>): ReminderCategory {
  return reminder.category ?? 'other';
}

/* ---------------- repeat ---------------- */

export const REPEAT_OPTIONS: { id: ReminderFrequency; label: string }[] = [
  { id: 'once', label: 'Never' },
  { id: 'daily', label: 'Daily' },
  { id: 'weekly', label: 'Weekly' },
  { id: 'monthly', label: 'Monthly' },
  { id: 'yearly', label: 'Yearly' },
  { id: 'custom', label: 'Custom' },
];

/** "Never repeats", "Repeats every 3 days" — what is actually stored. */
export function repeatLabel(reminder: Pick<Reminder, 'frequency' | 'repeatEveryDays'>): string {
  switch (reminder.frequency) {
    case 'daily':
      return 'Repeats daily';
    case 'weekly':
      return 'Repeats weekly';
    case 'monthly':
      return 'Repeats monthly';
    case 'yearly':
      return 'Repeats yearly';
    case 'custom': {
      const n = Math.max(1, reminder.repeatEveryDays ?? 1);
      return `Repeats every ${n} ${n === 1 ? 'day' : 'days'}`;
    }
    default:
      return 'Never repeats';
  }
}

export function isRepeating(reminder: Pick<Reminder, 'frequency'>): boolean {
  return reminder.frequency !== 'once';
}

/* ---------------- state ---------------- */

export type ReminderState = 'completed' | 'overdue' | 'today' | 'tomorrow' | 'upcoming';

export function startOfDay(value: string | number | Date): number {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return Number.NaN;
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** A stored date is only usable if it parses. Unreadable dates are repaired at
 *  boot by the schema migration; this guard keeps a stray one from rendering as
 *  "in NaNd". */
export function isUsableDate(value: string | number | Date | null | undefined): boolean {
  if (value === null || value === undefined || value === '') return false;
  return !Number.isNaN(new Date(value).getTime());
}

/**
 * A reminder's state right now. Anything whose time has passed is overdue —
 * never "today" or "upcoming" — and completing it is the only way out.
 */
export function reminderState(reminder: Reminder, now = new Date()): ReminderState {
  if (reminder.status === 'completed') return 'completed';
  const due = new Date(reminder.dueAt).getTime();
  // An unreadable due date counts as overdue: it needs the user's attention,
  // and calling it "upcoming" would be a claim the app cannot support.
  if (Number.isNaN(due)) return 'overdue';
  if (due < now.getTime()) return 'overdue';
  const diffDays = Math.round((startOfDay(reminder.dueAt) - startOfDay(now)) / DAY_MS);
  if (diffDays === 0) return 'today';
  if (diffDays === 1) return 'tomorrow';
  return 'upcoming';
}

export const STATE_LABEL: Record<ReminderState, string> = {
  completed: 'Completed',
  overdue: 'Overdue',
  today: 'Today',
  tomorrow: 'Tomorrow',
  upcoming: 'Upcoming',
};

/* ---------------- sections ---------------- */

export interface ReminderSection {
  id: 'overdue' | 'today' | 'tomorrow' | 'upcoming' | 'completed';
  label: string;
  hint?: string;
  items: Reminder[];
}

function byDueAsc(a: Reminder, b: Reminder): number {
  return a.dueAt.localeCompare(b.dueAt);
}

function byPriorityThenDue(a: Reminder, b: Reminder): number {
  const diff = priorityMeta(priorityOf(b)).rank - priorityMeta(priorityOf(a)).rank;
  return diff !== 0 ? diff : byDueAsc(a, b);
}

/**
 * The five sections of the Reminders screen. Counts are the array lengths, so
 * they can never drift from the rows actually rendered.
 */
export function reminderSections(
  reminders: Reminder[],
  now = new Date(),
  sort: 'date' | 'priority' = 'date',
): ReminderSection[] {
  const pick = sort === 'priority' ? byPriorityThenDue : byDueAsc;
  const buckets: Record<ReminderState, Reminder[]> = {
    overdue: [],
    today: [],
    tomorrow: [],
    upcoming: [],
    completed: [],
  };

  for (const reminder of reminders) {
    buckets[reminderState(reminder, now)].push(reminder);
  }

  const completed = [...buckets.completed].sort((a, b) =>
    (b.completedAt ?? b.dueAt).localeCompare(a.completedAt ?? a.dueAt),
  );

  return [
    {
      id: 'overdue',
      label: 'Overdue',
      hint: 'Past their time and still open.',
      items: [...buckets.overdue].sort(pick),
    },
    { id: 'today', label: 'Today', items: [...buckets.today].sort(pick) },
    { id: 'tomorrow', label: 'Tomorrow', items: [...buckets.tomorrow].sort(pick) },
    { id: 'upcoming', label: 'Upcoming', items: [...buckets.upcoming].sort(pick) },
    {
      id: 'completed',
      label: 'Completed',
      hint: 'Ticked off — kept for your history.',
      items: completed,
    },
  ];
}

export function reminderCounts(reminders: Reminder[], now = new Date()) {
  const sections = reminderSections(reminders, now);
  const get = (id: ReminderSection['id']) => sections.find((s) => s.id === id)?.items.length ?? 0;
  return {
    overdue: get('overdue'),
    today: get('today'),
    tomorrow: get('tomorrow'),
    upcoming: get('upcoming'),
    completed: get('completed'),
    open: reminders.filter((r) => r.status !== 'completed').length,
    total: reminders.length,
  };
}

/* ---------------- search / filter / sort ---------------- */

export type ReminderFilter = 'all' | 'today' | 'upcoming' | 'overdue' | 'completed' | 'high';

export const REMINDER_FILTERS: { id: ReminderFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'today', label: 'Today' },
  { id: 'upcoming', label: 'Upcoming' },
  { id: 'overdue', label: 'Overdue' },
  { id: 'completed', label: 'Completed' },
  { id: 'high', label: 'High priority' },
];

export type ReminderSort = 'date' | 'priority';

export function matchesReminderQuery(reminder: Reminder, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    reminder.title,
    reminder.description ?? '',
    reminder.notes ?? '',
    categoryMeta(reminder.category).label,
    priorityMeta(reminder.priority).label,
  ]
    .join(' ')
    .toLowerCase();
  return q.split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
}

export function filterReminders(
  reminders: Reminder[],
  filter: ReminderFilter,
  query: string,
  now = new Date(),
): Reminder[] {
  return reminders.filter((reminder) => {
    if (!matchesReminderQuery(reminder, query)) return false;
    const state = reminderState(reminder, now);
    switch (filter) {
      case 'today':
        return state === 'today';
      case 'upcoming':
        return state === 'upcoming' || state === 'tomorrow';
      case 'overdue':
        return state === 'overdue';
      case 'completed':
        return state === 'completed';
      case 'high':
        return isHighPriority(reminder) && state !== 'completed';
      default:
        return true;
    }
  });
}

/** "in 3 days", "2 hours ago" — used on cards and the briefing. */
export function dueDistanceLabel(dueAt: string, now = new Date()): string {
  if (!isUsableDate(dueAt)) return 'date unreadable';
  const diff = new Date(dueAt).getTime() - now.getTime();
  const abs = Math.abs(diff);
  const mins = Math.round(abs / 60_000);
  if (mins < 60) return diff < 0 ? `${mins}m ago` : `in ${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return diff < 0 ? `${hours}h ago` : `in ${hours}h`;
  const days = Math.round((startOfDay(dueAt) - startOfDay(now)) / DAY_MS);
  if (days === 0) return 'today';
  return diff < 0 ? `${Math.abs(days)}d ago` : `in ${days}d`;
}
