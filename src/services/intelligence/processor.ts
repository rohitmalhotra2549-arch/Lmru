/**
 * The Memory Processing Pipeline.
 *
 *  1. memory received        — a memory id (or every memory during reconcile)
 *  2. content extraction     — what text do we actually have?  (`text.ts`)
 *  3. text normalisation     — whitespace/control characters only; originals untouched
 *  4. metadata extraction    — length, words, category, source, known dates
 *  5. entity detection       — rules with quoted evidence (`entities.ts`)
 *  6. date & event detection — explicit dates only (`dates.ts`)
 *  7. category classification— from the memory + entity mix
 *  8. relationship detection — delegated to the RelationshipEngine
 *  9. indexing               — the index derives from these records on demand
 * 10. result & error handling— status, honest notes, retry counters
 *
 * It is synchronous and local. No network, no model, no invented content: when a
 * memory cannot be read (a photo, a PDF, an untranscribed recording) the record
 * is stored with `status: 'unsupported'` and a note saying why.
 */

import type { MemoryProcessor } from '../interfaces';
import type {
  ContentKind,
  Entity,
  EntityMention,
  EntityType,
  ExtractedDate,
  Memory,
  MemoryCategory,
  MemoryIntelligence,
  ProcessingStatus,
} from '../../types';
import type { MemoryService } from '../interfaces';
import { uid } from '../local/storage';
import { extractContent, fingerprint, normaliseText, wordCount, matchKey } from './text';
import { extractDates } from './dates';
import { detectEntities } from './entities';
import { loadEntities, loadRecords, saveEntities, saveMeta, saveRecords, PIPELINE_VERSION } from './store';

export interface ProcessorDeps {
  memories: MemoryService;
}

const CATEGORY_BY_ENTITY: Partial<Record<EntityType, MemoryCategory>> = {
  person: 'people',
  place: 'travel',
};

export class LocalMemoryProcessor implements MemoryProcessor {
  private deps: ProcessorDeps;

  constructor(deps: ProcessorDeps) {
    this.deps = deps;
  }

  /** Every stored record, keyed by memory id. */
  all(): Record<string, MemoryIntelligence> {
    return loadRecords();
  }

  get(memoryId: string): MemoryIntelligence | null {
    return loadRecords()[memoryId] ?? null;
  }

  /** Process one memory end-to-end and store the result. */
  async process(memoryId: string): Promise<MemoryIntelligence | null> {
    const memory = await this.deps.memories.get(memoryId);
    if (!memory) {
      this.forget(memoryId);
      return null;
    }

    const records = loadRecords();
    const record = this.compute(memory, records[memoryId] ?? null);
    records[memoryId] = record;
    saveRecords(records);
    saveEntities(this.mergeMentions(loadEntities(), memoryId, record.entities));
    saveMeta({ lastProcessedAt: new Date().toISOString() });
    return record;
  }

  /**
   * Run the rules for one memory without touching storage.
   * Errors become a `failed` record rather than an exception, so one bad
   * memory can never abort a whole pass.
   */
  private compute(memory: Memory, previous: MemoryIntelligence | null): MemoryIntelligence {
    try {
      return this.run(memory, previous);
    } catch (error) {
      return {
        ...(previous ?? emptyRecord(memory.id)),
        status: 'failed',
        readable: false,
        attempts: (previous?.attempts ?? 0) + 1,
        error: (error as Error).message || 'Unknown processing error',
        notes: ['Processing failed. Retrying will run the same local rules again.'],
        processedAt: new Date().toISOString(),
        fingerprint: previous?.fingerprint ?? '',
      };
    }
  }

  /** Process every memory that is new, changed or failed. Never double-processes. */
  async processAll(): Promise<{ processed: number; failed: number; skipped: number }> {
    const memories = await this.deps.memories.list();
    const records = loadRecords();
    let entities = loadEntities();
    let processed = 0;
    let failed = 0;
    let skipped = 0;
    let dirty = false;

    // Everything is held in memory for the pass and written back once at the
    // end. Writing the whole derived table per memory made a 1,000-memory
    // library take minutes, because each save re-serialised the entire store.
    for (const memory of memories) {
      const record = records[memory.id];
      const mustRun =
        !record ||
        record.status === 'pending' ||
        record.status === 'failed' ||
        record.version !== PIPELINE_VERSION ||
        record.fingerprint !== fingerprintOf(memory);
      if (!mustRun) {
        skipped += 1;
        continue;
      }
      const next = this.compute(memory, record ?? null);
      records[memory.id] = next;
      entities = this.mergeMentions(entities, memory.id, next.entities);
      dirty = true;
      if (next.status === 'failed') failed += 1;
      else processed += 1;
    }

    if (dirty) {
      saveRecords(records);
      saveEntities(entities);
      saveMeta({ lastProcessedAt: new Date().toISOString() });
    }
    return { processed, failed, skipped };
  }

  /**
   * Keep derived data in step with the memory store:
   *   • memories with no record → processed
   *   • records with no memory   → removed
   * Cheap enough to run when the Intelligence screen opens.
   */
  async reconcile(): Promise<{ indexed: number; removed: number; processed: number }> {
    const memories = await this.deps.memories.list();
    const ids = new Set(memories.map((m) => m.id));
    const records = loadRecords();
    let removed = 0;

    for (const id of Object.keys(records)) {
      if (!ids.has(id)) {
        this.forget(id);
        removed += 1;
      }
    }

    const { processed } = await this.processAll();
    return { indexed: Object.keys(loadRecords()).length, removed, processed };
  }

  /** Remove everything derived from a memory. Called when a memory is deleted. */
  forget(memoryId: string): void {
    const records = loadRecords();
    if (records[memoryId]) {
      delete records[memoryId];
      saveRecords(records);
    }
    const entities = loadEntities();
    let changed = false;
    const next = entities
      .map((entity) => {
        if (!entity.memoryIds.includes(memoryId)) return entity;
        changed = true;
        const memoryIds = entity.memoryIds.filter((id) => id !== memoryId);
        return {
          ...entity,
          memoryIds,
          mentions: Math.max(memoryIds.length, 0),
          updatedAt: new Date().toISOString(),
        };
      })
      .filter((entity) => entity.memoryIds.length > 0 || entity.origin === 'user');
    if (changed) saveEntities(next);
  }

  /* ---------------- pipeline ---------------- */

  private run(memory: Memory, previous: MemoryIntelligence | null): MemoryIntelligence {
    const content = extractContent(memory);
    const text = content.text;
    const now = new Date();

    const titleDates = extractDates(content.title, 'title', now);
    const bodyDates = extractDates(normaliseText(memory.content ?? ''), 'content', now);
    const dates: ExtractedDate[] = dedupeDates([...titleDates, ...bodyDates]);

    const entities = content.readable
      ? detectEntities(text, content.title, dates)
      : [];

    const category = classify(memory, entities);
    const notes = [...content.notes];

    if (!content.readable) {
      notes.push('No readable text, so no entities or dates were extracted. Nothing was guessed.');
    }
    if (content.readable && text.length < 25) {
      notes.push('Very little text to work with — extraction will be thin.');
    }
    if (dates.some((d) => d.yearInferred)) {
      notes.push('A date had no year in the text; the current year was assumed and the date is marked as such.');
    }

    /**
     * Status describes *coverage*, not mood:
     *   unsupported — nothing readable at all
     *   partial     — the record's own text was read, but part of the content
     *                 (the PDF body, the photo, the recording, the web page)
     *                 genuinely could not be
     *   done        — everything this build can read was read
     * Informational notes (a year was assumed, the text is short) never downgrade
     * a fully-read note to "partial".
     */
    const PARTIAL_KINDS: ContentKind[] = ['photo', 'document-binary', 'audio', 'link', 'unknown'];
    const status: ProcessingStatus = !content.readable
      ? 'unsupported'
      : PARTIAL_KINDS.includes(content.kind)
        ? 'partial'
        : 'done';

    return {
      memoryId: memory.id,
      status,
      contentKind: content.kind,
      readable: content.readable,
      charCount: text.length,
      wordCount: wordCount(text),
      entities,
      dates,
      category,
      confidence: scoreConfidence(content.kind, content.readable, entities, dates, previous),
      method: 'rule-based',
      version: PIPELINE_VERSION,
      notes,
      summary: null,
      attempts: 0,
      processedAt: new Date().toISOString(),
      fingerprint: fingerprint(text),
    };
  }

  /** Maintain the entity table so the graph is built from real mentions only. */
  private mergeMentions(entities: Entity[], memoryId: string, mentions: EntityMention[]): Entity[] {
    const byId = new Map(entities.map((e) => [e.id, e]));
    const now = new Date().toISOString();

    // 1. existing entities lose this memory's old mentions
    for (const entity of entities) {
      if (!entity.memoryIds.includes(memoryId)) continue;
      if (mentions.some((m) => m.entityId === entity.id)) continue;
      entity.memoryIds = entity.memoryIds.filter((id) => id !== memoryId);
      entity.mentions = entity.memoryIds.length;
      entity.updatedAt = now;
    }

    // 2. new mentions are merged into their canonical entity
    for (const mention of mentions) {
      const existing = byId.get(mention.entityId);
      if (existing) {
        if (!existing.memoryIds.includes(memoryId)) existing.memoryIds.push(memoryId);
        existing.mentions = existing.memoryIds.length;
        existing.confidence = Math.max(existing.confidence, mention.confidence);
        if (mention.name !== existing.name && !existing.aliases.includes(mention.name)) {
          existing.aliases.push(mention.name);
        }
        existing.updatedAt = now;
      } else {
        const entity: Entity = {
          id: mention.entityId,
          type: mention.type,
          name: mention.name,
          key: matchKey(mention.name),
          aliases: [],
          memoryIds: [memoryId],
          mentions: 1,
          confidence: mention.confidence,
          origin: 'extracted',
          verified: false,
          createdAt: now,
          updatedAt: now,
        };
        byId.set(entity.id, entity);
      }
    }

    // 3. entities with no memories left disappear — unless the user created them
    return [...byId.values()].filter((e) => e.memoryIds.length > 0 || e.origin === 'user');
  }
}

/* ---------------- helpers ---------------- */

function emptyRecord(memoryId: string): MemoryIntelligence {
  return {
    memoryId,
    status: 'pending',
    contentKind: 'unknown',
    readable: false,
    charCount: 0,
    wordCount: 0,
    entities: [],
    dates: [],
    category: 'other',
    confidence: 0,
    method: 'rule-based',
    version: PIPELINE_VERSION,
    notes: [],
    summary: null,
    attempts: 0,
    fingerprint: '',
  };
}

export function fingerprintOf(memory: Memory): string {
  const content = extractContent(memory);
  return fingerprint(content.text);
}

function dedupeDates(dates: ExtractedDate[]): ExtractedDate[] {
  const seen = new Set<string>();
  const out: ExtractedDate[] = [];
  for (const date of dates) {
    const key = `${date.iso}|${date.kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(date);
  }
  return out;
}

function classify(memory: Memory, entities: EntityMention[]): MemoryCategory {
  if (memory.category) return memory.category;
  if (memory.type === 'photo') return 'photos';
  if (memory.type === 'voice') return 'audio';
  if (memory.type === 'link') return 'documents';
  if (memory.fileName) return 'documents';
  const strongest = entities.find((e) => CATEGORY_BY_ENTITY[e.type]);
  return strongest ? (CATEGORY_BY_ENTITY[strongest.type] as MemoryCategory) : 'notes';
}

function scoreConfidence(
  kind: ContentKind,
  readable: boolean,
  entities: EntityMention[],
  dates: ExtractedDate[],
  previous: MemoryIntelligence | null,
): number {
  if (!readable) return 0;
  const base: Record<ContentKind, number> = {
    note: 90,
    event: 88,
    'document-text': 86,
    'audio-transcript': 82,
    link: 68,
    'document-binary': 55,
    photo: 48,
    audio: 45,
    unknown: 40,
  };
  let score = base[kind];
  const named = entities.filter((e) => e.type !== 'topic').length;
  score += Math.min(6, named * 2);
  if (dates.length > 0) score += 3;
  if (entities.length === 0 && dates.length === 0) score -= 20;
  if (previous?.status === 'failed') score -= 5;

  // When only the title/typed text of an unparsed item was read (a photo, a
  // binary file, a recording), the record can never claim high confidence in
  // what the item *is* — the cap says so.
  const capped: ContentKind[] = ['photo', 'document-binary', 'audio', 'unknown'];
  const ceiling = capped.includes(kind) ? 45 : 96;
  return Math.max(5, Math.min(ceiling, Math.round(score)));
}

/** Stable id for a pipeline run — exposed for tests and logs. */
export function newProcessingId(): string {
  return uid('proc');
}
