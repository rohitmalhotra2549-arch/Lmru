/**
 * Origin data for imported records: which source a memory came from, when it
 * arrived and what it was called there — plus the activity log.
 *
 * Keeping origin in its own repository (rather than inside the memory record)
 * means: no change to the memory shape, one place to ask "what did this source
 * bring in?", and a single `externalId` index that makes duplicate imports
 * impossible instead of merely unlikely.
 */

import type { ImportHistoryService, SourceDataRepository } from '../interfaces';
import type { ImportEvent, ImportEventType, ImportedItem, SourceId } from '../../types';
import { nowISO, read, uid, write } from '../local/storage';

const ITEMS_KEY = 'sources.items';
const HISTORY_KEY = 'sources.history';
const HISTORY_LIMIT = 200;

function loadItems(): ImportedItem[] {
  const raw = read<ImportedItem[]>(ITEMS_KEY, []);
  return Array.isArray(raw) ? raw.filter((i) => i && i.memoryId && i.sourceId) : [];
}

function saveItems(items: ImportedItem[]): void {
  write(ITEMS_KEY, items);
}

export class LocalSourceDataRepository implements SourceDataRepository {
  async listAll(): Promise<ImportedItem[]> {
    return loadItems().sort((a, b) => b.importedAt.localeCompare(a.importedAt));
  }

  async listBySource(id: SourceId): Promise<ImportedItem[]> {
    return (await this.listAll()).filter((i) => i.sourceId === id);
  }

  async find(externalId: string): Promise<ImportedItem | null> {
    return loadItems().find((i) => i.externalId === externalId) ?? null;
  }

  async link(item: ImportedItem): Promise<void> {
    const items = loadItems().filter((i) => i.externalId !== item.externalId);
    items.push(item);
    saveItems(items);
  }

  async countAll(): Promise<number> {
    return loadItems().length;
  }

  async countsBySource(): Promise<Record<string, number>> {
    return loadItems().reduce<Record<string, number>>((acc, item) => {
      acc[item.sourceId] = (acc[item.sourceId] ?? 0) + 1;
      return acc;
    }, {});
  }

  async forgetMemory(memoryId: string): Promise<void> {
    saveItems(loadItems().filter((i) => i.memoryId !== memoryId));
  }

  async forgetSource(id: SourceId): Promise<number> {
    const items = loadItems();
    const keep = items.filter((i) => i.sourceId !== id);
    saveItems(keep);
    return items.length - keep.length;
  }

  async clear(): Promise<void> {
    saveItems([]);
  }
}

export class LocalImportHistoryService implements ImportHistoryService {
  async list(limit = HISTORY_LIMIT): Promise<ImportEvent[]> {
    const events = read<ImportEvent[]>(HISTORY_KEY, []);
    return [...events]
      .filter((e) => e && e.id && e.type)
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, limit);
  }

  async forSource(id: SourceId): Promise<ImportEvent[]> {
    return (await this.list(HISTORY_LIMIT)).filter((e) => e.sourceId === id);
  }

  async record(input: {
    sourceId: SourceId;
    type: ImportEventType;
    message: string;
    count?: number;
  }): Promise<ImportEvent> {
    const event: ImportEvent = {
      id: uid('evt'),
      at: nowISO(),
      sourceId: input.sourceId,
      type: input.type,
      message: input.message,
      count: input.count,
    };
    const next = [event, ...read<ImportEvent[]>(HISTORY_KEY, [])].slice(0, HISTORY_LIMIT);
    write(HISTORY_KEY, next);
    return event;
  }

  async clear(): Promise<void> {
    write(HISTORY_KEY, []);
  }
}
