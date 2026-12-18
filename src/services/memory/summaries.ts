/**
 * Subject summaries (v2.1).
 *
 * A summary of a person, a project or a topic, built **only** by quoting the
 * user's own records. There is no generative step, so the failure mode is "this
 * is thin", never "this is plausible and false".
 *
 * Every summary carries:
 *   · `citations` — record id, title, verbatim excerpt, date;
 *   · `sourceCount` and `updatedAt` — so staleness is visible, not hidden;
 *   · `strength: 'derived'` — the type-level statement that a summary is weaker
 *     evidence than the records it came from. The answer engine may quote a
 *     summary as a *pointer* but never as a source of fact.
 *
 * Invalidation is by construction: a summary is recomputed from the current
 * corpus, so a deleted record cannot leave a sentence behind in one.
 */

import type { CorpusRecord } from './normalize';

export type SummarySubjectKind = 'person' | 'project' | 'topic';

export interface SummaryCitation {
  recordId: string;
  title: string;
  kindLabel: string;
  excerpt: string;
  dateIso: string | null;
}

export interface DerivedSummary {
  id: string;
  kind: SummarySubjectKind;
  label: string;
  /** The sentences shown to the user. Each one is a quote. */
  lines: string[];
  citations: SummaryCitation[];
  sourceCount: number;
  updatedAt: string;
  /** Never 'model': this build has no summarisation model. */
  method: 'extractive-local';
  /** A summary is derived evidence, not evidence. */
  strength: 'derived';
  /** True when the entity has records but none carried usable text. */
  thin: boolean;
}

function sentencesOf(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 24);
}

function mentions(record: CorpusRecord, label: string): boolean {
  const needle = label.toLowerCase();
  return (
    record.projects.some((project) => project.toLowerCase() === needle) ||
    record.people.some((person) => person.toLowerCase() === needle) ||
    record.topics.some((topic) => topic.toLowerCase() === needle) ||
    `${record.title} ${record.text}`.toLowerCase().includes(needle)
  );
}

function recordsFor(records: CorpusRecord[], label: string, kind: SummarySubjectKind): CorpusRecord[] {
  const matched = records.filter((record) => mentions(record, label));
  return matched.filter((record) => {
    if (kind === 'person') return record.people.some((person) => person.toLowerCase() === label.toLowerCase()) || record.text.toLowerCase().includes(label.toLowerCase());
    if (kind === 'project') return record.projects.some((project) => project.toLowerCase() === label.toLowerCase()) || record.text.toLowerCase().includes(label.toLowerCase());
    return true;
  });
}

/**
 * Build a summary for one subject.
 *
 * Selection: the most recent records first, then the sentences inside them that
 * actually name the subject (those are the ones a reader wants), capped so the
 * summary stays a summary.
 */
export function summariseSubject(
  records: CorpusRecord[],
  input: { label: string; kind: SummarySubjectKind; maxLines?: number },
): DerivedSummary {
  const maxLines = input.maxLines ?? 4;
  const matched = recordsFor(records, input.label, input.kind);
  const dated = [...matched].sort((a, b) =>
    (b.eventDate ?? b.createdAt).localeCompare(a.eventDate ?? a.createdAt),
  );

  const citations: SummaryCitation[] = [];
  const lines: string[] = [];

  for (const record of dated) {
    if (lines.length >= maxLines) break;
    const candidates = sentencesOf(`${record.title}. ${record.text}`);
    const named = candidates.filter((sentence) =>
      sentence.toLowerCase().includes(input.label.toLowerCase()),
    );
    const chosen = (named.length > 0 ? named : candidates).slice(0, 1)[0];
    if (!chosen) continue;
    lines.push(chosen);
    citations.push({
      recordId: record.id,
      title: record.title,
      kindLabel: record.kindLabel,
      excerpt: chosen,
      dateIso: record.eventDate ?? record.createdAt,
    });
  }

  return {
    id: `sum:${input.kind}:${input.label.toLowerCase()}`,
    kind: input.kind,
    label: input.label,
    lines,
    citations,
    sourceCount: matched.length,
    updatedAt: new Date().toISOString(),
    method: 'extractive-local',
    strength: 'derived',
    thin: lines.length === 0,
  };
}

/** Every subject the corpus can summarise, most-documented first. */
export function summariseAll(records: CorpusRecord[]): DerivedSummary[] {
  const counts = new Map<string, { label: string; kind: SummarySubjectKind; count: number }>();
  const bump = (label: string, kind: SummarySubjectKind) => {
    if (label.trim().length < 2) return;
    const key = `${kind}:${label.toLowerCase()}`;
    const current = counts.get(key);
    counts.set(key, { label, kind, count: (current?.count ?? 0) + 1 });
  };
  for (const record of records) {
    for (const person of record.people) bump(person, 'person');
    for (const project of record.projects) bump(project, 'project');
    for (const topic of record.topics) bump(topic, 'topic');
  }
  return [...counts.values()]
    .sort((a, b) => b.count - a.count)
    .slice(0, 24)
    .map((entry) => summariseSubject(records, { label: entry.label, kind: entry.kind }));
}
