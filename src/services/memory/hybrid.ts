/**
 * Hybrid retrieval (v2.1).
 *
 * Seven signals, one score, every contribution visible:
 *
 *   • keyword     — what the existing BM25-ish index already computes
 *   • semantic    — cosine in the local latent space (see `semantic.ts`)
 *   • entity      — the record mentions the person/project the question named
 *   • date        — inside the window the question asked about
 *   • source      — the question asked for a kind ("that invoice")
 *   • relationship— connected to the resolved subject by a scored, explained link
 *   • user        — a correction or an "important" mark on this record
 *
 * Weights live in `memory.ranking`, so the balance is configurable and testable
 * rather than asserted in a comment. Each signal is normalised to 0…1 before it
 * is weighted, and a signal with no data contributes nothing — it is never
 * averaged in as a zero that would punish a record for the model being absent.
 *
 * Retrieval confidence is reported as `coverage`: the share of the query's
 * signals that actually produced data. A question answered by keyword alone is
 * visibly weaker than one where keyword, semantic and entity agree.
 */

import { read, write } from '../local/storage';
import { semanticModel } from './semantic';
import type { CorpusRecord } from './normalize';
import { correctionWeights } from './corrections';

export interface RankWeights {
  keyword: number;
  semantic: number;
  entity: number;
  date: number;
  source: number;
  relationship: number;
  user: number;
}

export const DEFAULT_WEIGHTS: RankWeights = {
  keyword: 1,
  semantic: 1.15,
  entity: 0.85,
  date: 0.4,
  source: 0.3,
  relationship: 0.45,
  user: 0.5,
};

const WEIGHTS_KEY = 'memory.ranking';

export function loadWeights(): RankWeights {
  const stored = read<Partial<RankWeights>>(WEIGHTS_KEY, {});
  return { ...DEFAULT_WEIGHTS, ...stored };
}

export function saveWeights(patch: Partial<RankWeights>): RankWeights {
  const next = { ...loadWeights(), ...patch };
  write(WEIGHTS_KEY, next);
  return next;
}

export interface RankSignals {
  /** The question, for the semantic search and the explanation. */
  query: string;
  /** Terms the keyword index matched per record, with its own score. */
  keyword?: Map<string, number>;
  /** Entity ids or lowercased labels the question named. */
  entities?: string[];
  /** Inclusive ISO window the question asked about. */
  window?: { from: string; to: string } | null;
  /** Kinds the question asked for, e.g. ['document'] for "that invoice". */
  kinds?: CorpusRecord['kind'][];
  /** The subject record's id, for relationship relevance. */
  subjectId?: string | null;
  /** recordId → relationship score (0…1) already computed by the graph. */
  related?: Map<string, number>;
  /** Precomputed semantic hits, so a caller can reuse one search. */
  semantic?: Map<string, number>;
}

export interface RankedRecord {
  record: CorpusRecord;
  score: number;
  /** Each signal's normalised contribution, for the "why was this retrieved" panel. */
  parts: Partial<Record<keyof RankWeights, number>>;
  reasons: string[];
}

export interface RankResult {
  ranked: RankedRecord[];
  /** 0…1: how much of the chosen weighting actually had data behind it. */
  coverage: number;
  used: (keyof RankWeights)[];
  missing: (keyof RankWeights)[];
  semanticUsed: boolean;
  semanticReason: string | null;
}

function inWindow(iso: string | null, window: { from: string; to: string } | null | undefined): boolean {
  if (!window || !iso) return false;
  const day = iso.slice(0, 10);
  return day >= window.from.slice(0, 10) && day <= window.to.slice(0, 10);
}

function mentions(record: CorpusRecord, wanted: string[]): number {
  if (wanted.length === 0) return 0;
  const haystack = `${record.title} ${record.text} ${record.people.join(' ')} ${record.projects.join(' ')} ${record.topics.join(' ')}`.toLowerCase();
  let hits = 0;
  for (const raw of wanted) {
    const needle = raw.toLowerCase().trim();
    if (needle.length < 2) continue;
    if (record.entityIds.includes(raw)) hits += 1;
    else if (haystack.includes(needle)) hits += 1;
  }
  return Math.min(1, hits / wanted.length);
}

/** Min–max normalise a score map so one big keyword hit cannot dominate. */
function normaliseMap(map: Map<string, number>): Map<string, number> {
  const values = [...map.values()];
  if (values.length === 0) return map;
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = max - min;
  const out = new Map<string, number>();
  for (const [key, value] of map) {
    out.set(key, span === 0 ? (max === 0 ? 0 : 1) : (value - min) / span);
  }
  return out;
}

/**
 * Rank the corpus for one question.
 *
 * Deterministic, bounded, and safe to call while the semantic model is missing:
 * the semantic half is then simply absent from `used` and `coverage` says so.
 */
export function rankRecords(records: CorpusRecord[], signals: RankSignals): RankResult {
  const weights = loadWeights();
  const keyword = signals.keyword ? normaliseMap(signals.keyword) : null;

  let semantic = signals.semantic ?? null;
  let semanticReason: string | null = null;
  if (!semantic) {
    if (semanticModel.available()) {
      const hits = semanticModel.search(signals.query, { limit: 40, minScore: 0.02 });
      if (hits.length > 0) {
        semantic = new Map(hits.map((hit) => [hit.id, hit.score]));
      } else {
        semanticReason = 'The semantic model found nothing in this library for these words.';
      }
    } else {
      semanticReason = semanticModel.reason();
    }
  }
  const semanticNorm = semantic ? normaliseMap(semantic) : null;

  const userWeights = correctionWeights();
  const requestedKinds = signals.kinds && signals.kinds.length > 0 ? signals.kinds : null;

  const used: (keyof RankWeights)[] = [];
  const missing: (keyof RankWeights)[] = [];

  const ranked: RankedRecord[] = records.map((record) => {
    const parts: Partial<Record<keyof RankWeights, number>> = {};
    const reasons: string[] = [];

    if (keyword) {
      const value = keyword.get(record.id) ?? 0;
      if (value > 0) {
        parts.keyword = value * weights.keyword;
        reasons.push(`shares words with your question (${value.toFixed(2)})`);
      }
    }
    if (semanticNorm) {
      const value = semanticNorm.get(record.id);
      if (value !== undefined && value > 0) {
        parts.semantic = value * weights.semantic;
        reasons.push(`close in meaning to your question (${value.toFixed(2)})`);
      }
    }
    if (signals.entities && signals.entities.length > 0) {
      const value = mentions(record, signals.entities);
      if (value > 0) {
        parts.entity = value * weights.entity;
        reasons.push(`names ${signals.entities.filter((e) => mentions(record, [e]) > 0).join(', ')}`);
      }
    }
    if (signals.window) {
      if (inWindow(record.eventDate, signals.window)) {
        parts.date = weights.date;
        reasons.push('happened inside the dates you asked about');
      } else if (inWindow(record.createdAt, signals.window)) {
        parts.date = weights.date * 0.6;
        reasons.push('was saved inside the dates you asked about');
      }
    }
    if (requestedKinds && requestedKinds.includes(record.kind)) {
      parts.source = weights.source;
      reasons.push(`is a ${record.kindLabel.toLowerCase()}`);
    }
    if (signals.related) {
      const value = signals.related.get(record.id);
      if (value !== undefined && value > 0) {
        parts.relationship = Math.min(1, value) * weights.relationship;
        reasons.push('is connected to the subject through a scored link');
      }
    }
    const user = userWeights.get(record.id);
    if (user) {
      parts.user = Math.min(1, user.boost - 1) * weights.user;
      reasons.push(...user.reasons.slice(0, 2));
    }

    const score = Object.values(parts).reduce((sum, value) => sum + (value ?? 0), 0);
    return { record, score, parts, reasons };
  });

  // Which signals had any effect at all — the difference between "no data" and
  // "no match".
  if (keyword && [...keyword.values()].some((value) => value > 0)) used.push('keyword');
  else missing.push('keyword');
  if (semanticNorm && semanticNorm.size > 0) used.push('semantic');
  else missing.push('semantic');
  if (signals.entities && signals.entities.length > 0) used.push('entity');
  else missing.push('entity');
  if (signals.window) used.push('date');
  else missing.push('date');
  if (requestedKinds) used.push('source');
  else missing.push('source');
  if (signals.related && signals.related.size > 0) used.push('relationship');
  else missing.push('relationship');
  if (userWeights.size > 0) used.push('user');
  else missing.push('user');

  const coverage =
    Object.keys(weights).length === 0 ? 0 : used.length / Object.keys(weights).length;

  return {
    ranked: ranked
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score),
    coverage,
    used,
    missing,
    semanticUsed: Boolean(semanticNorm && semanticNorm.size > 0),
    semanticReason,
  };
}
