/**
 * Timeline — a visual history of the user's life.
 *
 * Every item here is *derived* from a record that already exists in local
 * storage (a memory or a reminder). Nothing is copied, scanned or invented.
 *
 * Two dates are shown side by side and never confused:
 *   • event date  — when the thing happened / is due (may be unknown)
 *   • added date  — when the record was captured
 *
 * Records without an event date sit in a clearly labelled "Date unknown"
 * section; the app never back-fills a date from the created timestamp.
 * "Upcoming" is decided by the clock, so a past record can never appear there.
 */

import { useCallback, useMemo, useState } from 'react';
import {
  ArrowDownUp,
  ArrowUpRight,
  BellRing,
  CalendarDays,
  CalendarHeart,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { safeExternalUrl } from '../lib/urls';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Header } from '../components/chrome';
import { Button, DemoBadge, EmptyState, Sheet } from '../components/ui';
import {
  DateNavigator,
  DaySeparator,
  EventCard,
  GroupHeading,
  MonthCalendar,
  UpcomingCard,
  WeekStrip,
} from '../components/timeline';
import { EVENT_FILTERS, eventTypeMeta } from '../lib/events';
import {
  DEFAULT_FILTERS,
  addDays,
  buildTimelineEvents,
  dayKey,
  eventCountsByDay,
  filterTimelineEvents,
  formatAddedDate,
  formatEventDate,
  formatFullDate,
  groupTimelineEvents,
  relatedEvents,
  relativeEventLabel,
  monthGrid,
  startOfDay,
  startOfMonth,
  startOfWeek,
  type RangePreset,
  type SortDirection,
  type TimelineEvent,
  type TimelineFilters,
} from '../lib/timeline';

type View = 'day' | 'week' | 'month';

const VIEWS: { id: View; label: string }[] = [
  { id: 'day', label: 'Day' },
  { id: 'week', label: 'Week' },
  { id: 'month', label: 'Month' },
];

const RANGES: { id: RangePreset; label: string }[] = [
  { id: 'any', label: 'Any time' },
  { id: 'today', label: 'Today' },
  { id: 'week', label: 'This week' },
  { id: 'month', label: 'This month' },
  { id: 'year', label: 'This year' },
  { id: 'custom', label: 'Custom' },
];

function toInputDate(iso: string | null): string {
  return iso ? dayKey(iso) : '';
}

export default function Timeline() {
  const { memories, reminders, openMemory, openAddMemory, addReminderFor, navigate, refresh, toast } =
    useApp();

  const [view, setView] = useState<View>('month');
  const [selected, setSelected] = useState<Date>(() => startOfDay(new Date()));
  const [calendarMonth, setCalendarMonth] = useState<Date>(() => startOfMonth(new Date()));
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<TimelineFilters>(DEFAULT_FILTERS);
  const [sort, setSort] = useState<SortDirection>('newest');
  const [dateFilter, setDateFilter] = useState<string | null>(null);
  const [detail, setDetail] = useState<TimelineEvent | null>(null);
  const [editingDate, setEditingDate] = useState(false);
  const [dateDraft, setDateDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const now = new Date();
  const allEvents = useMemo(() => buildTimelineEvents(memories, reminders), [memories, reminders]);
  const counts = useMemo(() => eventCountsByDay(allEvents), [allEvents]);

  const matching = useMemo(
    () => filterTimelineEvents(allEvents, filters, query, now),
    // `now` is intentionally recomputed per render; the filter depends on the
    // current clock (today / this week / this month presets).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allEvents, filters, query],
  );

  /** Feed scope: a picked calendar date, or the current day / week. */
  const scoped = useMemo(() => {
    if (dateFilter) return matching.filter((e) => e.eventAt && dayKey(e.eventAt) === dateFilter);
    if (view === 'day') {
      const key = dayKey(selected);
      return matching.filter((e) => e.eventAt && dayKey(e.eventAt) === key);
    }
    if (view === 'week') {
      const from = startOfWeek(selected).getTime();
      const to = from + 7 * 86_400_000;
      return matching.filter((e) => {
        if (!e.eventAt) return false;
        const t = startOfDay(e.eventAt).getTime();
        return t >= from && t < to;
      });
    }
    // Month view is the full overview: every record, grouped chronologically.
    return matching;
  }, [matching, dateFilter, view, selected]);

  const upcomingAll = useMemo(
    () => matching.filter((e) => e.eventAt && new Date(e.eventAt).getTime() > now.getTime()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [matching],
  );

  // The month overview keeps future records in the Upcoming block; the day and
  // week views cover specific dates, so a record scheduled later that day must
  // stay in its day instead of disappearing into a global list.
  const upcomingInFeed = view !== 'month' || Boolean(dateFilter);

  const feed = useMemo(() => {
    const upcomingIds = new Set(upcomingAll.map((e) => e.id));
    const base = upcomingInFeed ? scoped : scoped.filter((e) => !upcomingIds.has(e.id));
    const grouped = groupTimelineEvents(base, now, { upcomingInFeed });
    if (sort === 'oldest') {
      const flipped = grouped.groups
        .filter((g) => g.key !== 'unknown')
        .reverse()
        .map((g) => ({ ...g, items: [...g.items].reverse() }));
      const unknown = grouped.groups.filter((g) => g.key === 'unknown');
      return { groups: [...flipped, ...unknown] };
    }
    return { groups: grouped.groups };
  }, [scoped, upcomingAll, upcomingInFeed, sort, now]);

  const totalCount = memories.length + reminders.length;
  const showUpcoming = view === 'month' && !dateFilter && upcomingAll.length > 0;
  const filteredActive =
    query.trim().length > 0 || filters.type !== 'all' || filters.range !== 'any' || Boolean(dateFilter);

  const jumpToDate = useCallback((date: Date) => {
    setSelected(startOfDay(date));
    setCalendarMonth(startOfMonth(date));
    setDateFilter(dayKey(date));
  }, []);

  const goToday = useCallback(() => {
    const today = startOfDay(new Date());
    setSelected(today);
    setCalendarMonth(startOfMonth(today));
    setDateFilter(null);
    setView('month');
  }, []);

  const clearFilters = () => {
    setQuery('');
    setFilters(DEFAULT_FILTERS);
    setDateFilter(null);
    setSort('newest');
  };

  const changeType = (id: TimelineFilters['type']) =>
    setFilters((f) => ({ ...f, type: id }));

  const changeRange = (range: RangePreset) =>
    setFilters((f) => ({ ...f, range, from: range === 'custom' ? f.from : undefined, to: range === 'custom' ? f.to : undefined }));

  const openDetail = (event: TimelineEvent) => {
    setDetail(event);
    setEditingDate(false);
    setConfirmDelete(false);
    setDateDraft(toInputDate(event.eventAt));
  };

  const closeDetail = () => {
    setDetail(null);
    setEditingDate(false);
    setConfirmDelete(false);
  };

  const openSource = (event: TimelineEvent) => {
    closeDetail();
    if (event.kind === 'memory') openMemory(event.sourceId);
    else navigate('reminders');
  };

  const openRelated = (event: TimelineEvent) => {
    closeDetail();
    if (event.kind === 'memory') openMemory(event.sourceId);
    else navigate('reminders');
  };

  /** Save an edited event date back to the original record. */
  const saveDate = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      if (detail.kind === 'memory') {
        await services.memories.update(detail.sourceId, {
          memoryDate: dateDraft ? new Date(`${dateDraft}T09:00:00`).toISOString() : undefined,
        });
      } else {
        const existing = detail.reminder;
        const time = existing ? new Date(existing.dueAt) : new Date();
        const next = dateDraft ? new Date(`${dateDraft}T${String(time.getHours()).padStart(2, '0')}:${String(time.getMinutes()).padStart(2, '0')}:00`) : new Date();
        await services.reminders.update(detail.sourceId, { dueAt: next.toISOString() });
      }
      await refresh();
      toast(dateDraft ? 'Event date updated' : 'Event date cleared');
      setEditingDate(false);
      closeDetail();
    } catch {
      toast('Could not update this record', 'error');
    } finally {
      setBusy(false);
    }
  };

  const deleteRecord = async () => {
    if (!detail) return;
    setBusy(true);
    try {
      if (detail.kind === 'memory') await services.memories.remove(detail.sourceId);
      else await services.reminders.remove(detail.sourceId);
      await refresh();
      toast(detail.kind === 'memory' ? 'Memory deleted' : 'Reminder deleted');
      closeDetail();
    } catch {
      toast('Could not delete this record', 'error');
    } finally {
      setBusy(false);
    }
  };

  const completeReminder = async () => {
    if (!detail || detail.kind !== 'reminder') return;
    setBusy(true);
    try {
      await services.reminders.complete(detail.sourceId);
      await refresh();
      toast('Reminder completed');
      closeDetail();
    } catch {
      toast('Could not complete this reminder', 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleImportant = async () => {
    if (!detail || detail.kind !== 'memory' || !detail.memory) return;
    setBusy(true);
    try {
      await services.memories.update(detail.sourceId, {
        isImportant: !detail.memory.isImportant,
        isFavorite: !detail.memory.isImportant,
      });
      await refresh();
      toast(detail.memory.isImportant ? 'Removed from important' : 'Marked important');
      closeDetail();
    } catch {
      toast('Could not update this memory', 'error');
    } finally {
      setBusy(false);
    }
  };

  const related = useMemo(
    () => (detail ? relatedEvents(detail, allEvents) : []),
    [detail, allEvents],
  );

  const weekFrom = startOfWeek(selected);
  const weekTo = addDays(weekFrom, 6);
  const monthStats = useMemo(() => {
    const { days } = monthGrid(calendarMonth);
    let filled = 0;
    for (let i = 1; i <= days; i += 1) {
      const d = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), i);
      if ((counts.get(dayKey(d)) ?? 0) > 0) filled += 1;
    }
    return filled;
  }, [calendarMonth, counts]);

  function openAddMemoryFor(event: TimelineEvent) {
    closeDetail();
    addReminderFor(event.sourceId);
  }

  const dMeta = detail ? eventTypeMeta(detail.type) : null;

  return (
    <div className="screen tlx-screen">
      <Header title="Your Timeline">
        {totalCount > 0 && (
          <button
            className={`icon-btn ${searchOpen ? 'active' : ''}`}
            onClick={() => setSearchOpen((v) => !v)}
            aria-label="Search timeline"
            aria-pressed={searchOpen}
          >
            <Search size={18} />
          </button>
        )}
        <button
          className={`icon-btn ${view === 'month' ? 'active' : ''}`}
          onClick={() => {
            setView('month');
            setCalendarMonth(startOfMonth(selected));
          }}
          aria-label="Calendar navigation"
          aria-pressed={view === 'month'}
        >
          <CalendarDays size={18} />
        </button>
      </Header>

      <div className="screen-body tlx-body">
        <div className="tlx-hero">
          <p className="tlx-sub">Every moment, in its place.</p>
          <div className="tlx-hero-row">
            <span className="tlx-today-date">
              <CalendarHeart size={14} />
              {formatFullDate(now)}
            </span>
            <span className="tlx-total">
              {totalCount} {totalCount === 1 ? 'record' : 'records'} on this device
            </span>
          </div>
        </div>

        {totalCount > 0 && (
          <>
          {searchOpen && (
            <div className="tlx-search">
              <Search size={16} />
              <input
                className="input tlx-search-input"
                placeholder="Search titles, categories, tags…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Search timeline"
                autoFocus
              />
              {query && (
                <button className="icon-btn small" onClick={() => setQuery('')} aria-label="Clear search">
                  <X size={15} />
                </button>
              )}
            </div>
          )}

          <div className="tlx-controls">
            <div className="tlx-seg" role="tablist" aria-label="Timeline view">
              {VIEWS.map((v) => (
                <button
                  key={v.id}
                  role="tab"
                  aria-selected={view === v.id}
                  className={`tlx-seg-btn ${view === v.id ? 'active' : ''}`}
                  onClick={() => {
                    setView(v.id);
                    if (v.id !== 'month') setDateFilter(null);
                  }}
                >
                  {v.label}
                </button>
              ))}
            </div>
            <button
              className="icon-btn tlx-sort"
              onClick={() => setSort((s) => (s === 'newest' ? 'oldest' : 'newest'))}
              aria-label={sort === 'newest' ? 'Sort oldest first' : 'Sort newest first'}
              title={sort === 'newest' ? 'Newest first' : 'Oldest first'}
            >
              <ArrowDownUp size={16} />
            </button>
          </div>

          <div className="tlx-scroll-row">
            <div className="chip-row">
              {EVENT_FILTERS.map((f) => (
                <button
                  key={f.id}
                  className={`chip ${filters.type === f.id ? 'active' : ''}`}
                  onClick={() => changeType(f.id)}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="tlx-scroll-row">
            <div className="chip-row">
              {RANGES.map((r) => (
                <button
                  key={r.id}
                  className={`chip ghost ${filters.range === r.id ? 'active' : ''}`}
                  onClick={() => changeRange(r.id)}
                >
                  {r.label}
                </button>
              ))}
              <span className="tlx-sort-label">{sort === 'newest' ? 'Newest first' : 'Oldest first'}</span>
            </div>
          </div>

          {filters.range === 'custom' && (
            <div className="tlx-range">
              <label>
                <span>From</span>
                <input
                  type="date"
                  className="input"
                  value={filters.from ?? ''}
                  onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value }))}
                  aria-label="From date"
                />
              </label>
              <label>
                <span>To</span>
                <input
                  type="date"
                  className="input"
                  value={filters.to ?? ''}
                  onChange={(e) => setFilters((f) => ({ ...f, to: e.target.value }))}
                  aria-label="To date"
                />
              </label>
            </div>
          )}

          {dateFilter && (
            <div className="tlx-active-date">
              <span>
                Showing <strong>{formatEventDate(`${dateFilter}T09:00:00`)}</strong>
              </span>
              <button className="tlx-clear-date" onClick={() => setDateFilter(null)}>
                <X size={13} /> Clear date
              </button>
            </div>
          )}

          {view === 'month' && (
            <MonthCalendar
              month={calendarMonth}
              selected={selected}
              counts={counts}
              onSelectDate={jumpToDate}
              onPrevMonth={() => setCalendarMonth(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, 1))}
              onNextMonth={() => setCalendarMonth(new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 1))}
              onToday={goToday}
            />
          )}

          {view === 'week' && (
            <div className="tlx-week">
              <div className="tlx-daynav">
                <button className="icon-btn" onClick={() => setSelected(addDays(selected, -7))} aria-label="Previous week">
                  <ChevronLeft size={17} />
                </button>
                <div className="tlx-daynav-center">
                  <strong>
                    {weekFrom.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} –{' '}
                    {weekTo.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
                  </strong>
                  <span>{weekFrom.getFullYear()}</span>
                </div>
                <button className="icon-btn" onClick={() => setSelected(addDays(selected, 7))} aria-label="Next week">
                  <ChevronRight size={17} />
                </button>
                <button className="tlx-today-btn" onClick={() => setSelected(startOfDay(new Date()))}>
                  Today
                </button>
              </div>
              <WeekStrip selected={selected} onSelect={jumpToDate} counts={counts} />
            </div>
          )}

          {view === 'day' && (
            <div className="tlx-dayview">
              <DateNavigator date={selected} onChange={(d) => { setSelected(d); setCalendarMonth(startOfMonth(d)); }} />
            </div>
          )}

          {view === 'month' && monthStats > 0 && (
            <p className="tlx-cal-hint">
              {monthStats} {monthStats === 1 ? 'day has' : 'days have'} records in{' '}
              {calendarMonth.toLocaleDateString(undefined, { month: 'long' })}. Tap a date to filter the timeline below.
            </p>
          )}

          {showUpcoming && (
            <section className="tlx-upcoming" aria-label="Upcoming">
              <div className="tlx-section-head">
                <h3>
                  <Clock3 size={15} /> Upcoming
                </h3>
                <span className="tlx-group-count">{upcomingAll.length}</span>
              </div>
              <p className="tlx-section-sub">Scheduled after now — appointments, dates, deadlines and reminders.</p>
              <div className="tlx-up-list">
                {upcomingAll.map((event) => (
                  <UpcomingCard key={event.id} event={event} onOpen={openDetail} />
                ))}
              </div>
            </section>
          )}

          </>
        )}

        {totalCount === 0 ? (
          <EmptyState
            icon={<CalendarHeart size={26} />}
            title="Your story starts here."
            body="Everything you save — notes, receipts, bookings, appointments and documents — appears here in chronological order, with the date it happened and the date you added it."
            action={
              <div className="tlx-empty-actions">
                <Button size="sm" onClick={() => openAddMemory('choose')}>
                  <Plus size={15} /> Add memory
                </Button>
                <Button size="sm" variant="secondary" onClick={() => navigate('add-reminder')}>
                  <BellRing size={15} /> Add reminder
                </Button>
              </div>
            }
          />
        ) : feed.groups.length === 0 ? (
          <div className="tlx-none">
            <div className="tlx-none-icon">
              <Search size={22} />
            </div>
            <h3>
              {dateFilter
                ? 'Nothing saved on this date'
                : view === 'day'
                  ? 'Nothing saved on this day'
                  : view === 'week'
                    ? 'Nothing saved this week'
                    : 'No events match'}
            </h3>
            <p>
              {filteredActive
                ? 'Try another filter, a different date, or search for something else.'
                : 'Records you add will show up here with the date they happened.'}
            </p>
            <div className="tlx-empty-actions">
              {filteredActive ? (
                <Button size="sm" variant="secondary" onClick={clearFilters}>
                  Clear filters
                </Button>
              ) : (
                <Button size="sm" onClick={() => openAddMemory('choose')}>
                  <Plus size={15} /> Add memory
                </Button>
              )}
            </div>
          </div>
        ) : (
          <div className="tlx-feed">
            {feed.groups.map((group) => {
              let lastDay = '';
              return (
                <section key={group.key} className="tlx-group" data-group={group.key}>
                  <GroupHeading label={group.label} count={group.items.length} hint={group.hint} />
                  <div className="tlx-rail">
                    {group.items.map((event) => {
                      const key = event.eventAt ? dayKey(event.eventAt) : '';
                      const newDay = key && key !== lastDay;
                      lastDay = key;
                      return (
                        <div key={event.id} className="tlx-slot">
                          {newDay && (
                            <DaySeparator
                              date={event.eventAt!}
                              sublabel={
                                startOfDay(event.eventAt!).getTime() > startOfDay(now).getTime()
                                  ? relativeEventLabel(event.eventAt!)
                                  : undefined
                              }
                              count={feed.groups
                                .flatMap((g) => g.items)
                                .filter((e) => e.eventAt && dayKey(e.eventAt) === key).length}
                            />
                          )}
                          <EventCard event={event} onOpen={openDetail} />
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}

        <p className="tl-foot">
          Built from records stored on this device. Nothing is imported, scanned or filled in for you.
        </p>
      </div>

      <Sheet open={Boolean(detail)} onClose={closeDetail} title="Event details">
        {detail && dMeta && (
          <div className="tlx-detail">
            <div className="tlx-detail-head">
              <span className="tlx-detail-icon" style={{ background: dMeta.tint, color: dMeta.accent }}>
                {dMeta.icon}
              </span>
              <div>
                <h3>{detail.title}</h3>
                <span className="tlx-detail-type">{dMeta.label}</span>
              </div>
              {detail.isDemo && <DemoBadge />}
            </div>

            <dl className="tlx-facts">
              <div>
                <dt>Event date</dt>
                <dd>
                  {detail.eventAt ? (
                    formatEventDate(detail.eventAt, detail.kind === 'reminder')
                  ) : (
                    <span className="tlx-muted">Not saved for this record</span>
                  )}
                </dd>
              </div>
              <div>
                <dt>Added</dt>
                <dd>{formatAddedDate(detail.addedAt)}</dd>
              </div>
              <div>
                <dt>Category</dt>
                <dd>{detail.categoryLabel}</dd>
              </div>
              <div>
                <dt>Source</dt>
                <dd>{detail.source}</dd>
              </div>
              {detail.tags.length > 0 && (
                <div>
                  <dt>Tags</dt>
                  <dd className="tlx-detail-tags">
                    {detail.tags.map((tag) => (
                      <span key={tag} className="badge badge-muted">
                        {tag}
                      </span>
                    ))}
                  </dd>
                </div>
              )}
            </dl>

            {detail.description && <p className="tlx-detail-desc">{detail.description}</p>}

            {safeExternalUrl(detail.memory?.url) && (
              <a
                className="tlx-detail-link"
                href={safeExternalUrl(detail.memory?.url) ?? undefined}
                target="_blank"
                rel="noreferrer noopener"
              >
                <ArrowUpRight size={14} /> Open original link
              </a>
            )}

            {detail.memory?.documentName && (
              <p className="tlx-detail-note">Attached reference: {detail.memory.documentName}</p>
            )}

            {related.length > 0 && (
              <section className="tlx-related">
                <h4>Related records</h4>
                <div className="tlx-related-list">
                  {related.map(({ event, reason }) => (
                    <button key={event.id} className="tlx-related-item" onClick={() => openRelated(event)}>
                      <span className="tlx-related-icon" style={{ color: eventTypeMeta(event.type).accent }}>
                        {eventTypeMeta(event.type).icon}
                      </span>
                      <span className="tlx-related-body">
                        <span>{event.title}</span>
                        <em>
                          {event.eventAt ? formatEventDate(event.eventAt) : 'No event date'} · {reason}
                        </em>
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {editingDate && (
              <div className="tlx-edit">
                <label className="tlx-edit-label">
                  {detail.kind === 'memory' ? 'Event date for this memory' : 'New due date'}
                  <input
                    type="date"
                    className="input"
                    value={dateDraft}
                    onChange={(e) => setDateDraft(e.target.value)}
                    aria-label="Event date"
                  />
                </label>
                <p className="field-hint">
                  Leave it empty to clear the date. The record keeps showing the day it was added.
                </p>
                <div className="tlx-detail-actions">
                  <Button size="sm" onClick={saveDate} disabled={busy}>
                    Save date
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditingDate(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {confirmDelete ? (
              <div className="tlx-confirm">
                <p>
                  Delete “{detail.title}” permanently? This removes the original{' '}
                  {detail.kind === 'memory' ? 'memory' : 'reminder'} from this device.
                </p>
                <div className="tlx-detail-actions">
                  <Button size="sm" variant="danger" onClick={deleteRecord} disabled={busy}>
                    <Trash2 size={14} /> Delete permanently
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                    Keep it
                  </Button>
                </div>
              </div>
            ) : (
              <div className="tlx-detail-actions">
                <Button size="sm" onClick={() => openSource(detail)}>
                  {detail.kind === 'memory' ? 'Open memory' : 'Manage reminder'}
                </Button>
                {detail.kind === 'memory' && (
                  <>
                    <Button size="sm" variant="secondary" onClick={() => openAddMemoryFor(detail)}>
                      <BellRing size={14} /> Add reminder
                    </Button>
                    <Button size="sm" variant="secondary" onClick={toggleImportant} disabled={busy}>
                      {detail.memory?.isImportant ? 'Unstar' : 'Star'}
                    </Button>
                  </>
                )}
                {detail.kind === 'reminder' && detail.reminder?.status !== 'completed' && (
                  <Button size="sm" variant="secondary" onClick={completeReminder} disabled={busy}>
                    <Check size={14} /> Complete
                  </Button>
                )}
                <Button size="sm" variant="secondary" onClick={() => setEditingDate((v) => !v)}>
                  <Pencil size={14} /> Edit date
                </Button>
                <Button size="sm" variant="ghost" className="tlx-danger" onClick={() => setConfirmDelete(true)}>
                  <Trash2 size={14} /> Delete
                </Button>
              </div>
            )}
          </div>
        )}
      </Sheet>
    </div>
  );
}
