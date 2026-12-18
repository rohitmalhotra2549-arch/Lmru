/**
 * Intelligence analytics — every number is a count of stored records.
 *
 * There is no "AI confidence" theatre here: `indexed` is the number of memories
 * that have a pipeline record, `pending` is work the queue can prove exists,
 * `people` counts person entities that are actually attached to memories, and so
 * on. When the user has no memories, everything is zero.
 */

import type { IntelligenceAnalyticsService, MemoryService } from '../interfaces';
import type { Entity, EntityType, IntelligenceSummary, MemoryIntelligence } from '../../types';
import { loadEntities, loadMeta, loadRecords, loadRelationships } from './store';
import { loadFacts } from './store';

export class LocalIntelligenceAnalyticsService implements IntelligenceAnalyticsService {
  private deps: { memories: MemoryService };

  constructor(deps: { memories: MemoryService }) {
    this.deps = deps;
  }

  async summary(now = new Date()): Promise<IntelligenceSummary> {
    const memories = await this.deps.memories.list();
    const records = loadRecords();
    const entities = loadEntities();
    const relationships = loadRelationships();
    const facts = loadFacts();

    const rows = Object.values(records).filter((r) => memories.some((m) => m.id === r.memoryId));
    const countType = (type: EntityType) =>
      entities.filter((e) => e.type === type && e.memoryIds.length > 0).length;

    const today = now.toISOString().slice(0, 10);
    const allDates = rows.flatMap((r) => r.dates);
    const upcoming = allDates
      .filter((d) => d.iso >= today)
      .filter((d) => new Date(`${d.iso}T00:00:00`).getTime() - now.getTime() < 400 * 86_400_000);

    const pending = memories.filter((m) => {
      const record: MemoryIntelligence | undefined = records[m.id];
      return !record || record.status === 'pending' || record.status === 'processing';
    }).length;

    return {
      indexed: rows.length,
      completed: rows.filter((r) => r.status === 'done' || r.status === 'partial').length,
      pending,
      failed: rows.filter((r) => r.status === 'failed').length,
      unsupported: rows.filter((r) => r.status === 'unsupported').length,
      people: countType('person'),
      projects: countType('project') + countType('product'),
      places: countType('place'),
      events: countType('event'),
      topics: countType('topic'),
      datesFound: allDates.length,
      upcomingDates: upcoming.length,
      suggestedConnections: relationships.filter(
        (r) => (r.method === 'inferred' || r.method === 'extracted') && r.score >= 50,
      ).length,
      confirmedConnections: relationships.filter((r) => r.method === 'user-confirmed').length,
      factsSuggested: facts.filter((f) => f.status === 'suggested').length,
      factsConfirmed: facts.filter((f) => f.status === 'confirmed').length,
      lastProcessedAt: loadMeta().lastProcessedAt,
    };
  }

  /** Entities ranked by how many memories mention them. */
  async topEntities(limit = 8): Promise<Entity[]> {
    const entities = loadEntities().filter((e) => e.memoryIds.length > 0);
    return [...entities]
      .sort((a, b) => {
        const weight = (e: Entity) => (e.type === 'topic' ? 0.5 : 1) * e.memoryIds.length;
        return weight(b) - weight(a) || a.name.localeCompare(b.name);
      })
      .slice(0, limit);
  }

  /** Dates the pipeline found that are still ahead of the user. */
  async upcomingDates(limit = 6, now = new Date()): Promise<
    { memoryId: string; iso: string; label: string; kind: string; context: string }[]
  > {
    const today = now.toISOString().slice(0, 10);
    const rows = Object.values(loadRecords());
    return rows
      .flatMap((record) =>
        record.dates.map((date) => ({
          memoryId: record.memoryId,
          iso: date.iso,
          label: date.label,
          kind: date.kind,
          context: date.context,
        })),
      )
      .filter((row) => row.iso >= today)
      .sort((a, b) => a.iso.localeCompare(b.iso))
      .slice(0, limit);
  }
}
