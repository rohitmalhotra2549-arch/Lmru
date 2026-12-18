/**
 * Timeline derivation layer.
 *
 * Timeline items are computed from the memories and reminders that already
 * exist — no duplicates are written to storage. The model keeps two dates
 * apart on purpose:
 *
 *   eventAt   when the thing happened / is due (may be unknown)
 *   addedAt   when the record was captured
 *
 * If a record has no event date, `eventAt` stays null and the UI says so. It is
 * never back-filled from the added date.
 */

import type { Memory, Reminder } from '../types';
import { categoryMeta, categoryOf, sourceLabel } from './categories';
import { isImportant } from './memoryUtils';
import { eventTypeForMemory, type LifeEventType } from './events';

export type EventDateSource = 'memory_date' | 'important_date' | 'reminder_due' | 'unknown';

export interface TimelineEvent {
  /** `${kind}:${sourceId}` — stable across renders. */
  id: string;
  kind: 'memory' | 'reminder';
  sourceId: string;
  title: string;
  description: string;
  type: LifeEventType;
  /** Event date in ISO form, or null when the record does not carry one. */
  eventAt: string | null;
  dateSource: EventDateSource;
  /** When the record was captured — always present. */
  addedAt: string;
  tags: string[];
  /** Library category label ("Purchases & Receipts") or "Reminder". */
  categoryLabel: string;
  /** How it was captured ("Typed note", "File reference", "Reminder"). */
  source: string;
  isDemo: boolean;
  isImportant: boolean;
  memory?: Memory;
  reminder?: Reminder;
}

const DAY_MS = 86_400_000;

export function startOfDay(value: string | number | Date): Date {
  const d = new Date(value);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

export function dayKey(value: string | number | Date): string {
  const d = new Date(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDays(date: Date, days: number): Date {
  const d = new Date(date);
  d.setDate(d.getDate() + days);
  return d;
}

export function startOfWeek(date: Date): Date {
  const d = startOfDay(date);
  // Week starts on Monday.
  const shift = (d.getDay() + 6) % 7;
  return addDays(d, -shift);
}

export function startOfMonth(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function daysInMonth(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
}

/* ---------------- building ---------------- */

/**
 * Event date for a memory: the date the memory is *about*, never the date it was
 * saved. Important dates are used when there is no explicit memory date.
 */
export function memoryEventDate(memory: Memory): { iso: string | null; source: EventDateSource } {
  if (memory.memoryDate) return { iso: memory.memoryDate, source: 'memory_date' };
  if (memory.importantDate) return { iso: memory.importantDate, source: 'important_date' };
  return { iso: null, source: 'unknown' };
}

export function reminderEventDate(reminder: Reminder): string {
  if (reminder.status === 'completed' && reminder.completedAt) return reminder.completedAt;
  return reminder.dueAt;
}

export function buildTimelineEvents(memories: Memory[], reminders: Reminder[]): TimelineEvent[] {
  const events: TimelineEvent[] = [];

  for (const memory of memories) {
    const category = categoryOf(memory);
    const { iso, source } = memoryEventDate(memory);
    events.push({
      id: `memory:${memory.id}`,
      kind: 'memory',
      sourceId: memory.id,
      title: memory.title,
      description: memory.content || memory.transcript || '',
      type: eventTypeForMemory(memory, category),
      eventAt: iso,
      dateSource: source,
      addedAt: memory.createdAt,
      tags: memory.tags,
      categoryLabel: categoryMeta(category).label,
      source: sourceLabel(memory),
      isDemo: memory.isDemo,
      isImportant: isImportant(memory),
      memory,
    });
  }

  for (const reminder of reminders) {
    events.push({
      id: `reminder:${reminder.id}`,
      kind: 'reminder',
      sourceId: reminder.id,
      title: reminder.title,
      description: reminder.description ?? '',
      type: 'reminders',
      eventAt: reminderEventDate(reminder),
      dateSource: 'reminder_due',
      addedAt: reminder.createdAt,
      tags: [],
      categoryLabel: 'Reminder',
      source: 'Reminder',
      isDemo: reminder.isDemo,
      isImportant: false,
      reminder,
    });
  }

  return events;
}

/* ---------------- filtering & sorting ---------------- */

export type SortDirection = 'newest' | 'oldest';
export type RangePreset = 'any' | 'today' | 'week' | 'month' | 'year' | 'custom';

export interface TimelineFilters {
  type: 'all' | 'important' | LifeEventType;
  range: RangePreset;
  from?: string;
  to?: string;
}

export const DEFAULT_FILTERS: TimelineFilters = { type: 'all', range: 'any' };

/**
 * Case-insensitive search across title, description, category label, source and
 * tags — the same fields the cards display.
 */
export function matchesTimelineQuery(event: TimelineEvent, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    event.title,
    event.description,
    event.categoryLabel,
    event.source,
    event.tags.join(' '),
  ]
    .join(' ')
    .toLowerCase();
  return q.split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
}

function withinRange(
  event: TimelineEvent,
  filters: TimelineFilters,
  today: Date,
): boolean {
  if (filters.range === 'any') return true;
  if (!event.eventAt) return false;
  const when = startOfDay(event.eventAt).getTime();
  const now = startOfDay(today).getTime();

  switch (filters.range) {
    case 'today':
      return when === now;
    case 'week': {
      const from = startOfWeek(today).getTime();
      return when >= from && when < from + 7 * DAY_MS;
    }
    case 'month': {
      const from = startOfMonth(today).getTime();
      const next = new Date(today.getFullYear(), today.getMonth() + 1, 1).getTime();
      return when >= from && when < next;
    }
    case 'year': {
      const from = new Date(today.getFullYear(), 0, 1).getTime();
      const next = new Date(today.getFullYear() + 1, 0, 1).getTime();
      return when >= from && when < next;
    }
    case 'custom': {
      if (filters.from && when < startOfDay(filters.from).getTime()) return false;
      if (filters.to && when > startOfDay(filters.to).getTime() + DAY_MS - 1) return false;
      return true;
    }
    default:
      return true;
  }
}

export function filterTimelineEvents(
  events: TimelineEvent[],
  filters: TimelineFilters,
  query: string,
  today = new Date(),
): TimelineEvent[] {
  return events.filter((event) => {
    if (filters.type === 'important') {
      if (!event.isImportant) return false;
    } else if (filters.type !== 'all' && event.type !== filters.type) {
      return false;
    }
    if (!withinRange(event, filters, today)) return false;
    return matchesTimelineQuery(event, query);
  });
}

export function sortTimelineEvents(
  events: TimelineEvent[],
  direction: SortDirection,
): TimelineEvent[] {
  const sorted = [...events];
  const key = (e: TimelineEvent) => e.eventAt ?? e.addedAt;
  sorted.sort((a, b) => (direction === 'newest' ? key(b).localeCompare(key(a)) : key(a).localeCompare(key(b))));
  return sorted;
}

/* ---------------- grouping ---------------- */

export interface EventGroup {
  key: string;
  label: string;
  /** What the group is ordered by, shown as a hint where useful. */
  hint?: string;
  items: TimelineEvent[];
}

/**
 * Splits events into an upcoming list and past groups:
 * Today · Yesterday · Earlier this week · Earlier this month ·
 * Previous months · Previous years · Date unknown.
 *
 * "Upcoming" is decided by the clock (event time still in the future), so a
 * past record can never appear there.
 */
export function groupTimelineEvents(
  events: TimelineEvent[],
  now = new Date(),
  options: { upcomingInFeed?: boolean } = {},
): { upcoming: TimelineEvent[]; groups: EventGroup[] } {
  const upcoming: TimelineEvent[] = [];
  const known: TimelineEvent[] = [];
  const unknown: TimelineEvent[] = [];

  for (const event of events) {
    if (!event.eventAt) {
      unknown.push(event);
      continue;
    }
    if (new Date(event.eventAt).getTime() > now.getTime() && !options.upcomingInFeed) {
      upcoming.push(event);
    } else {
      known.push(event);
    }
  }

  const todayStart = startOfDay(now).getTime();
  const weekStart = startOfWeek(now).getTime();
  const monthStart = startOfMonth(now).getTime();
  const yearStart = new Date(now.getFullYear(), 0, 1).getTime();

  const buckets: Record<string, TimelineEvent[]> = {
    upcomingDays: [],
    today: [],
    yesterday: [],
    thisWeek: [],
    thisMonth: [],
    prevMonths: [],
    prevYears: [],
  };

  for (const event of known) {
    const day = startOfDay(event.eventAt!).getTime();
    if (day > todayStart) buckets.upcomingDays.push(event);
    else if (day === todayStart) buckets.today.push(event);
    else if (day === todayStart - DAY_MS) buckets.yesterday.push(event);
    else if (day >= weekStart) buckets.thisWeek.push(event);
    else if (day >= monthStart) buckets.thisMonth.push(event);
    else if (day >= yearStart) buckets.prevMonths.push(event);
    else buckets.prevYears.push(event);
  }

  const order: [string, string, string | undefined][] = [
    ['upcomingDays', 'Upcoming days', 'Scheduled after now — shown here because this view covers them.'],
    ['today', 'Today', undefined],
    ['yesterday', 'Yesterday', undefined],
    ['thisWeek', 'Earlier this week', undefined],
    ['thisMonth', 'Earlier this month', undefined],
    ['prevMonths', 'Previous months', undefined],
    ['prevYears', 'Previous years', undefined],
  ];

  const groups: EventGroup[] = order
    .filter(([key]) => buckets[key]?.length)
    .map(([key, label, hint]) => ({
      key,
      label,
      hint,
      // An "upcoming days" block reads chronologically forward.
      items:
        key === 'upcomingDays'
          ? buckets[key].sort((a, b) => a.eventAt!.localeCompare(b.eventAt!))
          : buckets[key].sort((a, b) => b.eventAt!.localeCompare(a.eventAt!)),
    }));

  if (unknown.length) {
    groups.push({
      key: 'unknown',
      label: 'Date unknown',
      hint: 'These records have no event date saved — sorted by the date they were added.',
      items: unknown.sort((a, b) => b.addedAt.localeCompare(a.addedAt)),
    });
  }

  upcoming.sort((a, b) => a.eventAt!.localeCompare(b.eventAt!));
  return { upcoming, groups };
}

/* ---------------- views ---------------- */

export function eventsOnDay(events: TimelineEvent[], date: Date): TimelineEvent[] {
  const key = dayKey(date);
  return events
    .filter((e) => e.eventAt && dayKey(e.eventAt) === key)
    .sort((a, b) => a.eventAt!.localeCompare(b.eventAt!));
}

export function eventCountsByDay(events: TimelineEvent[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const event of events) {
    if (!event.eventAt) continue;
    const key = dayKey(event.eventAt);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export function weekDays(date: Date): Date[] {
  const start = startOfWeek(date);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** Calendar grid: leading blanks + each day of the month. */
export function monthGrid(date: Date): { blanks: number; days: number } {
  const first = startOfMonth(date);
  return { blanks: (first.getDay() + 6) % 7, days: daysInMonth(first) };
}

/* ---------------- formatting ---------------- */

export function formatEventDate(iso: string, withTime = false): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: d.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  }) + (withTime ? ` · ${d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : '');
}

export function formatAddedDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

export function formatFullDate(date: Date): string {
  return date.toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

/** "in 3 days", "Tomorrow", "5 days ago" — used on upcoming and event cards. */
export function relativeEventLabel(iso: string, now = new Date()): string {
  const diffDays = Math.round(
    (startOfDay(iso).getTime() - startOfDay(now).getTime()) / DAY_MS,
  );
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Tomorrow';
  if (diffDays === -1) return 'Yesterday';
  if (diffDays > 1 && diffDays < 30) return `In ${diffDays} days`;
  if (diffDays >= 30 && diffDays < 365) return `In ${Math.round(diffDays / 30)} months`;
  if (diffDays >= 365) return `In ${Math.round(diffDays / 365)} year${Math.round(diffDays / 365) === 1 ? '' : 's'}`;
  if (diffDays < -1 && diffDays > -30) return `${Math.abs(diffDays)} days ago`;
  if (diffDays <= -30) return `${Math.abs(Math.round(diffDays / 30))} months ago`;
  return '';
}

/* ---------------- relationships ---------------- */

export interface RelatedEvent {
  event: TimelineEvent;
  /** Why the two records are linked — always a field that actually exists. */
  reason: string;
}

/**
 * Related records, derived only from relationships the data really holds:
 *   • a reminder created for a memory (`reminder.memoryId`)
 *   • the same saved link or the same attached document
 *   • the same event date on two records
 *   • at least one shared tag
 *
 * Nothing is inferred from wording — if there is no stored link, the section
 * stays empty instead of guessing.
 */
export function relatedEvents(target: TimelineEvent, all: TimelineEvent[]): RelatedEvent[] {
  const found = new Map<string, RelatedEvent>();
  const add = (event: TimelineEvent, reason: string) => {
    if (event.id === target.id || found.has(event.id)) return;
    found.set(event.id, { event, reason });
  };

  const targetMemory = target.memory;
  const targetReminder = target.reminder;

  for (const other of all) {
    if (other.id === target.id) continue;

    // 1. Reminder ↔ memory links (the only explicit reference in the model).
    if (targetMemory && other.reminder?.memoryId === targetMemory.id) {
      add(other, 'Reminder created for this memory');
      continue;
    }
    if (targetReminder?.memoryId && other.memory?.id === targetReminder.memoryId) {
      add(other, 'Memory this reminder belongs to');
      continue;
    }

    // 2. Same saved link or the same attached file.
    if (targetMemory?.url && other.memory?.url === targetMemory.url) {
      add(other, 'Same saved link');
      continue;
    }
    const targetFile = targetMemory?.documentName ?? targetMemory?.fileName;
    const otherFile = other.memory?.documentName ?? other.memory?.fileName;
    if (targetFile && otherFile && targetFile === otherFile) {
      add(other, 'Same attached document');
      continue;
    }

    // 3. Same event date.
    if (target.eventAt && other.eventAt && dayKey(target.eventAt) === dayKey(other.eventAt)) {
      add(other, 'Same date');
      continue;
    }

    // 4. A tag present on both records.
    const shared = target.tags.find((tag) => other.tags.includes(tag));
    if (shared) add(other, `Shared tag “${shared}”`);
  }

  return [...found.values()].slice(0, 4);
}
