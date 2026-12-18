/**
 * The Personal Answer Engine (v1.1) — rule-based, local, evidence-grounded.
 *
 *   question ─▶ understand ─▶ resolve subject ─▶ gather evidence ─▶ compose
 *                                   ▲                   │              │
 *                     conversation state ◀──────────────┴──────▶ citations
 *
 * No model is called and no key is used. Every sentence the composer writes is
 * built from a field of a record that is on this device; every claim it makes is
 * attached to the record that supports it.
 */

import type {
  AnswerEvidence,
  AnswerMode,
  AssistantReply,
  ChatMessage,
  ChatSource,
  ResolvedSubject,
  UnderstoodQuestion,
} from '../../types';
import type { AssistantService, MemoryIndexService } from '../interfaces';
import { LocalMemoryService } from '../local/LocalMemoryService';
import { LocalReminderService } from '../local/LocalReminderService';
import { LocalTaskService } from '../local/LocalTaskService';
import { understandQuestion } from './questionUnderstanding';
import { buildConversationState } from './conversationContext';
import { resolveContext } from './contextResolver';
import { gatherEvidence } from './evidence';
import { composeDocumentAnswer, documentSearchNotice } from '../documents/askBridge';
import { composeCalendarAnswer } from '../calendar/askBridge';
import type { CalendarEvidenceSource, ContactsEvidenceSource } from './evidence';
import { composeTranscriptAnswer, transcriptSearchNotice } from '../audio/askBridge';
import { composeAnswer } from './composer';
import { buildCitations } from './citations';
import { honestyGuard } from './guards';
import { loadFacilities } from './localRecords';
import {
  sync as syncMemoryCorpus,
  reason as reasonOverRecords,
  detectReasoningKind,
  requestedCountOf,
  getThread,
  recordTurn,
  describeThread,
  type CorpusRecord,
  type ReasoningResult,
} from '../memory';
import { searchableRecords } from '../documents/repo';
import { parseReminderText } from '../../lib/smartReminder';
import { answerProactive, detectProactiveQuestion } from '../proactive/ask';
import { loadDetections } from '../proactive/store';
import { buildAlerts } from '../proactive/alerts';
import { documentDatesFor } from '../proactive/docDates';

export class LocalAnswerEngine implements AssistantService {
  private memories = new LocalMemoryService();
  private reminders = new LocalReminderService();
  private tasks = new LocalTaskService();
  private index: MemoryIndexService;
  /** v1.9: the calendar mirror, when one is connected. */
  private calendar?: CalendarEvidenceSource & { selected?(): unknown[] };
  /** v1.9: imported contacts, when any exist. */
  private contacts?: ContactsEvidenceSource;

  hasCalendar = false;

  constructor(deps: {
    index: MemoryIndexService;
    calendar?: CalendarEvidenceSource & { selected?(): unknown[] };
    contacts?: ContactsEvidenceSource;
  }) {
    this.index = deps.index;
    this.calendar = deps.calendar;
    this.contacts = deps.contacts;
    this.hasCalendar = Boolean(deps.calendar);
  }

  async ask({
    question,
    history = [],
    mode = 'quick',
  }: {
    question: string;
    history?: ChatMessage[];
    mode?: AnswerMode;
  }): Promise<AssistantReply> {
    const [memories, reminders, tasks] = await Promise.all([
      this.memories.list(),
      this.reminders.list(),
      this.tasks.list(),
    ]);

    const openTasks = tasks.filter((t) => t.status !== 'completed').length;
    const openReminders = reminders.filter(
      (r) => r.status === 'active' || r.status === 'snoozed',
    ).length;

    /* ---- 0. questions about data that was never captured ---- */
    const guard = honestyGuard(question);
    if (guard) {
      return {
        answer: guard.text,
        sources: [],
        intent: guard.intent,
        status: 'answered',
        followUp: false,
        contextIds: [],
        isLocal: true,
        mode,
        kind: 'general',
        usedContext: false,
      };
    }

    /* ---- 1. what is being asked ---- */
    const understanding = understandQuestion(question, mode);

    /* ---- 1b. v2.1: questions that need several records ----
     * A total, a comparison, a sequence or a task audit cannot be answered by
     * one good match. These run before the single-record pipeline, and when the
     * reasoner can speak it returns the answer *and* its working.
     */
    const reasoning = this.tryReasoning({
      question,
      mode,
      memories,
      tasks,
      reminders,
      history,
    });
    if (reasoning) return reasoning;

    /* ---- 1c. v2.2: questions about work state ----
     * "What should I do today?", "What am I waiting for from Rahul?" and
     * "Remind me about the invoice tomorrow" are not memory questions; the
     * library can only answer them because reminders, tasks and detected
     * commitments exist. They run before retrieval.
     */
    const proactive = await this.tryProactive({ question, mode, tasks, reminders, history });
    if (proactive) return proactive;

    /* ---- 3. what this conversation already knows ---- */
    const state = buildConversationState(history);

    /* ---- 2. what it is about ---- */
    const { entities } = loadFacilities();
    const known = entities.filter((entity) => entity.memoryIds.length > 0);
    const byId = new Map(memories.map((memory) => [memory.id, memory]));
    const resolution = resolveContext({
      understanding,
      entities: known,
      state,
      memoryText: (memoryId) => {
        const memory = byId.get(memoryId);
        if (!memory) return '';
        return `${memory.title}\n${memory.content ?? ''}\n${memory.transcript ?? ''}`;
      },
    });

    /* ---- clarify instead of guessing ---- */
    if (resolution.ambiguous && resolution.options.length > 0) {
      const composed = composeAnswer({
        understanding,
        resolution,
        evidence: emptyEvidence(resolution.subject),
        librarySize: memories.length,
        usedContext: resolution.usedContext,
        openTasks,
        openReminders,
      });
      return {
        answer: composed.text,
        sources: [],
        intent: understanding.kind,
        status: 'clarify',
        followUp: understanding.isFollowUp,
        contextIds: [],
        isLocal: true,
        mode: composed.mode,
        kind: composed.kind,
        clarification: composed.clarification,
        usedContext: resolution.usedContext,
      };
    }

    /* ---- 4. evidence ---- */
    const evidence = await gatherEvidence({
      understanding,
      subject: resolution.subject,
      memories,
      reminders,
      tasks,
      deps: { index: this.index, calendar: this.calendar, contacts: this.contacts },
      priorMemoryIds: state.priorMemoryIds,
    });

    /* ---- the subject a follow-up may point back at ---- */
    const subject: ResolvedSubject | null =
      resolution.subject ??
      (evidence.memories[0]
        ? {
            type: 'memory',
            id: evidence.memories[0].memoryId,
            label: evidence.memories[0].title,
            source: 'question',
          }
        : null);
    evidence.subject = subject;

    /* ---- 5. the answer ---- */
    const baseComposed = composeAnswer({
      understanding,
      resolution: { ...resolution, subject },
      evidence,
      librarySize: memories.length,
      usedContext: resolution.usedContext || Boolean(understanding.isFollowUp && state.hasPriorAnswer),
      openTasks,
      openReminders,
      libraryPeople: peopleOverview(known),
    });

    /* ---- 5b. v1.6: documents answer from their own text ---- */
    // Search hits that came from extracted document text get their own sentence,
    // quoted verbatim with a page. If the records say nothing but a document
    // does, that sentence *is* the answer — never a fabricated one.
    const composed = withCalendarEvidence(
      withTranscriptEvidence(withDocumentEvidence(baseComposed, understanding, evidence), evidence),
      understanding,
      evidence,
      this.calendar ? this.calendar.selected?.().length ?? 0 : 0,
    );

    /* ---- 6. the citations ---- */
    let sources: ChatSource[] = [];
    if (composed.status === 'answered' || composed.status === 'partial') {
      sources = buildCitations(evidence, subject);
    }

    // A partial answer keeps only the evidence it actually used.
    if (composed.status === 'partial' && understanding.kind === 'why') {
      sources = sources.filter((s) => s.support !== 'fact-suggested');
    }

    /* ---- 7. v2.1: the conversation remembers what it was about ---- */
    const thread = recordTurn(conversationIdFor(history), {
      question,
      kind: composed.kind,
      subject: subject
        ? {
            id: 'id' in subject ? subject.id : undefined,
            label: subject.label,
            type:
              subject.type === 'entity' && subject.entityType === 'project'
                ? 'project'
                : subject.type === 'entity' && subject.entityType === 'person'
                  ? 'person'
                  : subject.type === 'memory'
                    ? 'memory'
                    : 'unknown',
            memoryIds: [],
            turn: history.length,
          }
        : null,
      cited: evidence.memories.map((m) => m.memoryId),
    });

    return {
      answer: composed.text,
      sources,
      intent: composed.kind,
      status: composed.status,
      followUp: understanding.isFollowUp || resolution.usedContext,
      contextIds: evidence.memories.map((m) => m.memoryId),
      isLocal: true,
      mode: composed.mode,
      kind: composed.kind,
      evidence,
      clarification: composed.clarification,
      usedContext: resolution.usedContext || resolution.subject?.source === 'context',
      thread: thread.active
        ? {
            label: thread.active.label,
            description: describeThread(thread),
            turns: thread.turns.length,
          }
        : undefined,
    };
  }

  /**
   * v2.2 — questions about work state, and explicit reminder requests.
   *
   * Returns null for anything else so the normal pipeline keeps working. The one
   * branch here that changes data is an explicit "remind me…", and it reports
   * success only after `services.reminders.create()` has returned a record.
   */
  private async tryProactive(input: {
    question: string;
    mode: AnswerMode;
    tasks: Awaited<ReturnType<LocalTaskService['list']>>;
    reminders: Awaited<ReturnType<LocalReminderService['list']>>;
    history: ChatMessage[];
  }): Promise<AssistantReply | null> {
    const kind = detectProactiveQuestion(input.question);
    if (!kind) return null;

    /* ---- an explicit request to be reminded ---- */
    if (kind === 'create-reminder') {
      const body = input.question.replace(/^\s*(please\s+)?(remind me( to| that| about)?)\s*/i, '').trim();
      if (!body) {
        return {
          answer:
            'Tell me what to remind you about and when — for example “remind me to call Rahul tomorrow at 10am”.',
          sources: [],
          intent: 'reminder',
          status: 'clarify',
          followUp: true,
          contextIds: [],
          isLocal: true,
          mode: input.mode,
          kind: 'general',
          usedContext: false,
        };
      }
      const parsed = parseReminderText(body, new Date());
      if (parsed.status !== 'ready' || !parsed.draft) {
        return {
          answer: `${parsed.question ?? 'I need a date and a time before I can schedule that.'} Nothing has been created yet.`,
          sources: [],
          intent: 'reminder',
          status: 'clarify',
          followUp: true,
          contextIds: [],
          isLocal: true,
          mode: input.mode,
          kind: 'general',
          usedContext: false,
        };
      }
      try {
        const created = await this.reminders.create({
          title: parsed.draft.title,
          dueAt: parsed.draft.dueAt,
          frequency: parsed.draft.frequency,
          repeatEveryDays: parsed.draft.repeatEveryDays,
          priority: parsed.draft.priority,
          category: parsed.draft.category,
          notes: 'Created from Ask AI.',
        });
        // Only now is it true.
        return {
          answer: `Created a reminder: “${created.title}” at ${new Date(created.dueAt).toLocaleString()}. It is saved on this device (${created.id}).`,
          sources: [],
          intent: 'reminder',
          status: 'answered',
          followUp: false,
          contextIds: [],
          isLocal: true,
          mode: input.mode,
          kind: 'general',
          usedContext: false,
        };
      } catch (error) {
        return {
          answer: `I could not save that reminder: ${error instanceof Error ? error.message : 'the device refused the write'}. Nothing was created.`,
          sources: [],
          intent: 'reminder',
          status: 'partial',
          followUp: false,
          contextIds: [],
          isLocal: true,
          mode: input.mode,
          kind: 'general',
          usedContext: false,
        };
      }
    }

    /* ---- read-only questions about work state ---- */
    let detections;
    try {
      detections = loadDetections();
    } catch {
      return null;
    }

    const alerts = kind === 'alerts'
      ? (() => {
          try {
            return buildAlerts({
              detections,
              tasks: input.tasks,
              reminders: input.reminders,
              docDates: documentDatesFor(searchableRecords()),
            });
          } catch {
            return [];
          }
        })()
      : [];

    const thread = getThread(conversationIdFor(input.history));
    const answer = answerProactive({
      question: input.question,
      tasks: input.tasks,
      reminders: input.reminders,
      detections,
      alerts,
      subject: thread.active?.label ?? null,
    });
    if (!answer) return null;

    const memories = await this.memories.list().catch(() => []);
    const byId = new Map(memories.map((memory) => [memory.id, memory]));
    const sources = answer.citations
      .map((citation) => {
        const memory = citation.memoryId ? byId.get(citation.memoryId) : undefined;
        return {
          id: citation.memoryId ?? '',
          title: memory?.title ?? citation.title,
          excerpt: citation.excerpt ?? (memory?.content ?? '').slice(0, 160),
          type: 'memory' as const,
          memoryId: citation.memoryId,
          date: memory?.createdAt ?? null,
        };
      })
      .filter((source) => source.id)
      // Two sentences from one note are one source in the citation list.
      .filter((source, index, all) => all.findIndex((entry) => entry.id === source.id) === index);

    return {
      answer: answer.text,
      sources: sources as unknown as AssistantReply['sources'],
      intent: 'task',
      status: 'answered',
      followUp: false,
      contextIds: answer.citations.map((citation) => citation.memoryId ?? '').filter(Boolean),
      isLocal: true,
      mode: input.mode,
      kind: 'general',
      usedContext: false,
    };
  }

  /**
   * v2.1 — multi-memory reasoning.
   *
   * Runs only for question shapes that genuinely need it, and only when it can
   * say something a single-record answer cannot. Returns null when the question
   * is a normal lookup, so the existing pipeline is untouched for the vast
   * majority of questions (and its 1,700 tests keep passing).
   */
  private tryReasoning(input: {
    question: string;
    mode: AnswerMode;
    memories: Awaited<ReturnType<LocalMemoryService['list']>>;
    tasks: Awaited<ReturnType<LocalTaskService['list']>>;
    reminders: Awaited<ReturnType<LocalReminderService['list']>>;
    history: ChatMessage[];
  }): AssistantReply | null {
    const { question, memories, tasks, reminders, history } = input;
    const kind = detectReasoningKind(question);
    if (!kind) return null;
    // A question about one of the user's documents is answered *from the page*:
    // the document pipeline quotes the passage and names the page, and that is
    // stronger evidence than a figure lifted out of a scanned layout. Reasoning
    // stays out of its way.
    if (kind === 'amount-lookup' && namesADocument(question)) return null;
    // "How many…" and "list…" are counting questions the existing engine already
    // answers from the index; reasoning would only make them vaguer.
    if (/\bhow many\b/i.test(question)) return null;

    let corpus: CorpusRecord[] = [];
    try {
      corpus = syncMemoryCorpus({ memories, documents: searchableRecords() }).corpus;
    } catch {
      // A locked vault or a missing document store must not break Ask; the
      // reasoner simply does not run and the normal pipeline answers.
      return null;
    }

    // What is this about? The named entity if the question names one, otherwise
    // the subject the conversation is already about.
    const { entities } = loadFacilities();
    const thread = getThread(conversationIdFor(history));
    // Old context must not contaminate a fresh question. The thread's subject is
    // only used when the question actually points back at something.
    const pointsBack =
      /\b(it|its|they|them|those|these|that|the same|afterwards|after that|before that|again)\b/i.test(
        question,
      ) || /^(and|what about|how about)\b/i.test(question.trim());
    const named = entities.find((entity) => {
      if (entity.memoryIds.length === 0) return false;
      const name = entity.name.toLowerCase();
      return name.length > 2 && question.toLowerCase().includes(name);
    });
    const subjectLabel = named?.name ?? (pointsBack ? thread.active?.label ?? null : null);
    if (!subjectLabel && kind !== 'pending-tasks') return null;

    const result: ReasoningResult | null = reasonOverRecords({
      question,
      records: corpus,
      tasks,
      reminders,
      subject: named
        ? {
            label: named.name,
            type: named.type === 'person' ? 'person' : named.type === 'project' ? 'project' : 'entity',
            id: named.id,
          }
        : subjectLabel
          ? { label: subjectLabel, type: thread.active?.type === 'person' ? 'person' : 'project' }
          : null,
      requestedCount: requestedCountOf(question),
    });

    if (!result) return null;
    // If the reasoner found nothing at all and the question was a lookup, let the
    // ordinary pipeline produce its own (better-worded) absence message.
    if (result.verdict === 'refused' && result.used.length === 0 && kind !== 'spend-total') {
      return null;
    }

    const sources: ChatSource[] = result.used.map((record) => ({
      kind:
        record.kindLabel === 'Reminder'
          ? 'reminder'
          : record.kindLabel === 'Task'
            ? 'task'
            : record.kindLabel === 'Document'
              ? 'document'
              : record.kindLabel === 'Calendar event'
                ? 'calendar'
                : 'memory',
      id: record.recordId,
      title: record.title,
      label: record.kindLabel,
      reason:
        result.kind === 'spend-total' || result.kind === 'amount-lookup'
          ? `supplied ${record.contribution}`
          : record.contribution,
      field: 'content',
      snippet: record.excerpt,
      excerpt: record.excerpt,
      date: record.dateIso ?? undefined,
      dateLabel: record.dateKind === 'event' ? 'Dated on the record' : record.dateKind === 'saved' ? 'Saved' : undefined,
      score: Math.max(0.35, result.confidence),
    }));

    recordTurn(conversationIdFor(history), {
      question,
      kind: result.kind,
      subject: subjectLabel
        ? { label: subjectLabel, type: named?.type === 'person' ? 'person' : 'project', id: named?.id, memoryIds: result.used.map((u) => u.recordId), turn: history.length }
        : null,
      cited: result.used.map((record) => record.recordId),
    });

    return {
      answer: result.text,
      sources,
      intent: result.kind,
      status:
        result.verdict === 'refused' ? 'partial' : result.verdict === 'partial' ? 'partial' : 'answered',
      followUp: false,
      contextIds: result.used.map((record) => record.recordId),
      isLocal: true,
      mode: input.mode,
      kind: 'general',
      reasoning: result as unknown as AssistantReply['reasoning'],
      usedContext: Boolean(subjectLabel && !named),
      thread: subjectLabel
        ? { label: subjectLabel, description: '', turns: history.length + 1 }
        : undefined,
    };
  }
}

/** The conversation a message history belongs to: the id on its messages. */
function conversationIdFor(history: ChatMessage[]): string {
  const withId = [...history].reverse().find((message) => (message as { conversationId?: string }).conversationId);
  return (withId as { conversationId?: string } | undefined)?.conversationId ?? 'current';
}

/**
 * v1.9: fold the calendar into the answer.
 *
 * Four cases, each stated rather than implied:
 *   · the question's window is ambiguous ("this weekend") → ask which one, and do
 *     not answer from a guess;
 *   · entries matched → their own sentence, with times in the phone's zone and the
 *     word "scheduled" on it;
 *   · calendars are selected but nothing matched → say so for that window;
 *   · no calendar is connected → say that, so "nothing scheduled" and "I cannot see
 *     your calendar" never sound the same.
 */
function withCalendarEvidence(
  composed: ReturnType<typeof composeAnswer>,
  understanding: UnderstoodQuestion,
  evidence: AnswerEvidence,
  selectedCalendars: number,
): ReturnType<typeof composeAnswer> {
  const calendarAsked = /\b(meeting|meetings|appointment|appointments|calendar|schedule|scheduled|event|events|deadline|deadlines|birthday|birthdays|anniversary|agenda|next week|this week|weekend|tomorrow|today|tonight|next month|this month)\b/i.test(
    understanding.question,
  );
  if (!calendarAsked && (evidence.calendar ?? []).length === 0) return composed;

  const answer = {
    window: {
      fromIso: '',
      toIso: '',
      label: evidence.calendarWindowLabel ?? 'the next two weeks',
      ambiguous: Boolean(evidence.calendarClarify),
      clarify: evidence.calendarClarify ?? null,
      singleDay: false,
    },
    hits: (evidence.calendar ?? []).map((ref) => ({
      event: {
        id: ref.eventId,
        calendarId: ref.calendarId,
        calendarName: ref.calendarName,
        title: ref.title,
        description: ref.description,
        location: ref.location,
        startIso: ref.startIso,
        endIso: ref.endIso,
        allDay: ref.allDay,
        timeZone: ref.timeZone,
        status: ref.status,
        kind: ref.kind,
        memoryId: ref.memoryId,
      },
      score: ref.score * 100,
      matched: ref.matched,
      people: ref.people,
    })),
    clarify: evidence.calendarClarify ?? null,
    calendarsUsed: [...new Set((evidence.calendar ?? []).map((ref) => ref.calendarName))],
  };

  const { sentence, clarify } = composeCalendarAnswer(answer, {
    hasSelectedCalendars: selectedCalendars > 0,
    question: understanding.question,
  });

  if (clarify) {
    if (composed.status === 'no_results' || (evidence.calendar ?? []).length === 0) {
      return {
        ...composed,
        text: `${clarify}\n\nI keep both weeks separate rather than guess which one you meant.`,
        status: 'clarify' as const,
        clarification: { question: clarify, options: [] },
      };
    }
    return composed;
  }
  if (!sentence) return composed;
  if (composed.status === 'answered' || composed.status === 'partial') {
    return { ...composed, text: `${composed.text}\n\n${sentence}` };
  }
  return { ...composed, text: sentence, status: 'answered' as const };
}

/**
 * v1.8: fold spoken evidence into the answer.
 *
 * A transcript match is quoted with its timestamp, and the sentence says the words
 * were recognised from speech. If nothing else answered but a recording does, that
 * sentence *is* the answer — the app never claims something was said without a
 * segment behind it.
 */
function withTranscriptEvidence(
  composed: ReturnType<typeof composeAnswer>,
  evidence: AnswerEvidence,
): ReturnType<typeof composeAnswer> {
  const matches = evidence.transcripts ?? [];
  const sentence = composeTranscriptAnswer({ question: '', matches });
  if (!sentence) return composed;
  if (composed.status === 'answered' || composed.status === 'partial') {
    return { ...composed, text: `${composed.text}\n\n${sentence}` };
  }
  return { ...composed, text: sentence, status: 'answered' };
}

/**
 * v1.6: fold document evidence into the composed answer.
 *
 * Three cases, all explicit:
 *   · records answered and a document adds detail → the document sentence is
 *     appended as its own paragraph, with the citation that carries the page;
 *   · only a document answered → its sentence becomes the answer, status
 *     `answered`;
 *   · nothing answered but documents exist without text to search → the answer
 *     says so instead of implying there is nothing to find.
 */
function withDocumentEvidence(
  composed: ReturnType<typeof composeAnswer>,
  understanding: UnderstoodQuestion,
  evidence: AnswerEvidence,
): ReturnType<typeof composeAnswer> {
  const matches = evidence.documents ?? [];
  const sentence = composeDocumentAnswer({ question: understanding.question, matches });
  if (sentence) {
    if (composed.status === 'answered' || composed.status === 'partial') {
      return { ...composed, text: `${composed.text}\n\n${sentence}` };
    }
    return { ...composed, text: sentence, status: 'answered' };
  }
  if (composed.status === 'no_results') {
    const notice = documentSearchNotice() ?? transcriptSearchNotice();
    if (notice) return { ...composed, text: `${composed.text}\n\n${notice}`, status: 'partial' };
  }
  return composed;
}

/**
 * True when the question names one of the searchable documents. Matching is on
 * normalised words, so "electricity bill" finds `electricity-bill.pdf` and the
 * document's own title "Electricity Bill" alike.
 */
function namesADocument(question: string): boolean {
  const normalise = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const asked = ` ${normalise(question)} `;
  for (const document of searchableRecords()) {
    for (const candidate of [document.title, document.fileName]) {
      const words = normalise(candidate ?? '')
        .split(' ')
        .filter((word) => word.length > 2 && !/^(pdf|jpg|jpeg|png|docx?|txt)$/.test(word));
      if (words.length === 0) continue;
      if (words.every((word) => asked.includes(` ${word}`) || asked.includes(`${word} `))) return true;
    }
  }
  return false;
}

/** The people the library actually names, busiest first — never inferred. */
function peopleOverview(
  entities: { type: string; name: string; memoryIds: string[] }[],
): { name: string; memories: number }[] {
  return entities
    .filter((entity) => entity.type === 'person' && entity.memoryIds.length > 0)
    .sort((a, b) => b.memoryIds.length - a.memoryIds.length)
    .slice(0, 6)
    .map((entity) => ({ name: entity.name, memories: entity.memoryIds.length }));
}

function emptyEvidence(subject: ResolvedSubject | null): AnswerEvidence {
  return {
    subject,
    memories: [],
    facts: [],
    relationships: [],
    reminders: [],
    tasks: [],
    dates: [],
    conflicts: [],
    documents: [],
    transcripts: [],
    calendar: [],
    contacts: [],
  };
}
