/**
 * Project and people dossiers — assembling what is already known, and being
 * explicit about what is only planned.
 *
 * Both dossiers separate five states that are easy to blur together:
 *
 *   **Confirmed** — a record says it was done ("invoice sent to Rahul").
 *   **In progress** — an approved/open task or a dated commitment still ahead.
 *   **Pending** — a suggestion the user has not approved. Not work yet.
 *   **Planned** — an intention with no date ("I should visit Mumbai someday").
 *   **Blocked / waiting** — the record says something is being waited on.
 *
 * The one thing a dossier will never do is move something from "discussed" to
 * "done". A meeting note describing a plan is not completion evidence, and the
 * sentences are quoted so the user can check.
 */

import type { Memory, Task } from '../../types';
import type { CorpusRecord } from '../memory/normalize';
import type { CommitmentDetection } from './detect';

export interface DossierEvidence {
  label: string;
  excerpt: string | null;
  memoryId: string | null;
  documentId: string | null;
  /** ISO date of the source record. */
  at: string | null;
}

export interface DossierLine {
  text: string;
  evidence: DossierEvidence;
  status: 'confirmed' | 'in-progress' | 'pending' | 'planned' | 'blocked';
}

export interface Dossier {
  kind: 'project' | 'person';
  label: string;
  entityId: string | null;
  /** One sentence assembled from counts, never from assumptions. */
  summary: string;
  recordCount: number;
  lastActivityIso: string | null;
  people: string[];
  projects: string[];
  documents: { id: string; title: string; memoryId: string | null }[];
  confirmed: DossierLine[];
  inProgress: DossierLine[];
  pending: DossierLine[];
  planned: DossierLine[];
  blocked: DossierLine[];
  followUps: DossierLine[];
  /** Dates the records attach to this subject. */
  dates: { iso: string; label: string; evidence: DossierEvidence }[];
  /** What the user could usefully do next, with the evidence behind each. */
  outstanding: number;
  /** True when nothing at all is known — the caller shows an empty state. */
  isEmpty: boolean;
}

export interface DossierInput {
  label: string;
  kind: 'project' | 'person';
  entityId?: string | null;
  records: CorpusRecord[];
  detections: CommitmentDetection[];
  tasks: Task[];
  memories: Memory[];
  documents?: { id: string; title: string; memoryId: string | null; textAvailable: boolean }[];
}

function evidenceOf(record: CorpusRecord, excerpt: string | null): DossierEvidence {
  return {
    label: record.kind === 'document' ? record.sourceLabel : record.title,
    excerpt,
    memoryId: record.memoryId ?? null,
    documentId: record.documentId ?? null,
    at: record.eventDate ?? record.createdAt ?? null,
  };
}

function mentions(record: CorpusRecord, label: string): boolean {
  const needle = label.toLowerCase();
  if (record.title.toLowerCase().includes(needle)) return true;
  if (record.people.some((person) => person.toLowerCase() === needle)) return true;
  if (record.projects.some((project) => project.toLowerCase() === needle)) return true;
  return record.text.toLowerCase().includes(needle);
}

/** The sentence in a record that actually names the subject. */
function quotedLine(record: CorpusRecord, label: string): string | null {
  const needle = label.toLowerCase();
  const sentences = record.text.split(/(?<=[.!?])\s+|\n+/);
  const hit = sentences.find((sentence) => sentence.toLowerCase().includes(needle));
  return hit ? hit.trim().slice(0, 180) : null;
}

export function buildDossier(input: DossierInput): Dossier {
  const { label, kind } = input;
  const records = input.records.filter((record) => mentions(record, label));
  const recordIds = new Set(records.map((record) => record.memoryId ?? record.id));
  /* Attribution rule.
   *
   * Sharing a record is not evidence. One note can name Rahul and Priya in two
   * different sentences, and listing Rahul's promise under Priya would be a
   * fabricated fact about her. A line belongs to this subject only when the
   * sentence itself names them, or when the library already linked that item to
   * this subject by name. */
  const labelLower = label.toLowerCase();
  const textNames = (text: string | null | undefined): boolean =>
    Boolean(text && labelLower.length > 2 && text.toLowerCase().includes(labelLower));
  const namesSubject = (item: { person?: string | null; project?: string | null; excerpt?: string | null; title?: string | null; memoryId?: string | null }): boolean => {
    const linked = kind === 'person' ? item.person : item.project;
    if (linked && linked.toLowerCase() === labelLower) return true;
    if (textNames(item.excerpt) || textNames(item.title)) return true;
    return false;
  };

  const detections = input.detections.filter((detection) => namesSubject({ ...detection, title: null }));
  const tasks = input.tasks.filter((task) => namesSubject({ ...task, excerpt: task.evidenceExcerpt ?? null }));

  const people = new Set<string>();
  const projects = new Set<string>();
  for (const record of records) {
    record.people.forEach((person) => people.add(person));
    record.projects.forEach((project) => projects.add(project));
  }
  if (kind === 'person') people.delete(label);
  else projects.delete(label);

  const confirmed: DossierLine[] = [];
  const inProgress: DossierLine[] = [];
  const pending: DossierLine[] = [];
  const planned: DossierLine[] = [];
  const blocked: DossierLine[] = [];
  const followUps: DossierLine[] = [];

  for (const detection of detections) {
    if (detection.status === 'dismissed') continue;
    const record = records.find((entry) => (entry.memoryId ?? entry.id) === detection.memoryId);
    const evidence = record
      ? evidenceOf(record, detection.excerpt)
      : {
          label: detection.source.label,
          excerpt: detection.excerpt,
          memoryId: detection.source.memoryId,
          documentId: detection.source.documentId,
          at: detection.createdAt,
        };

    if (detection.className === 'completed-commitment') {
      confirmed.push({ text: detection.excerpt, evidence, status: 'confirmed' });
      continue;
    }
    if (detection.className === 'general-intention') {
      planned.push({ text: detection.excerpt, evidence, status: 'planned' });
      continue;
    }
    if (detection.kind === 'waiting-on') {
      // "Waiting on Priya to send the photos" is a follow-up, not a blocker: the
      // blocked group is for work that cannot proceed, which this app cannot
      // infer from a sentence.
      followUps.push({ text: detection.excerpt, evidence, status: detection.status === 'approved' ? 'in-progress' : 'pending' });
      continue;
    }
    if (detection.kind === 'follow-up') {
      followUps.push({ text: detection.excerpt, evidence, status: detection.status === 'approved' ? 'in-progress' : 'pending' });
      continue;
    }
    if (detection.status === 'approved') {
      inProgress.push({ text: detection.excerpt, evidence, status: 'in-progress' });
    } else {
      pending.push({ text: detection.excerpt, evidence, status: 'pending' });
    }
  }

  // Tasks are the user's own confirmations, so they outrank a suggestion.
  for (const task of tasks) {
    if (task.isDemo) continue;
    const record = records.find((entry) => task.memoryId && entry.memoryId === task.memoryId);
    const evidence: DossierEvidence = record
      ? evidenceOf(record, task.evidenceExcerpt ?? null)
      : {
          label: task.sourceLabel ?? 'Task you added',
          excerpt: task.evidenceExcerpt ?? null,
          memoryId: task.memoryId ?? null,
          documentId: null,
          at: task.createdAt,
        };
    if (task.status === 'completed') {
      confirmed.push({ text: `Completed: ${task.title}`, evidence, status: 'confirmed' });
    } else {
      inProgress.push({
        text: `${task.title}${task.deadline ? ` — due ${task.deadline.slice(0, 10)}` : ''}`,
        evidence,
        status: 'in-progress',
      });
    }
  }

  const documents = (input.documents ?? [])
    .filter((document) => document.memoryId && recordIds.has(document.memoryId))
    .map((document) => ({ id: document.id, title: document.title, memoryId: document.memoryId }));

  const dates: Dossier['dates'] = [];
  for (const record of records) {
    if (!record.eventDate) continue;
    dates.push({
      iso: record.eventDate,
      label: record.eventDateLabel ?? (record.kind === 'calendar' ? 'Event date' : 'Date on the record'),
      evidence: evidenceOf(record, quotedLine(record, label)),
    });
  }
  dates.sort((a, b) => b.iso.localeCompare(a.iso));

  const lastActivity = records
    .map((record) => record.eventDate ?? record.createdAt ?? '')
    .filter(Boolean)
    .sort()
    .pop();

  const outstanding = inProgress.length + pending.length + followUps.length + blocked.length;
  const isEmpty = records.length === 0 && tasks.length === 0 && detections.length === 0;

  const summary = isEmpty
    ? `Nothing in your library mentions ${label} yet.`
    : [
        `${records.length} record${records.length === 1 ? '' : 's'} mention ${label}`,
        inProgress.length > 0 ? `${inProgress.length} in progress` : '',
        pending.length > 0 ? `${pending.length} suggestion${pending.length === 1 ? '' : 's'} waiting for you` : '',
        confirmed.length > 0 ? `${confirmed.length} finished` : '',
        blocked.length > 0 ? `${blocked.length} waiting on someone` : '',
      ]
        .filter(Boolean)
        .join(', ') + '.';

  return {
    kind,
    label,
    entityId: input.entityId ?? null,
    summary,
    recordCount: records.length,
    lastActivityIso: lastActivity ?? null,
    people: [...people].sort(),
    projects: [...projects].sort(),
    documents,
    confirmed,
    inProgress,
    pending,
    planned,
    blocked,
    followUps,
    dates: dates.slice(0, 8),
    outstanding,
    isEmpty,
  };
}

/**
 * Completion evidence for a task, from later records.
 *
 * "Invoice sent to Rahul" may be the completion of an earlier task about that
 * invoice. This looks for it and returns the evidence **for the user to confirm**
 * — it never marks anything complete on its own, because a note that mentions the
 * same noun is not proof that the work was the same work.
 */
export function completionCandidates(
  task: Task,
  records: CorpusRecord[],
  now = new Date(),
): { recordId: string; label: string; excerpt: string; at: string; confidence: number }[] {
  const words = task.title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 3);
  if (words.length === 0) return [];

  const completion = /\b(sent|paid|submitted|finished|completed|done|delivered|emailed|shared|booked|renewed|fixed|handed over)\b/i;
  const created = new Date(task.createdAt).getTime();

  const results: { recordId: string; label: string; excerpt: string; at: string; confidence: number }[] = [];
  for (const record of records) {
    const at = record.createdAt ? new Date(record.createdAt).getTime() : 0;
    // Only later records can complete an earlier task.
    if (!at || at <= created) continue;
    for (const sentence of record.text.split(/(?<=[.!?])\s+|\n+/)) {
      const text = sentence.trim();
      if (text.length < 8 || !completion.test(text)) continue;
      const lower = text.toLowerCase();
      const matched = words.filter((word) => lower.includes(word)).length;
      if (matched < Math.min(2, words.length)) continue;
      results.push({
        recordId: record.memoryId ?? record.id,
        label: record.title,
        excerpt: text.slice(0, 200),
        at: record.createdAt ?? now.toISOString(),
        confidence: Math.min(0.8, 0.35 + matched * 0.12),
      });
      break;
    }
  }
  return results.sort((a, b) => b.confidence - a.confidence).slice(0, 3);
}
