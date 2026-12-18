/**
 * Read-only access to the derived intelligence tables.
 *
 * The answer engine never writes here — it only reads what the pipeline, the
 * relationship engine and the user's own confirmations produced.
 */

import type { Entity, MemoryIntelligence, PersonalFact, Relationship } from '../../types';
import {
  loadEntities,
  loadFacts,
  loadRecords,
  loadRelationships,
} from '../intelligence/store';

export interface LocalFacilities {
  records: Record<string, MemoryIntelligence>;
  entities: Entity[];
  facts: PersonalFact[];
  relationships: Relationship[];
}

export function loadFacilities(): LocalFacilities {
  return {
    records: loadRecords(),
    entities: loadEntities(),
    facts: loadFacts(),
    relationships: loadRelationships(),
  };
}
