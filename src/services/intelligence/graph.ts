/**
 * Knowledge graph — a projection of the intelligence records, never a new source
 * of truth.
 *
 * Nodes are memories and entities that genuinely exist; edges are either
 * "this memory mentions that entity" (direct evidence) or a scored relationship
 * between two memories. If nothing has been processed the graph is empty and the
 * screen shows an empty state — no placeholder nodes, ever.
 */

import type { KnowledgeGraphService, MemoryService } from '../interfaces';
import type { Entity, EntityType, GraphData, GraphEdge, GraphNode, Relationship } from '../../types';
import { loadEntities, loadRecords, loadRelationships } from './store';

export const ENTITY_TYPE_LABEL: Record<EntityType, string> = {
  person: 'Person',
  organisation: 'Organisation',
  brand: 'Brand',
  place: 'Place',
  product: 'Product',
  project: 'Project',
  event: 'Event',
  date: 'Date',
  topic: 'Topic',
};

/** Rendering caps — a 1,000-memory library must not freeze the phone. */
const MAX_MEMORY_NODES = 60;
const MAX_ENTITY_NODES = 140;

export class LocalKnowledgeGraphService implements KnowledgeGraphService {
  private deps: { memories: MemoryService };

  constructor(deps: { memories: MemoryService }) {
    this.deps = deps;
  }

  /** Full graph for the current local data. */
  async build(): Promise<GraphData> {
    const allMemoryRows = await this.deps.memories.list();
    const titles = new Map(allMemoryRows.map((m) => [m.id, m.title]));
    const recordsById = loadRecords();
    const allRecords = Object.values(recordsById).filter(
      (r) => r.readable || r.entities.length > 0,
    );
    // Most-connected first, then most recent: the cap drops the least
    // informative nodes, and the screen reports how many were left out.
    const records = [...allRecords]
      .sort((a, b) => {
        const byEntities = b.entities.length - a.entities.length;
        if (byEntities !== 0) return byEntities;
        return b.memoryId.localeCompare(a.memoryId);
      })
      .slice(0, MAX_MEMORY_NODES);
    const entities = loadEntities();
    const relationships = loadRelationships().filter((r) => r.method !== 'user-rejected');
    const memoryIds = new Set(records.map((m) => m.memoryId));

    const nodes: GraphNode[] = records.map((record) => ({
      id: record.memoryId,
      kind: 'memory',
      label: titles.get(record.memoryId) ?? 'Memory',
      detail: `${record.category} · ${record.entities.length} entities`,
      memoryId: record.memoryId,
      weight: 1 + Math.min(3, record.entities.length / 3),
    }));

    const edges: GraphEdge[] = [];

    /* memory → entity mentions (direct evidence from the memory's own text) */
    const entitiesWithLiveMemories = entities
      .map((entity) => ({ entity, live: entity.memoryIds.filter((id) => memoryIds.has(id)) }))
      .filter((row) => row.live.length > 0)
      .sort((a, b) => b.live.length - a.live.length);
    const shownEntities = entitiesWithLiveMemories.slice(0, MAX_ENTITY_NODES);

    for (const { entity, live } of shownEntities) {
      nodes.push({
        id: entity.id,
        kind: entity.type,
        label: entity.name,
        detail: `${ENTITY_TYPE_LABEL[entity.type]} · ${live.length} memor${live.length === 1 ? 'y' : 'ies'}`,
        entityId: entity.id,
        weight: 1 + Math.min(4, live.length),
      });
      for (const memoryId of live) {
        const mention = recordsById[memoryId]?.entities.find((e) => e.entityId === entity.id);
        edges.push({
          id: `edge_${memoryId}_${entity.id}`,
          from: memoryId,
          to: entity.id,
          label: 'mentions',
          evidence: [mention ? `“${mention.evidence}”` : entity.name],
          score: mention?.confidence ?? entity.confidence,
          method: 'extracted',
          entityId: entity.id,
        });
      }
    }

    /* memory ↔ memory relationships (only when both ends are live nodes) */
    for (const relationship of relationships) {
      if (!memoryIds.has(relationship.a) || !memoryIds.has(relationship.b)) continue;
      edges.push(edgeFromRelationship(relationship));
    }

    const truncated =
      allRecords.length > records.length || entitiesWithLiveMemories.length > shownEntities.length
        ? {
            memoriesShown: records.length,
            memoriesTotal: allRecords.length,
            entitiesShown: shownEntities.length,
            entitiesTotal: entitiesWithLiveMemories.length,
          }
        : undefined;

    return { nodes, edges, truncated };
  }

  /** Graph filtered to the entity types the user has switched on. */
  async filtered(types: ('memory' | EntityType)[]): Promise<GraphData> {
    const graph = await this.build();
    const allowed = new Set(types);
    const keepNode = (node: GraphNode) => allowed.has(node.kind);
    const nodes = graph.nodes.filter(keepNode);
    const nodeIds = new Set(nodes.map((n) => n.id));
    const edges = graph.edges.filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to));
    return { nodes, edges };
  }

  /** Why two nodes are connected, in the words the evidence supports. */
  async explain(fromId: string, toId: string): Promise<{ label: string; evidence: string[]; score: number } | null> {
    const graph = await this.build();
    const edge = graph.edges.find(
      (e) => (e.from === fromId && e.to === toId) || (e.from === toId && e.to === fromId),
    );
    if (!edge) return null;
    return { label: edge.label, evidence: edge.evidence, score: edge.score };
  }

  async entities(): Promise<Entity[]> {
    return loadEntities();
  }
}

function edgeFromRelationship(relationship: Relationship): GraphEdge {
  const label =
    relationship.type === 'shared-person'
      ? 'same person'
      : relationship.type === 'shared-project'
        ? 'same project'
        : relationship.type === 'shared-place'
          ? 'same place'
          : relationship.type === 'shared-event'
            ? 'same event'
            : relationship.type === 'shared-organisation'
              ? 'same organisation'
              : relationship.type === 'shared-topic'
                ? 'shared topic'
                : relationship.type === 'same-date'
                  ? 'same date'
                  : relationship.type === 'shared-tag'
                    ? 'shared tag'
                    : relationship.type === 'similar-text'
                      ? 'similar wording'
                      : 'same source';

  return {
    id: `edge_${relationship.id}`,
    from: relationship.a,
    to: relationship.b,
    label,
    evidence: relationship.evidence,
    score: relationship.score,
    method: relationship.method,
    relationshipId: relationship.id,
  };
}
