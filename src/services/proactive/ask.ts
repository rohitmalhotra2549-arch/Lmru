/**
 * Questions about work state, answered from the records.
 *
 * "What should I do today?" is not a memory question — the library has the answer
 * only because reminders, tasks and detected commitments exist. So these intents
 * live beside the proactive layer, not inside the retrieval pipeline, and they
 * come back through the same `AssistantReply` shape so the citations, the panel
 * and the feedback buttons all work unchanged.
 *
 * Honesty rules applied here:
 *
 *   · a suggested commitment is reported as a suggestion, never as a task;
 *   · "did I finish X?" answers *absence of evidence*, not "you forgot";
 *   · when nothing is due, the answer says nothing is due rather than inventing
 *     something to be helpful;
 *   · an action that changes data is only reported after the service confirms it.
 */

import type { Reminder, Task } from '../../types';
import type { CommitmentDetection } from './detect';
import type { ProactiveAlert } from './alerts';

export interface ProactiveAnswerInput {
  question: string;
  tasks: Task[];
  reminders: Reminder[];
  detections: CommitmentDetection[];
  alerts: ProactiveAlert[];
  now?: Date;
  /** Resolved subject of the conversation ("Rahul"), when there is one. */
  subject?: string | null;
}

export interface ProactiveAnswer {
  text: string;
  kind:
    | 'today'
    | 'waiting-on'
    | 'overdue'
    | 'commitments'
    | 'coming-up'
    | 'project-attention'
    | 'meeting-followup'
    | 'create-reminder'
    | 'alerts';
  /** Records the answer came from, for the citation cards. */
  citations: { memoryId: string | null; title: string; excerpt: string | null }[];
  /** Confirmed / suggested / unknown, as counts, so the UI can say which is which. */
  counts: { confirmed: number; suggested: number; unknown: number };
}

const DAY_MS = 86_400_000;

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function dayNumber(iso: string | null | undefined, now: Date): number | null {
  if (!iso) return null;
  const parsed = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return Math.round((startOfDay(parsed).getTime() - startOfDay(now).getTime()) / DAY_MS);
}

function whenWords(iso: string | null | undefined, now: Date): string {
  const days = dayNumber(iso, now);
  if (days === null) return 'no date';
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  return days > 0 ? `in ${days} days` : `${Math.abs(days)} days ago`;
}

function openTasks(tasks: Task[]): Task[] {
  return tasks.filter((task) => !task.isDemo && (task.status === 'pending' || task.status === 'in_progress'));
}

function list(titles: string[], limit = 4): string {
  const shown = titles.slice(0, limit);
  const rest = titles.length - shown.length;
  return `${shown.join('; ')}${rest > 0 ? `; and ${rest} more` : ''}`;
}

/** Which of the supported questions this is, or null. */
export function detectProactiveQuestion(question: string): ProactiveAnswer['kind'] | null {
  const text = question.toLowerCase().replace(/[’']/g, "'");
  if (/\bremind me\b/.test(text)) return 'create-reminder';
  if (/\b(what|anything).{0,20}\b(do|doing)\b.{0,12}\btoday\b/.test(text)) return 'today';
  if (/\btoday\b/.test(text) && /\b(should|need|have)\b/.test(text)) return 'today';
  if (/\bwhat am i waiting (for|on)\b/.test(text)) return 'waiting-on';
  if (/\b(overdue|late|slipped|past (its|their) deadline)\b/.test(text)) return 'overdue';
  if (/\bcommitments?\b/.test(text) && /\b(this week|made|promised|took on)\b/.test(text)) return 'commitments';
  if (/\b(coming up|next week|upcoming)\b/.test(text)) return 'coming-up';
  if (/\b(which )?projects?.{0,20}\b(need attention|at risk|behind|blocked)\b/.test(text)) return 'project-attention';
  if (/\bdid i (finish|complete|do)\b/.test(text) || /\beverything (from|in)\b/.test(text)) return 'meeting-followup';
  if (/\b(what|anything).{0,12}\bneeds? (my )?attention\b/.test(text)) return 'alerts';
  return null;
}

/**
 * Answer one of those questions.
 *
 * Deterministic: no model, no guessing. When there is nothing to report the
 * answer says so and stops.
 */
export function answerProactive(input: ProactiveAnswerInput): ProactiveAnswer | null {
  const kind = detectProactiveQuestion(input.question);
  if (!kind) return null;
  const now = input.now ?? new Date();
  const tasks = openTasks(input.tasks);
  const reminders = input.reminders.filter((reminder) => !reminder.isDemo && reminder.status === 'active');
  const suggestions = input.detections.filter((detection) => detection.status === 'suggested');
  const approved = input.detections.filter((detection) => detection.status === 'approved');

  const citations = (detections: CommitmentDetection[]) =>
    detections
      .filter((detection) => detection.source.memoryId)
      .slice(0, 4)
      .map((detection) => ({
        memoryId: detection.source.memoryId,
        title: detection.source.label,
        excerpt: detection.excerpt,
      }));

  if (kind === 'today') {
    const dueToday = tasks.filter((task) => dayNumber(task.deadline, now) === 0);
    const overdue = tasks.filter((task) => (dayNumber(task.deadline, now) ?? 0) < 0);
    const remindersToday = reminders.filter((reminder) => dayNumber(reminder.dueAt, now) === 0);
    const commitmentsToday = approved.filter((detection) => dayNumber(detection.when?.iso, now) === 0);
    const suggestionsToday = suggestions.filter((detection) => dayNumber(detection.when?.iso, now) === 0);

    const parts: string[] = [];
    if (dueToday.length) parts.push(`Confirmed tasks due today: ${list(dueToday.map((task) => task.title))}.`);
    if (overdue.length) {
      parts.push(
        `${overdue.length} confirmed task${overdue.length === 1 ? '' : 's'} passed the deadline — ${list(
          overdue.map((task) => `${task.title} (${whenWords(task.deadline, now)})`),
        )}.`,
      );
    }
    if (remindersToday.length) parts.push(`Reminders today: ${list(remindersToday.map((reminder) => reminder.title))}.`);
    if (commitmentsToday.length) parts.push(`Approved commitments due today: ${list(commitmentsToday.map((item) => item.title))}.`);
    if (suggestionsToday.length) {
      parts.push(
        `${suggestionsToday.length} suggestion${suggestionsToday.length === 1 ? '' : 's'} from your notes ${suggestionsToday.length === 1 ? 'is' : 'are'} also dated today — these are not tasks until you approve them: ${list(
          suggestionsToday.map((item) => item.title),
        )}.`,
      );
    }
    if (parts.length === 0) {
      return {
        kind,
        text:
          'Nothing confirmed is due today: no task deadlines, no reminders and no approved commitments. I am not going to invent work for you.',
        citations: [],
        counts: { confirmed: 0, suggested: suggestions.length, unknown: 0 },
      };
    }
    return {
      kind,
      text: parts.join(' '),
      citations: citations([...commitmentsToday, ...suggestionsToday]),
      counts: {
        confirmed: dueToday.length + overdue.length + remindersToday.length + commitmentsToday.length,
        suggested: suggestionsToday.length,
        unknown: 0,
      },
    };
  }

  if (kind === 'waiting-on') {
    const subject = input.subject?.toLowerCase() ?? matchSubject(input.question, input.detections);
    const waiting = input.detections.filter(
      (detection) =>
        (detection.kind === 'waiting-on' || detection.kind === 'follow-up') &&
        (!subject || detection.person?.toLowerCase() === subject || detection.source.label.toLowerCase().includes(subject)),
    );
    if (waiting.length === 0) {
      return {
        kind,
        text: subject
          ? `I have no note saying you are waiting on ${input.subject ?? subject}. Nothing in the library records a reply you are owed.`
          : 'No note in your library says you are waiting on someone. I found no “waiting for” or “follow-up” sentence to quote.',
        citations: [],
        counts: { confirmed: 0, suggested: 0, unknown: 0 },
      };
    }
    const live = waiting.filter((detection) => detection.status !== 'dismissed');
    return {
      kind,
      text: `${live.length === 1 ? 'One thing looks' : `${live.length} things look`} unanswered${subject ? ` about ${input.subject ?? subject}` : ''}: ${list(
        live.map((detection) => `“${detection.excerpt}” (from ${detection.source.label})`),
        3,
      )}. Nothing later in the library says it was settled.`,
      citations: citations(live),
      counts: {
        confirmed: live.filter((detection) => detection.status === 'approved').length,
        suggested: live.filter((detection) => detection.status === 'suggested').length,
        unknown: 0,
      },
    };
  }

  if (kind === 'overdue') {
    const overdueTasks = tasks.filter((task) => (dayNumber(task.deadline, now) ?? 0) < 0);
    const overdueReminders = reminders.filter((reminder) => (dayNumber(reminder.dueAt, now) ?? 0) < 0);
    const overdueCommitments = input.detections.filter(
      (detection) =>
        detection.status !== 'dismissed' &&
        detection.className !== 'completed-commitment' &&
        (dayNumber(detection.when?.iso, now) ?? 1) < 0,
    );
    if (overdueTasks.length + overdueReminders.length + overdueCommitments.length === 0) {
      return {
        kind,
        text: 'Nothing is overdue. Every task with a deadline is still ahead, and no commitment in your library has passed its date.',
        citations: [],
        counts: { confirmed: 0, suggested: 0, unknown: 0 },
      };
    }
    const parts: string[] = [];
    const noun = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
    if (overdueTasks.length) {
      parts.push(
        `${capitalise(noun(overdueTasks.length, 'task is', 'tasks are'))} past the deadline: ${list(
          overdueTasks.map((task) => `“${task.title}” (${whenWords(task.deadline, now)})`),
        )}.`,
      );
    }
    if (overdueReminders.length) {
      parts.push(
        `${capitalise(noun(overdueReminders.length, 'reminder is', 'reminders are'))} past the time you set: ${list(
          overdueReminders.map((reminder) => `“${reminder.title}” (${whenWords(reminder.dueAt, now)})`),
        )}.`,
      );
    }
    if (overdueCommitments.length) {
      parts.push(
        `From your notes, ${overdueCommitments.length} dated commitment${overdueCommitments.length === 1 ? '' : 's'} passed without a completion record: ${list(
          overdueCommitments.map((detection) => `${detection.title} (${whenWords(detection.when?.iso, now)})`),
        )}.`,
      );
    }
    return {
      kind,
      text: parts.join(' '),
      citations: citations(overdueCommitments),
      counts: {
        confirmed: overdueTasks.length + overdueReminders.length,
        suggested: overdueCommitments.filter((detection) => detection.status === 'suggested').length,
        unknown: 0,
      },
    };
  }

  if (kind === 'commitments') {
    const weekAgo = now.getTime() - 7 * DAY_MS;
    const thisWeek = input.detections.filter(
      (detection) => new Date(detection.createdAt).getTime() >= weekAgo && detection.status !== 'dismissed',
    );
    if (thisWeek.length === 0) {
      return {
        kind,
        text: 'No commitments were noticed in notes from the last seven days.',
        citations: [],
        counts: { confirmed: 0, suggested: 0, unknown: 0 },
      };
    }
    const byClass = {
      reminder: thisWeek.filter((detection) => detection.className === 'explicit-reminder').length,
      task: thisWeek.filter((detection) => detection.className === 'explicit-task').length,
      promise: thisWeek.filter((detection) => detection.className === 'inferred-commitment').length,
      possible: thisWeek.filter((detection) => detection.className === 'possible-commitment').length,
      done: thisWeek.filter((detection) => detection.className === 'completed-commitment').length,
    };
    return {
      kind,
      text: `In the last seven days I noticed ${thisWeek.length} commitment-shaped sentence${thisWeek.length === 1 ? '' : 's'}: ${byClass.reminder} reminder request${byClass.reminder === 1 ? '' : 's'}, ${byClass.task} stated task${byClass.task === 1 ? '' : 's'}, ${byClass.promise} promise${byClass.promise === 1 ? '' : 's'} and ${byClass.possible} tentative one${byClass.possible === 1 ? '' : 's'}${byClass.done ? `, plus ${byClass.done} that already reads as done` : ''}. Newest: ${list(thisWeek.slice(0, 3).map((detection) => `“${detection.excerpt}”`), 3)}. Only the ones you approve become tasks.`,
      citations: citations(thisWeek),
      counts: {
        confirmed: thisWeek.filter((detection) => detection.status === 'approved').length,
        suggested: thisWeek.filter((detection) => detection.status === 'suggested').length,
        unknown: 0,
      },
    };
  }

  if (kind === 'coming-up') {
      const inSeven = tasks.filter((task) => {
      const days = dayNumber(task.deadline, now);
      return days !== null && days >= 0 && days <= 7;
    });
    const reminderSoon = reminders.filter((reminder) => {
      const days = dayNumber(reminder.dueAt, now);
      return days !== null && days >= 0 && days <= 7;
    });
    const commitmentSoon = input.detections.filter((detection) => {
      if (detection.status === 'dismissed') return false;
      const days = dayNumber(detection.when?.iso, now);
      return days !== null && days >= 0 && days <= 7;
    });
    if (inSeven.length + reminderSoon.length + commitmentSoon.length === 0) {
      return {
        kind,
        text: 'Nothing with a date falls in the next seven days. Your saved notes are still there if you want to look further ahead.',
        citations: [],
        counts: { confirmed: 0, suggested: 0, unknown: 0 },
      };
    }
    const parts: string[] = [];
    if (inSeven.length) parts.push(`Tasks: ${list(inSeven.map((task) => `${task.title} (${whenWords(task.deadline, now)})`))}.`);
    if (reminderSoon.length) parts.push(`Reminders: ${list(reminderSoon.map((reminder) => `${reminder.title} (${whenWords(reminder.dueAt, now)})`))}.`);
    if (commitmentSoon.length) {
      parts.push(`From your notes: ${list(commitmentSoon.map((detection) => `${detection.title} (${whenWords(detection.when?.iso, now)})`))}.`);
    }
    return {
      kind,
      text: parts.join(' '),
      citations: citations(commitmentSoon),
      counts: {
        confirmed: inSeven.length + reminderSoon.length,
        suggested: commitmentSoon.filter((detection) => detection.status === 'suggested').length,
        unknown: 0,
      },
    };
  }

  if (kind === 'project-attention') {
    const byProject = new Map<string, { open: number; suggestions: number; blocked: number }>();
    for (const task of tasks) {
      const project = task.project;
      if (!project) continue;
      const entry = byProject.get(project) ?? { open: 0, suggestions: 0, blocked: 0 };
      entry.open += 1;
      byProject.set(project, entry);
    }
    for (const detection of input.detections) {
      if (detection.status === 'dismissed' || !detection.project) continue;
      const entry = byProject.get(detection.project) ?? { open: 0, suggestions: 0, blocked: 0 };
      if (detection.kind === 'waiting-on') entry.blocked += 1;
      else if (detection.status === 'suggested') entry.suggestions += 1;
      else entry.open += 1;
      byProject.set(detection.project, entry);
    }
    if (byProject.size === 0) {
      return {
        kind,
        text: 'No project names a piece of open work in your library yet, so I cannot rank projects by attention. Add a project name to a note or a task and this becomes answerable.',
        citations: [],
        counts: { confirmed: 0, suggested: 0, unknown: 0 },
      };
    }
    const ranked = [...byProject.entries()]
      .sort((a, b) => b[1].open + b[1].suggestions + b[1].blocked - (a[1].open + a[1].suggestions + a[1].blocked))
      .slice(0, 4);
    return {
      kind,
      text: `Ranked by open work: ${ranked
        .map(
          ([project, counts]) =>
            `${project} (${[
              counts.open ? `${counts.open} open` : '',
              counts.suggestions ? `${counts.suggestions} suggested` : '',
              counts.blocked ? `${counts.blocked} waiting on someone` : '',
            ]
              .filter(Boolean)
              .join(', ')})`,
        )
        .join('; ')}. “Open” means a task you confirmed; “suggested” means it is still only in a note.`,
      citations: [],
      counts: {
        confirmed: [...byProject.values()].reduce((sum, entry) => sum + entry.open, 0),
        suggested: [...byProject.values()].reduce((sum, entry) => sum + entry.suggestions, 0),
        unknown: 0,
      },
    };
  }

  if (kind === 'alerts') {
    if (input.alerts.length === 0) {
      return {
        kind,
        text: 'Nothing needs your attention right now — no approaching deadlines, no overdue tasks and no document dates coming up.',
        citations: [],
        counts: { confirmed: 0, suggested: 0, unknown: 0 },
      };
    }
    return {
      kind,
      text: `${input.alerts.length} thing${input.alerts.length === 1 ? '' : 's'} may need your attention: ${list(
        input.alerts.map((alert) => alert.title),
        4,
      )}. Open the briefing to see the record each one came from.`,
      citations: input.alerts
        .filter((alert) => alert.evidence?.memoryId)
        .slice(0, 4)
        .map((alert) => ({
          memoryId: alert.evidence?.memoryId ?? null,
          title: alert.evidence?.label ?? 'Saved record',
          excerpt: alert.evidence?.excerpt ?? null,
        })),
      counts: { confirmed: 0, suggested: 0, unknown: 0 },
    };
  }

  if (kind === 'meeting-followup') {
    // Which meeting? The most recent record that reads like a meeting note.
    const meetings = input.detections.filter((detection) => /meeting|call|standup|sync/i.test(detection.source.label));
    const related = meetings.filter((detection) => {
      const days = dayNumber(detection.createdAt, now);
      return days !== null && days <= 0 && days >= -3;
    });
    if (related.length === 0) {
      return {
        kind,
        text: 'I could not find a meeting note from the last few days, so I cannot tell you what was left open after it. I will not guess.',
        citations: [],
        counts: { confirmed: 0, suggested: 0, unknown: 0 },
      };
    }
    const open = related.filter(
      (detection) => detection.status === 'suggested' && detection.className !== 'completed-commitment',
    );
    const done = related.filter((detection) => detection.className === 'completed-commitment');
    if (open.length === 0) {
      return {
        kind,
        text: `Everything I noticed from that meeting has either been approved by you or reads as done${done.length ? ` (${done.length} sentence${done.length === 1 ? '' : 's'} describe something already finished)` : ''}. Nothing from it is still only a suggestion.`,
        citations: citations(done),
        counts: { confirmed: done.length, suggested: 0, unknown: 0 },
      };
    }
    return {
      kind,
      text: `${open.length} thing${open.length === 1 ? '' : 's'} from the meeting may still be open — ${list(
        open.map((detection) => `“${detection.title}”`),
        3,
      )}. I have no note saying any of them was done.`,
      citations: citations(open),
      counts: { confirmed: done.length, suggested: open.length, unknown: 0 },
    };
  }

  return null;
}

/** Find the person a question is about, if the notes name one. */
function matchSubject(question: string, detections: CommitmentDetection[]): string | null {
  const lower = question.toLowerCase();
  const people = new Set(
    detections.map((detection) => detection.person).filter((person): person is string => Boolean(person)),
  );
  for (const person of people) {
    if (lower.includes(person.toLowerCase())) return person.toLowerCase();
  }
  return null;
}
