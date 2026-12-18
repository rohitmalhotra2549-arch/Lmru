/**
 * Personal facts — a *controlled* layer.
 *
 * Nothing becomes a fact because the pipeline guessed it. Rules may only propose
 * candidates, every candidate carries the memories that support it, and only the
 * user can turn one into a confirmed fact. Rejections are stored so a rejected
 * statement is never suggested again.
 *
 * Rules (all local, all literal):
 *   • a project named in 2+ memories                → "Working on TrainConnect"
 *   • a sentence where the user states a preference → that sentence, verbatim
 *   • a recurring date phrase (birthday, anniversary)→ an important-date candidate
 *   • a topic that appears in 3+ memories           → a topic candidate
 */

import type { PersonalFactsService } from '../interfaces';
import type { PersonalFact, MemoryIntelligence, Memory } from '../../types';
import { loadEntities, loadFacts, loadRecords, saveFacts } from './store';

const PREFERENCE = /\bI\s+(?:prefer|like|love|hate|don'?t\s+like|do\s+not\s+like|always|never|usually)\b[^.!?\n]{3,110}/gi;

function daysFromNow(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString();
}

export class LocalPersonalFactsService implements PersonalFactsService {
  async list(): Promise<PersonalFact[]> {
    return [...loadFacts()].sort((a, b) => {
      const order = { confirmed: 0, suggested: 1, rejected: 2 } as const;
      return order[a.status] - order[b.status] || b.recordedAt.localeCompare(a.recordedAt);
    });
  }

  /**
   * Recompute rule-based candidates. Confirmed facts are preserved untouched;
   * rejected ones are remembered and never re-suggested.
   */
  async refresh(memories: Memory[]): Promise<{ suggested: number; confirmed: number }> {
    const records = loadRecords();
    const entities = loadEntities();
    const previous = new Map(loadFacts().map((f) => [f.id, f]));
    const now = new Date().toISOString();
    const byId = new Map<string, PersonalFact>();

    const keep = (fact: PersonalFact) => {
      const existing = previous.get(fact.id);
      if (existing?.status === 'rejected') {
        byId.set(fact.id, existing);
        return;
      }
      if (existing?.status === 'confirmed') {
        byId.set(fact.id, { ...fact, ...existing, memoryIds: fact.memoryIds });
        return;
      }
      byId.set(fact.id, existing ? { ...fact, recordedAt: existing.recordedAt } : fact);
    };

    /* ---------- projects referenced more than once ---------- */
    for (const entity of entities) {
      if (entity.type !== 'project' && entity.type !== 'product') continue;
      if (entity.memoryIds.length < 2) continue;
      const statement =
        entity.type === 'project' ? `Working on ${entity.name}` : `Uses ${entity.name}`;
      keep({
        id: `fact_project_${entity.key.replace(/\s+/g, '-')}`,
        kind: entity.type === 'project' ? 'project' : 'fact',
        statement,
        subject: entity.name,
        entityId: entity.id,
        memoryIds: entity.memoryIds,
        confidence: Math.min(85, 55 + entity.memoryIds.length * 8),
        status: 'suggested',
        origin: 'rule-based',
        recordedAt: now,
        reviewAt: daysFromNow(90),
      });
    }

    /* ---------- explicit preferences ---------- */
    for (const memory of memories) {
      const record: MemoryIntelligence | undefined = records[memory.id];
      if (!record?.readable) continue;
      const text = `${memory.title}. ${memory.content}`;
      for (const match of text.matchAll(PREFERENCE)) {
        const statement = match[0].replace(/\s+/g, ' ').trim().slice(0, 120);
        if (statement.length < 12) continue;
        const id = `fact_pref_${memory.id}_${hash(statement)}`;
        keep({
          id,
          kind: 'preference',
          statement,
          subject: statement,
          memoryIds: [memory.id],
          confidence: 72,
          status: 'suggested',
          origin: 'rule-based',
          recordedAt: now,
          reviewAt: daysFromNow(180),
        });
      }
    }

    /* ---------- recurring dates ---------- */
    for (const record of Object.values(records)) {
      for (const date of record.dates) {
        if (date.kind !== 'recurring') continue;
        keep({
          id: `fact_date_${record.memoryId}_${date.iso}`,
          kind: 'important-date',
          statement: `${date.label} — repeats every year`,
          subject: date.label,
          memoryIds: [record.memoryId],
          confidence: 70,
          status: 'suggested',
          origin: 'rule-based',
          recordedAt: now,
          reviewAt: daysFromNow(365),
        });
      }
    }

    /* ---------- topics that keep coming back ---------- */
    for (const entity of entities) {
      if (entity.type !== 'topic') continue;
      if (entity.memoryIds.length < 3) continue;
      keep({
        id: `fact_topic_${entity.key.replace(/\s+/g, '-')}`,
        kind: 'topic',
        statement: `“${entity.name}” comes up in ${entity.memoryIds.length} memories`,
        subject: entity.name,
        entityId: entity.id,
        memoryIds: entity.memoryIds,
        confidence: Math.min(72, 40 + entity.memoryIds.length * 5),
        status: 'suggested',
        origin: 'rule-based',
        recordedAt: now,
        reviewAt: daysFromNow(120),
      });
    }

    // A fact whose supporting memories are gone is no longer supported.
    const alive = new Set(memories.map((m) => m.id));
    const facts = [...byId.values()]
      .map((fact) => ({ ...fact, memoryIds: fact.memoryIds.filter((id) => alive.has(id)) }))
      .filter((fact) => fact.memoryIds.length > 0 || fact.origin === 'user' || fact.status !== 'suggested');

    saveFacts(facts);
    return {
      suggested: facts.filter((f) => f.status === 'suggested').length,
      confirmed: facts.filter((f) => f.status === 'confirmed').length,
    };
  }

  async confirm(id: string): Promise<PersonalFact | null> {
    return this.setStatus(id, 'confirmed');
  }

  async reject(id: string): Promise<PersonalFact | null> {
    return this.setStatus(id, 'rejected');
  }

  private async setStatus(id: string, status: PersonalFact['status']): Promise<PersonalFact | null> {
    const facts = loadFacts();
    const fact = facts.find((f) => f.id === id);
    if (!fact) return null;
    fact.status = status;
    fact.origin = status === 'confirmed' ? 'user' : fact.origin;
    fact.recordedAt = fact.recordedAt || new Date().toISOString();
    saveFacts(facts);
    return fact;
  }

  async update(id: string, patch: { statement?: string; reviewAt?: string }): Promise<PersonalFact | null> {
    const facts = loadFacts();
    const fact = facts.find((f) => f.id === id);
    if (!fact) return null;
    if (patch.statement !== undefined) {
      const statement = patch.statement.trim();
      if (statement.length < 3) return fact;
      fact.statement = statement.slice(0, 200);
      fact.origin = 'user';
    }
    if (patch.reviewAt) fact.reviewAt = patch.reviewAt;
    saveFacts(facts);
    return fact;
  }

  async remove(id: string): Promise<void> {
    saveFacts(loadFacts().filter((f) => f.id !== id));
  }

  /** A user-written fact, with no supporting memory — allowed and clearly marked. */
  async add(input: { statement: string; kind?: PersonalFact['kind']; memoryIds?: string[] }): Promise<PersonalFact> {
    const statement = input.statement.trim();
    const fact: PersonalFact = {
      id: `fact_user_${Date.now().toString(36)}_${hash(statement)}`,
      kind: input.kind ?? 'fact',
      statement: statement.slice(0, 200),
      subject: statement.slice(0, 80),
      memoryIds: input.memoryIds ?? [],
      confidence: 100,
      status: 'confirmed',
      origin: 'user',
      recordedAt: new Date().toISOString(),
    };
    saveFacts([...loadFacts(), fact]);
    return fact;
  }

  /** Drop facts whose only support was a deleted memory. */
  async forgetMemory(memoryId: string): Promise<void> {
    const facts = loadFacts();
    const next = facts
      .map((fact) =>
        fact.memoryIds.includes(memoryId)
          ? { ...fact, memoryIds: fact.memoryIds.filter((id) => id !== memoryId) }
          : fact,
      )
      .filter((fact) => fact.memoryIds.length > 0 || fact.origin === 'user' || fact.status !== 'suggested');
    saveFacts(next);
  }
}

function hash(text: string): string {
  let value = 0;
  for (let i = 0; i < text.length; i += 1) value = (value * 31 + text.charCodeAt(i)) | 0;
  return (value >>> 0).toString(36);
}
