/**
 * Stage 8: relationship detection & scoring.
 *
 * Two memories are only connected by evidence that exists in their own text:
 *
 *   extracted  — both name the same person / project / place / event / organisation
 *   inferred   — weaker signals: shared tags, similar wording, the same date, the
 *                same import source
 *
 * Scores start at the strength of the signal, so a "shared topic" connection can
 * never look as certain as "both mention Rahul". Anything below 50 is presented
 * as a *suggestion* the user can reject, and rejections are stored so the same
 * pair is never offered again.
 */

import type { RelationshipEngine } from '../interfaces';
import type {
  Memory,
  MemoryIntelligence,
  Relationship,
  RelationshipMethod,
  RelationshipType,
} from '../../types';
import { loadRecords, loadRelationships, saveRelationships, saveMeta } from './store';

const MIN_SCORE = 32;
const MAX_RELATIONSHIPS = 300;

const TYPE_LABEL: Record<RelationshipType, string> = {
  'shared-person': 'Same person',
  'shared-project': 'Same project',
  'shared-place': 'Same place',
  'shared-event': 'Same event',
  'shared-organisation': 'Same organisation',
  'shared-topic': 'Shared topic',
  'same-date': 'Same date',
  'shared-tag': 'Shared tag',
  'similar-text': 'Similar wording',
  'same-source': 'Same source',
};

export function relationshipLabel(type: RelationshipType): string {
  return TYPE_LABEL[type];
}

/** Deterministic id so one pair can only ever have one row per type. */
export function relationshipId(aId: string, bId: string, type: RelationshipType): string {
  const [x, y] = [aId, bId].sort();
  return `rel_${x}_${y}_${type}`;
}

interface Candidate {
  a: string;
  b: string;
  type: RelationshipType;
  score: number;
  evidence: string[];
  method: RelationshipMethod;
}

const TOKEN_STOP = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'to', 'of', 'in', 'on', 'at', 'for',
  'with', 'from', 'is', 'was', 'were', 'are', 'be', 'been', 'it', 'this', 'that',
  'my', 'i', 'we', 'you', 'they', 'he', 'she', 'as', 'by', 'about', 'after',
  'before', 'will', 'would', 'can', 'could', 'should', 'have', 'has', 'had',
]);

function tokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 3 && !TOKEN_STOP.has(w)),
  );
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const token of a) if (b.has(token)) shared += 1;
  return shared / (a.size + b.size - shared);
}

const MAX_CANDIDATE_PAIRS = 12_000;

export class LocalRelationshipEngine implements RelationshipEngine {
  /** Recompute the suggestion table from the current intelligence records. */
  async rebuild(): Promise<{ total: number; suggestions: number; confirmed: number }> {
    const records = loadRecords();
    const existing = loadRelationships();
    const locked = new Map(existing.map((r) => [r.id, r]));
    const now = new Date().toISOString();

    const ids = Object.keys(records).filter((id) => records[id].readable);
    const candidates: Candidate[] = [];

    // Only records that share a hard signal (person, project, place, event,
    // organisation, date or topic) can produce a connection, so build an
    // index of those signals first and compare just the pairs it implies.
    // The old version compared every pair with every other pair, which is
    // O(n²) — fine for a demo library, unusable at a thousand memories.
    for (const [aId, bId] of this.candidatePairs(records, ids)) {
      candidates.push(...this.compare(records[aId], records[bId]));
    }

    // Keep the strongest per pair-type, drop weak noise, cap the table.
    const byId = new Map<string, Relationship>();
    for (const candidate of candidates.sort((x, y) => y.score - x.score)) {
      if (candidate.score < MIN_SCORE) continue;
      const id = relationshipId(candidate.a, candidate.b, candidate.type);
      if (byId.has(id)) continue;
      const lockedRow = locked.get(id);
      if (lockedRow?.method === 'user-rejected') {
        byId.set(id, lockedRow);
        continue;
      }
      byId.set(id, {
        id,
        a: candidate.a < candidate.b ? candidate.a : candidate.b,
        b: candidate.a < candidate.b ? candidate.b : candidate.a,
        type: candidate.type,
        score: candidate.score,
        evidence: candidate.evidence,
        method: lockedRow?.method === 'user-confirmed' ? 'user-confirmed' : candidate.method,
        createdAt: lockedRow?.createdAt ?? now,
        updatedAt: now,
      });
    }

    // A rejected pair is remembered even if the signal vanished this round.
    for (const row of existing) {
      if (row.method === 'user-rejected' || row.method === 'user-confirmed') {
        const stillThere = byId.has(row.id);
        const bothExist = Boolean(records[row.a] && records[row.b]);
        if (!stillThere && bothExist) byId.set(row.id, row);
      }
    }

    const all = [...byId.values()]
      .sort((x, y) => y.score - x.score)
      .slice(0, MAX_RELATIONSHIPS);
    saveRelationships(all);
    saveMeta({ lastRebuildAt: now });

    return {
      total: all.length,
      suggestions: all.filter((r) => r.method === 'inferred' || r.method === 'extracted').length,
      confirmed: all.filter((r) => r.method === 'user-confirmed').length,
    };
  }

  /**
   * Pairs of readable records that share at least one extracted signal.
   * Linear in the number of signals, with a hard cap on the pair count so a
   * very large library degrades gracefully instead of freezing the tab.
   */
  private candidatePairs(
    records: Record<string, MemoryIntelligence>,
    ids: string[],
  ): Array<[string, string]> {
    const index = new Map<string, string[]>();
    const add = (key: string, id: string) => {
      const list = index.get(key);
      if (list) list.push(id);
      else index.set(key, [id]);
    };

    for (const id of ids) {
      const record = records[id];
      for (const entity of record.entities) {
        // Topics are the weakest signal and every record has a few, so they
        // are deliberately left out of the candidate index.
        if (entity.type === 'topic') continue;
        add(`e:${entity.type}:${entity.entityId}`, id);
      }
      for (const date of record.dates) add(`d:${date.iso}`, id);
    }

    const pairs = new Set<string>();
    const out: Array<[string, string]> = [];
    for (const list of index.values()) {
      if (list.length < 2) continue;
      // A signal shared by hundreds of records is not discriminating; only
      // walk its most recent members.
      const members = list.length > 40 ? list.slice(-40) : list;
      for (let i = 0; i < members.length; i += 1) {
        for (let j = i + 1; j < members.length; j += 1) {
          const a = members[i] < members[j] ? members[i] : members[j];
          const b = members[i] < members[j] ? members[j] : members[i];
          const key = `${a}|${b}`;
          if (pairs.has(key)) continue;
          pairs.add(key);
          out.push([a, b]);
          if (out.length >= MAX_CANDIDATE_PAIRS) return out;
        }
      }
    }
    return out;
  }

  /** Compare two records and return every supported connection between them. */
  private compare(a: MemoryIntelligence, b: MemoryIntelligence): Candidate[] {
    const out: Candidate[] = [];

    const aNamed = a.entities.filter((e) => e.type !== 'topic');
    const bNamed = b.entities.filter((e) => e.type !== 'topic');
    const shared = (type: string) =>
      aNamed
        .filter((x) => x.type === type)
        .filter((x) => bNamed.some((y) => y.type === type && y.entityId === x.entityId));

    const person = shared('person');
    if (person.length > 0) {
      out.push({
        a: a.memoryId,
        b: b.memoryId,
        type: 'shared-person',
        score: Math.min(94, 78 + person.length * 4),
        evidence: person.map((p) => `Both mention ${p.name}`),
        method: 'extracted',
      });
    }

    const project = [...shared('project'), ...shared('product')];
    if (project.length > 0) {
      out.push({
        a: a.memoryId,
        b: b.memoryId,
        type: 'shared-project',
        score: Math.min(94, 76 + project.length * 4),
        evidence: project.map((p) => `Both mention ${p.name}`),
        method: 'extracted',
      });
    }

    const place = shared('place');
    if (place.length > 0) {
      out.push({
        a: a.memoryId,
        b: b.memoryId,
        type: 'shared-place',
        score: Math.min(82, 62 + place.length * 4),
        evidence: place.map((p) => `Both mention ${p.name}`),
        method: 'extracted',
      });
    }

    const event = shared('event');
    if (event.length > 0) {
      out.push({
        a: a.memoryId,
        b: b.memoryId,
        type: 'shared-event',
        score: Math.min(80, 58 + event.length * 4),
        evidence: event.map((e) => `Both mention ${e.name}`),
        method: 'extracted',
      });
    }

    const org = [...shared('organisation'), ...shared('brand')];
    if (org.length > 0) {
      out.push({
        a: a.memoryId,
        b: b.memoryId,
        type: 'shared-organisation',
        score: Math.min(78, 58 + org.length * 4),
        evidence: org.map((o) => `Both mention ${o.name}`),
        method: 'extracted',
      });
    }

    const dateA = new Set(a.dates.map((d) => d.iso));
    const sameDates = b.dates.filter((d) => dateA.has(d.iso));
    if (sameDates.length > 0) {
      out.push({
        a: a.memoryId,
        b: b.memoryId,
        type: 'same-date',
        score: Math.min(68, 52 + sameDates.length * 5),
        evidence: sameDates.map((d) => `Both refer to ${d.label}`),
        method: 'inferred',
      });
    }

    const topicA = new Set(a.entities.filter((e) => e.type === 'topic').map((e) => e.entityId));
    const sharedTopics = b.entities.filter((e) => e.type === 'topic' && topicA.has(e.entityId));
    if (sharedTopics.length > 0) {
      out.push({
        a: a.memoryId,
        b: b.memoryId,
        type: 'shared-topic',
        score: Math.min(58, 34 + sharedTopics.length * 6),
        evidence: sharedTopics.map((t) => `Shared topic “${t.name}”`),
        method: 'inferred',
      });
    }

    return out;
  }

  /** Add tag/source/similarity signals — needs the full memory records. */
  async rebuildWithMemories(
    memories: Memory[],
  ): Promise<{ total: number; suggestions: number; confirmed: number }> {
    const base = await this.rebuild();
    const records = loadRecords();
    const existing = loadRelationships();
    const byId = new Map(existing.map((r) => [r.id, r]));
    const now = new Date().toISOString();
    const byMemory = new Map(memories.map((m) => [m.id, m]));
    const ids = Object.keys(records).filter((id) => byMemory.has(id) && records[id].readable);

    // Bucket the tag, source and text signals once, then only compare the
    // pairs those buckets imply. This keeps the cost linear-ish at scale.
    const tokenById = new Map<string, Set<string>>();
    const byTag = new Map<string, string[]>();
    const bySource = new Map<string, string[]>();
    const byToken = new Map<string, string[]>();

    for (const id of ids) {
      const memory = byMemory.get(id)!;
      const text = tokens(`${memory.title} ${memory.content}`);
      tokenById.set(id, text);
      for (const raw of memory.tags) {
        const tag = raw.trim().toLowerCase();
        if (!tag) continue;
        byTag.set(tag, [...(byTag.get(tag) ?? []), id]);
      }
      if (memory.sourceId) {
        bySource.set(memory.sourceId, [...(bySource.get(memory.sourceId) ?? []), id]);
      }
      for (const token of text) {
        byToken.set(token, [...(byToken.get(token) ?? []), id]);
      }
    }

    const pairs = new Set<string>();
    const pairList: Array<[string, string]> = [];
    const addPair = (a: string, b: string) => {
      const key = a < b ? `${a}|${b}` : `${b}|${a}`;
      if (pairs.has(key)) return;
      pairs.add(key);
      pairList.push(a < b ? [a, b] : [b, a]);
    };

    for (const list of byTag.values()) {
      const members = list.length > 30 ? list.slice(0, 30) : list;
      for (let i = 0; i < members.length; i += 1) {
        for (let j = i + 1; j < members.length; j += 1) addPair(members[i], members[j]);
      }
    }
    for (const list of bySource.values()) {
      const members = list.length > 40 ? list.slice(0, 40) : list;
      for (let i = 0; i < members.length; i += 1) {
        for (let j = i + 1; j < members.length; j += 1) addPair(members[i], members[j]);
      }
    }
    // Similar text: only pairs that share at least three significant words
    // are worth scoring, and each memory contributes at most 6 candidates.
    for (const id of ids) {
      const counts = new Map<string, number>();
      for (const token of tokenById.get(id) ?? []) {
        for (const other of byToken.get(token) ?? []) {
          if (other === id) continue;
          counts.set(other, (counts.get(other) ?? 0) + 1);
        }
      }
      const top = [...counts.entries()]
        .filter(([, shared]) => shared >= 3)
        .sort((x, y) => y[1] - x[1])
        .slice(0, 6);
      for (const [other] of top) addPair(id, other);
      if (pairList.length >= MAX_CANDIDATE_PAIRS) break;
    }

    for (const [aId, bId] of pairList) {
      {
        const a = byMemory.get(aId)!;
        const b = byMemory.get(bId)!;

        const sharedTags = a.tags.filter((t) => b.tags.some((x) => x.toLowerCase() === t.toLowerCase()));
        if (sharedTags.length > 0) {
          const id = relationshipId(a.id, b.id, 'shared-tag');
          if (!byId.has(id)) {
            byId.set(id, {
              id,
              a: a.id < b.id ? a.id : b.id,
              b: a.id < b.id ? b.id : a.id,
              type: 'shared-tag',
              score: Math.min(58, 38 + sharedTags.length * 5),
              evidence: [`Shared tag${sharedTags.length > 1 ? 's' : ''}: ${sharedTags.join(', ')}`],
              method: 'inferred',
              createdAt: now,
              updatedAt: now,
            });
          }
        }

        // Same connected source: two files imported from the same place are
        // related by provenance alone. This is a real signal, so it is emitted
        // (it used to be declared in the type list and never produced).
        if (a.sourceId && b.sourceId && a.sourceId === b.sourceId) {
          const id = relationshipId(a.id, b.id, 'same-source');
          if (!byId.has(id)) {
            byId.set(id, {
              id,
              a: a.id < b.id ? a.id : b.id,
              b: a.id < b.id ? b.id : a.id,
              type: 'same-source',
              score: 46,
              evidence: [`Both imported from ${a.sourceLabel ?? a.sourceId}`],
              method: 'inferred',
              createdAt: now,
              updatedAt: now,
            });
          }
        }

        const similarity = jaccard(tokenById.get(a.id)!, tokenById.get(b.id)!);
        if (similarity >= 0.32) {
          const id = relationshipId(a.id, b.id, 'similar-text');
          if (!byId.has(id)) {
            byId.set(id, {
              id,
              a: a.id < b.id ? a.id : b.id,
              b: a.id < b.id ? b.id : a.id,
              type: 'similar-text',
              score: Math.min(62, Math.round(30 + similarity * 45)),
              evidence: [`${Math.round(similarity * 100)}% of significant words overlap`],
              method: 'inferred',
              createdAt: now,
              updatedAt: now,
            });
          }
        }
      }
    }

    const all = [...byId.values()]
      .sort((x, y) => y.score - x.score)
      .slice(0, MAX_RELATIONSHIPS);
    saveRelationships(all);
    return {
      total: all.length,
      suggestions: all.filter((r) => r.method !== 'user-confirmed').length,
      confirmed: base.confirmed,
    };
  }

  async list(): Promise<Relationship[]> {
    return loadRelationships();
  }

  async forMemory(memoryId: string): Promise<Relationship[]> {
    return loadRelationships().filter(
      (r) => (r.a === memoryId || r.b === memoryId) && r.method !== 'user-rejected',
    );
  }

  async confirm(id: string): Promise<Relationship | null> {
    const all = loadRelationships();
    const row = all.find((r) => r.id === id);
    if (!row) return null;
    row.method = 'user-confirmed';
    row.updatedAt = new Date().toISOString();
    saveRelationships(all);
    return row;
  }

  async reject(id: string): Promise<Relationship | null> {
    const all = loadRelationships();
    const row = all.find((r) => r.id === id);
    if (!row) return null;
    row.method = 'user-rejected';
    row.updatedAt = new Date().toISOString();
    saveRelationships(all);
    return row;
  }

  async remove(id: string): Promise<void> {
    saveRelationships(loadRelationships().filter((r) => r.id !== id));
  }

  /** Drop every relationship that mentions a memory (called on delete). */
  async forget(memoryId: string): Promise<number> {
    const all = loadRelationships();
    const next = all.filter((r) => r.a !== memoryId && r.b !== memoryId);
    saveRelationships(next);
    return all.length - next.length;
  }
}
