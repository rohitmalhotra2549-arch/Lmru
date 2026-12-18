/**
 * Calendar bridge (v1.9).
 *
 * Android: `CalendarBridge.kt` reads the calendar provider **read-only**. Calendar
 * list, then occurrences for a date range across only the calendars the user
 * ticked, then per-event reminder offsets where the provider exposes them.
 *
 * Browser: no provider, and the capability report says so. The app never invents
 * an empty calendar to look finished.
 *
 * Occurrences come from the provider's own `Instances` table, so recurring events
 * are expanded by Android, not by this app: a weekly meeting appears once per real
 * occurrence, on the day the calendar actually generated it.
 */

import { callNative, isAndroidShell } from './bridge';
import { bridgeFail, bridgeOk, type BridgeResult } from './types';

export interface ProviderCalendar {
  id: string;
  name: string;
  accountName: string;
  accountType: string;
  owner: string;
  /** `#RRGGBB`, or empty when the provider does not publish a colour. */
  color: string;
  accessLevel: number;
  readOnly: boolean;
  isPrimary: boolean;
  visible: boolean;
  timeZone: string;
  syncEvents: boolean;
}

export interface ProviderEvent {
  /** `${eventId}@${startMs}` — one occurrence, stable across syncs. */
  id: string;
  eventId: string;
  calendarId: string;
  title: string;
  description: string;
  location: string;
  startMs: number;
  endMs: number;
  startIso: string;
  endIso: string;
  allDay: boolean;
  /** The recurrence rule as the calendar stores it; empty for a one-off event. */
  rrule: string;
  /** Android's STATUS_* value: 1 confirmed, 0 tentative, 2 cancelled. */
  status: number;
  timeZone: string;
}

export interface CalendarCapability {
  available: boolean;
  permission: 'granted' | 'denied' | 'prompt' | 'unsupported';
  canRead: boolean;
  readOnly: boolean;
  notes: string[];
  reason?: string;
}

export interface EventReminderOffset {
  minutes: number;
  method: number;
}

const BROWSER_CAPABILITY: CalendarCapability = {
  available: false,
  permission: 'unsupported',
  canRead: false,
  readOnly: true,
  notes: [
    'A browser has no calendar provider to read.',
    'The Android app reads calendars read-only, only the ones you tick, and never changes an event.',
  ],
  reason: 'Reading calendars needs the Android app, where the phone holds them.',
};

export const CALENDAR_RANGE_LIMIT = 500;

function cleanCalendar(row: unknown): ProviderCalendar | null {
  const value = row as Partial<ProviderCalendar> | null;
  if (!value || typeof value.id !== 'string' || !value.id) return null;
  return {
    id: value.id,
    name: typeof value.name === 'string' && value.name.trim() ? value.name.trim() : 'Untitled calendar',
    accountName: typeof value.accountName === 'string' ? value.accountName : '',
    accountType: typeof value.accountType === 'string' ? value.accountType : '',
    owner: typeof value.owner === 'string' ? value.owner : '',
    color: typeof value.color === 'string' ? value.color : '',
    accessLevel: typeof value.accessLevel === 'number' ? value.accessLevel : 0,
    readOnly: value.readOnly !== false,
    isPrimary: value.isPrimary === true,
    visible: value.visible !== false,
    timeZone: typeof value.timeZone === 'string' ? value.timeZone : '',
    syncEvents: value.syncEvents !== false,
  };
}

function cleanEvent(row: unknown): ProviderEvent | null {
  const value = row as Partial<ProviderEvent> | null;
  if (!value || typeof value.id !== 'string' || !value.id) return null;
  if (typeof value.startMs !== 'number' || typeof value.endMs !== 'number') return null;
  if (value.endMs <= value.startMs) return null;
  return {
    id: value.id,
    eventId: typeof value.eventId === 'string' ? value.eventId : value.id.split('@')[0],
    calendarId: typeof value.calendarId === 'string' ? value.calendarId : '',
    title: typeof value.title === 'string' ? value.title.trim() : '',
    description: typeof value.description === 'string' ? value.description.trim() : '',
    location: typeof value.location === 'string' ? value.location.trim() : '',
    startMs: value.startMs,
    endMs: value.endMs,
    startIso: typeof value.startIso === 'string' ? value.startIso : new Date(value.startMs).toISOString(),
    endIso: typeof value.endIso === 'string' ? value.endIso : new Date(value.endMs).toISOString(),
    allDay: value.allDay === true,
    rrule: typeof value.rrule === 'string' ? value.rrule : '',
    status: typeof value.status === 'number' ? value.status : 1,
    timeZone: typeof value.timeZone === 'string' ? value.timeZone : '',
  };
}

export const calendarBridge = {
  async capability(): Promise<BridgeResult<CalendarCapability>> {
    if (!isAndroidShell()) {
      return bridgeOk<CalendarCapability>(BROWSER_CAPABILITY, 'browser');
    }
    return callNative<CalendarCapability>('calendarCapability', undefined, (raw) => {
      const value = raw as Partial<CalendarCapability> | null;
      if (!value || typeof value.available !== 'boolean') {
        throw new Error('calendarCapability returned an unexpected shape');
      }
      const permission = value.permission;
      return {
        available: value.available,
        permission:
          permission === 'granted' || permission === 'denied' || permission === 'prompt'
            ? permission
            : 'unsupported',
        canRead: value.canRead === true,
        readOnly: value.readOnly !== false,
        notes: Array.isArray(value.notes) ? value.notes.filter((note) => typeof note === 'string') : [],
        reason: typeof value.reason === 'string' ? value.reason : undefined,
      };
    });
  },

  /** Every calendar the provider lists, including ones that are not ticked yet. */
  async calendars(): Promise<BridgeResult<ProviderCalendar[]>> {
    if (!isAndroidShell()) {
      return bridgeFail('unsupported', BROWSER_CAPABILITY.reason ?? 'Calendars need Android.', 'browser');
    }
    return callNative<ProviderCalendar[]>('calendarList', undefined, (raw) => {
      const value = raw as { ok?: boolean; calendars?: unknown[]; message?: string } | null;
      if (!value?.ok) throw new Error(value?.message ?? 'The calendars could not be read.');
      return Array.isArray(value.calendars)
        ? value.calendars.map(cleanCalendar).filter((entry): entry is ProviderCalendar => entry !== null)
        : [];
    });
  },

  /**
   * Occurrences in a window, for the calendars the user allowed.
   *
   * An empty `calendarIds` is a refusal, not "all calendars": the caller has to
   * pass the user's selection explicitly, so a bug in the selector cannot widen
   * what is read.
   */
  async instances(input: {
    fromIso: string;
    toIso: string;
    calendarIds: string[];
    limit?: number;
  }): Promise<BridgeResult<{ events: ProviderEvent[]; truncated: boolean }>> {
    if (!isAndroidShell()) {
      return bridgeFail('unsupported', BROWSER_CAPABILITY.reason ?? 'Calendars need Android.', 'browser');
    }
    if (input.calendarIds.length === 0) {
      return bridgeFail('unsupported', 'No calendar is selected, so nothing was read.', 'browser');
    }
    return callNative<{ events: ProviderEvent[]; truncated: boolean }>(
      'calendarInstances',
      {
        fromIso: input.fromIso,
        toIso: input.toIso,
        calendarIds: input.calendarIds,
        limit: Math.min(CALENDAR_RANGE_LIMIT, Math.max(1, input.limit ?? CALENDAR_RANGE_LIMIT)),
      },
      (raw) => {
        const value = raw as { ok?: boolean; instances?: unknown[]; truncated?: boolean; message?: string } | null;
        if (!value?.ok) throw new Error(value?.message ?? 'The calendar events could not be read.');
        return {
          events: Array.isArray(value.instances)
            ? value.instances.map(cleanEvent).filter((entry): entry is ProviderEvent => entry !== null)
            : [],
          truncated: value.truncated === true,
        };
      },
    );
  },

  /** Reminder offsets the calendar holds for one event, where it exposes them. */
  async reminders(eventId: string): Promise<BridgeResult<EventReminderOffset[]>> {
    if (!isAndroidShell()) {
      return bridgeFail('unsupported', 'Calendars need the Android app.', 'browser');
    }
    return callNative<EventReminderOffset[]>(
      'calendarReminders',
      { eventId },
      (raw) => {
        const value = raw as { ok?: boolean; reminders?: { minutes?: number; method?: number }[] } | null;
        if (!value?.ok) throw new Error('The event reminders could not be read.');
        return Array.isArray(value.reminders)
          ? value.reminders
              .map((row) => ({
                minutes: typeof row.minutes === 'number' ? row.minutes : 0,
                method: typeof row.method === 'number' ? row.method : 0,
              }))
              .filter((row) => row.minutes > 0)
          : [];
      },
    );
  },
};
