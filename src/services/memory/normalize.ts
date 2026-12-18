/**
 * One shape for every record the engine reasons over (v2.1).
 *
 * Memories, approved documents, transcripts, calendar occurrences and contacts
 * arrive from five different stores with different fields. Reasoning over them
 * through five code paths would produce five different ideas of "when", "who"
 * and "how much". So they are normalised once, here, into `CorpusRecord` — and
 * everything downstream (semantic indexing, hybrid ranking, multi-memory
 * reasoning, timeline, summaries) reads this and nothing else.
 *
 * Two fields carry the honesty of the whole layer:
 *
 *   `createdAt`  — when the record entered LMRU.
 *   `eventDate`  — when the thing actually happened, when the record says so.
 *
 * They are never conflated. "You saved this in March about something in
 * November" is a different sentence from "this happened in March".
 */

import type { Entity, Memory } from '../../types';
import type { DocumentRecord } from '../documents/types';
import { extractAmounts, dominantCurrency, type Currency, type MoneyMention } from './amounts';
import { loadEntities, loadRecords } from '../intelligence/store';
import { memoryDateOf } from '../../lib/memoryUtils';
import { categoryOf } from '../../lib/categories';

export type CorpusKind = 'memory' | 'document' | 'transcript' | 'calendar' | 'contact';

export interface ResolvedAmount {
  value: number;
  currency: Currency;
  raw: string;
  label: string;
  labelKind: MoneyMention['labelKind'];
  confidence: 'high' | 'medium' | 'low';
  /** Where the number was read: the record's own text, or a labelled document field. */
  origin: 'text' | 'field';
}

export interface CorpusRecord {
  /** Stable id in the corpus: the memory id for memories, the doc id for documents. */
  id: string;
  kind: CorpusKind;
  memoryId: string | null;
  documentId: string | null;
  title: string;
  text: string;
  /** When LMRU received it. */
  createdAt: string;
  /** When the thing happened — only when the record says so. */
  eventDate: string | null;
  eventDateLabel: string | null;
  sourceLabel: string;
  categories: string[];
  people: string[];
  projects: string[];
  topics: string[];
  entityIds: string[];
  amounts: ResolvedAmount[];
  tags: string[];
  /** Pinned or starred by the user. */
  important: boolean;
  /** Extraction confidence from the intelligence pipeline, 0–1. */
  confidence: number;
  /** True when the record has been through the intelligence pipeline. */
  analysed: boolean;
  /** True when the user edited or confirmed the record's own fields. */
  verified: boolean;
  /** Human label for the source, used in citations: "Note", "Invoice PDF"… */
  kindLabel: string;
}

export interface CalendarEventLike {
  id: string;
  title: string;
  start: string;
  end?: string;
  notes?: string;
  location?: string;
  attendees?: string[];
}

export interface ContactLike {
  id: string;
  name: string;
  organisation?: string;
  notes?: string;
  emails?: string[];
  phones?: string[];
}

export interface CorpusInput {
  memories: Memory[];
  documents?: DocumentRecord[];
  calendarEvents?: CalendarEventLike[];
  contacts?: ContactLike[];
}

const KIND_LABEL: Record<CorpusKind, string> = {
  memory: 'Note',
  document: 'Document',
  transcript: 'Transcript',
  calendar: 'Calendar event',
  contact: 'Contact',
};

function entitiesFor(entityIds: string[], byId: Map<string, Entity>) {
  const people: string[] = [];
  const projects: string[] = [];
  const topics: string[] = [];
  for (const id of entityIds) {
    const entity = byId.get(id);
    if (!entity) continue;
    if (entity.type === 'person') people.push(entity.name);
    else if (entity.type === 'project') projects.push(entity.name);
    else if (entity.type === 'topic' || entity.type === 'product' || entity.type === 'organisation') {
      topics.push(entity.name);
    }
  }
  return { people, projects, topics };
}

/** Amounts read from a document's own labelled fields (v1.6 extraction). */
function fieldAmounts(document: DocumentRecord): ResolvedAmount[] {
  const out: ResolvedAmount[] = [];
  for (const field of document.fields ?? []) {
    if (field.type !== 'amount') continue;
    const numeric = Number(field.normalised.replace(/[^\d.]/g, ''));
    if (!Number.isFinite(numeric) || numeric <= 0) continue;
    const label = `${field.value}`.toLowerCase();
    const kind: MoneyMention['labelKind'] = /total/.test(label)
      ? 'total'
      : /due|balance/.test(label)
        ? 'due'
        : /sub\s*total/.test(label)
          ? 'price'
          : 'unknown';
    out.push({
      value: numeric,
      currency: /₹|\brs\b|\binr\b/i.test(field.value)
        ? 'INR'
        : /\$|\busd\b/i.test(field.value)
          ? 'USD'
          : /€/.test(field.value)
            ? 'EUR'
            : /£/.test(field.value)
              ? 'GBP'
              : 'UNKNOWN',
      raw: field.value,
      label: field.value,
      labelKind: kind,
      confidence:
        typeof field.confidence === 'number' && field.confidence >= 70 ? 'high' : 'medium',
      origin: 'field',
    });
  }
  return out;
}

/** Give currency-less mentions the currency the record itself is written in. */
function resolveCurrencies(amounts: ResolvedAmount[], text: string): ResolvedAmount[] {
  const fromText = extractAmounts(text).map<ResolvedAmount>((mention) => ({
    value: mention.value,
    currency: mention.currency,
    raw: mention.raw,
    label: mention.label,
    labelKind: mention.labelKind,
    confidence: mention.confidence,
    origin: 'text',
  }));
  const all = [...amounts, ...fromText];
  const dominant = dominantCurrency(
    all.map((amount) => ({
      ...amount,
      start: 0,
      end: 0,
    })) as MoneyMention[],
  );
  if (!dominant) return all;
  return all.map((amount) =>
    amount.currency === 'UNKNOWN' ? { ...amount, currency: dominant } : amount,
  );
}

/**
 * Build the corpus. Pure with respect to storage: it reads the intelligence
 * store (entities and per-memory analysis) and nothing else, so it can be called
 * from a test with plain objects.
 */
export function buildCorpus(input: CorpusInput): CorpusRecord[] {
  const entities = loadEntities();
  const byId = new Map(entities.map((entity) => [entity.id, entity]));
  const analysis = loadRecords();
  const records: CorpusRecord[] = [];
  // An approved document and the memory it created hold the same text. Indexing
  // both would count every figure twice, so the memory is the record and the
  // document becomes its evidence reference instead of a second copy.
  const documentsByMemory = new Map<string, DocumentRecord>();
  for (const document of input.documents ?? []) {
    if (document.memoryId) documentsByMemory.set(document.memoryId, document);
  }
  const memoryIds = new Set(input.memories.map((memory) => memory.id));

  for (const memory of input.memories) {
    const linked = documentsByMemory.get(memory.id) ?? null;
    const intel = analysis[memory.id];
    const entityIds = intel?.entities?.map((mention) => mention.entityId) ?? [];
    const { people, projects, topics } = entitiesFor(entityIds, byId);
    const text = [memory.title, memory.content, memory.transcript, memory.location, memory.url]
      .filter(Boolean)
      .join('\n');
    const categories = [memory.category ?? categoryOf(memory), ...(memory.tags ?? [])].filter(Boolean);
    const eventDate = memoryDateOf(memory) ?? memory.importantDate ?? null;
    records.push({
      id: memory.id,
      kind: 'memory',
      memoryId: memory.id,
      documentId: linked?.id ?? null,
      title: memory.title || '(untitled)',
      text,
      createdAt: memory.createdAt,
      eventDate,
      eventDateLabel: memory.importantDateLabel ?? null,
      sourceLabel: memory.sourceLabel ?? linked?.fileName ?? 'Saved on this device',
      categories,
      people,
      projects,
      topics,
      entityIds,
      amounts: resolveCurrencies([], text),
      tags: memory.tags ?? [],
      important: Boolean(memory.isImportant || memory.isPinned),
      confidence: typeof intel?.confidence === 'number' ? Math.min(1, intel.confidence / 100) : 0.5,
      analysed: Boolean(intel),
      verified: false,
      kindLabel: KIND_LABEL.memory,
    });
  }

  for (const document of input.documents ?? []) {
    if (!document.text && document.blocks.length === 0) continue;
    // Already represented by its memory above.
    if (document.memoryId && memoryIds.has(document.memoryId)) continue;
    const text = [document.title, document.text].filter(Boolean).join('\n');
    const eventDate = document.fields?.find((field) => field.type === 'date')?.normalised ?? null;
    records.push({
      id: document.id,
      kind: 'document',
      memoryId: document.memoryId ?? null,
      documentId: document.id,
      title: document.title || document.fileName,
      text,
      createdAt: document.createdAt,
      eventDate: eventDate && /^\d{4}-\d{2}-\d{2}/.test(eventDate) ? eventDate.slice(0, 10) : null,
      eventDateLabel: null,
      sourceLabel: document.fileName,
      categories: [document.category].filter(Boolean),
      people: [],
      projects: [],
      topics: [],
      entityIds: [],
      amounts: resolveCurrencies(fieldAmounts(document), text),
      tags: [],
      important: false,
      confidence: document.status === 'done' ? 0.8 : 0.5,
      analysed: true,
      verified: (document.titleOrigin ?? 'auto') === 'user',
      kindLabel: KIND_LABEL.document,
    });
  }

  for (const event of input.calendarEvents ?? []) {
    const text = [event.title, event.notes, event.location, (event.attendees ?? []).join(' ')]
      .filter(Boolean)
      .join('\n');
    records.push({
      id: `cal:${event.id}`,
      kind: 'calendar',
      memoryId: null,
      documentId: null,
      title: event.title,
      text,
      createdAt: event.start,
      eventDate: event.start.slice(0, 10),
      eventDateLabel: null,
      sourceLabel: 'Calendar',
      categories: ['calendar'],
      people: event.attendees ?? [],
      projects: [],
      topics: [],
      entityIds: [],
      amounts: resolveCurrencies([], text),
      tags: [],
      important: false,
      confidence: 0.9,
      analysed: true,
      verified: true,
      kindLabel: KIND_LABEL.calendar,
    });
  }

  for (const contact of input.contacts ?? []) {
    const text = [contact.name, contact.organisation, contact.notes, ...(contact.emails ?? [])]
      .filter(Boolean)
      .join('\n');
    records.push({
      id: `contact:${contact.id}`,
      kind: 'contact',
      memoryId: null,
      documentId: null,
      title: contact.name,
      text,
      createdAt: new Date().toISOString(),
      eventDate: null,
      eventDateLabel: null,
      sourceLabel: 'Contact',
      categories: ['contact'],
      people: [contact.name],
      projects: [],
      topics: contact.organisation ? [contact.organisation] : [],
      entityIds: [],
      amounts: [],
      tags: [],
      important: false,
      confidence: 0.9,
      analysed: true,
      verified: true,
      kindLabel: KIND_LABEL.contact,
    });
  }

  return records;
}

/** The subset the semantic model indexes. Kept here so both agree on the text. */
export function semanticSources(records: CorpusRecord[]) {
  return records
    .filter((record) => record.text.trim().length > 12)
    .map((record) => ({
      id: record.id,
      kind: (record.kind === 'calendar' || record.kind === 'contact' ? record.kind : record.kind) as
        | 'memory'
        | 'document'
        | 'transcript'
        | 'calendar'
        | 'contact',
      title: record.title,
      text: record.text,
    }));
}
