/**
 * The daily briefing card — the assistant's calm summary of what is actually in
 * the local data today. If there is nothing, it says so.
 */

import {
  AlertCircle,
  BellRing,
  CalendarCheck2,
  ChevronRight,
  Sparkles,
  Star,
} from 'lucide-react';
import type { Briefing } from './homeUtils';
import { clockTime, relativeDay, shortDate } from './homeUtils';

export type BriefingTarget = 'tasks' | 'reminders' | 'memories' | 'attention';

function Row({
  icon,
  label,
  detail,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  detail: string;
  onClick: () => void;
}) {
  return (
    <button className="brief-row" onClick={onClick}>
      <span className="brief-row-icon">{icon}</span>
      <span className="brief-row-text">
        <strong>{label}</strong>
        <span>{detail}</span>
      </span>
      <ChevronRight size={15} color="var(--text-faint)" />
    </button>
  );
}

export function DailyBriefing({
  briefing,
  dateLine,
  onOpen,
  onAddMemory,
}: {
  briefing: Briefing;
  dateLine: string;
  onOpen: (target: BriefingTarget) => void;
  onAddMemory: () => void;
}) {
  const {
    tasksToday,
    dueTodayTasks,
    overdueTasks,
    upcoming,
    addedThisWeek,
    attention,
    overdue,
    isEmpty,
  } = briefing;

  const nextTask = tasksToday[0];
  const nextDueTask = dueTodayTasks[0];
  const nextLateTask = overdueTasks[0];
  const nextUpcoming = upcoming[0];
  const nextAttention = attention[0];

  return (
    <section className="brief-card">
      <div className="brief-head">
        <div className="brief-title">
          <span className="brief-avatar">
            <Sparkles size={15} />
          </span>
          <div>
            <h2>Your briefing</h2>
            <p>{dateLine}</p>
          </div>
        </div>
        {!isEmpty && <span className="brief-pill">Updated now</span>}
      </div>

      {isEmpty ? (
        <div className="brief-empty">
          <p>Nothing needs you right now. I’ll keep watch and gather things here.</p>
          <button className="btn btn-secondary btn-sm" onClick={onAddMemory}>
            Save something to remember
          </button>
        </div>
      ) : (
        <div className="brief-rows">
          {overdueTasks.length > 0 && nextLateTask && (
            <Row
              icon={<AlertCircle size={15} color="var(--danger)" />}
              label={`${overdueTasks.length} overdue task${overdueTasks.length > 1 ? 's' : ''}`}
              detail={`${nextLateTask.title} — deadline was ${relativeDay(nextLateTask.deadline!).toLowerCase()}`}
              onClick={() => onOpen('tasks')}
            />
          )}

          {overdue.length > 0 && (
            <Row
              icon={<AlertCircle size={15} color="var(--danger)" />}
              label={`${overdue.length} overdue reminder${overdue.length > 1 ? 's' : ''}`}
              detail={`${overdue[0].title} — was due ${relativeDay(overdue[0].dueAt).toLowerCase()}`}
              onClick={() => onOpen('reminders')}
            />
          )}

          {nextDueTask && (
            <Row
              icon={<CalendarCheck2 size={15} color="var(--blue)" />}
              label={
                dueTodayTasks.length === 1
                  ? '1 task due today'
                  : `${dueTodayTasks.length} tasks due today`
              }
              detail={`${nextDueTask.title} · ${clockTime(nextDueTask.deadline!)}`}
              onClick={() => onOpen('tasks')}
            />
          )}

          {nextTask && (
            <Row
              icon={<BellRing size={15} color="var(--violet)" />}
              label={
                tasksToday.length === 1 ? '1 reminder today' : `${tasksToday.length} reminders today`
              }
              detail={`${nextTask.title} · ${clockTime(nextTask.dueAt)}`}
              onClick={() => onOpen('reminders')}
            />
          )}

          {nextUpcoming && (
            <Row
              icon={<BellRing size={15} color="var(--violet)" />}
              label="Next reminder"
              detail={`${nextUpcoming.title} · ${relativeDay(nextUpcoming.dueAt)} ${clockTime(nextUpcoming.dueAt)}`}
              onClick={() => onOpen('reminders')}
            />
          )}

          {nextAttention && (
            <Row
              icon={<Star size={15} color="var(--warning)" />}
              label={nextAttention.label}
              detail={`${nextAttention.memory.title} · ${shortDate(nextAttention.date)}`}
              onClick={() => onOpen('attention')}
            />
          )}

          <Row
            icon={<Sparkles size={15} color="var(--blue)" />}
            label={
              addedThisWeek.length === 0
                ? 'Nothing new this week'
                : `${addedThisWeek.length} saved this week`
            }
            detail={
              addedThisWeek.length === 0
                ? 'Add a memory and it will show up here'
                : addedThisWeek[0].title
            }
            onClick={() => onOpen('memories')}
          />
        </div>
      )}
    </section>
  );
}
