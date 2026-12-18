/**
 * Reading a calendar entry without over-reading it.
 *
 * Classification comes from the text the provider gave us and nothing else. A
 * title saying "Dentist" is an appointment; a title saying "Prod release" is a
 * deadline-shaped event. What this file must never do is infer an outcome: an
 * event at 10:00 yesterday does not mean the meeting happened, and no code path
 * here produces the word "completed".
 */

import type { EventKind } from './types';

export interface Classification {
  kind: EventKind;
  /** One clause the user sees before approving a memory. */
  reason: string;
}

const RULES: { kind: EventKind; pattern: RegExp; reason: string }[] = [
  { kind: 'birthday', pattern: /\b(birthday|b'?day|anniversary)\b/i, reason: 'the title says it is a birthday or anniversary' },
  {
    kind: 'deadline',
    pattern: /\b(deadline|due|submit|submission|last date|expires?|renewal|renew|cut[- ]?off|final date)\b/i,
    reason: 'the title reads as a deadline or due date',
  },
  {
    kind: 'appointment',
    pattern: /\b(appointment|appt|doctor|dentist|clinic|hospital|checkup|check-up|physio|vaccination|lab test)\b/i,
    reason: 'the title reads as an appointment',
  },
  {
    kind: 'meeting',
    pattern: /\b(meeting|meet|sync|standup|stand-up|1:1|one[- ]on[- ]one|call|review|interview|demo|discussion|kickoff|kick-off|retro|retrospective|huddle|catch[- ]?up|scrum)\b/i,
    reason: 'the title reads as a meeting or call',
  },
  {
    kind: 'project-event',
    pattern: /\b(release|launch|deploy|deployment|sprint|milestone|go[- ]live|rollout|handover|training|workshop|conference|webinar)\b/i,
    reason: 'the title reads as a project or work event',
  },
  {
    kind: 'important-date',
    pattern: /\b(exam|result|admission|fee|payment|installment|emi|tax|filing|renewal date|trip|travel|flight|train|visa|wedding)\b/i,
    reason: 'the title reads as a date worth remembering',
  },
];

/** A stable, explainable classification. Never guesses beyond the words given. */
export function classifyEvent(title: string, description: string, allDay: boolean): Classification {
  const text = `${title} ${description}`.trim();
  for (const rule of RULES) {
    if (rule.pattern.test(text)) return { kind: rule.kind, reason: rule.reason };
  }
  if (allDay && /^\s*$/.test(description)) {
    return { kind: 'important-date', reason: 'it is an all-day entry with no description, so it is a date rather than a time' };
  }
  return { kind: 'event', reason: 'nothing in the title marks it as a meeting, deadline or appointment' };
}

/**
 * Does this title describe something that could not have happened yet?
 *
 * Used only to word a proposal ("scheduled") — never to declare an outcome.
 */
export function isFutureOccurrence(startMs: number, now = Date.now()): boolean {
  return startMs > now;
}

/** The phrasing LMRU is allowed to use for an event's state. */
export function stateLabel(status: number, startMs: number, now = Date.now()): string {
  if (status === 2) return 'cancelled in the calendar';
  if (status === 0) return 'tentative in the calendar';
  return startMs > now ? 'scheduled — has not happened yet' : 'was scheduled — LMRU does not know whether it happened';
}
