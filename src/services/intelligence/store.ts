/**
 * Persistence for the intelligence layer.
 *
 * IMPORTANT: this is NOT a second memory store. Memories stay exactly where they
 * were, in `lmru.local.memories`, owned by `MemoryService`. Everything here is
 * *derived* data keyed by memory id, and it can be rebuilt from the memories at
 * any time (`reconcile()` does exactly that).
 */

import type { Entity, MemoryIntelligence, PersonalFact, Relationship } from '../../types';
import { read, write } from '../local/storage';

const RECORDS_KEY = 'intelligence.records';
const ENTITIES_KEY = 'intelligence.entities';
const RELATIONSHIPS_KEY = 'intelligence.relationships';
const FACTS_KEY = 'intelligence.facts';
const META_KEY = 'intelligence.meta';

export interface IntelligenceMeta {
  lastProcessedAt?: string;
  lastRebuildAt?: string;
  version: number;
}

export const PIPELINE_VERSION = 1;

export function loadRecords(): Record<string, MemoryIntelligence> {
  const raw = read<Record<string, MemoryIntelligence>>(RECORDS_KEY, {});
  return raw && typeof raw === 'object' ? raw : {};
}

export function saveRecords(records: Record<string, MemoryIntelligence>): void {
  write(RECORDS_KEY, records);
}

export function loadEntities(): Entity[] {
  const raw = read<Entity[]>(ENTITIES_KEY, []);
  return Array.isArray(raw) ? raw : [];
}

export function saveEntities(entities: Entity[]): void {
  write(ENTITIES_KEY, entities);
}

export function loadRelationships(): Relationship[] {
  const raw = read<Relationship[]>(RELATIONSHIPS_KEY, []);
  return Array.isArray(raw) ? raw : [];
}

export function saveRelationships(relationships: Relationship[]): void {
  write(RELATIONSHIPS_KEY, relationships);
}

export function loadFacts(): PersonalFact[] {
  const raw = read<PersonalFact[]>(FACTS_KEY, []);
  return Array.isArray(raw) ? raw : [];
}

export function saveFacts(facts: PersonalFact[]): void {
  write(FACTS_KEY, facts);
}

export function loadMeta(): IntelligenceMeta {
  const raw = read<Partial<IntelligenceMeta>>(META_KEY, {});
  return { ...raw, version: PIPELINE_VERSION };
}

export function saveMeta(meta: Partial<IntelligenceMeta>): void {
  write(META_KEY, { ...loadMeta(), ...meta });
}

/** Drop everything the pipeline derived. Used before a full local wipe. */
export function clearIntelligence(): void {
  saveRecords({});
  saveEntities([]);
  saveRelationships([]);
  saveFacts([]);
  saveMeta({ lastProcessedAt: undefined, lastRebuildAt: undefined });
}
