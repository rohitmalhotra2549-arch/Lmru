/**
 * Reminders — never miss what matters.
 *
 * Every row is a locally stored reminder; the sections are derived from the
 * clock, so an overdue reminder can never appear as upcoming and a completed
 * one never sits with the open work. Counts come from the same arrays that are
 * rendered, so they cannot drift from what you see.
 */

import { useMemo, useState } from 'react';
import {
  ArrowDownUp,
  BellRing,
  CheckCircle2,
  ListChecks,
  Plus,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { Header } from '../components/chrome';
import { Button, EmptyState } from '../components/ui';
import { NotificationPanel, ReminderRow } from '../components/reminders';
import { SmartAddSheet } from '../components/smartAdd';
import {
  REMINDER_FILTERS,
  filterReminders,
  reminderCounts,
  reminderSections,
  type ReminderFilter,
  type ReminderSort,
} from '../lib/reminders';

function fullDate(date: Date): string {
  return date.toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

export default function Reminders() {
  const { reminders, tasks, navigate, openReminder } = useApp();
  const [filter, setFilter] = useState<ReminderFilter>('all');
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [sort, setSort] = useState<ReminderSort>('date');
  const [smartOpen, setSmartOpen] = useState(false);

  const now = new Date();
  const counts = useMemo(() => reminderCounts(reminders, now), [reminders]);
  const visible = useMemo(
    () => filterReminders(reminders, filter, query, now),
    [reminders, filter, query],
  );
  const sections = useMemo(() => reminderSections(visible, now, sort), [visible, sort]);
  const openTasks = tasks.filter((t) => t.status !== 'completed').length;
  const overdueTasks = tasks.filter(
    (t) => t.status !== 'completed' && t.deadline && new Date(t.deadline).getTime() < now.getTime(),
  ).length;

  const isEmptyLibrary = reminders.length === 0;
  const filtersActive = filter !== 'all' || query.trim().length > 0;

  return (
    <div className="screen rm-screen">
      <Header
        title="Never Miss What Matters"
        onBack={() => navigate('home')}
        children={
          <button
            className="icon-btn"
            onClick={() => navigate('add-reminder')}
            aria-label="Add reminder"
          >
            <Plus size={19} />
          </button>
        }
      />

      <div className="screen-body rm-body">
        <div className="rm-hero">
          <p className="rm-sub">I'll help you stay on top of things.</p>
          <div className="rm-hero-row">
            <span className="rm-date">{fullDate(now)}</span>
            <span className="rm-count-line">
              {counts.open} open · {counts.overdue} overdue · {counts.today} today
            </span>
          </div>
          <div className="rm-hero-actions">
            <Button size="sm" onClick={() => navigate('add-reminder')}>
              <Plus size={15} /> Add reminder
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setSmartOpen(true)}>
              <Sparkles size={15} /> Smart add
            </Button>
            <button
              className={`icon-btn ${searchOpen ? 'active' : ''}`}
              onClick={() => setSearchOpen((v) => !v)}
              aria-label="Search reminders"
              aria-pressed={searchOpen}
            >
              <Search size={17} />
            </button>
          </div>
        </div>

        <button className="rm-switch" onClick={() => navigate('tasks')}>
          <span className="rm-switch-icon">
            <ListChecks size={16} />
          </span>
          <span className="rm-switch-body">
            <strong>Tasks</strong>
            <span>
              {tasks.length === 0
                ? 'Track work with deadlines and progress'
                : `${openTasks} open${overdueTasks ? ` · ${overdueTasks} overdue` : ''}`}
            </span>
          </span>
          <span className="rm-switch-go">Open</span>
        </button>

        {searchOpen && (
          <div className="rm-search">
            <Search size={16} />
            <input
              className="input rm-search-input"
              placeholder="Search titles, descriptions, categories…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search reminders"
              autoFocus
            />
            {query && (
              <button className="icon-btn small" onClick={() => setQuery('')} aria-label="Clear search">
                <X size={15} />
              </button>
            )}
          </div>
        )}

        {!isEmptyLibrary && (
          <>
            <div className="rm-toolbar">
              <div className="chip-row">
                {REMINDER_FILTERS.map((f) => (
                  <button
                    key={f.id}
                    className={`chip ${filter === f.id ? 'active' : ''}`}
                    onClick={() => setFilter(f.id)}
                    aria-pressed={filter === f.id}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <button
                className="icon-btn rm-sort"
                onClick={() => setSort((s) => (s === 'date' ? 'priority' : 'date'))}
                aria-label={sort === 'date' ? 'Sort by priority' : 'Sort by date'}
                title={sort === 'date' ? 'Sorted by date' : 'Sorted by priority'}
              >
                <ArrowDownUp size={16} />
              </button>
            </div>
            <p className="rm-sort-note">
              {sort === 'date' ? 'Sorted by date & time' : 'Sorted by priority, then date'}
            </p>
          </>
        )}

        {isEmptyLibrary ? (
          <EmptyState
            icon={<BellRing size={26} />}
            title="Nothing to remind you yet."
            body="Add a reminder — or type a sentence like “Remind me tomorrow at 10 AM to call the electrician.” Times that pass are marked overdue automatically."
            action={
              <div className="rm-empty-actions">
                <Button size="sm" onClick={() => navigate('add-reminder')}>
                  <Plus size={15} /> Add reminder
                </Button>
                <Button size="sm" variant="secondary" onClick={() => setSmartOpen(true)}>
                  <Sparkles size={15} /> Smart add
                </Button>
              </div>
            }
          />
        ) : sections.every((s) => s.items.length === 0) ? (
          <div className="rm-none">
            <div className="rm-none-icon">
              <Search size={22} />
            </div>
            <h3>{query.trim() ? 'No reminders match' : 'Nothing in this filter'}</h3>
            <p>
              {query.trim()
                ? 'Try another word, or clear the search to see everything.'
                : 'Switch back to All to see your reminders again.'}
            </p>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setQuery('');
                setFilter('all');
              }}
            >
              {filtersActive ? 'Clear filters' : 'Show all'}
            </Button>
          </div>
        ) : (
          <div className="rm-sections">
            {sections.map((section) => (
              <section key={section.id} className="rm-section" data-section={section.id}>
                <div className="rm-section-head">
                  <h3>
                    {section.id === 'completed' && <CheckCircle2 size={14} />}
                    {section.label}
                  </h3>
                  <span className={`rm-section-count ${section.id}`}>{section.items.length}</span>
                  {section.hint && <p>{section.hint}</p>}
                </div>
                {section.items.length === 0 ? (
                  <p className="rm-section-empty">Nothing here.</p>
                ) : (
                  <div className="rm-rows">
                    {section.items.map((reminder) => (
                      <ReminderRow
                        key={reminder.id}
                        reminder={reminder}
                        onOpen={() => openReminder(reminder.id)}
                      />
                    ))}
                  </div>
                )}
              </section>
            ))}
          </div>
        )}

        <NotificationPanel />

        {!isEmptyLibrary && (
          <p className="rm-foot">
            Times that pass are marked <strong>overdue</strong> automatically. Reminders are stored
            on this device and are never shared with a server.
          </p>
        )}
      </div>

      <SmartAddSheet open={smartOpen} onClose={() => setSmartOpen(false)} />
    </div>
  );
}
