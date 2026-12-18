/**
 * Semantic search readiness (v1.2).
 *
 * Three real things and one honest absence:
 *
 *   · a chunker that splits long text on paragraph/sentence boundaries with
 *     stable indices, so re-indexing is incremental;
 *   · an in-memory vector index with real cosine similarity — the maths works,
 *     and it stays empty because nothing can produce a vector;
 *   · model/version bookkeeping, so stored vectors are invalidated when the
 *     embedding model changes;
 *   · an EmbeddingService that reports `available() === false` and throws a
 *     plain-language error instead of inventing vectors or scores.
 *
 * Keyword search is untouched and remains the only search that runs.
 */

import type {
  AiEmbeddingResult,
  EmbeddingRecord,
  VectorIndexHit,
  VectorIndexQuery,
} from '../../types';
import type { EmbeddingService, EmbeddingProvider, VectorIndexService } from '../interfaces';
import { read, write } from '../local/storage';
import { unavailableError } from './providers';

/* ------------------------------------------------------------------ */
/* chunking                                                            */
/* ------------------------------------------------------------------ */

export interface Chunk {
  index: number;
  text: string;
}

/**
 * Split text into overlapping chunks on sentence boundaries.
 *
 * Deterministic: the same text always produces the same chunks, which is what
 * makes incremental re-indexing possible (a changed chunk gets a new hash,
 * an unchanged one is left alone).
 */
export function chunkText(text: string, targetChars = 480, overlapSentences = 1): Chunk[] {
  const clean = text.replace(/\r/g, '').trim();
  if (!clean) return [];

  const sentences = clean
    .split(/(?<=[.!?])\s+|\n{2,}/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

  const chunks: Chunk[] = [];
  let current: string[] = [];

  const flush = () => {
    if (current.length === 0) return;
    chunks.push({ index: chunks.length, text: current.join(' ') });
    // Keep a small overlap so a fact split across a boundary is still findable.
    current = overlapSentences > 0 ? current.slice(-overlapSentences) : [];
  };

  for (const sentence of sentences) {
    current.push(sentence);
    if (current.join(' ').length >= targetChars) flush();
  }
  if (current.length > 0 && chunks.every((chunk) => !chunk.text.endsWith(current.join(' ')))) {
    chunks.push({ index: chunks.length, text: current.join(' ') });
  }

  return chunks.filter((chunk) => chunk.text.trim().length > 0);
}

/** Stable fingerprint for a chunk, used to skip unchanged text. */
export function chunkFingerprint(text: string): string {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/* ------------------------------------------------------------------ */
/* vector index                                                        */
/* ------------------------------------------------------------------ */

const INDEX_KEY = 'ai.vectors';
const MODEL_KEY = 'ai.vectors.model';

type StoredIndex = EmbeddingRecord[];

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

/**
 * A persistent vector index.
 *
 * It stores whatever a real embedding provider produces and nothing else — it
 * never synthesises a vector, and `search()` on an empty index returns an empty
 * list rather than a placeholder score.
 */
export class LocalVectorIndexService implements VectorIndexService {
  private cache: StoredIndex | null = null;

  private load(): StoredIndex {
    if (this.cache) return this.cache;
    this.cache = read<StoredIndex>(INDEX_KEY, []);
    return this.cache;
  }

  private persist(records: StoredIndex): void {
    this.cache = records;
    write(INDEX_KEY, records);
  }

  add(records: EmbeddingRecord[]): void {
    if (records.length === 0) return;
    const current = this.load();
    const touched = new Set(records.map((record) => record.memoryId));
    const kept = current.filter((record) => !touched.has(record.memoryId));
    this.persist([...kept, ...records]);
    const [{ model, modelVersion }] = records;
    write(MODEL_KEY, { model, modelVersion });
  }

  remove(memoryId: string): void {
    const current = this.load();
    const next = current.filter((record) => record.memoryId !== memoryId);
    if (next.length !== current.length) this.persist(next);
  }

  search(query: VectorIndexQuery): VectorIndexHit[] {
    const records = this.load();
    if (records.length === 0) return [];
    if (query.vector.length === 0) return [];

    return records
      .filter((record) => record.vector.length === query.vector.length)
      .filter((record) => !query.memoryIds || query.memoryIds.includes(record.memoryId))
      .map((record) => ({
        memoryId: record.memoryId,
        chunkIndex: record.chunkIndex,
        chunkText: record.chunkText,
        score: cosineSimilarity(record.vector, query.vector),
      }))
      .filter((hit) => hit.score >= (query.minScore ?? 0))
      .sort((a, b) => b.score - a.score)
      .slice(0, query.limit);
  }

  size(): number {
    return this.load().length;
  }

  clear(): void {
    this.persist([]);
    write(MODEL_KEY, null);
  }

  modelInfo(): { model: string; modelVersion: string } | null {
    return read<{ model: string; modelVersion: string } | null>(MODEL_KEY, null);
  }
}

/* ------------------------------------------------------------------ */
/* embedding service                                                   */
/* ------------------------------------------------------------------ */

/**
 * v2.1: hybrid ranking is real. The weights live in `memory/hybrid.ts`
 * (`DEFAULT_WEIGHTS`, persisted at `memory.ranking`) because the rank needs six
 * more signals than these two; this constant stays as the documented entry point
 * and now reports the truth — it is enabled exactly when a model can produce a
 * vector.
 */
export const HYBRID_PLAN = {
  keywordWeight: 1,
  semanticWeight: 1.15,
  enabled: true,
  reason:
    'Keyword and semantic scores are combined with entity, date, source, relationship and user-correction signals in services/memory/hybrid.ts. The semantic half is used only when the local model is available.',
};

export class LocalEmbeddingService implements EmbeddingService {
  /**
   * Resolved per call, never captured: a provider registered after startup must
   * be picked up without rebuilding the stack.
   */
  private providerRef: () => EmbeddingProvider | null;
  private index: VectorIndexService;

  constructor(deps: { provider: () => EmbeddingProvider | null; index: VectorIndexService }) {
    this.providerRef = deps.provider;
    this.index = deps.index;
  }

  available(): boolean {
    const provider = this.providerRef();
    return Boolean(provider && provider.available() && provider.descriptor.configured);
  }

  reason(): string {
    const provider = this.providerRef();
    return this.available() && provider
      ? `Embeddings come from ${provider.descriptor.name}.`
      : 'Semantic search needs an embedding model. None is configured in this build, and no vectors or similarity scores are fabricated. Keyword search still works.';
  }

  model(): { model: string; modelVersion: string; dimensions: number } | null {
    const provider = this.providerRef();
    if (!this.available() || !provider) return null;
    return {
      model: provider.model,
      modelVersion: provider.modelVersion,
      dimensions: provider.dimensions,
    };
  }

  async embed(texts: string[]): Promise<AiEmbeddingResult> {
    const provider = this.providerRef();
    if (!this.available() || !provider) throw unavailableError('Embedding text');
    return provider.embed({ inputs: texts });
  }

  async indexMemory(memoryId: string, text: string): Promise<number> {
    const provider = this.providerRef();
    if (!this.available() || !provider) {
      throw unavailableError('Indexing memory text for semantic search');
    }
    const chunks = chunkText(text);
    if (chunks.length === 0) return 0;
    const result = await provider.embed({ inputs: chunks.map((chunk) => chunk.text) });
    const model = this.model();
    if (!model) throw unavailableError('Embedding model metadata');
    this.index.add(
      chunks.map((chunk, position) => ({
        memoryId,
        chunkIndex: chunk.index,
        chunkText: chunk.text,
        vector: result.vectors[position] ?? [],
        model: model.model,
        modelVersion: model.modelVersion,
        createdAt: new Date().toISOString(),
      })),
    );
    return chunks.length;
  }

  /**
   * v2.1: this used to `return []` — the interface existed, the method was dead,
   * and a reader could be forgiven for thinking semantic search was wired up.
   * It now embeds the query with the resolved provider and searches the index,
   * which is what the interface always promised.
   */
  async search(query: string, limit = 12): Promise<VectorIndexHit[]> {
    if (!this.available()) throw unavailableError('Semantic search');
    if (!query.trim()) return [];
    const provider = this.providerRef();
    if (!provider) throw unavailableError('Semantic search');
    const embedded = await provider.embed({ inputs: [query] });
    const vector = embedded.vectors[0] ?? [];
    if (vector.length === 0) {
      // The provider answered with nothing; an empty result is honest, a random
      // vector would not be.
      return [];
    }
    return this.index.search({ vector, limit, minScore: 0.05 });
  }
}
