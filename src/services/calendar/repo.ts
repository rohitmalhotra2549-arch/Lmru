/**
 * Calendar mirror repository (IndexedDB v3).
 *
 * The `calendars` store keeps the provider's list plus the user's opt-in. The
 * `calendarEvents` store keeps occurrences inside the last synced window. Writes
 * happen in one transaction per batch so a sync either lands or does not.
 */

import {
  clearStore,
  deleteRow,
  getAllRows,
  getRow,
  indexedDbAvailable,
  indexedDbUnavailableReason,
  openDb,
  putRow,
  putRows,
} from '../documents/idb';
import type { CalendarStats, CalendarSyncState, StoredCalendar, StoredEvent } from './types';

const calendars = new Map<string, StoredCalendar>();
const events = new Map<string, StoredEvent>();
let strategy: 'indexeddb' | 'memory' = 'memory';
let unavailableReason: string | null = null;
let initialized = false;
let initPromise: Promise<void> | null = null;
let syncState: CalendarSyncState = {
  source: 'calendar',
  lastSyncAt: null,
  windowFromIso: null,
  windowToIso: null,
  events: 0,
  calendars: 0,
  lastError: null,
  removedSinceLastSync: 0,
};

export function calendarStrategy(): 'indexeddb' | 'memory' {
  return strategy;
}

export async function initCalendarRepository(): Promise<void> {
  if (initialized) return;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (!indexedDbAvailable()) {
      strategy = 'memory';
      unavailableReason = indexedDbUnavailableReason();
      initialized = true;
      return;
    }
    try {
      await openDb();
      strategy = 'indexeddb';
    } catch (error) {
      strategy = 'memory';
      unavailableReason = error instanceof Error ? error.message : 'The calendar store could not be opened.';
      initialized = true;
      return;
    }
    try {
      const [calendarRows, eventRows, syncRows] = await Promise.all([
        getAllRows<StoredCalendar>('calendars'),
        getAllRows<StoredEvent>('calendarEvents'),
        getAllRows<CalendarSyncState>('syncState'),
      ]);
      for (const row of calendarRows) calendars.set(row.id, row);
      for (const row of eventRows) events.set(row.id, row);
      const stored = syncRows.find((row) => row.source === 'calendar');
      if (stored) syncState = { ...syncState, ...stored };
    } catch (error) {
      syncState = { ...syncState, lastError: error instanceof Error ? error.message : 'Stored calendar data could not be read.' };
    }
    initialized = true;
  })();
  return initPromise;
}

export function listCalendars(): StoredCalendar[] {
  return [...calendars.values()].sort((a, b) => {
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function selectedCalendars(): StoredCalendar[] {
  return listCalendars().filter((row) => row.selected);
}

export function selectedCalendarIds(): string[] {
  return selectedCalendars().map((row) => row.id);
}

export function getCalendar(id: string): StoredCalendar | null {
  return calendars.get(id) ?? null;
}

export async function saveCalendars(rows: StoredCalendar[]): Promise<boolean> {
  if (rows.length === 0) return true;
  for (const row of rows) calendars.set(row.id, row);
  if (strategy !== 'indexeddb') return true;
  try {
    await putRows('calendars', rows);
    return true;
  } catch (error) {
    syncState = { ...syncState, lastError: error instanceof Error ? error.message : 'The calendar list could not be saved.' };
    return false;
  }
}

export async function setCalendarSelected(id: string, selected: boolean): Promise<StoredCalendar | null> {
  const row = calendars.get(id);
  if (!row) return null;
  const next = { ...row, selected };
  await saveCalendars([next]);
  if (!selected) {
    // Deselecting a calendar forgets its occurrences: keeping them would let a
    // question be answered from a calendar the user just switched off.
    const dropped = [...events.values()].filter((event) => event.calendarId === id);
    for (const event of dropped) events.delete(event.id);
    if (strategy === 'indexeddb') {
      for (const event of dropped) {
        try {
          await deleteRow('calendarEvents', event.id);
        } catch {
          /* A stale row is harmless; the in-memory view already excludes it. */
        }
      }
    }
  }
  return next;
}

export function listEvents(): StoredEvent[] {
  return [...events.values()]
    .filter((event) => !event.removed)
    .sort((a, b) => a.startMs - b.startMs);
}

export function getEvent(id: string): StoredEvent | null {
  return events.get(id) ?? null;
}

export function eventsBetween(fromIso: string, toIso: string): StoredEvent[] {
  const from = new Date(fromIso).getTime();
  const to = new Date(toIso).getTime();
  return listEvents().filter((event) => event.endMs >= from && event.startMs <= to);
}

export async function saveEvents(rows: StoredEvent[]): Promise<boolean> {
  if (rows.length === 0) return true;
  for (const row of rows) events.set(row.id, row);
  if (strategy !== 'indexeddb') return true;
  try {
    await putRows('calendarEvents', rows);
    return true;
  } catch (error) {
    syncState = { ...syncState, lastError: error instanceof Error ? error.message : 'The event mirror could not be saved.' };
    return false;
  }
}

export async function saveEvent(row: StoredEvent): Promise<boolean> {
  events.set(row.id, row);
  if (strategy !== 'indexeddb') return true;
  try {
    await putRow('calendarEvents', row);
    return true;
  } catch (error) {
    syncState = { ...syncState, lastError: error instanceof Error ? error.message : 'That event could not be saved.' };
    return false;
  }
}

export async function markEventRemoved(id: string): Promise<void> {
  const row = events.get(id);
  if (!row) return;
  const next = { ...row, removed: true };
  events.set(id, next);
  if (strategy !== 'indexeddb') return;
  try {
    await putRow('calendarEvents', next);
  } catch {
    /* Nothing depends on the persisted flag; the next sync rewrites the window. */
  }
}

export async function recordSync(next: CalendarSyncState): Promise<void> {
  syncState = next;
  if (strategy !== 'indexeddb') return;
  try {
    await putRow('syncState', next);
  } catch (error) {
    syncState = {
      ...syncState,
      lastError: error instanceof Error ? error.message : 'The calendar sync time could not be saved.',
    };
  }
}

export function currentSyncState(): CalendarSyncState {
  return { ...syncState };
}

export async function clearEvents(): Promise<boolean> {
  events.clear();
  if (strategy !== 'indexeddb') return true;
  try {
    await clearStore('calendarEvents');
    return true;
  } catch {
    return false;
  }
}

export function calendarStatsBase(): Omit<CalendarStats, 'proposed' | 'approved' | 'selectedCalendars' | 'totalCalendars'> {
  return {
    ...syncState,
    strategy,
    unavailableReason,
  };
}

export async function readStoredCalendar(id: string): Promise<StoredCalendar | undefined> {
  if (strategy !== 'indexeddb') return calendars.get(id);
  return getRow<StoredCalendar>('calendars', id);
}
