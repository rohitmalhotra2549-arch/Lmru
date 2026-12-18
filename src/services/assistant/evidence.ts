/**
 * Layer 4 — evidence retrieval.
 *
 * One place that decides which local records may support an answer. It reads:
 *
 *   • the warm in-memory index (`MemoryIndexService`) — titles, full text, tags,
 *     entity names, date labels, file names;
 *   • the structured intelligence records (entities, dates) from the pipeline;
 *   • confirmed and suggested personal facts;
 *   • scored relationships (never rejected ones);
 *   • reminders and tasks;
 *   • source metadata (how a record was captured + its library category).
 *
 * Everything returned is a reference to a stored record plus the reason it
 * matched. Nothing is generated here.
 */

import type {
  EvidenceTranscriptRef,
  AnswerFeedbackEntry,
  AnswerEvidence,
  EvidenceCalendarRef,
  EvidenceContactRef,
  AnswerMode,
  Entity,
  EvidenceConflict,
  EvidenceDateRef,
  EvidenceDocumentRef,
  EvidenceFactRef,
  EvidenceMemoryRef,
  EvidenceRelationshipRef,
  EvidenceReminderRef,
  EvidenceTaskRef,
  Memory,
  MemoryCategory,
  MemoryIntelligence,
  PersonalFact,
  Relationship,
  Reminder,
  ResolvedSubject,
  Task,
  UnderstoodQuestion,
} from '../../types';
import type { MemoryIndexService } from '../interfaces';
import { categoryMeta, categoryOf, sourceLabel } from '../../lib/categories';
import { dayDiff, memoryDateOf } from '../../lib/memoryUtils';
import { fieldLabel, searchDocuments } from '../documents/askBridge';
import { searchTranscripts } from '../audio/askBridge';
import { loadFacilities } from './localRecords';
import { subjectQuery } from './contextResolver';
import { storageKey } from '../local/storage';

export interface EvidenceDeps {
  index: MemoryIndexService;
  /**
   * v1.9: the calendar mirror and the imported contacts. Optional so the answer
   * engine still works in a build (or a test) where neither is connected — in that
   * case the calendar section is simply absent, not "empty".
   */
  calendar?: CalendarEvidenceSource;
  contacts?: ContactsEvidenceSource;
}

/** The narrow slice of `LocalCalendarService` the evidence gatherer needs. */
export interface CalendarEvidenceSource {
  answerQuestion(question: string, now?: Date): {
    window: { fromIso: string; toIso: string; label: string; ambiguous: boolean; clarify: string | null; singleDay: boolean };
    hits: { event: unknown; score: number; matched: string[]; people: string[] }[];
    clarify: string | null;
    calendarsUsed: string[];
  };
  selected(): unknown[];
}

/** The narrow slice of `LocalContactsService` the evidence gatherer needs. */
export interface ContactsEvidenceSource {
  memoriesForQuestion(question: string): Promise<{
    contact: { id: string; name: string } | null;
    ambiguous: boolean;
    candidates: { id: string; name: string }[];
    memories: Memory[];
  }>;
}

export interface EvidenceInput {
  understanding: UnderstoodQuestion;
  subject: ResolvedSubject | null;
  memories: Memory[];
  reminders: Reminder[];
  tasks: Task[];
  deps: EvidenceDeps;
  /** Memory ids the previous answer cited — used for follow-ups. */
  priorMemoryIds?: string[];
}

// v1.3: detailed was capped at six, which hid real matches. Twelve is still a
// bounded answer, and the UI offers "show all" rather than silently truncating.
const LIMITS: Record<AnswerMode, number> = { quick: 3, detailed: 12, explore: 8 };

function excerptFor(memory: Memory, needle: string | null): string {
  const text = (memory.content || memory.transcript || '').replace(/\s+/g, ' ').trim();
  if (!text) {
    // No body: quote whatever the record does carry, so the card is still true.
    if (memory.importantDate) {
      const when = new Date(`${memory.importantDate.slice(0, 10)}T00:00:00`).toLocaleDateString(
        undefined,
        { day: 'numeric', month: 'short', year: 'numeric' },
      );
      return `${memory.importantDateLabel ?? 'Important date'}: ${when}`;
    }
    if (memory.url) return memory.url;
    if (memory.fileName ?? memory.documentName) return memory.fileName ?? memory.documentName ?? '';
    return '';
  }
  if (needle) {
    const idx = text.toLowerCase().indexOf(needle.toLowerCase());
    if (idx > 60) {
      const start = Math.max(0, idx - 60);
      return `…${text.slice(start, start + 170).trim()}`;
    }
  }
  return text.length > 190 ? `${text.slice(0, 190).trim()}…` : text;
}

/** Dates inside a memory that actually matter for a date question. */
function relevantDates(record: MemoryIntelligence | undefined, memory: Memory): string[] {
  const dates: string[] = [];
  if (memory.importantDate) dates.push(memory.importantDate);
  for (const date of record?.dates ?? []) dates.push(date.iso);
  return dates;
}

/** Feedback rows, read straight from the local store (the engine's own data). */
function readFeedback(): AnswerFeedbackEntry[] {
  try {
    return JSON.parse(window.localStorage.getItem(storageKey('ask.feedback')) ?? '[]') as AnswerFeedbackEntry[];
  } catch {
    return [];
  }
}

export async function gatherEvidence(input: EvidenceInput): Promise<AnswerEvidence> {
  const { understanding, subject, memories, reminders, tasks, deps } = input;
  const { records, facts, relationships } = loadFacilities();

  // Keep the index warm; this is a signature comparison, not a rebuild.
  deps.index.ensure(memories);

  // A category is a filter, not a search term: inside "purchases" the words the
  // user actually said ("electricity bill") still have to do the ranking.
  const queryText =
    subject?.type === 'category'
      ? understanding.tokens.join(' ')
      : subjectQuery(subject, understanding.tokens);
  const limit = LIMITS[understanding.mode];
  const byId = new Map(memories.map((m) => [m.id, m]));

  /* ---------------- scope ---------------- */
  let scopeIds: string[] | null = null;
  // Only a question that *points back* ("it", "that person") is scoped to the
  // previous answer. A question that names its own subject is never narrowed by
  // what was discussed before.
  if (understanding.reference && input.priorMemoryIds?.length) {
    scopeIds = input.priorMemoryIds;
  }

  /* ---------------- index hits ---------------- */
  const hits = await deps.index.search(
    {
      text: queryText || undefined,
      entityId: subject?.type === 'entity' ? subject.id : undefined,
      category: subject?.type === 'category' ? (subject.id as MemoryCategory) : undefined,
      from: undefined,
      to: undefined,
      limit: 40,
    },
    memories,
  );

  const hitIds = new Set(hits.map((hit) => hit.memoryId));
  const scored = new Map<string, EvidenceMemoryRef>();
  const tokens = [
    ...understanding.tokens,
    ...(subject && 'label' in subject ? subject.label.toLowerCase().split(/\s+/) : []),
  ].filter((t) => t.length > 2);

  const push = (memory: Memory, score: number, reason: string) => {
    const existing = scored.get(memory.id);
    if (existing) {
      existing.score += score;
      if (reason && !existing.matchReason.includes(reason)) {
        existing.matchReason = `${existing.matchReason} · ${reason}`;
      }
      return;
    }
    const record = records[memory.id];
    const meta = categoryMeta(categoryOf(memory));
    const needle = tokens.find((t) => memory.content?.toLowerCase().includes(t)) ?? null;
    scored.set(memory.id, {
      memoryId: memory.id,
      title: memory.title,
      excerpt: excerptFor(memory, needle),
      category: categoryOf(memory),
      categoryLabel: meta.label,
      source: sourceLabel(memory),
      date: memory.importantDate ?? memoryDateOf(memory),
      dateLabel: memory.importantDate
        ? (memory.importantDateLabel ?? 'Important date')
        : 'Memory date',
      matchReason: reason,
      score,
      entityIds: (record?.entities ?? []).map((e) => e.entityId),
    });
  };

  for (const hit of hits) {
    const memory = byId.get(hit.memoryId);
    if (!memory) continue;
    if (scopeIds && !scopeIds.includes(memory.id)) continue;
    const reasons = hit.reasons.join(' · ');
    push(memory, 2 + Math.min(4, hit.score / 3), reasons || 'Matched your question');
  }

  /* ---------------- structured signals ---------------- */
  for (const memory of memories) {
    if (scopeIds && !scopeIds.includes(memory.id)) continue;

    // Time-window questions are answered by records inside the window. This
    // works from the record's own date, so it does not need the pipeline.
    if (understanding.timeWindow) {
      const diff = dayDiff(memoryDateOf(memory));
      const inside =
        (understanding.timeWindow === 'today' && diff === 0) ||
        (understanding.timeWindow === 'yesterday' && diff === -1) ||
        (understanding.timeWindow === 'week' && diff >= -7 && diff <= 0) ||
        (understanding.timeWindow === 'month' && diff >= -31 && diff <= 0) ||
        (understanding.timeWindow === 'year' && diff >= -365 && diff <= 0);
      if (inside) push(memory, 2.5, 'Saved inside the period you asked about');
    }

    // A category the question implied. Only members that also match the words
    // qualify — sitting on a shelf is not evidence for a specific question.
    if (subject?.type === 'category' && categoryOf(memory) === subject.id) {
      if (hitIds.has(memory.id)) {
        push(memory, 1.5, `Filed under ${categoryMeta(categoryOf(memory)).label}`);
      }
    }

    // A date the question named, matched against the date the record stores.
    if (understanding.explicitDate) {
      const wanted = understanding.explicitDate;
      const stored = [
        ...(memory.importantDate ? [memory.importantDate.slice(0, 10)] : []),
        ...(records[memory.id]?.dates ?? []).map((date) => date.iso),
      ];
      if (stored.includes(wanted)) {
        push(memory, 6, `Dated ${understanding.explicitDateLabel ?? wanted}`);
      }
    }

    const record = records[memory.id];
    if (!record) continue;

    // A resolved entity is the strongest possible signal.
    if (subject?.type === 'entity' && record.entities.some((e) => e.entityId === subject.id)) {
      push(memory, 6, `Mentions ${subject.label}`);
    }

    // Date questions care about records that carry a date.
    if ((understanding.wantsDate || understanding.kind === 'date') && relevantDates(record, memory).length) {
      push(memory, 1.5, 'Carries a date');
    }
  }

  /* ---------------- explicit feedback, applied deterministically ---------- */
  // If the user reported a record as wrong evidence, it is demoted for every
  // question — and the card says why. This is the *only* learning this engine
  // does: one explicit signal, applied the same way every time. There is no
  // model, no inference from silence, and no hidden weighting.
  const wrongEvidence = new Set(
    readFeedback()
      .filter((entry) => entry.kind === 'wrong-evidence' && entry.sourceId)
      .map((entry) => entry.sourceId as string),
  );
  for (const row of scored.values()) {
    if (!wrongEvidence.has(row.memoryId)) continue;
    row.score = Math.max(0, row.score - 4);
    row.matchReason = `${row.matchReason} · You reported this record as wrong evidence`;
  }

  /* ---------------- keep only records with real support ---------------- */
  const categorySubject = subject?.type === 'category' ? subject.id : null;
  const ordered = [...scored.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    // Tie-break 1: inside a category question, a record filed on that shelf
    // leads — the words still decide the ranking, this only settles a draw.
    if (categorySubject) {
      const aIn = a.category === categorySubject ? 1 : 0;
      const bIn = b.category === categorySubject ? 1 : 0;
      if (aIn !== bIn) return bIn - aIn;
    }
    // Tie-break 2: the newer record first (a date the user can verify).
    const aDate = a.date ?? '';
    const bDate = b.date ?? '';
    if (aDate !== bDate) return bDate.localeCompare(aDate);
    // Tie-break 3: stable, alphabetical by title, so results never shuffle.
    return a.title.localeCompare(b.title);
  });

  // Relevance floor: a record that only shares a category (or only shares a
  // time window) with the strongest hit is not evidence for this question, and
  // must not be dragged into the answer just to fill the list.
  const best = ordered[0]?.score ?? 0;
  const floor = best * 0.25;
  const top = ordered.filter((row) => row.score >= floor).slice(0, limit);

  /* ---------------- facts ---------------- */
  const label = subject && 'label' in subject ? subject.label.toLowerCase() : '';
  const subjectEntityId = subject?.type === 'entity' ? subject.id : null;
  const factsOut: EvidenceFactRef[] = (facts as PersonalFact[])
    .filter((fact) => {
      if (fact.status === 'rejected') return false;
      const memoryOverlap = fact.memoryIds.some((id) => top.some((m) => m.memoryId === id));
      const entityMatch = subjectEntityId ? fact.entityId === subjectEntityId : false;
      const textMatch = label ? fact.statement.toLowerCase().includes(label) : false;
      return memoryOverlap || entityMatch || textMatch;
    })
    .slice(0, 4)
    .map((fact) => ({
      factId: fact.id,
      statement: fact.statement,
      status: fact.status === 'confirmed' ? 'confirmed' : 'suggested',
      confidence: fact.confidence,
      memoryIds: fact.memoryIds,
    }));

  /* ---------------- relationships ---------------- */
  const topIds = new Set(top.map((m) => m.memoryId));
  const relOut: EvidenceRelationshipRef[] = (relationships as Relationship[])
    .filter(
      (rel) =>
        rel.method !== 'user-rejected' &&
        (topIds.has(rel.a) || topIds.has(rel.b)) &&
        (rel.method === 'user-confirmed' || rel.score >= 50),
    )
    .sort((a, b) => {
      const weight = (r: Relationship) => (r.method === 'user-confirmed' ? 2 : 1) * r.score;
      return weight(b) - weight(a);
    })
    .slice(0, understanding.mode === 'explore' ? 10 : 4)
    .map((rel) => {
      const otherId = topIds.has(rel.a) && topIds.has(rel.b) ? (rel.b === top[0]?.memoryId ? rel.a : rel.b) : topIds.has(rel.a) ? rel.b : rel.a;
      const otherTitle =
        byId.get(otherId)?.title ??
        (top.find((m) => m.memoryId === otherId)?.title ?? 'a memory');
      return {
        id: rel.id,
        type: rel.type,
        otherMemoryId: otherId,
        otherTitle,
        evidence: rel.evidence,
        method: rel.method,
      };
    });

  /* ---------------- dates ---------------- */
  const datesOut: EvidenceDateRef[] = [];
  for (const memory of top) {
    const record = records[memory.memoryId];
    for (const date of record?.dates ?? []) {
      datesOut.push({
        memoryId: memory.memoryId,
        iso: date.iso,
        label: date.label,
        kind: date.kind,
        context: date.context || memory.title,
      });
    }
    const source = byId.get(memory.memoryId);
    if (source?.importantDate) {
      datesOut.push({
        memoryId: memory.memoryId,
        iso: source.importantDate.slice(0, 10),
        label: source.importantDateLabel ?? 'Important date',
        kind: 'important',
        context: source.title,
      });
    }
  }
  const uniqueDates = [...new Map(datesOut.map((d) => [`${d.memoryId}:${d.iso}:${d.label}`, d])).values()].sort(
    (a, b) => a.iso.localeCompare(b.iso),
  );

  /* ---------------- reminders & tasks ---------------- */
  const reminderOut: EvidenceReminderRef[] = [];
  const taskOut: EvidenceTaskRef[] = [];

  // People say "pending tasks" when they mean reminders, so a task question
  // looks at both collections and labels each row for what it really is. A date
  // question does *not* pull reminders in — those are a different kind of record.
  const wantsReminders = understanding.kind === 'reminder' || understanding.kind === 'task';
  const wantsTasks = understanding.kind === 'task';

  if (wantsReminders) {
    for (const reminder of reminders) {
      if (reminder.status === 'completed' || reminder.status === 'paused') continue;
      const matches =
        wantsReminders ||
        (label ? `${reminder.title} ${reminder.description ?? ''}`.toLowerCase().includes(label) : false);
      if (!matches) continue;
      reminderOut.push({
        id: reminder.id,
        title: reminder.title,
        dueAt: reminder.dueAt,
        status: reminder.status,
        reason:
          new Date(reminder.dueAt).getTime() < Date.now()
            ? 'Past its due time'
            : new Date(reminder.dueAt).toDateString() === new Date().toDateString()
              ? 'Due today'
              : 'Scheduled',
      });
      if (reminderOut.length >= 5) break;
    }
  }

  if (wantsTasks) {
    for (const task of tasks) {
      if (task.status === 'completed') continue;
      taskOut.push({
        id: task.id,
        title: task.title,
        deadline: task.deadline,
        status: task.status,
        priority: task.priority,
        reason:
          !task.deadline
            ? 'No deadline'
            : new Date(task.deadline).getTime() < Date.now()
              ? 'Overdue'
              : new Date(task.deadline).toDateString() === new Date().toDateString()
                ? 'Due today'
                : 'Upcoming',
      });
      if (taskOut.length >= 6) break;
    }
  }

  /* ---------------- conflicts ---------------- */
  const conflicts = detectConflicts(top, records, byId);

  /* ---------------- v1.6: document text ---------------- */
  // Documents are searched by their *extracted text*, not their titles, and the
  // match carries the exact page/excerpt the answer may quote.
  /* ---------------- v1.8: spoken evidence ---------------- */
  const transcriptMatches = searchTranscripts({
    question: understanding.question,
    tokens: understanding.tokens,
    limit: understanding.mode === 'quick' ? 1 : 3,
  });
  const transcripts: EvidenceTranscriptRef[] = transcriptMatches.map((match) => ({
    audioId: match.audioId,
    transcriptId: match.transcriptId,
    segmentId: match.segmentId,
    title: match.title,
    fileName: match.fileName,
    score: match.score / 100,
    reason: match.reasons.join(' · '),
    excerpt: match.excerpt,
    startMs: match.startMs,
    endMs: match.endMs,
    corrected: match.corrected,
    confidence: match.confidence,
    language: match.language,
    date: match.date,
  }));

  const documentMatches = searchDocuments({
    question: understanding.question,
    tokens: understanding.tokens,
    limit: understanding.mode === 'quick' ? 2 : 4,
  });
  const documents: EvidenceDocumentRef[] = documentMatches.map((match) => ({
    documentId: match.documentId,
    memoryId: match.memoryId,
    title: match.title,
    fileName: match.fileName,
    categoryLabel: match.categoryLabel,
    score: match.score / 100,
    reason: match.reasons.join(' · '),
    excerpt: match.excerpt,
    page: match.page,
    blockIndex: match.blockIndex,
    excerptStart: match.start,
    excerptEnd: match.end,
    fieldLabel: match.field ? fieldLabel(match.field.type) : undefined,
    fieldValue: match.field?.value,
    date: match.date,
    dateLabel: match.dateLabel,
    ocrPage: match.ocrPage,
    ocrConfidence: match.ocrConfidence,
  }));

  /* ---------------- v1.9: calendar and contacts ---------------- */
  let calendarRefs: EvidenceCalendarRef[] = [];
  let calendarWindowLabel: string | undefined;
  let calendarClarify: string | null = null;
  const contactRefs: EvidenceContactRef[] = [];

  if (deps.calendar) {
    // Only ask the calendar when the question is about time or an event. A
    // question about an invoice should not drag a stand-up into the answer.
    const calendarish =
      understanding.kind === 'date' ||
      understanding.kind === 'reminder' ||
      /\b(meeting|meetings|appointment|appointments|calendar|schedule|scheduled|event|events|deadline|deadlines|birthday|birthdays|anniversary|agenda|diary|next week|this week|weekend|tomorrow|today|tonight|next month|this month)\b/i.test(
        understanding.question,
      );
    if (calendarish || (deps.contacts && /\b(involving|with)\b/i.test(understanding.question))) {
      const answer = deps.calendar.answerQuestion(understanding.question);
      calendarWindowLabel = answer.window.label;
      calendarClarify = answer.clarify;
      const refs = answer.hits.map((hit) => {
        const event = hit.event as {
          id: string;
          calendarId: string;
          calendarName: string;
          title: string;
          description: string;
          location: string;
          startIso: string;
          endIso: string;
          allDay: boolean;
          timeZone: string;
          status: number;
          kind: string;
          memoryId: string | null;
        };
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
          reason:
            hit.matched.length > 0
              ? `The entry matches ${hit.matched.slice(0, 3).map((word) => `“${word}”`).join(', ')} and falls in ${answer.window.label}.`
              : `It falls in ${answer.window.label}.`,
          matched: hit.matched,
          people: hit.people,
          memoryId: event.memoryId,
          scheduledOnly: true as const,
        } satisfies EvidenceCalendarRef;
      });
      calendarRefs = refs.slice(0, understanding.mode === 'quick' ? 4 : 8);
    }
  }

  if (deps.contacts) {
    // A named person is only ever resolved through a link the user confirmed.
    const resolved = await deps.contacts.memoriesForQuestion(understanding.question);
    if (resolved.contact) {
      contactRefs.push({
        contactId: resolved.contact.id,
        name: resolved.contact.name,
        memoryIds: resolved.memories.map((memory) => memory.id),
        reason:
          resolved.memories.length > 0
            ? `You confirmed ${resolved.memories.length} ${resolved.memories.length === 1 ? 'memory' : 'memories'} belong to ${resolved.contact.name}.`
            : `You imported ${resolved.contact.name}, but no memory is confirmed as theirs yet.`,
      });
      // Those memories join the evidence, quoted from their own words.
      for (const memory of resolved.memories) {
        if (top.some((ref) => ref.memoryId === memory.id)) continue;
        top.push({
          memoryId: memory.id,
          title: memory.title,
          excerpt: (memory.content || memory.transcript || '').slice(0, 190),
          category: memory.category ?? 'note',
          categoryLabel: categoryMeta(categoryOf(memory)).label,
          source: 'contact-link',
          date: memoryDateOf(memory),
          matchReason: `Confirmed as ${resolved.contact.name}'s memory`,
          score: 0.75,
          entityIds: [],
          relationshipNote: undefined,
        });
      }
    }
  }

  return {
    subject,
    memories: top,
    transcripts,
    documents,
    calendar: calendarRefs,
    contacts: contactRefs,
    calendarWindowLabel,
    calendarClarify,
    facts: factsOut,
    relationships: relOut,
    reminders: reminderOut,
    tasks: taskOut,
    dates: uniqueDates,
    conflicts,
  };
}

/**
 * Two records that state a *different* value for the same thing.
 *
 * Only literal, comparable values count: the same date label with two different
 * dates, or the same extracted date phrase with two different years. Anything
 * softer would be an assumption, not a conflict.
 */
function detectConflicts(
  memories: EvidenceMemoryRef[],
  records: Record<string, MemoryIntelligence>,
  byId: Map<string, Memory>,
): EvidenceConflict[] {
  const out: EvidenceConflict[] = [];

  const dated = memories
    .map((m) => ({ ref: m, memory: byId.get(m.memoryId) }))
    .filter((row) => row.memory?.importantDate);

  for (let i = 0; i < dated.length; i += 1) {
    for (let j = i + 1; j < dated.length; j += 1) {
      const a = dated[i];
      const b = dated[j];
      const labelA = (a.memory?.importantDateLabel ?? 'important date').toLowerCase().trim();
      const labelB = (b.memory?.importantDateLabel ?? 'important date').toLowerCase().trim();
      const sameLabel = labelA === labelB && labelA.length > 3;
      const dateA = a.memory?.importantDate?.slice(0, 10) ?? '';
      const dateB = b.memory?.importantDate?.slice(0, 10) ?? '';
      if (sameLabel && dateA && dateB && dateA !== dateB) {
        out.push({
          id: `conflict_${a.ref.memoryId}_${b.ref.memoryId}`,
          topic: a.memory?.importantDateLabel ?? 'Important date',
          a: { memoryId: a.ref.memoryId, title: a.ref.title, value: dateA },
          b: { memoryId: b.ref.memoryId, title: b.ref.title, value: dateB },
          note: `Both records use the label “${a.memory?.importantDateLabel}” but give different dates.`,
        });
      }
    }
  }

  // The same extracted phrase with different years (a renewal said twice).
  const byPhrase = new Map<string, { memoryId: string; title: string; iso: string }[]>();
  for (const memory of memories) {
    for (const date of records[memory.memoryId]?.dates ?? []) {
      const phrase = date.label.toLowerCase().replace(/\d{4}/g, '').trim();
      if (phrase.length < 5) continue;
      const list = byPhrase.get(phrase) ?? [];
      list.push({ memoryId: memory.memoryId, title: memory.title, iso: date.iso });
      byPhrase.set(phrase, list);
    }
  }
  for (const [phrase, list] of byPhrase) {
    const distinct = [...new Map(list.map((l) => [l.iso, l])).values()];
    if (distinct.length < 2) continue;
    const [a, b] = distinct;
    if (out.some((c) => c.a.memoryId === a.memoryId && c.b.memoryId === b.memoryId)) continue;
    out.push({
      id: `conflict_phrase_${a.memoryId}_${b.memoryId}`,
      topic: phrase,
      a: { memoryId: a.memoryId, title: a.title, value: a.iso },
      b: { memoryId: b.memoryId, title: b.title, value: b.iso },
      note: `Two memories mention “${phrase}” with different dates.`,
    });
  }

  return out.slice(0, 3);
}

export type { Entity };
