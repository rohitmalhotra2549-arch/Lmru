/**
 * Tasks — the work side of the reminders experience.
 *
 * Tasks live in their own collection (never mixed into reminders or memories).
 * Overdue is derived from the deadline and the clock, so a past incomplete task
 * always reads overdue and a completed task never counts as pending.
 */

import { useMemo, useState } from 'react';
import { ArrowDownUp, ListChecks, Plus, Search, X } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { Header } from '../components/chrome';
import { Button, EmptyState } from '../components/ui';
import { TaskCard, TaskEditorSheet, TaskProgressBar } from '../components/tasks';
import {
  TASK_FILTERS,
  filterTasks,
  taskCounts,
  taskProgress,
  taskSections,
  type TaskFilter,
} from '../lib/tasks';
import type { Task } from '../types';

export default function Tasks() {
  const { tasks, goBack, navigate, reminders } = useApp();
  const [filter, setFilter] = useState<TaskFilter>('all');
  const [query, setQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [sort, setSort] = useState<'deadline' | 'priority'>('deadline');
  const [editorOpen, setEditorOpen] = useState(false);
  const [editing, setEditing] = useState<Task | null>(null);

  const now = new Date();
  const counts = useMemo(() => taskCounts(tasks, now), [tasks]);
  const progress = useMemo(() => taskProgress(tasks, now), [tasks]);
  const visible = useMemo(() => filterTasks(tasks, filter, query, now), [tasks, filter, query]);
  const sections = useMemo(() => taskSections(visible, now, sort), [visible, sort]);

  const openEditor = (task: Task | null) => {
    setEditing(task);
    setEditorOpen(true);
  };

  const openReminders = reminders.filter(
    (r) => r.status !== 'completed' && new Date(r.dueAt).getTime() <= now.getTime(),
  ).length;

  return (
    <div className="screen tasks-screen">
      <Header
        title="Tasks"
        onBack={goBack}
        children={
          <button className="icon-btn" onClick={() => openEditor(null)} aria-label="Add task">
            <Plus size={19} />
          </button>
        }
      />

      <div className="screen-body tasks-body">
        <div className="rm-hero">
          <p className="rm-sub">Small steps, tracked properly.</p>
          <div className="rm-hero-row">
            <span className="rm-count-line">
              {counts.open} open · {counts.today} due today · {counts.overdue} overdue
            </span>
          </div>
          <div className="rm-hero-actions">
            <Button size="sm" onClick={() => openEditor(null)}>
              <Plus size={15} /> Add task
            </Button>
            <Button size="sm" variant="secondary" onClick={() => navigate('reminders')}>
              <ListChecks size={15} /> Reminders{openReminders ? ` · ${openReminders} due` : ''}
            </Button>
            <button
              className={`icon-btn ${searchOpen ? 'active' : ''}`}
              onClick={() => setSearchOpen((v) => !v)}
              aria-label="Search tasks"
              aria-pressed={searchOpen}
            >
              <Search size={17} />
            </button>
          </div>
        </div>

        <TaskProgressBar
          completed={progress.completed}
          total={progress.total}
          percent={progress.percent}
          overdue={progress.overdue}
        />

        {searchOpen && (
          <div className="rm-search">
            <Search size={16} />
            <input
              className="input rm-search-input"
              placeholder="Search tasks…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search tasks"
              autoFocus
            />
            {query && (
              <button className="icon-btn small" onClick={() => setQuery('')} aria-label="Clear search">
                <X size={15} />
              </button>
            )}
          </div>
        )}

        {tasks.length === 0 ? (
          <EmptyState
            icon={<ListChecks size={26} />}
            title="No tasks yet."
            body="Tasks are the work behind your reminders — add one with a deadline and priority, then tick it off as you go."
            action={
              <Button size="sm" onClick={() => openEditor(null)}>
                <Plus size={15} /> Add your first task
              </Button>
            }
          />
        ) : (
          <>
            <div className="rm-toolbar">
              <div className="chip-row">
                {TASK_FILTERS.map((f) => (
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
                onClick={() => setSort((s) => (s === 'deadline' ? 'priority' : 'deadline'))}
                aria-label={sort === 'deadline' ? 'Sort by priority' : 'Sort by deadline'}
                title={sort === 'deadline' ? 'Sorted by deadline' : 'Sorted by priority'}
              >
                <ArrowDownUp size={16} />
              </button>
            </div>

            {sections.every((s) => s.items.length === 0) ? (
              <div className="rm-none">
                <div className="rm-none-icon">
                  <Search size={22} />
                </div>
                <h3>{query.trim() ? 'No tasks match' : 'Nothing in this filter'}</h3>
                <p>Clear the filters to see every task again.</p>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setQuery('');
                    setFilter('all');
                  }}
                >
                  Clear filters
                </Button>
              </div>
            ) : (
              <div className="rm-sections">
                {sections.map((section) => (
                  <section key={section.id} className="rm-section" data-section={`task-${section.id}`}>
                    <div className="rm-section-head">
                      <h3>{section.label}</h3>
                      <span className={`rm-section-count ${section.id}`}>{section.items.length}</span>
                      {section.hint && <p>{section.hint}</p>}
                    </div>
                    {section.items.length === 0 ? (
                      <p className="rm-section-empty">Nothing here.</p>
                    ) : (
                      <div className="rm-rows">
                        {section.items.map((task) => (
                          <TaskCard key={task.id} task={task} onEdit={() => openEditor(task)} />
                        ))}
                      </div>
                    )}
                  </section>
                ))}
              </div>
            )}
          </>
        )}

        <p className="rm-foot">
          Tasks are stored on this device, separately from reminders and memories. Completed tasks
          stay in your history until you delete them.
        </p>
      </div>

      <TaskEditorSheet open={editorOpen} task={editing} onClose={() => setEditorOpen(false)} />
    </div>
  );
}
