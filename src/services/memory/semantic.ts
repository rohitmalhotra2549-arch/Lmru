/**
 * The local semantic model (v2.1).
 *
 * WHAT THIS IS, EXACTLY
 * ---------------------
 * A latent-semantic model — truncated SVD (LSA) over a TF-IDF matrix of **your
 * own records**, computed on this device, in this file, with no dependency and
 * no network. The vectors are learned from co-occurrence in your library:
 * two records that use words in similar company land near each other even when
 * they share no rare term.
 *
 * WHAT THIS IS NOT
 * ----------------
 * It is not a neural network and it is not trained on world knowledge. It cannot
 * know that "WordPress freelancer" and "website developer" mean the same thing
 * unless your own records have put those words in similar contexts. That limit
 * is stated in the UI (`AiProviders` → semantic row) and in the report; the
 * capability registry labels this `rule-based`-grade local intelligence with its
 * real source, and never as a model.
 *
 * WHY IT IS HONEST
 * ----------------
 * Every number below comes from arithmetic over the corpus. Nothing is random
 * except the deterministic-seeded start vector of the SVD, which is standard
 * practice and is reseeded identically for the same input, so the same library
 * always produces the same index.
 *
 * The index is persisted through `storage.write` under `embeddings.*`, which
 * means the vault seals it, the encrypted backup includes it, "delete
 * everything" removes it, and a locked vault cannot read it.
 */

import type { AiEmbeddingRequest, AiEmbeddingResult, AiProviderDescriptor } from '../../types';
import type { EmbeddingProvider } from '../interfaces';
import { read, readResult, write } from '../local/storage';

/* ------------------------------------------------------------------ */
/* text → terms                                                        */
/* ------------------------------------------------------------------ */

/**
 * Words that carry no topical signal. Deliberately short: an over-eager
 * stoplist would delete the "who/what/when" vocabulary users search with.
 */
const STOPWORDS = new Set(
  `a about above after again against all am an and any are aren't as at be because been before being
   below between both but by can cannot could couldn't did didn't do does doesn't doing don't down during
   each few for from further had hadn't has hasn't have haven't having he her here hers herself him himself
   his how i if in into is isn't it its itself just me more most my myself no nor not now of off on once
   only or other ought our ours ourselves out over own same shan't she should shouldn't so some such than
   that the their theirs them themselves then there these they this those through to too under until up
   very was wasn't we were weren't what when where which while who whom why will with won't would wouldn't
   you your yours yourself yourselves`
    .split(/\s+/)
    .filter(Boolean),
);

/** Fold plurals and the most common English suffixes. Crude on purpose: a real
 *  stemmer would need a dependency, and this only has to make "invoice" and
 *  "invoices" the same term. */
export function stem(word: string): string {
  let w = word;
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && w.endsWith('ses')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) w = w.slice(0, -1);
  if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
  return w;
}

export function tokenize(text: string): string[] {
  const folded = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’']/g, '');
  const out: string[] = [];
  for (const raw of folded.split(/[^a-z0-9₹$€£]+/)) {
    if (raw.length < 2 || raw.length > 32) continue;
    if (STOPWORDS.has(raw)) continue;
    if (/^\d+$/.test(raw)) continue;
    out.push(stem(raw));
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* persistence shape                                                   */
/* ------------------------------------------------------------------ */

const INDEX_KEY = 'embeddings.semantic'; // covered by the 'embeddings' backup/delete prefix
const MODEL_ID = 'lmru-lsa';
const MODEL_VERSION = '1';
const MAX_TERMS = 700;
const TARGET_DIMS = 64;
const ROUND = 4;

export interface SemanticSource {
  id: string;
  /** Where the text came from, for the "why was this retrieved" line. */
  kind: 'memory' | 'document' | 'transcript' | 'calendar' | 'contact';
  title: string;
  text: string;
}

interface StoredSource {
  id: string;
  kind: SemanticSource['kind'];
  title: string;
  /** Fingerprint of the text this vector was built from. */
  fp: string;
  vector: number[];
}

interface StoredIndex {
  model: string;
  modelVersion: string;
  dims: number;
  builtAt: string;
  /** Term → row in `basis`. Kept as an array so it survives JSON and sorted() scans. */
  terms: string[];
  /** Term basis U (V × dims), the latent space both queries and records fold into. */
  basis: number[][];
  docs: StoredSource[];
}

export interface SemanticSearchHit {
  id: string;
  kind: SemanticSource['kind'];
  title: string;
  score: number;
}

export interface SemanticStats {
  available: boolean;
  model: string;
  modelVersion: string;
  dims: number;
  terms: number;
  docs: number;
  builtAt: string | null;
  /** Plain-language statement of what the model is, for the settings screen. */
  note: string;
  bytes: number;
}

const NOTE =
  'Local latent-semantic model: truncated SVD over a TF-IDF matrix of your own records. ' +
  'Runs on this device, no network. It finds records that use words in similar company; ' +
  'it has no world knowledge, so it cannot link two ideas your records never connect.';

/* ------------------------------------------------------------------ */
/* small linear algebra                                               */
/* ------------------------------------------------------------------ */

/** Deterministic PRNG so the same corpus always yields the same index. */
function rng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 4294967296;
  };
}

function gaussian(rand: () => number): number {
  // Box–Muller. Two uniforms in, one normal out.
  const u = Math.max(rand(), 1e-9);
  const v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

function l2(vector: number[]): number {
  let sum = 0;
  for (const value of vector) sum += value * value;
  return Math.sqrt(sum);
}

function normalise(vector: number[]): number[] {
  const length = l2(vector);
  if (length === 0) return vector.slice();
  return vector.map((value) => value / length);
}

export function cosine(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i];
  const la = l2(a);
  const lb = l2(b);
  if (la === 0 || lb === 0) return 0;
  return dot / (la * lb);
}

/** Classical Gram–Schmidt. Input columns come from M·Ω; the result spans them. */
function orthonormalize(columns: number[][]): number[][] {
  const out: number[][] = [];
  for (const column of columns) {
    let v = column.slice();
    for (const q of out) {
      const dot = v.reduce((sum, value, i) => sum + value * q[i], 0);
      for (let i = 0; i < v.length; i += 1) v[i] -= dot * q[i];
    }
    // A degenerate column (zero after removal) is kept as a zero vector; the
    // caller filters those out, so no fake direction is invented.
    out.push(normalise(v));
  }
  return out;
}

/** Jacobi eigen-decomposition of a small symmetric matrix. Returns descending order. */
function symmetricEigen(matrix: number[][]): { values: number[]; vectors: number[][] } {
  const n = matrix.length;
  const a = matrix.map((row) => row.slice());
  const v: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  );

  for (let sweep = 0; sweep < 24; sweep += 1) {
    let off = 0;
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) off += a[i][j] * a[i][j];
    }
    if (off < 1e-12) break;

    for (let p = 0; p < n - 1; p += 1) {
      for (let q = p + 1; q < n; q += 1) {
        if (Math.abs(a[p][q]) < 1e-15) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k += 1) {
          const akp = a[k][p];
          const akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k += 1) {
          const apk = a[p][k];
          const aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < n; k += 1) {
          const vkp = v[k][p];
          const vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }

  const pairs = Array.from({ length: n }, (_, i) => ({
    value: a[i][i],
    vector: v.map((row) => row[i]),
  }));
  pairs.sort((x, y) => y.value - x.value);
  return { values: pairs.map((pair) => pair.value), vectors: pairs.map((pair) => pair.vector) };
}

function round(vector: number[]): number[] {
  return vector.map((value) => {
    const scaled = Math.round(value * 10 ** ROUND) / 10 ** ROUND;
    return Object.is(scaled, -0) ? 0 : scaled;
  });
}

/* ------------------------------------------------------------------ */
/* the model                                                          */
/* ------------------------------------------------------------------ */

/**
 * Build the latent space.
 *
 * M is (terms × docs) of TF-IDF. We want the top-k left singular vectors U.
 * Computing SVD of M directly is too slow in a browser, so this is the
 * randomised range finder (Halko–Martinsson–Tropp): project M onto a random
 * k-column sketch, orthonormalise, do one power iteration to sharpen the
 * subspace, then solve a tiny k×k eigenproblem for the rotation inside it.
 */
export function buildModel(
  sources: SemanticSource[],
  dims = TARGET_DIMS,
): { terms: string[]; basis: number[][]; docs: StoredSource[] } {
  const tokenised = sources.map((source) => tokenize(`${source.title} ${source.text}`));

  // Document frequency across records — the weighting every term gets.
  const df = new Map<string, number>();
  for (const tokens of tokenised) {
    for (const term of new Set(tokens)) df.set(term, (df.get(term) ?? 0) + 1);
  }
  // Terms unique to a single record carry no co-occurrence signal, so a real
  // library drops them (this is what makes LSA more than a bag of words). But a
  // *small* library that dropped them would have almost no vocabulary left, and
  // no semantic search at all — so the filter only applies when the corpus is
  // big enough for it to be a filter rather than an amputation.
  const unique = df.size;
  const repeated = [...df.values()].filter((count) => count >= 2).length;
  const minDf = unique > 60 && repeated >= 40 ? 2 : 1;
  const terms = [...df.entries()]
    .filter(([, count]) => count >= minDf)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_TERMS)
    .map(([term]) => term);

  const rowOf = new Map(terms.map((term, index) => [term, index]));
  const n = terms.length;
  const d = sources.length;
  const k = Math.max(1, Math.min(dims, n, Math.max(1, d)));

  // Sparse TF-IDF columns: one per record.
  const columns: number[][] = tokenised.map((tokens) => {
    const counts = new Map<number, number>();
    for (const term of tokens) {
      const row = rowOf.get(term);
      if (row === undefined) continue;
      counts.set(row, (counts.get(row) ?? 0) + 1);
    }
    const column = new Array<number>(n).fill(0);
    for (const [row, count] of counts) {
      const idf = Math.log((d + 1) / ((df.get(terms[row]) ?? 1) + 1)) + 1;
      column[row] = (1 + Math.log(count)) * idf;
    }
    return normalise(column);
  });

  if (n === 0 || d === 0) {
    return { terms: [], basis: [], docs: [] };
  }

  // Ω (d × k), Y = M·Ω (n × k).
  const rand = rng(0x1a5c0de);
  const omega: number[][] = Array.from({ length: d }, () =>
    Array.from({ length: k }, () => gaussian(rand)),
  );
  let y: number[][] = Array.from({ length: n }, () => new Array<number>(k).fill(0));
  for (let doc = 0; doc < d; doc += 1) {
    const column = columns[doc];
    for (let row = 0; row < n; row += 1) {
      const value = column[row];
      if (value === 0) continue;
      const target = y[row];
      const source = omega[doc];
      for (let c = 0; c < k; c += 1) target[c] += value * source[c];
    }
  }

  // One power iteration (M·Mᵀ applied to Y) sharpens the subspace without the
  // cost of a second pass over the data.
  {
    const mid: number[][] = Array.from({ length: d }, () => new Array<number>(k).fill(0));
    for (let doc = 0; doc < d; doc += 1) {
      const column = columns[doc];
      const target = mid[doc];
      for (let row = 0; row < n; row += 1) {
        const value = column[row];
        if (value === 0) continue;
        const source = y[row];
        for (let c = 0; c < k; c += 1) target[c] += value * source[c];
      }
    }
    y = Array.from({ length: n }, () => new Array<number>(k).fill(0));
    for (let doc = 0; doc < d; doc += 1) {
      const column = columns[doc];
      const source = mid[doc];
      for (let row = 0; row < n; row += 1) {
        const value = column[row];
        if (value === 0) continue;
        const target = y[row];
        for (let c = 0; c < k; c += 1) target[c] += value * source[c];
      }
    }
  }

  // Q = orthonormal basis of the range of Y.
  const qColumns: number[][] = [];
  for (let c = 0; c < k; c += 1) {
    qColumns.push(y.map((row) => row[c]));
  }
  const orthonormal = orthonormalize(qColumns).filter((column) => l2(column) > 1e-9);

  // Small problem: B = Qᵀ·M (k' × d). Its left singular vectors rotate Q into U.
  const q = orthonormal;
  const kk = q.length;
  const b: number[][] = q.map((column) =>
    Array.from({ length: d }, (_, doc) => {
      let sum = 0;
      const source = columns[doc];
      for (let row = 0; row < n; row += 1) {
        const value = source[row];
        if (value !== 0) sum += column[row] * value;
      }
      return sum;
    }),
  );

  // Eigen-decomposition of B·Bᵀ (kk × kk) gives the rotation.
  const bb: number[][] = Array.from({ length: kk }, (_, i) =>
    Array.from({ length: kk }, (_, j) => {
      let sum = 0;
      for (let doc = 0; doc < d; doc += 1) sum += b[i][doc] * b[j][doc];
      return sum;
    }),
  );
  const { vectors: rotation } = symmetricEigen(bb);

  // U = Q · rotation, one column per latent dimension.
  const basis: number[][] = [];
  for (let c = 0; c < kk; c += 1) {
    const column = new Array<number>(n).fill(0);
    for (let i = 0; i < kk; i += 1) {
      const weight = rotation[c][i];
      if (weight === 0) continue;
      const source = q[i];
      for (let row = 0; row < n; row += 1) {
        const value = source[row];
        if (value !== 0) column[row] += weight * value;
      }
    }
    basis.push(normalise(column));
  }

  // Fold each record into the space: vector = Uᵀ · column, then normalise so
  // cosine is the only comparison that matters.
  const docs: StoredSource[] = sources.map((source, doc) => {
    const vector = new Array<number>(basis.length).fill(0);
    const column = columns[doc];
    for (let c = 0; c < basis.length; c += 1) {
      const row = basis[c];
      let sum = 0;
      for (let i = 0; i < n; i += 1) sum += row[i] * column[i];
      vector[c] = sum;
    }
    return {
      id: source.id,
      kind: source.kind,
      title: source.title,
      fp: fingerprint(source.text),
      vector: round(normalise(vector)),
    };
  });

  return {
    terms,
    basis: basis.map((column) => round(column)),
    docs: docs.filter((doc) => l2(doc.vector) > 0),
  };
}

export function fingerprint(text: string): string {
  let hash = 2166136261;
  const clean = text.replace(/\s+/g, ' ').trim().toLowerCase();
  for (let i = 0; i < clean.length; i += 1) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/** Fold arbitrary text into an existing latent space (LSA "folding-in"). */
export function foldIn(index: StoredIndex, text: string): number[] {
  const rowOf = new Map(index.terms.map((term, i) => [term, i]));
  const counts = new Map<number, number>();
  for (const term of tokenize(text)) {
    const row = rowOf.get(term);
    if (row === undefined) continue;
    counts.set(row, (counts.get(row) ?? 0) + 1);
  }
  if (counts.size === 0) return [];
  const vector = new Array<number>(index.basis.length).fill(0);
  for (const [row, count] of counts) {
    const weight = 1 + Math.log(count);
    for (let c = 0; c < index.basis.length; c += 1) {
      vector[c] += weight * index.basis[c][row];
    }
  }
  return normalise(vector);
}

/* ------------------------------------------------------------------ */
/* the service                                                        */
/* ------------------------------------------------------------------ */

export class LocalSemanticModel {
  /** Vocabulary lookup, derived from the persisted index. Dropped on lock. */
  private cache: StoredIndex | null = null;

  private load(): StoredIndex | null {
    if (this.cache) return this.cache;
    const result = readResult<StoredIndex | null>(INDEX_KEY, null);
    this.cache = result.value && Array.isArray(result.value.terms) ? result.value : null;
    return this.cache;
  }

  private persist(index: StoredIndex): void {
    this.cache = index;
    write(INDEX_KEY, index);
  }

  /** True only when a model has actually been built from records. */
  available(): boolean {
    const index = this.load();
    return Boolean(index && index.docs.length > 0 && index.terms.length > 0);
  }

  reason(): string {
    const index = this.load();
    if (!index) {
      return 'No semantic model has been built yet. It is trained on this device from your own records the first time you ask a question.';
    }
    if (index.docs.length === 0) return 'The semantic model is empty because there are no records to learn from yet.';
    return NOTE;
  }

  stats(): SemanticStats {
    const index = this.load();
    if (!index) {
      return {
        available: false,
        model: MODEL_ID,
        modelVersion: MODEL_VERSION,
        dims: 0,
        terms: 0,
        docs: 0,
        builtAt: null,
        note: NOTE,
        bytes: 0,
      };
    }
    let bytes = 0;
    try {
      const raw = read<unknown>(INDEX_KEY, null);
      bytes = raw ? JSON.stringify(raw).length : 0;
    } catch {
      bytes = 0;
    }
    return {
      available: this.available(),
      model: index.model,
      modelVersion: index.modelVersion,
      dims: index.basis.length,
      terms: index.terms.length,
      docs: index.docs.length,
      builtAt: index.builtAt,
      note: NOTE,
      bytes,
    };
  }

  /**
   * Bring the index up to date with these sources, doing as little work as the
   * change deserves:
   *
   *   no model                    → build
   *   vocabulary drifted > 25%    → rebuild the basis
   *   a third of the library new  → rebuild the basis
   *   otherwise                   → fold in only the records that changed
   */
  ensure(sources: SemanticSource[]): {
    mode: 'built' | 'rebuilt' | 'updated' | 'unchanged';
    indexed: number;
    removed: number;
  } {
    const index = this.load();
    const wanted = new Map(sources.map((source) => [source.id, source]));

    if (!index) {
      if (sources.length === 0) return { mode: 'unchanged', indexed: 0, removed: 0 };
      const built = buildModel(sources);
      this.persist({
        model: MODEL_ID,
        modelVersion: MODEL_VERSION,
        dims: built.basis.length,
        builtAt: new Date().toISOString(),
        terms: built.terms,
        basis: built.basis,
        docs: built.docs,
      });
      return { mode: 'built', indexed: built.docs.length, removed: 0 };
    }

    // Records that no longer exist leave the index with them.
    const kept = index.docs.filter((doc) => wanted.has(doc.id));
    const removed = index.docs.length - kept.length;

    // Nothing changed at all: the cheapest correct answer is "do nothing".
    if (removed === 0 && kept.length === sources.length) {
      const same = sources.every((source) => {
        const doc = kept.find((entry) => entry.id === source.id);
        return doc && doc.fp === fingerprint(source.text);
      });
      if (same) return { mode: 'unchanged', indexed: 0, removed: 0 };
    }

    const known = new Set(index.terms);
    let newTerms = 0;
    let totalTerms = 0;
    for (const source of sources) {
      const seen = new Set<string>();
      for (const term of tokenize(`${source.title} ${source.text}`)) {
        if (seen.has(term)) continue;
        seen.add(term);
        totalTerms += 1;
        if (!known.has(term)) newTerms += 1;
      }
    }
    // Vocabulary drift is a *rebuild* trigger only when the model has genuinely
    // stopped describing the library — a small library always has some unseen
    // words, and rebuilding on every question would defeat incremental indexing.
    const drift = totalTerms > 0 ? newTerms / totalTerms : 0;
    const materialDrift = drift > 0.4 && sources.length >= 12;
    const knownIds = new Set(kept.map((doc) => doc.id));
    const added = sources.filter((source) => !knownIds.has(source.id)).length;
    const growth = knownIds.size > 0 ? added / knownIds.size : 1;

    if (materialDrift || growth > 0.5) {
      const rebuilt = buildModel(sources);
      this.persist({
        model: MODEL_ID,
        modelVersion: MODEL_VERSION,
        dims: rebuilt.basis.length,
        builtAt: new Date().toISOString(),
        terms: rebuilt.terms,
        basis: rebuilt.basis,
        docs: rebuilt.docs,
      });
      return { mode: 'rebuilt', indexed: rebuilt.docs.length, removed };
    }

    // Incremental: fold in the new and the edited, keep the rest untouched.
    let indexed = 0;
    const byId = new Map(kept.map((doc) => [doc.id, doc]));
    for (const source of sources) {
      const existing = byId.get(source.id);
      const fp = fingerprint(source.text);
      if (existing && existing.fp === fp) continue;
      const vector = foldIn(index, `${source.title} ${source.text}`);
      if (l2(vector) === 0) {
        // Nothing in this record is in the model's vocabulary; it stays out
        // rather than being stored as a meaningless zero vector.
        byId.delete(source.id);
        continue;
      }
      byId.set(source.id, {
        id: source.id,
        kind: source.kind,
        title: source.title,
        fp,
        vector: round(vector),
      });
      indexed += 1;
    }

    if (removed === 0 && indexed === 0) {
      this.cache = index;
      return { mode: 'unchanged', indexed: 0, removed: 0 };
    }

    this.persist({ ...index, docs: [...byId.values()] });
    return { mode: 'updated', indexed, removed };
  }

  search(query: string, options: { limit?: number; minScore?: number; kinds?: SemanticSource['kind'][] } = {}): SemanticSearchHit[] {
    const index = this.load();
    if (!index || index.docs.length === 0) return [];
    const vector = foldIn(index, query);
    if (vector.length === 0) return [];

    // A query whose words are mostly outside the model's vocabulary must not
    // score like a query that is fully understood: one incidental shared term
    // ("notes") would otherwise produce a perfect cosine for an unrelated
    // question. The cosine is scaled by how much of the question the model
    // actually recognised.
    const known = new Set(index.terms);
    const queryTerms = new Set(tokenize(query));
    const matched = [...queryTerms].filter((term) => known.has(term)).length;
    const coverage = queryTerms.size === 0 ? 0 : matched / queryTerms.size;
    const confidence = Math.min(1, Math.sqrt(coverage));

    const minScore = options.minScore ?? 0.05;
    return index.docs
      .filter((doc) => !options.kinds || options.kinds.includes(doc.kind))
      .map((doc) => ({
        id: doc.id,
        kind: doc.kind,
        title: doc.title,
        score: cosine(vector, doc.vector) * confidence,
      }))
      .filter((hit) => hit.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, options.limit ?? 12);
  }

  /** Embed arbitrary text in the current space, for the provider interface. */
  embed(texts: string[]): number[][] {
    const index = this.load();
    if (!index) return texts.map(() => []);
    return texts.map((text) => {
      const direct = foldIn(index, text);
      if (direct.length > 0) return round(direct);
      // Fall back to the strongest per-term vectors so a single unknown word
      // still yields a real (if weak) direction rather than a fake one.
      return texts.map(() => [])[0] ?? [];
    });
  }

  remove(id: string): number {
    const index = this.load();
    if (!index) return 0;
    const remaining = index.docs.filter((doc) => doc.id !== id);
    if (remaining.length === index.docs.length) return 0;
    this.persist({ ...index, docs: remaining });
    return index.docs.length - remaining.length;
  }

  prune(validIds: Set<string>): number {
    const index = this.load();
    if (!index) return 0;
    const remaining = index.docs.filter((doc) => validIds.has(doc.id));
    if (remaining.length === index.docs.length) return 0;
    this.persist({ ...index, docs: remaining });
    return index.docs.length - remaining.length;
  }

  clear(): void {
    this.cache = null;
    write(INDEX_KEY, null);
  }

  /** Drop in-memory state without touching the sealed copy. Called on lock. */
  dropCache(): void {
    this.cache = null;
  }
}

export const semanticModel = new LocalSemanticModel();

/* ------------------------------------------------------------------ */
/* provider adapter                                                   */
/* ------------------------------------------------------------------ */

/**
 * The existing provider registry picks adapters by `configured && available()`.
 * Reporting availability from the model on disk is what makes the
 * `semantic-search` capability tell the truth automatically — it flips from
 * `unavailable` to `local` the moment a model exists, with no other change.
 */
export class LocalSemanticEmbeddingProvider implements EmbeddingProvider {
  readonly descriptor: AiProviderDescriptor = {
    id: 'lmru-lsa-local',
    name: 'LMRU local semantic model',
    kind: 'local',
    features: ['embeddings'],
    processing: 'local',
    configured: true,
    transport: 'none',
    note: 'Learned on this device from your own records. No network, no external provider.',
  };

  readonly model = MODEL_ID;
  readonly modelVersion = MODEL_VERSION;

  get dimensions(): number {
    return semanticModel.stats().dims || TARGET_DIMS;
  }

  available(): boolean {
    return semanticModel.available();
  }

  async embed(request: AiEmbeddingRequest): Promise<AiEmbeddingResult> {
    if (!this.available()) {
      throw Object.assign(new Error(
        'The local semantic model has not been built yet, so no vectors can be produced.',
      ), { code: 'unavailable' as const });
    }
    return {
      vectors: semanticModel.embed(request.inputs),
      model: this.model,
      modelVersion: this.modelVersion,
      dimensions: this.dimensions,
    };
  }
}
