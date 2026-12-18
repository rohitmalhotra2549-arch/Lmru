/**
 * Layer 5 — answer composition.
 *
 * Writes the sentence(s) the user reads. Every clause is built from a field of a
 * stored record: a title, a date, an excerpt, a fact statement, a reminder, a
 * relationship evidence line. There is no generation step, so there is nothing
 * that can invent a detail — if the evidence is thin, the answer says so.
 *
 * Three modes shape the same evidence differently:
 *   quick    — one short paragraph, the strongest record, what else exists
 *   detailed — grouped evidence with dates, categories and facts
 *   explore  — the connections around the subject (people, projects, dates)
 */

import type {
  AnswerEvidence,
  AnswerMode,
  ClarificationOption,
  ContextResolution,
  QuestionKind,
  ReplyStatus,
  ResolvedSubject,
  UnderstoodQuestion,
} from '../../types';
import { formatIsoDate } from './citations';
import { loadEntities } from '../intelligence/store';
import type { Entity } from '../../types';

/**
 * There is a difference between "this isn't in your library" and "your library
 * has something, but not enough to answer this". The first gets NO_RESULTS_LINE,
 * the second gets NO_ANSWER_LINE — both are literal, neither is softened.
 */
export const NO_RESULTS_LINE =
  'I couldn’t find this information in your saved memories yet.';

export const NO_ANSWER_LINE =
  'I couldn’t find enough information in your saved memories to answer that confidently.';

export const NO_CONTEXT_LINE =
  'I couldn’t find anything for “{term}” to point at — this conversation has no earlier answer to carry over. Ask me about a project, a person or a record by name and I’ll look it up.';

export interface ComposeInput {
  understanding: UnderstoodQuestion;
  resolution: ContextResolution;
  evidence: AnswerEvidence;
  /** How many memories exist at all — lets the answer speak about an empty library. */
  librarySize: number;
  /** True when this turn reused the previous answer's subject. */
  usedContext: boolean;
  /** Open task/reminder totals, so counts are never guessed. */
  openTasks: number;
  openReminders: number;
  /** People the library actually names, for "what did I save about a person". */
  libraryPeople?: { name: string; memories: number }[];
}

export interface ComposedAnswer {
  text: string;
  status: ReplyStatus;
  clarification?: { question: string; options: ClarificationOption[] };
  /** Short label shown on the answer bubble. */
  kind: QuestionKind;
  mode: AnswerMode;
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function list(items: string[], max = 4): string {
  const clean = items.filter(Boolean);
  if (clean.length === 0) return '';
  if (clean.length === 1) return clean[0];
  const shown = clean.slice(0, max);
  if (clean.length <= max) {
    return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
  }
  return `${shown.join(', ')} and ${clean.length - max} more`;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function shortDate(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(`${iso.length === 10 ? `${iso}T00:00:00` : iso}`);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function subjectLabel(subject: ResolvedSubject | null): string {
  if (!subject) return '';
  return subject.label;
}

/** A sentence about the strongest record, quoting only what it stores. */
function leadSentence(evidence: AnswerEvidence): string {
  const top = evidence.memories[0];
  if (!top) return '';
  const when = shortDate(top.date);
  const datePart = when ? ` (${when})` : '';
  const excerpt = top.excerpt ? ` — “${top.excerpt}”` : '';
  return `The closest memory is “${top.title}” in ${top.categoryLabel}${datePart}${excerpt}`;
}

/** "“Title” in Category (date) — “excerpt”" — slots into a sentence. */
function recordPhrase(evidence: AnswerEvidence, index = 0): string {
  const memory = evidence.memories[index];
  if (!memory) return '';
  const when = shortDate(memory.date);
  return `“${memory.title}” in ${memory.categoryLabel}${when ? ` (${when})` : ''}${memory.excerpt ? ` — “${memory.excerpt}”` : ''}`;
}

function othersSentence(evidence: AnswerEvidence, from = 1): string {
  const rest = evidence.memories.slice(from);
  if (rest.length === 0) return '';
  return `I also have ${plural(rest.length, 'memory', 'memories')} on this: ${list(rest.map((m) => `“${m.title}”`))}.`;
}

function factSentences(evidence: AnswerEvidence): string {
  const confirmed = evidence.facts.filter((f) => f.status === 'confirmed');
  const suggested = evidence.facts.filter((f) => f.status === 'suggested');
  const parts: string[] = [];
  if (confirmed.length) {
    parts.push(
      `You confirmed ${confirmed.length === 1 ? 'this fact' : 'these facts'}: ${list(confirmed.map((f) => `“${f.statement}”`), 3)}.`,
    );
  }
  if (suggested.length) {
    parts.push(
      `There ${suggested.length === 1 ? 'is' : 'are'} ${plural(suggested.length, 'unconfirmed suggestion')} that ${suggested.length === 1 ? 'matches' : 'match'} this (${list(suggested.map((f) => `“${f.statement}”`), 2)}) — still a rule-based guess, so confirm or dismiss it on the Intelligence screen before relying on it.`,
    );
  }
  return parts.join(' ');
}

function conflictSentence(evidence: AnswerEvidence): string {
  if (evidence.conflicts.length === 0) return '';
  const c = evidence.conflicts[0];
  const show = (value: string) => (/^\d{4}-\d{2}-\d{2}/.test(value) ? formatIsoDate(value) : value);
  return `Two of these disagree about “${c.topic}”: “${c.a.title}” says ${show(c.a.value)} and “${c.b.title}” says ${show(c.b.value)}. I’m not picking one — open either record to check which is right.`;
}

function dateSentence(evidence: AnswerEvidence): string {
  if (evidence.dates.length === 0) return '';
  const upcoming = evidence.dates.filter((d) => d.iso >= new Date().toISOString().slice(0, 10));
  const chosen = (upcoming.length ? upcoming : evidence.dates).slice(0, 3);
  return `Dates recorded: ${chosen
    .map((d) => `${d.label} (${formatIsoDate(d.iso)}, from “${d.context}”)`)
    .join('; ')}.`;
}

function openTasksTotal(input: ComposeInput): number {
  return input.openTasks;
}

/* ------------------------------------------------------------------ */
/* kind-specific answers                                               */
/* ------------------------------------------------------------------ */

function tasksAnswer(input: ComposeInput): ComposedAnswer {
  const { evidence, openTasks, openReminders } = input;

  const taskLines = evidence.tasks.map(
    (t) => `“${t.title}” (${t.deadline ? `${t.reason.toLowerCase()}, ${shortDate(t.deadline)}` : 'no deadline'})`,
  );
  const reminderLines = evidence.reminders.map(
    (r) => `“${r.title}” (${r.reason.toLowerCase()}${r.dueAt ? `, ${shortDate(r.dueAt)}` : ''})`,
  );

  if (taskLines.length === 0 && reminderLines.length === 0) {
    const nothing =
      openTasks === 0 && openReminders === 0
        ? 'You have nothing open right now — no pending tasks and no upcoming reminders.'
        : `Nothing matched this question. You have ${plural(openTasks, 'open task')} and ${plural(openReminders, 'reminder')} saved — ask “what tasks are still pending” to see them all.`;
    return {
      text: nothing,
      status: 'answered',
      kind: input.understanding.kind,
      mode: input.understanding.mode,
    };
  }

  const parts: string[] = [];
  const total = openTasks + openReminders;
  const shown = taskLines.length + reminderLines.length;
  parts.push(
    shown === total
      ? `You have ${plural(openTasks, 'open task')} and ${plural(openReminders, 'upcoming reminder')}.`
      : `${shown} of your ${total} open items match this.`,
  );
  if (taskLines.length) parts.push(`Tasks: ${list(taskLines, 6)}.`);
  if (reminderLines.length) parts.push(`Reminders: ${list(reminderLines, 6)}.`);

  return {
    text: parts.join(' '),
    status: 'answered',
    kind: input.understanding.kind,
    mode: input.understanding.mode,
  };
}

function remindersAnswer(input: ComposeInput): ComposedAnswer {
  const { evidence, openReminders } = input;
  if (evidence.reminders.length === 0) {
    return {
      text:
        openReminders === 0
          ? 'You have no upcoming reminders on this device. Your reminder list is empty, so there is nothing to report.'
          : `There ${openReminders === 1 ? 'is' : 'are'} ${plural(openReminders, 'reminder')} saved, but none matched this question.`,
      status: 'answered',
      kind: 'reminder',
      mode: input.understanding.mode,
    };
  }
  const lines = evidence.reminders.map(
    (r) => `“${r.title}” — ${r.reason.toLowerCase()}${r.dueAt ? ` (${shortDate(r.dueAt)})` : ''}`,
  );
  return {
    text: `You have ${plural(evidence.reminders.length, 'open reminder')}: ${list(lines, 5)}.`,
    status: 'answered',
    kind: 'reminder',
    mode: input.understanding.mode,
  };
}

function datesAnswer(input: ComposeInput): ComposedAnswer {
  const { evidence, resolution } = input;
  const today = new Date().toISOString().slice(0, 10);
  const upcoming = evidence.dates.filter((d) => d.iso >= today);

  if (evidence.dates.length === 0) {
    return {
      text: `${NO_RESULTS_LINE} None of the memories I could read contain a date, and I won’t invent one.`,
      status: 'no_results',
      kind: input.understanding.kind,
      mode: input.understanding.mode,
    };
  }

  const limit = input.understanding.mode === 'quick' ? 3 : 6;
  const chosen = (upcoming.length ? upcoming : evidence.dates).slice(0, limit);
  const subj = resolution.subject;
  const label =
    subj && (subj.type === 'memory' || subj.type === 'entity')
      ? chosen.every((d) => d.memoryId === subj.id || subj.type === 'entity')
        ? subj.label
        : ''
      : '';

  const prefix = label
    ? `${plural(chosen.length, 'date')} recorded for ${label}:`
    : upcoming.length
      ? `${plural(upcoming.length, 'upcoming date')} in your memories:`
      : `No future dates are recorded, but ${plural(evidence.dates.length, 'past date')} are:`;

  const body = chosen
    .map((d) => `${d.label} — ${formatIsoDate(d.iso)} (from “${d.context}”)`)
    .join('; ');

  return {
    text: `${prefix} ${body}.${evidence.conflicts.length ? ` ${conflictSentence(evidence)}` : ''}`,
    status: 'answered',
    kind: input.understanding.kind,
    mode: input.understanding.mode,
  };
}

function whyAnswer(input: ComposeInput): ComposedAnswer {
  const { evidence } = input;
  const reasonCue =
    /because|reason|so that|in order to|since|due to|due to|as we|explained that/i;
  const withReason = evidence.memories.find((m) => reasonCue.test(m.excerpt));

  if (!withReason) {
    // Only the surrounding records are known — never invent a cause.
    if (evidence.memories.length === 0) {
      return {
        text: `${NO_RESULTS_LINE} I also don’t have a reason written down for this.`,
        status: 'no_results',
        kind: 'why',
        mode: input.understanding.mode,
      };
    }
    return {
      text: `I couldn’t find a reason written down in your memories. What I do have is ${recordPhrase(evidence)}. If the reason is important, add it to that memory and ask me again.`,
      status: 'partial',
      kind: 'why',
      mode: input.understanding.mode,
    };
  }

  return {
    text: `The reason is recorded in “${withReason.title}” — “${withReason.excerpt}”. That is the only place your memories explain it.`,
    status: 'answered',
    kind: 'why',
    mode: input.understanding.mode,
  };
}

function howAnswer(input: ComposeInput): ComposedAnswer {
  const { evidence } = input;
  const instructionCue = /\b(step|first|then|next|finally|how to|you need to|must|remember to|procedure|instructions?)\b/i;
  const withSteps = evidence.memories.find((m) => instructionCue.test(m.excerpt));

  if (!withSteps) {
    if (evidence.memories.length === 0) {
      return {
        text: `${NO_RESULTS_LINE} I don’t have instructions saved for this either.`,
        status: 'no_results',
        kind: 'how',
        mode: input.understanding.mode,
      };
    }
    return {
      text: `I didn’t find step-by-step instructions in your memories. The closest record is ${recordPhrase(evidence)}, but it doesn’t explain how to do it.`,
      status: 'partial',
      kind: 'how',
      mode: input.understanding.mode,
    };
  }

  return {
    text: `Your notes on this are in “${withSteps.title}” — “${withSteps.excerpt}”. That is what you saved; I’m not adding steps of my own.`,
    status: 'answered',
    kind: 'how',
    mode: input.understanding.mode,
  };
}

function exploreAnswer(input: ComposeInput): ComposedAnswer {
  const { evidence, resolution } = input;
  const label = subjectLabel(resolution.subject);
  const people = uniqueNames(evidence, ['person']);
  const projects = uniqueNames(evidence, ['project', 'product', 'organisation']);
  const places = uniqueNames(evidence, ['place']);

  const parts: string[] = [];
  parts.push(
    label
      ? `Connections around ${label}: ${plural(evidence.memories.length, 'memory', 'memories')}.`
      : `${plural(evidence.memories.length, 'memory', 'memories')} connected to this.`,
  );
  if (people.length) parts.push(`People: ${list(people, 5)}.`);
  if (projects.length) parts.push(`Projects and organisations: ${list(projects, 5)}.`);
  if (places.length) parts.push(`Places: ${list(places, 4)}.`);
  if (evidence.dates.length) {
    parts.push(
      `Dates: ${list(evidence.dates.slice(0, 4).map((d) => `${d.label} (${formatIsoDate(d.iso)})`), 4)}.`,
    );
  }
  if (evidence.relationships.length) {
    parts.push(
      `Linked records: ${list(
        evidence.relationships.slice(0, 4).map((r) => `“${r.otherTitle}” (${r.type.replace('shared-', 'same ')})`),
        4,
      )}.`,
    );
  }
  // With a small library the counts above can be thin. Say what the records
  // actually are, so "Explore" never reads as an empty shell.
  const titles = evidence.memories.slice(0, 6).map((memory) => `“${memory.title}”`);
  if (titles.length > 0) {
    parts.push(`The records themselves: ${list(titles, 6)}.`);
  }
  const categories = uniqueCategories(evidence);
  if (categories.length > 1) {
    parts.push(`They sit across ${list(categories, 4)}.`);
  }
  if (people.length === 0 && projects.length === 0 && places.length === 0) {
    parts.push(
      evidence.memories.length <= 2
        ? 'No people, projects or places were detected in these records yet — that is expected with so few saved, and nothing is invented to fill the gap.'
        : 'No further people, projects or places were detected in these records.',
    );
  }
  parts.push(othersSentence(evidence, 6));
  const facts = factSentences(evidence);
  if (facts) parts.push(facts);

  return {
    text: parts.filter(Boolean).join(' '),
    status: 'answered',
    kind: input.understanding.kind,
    mode: 'explore',
  };
}

/** The library shelves these records actually sit on, most common first. */
function uniqueCategories(evidence: AnswerEvidence): string[] {
  const counts = new Map<string, number>();
  for (const memory of evidence.memories) {
    const label = memory.categoryLabel;
    if (!label) continue;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([label]) => label);
}

function uniqueNames(evidence: AnswerEvidence, types: string[]): string[] {
  // The entity table is the source of truth for names: a slug would turn
  // "TrainConnect" into "Train Connect", and the pipeline already stored the
  // name the text actually used. Falls back to the slug only if the table has
  // no row for the id (e.g. an entity the user deleted).
  const byId = new Map<string, Entity>(loadEntities().map((entity) => [entity.id, entity]));
  const names = new Set<string>();
  for (const memory of evidence.memories) {
    for (const id of memory.entityIds) {
      const entity = byId.get(id);
      if (entity) {
        const type = entity.type === 'brand' ? 'organisation' : entity.type;
        if (!types.includes(type)) continue;
        names.add(entity.name);
        continue;
      }
      const match = /^ent_(person|project|product|organisation|place|event)_(.+)$/.exec(id);
      if (!match) continue;
      if (!types.includes(match[1])) continue;
      names.add(prettifySlug(match[2]));
    }
  }
  return [...names];
}

function prettifySlug(slug: string): string {
  return slug
    .split('-')
    .map((word) => (word.length ? word[0].toUpperCase() + word.slice(1) : word))
    .join(' ');
}

function detailedAnswer(input: ComposeInput): ComposedAnswer {
  const { evidence, resolution, understanding } = input;
  const label = subjectLabel(resolution.subject);
  const header = label
    ? `Here is what your memories say about ${label} — ${plural(evidence.memories.length, 'matching memory', 'matching memories')}:`
    : `Here is what I found — ${plural(evidence.memories.length, 'matching memory', 'matching memories')}:`;

  const rows = evidence.memories.map((m) => {
    const when = shortDate(m.date);
    const meta = [when, m.categoryLabel, m.source].filter(Boolean).join(' · ');
    const excerpt = m.excerpt ? ` “${m.excerpt}”` : '';
    const reason = m.matchReason ? ` [matched: ${m.matchReason}]` : '';
    return `• “${m.title}” (${meta})${excerpt}${reason}`;
  });

  const parts = [header, ...rows];

  if (understanding.wantsDate) {
    const dateLine = dateSentence(evidence);
    if (dateLine) parts.push(dateLine);
  } else if (evidence.dates.length) {
    parts.push(dateSentence(evidence));
  }

  const facts = factSentences(evidence);
  if (facts) parts.push(facts);

  if (evidence.relationships.length) {
    parts.push(
      `Linked: ${list(
        evidence.relationships.slice(0, 4).map((r) => `“${r.otherTitle}” (${r.type.replace('shared-', 'same ')})`),
        4,
      )}.`,
    );
  }

  const conflict = conflictSentence(evidence);
  if (conflict) parts.push(conflict);

  return {
    text: parts.filter(Boolean).join('\n'),
    status: 'answered',
    kind: understanding.kind,
    mode: 'detailed',
  };
}

function quickAnswer(input: ComposeInput): ComposedAnswer {
  const { evidence, resolution, understanding } = input;
  const label = subjectLabel(resolution.subject);
  const parts: string[] = [];

  if (understanding.wantsPerson) {
    const people = uniqueNames(evidence, ['person']);
    if (people.length) {
      parts.push(
        `${label ? `In the memories about ${label}` : 'In your memories'}, the ${people.length === 1 ? 'person' : 'people'} mentioned ${people.length === 1 ? 'is' : 'are'} ${list(people, 4)}.`,
      );
    } else if (evidence.memories.length) {
      parts.push(
        `I found ${plural(evidence.memories.length, 'memory', 'memories')} about this, but none of them names a person. I won’t guess one.`,
      );
    }
  }

  if (understanding.wantsDate) {
    const upcoming = evidence.dates.filter((d) => d.iso >= new Date().toISOString().slice(0, 10));
    const chosen = upcoming[0] ?? evidence.dates[0];
    if (chosen) {
      parts.push(`${chosen.label}: ${formatIsoDate(chosen.iso)} (from “${chosen.context}”).`);
    }
  }

  if (parts.length === 0) {
    parts.push(leadSentence(evidence));
  }

  // A saved file whose text could not be read is still evidence that it exists,
  // but nothing inside it may be described.
  if (evidence.memories[0] && !evidence.memories[0].excerpt) {
    parts.push(
      'Its text could not be read on this device, so I can’t quote what is inside it — only that it is saved.',
    );
    return {
      text: parts.filter(Boolean).join(' '),
      status: 'partial',
      kind: understanding.kind,
      mode: 'quick',
    };
  }

  const others = othersSentence(evidence, 1);
  if (others) parts.push(others);

  const facts = factSentences(evidence);
  if (facts) parts.push(facts);

  const conflict = conflictSentence(evidence);
  if (conflict) parts.push(conflict);

  return {
    text: parts.filter(Boolean).join(' '),
    status: 'answered',
    kind: understanding.kind,
    mode: 'quick',
  };
}

/* ------------------------------------------------------------------ */
/* entry point                                                         */
/* ------------------------------------------------------------------ */

export function composeAnswer(input: ComposeInput): ComposedAnswer {
  const { understanding, resolution, evidence, librarySize, usedContext } = input;

  /**
   * A follow-up must say that it is one: the answer is only valid because the
   * previous turn established the subject.
   */
  const carry = (answer: ComposedAnswer): ComposedAnswer =>
    usedContext && (answer.status === 'answered' || answer.status === 'partial')
      ? {
          ...answer,
          // Its own sentence, so the answer's own capitalisation is untouched
          // (a colon followed by a capital read as a double capital).
          text: `Following on from your last question. ${answer.text}`,
        }
      : answer;

  /* ---------- 1. the question needs a subject we cannot identify ---------- */
  if (resolution.ambiguous && resolution.options.length > 0) {
    return {
      text: `I have ${plural(resolution.options.length, 'possible match', 'possible matches')} for “${resolution.reference ?? 'that'}”. Which one did you mean?`,
      status: 'clarify',
      kind: understanding.kind,
      mode: understanding.mode,
      clarification: {
        question: 'Which one did you mean?',
        options: resolution.options,
      },
    };
  }

  if (resolution.reference && !resolution.subject && resolution.options.length === 0) {
    return {
      text: NO_CONTEXT_LINE.replace('{term}', resolution.reference),
      status: 'no_results',
      kind: understanding.kind,
      mode: understanding.mode,
    };
  }

  /* ---------- 2. a name typed but no record backs it ---------- */
  if (
    resolution.subject?.type === 'text' &&
    evidence.memories.length === 0 &&
    evidence.facts.length === 0
  ) {
    return {
      text: `${NO_RESULTS_LINE} Nothing on this device mentions “${resolution.subject.label}” — not in a memory title, its text, a tag, a person or a project.`,
      status: 'no_results',
      kind: understanding.kind,
      mode: understanding.mode,
    };
  }

  /* ---------- 3. structured questions ---------- */
  if (understanding.kind === 'task') return carry(tasksAnswer(input));
  if (understanding.kind === 'reminder') return carry(remindersAnswer(input));

  /* ---------- 4b. counts come from the library itself ---------- */
  if (understanding.kind === 'count') {
    const label = resolution.subject && 'label' in resolution.subject ? resolution.subject.label : '';
    const parts: string[] = [];
    if (label) {
      parts.push(
        `I found ${plural(evidence.memories.length, 'memory', 'memories')} about ${label}, out of ${plural(librarySize, 'memory', 'memories')} saved on this device.`,
      );
    } else {
      parts.push(`You have ${plural(librarySize, 'memory', 'memories')} saved on this device.`);
    }
    if (evidence.dates.length) parts.push(`${plural(evidence.dates.length, 'dated entry', 'dated entries')} among them.`);
    if (evidence.tasks.length || evidence.reminders.length) {
      parts.push(
        `${plural(openTasksTotal(input), 'open task')} and ${plural(input.openReminders, 'upcoming reminder')}.`,
      );
    }
    return carry({
      text: parts.join(' '),
      status: evidence.memories.length > 0 || !label ? 'answered' : 'no_results',
      kind: 'count',
      mode: understanding.mode,
    });
  }

  /* ---------- 4c. a literal date the user named ---------- */
  if (understanding.explicitDate) {
    const iso = understanding.explicitDate;
    const label = understanding.explicitDateLabel
      ? understanding.explicitDateLabel.replace(/\b[a-z]/g, (c) => c.toUpperCase())
      : iso;
    const onThatDay = evidence.dates.filter((d) => d.iso === iso);
    if (onThatDay.length > 0) {
      return carry({
        text: `On ${formatIsoDate(iso)} your memories have: ${list(
          onThatDay.map((d) => `“${d.context}” (${d.label})`),
          4,
        )}. That is the only date that matches “${label}”.`,
        status: 'answered',
        kind: understanding.kind,
        mode: understanding.mode,
      });
    }
    if (evidence.memories.length > 0) {
      return carry({
        text: `Nothing in your saved memories falls on ${formatIsoDate(iso)}. The closest records for “${label}” are listed below, but none of them stores that date.`,
        status: 'partial',
        kind: understanding.kind,
        mode: understanding.mode,
      });
    }
    return {
      text: `${NO_RESULTS_LINE} No memory on this device stores ${formatIsoDate(iso)} as a date.`,
      status: 'no_results',
      kind: understanding.kind,
      mode: understanding.mode,
    };
  }

  /* ---------- 4d. an overview of the people the library names ---------- */
  if (
    understanding.kind === 'person' &&
    !resolution.subject &&
    (input.libraryPeople?.length ?? 0) > 0
  ) {
    const people = input.libraryPeople ?? [];
    return carry({
      text: `Your memories name ${plural(people.length, 'person', 'people')}: ${list(
        people.map((p) => `${p.name} (${plural(p.memories, 'memory', 'memories')})`),
        5,
      )}. Ask about one of them and I’ll show the records — I’m reading names the extractor found in your own text, not guessing.`,
      status: 'answered',
      kind: 'person',
      mode: understanding.mode,
    });
  }

  /* ---------- 4. nothing at all ---------- */
  // v1.9: a connected calendar is a real source of truth about the schedule, so an
  // empty memory library is no longer "I have nothing to search" — the calendar
  // sentence is composed after this composer runs and would otherwise be lost.
  const hasCalendarEvidence = (evidence.calendar ?? []).length > 0;
  if (evidence.memories.length === 0 && evidence.reminders.length === 0 && evidence.facts.length === 0 && !hasCalendarEvidence) {
    if (librarySize === 0) {
      return {
        text: `${NO_RESULTS_LINE} Your library is empty, so there is nothing for me to search yet — add a note, a bill, a booking or a date and ask again.`,
        status: 'no_results',
        kind: understanding.kind,
        mode: understanding.mode,
      };
    }
    const hint =
      understanding.kind === 'person'
        ? 'No memory on this device names a person yet — once a record mentions someone by name, ask me about them.'
        : understanding.timeWindow
          ? 'I searched everything on this device for that period.'
          : 'Try the name of a project or a person, a tag you use, or a category — or save it as a memory and ask me again.';
    return {
      text: `${NO_RESULTS_LINE} ${hint}`,
      status: 'no_results',
      kind: understanding.kind,
      mode: understanding.mode,
    };
  }

  /* ---------- 5. why / how get their own honest treatment ---------- */
  if (understanding.kind === 'why') return carry(whyAnswer(input));
  if (understanding.kind === 'how') return carry(howAnswer(input));

  /* ---------- 6. date questions ---------- */
  if (understanding.kind === 'date' || (understanding.wantsDate && evidence.dates.length > 0)) {
    const dated = datesAnswer(input);
    if (dated.status === 'answered') return carry(dated);
    // No dates at all: fall through to the general answer about the records.
  }

  /* ---------- 7. an empty question with only facts to offer ---------- */
  if (evidence.memories.length === 0 && evidence.facts.length > 0) {
    return carry({
      text: `${factSentences(evidence)} Those facts are stored locally; the memories behind them are listed below.`,
      status: 'answered',
      kind: understanding.kind,
      mode: understanding.mode,
    });
  }

  /* ---------- 8. mode-driven composition ---------- */
  if (understanding.mode === 'explore') return carry(exploreAnswer(input));
  if (understanding.mode === 'detailed') return carry(detailedAnswer(input));
  return carry(quickAnswer(input));
}
