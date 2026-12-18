/**
 * The advanced memory engine (v2.1).
 *
 * One facade over the pieces, so callers (the answer engine, the intelligence
 * pipeline, the vault) depend on this file rather than on seven.
 *
 *   corpus    — five stores normalised into one recordshape
 *   semantic  — the local latent model, trained and stored on this device
 *   rank      — hybrid retrieval with visible, configurable weights
 *   reason    — multi-memory answers with arithmetic and caveats
 *   summarise — extractive subject summaries that cite their sources
 *   thread    — conversation memory across turns
 *   correct   — user decisions that outrank inference
 *
 * Everything it persists goes through `storage.write`, so the vault seals it,
 * the encrypted backup carries it and "delete everything" removes it.
 */

export { buildCorpus, semanticSources } from './normalize';
export type { CorpusInput, CorpusRecord, CorpusKind, ResolvedAmount } from './normalize';

export { semanticModel, LocalSemanticEmbeddingProvider, cosine, buildModel, foldIn, tokenize, fingerprint } from './semantic';
export type { SemanticSearchHit, SemanticStats, SemanticSource } from './semantic';

export { rankRecords, loadWeights, saveWeights, DEFAULT_WEIGHTS } from './hybrid';
export type { RankedRecord, RankResult, RankSignals, RankWeights } from './hybrid';

export { reasonOver, detectReasoningKind, primaryAmount, requestedCountOf } from './reasoning';
export type { ReasoningKind, ReasoningResult, ReasoningSubject, UsedRecord, ReasoningConflict } from './reasoning';

export { extractAmounts, formatAmount, dominantCurrency } from './amounts';
export type { MoneyMention, Currency } from './amounts';

export { summariseAll, summariseSubject } from './summaries';
export { aliasSuggestions, compareNames } from './aliases';
export type { AliasSuggestion } from './aliases';
export type { DerivedSummary, SummarySubjectKind } from './summaries';

export { getThread, recordTurn, resolveReference, previousSubject, clearThreads, dropThread, describeThread } from './thread';
export type { Thread, ThreadSubject, ThreadTurn } from './thread';

export { listCorrections, addCorrection, removeCorrection, correctionsFor, correctedAmount, correctionWeights, labelOf } from './corrections';
export type { Correction, CorrectionKind } from './corrections';

import type { Memory } from '../../types';
import { buildCorpus, semanticSources, type CorpusInput, type CorpusRecord } from './normalize';
import { semanticModel, type SemanticStats } from './semantic';
import { rankRecords, type RankResult, type RankSignals } from './hybrid';
import { reasonOver, type ReasonInput, type ReasoningResult } from './reasoning';
import { summariseAll, summariseSubject, type DerivedSummary, type SummarySubjectKind } from './summaries';
import { clearThreads } from './thread';

export interface SyncResult {
  corpus: CorpusRecord[];
  indexed: number;
  mode: 'built' | 'rebuilt' | 'updated' | 'unchanged';
  removed: number;
}

/**
 * Build the corpus and bring the semantic index in line with it.
 *
 * Cheap enough to call on every question: `ensure()` compares fingerprints and
 * does nothing when nothing changed. That is what stops a full re-index per
 * question, which was the explicit constraint on this phase.
 */
export function sync(input: CorpusInput): SyncResult {
  const corpus = buildCorpus(input);
  const stats = semanticModel.ensure(semanticSources(corpus));
  return {
    corpus,
    indexed: stats.indexed,
    mode: stats.mode,
    removed: stats.removed,
  };
}

/** Reconciliation after a memory was deleted: the index must not keep it. */
export function forgetRecord(id: string): number {
  return semanticModel.remove(id);
}

export function searchSemantic(question: string, limit = 12) {
  return semanticModel.search(question, { limit });
}

export function rank(question: string, corpus: CorpusRecord[], signals: Omit<RankSignals, 'query'> = {}): RankResult {
  return rankRecords(corpus, { ...signals, query: question });
}

export function reason(input: ReasonInput): ReasoningResult | null {
  return reasonOver(input);
}

export function summaries(corpus: CorpusRecord[], subject?: { label: string; kind: SummarySubjectKind }): DerivedSummary[] {
  return subject ? [summariseSubject(corpus, subject)] : summariseAll(corpus);
}

export function stats(): SemanticStats {
  return semanticModel.stats();
}

/**
 * Called by the vault lock. Decrypted conversation context and the in-memory
 * vocabulary must not outlive the unlock.
 */
export function clearSensitiveCaches(): void {
  clearThreads();
  semanticModel.dropCache();
}

/** Convenience for the intelligence pipeline hooks, which only have memories. */
export function syncMemories(memories: Memory[], extras: Omit<CorpusInput, 'memories'> = {}): SyncResult {
  return sync({ memories, ...extras });
}
