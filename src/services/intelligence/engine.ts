/**
 * The engine facade.
 *
 * One object the app can call when something changes, so no screen has to know
 * the order the stages run in:
 *
 *   memory saved   → process → rebuild relationships → refresh personal facts
 *   memory deleted → drop the record, its entity mentions, its relationships and
 *                    any fact that depended on it
 *   app opens      → reconcile (process anything new, drop anything orphaned)
 *
 * Everything is local and synchronous underneath; the public methods are async
 * only because they read memories from the memory service.
 */

import type { Memory, MemoryIntelligence } from '../../types';
import type { MemoryService, MemoryProcessor, PersonalFactsService, RelationshipEngine } from '../interfaces';
import { loadRecords } from './store';
import { forgetRecord } from '../memory';

export interface IntelligenceEngineDeps {
  memories: MemoryService;
  processor: MemoryProcessor;
  relationships: RelationshipEngine;
  facts: PersonalFactsService;
}

export interface IntelligenceRunResult {
  processed: number;
  failed: number;
  /** Orphan records dropped during this run. */
  removed: number;
  indexed: number;
  relationships: number;
  suggestedFacts: number;
}

export class LocalIntelligenceEngine {
  private deps: IntelligenceEngineDeps;
  private running = false;
  private queued = false;

  constructor(deps: IntelligenceEngineDeps) {
    this.deps = deps;
  }

  /** Called by the memory service after a create or update. */
  async onMemorySaved(memory: Memory): Promise<void> {
    await this.deps.processor.process(memory.id);
    await this.rebuildRelationships();
  }

  /** Called by the memory service after a delete. */
  async onMemoryRemoved(memoryId: string): Promise<void> {
    this.deps.processor.forget(memoryId);
    await this.deps.relationships.forget(memoryId);
    await this.deps.facts.forgetMemory(memoryId);
    // v2.1: a deleted record must not remain retrievable through the semantic
    // index. Until this phase the vector survived its memory — a correctness
    // bug and a privacy one.
    forgetRecord(memoryId);
    await this.rebuildRelationships();
  }

  /** Full pass: process everything, then rebuild the derived tables. */
  async refreshAll(): Promise<IntelligenceRunResult> {
    if (this.running) {
      this.queued = true;
      return {
        processed: 0,
        failed: 0,
        removed: 0,
        indexed: Object.keys(loadRecords()).length,
        relationships: 0,
        suggestedFacts: 0,
      };
    }
    this.running = true;
    try {
      // Reconcile first: drop records for memories that no longer exist, then
      // process everything new or changed. This makes a full pass self-healing
      // even if a delete happened outside the app (e.g. imported data swap).
      const reconciled = await this.deps.processor.reconcile();
      const memories = await this.deps.memories.list();
      const run = await this.deps.processor.processAll();
      const rel = await this.deps.relationships.rebuildWithMemories(memories);
      const facts = await this.deps.facts.refresh(memories);
      return {
        processed: run.processed + reconciled.processed,
        failed: run.failed,
        removed: reconciled.removed,
        indexed: Object.keys(loadRecords()).length,
        relationships: rel.total,
        suggestedFacts: facts.suggested,
      };
    } finally {
      this.running = false;
      if (this.queued) {
        this.queued = false;
      }
    }
  }

  /** Cheap consistency pass used when the Intelligence screen opens. */
  async reconcile(): Promise<{ indexed: number; removed: number; processed: number }> {
    return this.deps.processor.reconcile();
  }

  async rebuildRelationships(): Promise<{ total: number; suggestions: number; confirmed: number }> {
    const memories = await this.deps.memories.list();
    return this.deps.relationships.rebuildWithMemories(memories);
  }

  async refreshFacts(): Promise<{ suggested: number; confirmed: number }> {
    const memories = await this.deps.memories.list();
    return this.deps.facts.refresh(memories);
  }

  /** Record for one memory (used by the memory detail panel and the queue). */
  record(memoryId: string): MemoryIntelligence | null {
    return this.deps.processor.get(memoryId);
  }
}
