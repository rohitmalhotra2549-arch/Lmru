/**
 * Calendar → answer bridge.
 *
 * The answer engine asks this module two things: *which calendar occurrences does
 * this question point at*, and *how should those be worded*. Both answers are
 * literal. A time is shown with the zone it is being shown in, and every entry says
 * it was **scheduled** — because a calendar entry is a plan, not a record of what
 * happened.
 */

import type { EvidenceCalendarRef } from '../../types';
import type { CalendarSearchHit, QuestionAnswer } from './index';
import { describeSlot, localZoneLabel } from './range';
import type { StoredEvent } from './types';

/**
 * The narrow view of a calendar answer the composer needs.
 *
 * Kept structural on purpose: the answer engine rebuilds this from evidence (so the
 * sentence and the citations cannot disagree), while the calendar service passes its
 * own `QuestionAnswer`. Both satisfy this shape.
 */
export interface CalendarAnswerView {
  window: { label: string };
  clarify: string | null;
  hits: {
    event: {
      title: string;
      startIso: string;
      endIso: string;
      allDay: boolean;
      location: string;
      calendarName: string;
      memoryId: string | null;
    };
    people: string[];
  }[];
}

/** Does the question look like it is about the calendar at all? */
export function looksLikeCalendarQuestion(question: string): boolean {
  return /\b(meeting|meetings|appointment|appointments|calendar|schedule|scheduled|event|events|deadline|deadlines|due|birthday|birthdays|anniversary|diary|agenda|standup|stand-up|sync|call|visit|exam|flight|trip)\b/i.test(
    question,
  );
}

function reasonFor(hit: CalendarSearchHit, windowLabel: string): string {
  if (hit.matched.length === 0) return `It falls in ${windowLabel}, and the question asked what is on then.`;
  const words = hit.matched.slice(0, 3).map((word) => `“${word}”`).join(', ');
  return `The entry matches ${words} and falls in ${windowLabel}.`;
}

export function toCalendarRefs(answer: QuestionAnswer): EvidenceCalendarRef[] {
  return answer.hits.map((hit) => {
    const event: StoredEvent = hit.event;
    return {
      eventId: event.id,
      calendarId: event.calendarId,
      calendarName: event.calendarName,
      title: event.title,
      description: event.description,
      location: event.location,
      startIso: event.startIso,
      endIso: event.endIso,
      allDay: event.allDay,
      timeZone: event.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone,
      status: event.status,
      kind: event.kind,
      score: Math.min(1, hit.score / 100),
      reason: reasonFor(hit, answer.window.label),
      matched: hit.matched,
      people: hit.people,
      memoryId: event.memoryId,
      scheduledOnly: true,
    };
  });
}

/**
 * The sentence(s) a calendar answer gets.
 *
 * Three shapes, and no fourth:
 *   · a named day with entries → "On Tue 16 Dec, 3 entries in your calendar…";
 *   · a named day with none → "Nothing in your calendar for tomorrow." (only said
 *     when at least one calendar is selected, because otherwise the app does not
 *     know, and says that instead);
 *   · an ambiguous window → a question back, rather than a guess.
 */
export function composeCalendarAnswer(
  answer: CalendarAnswerView,
  options: { hasSelectedCalendars: boolean; question: string },
): { sentence: string | null; clarify: string | null } {
  if (!options.hasSelectedCalendars) {
    return {
      sentence:
        'No calendar is connected to LMRU yet, so I cannot see your schedule. Import a calendar from Sources if you want me to answer this from it.',
      clarify: null,
    };
  }
  if (answer.clarify) return { sentence: null, clarify: answer.clarify };
  if (answer.hits.length === 0) {
    return {
      sentence: `Nothing in your selected calendars for ${answer.window.label}.`,
      clarify: null,
    };
  }

  const zone = localZoneLabel();
  const shown = answer.hits.slice(0, 6);
  const lines = shown.map((hit) => {
    const event = hit.event;
    const when = describeSlot(event.startIso, event.endIso, event.allDay);
    const place = event.location ? ` at ${event.location}` : '';
    const people = hit.people.length > 0 ? ` with ${hit.people.join(', ')}` : '';
    const memoryNote = event.memoryId ? ' (saved as a memory)' : '';
    return `• ${event.title} — ${when}${place}${people} · ${event.calendarName}${memoryNote}`;
  });
  const head =
    shown.length === 1
      ? `One entry in ${answer.window.label}`
      : `${shown.length === answer.hits.length ? shown.length : `${answer.hits.length}`} entries in ${answer.window.label}`;
  const footer =
    'These times are in ' +
    zone +
    ' and come from your calendar — they were scheduled, and LMRU does not know whether they took place.';
  return { sentence: `${head}:\n${lines.join('\n')}\n${footer}`, clarify: null };
}
