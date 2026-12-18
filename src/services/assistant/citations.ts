/**
 * Layer 6 — citations and evidence cards.
 *
 * Turns retrieval output into the card data the UI renders. A card always shows:
 * the record's own title, the verbatim excerpt that matched, its date, its
 * category, how it was captured, and the reason it was selected. Facts are
 * marked as suggestions unless the user confirmed them; conflicts are flagged.
 */

import type {
  AnswerEvidence,
  ChatSource,
  EvidenceCalendarRef,
  EvidenceContactRef,
  EvidenceDocumentRef,
  EvidenceTranscriptRef,
  EvidenceFactRef,
  EvidenceMemoryRef,
  EvidenceReminderRef,
  EvidenceTaskRef,
  ResolvedSubject,
} from '../../types';

/** Index reasons are terse; the card says the same thing in the user's words. */
function humanizeReason(reason: string): string {
  return reason
    .split(' · ')
    .map((part) =>
      part
        .replace(/^Title contains “(.+)”$/, (_m, t: string) => `Appears in the title: “${t}”`)
        .replace(/^Text contains “(.+)”$/, (_m, t: string) => `Appears in the text: “${t}”`)
        .replace(/^Tag matches “(.+)”$/, (_m, t: string) => `Tagged “${t}”`),
    )
    .join(' · ');
}

export function memoryToChatSource(memory: EvidenceMemoryRef, conflicted = false): ChatSource {
  return {
    kind: 'memory',
    id: memory.memoryId,
    title: memory.title,
    label: memory.categoryLabel,
    reason: humanizeReason(memory.matchReason),
    field: memory.matchReason.split(' · ')[0] ?? 'match',
    snippet: '',
    excerpt: memory.excerpt,
    sourceLabel: memory.source,
    date: memory.date,
    dateLabel: memory.dateLabel ?? 'Memory date',
    score: memory.score,
    support: 'record',
    conflict: conflicted,
  };
}

/**
 * v1.6: a document citation. It names the file, the page and the excerpt, so a
 * tap can open the original at the place the words came from.
 */
export function documentToChatSource(doc: EvidenceDocumentRef): ChatSource {
  const place = doc.page !== null ? `page ${doc.page}` : doc.blockIndex !== null ? `section ${doc.blockIndex + 1}` : 'the text';
  return {
    kind: 'document',
    id: doc.documentId,
    title: doc.title,
    label: doc.categoryLabel,
    reason: doc.reason || `Matched in ${place}`,
    field: doc.fieldLabel ? doc.fieldLabel.toLowerCase() : 'document text',
    snippet: '',
    excerpt: doc.excerpt,
    sourceLabel: doc.fileName,
    date: doc.date ?? undefined,
    dateLabel: doc.dateLabel,
    score: doc.score,
    support: 'record',
    page: doc.page,
    ocrPage: doc.ocrPage,
    ocrConfidence: doc.ocrConfidence,
    documentId: doc.documentId,
    excerptStart: doc.excerptStart,
    excerptEnd: doc.excerptEnd,
  };
}

/**
 * v1.8: a transcript citation. It names the recording, the timestamp the words were
 * spoken and whether they are a recognition or the user's correction — a tap can
 * open the audio at that moment.
 */
export function transcriptToChatSource(match: EvidenceTranscriptRef): ChatSource {
  const clock = (ms: number) => {
    const total = Math.max(0, Math.round(ms / 1000));
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    const hours = Math.floor(minutes / 60);
    const pad = (value: number) => String(value).padStart(2, '0');
    return hours > 0 ? `${hours}:${pad(minutes % 60)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
  };
  return {
    kind: 'transcript',
    id: match.audioId,
    title: match.title,
    label: match.corrected ? 'Voice transcript · you corrected this part' : 'Voice transcript',
    reason: match.reason || `Spoken at ${clock(match.startMs)}`,
    field: 'transcript',
    snippet: '',
    excerpt: match.excerpt,
    sourceLabel: match.fileName,
    date: match.date,
    dateLabel: 'Imported',
    score: match.score,
    support: 'record',
    audioId: match.audioId,
    startMs: match.startMs,
    endMs: match.endMs,
    corrected: match.corrected,
    transcriptLanguage: match.language,
  };
}

export function factToChatSource(fact: EvidenceFactRef): ChatSource {
  return {
    kind: 'memory',
    id: fact.memoryIds[0] ?? fact.factId,
    title: fact.statement,
    label: fact.status === 'confirmed' ? 'Personal fact · confirmed by you' : 'Personal fact · suggestion',
    reason:
      fact.status === 'confirmed'
        ? 'You confirmed this in your personal facts'
        : `Rule-based suggestion (${fact.confidence}% confidence) — not confirmed`,
    field: 'fact',
    snippet: `Based on ${fact.memoryIds.length} memor${fact.memoryIds.length === 1 ? 'y' : 'ies'}`,
    excerpt: `Based on ${fact.memoryIds.length} memor${fact.memoryIds.length === 1 ? 'y' : 'ies'}`,
    score: fact.confidence / 100,
    suggested: fact.status === 'suggested',
    support: fact.status === 'confirmed' ? 'fact-confirmed' : 'fact-suggested',
  };
}

export function reminderToChatSource(reminder: EvidenceReminderRef): ChatSource {
  return {
    kind: 'reminder',
    id: reminder.id,
    title: reminder.title,
    label: 'Reminder',
    reason: reminder.reason,
    field: 'reminder',
    snippet: '',
    date: reminder.dueAt,
    dateLabel: 'Due',
    score: 0.9,
    support: 'record',
  };
}

export function taskToChatSource(task: EvidenceTaskRef): ChatSource {
  return {
    kind: 'task',
    id: task.id,
    title: task.title,
    label: 'Task',
    reason: task.reason,
    field: 'task',
    snippet: '',
    date: task.deadline,
    dateLabel: 'Deadline',
    score: 0.9,
    support: 'record',
  };
}

/**
 * Build the full citation list for one answer.
 *
 * Order is deliberate: the records the answer actually used come first, then
 * confirmed facts, then relationships/suggestions. Reminders and tasks are
 * appended only when the question asked about them.
 */
/**
 * v1.9: a calendar row as a citation.
 *
 * The card says "Calendar · <name>", carries the occurrence's own start and end,
 * and is flagged `scheduledOnly` so nothing downstream can present it as a record of
 * something that happened. Times are shown in the zone the app is running in, which
 * is also stated.
 */
export function calendarToChatSource(ref: EvidenceCalendarRef): ChatSource {
  const zone = ref.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    kind: 'calendar',
    id: ref.eventId,
    title: ref.title,
    label: `Calendar · ${ref.calendarName}`,
    reason: ref.reason,
    field: ref.matched[0] ?? 'time',
    snippet: ref.description || ref.location || '',
    date: ref.startIso,
    dateLabel: ref.allDay ? 'All day' : 'Scheduled',
    score: ref.score,
    excerpt: ref.description ? ref.description.slice(0, 180) : undefined,
    calendarEventId: ref.eventId,
    calendarId: ref.calendarId,
    calendarName: ref.calendarName,
    startIso: ref.startIso,
    endIso: ref.endIso,
    allDay: ref.allDay,
    timeZone: zone,
    calendarStatus: ref.status,
    scheduledOnly: true,
    calendarMemoryId: ref.memoryId,
  };
}

/** v1.9: a contact citation, pointing at the links the user confirmed. */
export function contactToChatSource(ref: EvidenceContactRef): ChatSource {
  return {
    kind: 'contact',
    id: ref.contactId,
    title: ref.name,
    label: 'Contact · imported from your phone',
    reason: ref.reason,
    field: 'name',
    snippet: '',
    score: 0.6,
    contactId: ref.contactId,
    contactMemoryIds: ref.memoryIds,
  };
}

export function buildCitations(evidence: AnswerEvidence, subject: ResolvedSubject | null): ChatSource[] {
  const conflictedIds = new Set(
    evidence.conflicts.flatMap((c) => [c.a.memoryId, c.b.memoryId]),
  );

  const memories = evidence.memories.map((m) => memoryToChatSource(m, conflictedIds.has(m.memoryId)));

  // Linked records are shown separately from matches: they were reached through
  // a relationship, not through the words of the question.
  const linked: ChatSource[] = evidence.relationships
    .filter((rel) => !evidence.memories.some((m) => m.memoryId === rel.otherMemoryId))
    .slice(0, 4)
    .map((rel) => ({
      kind: 'memory' as const,
      id: rel.otherMemoryId,
      title: rel.otherTitle,
      label: 'Linked record',
      reason: `Linked by ${rel.type.replace('shared-', 'same ')}${rel.evidence[0] ? `: ${rel.evidence[0]}` : ''}`,
      field: 'relationship',
      snippet: '',
      score: 0.3,
      support: 'relationship' as const,
      suggested: true,
      relationshipId: rel.id,
    }));
  const documents = (evidence.documents ?? []).map(documentToChatSource);
  // Calendar rows lead: when a user asks "what's tomorrow", the schedule is the answer.
  const calendar = (evidence.calendar ?? []).map(calendarToChatSource);
  const contacts = (evidence.contacts ?? []).map(contactToChatSource);
  const transcripts = (evidence.transcripts ?? []).map(transcriptToChatSource);
  const confirmed = evidence.facts.filter((f) => f.status === 'confirmed').map(factToChatSource);
  const suggested = evidence.facts.filter((f) => f.status === 'suggested').map(factToChatSource);
  const reminders = evidence.reminders.map(reminderToChatSource);
  const tasks = evidence.tasks.map(taskToChatSource);

  // A fact's citation points at its supporting memory, so do not repeat that
  // memory twice in the card list when the fact is derived from the same record.
  const seen = new Set<string>();
  const out: ChatSource[] = [];
  for (const source of [
    ...calendar,
    ...transcripts,
    ...documents,
    ...memories,
    ...linked,
    ...confirmed,
    ...suggested,
    ...reminders,
    ...tasks,
    ...contacts,
  ]) {
    const key = `${source.kind}:${source.id}:${source.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(source);
  }

  // Scores are only comparable inside one answer, so normalise them here. The UI
  // uses them for a qualitative word, never as a fake percentage.
  const max = Math.max(...out.map((s) => s.score), 0.0001);
  for (const source of out) source.score = Math.min(1, source.score / max);

  void subject;
  return out;
}

/** Qualitative strength — deliberately not a fake percentage. */
export function matchLabel(score: number): string {
  if (score >= 0.8) return 'Strong match';
  if (score >= 0.45) return 'Good match';
  return 'Related';
}

export function sourceDateLine(source: ChatSource): string {
  if (!source.date) return '';
  const when = new Date(source.date).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
  if (source.kind === 'reminder') return `Due ${when}`;
  if (source.kind === 'task') return `Deadline ${when}`;
  return `${source.dateLabel ?? 'Memory date'} · ${when}`;
}

export function formatIsoDate(iso: string): string {
  const parsed = new Date(`${iso.length === 10 ? `${iso}T00:00:00` : iso}`);
  if (Number.isNaN(parsed.getTime())) return iso;
  return parsed.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
