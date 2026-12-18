/**
 * Processing queue.
 *
 * The queue is *derived* from the intelligence records — three sources of work:
 *   • memories with no record yet          → pending
 *   • records whose text changed           → pending (fingerprint mismatch)
 *   • records with status `failed`         → failed (retry available)
 *
 * Nothing is stored separately, so the queue can never disagree with reality.
 */

import type {
  ProcessingQueueItem,
  ProcessingQueueService,
  MemoryProcessor,
  MemoryService,
} from '../interfaces';
import type { Memory, MemoryIntelligence } from '../../types';
import { fingerprintOf } from './processor';

/** The queue reuses the shared item shape so UI code has one type to render. */
export type QueueItem = ProcessingQueueItem;

export class LocalProcessingQueueService implements ProcessingQueueService {
  private deps: { processor: MemoryProcessor; memories: MemoryService };

  constructor(deps: { processor: MemoryProcessor; memories: MemoryService }) {
    this.deps = deps;
  }

  async list(): Promise<QueueItem[]> {
    const memories = await this.deps.memories.list();
    const records = this.deps.processor.all();
    const items: QueueItem[] = [];

    for (const memory of memories) {
      const record: MemoryIntelligence | undefined = records[memory.id];
      if (!record) {
        items.push({
          memoryId: memory.id,
          title: memory.title,
          status: 'pending',
          attempts: 0,
          reason: 'Never processed',
          updatedAt: memory.updatedAt,
        });
        continue;
      }
      if (record.status === 'failed') {
        items.push({
          memoryId: memory.id,
          title: memory.title,
          status: 'failed',
          attempts: record.attempts,
          error: record.error,
          reason: 'Processing failed',
          updatedAt: record.processedAt ?? memory.updatedAt,
        });
        continue;
      }
      if (record.status === 'pending' || record.status === 'processing') {
        items.push({
          memoryId: memory.id,
          title: memory.title,
          status: record.status,
          attempts: record.attempts,
          reason: 'Queued',
          updatedAt: record.processedAt ?? memory.updatedAt,
        });
        continue;
      }
      if (record.fingerprint !== fingerprintOf(memory)) {
        items.push({
          memoryId: memory.id,
          title: memory.title,
          status: 'pending',
          attempts: record.attempts,
          reason: 'Text changed since last run',
          updatedAt: memory.updatedAt,
        });
      }
    }

    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async retry(memoryId: string): Promise<MemoryIntelligence | null> {
    return this.deps.processor.process(memoryId);
  }

  async retryAll(): Promise<{ processed: number; failed: number; skipped: number }> {
    return this.deps.processor.processAll();
  }

  async counts(): Promise<{ pending: number; failed: number }> {
    const items = await this.list();
    return {
      pending: items.filter((i) => i.status === 'pending' || i.status === 'processing').length,
      failed: items.filter((i) => i.status === 'failed').length,
    };
  }
}

export function queueItemLabel(item: QueueItem): string {
  return item.status === 'failed' ? 'Failed' : 'Pending';
}

export function memoryTitleOf(memories: Memory[], id: string): string {
  return memories.find((m) => m.id === id)?.title ?? id;
}
