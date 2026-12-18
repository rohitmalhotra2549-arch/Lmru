/**
 * Local memory storage (browser localStorage).
 *
 * Every user-created record is persisted here and survives a refresh. Demo
 * records are inserted only through the demo-data service and always carry
 * `isDemo: true`. Replaced by a Supabase table in a later phase — the public
 * interface is already shaped like one (list/get/create/update/remove).
 */

import type { MemoryService } from '../interfaces';
import type { CreateMemoryInput, Memory } from '../../types';
import { nowISO, read, uid, write } from './storage';

const KEY = 'memories';

/**
 * Hooks the intelligence engine registers itself with.
 *
 * The memory service stays a pure store — it knows nothing about entities or
 * relationships. It only announces what happened, and the engine (wired in
 * `src/services/index.ts`) does the derived work. If nothing is registered, the
 * hooks are no-ops, so the store works standalone.
 */
export interface MemoryLifecycleHooks {
  onSaved?: (memory: Memory) => void;
  onRemoved?: (memoryId: string) => void;
}

let lifecycleHooks: MemoryLifecycleHooks = {};

export function setMemoryLifecycleHooks(hooks: MemoryLifecycleHooks): void {
  lifecycleHooks = hooks;
}

/**
 * Nothing is seeded on first run: a brand-new user sees honest empty states.
 * Sample records are inserted explicitly through the demo-data service, and
 * every one of them carries `isDemo: true`.
 */
/**
 * Fills in fields added after a record was written (category, star, dates) so
 * older local rows keep working without a destructive migration step.
 */
function normalise(memory: Memory): Memory {
  const category = memory.category ?? deriveCategory(memory);
  const isImportant = memory.isImportant ?? memory.isFavorite ?? false;
  return {
    ...memory,
    category,
    isImportant,
    tags: memory.tags ?? [],
    createdAt: memory.createdAt ?? new Date().toISOString(),
    updatedAt: memory.updatedAt ?? memory.createdAt ?? new Date().toISOString(),
  };
}

function deriveCategory(memory: Memory): Memory['category'] {
  if (memory.type === 'photo') return 'photos';
  if (memory.type === 'voice') return 'audio';
  if (memory.type === 'link') return 'documents';
  if (memory.type === 'event') return 'dates';
  if (memory.documentName || memory.fileName) return 'documents';
  return 'notes';
}

function load(): Memory[] {
  return read<Memory[]>(KEY, []).map(normalise);
}

/**
 * Persist, and refuse to pretend a failed write succeeded.
 *
 * A full quota or a blocked storage area used to look like a successful save
 * until the next reload. Now the caller's `catch` gets a real error, the UI shows
 * it, and the failure counter in Settings records what happened.
 */
function save(memories: Memory[]): void {
  const ok = write(KEY, memories);
  if (!ok) {
    throw new Error(
      'This memory could not be written to this device. Free some space (or export a backup first) and try again.',
    );
  }
}

/** Case/space-insensitive identity used to spot an exact duplicate record. */
function fingerprint(title: string, content: string): string {
  return `${title} ${content}`.toLowerCase().replace(/\s+/g, ' ').trim();
}

export class LocalMemoryService implements MemoryService {
  async list(): Promise<Memory[]> {
    const all = load();
    return [...all].sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      return b.updatedAt.localeCompare(a.updatedAt);
    });
  }

  async get(id: string): Promise<Memory | null> {
    return load().find((m) => m.id === id) ?? null;
  }

  async create(input: CreateMemoryInput): Promise<Memory> {
    const ts = nowISO();
    const memory: Memory = {
      id: uid('mem'),
      title: input.title.trim(),
      content: input.content.trim(),
      type: input.type,
      category: input.category,
      memoryDate: input.memoryDate,
      tags: input.tags ?? [],
      imageUrl: input.imageUrl,
      location: input.location,
      documentName: input.documentName,
      documentUrl: input.documentUrl,
      url: input.url,
      transcript: input.transcript,
      fileName: input.fileName,
      fileType: input.fileType,
      fileSize: input.fileSize,
      importantDate: input.importantDate,
      importantDateLabel: input.importantDateLabel,
      sourceId: input.sourceId,
      sourceLabel: input.sourceLabel,
      importedAt: input.importedAt,
      isPinned: false,
      isFavorite: false,
      isImportant: input.isImportant ?? false,
      createdAt: ts,
      updatedAt: ts,
      isDemo: false,
    };
    const all = load();
    all.push(normalise(memory));
    save(all);
    const created = normalise(memory);
    lifecycleHooks.onSaved?.(created);
    return created;
  }

  async update(id: string, patch: Partial<Memory>): Promise<Memory> {
    const all = load();
    const idx = all.findIndex((m) => m.id === id);
    if (idx === -1) throw new Error('Memory not found.');
    const updated: Memory = normalise({ ...all[idx], ...patch, updatedAt: nowISO() });
    all[idx] = updated;
    save(all);
    lifecycleHooks.onSaved?.(updated);
    return updated;
  }

  async remove(id: string): Promise<void> {
    save(load().filter((m) => m.id !== id));
    lifecycleHooks.onRemoved?.(id);
  }

  /**
   * v1.3: the exact same title *and* body, already on this device.
   *
   * Used by the capture screens to offer "you already saved this" and by imports
   * to avoid two identical rows. Deliberately strict: a near-match is not a
   * duplicate, and nothing is ever silently merged.
   */
  async findDuplicate(input: { title: string; content: string }): Promise<Memory | null> {
    const wanted = fingerprint(input.title, input.content);
    if (wanted.length < 6) return null;
    return load().find((memory) => fingerprint(memory.title, memory.content) === wanted) ?? null;
  }
}
