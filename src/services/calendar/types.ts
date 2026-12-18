/**
 * Calendar records LMRU keeps.
 *
 * The calendar provider is the only writer of these facts; this app mirrors them
 * read-only. Two distinctions are load-bearing throughout:
 *
 *   · **An occurrence is not an event.** One recurring stand-up is one event with
 *     many occurrences; `calendarEvents` stores occurrences because that is what a
 *     user asks about ("what's on tomorrow").
 *   · **Scheduled is not completed.** An event says it was scheduled to happen.
 *     Nothing here marks it done — only the user can say that, and when they do it
 *     becomes a memory with their confirmation on it.
 */

export interface StoredCalendar {
  id: string;
  name: string;
  accountName: string;
  /** `com.google`, `com.android.exchange`, a local account type… */
  accountType: string;
  owner: string;
  color: string;
  readOnly: boolean;
  isPrimary: boolean;
  /** Whether the user opted this calendar in. Default: not selected. */
  selected: boolean;
  timeZone: string;
  lastReadAt: string | null;
  /** Provider-reported visibility, kept so the UI can explain a missing calendar. */
  providerVisible: boolean;
}

export type EventKind =
  | 'meeting'
  | 'appointment'
  | 'deadline'
  | 'birthday'
  | 'important-date'
  | 'project-event'
  | 'event';

export type ProposalState = 'none' | 'proposed' | 'approved' | 'rejected';

export interface StoredEvent {
  /** `${eventId}@${startMs}` — one occurrence. */
  id: string;
  eventId: string;
  calendarId: string;
  calendarName: string;
  title: string;
  description: string;
  location: string;
  startIso: string;
  endIso: string;
  startMs: number;
  endMs: number;
  allDay: boolean;
  rrule: string;
  /** 1 confirmed, 0 tentative, 2 cancelled — straight from the provider. */
  status: number;
  timeZone: string;
  /** When this mirror last saw the occurrence. */
  syncedAt: string;
  /** Set when the provider no longer returns it inside the synced window. */
  removed: boolean;
  kind: EventKind;
  /** The memory the user approved for this event, if any. */
  memoryId: string | null;
  proposalState: ProposalState;
}

export interface CalendarSyncState {
  source: 'calendar';
  lastSyncAt: string | null;
  windowFromIso: string | null;
  windowToIso: string | null;
  events: number;
  calendars: number;
  lastError: string | null;
  /** Occurrences the provider dropped from the window since the previous sync. */
  removedSinceLastSync: number;
}

export interface CalendarStats extends CalendarSyncState {
  strategy: 'indexeddb' | 'memory';
  selectedCalendars: number;
  totalCalendars: number;
  proposed: number;
  approved: number;
  unavailableReason: string | null;
}

export interface EventProposal {
  eventId: string;
  title: string;
  when: string;
  kind: EventKind;
  /** Why LMRU thinks this is worth remembering, in the user's language. */
  reason: string;
  /** Fields the memory would carry, so the user can see it before approving. */
  memoryTitle: string;
  memoryContent: string;
  people: string[];
  place: string | null;
  timeZone: string;
  allDay: boolean;
}
