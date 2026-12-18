/**
 * The calendar service: read-only mirroring, explicit opt-in per calendar, and
 * proposals — never memories — until the user approves one.
 *
 * Rules encoded here rather than in the screens:
 *
 *   · **No calendar is selected by default.** `refreshCalendars` records what the
 *     provider offers and marks every calendar `selected: false`; the picker is what
 *     turns one on. A permission grant alone reads nothing.
 *   · **Reads are windowed.** Between "30 days ago" and "400 days ahead"; the app
 *     never enumerates the whole calendar. A truncated read is reported.
 *   · **An event becomes a memory only through `approveProposal`.** The memory
 *     carries the calendar, the time zone and the literal wording "was scheduled",
 *     so nothing downstream can quote it as a meeting that took place.
 *   · **The provider is never written to.** No insert, update or delete exists on
 *     the Kotlin side; this file only reads.
 */

import { calendarBridge, type ProviderCalendar, type ProviderEvent } from '../native/calendar';
import { permissionBridge } from '../native/permissions';
import type { PermissionReport } from '../native/types';
import type { Memory } from '../../types';
import type { MemoryService } from '../interfaces';
import type { LocalContactsService } from '../people';
import { nameTokens, normaliseName } from '../people/text';
import {
  calendarStatsBase,
  calendarStrategy,
  clearEvents,
  currentSyncState,
  eventsBetween,
  getEvent,
  initCalendarRepository,
  listCalendars,
  listEvents,
  markEventRemoved,
  recordSync,
  saveCalendars,
  saveEvent,
  saveEvents,
  selectedCalendarIds,
  setCalendarSelected,
} from './repo';
import { classifyEvent, stateLabel } from './classify';
import { describeSlot, defaultWindow, localZoneLabel, parseWindow, type TimeWindow } from './range';
import type {
  CalendarStats,
  EventKind,
  EventProposal,
  ProposalState,
  StoredCalendar,
  StoredEvent,
} from './types';

/** Occurrences read per sync. Bounded so a busy calendar cannot stall the app. */
export const SYNC_EVENT_CAP = 800;

export interface SyncResult {
  ok: boolean;
  calendars: number;
  selected: number;
  events: number;
  removed: number;
  truncated: boolean;
  error: string | null;
  windowFromIso: string;
  windowToIso: string;
}

export interface CalendarSearchHit {
  event: StoredEvent;
  score: number;
  matched: string[];
  /** Confirmed contact the event names, when there is one. */
  people: string[];
}

export interface QuestionAnswer {
  window: TimeWindow;
  hits: CalendarSearchHit[];
  /** Set when the question named a date LMRU could not pin down. */
  clarify: string | null;
  /** Calendar names the answer came from, for the citation line. */
  calendarsUsed: string[];
}

function toStoredCalendar(provider: ProviderCalendar, existing: StoredCalendar | null): StoredCalendar {
  return {
    id: provider.id,
    name: provider.name || 'Unnamed calendar',
    accountName: provider.accountName,
    accountType: provider.accountType,
    owner: provider.owner,
    color: provider.color,
    readOnly: provider.readOnly,
    isPrimary: provider.isPrimary,
    // Opt-in only: a newly seen calendar starts unselected.
    selected: existing?.selected ?? false,
    timeZone: provider.timeZone,
    lastReadAt: existing?.lastReadAt ?? null,
    providerVisible: provider.visible,
  };
}

export class LocalCalendarService {
  private memoryService: MemoryService | null = null;
  private contactsService: LocalContactsService | null = null;
  private listeners = new Set<() => void>();
  private syncing = false;

  connect(services: { memories: MemoryService; contacts?: LocalContactsService }): void {
    this.memoryService = services.memories;
    this.contactsService = services.contacts ?? null;
  }

  async init(): Promise<void> {
    await initCalendarRepository();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  /* ---------------- capability and permission ---------------- */

  async capability() {
    await this.init();
    const result = await calendarBridge.capability();
    if (result.ok) return result.data;
    return {
      available: false,
      permission: 'unsupported' as const,
      canRead: false,
      readOnly: true,
      notes: [result.error.message],
      reason: result.error.message,
    };
  }

  async requestPermission(): Promise<PermissionReport | null> {
    const result = await permissionBridge.request(['READ_CALENDAR']);
    return result.ok ? (result.data[0] ?? null) : null;
  }

  /* ---------------- calendars ---------------- */

  /** Read the provider's calendar list. Selection is preserved, never reset. */
  async refreshCalendars(): Promise<{ ok: boolean; calendars: StoredCalendar[]; error: string | null }> {
    await this.init();
    const result = await calendarBridge.calendars();
    if (!result.ok) return { ok: false, calendars: listCalendars(), error: result.error.message };
    const existing = new Map(listCalendars().map((row) => [row.id, row]));
    const rows = result.data.map((calendar) => toStoredCalendar(calendar, existing.get(calendar.id) ?? null));
    const saved = await saveCalendars(rows);
    this.notify();
    return {
      ok: saved,
      calendars: listCalendars(),
      error: saved ? null : 'The calendar list could not be saved.',
    };
  }

  calendars(): StoredCalendar[] {
    return listCalendars();
  }

  selected(): StoredCalendar[] {
    return listCalendars().filter((row) => row.selected);
  }

  async setSelected(id: string, selected: boolean): Promise<StoredCalendar | null> {
    const row = await setCalendarSelected(id, selected);
    this.notify();
    return row;
  }

  /* ---------------- sync ---------------- */

  /**
   * Mirror the selected calendars for a window.
   *
   * `windowDays` is clamped: nothing outside [−365, +365] is read, and a read that
   * the provider truncated is reported as `truncated` rather than silently short.
   */
  async sync(options: { pastDays?: number; futureDays?: number; trigger?: 'manual' | 'background' } = {}): Promise<SyncResult> {
    await this.init();
    const pastDays = Math.min(365, Math.max(0, options.pastDays ?? 30));
    const futureDays = Math.min(365, Math.max(1, options.futureDays ?? 120));
    const now = Date.now();
    const fromIso = new Date(now - pastDays * 86_400_000).toISOString();
    const toIso = new Date(now + futureDays * 86_400_000).toISOString();
    const ids = selectedCalendarIds();

    if (ids.length === 0) {
      return {
        ok: false,
        calendars: listCalendars().length,
        selected: 0,
        events: 0,
        removed: 0,
        truncated: false,
        error: 'No calendar is selected, so nothing was read.',
        windowFromIso: fromIso,
        windowToIso: toIso,
      };
    }
    if (this.syncing) {
      return {
        ok: false,
        calendars: listCalendars().length,
        selected: ids.length,
        events: 0,
        removed: 0,
        truncated: false,
        error: 'A calendar sync is already running.',
        windowFromIso: fromIso,
        windowToIso: toIso,
      };
    }

    this.syncing = true;
    try {
      const result = await calendarBridge.instances({
        fromIso,
        toIso,
        calendarIds: ids,
        limit: SYNC_EVENT_CAP,
      });
      if (!result.ok) {
        await recordSync({
          ...currentSyncState(),
          lastError: result.error.message,
          lastSyncAt: currentSyncState().lastSyncAt,
        });
        return {
          ok: false,
          calendars: listCalendars().length,
          selected: ids.length,
          events: 0,
          removed: 0,
          truncated: false,
          error: result.error.message,
          windowFromIso: fromIso,
          windowToIso: toIso,
        };
      }

      const seen = new Set<string>();
      const rows: StoredEvent[] = [];
      const calendarNames = new Map(listCalendars().map((row) => [row.id, row.name]));
      const syncedAt = new Date().toISOString();

      for (const occurrence of result.data.events) {
        if (!ids.includes(occurrence.calendarId)) continue; // defensive: never store an unselected calendar
        const classification = classifyEvent(occurrence.title, occurrence.description, occurrence.allDay);
        const existing = getEvent(occurrence.id);
        rows.push(this.toStoredEvent(occurrence, classification.kind, calendarNames.get(occurrence.calendarId) ?? '', existing, syncedAt));
        seen.add(occurrence.id);
      }

      const saved = await saveEvents(rows);
      if (!saved) {
        return {
          ok: false,
          calendars: listCalendars().length,
          selected: ids.length,
          events: 0,
          removed: 0,
          truncated: result.data.truncated,
          error: 'The calendar mirror could not be written.',
          windowFromIso: fromIso,
          windowToIso: toIso,
        };
      }

      // Occurrences inside the window that the provider no longer returns are
      // marked removed rather than deleted: a memory approved from one keeps its
      // provenance, and a reappearing event keeps its id.
      let removed = 0;
      for (const event of listEvents()) {
        if (!ids.includes(event.calendarId)) continue;
        if (seen.has(event.id)) continue;
        if (event.startMs < new Date(fromIso).getTime() || event.startMs > new Date(toIso).getTime()) continue;
        await markEventRemoved(event.id);
        removed += 1;
      }

      await recordSync({
        source: 'calendar',
        lastSyncAt: syncedAt,
        windowFromIso: fromIso,
        windowToIso: toIso,
        events: listEvents().length,
        calendars: listCalendars().length,
        lastError: null,
        removedSinceLastSync: removed,
      });

      if (this.contactsService) await this.contactsService.relinkAll();
      this.notify();
      return {
        ok: true,
        calendars: listCalendars().length,
        selected: ids.length,
        events: rows.length,
        removed,
        truncated: result.data.truncated,
        error: null,
        windowFromIso: fromIso,
        windowToIso: toIso,
      };
    } finally {
      this.syncing = false;
    }
  }

  private toStoredEvent(
    occurrence: ProviderEvent,
    kind: EventKind,
    calendarName: string,
    existing: StoredEvent | null,
    syncedAt: string,
  ): StoredEvent {
    return {
      id: occurrence.id,
      eventId: occurrence.eventId,
      calendarId: occurrence.calendarId,
      calendarName: calendarName || existing?.calendarName || 'Calendar',
      title: occurrence.title || '(untitled event)',
      description: occurrence.description,
      location: occurrence.location,
      startIso: occurrence.startIso,
      endIso: occurrence.endIso,
      startMs: occurrence.startMs,
      endMs: occurrence.endMs,
      allDay: occurrence.allDay,
      rrule: occurrence.rrule,
      status: occurrence.status,
      timeZone: occurrence.timeZone,
      syncedAt,
      removed: false,
      kind: existing?.kind ?? kind,
      memoryId: existing?.memoryId ?? null,
      proposalState: existing?.proposalState ?? 'none',
    };
  }

  isSyncing(): boolean {
    return this.syncing;
  }

  /* ---------------- reading ---------------- */

  events(fromIso?: string, toIso?: string): StoredEvent[] {
    if (fromIso && toIso) return eventsBetween(fromIso, toIso);
    return listEvents();
  }

  event(id: string): StoredEvent | null {
    return getEvent(id);
  }

  upcoming(limit = 20, now = new Date()): StoredEvent[] {
    return listEvents()
      .filter((event) => event.endMs >= now.getTime() && event.status !== 2)
      .slice(0, limit);
  }

  /**
   * Events the same title and start makes appear twice.
   *
   * Only flagged for display: merging two calendars' copies would be an
   * assumption about which one is authoritative.
   */
  duplicates(): { key: string; ids: string[]; title: string; startIso: string }[] {
    const buckets = new Map<string, StoredEvent[]>();
    for (const event of listEvents()) {
      const key = `${normaliseName(event.title)}@${event.startMs}`;
      const list = buckets.get(key) ?? [];
      list.push(event);
      buckets.set(key, list);
    }
    return [...buckets.entries()]
      .filter(([, list]) => list.length > 1 && new Set(list.map((event) => event.calendarId)).size > 1)
      .map(([key, list]) => ({
        key,
        ids: list.map((event) => event.id),
        title: list[0].title,
        startIso: list[0].startIso,
      }));
  }

  /* ---------------- proposals and approval ---------------- */

  /**
   * Everything worth offering as a memory.
   *
   * A proposal exists for meetings, appointments, deadlines, birthdays, project
   * events and all-day dates — not for every entry, because a calendar full of
   * "Busy" blocks should not become fifty memories.
   */
  proposals(options: { includePast?: boolean; now?: Date } = {}): EventProposal[] {
    const now = (options.now ?? new Date()).getTime();
    const state: ProposalState[] = ['none', 'proposed'];
    return listEvents()
      .filter((event) => state.includes(event.proposalState))
      .filter((event) => event.status !== 2)
      .filter((event) => (options.includePast ? true : event.endMs >= now - 86_400_000))
      .filter((event) => event.kind !== 'event')
      .sort((a, b) => a.startMs - b.startMs)
      .map((event) => this.toProposal(event));
  }

  private toProposal(event: StoredEvent): EventProposal {
    const people = this.peopleIn(event);
    const classification = classifyEvent(event.title, event.description, event.allDay);
    const when = describeSlot(event.startIso, event.endIso, event.allDay);
    const lines = [
      `${event.title} — ${when} (${event.timeZone || localZoneLabel(new Date(event.startMs))})`,
      `From the “${event.calendarName}” calendar. ${stateLabel(event.status, event.startMs)}.`,
    ];
    if (event.location) lines.push(`Where: ${event.location}`);
    if (event.description) lines.push(`Calendar description: ${event.description}`);
    if (event.rrule) lines.push('This is one occurrence of a repeating event.');
    if (people.length > 0) lines.push(`People named in the title or description: ${people.join(', ')}.`);
    lines.push('Saved by you from a calendar entry; LMRU did not attend it.');

    return {
      eventId: event.id,
      title: event.title,
      when,
      kind: event.kind,
      reason: `Offered because ${classification.reason}.`,
      memoryTitle: event.title.length > 80 ? `${event.title.slice(0, 77)}…` : event.title,
      memoryContent: lines.join('\n'),
      people,
      place: event.location || null,
      timeZone: event.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
      allDay: event.allDay,
    };
  }

  /** Contacts named in the title or description — full names only. */
  peopleIn(event: { title: string; description: string }): string[] {
    const contacts = this.contactsService?.list() ?? [];
    const text = `${event.title} ${event.description}`;
    const found: string[] = [];
    for (const contact of contacts) {
      if (contact.excluded) continue;
      const tokens = nameTokens(contact.name);
      if (tokens.length < 2) continue;
      if (new RegExp(`\\b${contact.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)) {
        found.push(contact.name);
      }
    }
    return found.slice(0, 5);
  }

  async markProposed(eventId: string): Promise<void> {
    const event = getEvent(eventId);
    if (!event || event.proposalState !== 'none') return;
    await saveEvent({ ...event, proposalState: 'proposed' });
  }

  /**
   * Turn a proposal into a memory.
   *
   * The user is the author of this memory: `sourceId` says where the facts came
   * from, and the content says the event was *scheduled*, so no later answer can
   * present it as a completed meeting.
   */
  async approveProposal(eventId: string): Promise<{ ok: boolean; memory: Memory | null; error: string | null }> {
    if (!this.memoryService) return { ok: false, memory: null, error: 'The memory service is not available.' };
    const event = getEvent(eventId);
    if (!event) return { ok: false, memory: null, error: 'That calendar entry is no longer in the mirror.' };
    if (event.memoryId) {
      const existing = ((await this.memoryService.list()) as Memory[]).find((memory) => memory.id === event.memoryId);
      if (existing) return { ok: true, memory: existing, error: null };
    }
    const proposal = this.toProposal(event);
    try {
      const memory = (await this.memoryService.create({
        title: proposal.memoryTitle,
        content: proposal.memoryContent,
        type: 'event',
        tags: ['calendar', event.calendarName, event.kind].filter(Boolean),
        memoryDate: event.startIso,
        location: event.location || undefined,
        sourceId: 'calendar',
        sourceLabel: event.calendarName,
        isPinned: false,
      } as never)) as Memory;
      await saveEvent({ ...event, proposalState: 'approved', memoryId: memory.id });
      this.notify();
      return { ok: true, memory, error: null };
    } catch (error) {
      return {
        ok: false,
        memory: null,
        error: error instanceof Error ? error.message : 'That event could not be saved as a memory.',
      };
    }
  }

  async rejectProposal(eventId: string): Promise<void> {
    const event = getEvent(eventId);
    if (!event) return;
    await saveEvent({ ...event, proposalState: 'rejected' });
    this.notify();
  }

  /* ---------------- answering questions ---------------- */

  /**
   * Find the events a question is about.
   *
   * Scoring is on words the question actually contains: title terms, location,
   * a confirmed contact name, a project name that also appears in a memory. A
   * question with no date window gets the next two weeks, and the window is always
   * returned so the answer can show which time zone and which days it used.
   */
  answerQuestion(question: string, now = new Date()): QuestionAnswer {
    const parsedWindow = parseWindow(question, now);
    const window = parsedWindow ?? defaultWindow(now);
    const text = question.toLowerCase();
    const stop = new Set([
      'what','when','where','which','who','is','are','was','were','my','me','i','the','a','an','of','for','on','in','at','to',
      'do','does','did','have','has','any','and','or','about','with','show','list','tell','next','this','week','month','today',
      'tomorrow','meetings','meeting','appointment','appointments','events','event','deadline','deadlines','dates','date',
      'schedule','calendar','upcoming','important','involving','project','projects','all','there','it','that','these','those',
      'afternoon','morning','evening','tonight','day','days',
    ]);
    const terms = text
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((term) => term.length > 2 && !stop.has(term) && !/^\d+$/.test(term));

    const wantsPeople = /\b(involving|with|about|meeting with|appointment with)\b/.test(text);
    const contacts = this.contactsService?.list().filter((contact) => !contact.excluded) ?? [];
    const namedPeople = contacts.filter((contact) => {
      const tokens = nameTokens(contact.name);
      if (tokens.length === 0) return false;
      if (tokens.length >= 2) return new RegExp(`\\b${contact.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(question);
      return tokens[0].length >= 4 && new RegExp(`\\b${tokens[0]}\\b`, 'i').test(question);
    });

    const candidates = eventsBetween(window.fromIso, window.toIso).filter((event) => event.status !== 2);
    const hits: CalendarSearchHit[] = [];
    for (const event of candidates) {
      const haystack = `${event.title} ${event.description} ${event.location} ${event.calendarName}`.toLowerCase();
      const matched: string[] = [];
      let score = 0;
      for (const term of terms) {
        if (haystack.includes(term)) {
          score += event.title.toLowerCase().includes(term) ? 12 : 6;
          matched.push(term);
        }
      }
      const people: string[] = [];
      for (const contact of namedPeople) {
        if (haystack.includes(contact.name.toLowerCase())) {
          score += wantsPeople ? 40 : 25;
          people.push(contact.name);
          matched.push(contact.name);
        }
      }
      // A question with no recognisable terms but an explicit date window means
      // "everything in that window".
      const dateQuestion = parsedWindow !== null && terms.length === 0;
      if (dateQuestion) score += 5;
      if (score === 0) continue;
      hits.push({ event, score, matched: [...new Set(matched)], people });
    }

    hits.sort((a, b) => b.score - a.score || a.event.startMs - b.event.startMs);
    const calendarsUsed = [...new Set(hits.map((hit) => hit.event.calendarName))];
    return {
      window,
      hits,
      clarify: window.ambiguous ? window.clarify : null,
      calendarsUsed,
    };
  }

  /** What a user can do about the state of things, in plain words. */
  async stats(): Promise<CalendarStats> {
    await this.init();
    const base = calendarStatsBase();
    const all = listEvents();
    return {
      ...base,
      selectedCalendars: listCalendars().filter((row) => row.selected).length,
      totalCalendars: listCalendars().length,
      proposed: all.filter((event) => event.proposalState === 'proposed' || event.proposalState === 'none').length,
      approved: all.filter((event) => event.proposalState === 'approved').length,
    };
  }

  /** Forget the mirror. Calendars and events themselves are untouched. */
  async clearMirror(): Promise<boolean> {
    const ok = await clearEvents();
    const rows = listCalendars().map((row) => ({ ...row, selected: false, lastReadAt: null }));
    await saveCalendars(rows);
    await recordSync({
      source: 'calendar',
      lastSyncAt: null,
      windowFromIso: null,
      windowToIso: null,
      events: 0,
      calendars: rows.length,
      lastError: null,
      removedSinceLastSync: 0,
    });
    this.notify();
    return ok;
  }

  storageStrategy(): 'indexeddb' | 'memory' {
    return calendarStrategy();
  }
}
