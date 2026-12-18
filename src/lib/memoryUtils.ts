/**
 * Pure helpers for the Memories library: search matching, filtering, sorting,
 * chronological grouping and relationship detection.
 *
 * Everything here works on the arrays already loaded in the app context — no
 * storage access, no providers — so it is trivially testable and reusable when
 * the data layer moves to Supabase.
 */

import type { Memory, MemoryCategory, MemorySource, Reminder } from '../types';
import { categoryMeta, categoryOf, sourceOf } from './categories';

export type SortKey = 'recent' | 'oldest' | 'important' | 'alphabetical' | 'memoryDate';
export type Layout = 'grid' | 'list' | 'timeline';
export type DateRange = 'any' | 'today' | 'week' | 'month' | 'year' | 'older';

export interface FilterState {
  categories: MemoryCategory[];
  sources: MemorySource[];
  dateRange: DateRange;
  importantOnly: boolean;
  withAttachmentsOnly: boolean;
}

export const EMPTY_FILTERS: FilterState = {
  categories: [],
  sources: [],
  dateRange: 'any',
  importantOnly: false,
  withAttachmentsOnly: false,
};

export const SORT_OPTIONS: { key: SortKey; label: string }[] = [
  { key: 'recent', label: 'Recently added' },
  { key: 'oldest', label: 'Oldest first' },
  { key: 'important', label: 'Important first' },
  { key: 'alphabetical', label: 'A–Z' },
  { key: 'memoryDate', label: 'Memory date' },
];

export const DATE_RANGE_OPTIONS: { key: DateRange; label: string }[] = [
  { key: 'any', label: 'Any time' },
  { key: 'today', label: 'Today' },
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'This month' },
  { key: 'year', label: 'This year' },
  { key: 'older', label: 'Older' },
];

/* ---------------- starring ---------------- */

/** Important = the explicit star, falling back to the legacy favourite flag. */
export function isImportant(memory: Memory): boolean {
  return Boolean(memory.isImportant ?? memory.isFavorite);
}

/* ---------------- dates ---------------- */

/** The date the memory is *about* (falls back to when it was saved). */
export function memoryDateOf(memory: Memory): string {
  return memory.memoryDate ?? memory.createdAt;
}

/**
 * Dates are formatted defensively: an unreadable stored date prints "Date
 * unreadable" rather than "Invalid Date", and never silently becomes today.
 */
function readable(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatMemoryDate(iso: string, withYear = true): string {
  const date = readable(iso);
  if (!date) return 'Date unreadable';
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(withYear ? { year: 'numeric' } : {}),
  });
}

export function formatAddedDate(iso: string): string {
  const date = readable(iso);
  if (!date) return 'Date unreadable';
  return date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** Whole days between two dates (negative = in the past). */
export function dayDiff(iso: string, from = new Date()): number {
  return Math.round((startOfDay(new Date(iso)) - startOfDay(from)) / 86_400_000);
}

/* ---------------- search ---------------- */

/**
 * Case-insensitive partial match across title, description, tags, category
 * label, saved link, file name and transcript. Every token must match, so
 * "electric bill" narrows rather than widens.
 */
export function matchesQuery(memory: Memory, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const meta = categoryMeta(categoryOf(memory));
  const haystack = [
    memory.title,
    memory.content,
    memory.tags.join(' '),
    meta.label,
    meta.short,
    memory.url ?? '',
    memory.documentName ?? '',
    memory.documentUrl ?? '',
    memory.fileName ?? '',
    memory.transcript ?? '',
    memory.location ?? '',
    memory.importantDateLabel ?? '',
  ]
    .join(' ')
    .toLowerCase();

  return q.split(/\s+/).filter(Boolean).every((token) => haystack.includes(token));
}

export interface SearchHit {
  memory: Memory;
  /** Which field matched — used for the "why this matched" hint. */
  field: 'title' | 'description' | 'tags' | 'category' | 'link';
}

/** Search that also reports the matching field, for honest result hints. */
export function searchMemories(list: Memory[], query: string): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return list.map((memory) => ({ memory, field: 'title' }));
  return list
    .filter((m) => matchesQuery(m, q))
    .map((memory) => {
      const meta = categoryMeta(categoryOf(memory));
      const field: SearchHit['field'] = memory.title.toLowerCase().includes(q)
        ? 'title'
        : memory.tags.some((t) => t.toLowerCase().includes(q))
          ? 'tags'
          : meta.label.toLowerCase().includes(q)
            ? 'category'
            : (memory.url ?? memory.fileName ?? '').toLowerCase().includes(q)
              ? 'link'
              : 'description';
      return { memory, field };
    });
}

/* ---------------- filtering ---------------- */

export function inDateRange(memory: Memory, range: DateRange, from = new Date()): boolean {
  if (range === 'any') return true;
  const diff = dayDiff(memoryDateOf(memory), from);
  switch (range) {
    case 'today':
      return diff === 0;
    case 'week':
      return diff > -7 && diff <= 0;
    case 'month':
      return diff > -31 && diff <= 0;
    case 'year':
      return diff > -365 && diff <= 0;
    case 'older':
      return diff <= -365;
    default:
      return true;
  }
}

export function hasAttachment(memory: Memory): boolean {
  return Boolean(memory.imageUrl || memory.fileName || memory.url || memory.documentName);
}

export function applyFilters(
  list: Memory[],
  filters: FilterState,
  query = '',
): Memory[] {
  return list.filter((m) => {
    if (filters.categories.length && !filters.categories.includes(categoryOf(m))) return false;
    if (filters.sources.length && !filters.sources.includes(sourceOf(m))) return false;
    if (filters.importantOnly && !isImportant(m)) return false;
    if (filters.withAttachmentsOnly && !hasAttachment(m)) return false;
    if (!inDateRange(m, filters.dateRange)) return false;
    if (!matchesQuery(m, query)) return false;
    return true;
  });
}

export function activeFilterCount(filters: FilterState): number {
  return (
    filters.categories.length +
    filters.sources.length +
    (filters.importantOnly ? 1 : 0) +
    (filters.withAttachmentsOnly ? 1 : 0) +
    (filters.dateRange !== 'any' ? 1 : 0)
  );
}

/* ---------------- sorting ---------------- */

export function sortMemories(list: Memory[], sort: SortKey): Memory[] {
  const copy = [...list];
  switch (sort) {
    case 'oldest':
      return copy.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    case 'important':
      return copy.sort((a, b) => {
        const ai = isImportant(a) ? 1 : 0;
        const bi = isImportant(b) ? 1 : 0;
        if (ai !== bi) return bi - ai;
        return b.createdAt.localeCompare(a.createdAt);
      });
    case 'alphabetical':
      return copy.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
    case 'memoryDate':
      return copy.sort((a, b) => memoryDateOf(b).localeCompare(memoryDateOf(a)));
    case 'recent':
    default:
      return copy.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
}

/* ---------------- chronological groups ---------------- */

export interface MemoryGroup {
  key: string;
  label: string;
  items: Memory[];
}

const GROUP_ORDER = ['today', 'yesterday', 'week', 'month', 'earlier', 'older'] as const;
type GroupKey = (typeof GROUP_ORDER)[number];

const GROUP_LABELS: Record<GroupKey, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  week: 'This week',
  month: 'Earlier this month',
  earlier: 'Previous months',
  older: 'Older',
};

function groupKeyFor(iso: string, from = new Date()): GroupKey {
  const diff = dayDiff(iso, from);
  if (diff === 0) return 'today';
  if (diff === -1) return 'yesterday';
  if (diff > -7) return 'week';
  const d = new Date(iso);
  if (d.getMonth() === from.getMonth() && d.getFullYear() === from.getFullYear()) return 'month';
  if (d.getFullYear() === from.getFullYear()) return 'earlier';
  return 'older';
}

/**
 * Groups by *when the memory was added* (newest first), so the library reads
 * chronologically even when memory dates are spread out.
 */
export function groupByRecency(list: Memory[], from = new Date()): MemoryGroup[] {
  const buckets = new Map<GroupKey, Memory[]>();
  for (const memory of list) {
    const key = groupKeyFor(memory.createdAt, from);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(memory);
    else buckets.set(key, [memory]);
  }
  return GROUP_ORDER.filter((k) => buckets.has(k)).map((k) => ({
    key: k,
    label: GROUP_LABELS[k],
    items: (buckets.get(k) ?? []).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  }));
}

/* ---------------- counts ---------------- */

export function countByCategory(list: Memory[]): Record<MemoryCategory, number> {
  const counts = {} as Record<MemoryCategory, number>;
  for (const m of list) {
    const c = categoryOf(m);
    counts[c] = (counts[c] ?? 0) + 1;
  }
  return counts;
}

/* ---------------- relationships ---------------- */

export interface RelatedMemory {
  memory: Memory;
  reason: string;
}

/**
 * Relationships are derived from real local data only: an explicitly linked
 * reminder, a shared tag, or the same saved link. If nothing matches, the
 * "related" section is not rendered at all — nothing is invented.
 */
export function relatedMemories(
  memory: Memory,
  all: Memory[],
  reminders: Reminder[],
): { memories: RelatedMemory[]; reminders: Reminder[] } {
  const linkedReminders = reminders.filter((r) => r.memoryId === memory.id);

  const scored = all
    .filter((m) => m.id !== memory.id)
    .map((m) => {
      const sharedTags = m.tags.filter((t) =>
        memory.tags.some((mt) => mt.toLowerCase() === t.toLowerCase()),
      );
      const sameUrl = Boolean(memory.url && m.url && m.url === memory.url);
      const sameDocument =
        Boolean(memory.fileName && m.fileName && m.fileName === memory.fileName);
      let score = 0;
      let reason = '';
      if (sameUrl) {
        score += 6;
        reason = 'Same saved link';
      }
      if (sameDocument) {
        score += 5;
        reason = 'Same file';
      }
      if (sharedTags.length) {
        score += sharedTags.length * 3;
        reason = `Shared tag${sharedTags.length > 1 ? 's' : ''}: ${sharedTags.join(', ')}`;
      }
      // Same category is only a relationship when something else links them.
      return { memory: m, score, reason, sharedTags };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  return {
    memories: scored.slice(0, 4).map(({ memory: m, reason }) => ({ memory: m, reason })),
    reminders: linkedReminders,
  };
}

/** Counts used by the "different types of related records" summary. */
export function relatedSummary(
  related: RelatedMemory[],
  reminders: Reminder[],
): { label: string; value: number }[] {
  const parts: { label: string; value: number }[] = [
    { label: 'Memories', value: related.length },
    { label: 'Reminders', value: reminders.length },
  ];
  return parts.filter((p) => p.value > 0);
}
