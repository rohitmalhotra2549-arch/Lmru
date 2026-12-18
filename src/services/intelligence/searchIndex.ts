/**
 * Memory search index.
 *
 * A deliberately simple, in-memory inverted index over the words and fields LMRU
 * actually has. It is built from memories + intelligence records on demand and
 * can be rebuilt at any time, so nothing can go stale and there is no second
 * copy of the user's data.
 *
 * This is NOT semantic search: no embeddings, no vector similarity, no model. It
 * matches words (and entity names) literally. The UI labels it "keyword index"
 * and a future Postgres/pgvector implementation can replace this class behind
 * `MemoryIndexService` without touching a screen.
 */

import type { MemoryIndexService } from '../interfaces';
import type {
  IntelligenceSearchHit,
  IntelligenceSearchQuery,
  Memory,
  MemoryIntelligence,
} from '../../types';
import { loadRecords } from './store';

interface Posting {
  memoryId: string;
  /** Words from title, content, tags, entity names and dates. */
  words: Map<string, number>;
  memory: Memory;
  record?: MemoryIntelligence;
}

const STOP = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'to', 'of', 'in', 'on', 'at', 'for',
  'with', 'from', 'is', 'was', 'were', 'are', 'be', 'been', 'it', 'this', 'that',
  'my', 'me', 'i', 'we', 'you', 'they', 'as', 'by', 'about', 'after', 'before',
]);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, ' ')
    .split(/[\s-]+/)
    .filter((w) => w.length > 1 && !STOP.has(w));
}

export class LocalMemoryIndexService implements MemoryIndexService {
  private postings = new Map<string, Posting>();
  private built = false;
  /** Cheap staleness check: id + lastModified of every indexed memory. */
  private signature = '';

  /** Rebuild from the current records. Cheap: a few hundred memories at most. */
  rebuild(memories: Memory[]): void {
    this.postings.clear();
    for (const memory of memories) {
      this.postings.set(memory.id, this.postingFor(memory));
    }
    this.built = true;
    this.signature = signatureOf(memories);
  }

  /**
   * Keep the index warm without rebuilding it on every question.
   *
   * The signature covers ids and `updatedAt`, so an ordinary question costs one
   * string comparison; a rebuild only happens when a record was really added,
   * edited or deleted without going through `upsert`/`remove`.
   */
  ensure(memories: Memory[]): void {
    if (!this.built || signatureOf(memories) !== this.signature) this.rebuild(memories);
  }

  isWarm(): boolean {
    return this.built;
  }

  /** Incremental update after a create or edit. */
  upsert(memory: Memory): void {
    if (!this.built) return; // nothing warm to patch; the next ensure() builds it
    this.postings.set(memory.id, this.postingFor(memory));
    this.signature = '';
  }

  /** Incremental removal after a delete. */
  remove(memoryId: string): void {
    if (!this.built) return;
    this.postings.delete(memoryId);
    this.signature = '';
  }

  private postingFor(memory: Memory): Posting {
    const record = loadRecords()[memory.id];
    const bag = new Map<string, number>();
    const add = (text: string | undefined, weight: number) => {
      if (!text) return;
      for (const word of words(text)) {
        bag.set(word, (bag.get(word) ?? 0) + weight);
      }
    };

    add(memory.title, 3);
    add(memory.content, 1);
    add(memory.url, 1);
    add(memory.location, 1);
    add(memory.fileName, 2);
    add(memory.importantDateLabel, 1);
    for (const tag of memory.tags ?? []) add(tag, 2);
    for (const entity of record?.entities ?? []) add(entity.name, 2);
    for (const date of record?.dates ?? []) add(date.label, 1);
    if (memory.category) add(memory.category, 1);

    return { memoryId: memory.id, words: bag, memory, record };
  }

  /**
   * Field-aware search. Every returned hit carries the reasons it matched, so the
   * UI can explain itself instead of showing a black box.
   */
  async search(query: IntelligenceSearchQuery, memories: Memory[]): Promise<IntelligenceSearchHit[]> {
    this.ensure(memories);
    const results: IntelligenceSearchHit[] = [];
    const terms = query.text ? words(query.text) : [];
    const now = new Date();

    for (const posting of this.postings.values()) {
      const { memory, record } = posting;
      const reasons: string[] = [];
      let score = 0;

      /* --- filters (all must pass when present) --- */
      if (query.category && (record?.category ?? memory.category) !== query.category) continue;
      // Source filtering is resolved by the caller into `memoryIds`, because
      // origin lives in the sources repository rather than on the memory.
      if (query.memoryIds && !query.memoryIds.includes(memory.id)) continue;
      if (query.tag && !(memory.tags ?? []).some((t) => t.toLowerCase() === query.tag!.toLowerCase())) {
        continue;
      }
      if (query.entityId && !(record?.entities ?? []).some((e) => e.entityId === query.entityId)) {
        continue;
      }
      if (query.person && !(record?.entities ?? []).some(
        (e) => e.type === 'person' && e.name.toLowerCase().includes(query.person!.toLowerCase()),
      )) {
        continue;
      }
      if (query.project && !(record?.entities ?? []).some(
        (e) => (e.type === 'project' || e.type === 'product') && e.name.toLowerCase().includes(query.project!.toLowerCase()),
      )) {
        continue;
      }
      if (query.from || query.to) {
        const dates = [
          memory.memoryDate,
          memory.importantDate,
          memory.createdAt,
          ...(record?.dates ?? []).map((d) => d.iso),
        ].filter(Boolean) as string[];
        const fromOk = !query.from || dates.some((d) => d >= query.from!);
        const toOk = !query.to || dates.some((d) => d.slice(0, 10) <= query.to!);
        if (!fromOk || !toOk) continue;
      }

      /* --- text terms (any-of, weighted) --- */
      if (terms.length > 0) {
        let matchedTerms = 0;
        for (const term of terms) {
          const weight = posting.words.get(term) ?? 0;
          if (weight === 0) continue;
          matchedTerms += 1;
          score += weight;
          if (memory.title.toLowerCase().includes(term)) reasons.push(`Title contains “${term}”`);
          else if ((record?.entities ?? []).some((e) => e.name.toLowerCase().includes(term))) {
            const entity = (record?.entities ?? []).find((e) => e.name.toLowerCase().includes(term))!;
            reasons.push(`${entity.type} “${entity.name}”`);
          } else if ((memory.tags ?? []).some((t) => t.toLowerCase().includes(term))) {
            reasons.push(`Tag matches “${term}”`);
          } else {
            reasons.push(`Text contains “${term}”`);
          }
        }
        if (matchedTerms === 0) continue;
        score += matchedTerms * 2;
      }

      /* --- filters alone are a hit (e.g. "show everything by Rahul") --- */
      if (terms.length === 0) {
        score = 1;
        if (query.entityId) {
          const entity = (record?.entities ?? []).find((e) => e.entityId === query.entityId);
          if (entity) reasons.push(`Mentions ${entity.name}`);
        }
        if (query.tag) reasons.push(`Tagged “${query.tag}”`);
        if (query.category) reasons.push(`Category: ${query.category}`);
        if (query.person) reasons.push(`Person: ${query.person}`);
        if (query.project) reasons.push(`Project: ${query.project}`);
        if (query.from || query.to) reasons.push('In the chosen date range');
      }

      /* --- recency is a tiebreaker, never a claim --- */
      const days = (now.getTime() - new Date(memory.updatedAt ?? memory.createdAt).getTime()) / 86_400_000;
      if (days < 7) score += 1;

      results.push({ memoryId: memory.id, score, reasons: [...new Set(reasons)].slice(0, 4) });
    }

    return results
      .sort((a, b) => b.score - a.score)
      .slice(0, query.limit ?? 50);
  }

  /** Every entity name currently indexed — used for the search suggestions. */
  async vocabulary(memories: Memory[]): Promise<{ people: string[]; projects: string[]; tags: string[]; categories: string[] }> {
    this.ensure(memories);
    const people = new Set<string>();
    const projects = new Set<string>();
    const tags = new Set<string>();
    const categories = new Set<string>();
    for (const posting of this.postings.values()) {
      for (const entity of posting.record?.entities ?? []) {
        if (entity.type === 'person') people.add(entity.name);
        if (entity.type === 'project' || entity.type === 'product') projects.add(entity.name);
      }
      for (const tag of posting.memory.tags ?? []) tags.add(tag);
      const category = posting.record?.category ?? posting.memory.category;
      if (category) categories.add(category);
    }
    return {
      people: [...people].sort().slice(0, 20),
      projects: [...projects].sort().slice(0, 20),
      tags: [...tags].sort().slice(0, 20),
      categories: [...categories].sort().slice(0, 12),
    };
  }

  size(): number {
    return this.postings.size;
  }

  /** Ids currently indexed — used by the answer engine's diagnostics. */
  ids(): string[] {
    return [...this.postings.keys()];
  }
}

function signatureOf(memories: Memory[]): string {
  return memories
    .map((m) => `${m.id}:${m.updatedAt ?? m.createdAt ?? ''}`)
    .sort()
    .join('|');
}
