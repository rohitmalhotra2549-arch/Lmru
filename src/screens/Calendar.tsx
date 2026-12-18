/**
 * Calendar — opt in per calendar, sync a window, review what could become a memory.
 *
 * The order on this screen is the order of the rules: first what LMRU may read
 * (per-calendar switches, all off by default), then what it read (the mirror), then
 * what it *proposes* to remember. A proposal is not a memory: it becomes one only
 * when the user presses "Save as memory", and the memory it creates says the event
 * was scheduled rather than that it happened.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, Clock, MapPin, RefreshCw, ShieldCheck } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Header } from '../components/chrome';
import { Button, EmptyState, Sheet, Toggle } from '../components/ui';
import { describeSlot, localZoneLabel } from '../services/calendar/range';
import type { CalendarStats, EventProposal, StoredCalendar, StoredEvent } from '../services/calendar/types';
import type { PermissionReport } from '../services/native/types';

type Tab = 'calendars' | 'events' | 'memories';

const KIND_LABEL: Record<string, string> = {
  meeting: 'Meeting',
  appointment: 'Appointment',
  deadline: 'Deadline',
  birthday: 'Birthday',
  'important-date': 'Important date',
  'project-event': 'Project event',
  event: 'Event',
};

function stateChip(event: StoredEvent): string {
  if (event.status === 2) return 'cancelled in calendar';
  if (event.status === 0) return 'tentative';
  return event.startMs > Date.now() ? 'scheduled' : 'was scheduled';
}

export default function Calendar() {
  const { toast, goBack, openMemory } = useApp();

  const [tab, setTab] = useState<Tab>('calendars');
  const [capability, setCapability] = useState<Awaited<ReturnType<typeof services.calendar.capability>> | null>(null);
  const [, setPermission] = useState<PermissionReport | null>(null);
  const [calendars, setCalendars] = useState<StoredCalendar[]>([]);
  const [events, setEvents] = useState<StoredEvent[]>([]);
  const [proposals, setProposals] = useState<EventProposal[]>([]);
  const [stats, setStats] = useState<CalendarStats | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [lastSync, setLastSync] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [cap, rows, list, props, state] = await Promise.all([
      services.calendar.capability(),
      Promise.resolve(services.calendar.calendars()),
      Promise.resolve(services.calendar.events()),
      Promise.resolve(services.calendar.proposals()),
      services.calendar.stats(),
    ]);
    setCapability(cap);
    setCalendars(rows);
    setEvents(list);
    setProposals(props);
    setStats(state);
    setLastSync(state.lastSyncAt);
    setLastError(state.lastError);
  }, []);

  useEffect(() => {
    void reload();
    const off = services.calendar.onChange(() => void reload());
    return off;
  }, [reload]);

  const readable = capability?.canRead === true;
  const selectedCount = calendars.filter((row) => row.selected).length;

  const requestAccess = async () => {
    setBusy(true);
    try {
      const report = await services.calendar.requestPermission();
      setPermission(report);
      if (report?.state === 'granted') {
        toast('Calendar access granted. No calendar is selected yet — choose one below.', 'info');
        await services.calendar.refreshCalendars();
        await reload();
        setTab('calendars');
      } else {
        toast(
          report?.state === 'permanently-denied'
            ? 'Calendar is blocked. Open Android settings to allow it.'
            : 'Calendar access was not granted. Nothing was read.',
          'error',
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const toggleCalendar = async (calendar: StoredCalendar) => {
    const next = await services.calendar.setSelected(calendar.id, !calendar.selected);
    await reload();
    if (next?.selected) {
      toast(`${next.name} is selected. Sync to read it.`, 'info');
    } else if (next) {
      toast(`${next.name} is off — its mirrored events were forgotten.`, 'info');
    }
  };

  const sync = async () => {
    if (selectedCount === 0) {
      toast('Select at least one calendar first.', 'info');
      return;
    }
    setBusy(true);
    try {
      const result = await services.calendar.sync();
      await reload();
      if (result.ok) {
        toast(
          `Read ${result.events} entries from ${result.selected} calendar${result.selected === 1 ? '' : 's'}` +
            (result.removed > 0 ? ` · ${result.removed} no longer in the calendar` : '') +
            (result.truncated ? ' · the read was capped, so this window is partial' : ''),
          result.truncated ? 'info' : 'success',
        );
        if (proposals.length === 0) setTab('events');
      } else {
        toast(result.error ?? 'The calendar could not be read.', 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  const approve = async (proposal: EventProposal) => {
    const result = await services.calendar.approveProposal(proposal.eventId);
    await reload();
    if (result.ok) {
      toast('Saved as a memory. It is marked as scheduled, not as something that happened.', 'success');
    } else {
      toast(result.error ?? 'That proposal could not be saved.', 'error');
    }
  };

  const reject = async (proposal: EventProposal) => {
    await services.calendar.rejectProposal(proposal.eventId);
    await reload();
    toast('Dismissed — this entry will not be offered again.', 'info');
  };

  const grouped = useMemo(() => {
    const buckets = new Map<string, StoredEvent[]>();
    for (const event of events) {
      const key = new Date(event.startIso).toLocaleDateString(undefined, {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
      });
      const list = buckets.get(key) ?? [];
      list.push(event);
      buckets.set(key, list);
    }
    return [...buckets.entries()];
  }, [events]);

  const duplicates = useMemo(() => services.calendar.duplicates(), [events]);

  return (
    <>
      <Header title="Calendar" onBack={goBack} showNotifications={false} />

      <div className="screen">
        <div className="screen-body">
        <div className="src-tabs" role="tablist" aria-label="Calendar sections">
          <button role="tab" aria-selected={tab === 'calendars'} className={`src-tab ${tab === 'calendars' ? 'on' : ''}`} onClick={() => setTab('calendars')}>
            Calendars
          </button>
          <button role="tab" aria-selected={tab === 'events'} className={`src-tab ${tab === 'events' ? 'on' : ''}`} onClick={() => setTab('events')}>
            Entries{events.length > 0 ? ` (${events.length})` : ''}
          </button>
          <button role="tab" aria-selected={tab === 'memories'} className={`src-tab ${tab === 'memories' ? 'on' : ''}`} onClick={() => setTab('memories')}>
            To remember{proposals.length > 0 ? ` (${proposals.length})` : ''}
          </button>
        </div>

        <section className="card" style={{ marginTop: 12 }}>
          <h2 style={{ fontSize: 14, margin: 0 }}>
            <ShieldCheck size={15} style={{ verticalAlign: '-2px', marginRight: 6 }} />
            Read-only, calendar by calendar
          </h2>
          <ul className="subtle" style={{ fontSize: 12, margin: '8px 0 0', paddingLeft: 18, lineHeight: 1.6 }}>
            <li>LMRU can read the calendars you switch on. It cannot create, edit or delete an event.</li>
            <li>Every calendar starts switched off. Granting permission reads nothing by itself.</li>
            <li>Times are shown in {localZoneLabel()}.</li>
            <li>An entry is a plan. LMRU never says a meeting happened — only you can.</li>
          </ul>
          {capability && !capability.available && (
            <p className="subtle" style={{ fontSize: 12, marginTop: 8 }}>
              {capability.reason ?? 'This device has no calendar provider LMRU can read.'}
            </p>
          )}
        </section>

        {tab === 'calendars' && (
          <>
            {!readable ? (
              <EmptyState
                icon={<CalendarDays size={26} />}
                title="Calendar access is needed to read your calendars"
                body="Android will ask once. LMRU reads only the calendars you select, and never writes to them."
                action={
                  <Button onClick={() => void requestAccess()} disabled={busy || !capability?.available}>
                    Allow calendar access
                  </Button>
                }
              />
            ) : (
              <>
                <div className="card" style={{ marginTop: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <strong style={{ fontSize: 13 }}>{selectedCount} of {calendars.length} selected</strong>
                      <p className="subtle" style={{ fontSize: 11, margin: '4px 0 0' }}>
                        {lastSync ? `Last read ${new Date(lastSync).toLocaleString()}` : 'Never read'}
                        {stats ? ` · window ${stats.windowFromIso ? 'set' : 'not set'}` : ''}
                      </p>
                    </div>
                    <Button size="sm" onClick={() => void sync()} disabled={busy || selectedCount === 0}>
                      <RefreshCw size={13} /> Sync now
                    </Button>
                  </div>
                  {lastError && (
                    <p style={{ fontSize: 12, margin: '8px 0 0', color: 'var(--danger)' }}>{lastError}</p>
                  )}
                </div>

                <div className="card" style={{ marginTop: 12, padding: 0 }}>
                  {calendars.length === 0 ? (
                    <p className="subtle" style={{ fontSize: 12, padding: 16, margin: 0 }}>
                      No calendar was reported by this device. Some accounts only publish their calendars after the
                      calendar app has synced once.
                    </p>
                  ) : (
                    calendars.map((calendar) => (
                      <div key={calendar.id} className="row">
                        <span
                          className="avatar"
                          aria-hidden
                          style={{ background: calendar.color || 'var(--surface-2)', color: '#fff' }}
                        >
                          {calendar.name.slice(0, 1).toUpperCase()}
                        </span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <strong style={{ display: 'block', fontSize: 14 }}>{calendar.name}</strong>
                          <span className="subtle" style={{ fontSize: 11 }}>
                            {[calendar.accountName || calendar.accountType, calendar.readOnly ? 'read-only' : null, calendar.timeZone]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </div>
                        <Toggle on={calendar.selected} onChange={() => void toggleCalendar(calendar)} label={`Read ${calendar.name}`} />
                      </div>
                    ))
                  )}
                </div>

                <p className="subtle" style={{ fontSize: 11, marginTop: 10 }}>
                  Switching a calendar off forgets the entries LMRU mirrored from it. Your calendar itself is unchanged.
                </p>

                {duplicates.length > 0 && (
                  <div className="card" style={{ marginTop: 12 }}>
                    <h3 style={{ fontSize: 13, margin: 0 }}>{duplicates.length} entr{duplicates.length === 1 ? 'y' : 'ies'} appear in more than one calendar</h3>
                    <p className="subtle" style={{ fontSize: 11, margin: '6px 0 0' }}>
                      They are shown separately rather than merged, because LMRU cannot know which copy is the real one.
                    </p>
                  </div>
                )}

                <Button variant="ghost" style={{ marginTop: 12 }} onClick={() => setConfirmWipe(true)}>
                  Forget everything read from the calendar
                </Button>
              </>
            )}
          </>
        )}

        {tab === 'events' && (
          <>
            {events.length === 0 ? (
              <EmptyState
                icon={<CalendarDays size={26} />}
                title="Nothing has been read yet"
                body={
                  selectedCount === 0
                    ? 'Choose a calendar on the Calendars tab, then sync. LMRU reads a window around today and never the whole calendar.'
                    : 'No entry was returned for the synced window. That is different from “you have no events” — try syncing again.'
                }
                action={
                  selectedCount > 0 ? (
                    <Button onClick={() => void sync()} disabled={busy}>
                      Sync now
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              grouped.map(([day, list]) => (
                <section key={day} style={{ marginTop: 14 }}>
                  <h2 style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--text-2)', margin: '0 0 6px' }}>
                    {day}
                  </h2>
                  <div className="card" style={{ padding: 0 }}>
                    {list.map((event) => (
                      <div key={event.id} className="row" style={{ alignItems: 'flex-start' }}>
                        <Clock size={14} className="subtle" style={{ marginTop: 3 }} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <strong style={{ display: 'block', fontSize: 14 }}>{event.title}</strong>
                          <span className="subtle" style={{ fontSize: 11 }}>
                            {describeSlot(event.startIso, event.endIso, event.allDay)} · {event.calendarName}
                          </span>
                          {event.location && (
                            <span className="subtle" style={{ display: 'block', fontSize: 11 }}>
                              <MapPin size={10} style={{ verticalAlign: '-1px' }} /> {event.location}
                            </span>
                          )}
                          <span style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                            <span className="chip">{KIND_LABEL[event.kind] ?? event.kind}</span>
                            <span className="chip">{stateChip(event)}</span>
                            {event.rrule && <span className="chip">repeats</span>}
                            {event.memoryId && (
                              <button className="chip ok" onClick={() => openMemory(event.memoryId as string)}>
                                saved as memory
                              </button>
                            )}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              ))
            )}
          </>
        )}

        {tab === 'memories' && (
          <>
            <p className="subtle" style={{ fontSize: 12, marginTop: 12 }}>
              LMRU offers meetings, appointments, deadlines, birthdays and dates as memories. Nothing is saved until you tap
              “Save as memory”, and the saved memory records that the entry was scheduled.
            </p>
            {proposals.length === 0 ? (
              <EmptyState
                icon={<CalendarDays size={26} />}
                title="Nothing to offer"
                body={
                  events.length === 0
                    ? 'Sync a calendar first.'
                    : 'No upcoming entry looks like something worth remembering. Plain blocks and generic entries are left alone.'
                }
              />
            ) : (
              proposals.map((proposal) => (
                <div key={proposal.eventId} className="card" style={{ marginTop: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                    <h3 style={{ fontSize: 14, margin: 0 }}>{proposal.title}</h3>
                    <span className="chip">{KIND_LABEL[proposal.kind] ?? proposal.kind}</span>
                  </div>
                  <p className="subtle" style={{ fontSize: 12, margin: '6px 0 0' }}>
                    {proposal.when} · {proposal.timeZone}
                  </p>
                  <p className="subtle" style={{ fontSize: 11, margin: '6px 0 0' }}>{proposal.reason}</p>
                  {proposal.people.length > 0 && (
                    <p className="subtle" style={{ fontSize: 11, margin: '4px 0 0' }}>
                      People named: {proposal.people.join(', ')}
                    </p>
                  )}
                  <details style={{ marginTop: 8 }}>
                    <summary className="subtle" style={{ fontSize: 11, cursor: 'pointer' }}>
                      What the memory would say
                    </summary>
                    <pre
                      className="subtle"
                      style={{ fontSize: 11, whiteSpace: 'pre-wrap', margin: '6px 0 0', fontFamily: 'inherit' }}
                    >
                      {proposal.memoryContent}
                    </pre>
                  </details>
                  <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                    <Button size="sm" onClick={() => void approve(proposal)}>
                      Save as memory
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => void reject(proposal)}>
                      Not useful
                    </Button>
                  </div>
                </div>
              ))
            )}
          </>
        )}
        </div>
      </div>

      <Sheet open={confirmWipe} onClose={() => setConfirmWipe(false)} title="Forget the calendar mirror?">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          This deletes the entries LMRU copied, deselects every calendar and resets the sync time. Memories you already
          saved from the calendar stay, with their provenance intact. Your actual calendar is not changed.
        </p>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button
            onClick={async () => {
              setConfirmWipe(false);
              await services.calendar.clearMirror();
              await reload();
              toast('The calendar mirror was cleared.', 'success');
            }}
          >
            Forget it
          </Button>
          <Button variant="ghost" onClick={() => setConfirmWipe(false)}>
            Cancel
          </Button>
        </div>
      </Sheet>
    </>
  );
}
