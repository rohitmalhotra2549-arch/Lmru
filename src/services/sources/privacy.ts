/**
 * Privacy controls.
 *
 * Every operation here is real and local: a summary computed from actual
 * records, a JSON export the user downloads themselves, deletion of imported
 * memories, and a full local wipe. Deleting a memory here never touches the
 * original file on the device — the originals were never copied, only
 * referenced.
 */

import type {
  ImportHistoryService,
  MemoryService,
  PrivacyControlService,
  PrivacySummary,
  ReminderService,
  SourceConnectionManager,
  SourceDataRepository,
  SourceRegistry,
  TaskService,
} from '../interfaces';
import type { SourceId } from '../../types';
import { ownedKeys, remove } from '../local/storage';

export interface PrivacyDeps {
  registry: SourceRegistry;
  connections: SourceConnectionManager;
  data: SourceDataRepository;
  history: ImportHistoryService;
  memories: MemoryService;
  reminders: ReminderService;
  tasks: TaskService;
}

export class LocalPrivacyControlService implements PrivacyControlService {
  private deps: PrivacyDeps;

  constructor(deps: PrivacyDeps) {
    this.deps = deps;
  }

  async summary(): Promise<PrivacySummary> {
    const [states, defs, memories, reminders, tasks, importedTotal] = await Promise.all([
      this.deps.connections.list(),
      this.deps.registry.list(),
      this.deps.memories.list(),
      this.deps.reminders.list(),
      this.deps.tasks.list(),
      this.deps.data.countAll(),
    ]);
    const nameOf = (id: SourceId) => defs.find((d) => d.id === id)?.name ?? id;

    return {
      connected: states
        .filter((s) => s.status === 'connected')
        .map((s) => ({ id: s.id, name: nameOf(s.id), items: s.importedCount })),
      pending: states
        .filter((s) => s.status === 'permission-required')
        .map((s) => ({ id: s.id, name: nameOf(s.id) })),
      pausedAll: await this.deps.connections.isGloballyPaused(),
      importedTotal,
      localRecords: {
        memories: memories.length,
        reminders: reminders.length,
        tasks: tasks.length,
      },
    };
  }

  async exportData(): Promise<{ filename: string; json: string; bytes: number }> {
    const [memories, reminders, tasks, items, events, states] = await Promise.all([
      this.deps.memories.list(),
      this.deps.reminders.list(),
      this.deps.tasks.list(),
      this.deps.data.listAll(),
      this.deps.history.list(200),
      this.deps.connections.list(),
    ]);

    const payload = {
      app: 'Let Me Remind You',
      format: 'lmru-local-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      note:
        'Local export. Includes every record stored in this browser. Imported files themselves are not included — LMRU only ever stored references to them.',
      memories,
      reminders,
      tasks,
      importedItems: items,
      sources: states,
      activity: events,
    };

    const json = JSON.stringify(payload, null, 2);
    const stamp = new Date().toISOString().slice(0, 10);
    return {
      filename: `lmru-export-${stamp}.json`,
      json,
      bytes: new Blob([json]).size,
    };
  }

  async deleteImported(sourceId?: SourceId): Promise<{ deleted: number; message: string }> {
    const targets = sourceId
      ? await this.deps.data.listBySource(sourceId)
      : await this.deps.data.listAll();

    let deleted = 0;
    for (const item of targets) {
      await this.deps.memories.remove(item.memoryId);
      await this.deps.data.forgetMemory(item.memoryId);
      deleted += 1;
    }

    if (deleted > 0) {
      const defs = await this.deps.registry.list();
      const bySource = new Map<SourceId, number>();
      targets.forEach((t) => bySource.set(t.sourceId, (bySource.get(t.sourceId) ?? 0) + 1));
      for (const [id, count] of bySource) {
        await this.deps.history.record({
          sourceId: id,
          type: 'memory-deleted',
          message: `${count} imported ${count === 1 ? 'memory' : 'memories'} deleted from ${defs.find((d) => d.id === id)?.name ?? id}. Original files were not touched.`,
          count,
        });
      }
    }

    return {
      deleted,
      message:
        deleted === 0
          ? 'Nothing to delete — no imported memories are stored.'
          : `Deleted ${deleted} imported ${deleted === 1 ? 'memory' : 'memories'}. Your original files are untouched.`,
    };
  }

  async deleteAllLocalData(): Promise<void> {
    // P29: go through the storage layer rather than a hard-coded prefix, so the
    // wipe deletes the namespace the app is actually using (lmru.local.* in a
    // production build, lmru.qa.* under ?qa=1) and nothing else on the origin.
    for (const key of ownedKeys()) remove(key);
  }
}
