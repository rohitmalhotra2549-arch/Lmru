/**
 * Source connection state.
 *
 * The one rule this file enforces: **a status is evidence, never a tap.**
 *
 *   • `connected` requires records actually imported from that source (or, for
 *     LMRU's own reminders, records that really exist).
 *   • `permission-required` is what an Android source honestly is in a browser.
 *   • `coming-soon` is an online source with no official integration.
 *   • `paused` / `not-connected` reflect real stored flags, not optimism.
 *
 * `connect()` on a native source asks the PermissionManager — which answers
 * `unsupported` on the web — and records that outcome in the activity log
 * instead of flipping anything to "connected".
 */

import type {
  ImportHistoryService,
  PermissionManager,
  ReminderService,
  SourceActionOutcome,
  SourceConnectionManager,
  SourceDataRepository,
  SourceRegistry,
} from '../interfaces';
import type { SourceDefinition, SourceId, SourceState } from '../../types';
import { nowISO, read, write } from '../local/storage';

interface SourceFlags {
  /** Future imports stopped by the user. */
  paused?: boolean;
  /** The user disconnected; kept records must not read as "connected". */
  disconnected?: boolean;
  /** When the source was first connected through a real result. */
  connectedAt?: string;
}

type FlagMap = Partial<Record<SourceId, SourceFlags>>;

const FLAGS_KEY = 'sources.flags';
const PAUSED_ALL_KEY = 'sources.pausedAll';

const PAUSABLE: SourceDefinition['access'][] = ['native-permission', 'system-picker', 'share'];

export interface ConnectionDeps {
  registry: SourceRegistry;
  permissions: PermissionManager;
  data: SourceDataRepository;
  history: ImportHistoryService;
  reminders: ReminderService;
}

export class LocalSourceConnectionManager implements SourceConnectionManager {
  private deps: ConnectionDeps;

  constructor(deps: ConnectionDeps) {
    this.deps = deps;
  }

  /* ---------------- storage ---------------- */

  private flags(): FlagMap {
    return read<FlagMap>(FLAGS_KEY, {});
  }

  private saveFlags(map: FlagMap): void {
    write(FLAGS_KEY, map);
  }

  private setFlag(id: SourceId, patch: Partial<SourceFlags>): void {
    const map = this.flags();
    map[id] = { ...(map[id] ?? {}), ...patch };
    this.saveFlags(map);
  }

  async isGloballyPaused(): Promise<boolean> {
    return read<boolean>(PAUSED_ALL_KEY, false) === true;
  }

  async setGlobalPause(paused: boolean): Promise<void> {
    write(PAUSED_ALL_KEY, paused);
    if (paused) {
      await this.deps.history.record({
        sourceId: 'future',
        type: 'paused',
        message: 'All future imports paused from the privacy controls.',
      });
    } else {
      await this.deps.history.record({
        sourceId: 'future',
        type: 'resumed',
        message: 'Future imports resumed from the privacy controls.',
      });
    }
  }

  /* ---------------- reads ---------------- */

  async list(): Promise<SourceState[]> {
    const defs = await this.deps.registry.list();
    return Promise.all(defs.map((def) => this.resolve(def)));
  }

  async get(id: SourceId): Promise<SourceState | null> {
    const def = await this.deps.registry.get(id);
    return def ? this.resolve(def) : null;
  }

  /** Recompute after an import so counts, dates and status stay truthful. */
  async touch(_id: SourceId, _at?: string): Promise<void> {
    // States are derived on read, so there is nothing to persist here beyond the
    // evidence the repository already holds. Kept as a hook for native builds.
  }

  private async resolve(def: SourceDefinition): Promise<SourceState> {
    const own = this.flags()[def.id] ?? {};
    const globals = await this.isGloballyPaused();
    const items = await this.deps.data.listBySource(def.id);
    const newest = items[0]?.importedAt;
    const oldest = items.length ? items[items.length - 1].importedAt : undefined;

    /* LMRU's own records — real counts from local storage. */
    if (def.access === 'internal') {
      const stats = await this.internalStats(def.id);
      return {
        id: def.id,
        status: stats.count > 0 ? 'connected' : 'not-connected',
        builtIn: true,
        connectedVia: 'Built into LMRU',
        importedCount: stats.count,
        lastSyncAt: stats.last,
        paused: false,
        scope: 'all',
      };
    }

    /* Online sources: no official integration exists, so nothing is connected. */
    if (def.access === 'oauth' || def.access === 'blocked') {
      return {
        id: def.id,
        status: def.access === 'blocked' ? 'unavailable' : 'coming-soon',
        importedCount: 0,
        paused: false,
        scope: 'none',
      };
    }

    const pausable = PAUSABLE.includes(def.access);
    const paused = pausable && (own.paused === true || globals);

    if (items.length > 0) {
      return {
        id: def.id,
        status: own.disconnected ? 'not-connected' : paused ? 'paused' : 'connected',
        connectedAt: own.connectedAt ?? oldest,
        lastSyncAt: newest,
        importedCount: items.length,
        paused: own.paused === true,
        scope: def.access === 'native-permission' ? 'selected' : 'all',
        connectedVia:
          def.access === 'native-permission'
            ? 'Only the files you imported by hand'
            : def.access === 'share'
              ? 'Links you handed to LMRU'
              : 'Files you picked through the system picker',
      };
    }

    if (own.disconnected) {
      return { id: def.id, status: 'not-connected', importedCount: 0, paused: false, scope: 'none' };
    }

    if (def.access === 'native-permission') {
      return {
        id: def.id,
        status: 'permission-required',
        importedCount: 0,
        paused: false,
        scope: 'none',
      };
    }

    return {
      id: def.id,
      status: paused && globals ? 'paused' : 'not-connected',
      importedCount: 0,
      paused: paused,
      scope: 'none',
    };
  }

  /** Real counts for sources LMRU owns. */
  private async internalStats(id: SourceId): Promise<{ count: number; last?: string }> {
    if (id === 'reminders') {
      const reminders = await this.deps.reminders.list();
      const real = reminders.filter((r) => !r.isDemo);
      const last = real
        .map((r) => r.updatedAt ?? r.createdAt)
        .filter(Boolean)
        .sort((a, b) => b.localeCompare(a))[0];
      return { count: real.length, last };
    }
    return { count: 0 };
  }

  /* ---------------- actions ---------------- */

  async connect(id: SourceId): Promise<SourceActionOutcome> {
    const def = await this.deps.registry.get(id);
    if (!def) throw new Error(`Unknown source: ${id}`);

    if (def.access === 'internal') {
      return {
        ok: false,
        code: 'built-in',
        state: await this.resolve(def),
        message: `${def.name} live in LMRU already — there is nothing to connect.`,
      };
    }

    if (def.access === 'oauth' || def.access === 'blocked') {
      return {
        ok: false,
        code: 'not-supported',
        state: await this.resolve(def),
        message:
          def.statusNote ??
          'No official integration is available for this source, so LMRU cannot connect it.',
      };
    }

    if (def.access === 'system-picker' || def.access === 'share') {
      return {
        ok: false,
        code: 'not-supported',
        state: await this.resolve(def),
        message:
          def.access === 'share'
            ? 'Nothing to authorise — paste a link and it becomes a memory.'
            : 'This source connects the first time you import a file through the system picker.',
      };
    }

    /* Android runtime permission. Asked only here, only from a tap. */
    const permission = def.nativePermission ?? '';
    const report = await this.deps.permissions.request(permission);
    await this.deps.history.record({
      sourceId: id,
      type: 'permission',
      message: `${def.name}: permission request for ${permission} → ${report.state === 'unsupported' ? 'native Android integration required, nothing granted' : report.state}`,
    });

    if (report.state === 'granted' || report.state === 'partial') {
      this.setFlag(id, { disconnected: false, connectedAt: nowISO() });
      await this.deps.history.record({
        sourceId: id,
        type: 'connected',
        message:
          report.state === 'partial'
            ? `${def.name} connected with limited access (selected items only).`
            : `${def.name} connected.`,
      });
      const state = await this.resolve(def);
      return { ok: true, code: 'ok', state, message: report.detail };
    }

    const state = await this.resolve(def);
    return {
      ok: false,
      code: report.nativeRequired ? 'native-required' : 'not-supported',
      state,
      message: report.detail,
    };
  }

  async pause(id: SourceId): Promise<SourceActionOutcome> {
    const def = await this.deps.registry.get(id);
    if (!def) throw new Error(`Unknown source: ${id}`);
    const state = await this.resolve(def);
    if (def.access === 'internal' || !PAUSABLE.includes(def.access)) {
      return {
        ok: false,
        code: 'built-in',
        state,
        message: 'Nothing to pause — this source has no future imports to stop.',
      };
    }
    this.setFlag(id, { paused: true });
    await this.deps.history.record({
      sourceId: id,
      type: 'paused',
      message: `Future imports from ${def.name} paused.`,
    });
    return {
      ok: true,
      code: 'ok',
      state: await this.resolve(def),
      message: `Paused. ${def.name} will not add anything new until you resume.`,
    };
  }

  async resume(id: SourceId): Promise<SourceActionOutcome> {
    const def = await this.deps.registry.get(id);
    if (!def) throw new Error(`Unknown source: ${id}`);
    const globals = await this.isGloballyPaused();
    this.setFlag(id, { paused: false });
    await this.deps.history.record({
      sourceId: id,
      type: 'resumed',
      message: `Imports from ${def.name} resumed.`,
    });
    const state = await this.resolve(def);
    return {
      ok: true,
      code: globals ? 'paused-all' : 'ok',
      state,
      message: globals
        ? `Resumed for this source, but all imports are still paused in Privacy.`
        : `Resumed. ${def.name} can import again.`,
    };
  }

  async disconnect(id: SourceId): Promise<SourceActionOutcome> {
    const def = await this.deps.registry.get(id);
    if (!def) throw new Error(`Unknown source: ${id}`);
    const state = await this.resolve(def);
    if (def.access === 'internal' || def.access === 'oauth' || def.access === 'blocked') {
      return {
        ok: false,
        code: 'built-in',
        state,
        message: 'This source is not connected, so there is nothing to disconnect.',
      };
    }
    this.setFlag(id, { paused: false, disconnected: true });
    await this.deps.history.record({
      sourceId: id,
      type: 'disconnected',
      message:
        state.importedCount > 0
          ? `${def.name} disconnected. ${state.importedCount} imported ${state.importedCount === 1 ? 'memory was' : 'memories were'} kept.`
          : `${def.name} disconnected. Nothing had been imported.`,
    });
    return {
      ok: true,
      code: 'ok',
      state: await this.resolve(def),
      message:
        state.importedCount > 0
          ? `Disconnected. ${state.importedCount} imported ${state.importedCount === 1 ? 'memory stays' : 'memories stay'} in your library.`
          : 'Disconnected. No future imports will happen.',
    };
  }
}
