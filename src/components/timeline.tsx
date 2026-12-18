/**
 * Presentational pieces for the Timeline: event cards on the vertical rail,
 * day separators, the upcoming strip, the week strip and the month calendar.
 */

import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { TimelineEvent } from '../lib/timeline';
import {
  addDays,
  dayKey,
  formatAddedDate,
  formatEventDate,
  monthGrid,
  relativeEventLabel,
  startOfDay,
  weekDays,
} from '../lib/timeline';
import { eventTypeMeta, reminderEventIcon } from '../lib/events';
import { DemoBadge } from './ui';

const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

/* ---------------- event card ---------------- */

export function EventCard({
  event,
  onOpen,
  showRail = true,
  compact = false,
}: {
  event: TimelineEvent;
  onOpen: (event: TimelineEvent) => void;
  showRail?: boolean;
  compact?: boolean;
}) {
  const meta = eventTypeMeta(event.type);
  const isReminder = event.kind === 'reminder';
  const overdue =
    isReminder && event.reminder?.status !== 'completed' &&
    event.eventAt !== null && new Date(event.eventAt).getTime() < Date.now();

  return (
    <div className={`tlx-item ${showRail ? 'on-rail' : ''}`}>
      {showRail && (
        <span className="tlx-node" style={{ borderColor: meta.accent, background: `${meta.tint}` }}>
          <span style={{ color: meta.accent }}>
            {isReminder ? reminderEventIcon(event.reminder!) : meta.icon}
          </span>
        </span>
      )}
      <button className={`tlx-card ${compact ? 'compact' : ''}`} onClick={() => onOpen(event)}>
        <span className="tlx-card-head">
          <span className="tlx-title">{event.title}</span>
          {event.isDemo && <DemoBadge />}
        </span>

        {event.description && !compact && (
          <span className="tlx-desc">{event.description}</span>
        )}

        <span className="tlx-meta">
          <span className="tlx-type" style={{ background: meta.tint, color: meta.accent }}>
            {meta.icon}
            {meta.short}
          </span>
          {event.eventAt ? (
            <span className="tlx-date">{formatEventDate(event.eventAt)}</span>
          ) : (
            <span className="tlx-date unknown">No event date</span>
          )}
          {overdue && <span className="tlx-flag overdue">Overdue</span>}
          {isReminder && event.reminder?.status === 'completed' && (
            <span className="tlx-flag done">Completed</span>
          )}
          {event.isImportant && !isReminder && <span className="tlx-flag star">Important</span>}
        </span>

        {!compact && (
          <span className="tlx-foot">
            <span className="tlx-source">{event.source}</span>
            <span className="tlx-added">Added {formatAddedDate(event.addedAt)}</span>
          </span>
        )}
      </button>
    </div>
  );
}

/* ---------------- day separator ---------------- */

export function DaySeparator({
  date,
  count,
  sublabel,
}: {
  date: string | Date;
  count: number;
  sublabel?: string;
}) {
  const d = typeof date === 'string' ? new Date(date) : date;
  const isToday = dayKey(d) === dayKey(new Date());
  return (
    <div className={`tlx-day ${isToday ? 'today' : ''}`}>
      <span className="tlx-day-dot" />
      <span className="tlx-day-date">
        <strong>
          {d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}
        </strong>
        {sublabel && <em>{sublabel}</em>}
      </span>
      <span className="tlx-day-count">
        {count} {count === 1 ? 'record' : 'records'}
      </span>
    </div>
  );
}

/* ---------------- group heading ---------------- */

export function GroupHeading({
  label,
  count,
  hint,
}: {
  label: string;
  count: number;
  hint?: string;
}) {
  return (
    <div className="tlx-group-head">
      <h3>{label}</h3>
      <span className="tlx-group-count">{count}</span>
      {hint && <p>{hint}</p>}
    </div>
  );
}

/* ---------------- upcoming ---------------- */

export function UpcomingCard({
  event,
  onOpen,
}: {
  event: TimelineEvent;
  onOpen: (event: TimelineEvent) => void;
}) {
  const meta = eventTypeMeta(event.type);
  return (
    <button className="tlx-up-card" onClick={() => onOpen(event)}>
      <span className="tlx-up-icon" style={{ background: meta.tint, color: meta.accent }}>
        {meta.icon}
      </span>
      <span className="tlx-up-body">
        <span className="tlx-up-title">{event.title}</span>
        <span className="tlx-up-meta">
          {event.eventAt ? formatEventDate(event.eventAt) : 'No date'}
        </span>
      </span>
      <span className="tlx-up-when">
        {event.eventAt && relativeEventLabel(event.eventAt)}
      </span>
    </button>
  );
}

/* ---------------- week strip ---------------- */

export function WeekStrip({
  selected,
  onSelect,
  counts,
}: {
  selected: Date;
  onSelect: (date: Date) => void;
  counts: Map<string, number>;
}) {
  const days = weekDays(selected);
  const today = dayKey(new Date());
  return (
    <div className="tlx-week-strip">
      {days.map((day) => {
        const key = dayKey(day);
        const count = counts.get(key) ?? 0;
        const isSelected = key === dayKey(selected);
        return (
          <button
            key={key}
            className={`tlx-week-day ${isSelected ? 'selected' : ''} ${key === today ? 'today' : ''}`}
            onClick={() => onSelect(day)}
            aria-pressed={isSelected}
            aria-label={day.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}
          >
            <span className="tlx-week-dow">{WEEKDAYS[(day.getDay() + 6) % 7]}</span>
            <span className="tlx-week-num">{day.getDate()}</span>
            <span className={`tlx-week-dot ${count ? 'has' : ''}`} />
          </button>
        );
      })}
    </div>
  );
}

/* ---------------- month calendar ---------------- */

export function MonthCalendar({
  month,
  selected,
  counts,
  onSelectDate,
  onPrevMonth,
  onNextMonth,
  onToday,
}: {
  month: Date;
  selected: Date;
  counts: Map<string, number>;
  onSelectDate: (date: Date) => void;
  onPrevMonth: () => void;
  onNextMonth: () => void;
  onToday: () => void;
}) {
  const { blanks, days } = monthGrid(month);
  const today = dayKey(new Date());
  const monthCount = Array.from({ length: days }, (_, i) => {
    const d = new Date(month.getFullYear(), month.getMonth(), i + 1);
    return counts.get(dayKey(d)) ?? 0;
  }).reduce((a, b) => a + b, 0);

  return (
    <div className="tlx-cal">
      <div className="tlx-cal-head">
        <button className="icon-btn" onClick={onPrevMonth} aria-label="Previous month">
          <ChevronLeft size={17} />
        </button>
        <div className="tlx-cal-title">
          <strong>
            {month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
          </strong>
          <span>{monthCount} records this month</span>
        </div>
        <button className="icon-btn" onClick={onNextMonth} aria-label="Next month">
          <ChevronRight size={17} />
        </button>
      </div>

      <div className="tlx-cal-grid">
        {WEEKDAYS.map((d, i) => (
          <span key={`${d}${i}`} className="tlx-cal-dow">
            {d}
          </span>
        ))}
        {Array.from({ length: blanks }, (_, i) => (
          <span key={`blank-${i}`} />
        ))}
        {Array.from({ length: days }, (_, i) => {
          const day = new Date(month.getFullYear(), month.getMonth(), i + 1);
          const key = dayKey(day);
          const count = counts.get(key) ?? 0;
          const isSelected = key === dayKey(selected);
          return (
            <button
              key={key}
              className={`tlx-cal-day ${isSelected ? 'selected' : ''} ${key === today ? 'today' : ''} ${count ? 'has' : ''}`}
              onClick={() => onSelectDate(day)}
              aria-label={`${day.toLocaleDateString(undefined, { day: 'numeric', month: 'long' })}, ${count} records`}
              aria-pressed={isSelected}
            >
              <span className="tlx-cal-num">{i + 1}</span>
              {count > 0 && <span className="tlx-cal-badge">{count}</span>}
              {count > 0 && (
                <span className="tlx-cal-dots">
                  {Array.from({ length: Math.min(count, 3) }, (_, d) => (
                    <i key={d} />
                  ))}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div className="tlx-cal-foot">
        <button className="tlx-cal-today" onClick={onToday}>
          Jump to today
        </button>
        <span className="tlx-cal-legend">
          <i className="tlx-legend-dot" /> days with records
        </span>
      </div>
    </div>
  );
}

/* ---------------- date navigator (day view) ---------------- */

export function DateNavigator({
  date,
  onChange,
}: {
  date: Date;
  onChange: (next: Date) => void;
}) {
  const isToday = dayKey(date) === dayKey(new Date());
  return (
    <div className="tlx-daynav">
      <button className="icon-btn" onClick={() => onChange(addDays(date, -1))} aria-label="Previous day">
        <ChevronLeft size={17} />
      </button>
      <div className="tlx-daynav-center">
        <strong>
          {isToday
            ? 'Today'
            : date.toLocaleDateString(undefined, {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
              })}
        </strong>
        <span>{date.toLocaleDateString(undefined, { year: 'numeric' })}</span>
      </div>
      <button className="icon-btn" onClick={() => onChange(addDays(date, 1))} aria-label="Next day">
        <ChevronRight size={17} />
      </button>
      {!isToday && (
        <button className="tlx-today-btn" onClick={() => onChange(startOfDay(new Date()))}>
          Today
        </button>
      )}
    </div>
  );
}

