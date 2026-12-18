/**
 * Data provenance and demo cleanup (P29).
 *
 * The app no longer ships a demo-data loader — the seed module and its service
 * were deleted, so no build can *create* sample records any more. This module
 * exists for the other half of the job: a phone that ran an older build may
 * still hold those records in its sealed store, and "no sample data" has to be
 * true of the actual database, not only of the code.
 *
 * The rules, in order of importance:
 *
 *   1. **Delete only what is provably demo data.** A record is demo when it
 *      carries `isDemo === true` or when its id is one of the seed ids that the
 *      removed loader wrote (`demo_mem_1`, …). Nothing is inferred from the
 *      text of a record: a user is allowed to write "Mom's birthday dinner".
 *   2. **Preserve and report what cannot be classified.** A record with an
 *      `isDemo` field that is neither `true` nor `false` is left alone and
 *      listed for manual review.
 *   3. **Never touch anything else.** No `localStorage.clear()`, no database
 *      reset, no key rotation. `remove()` is called per record array, and only
 *      the rows that match rule 1 disappear.
 *   4. **Say what happened.** Every run is written to `data.hygiene`, so the
 *      Data & recovery screen and the QA suite can show the counts rather than
 *      assert a silence.
 */

import { read, remove, write } from '../local/storage';

/** The stores the removed demo loader could write to, and their labels. */
const STORES = [
  { key: 'memories', label: 'Memories' },
  { key: 'reminders', label: 'Reminders' },
  { key: 'tasks', label: 'Tasks' },
  { key: 'notifications', label: 'Notifications' },
] as const;

type StoreKey = (typeof STORES)[number]['key'];

/** Ids the deleted seed module used. Kept as evidence, not as data. */
const SEED_ID_PREFIX = 'demo_';

const HYGIENE_KEY = 'data.hygiene';

export type Provenance = 'demo' | 'user' | 'unknown';

interface Row {
  id?: unknown;
  isDemo?: unknown;
  title?: unknown;
  [key: string]: unknown;
}

export interface StoreInventory {
  key: StoreKey;
  label: string;
  total: number;
  demo: number;
  user: number;
  unknown: number;
}

export interface AmbiguousRow {
  store: StoreKey;
  id: string | null;
  title: string | null;
  /** Why it was kept, in one sentence a person can act on. */
  reason: string;
}

export interface PurgeReport {
  at: string;
  /** False when the vault was locked and nothing could be read. */
  ran: boolean;
  /** Why it did not run, or null. */
  skipped: string | null;
  stores: StoreInventory[];
  removed: Partial<Record<StoreKey, number>>;
  removedTotal: number;
  preservedAmbiguous: AmbiguousRow[];
  /** True when store contents were rewritten (i.e. something was removed). */
  wrote: boolean;
}

/** Classify one row. Pure, and deliberately conservative. */
export function classifyRow(row: Row): Provenance {
  if (row.isDemo === true) return 'demo';
  if (row.isDemo !== undefined && row.isDemo !== null && row.isDemo !== false) return 'unknown';
  const id = typeof row.id === 'string' ? row.id : '';
  if (id.startsWith(SEED_ID_PREFIX)) return 'demo';
  if (typeof row.id === 'string' && row.id.length > 0) return 'user';
  // A row with no id and no flag cannot be proven either way.
  return 'unknown';
}

function rowsOf(key: StoreKey): Row[] {
  const raw = read<Row[]>(key, []);
  return Array.isArray(raw) ? raw : [];
}

/** Read-only inventory: what is in the store and how it classifies. */
export function inventoryData(): { stores: StoreInventory[]; ambiguous: AmbiguousRow[]; demoTotal: number } {
  const stores: StoreInventory[] = [];
  const ambiguous: AmbiguousRow[] = [];
  let demoTotal = 0;

  for (const store of STORES) {
    const rows = rowsOf(store.key);
    const counts = { total: rows.length, demo: 0, user: 0, unknown: 0 };
    for (const row of rows) {
      const kind = classifyRow(row);
      counts[kind] += 1;
      if (kind === 'demo') demoTotal += 1;
      if (kind === 'unknown') {
        ambiguous.push({
          store: store.key,
          id: typeof row.id === 'string' ? row.id : null,
          title: typeof row.title === 'string' ? row.title : null,
          reason: 'No reliable demo marker — preserved for manual review.',
        });
      }
    }
    stores.push({ key: store.key, label: store.label, ...counts });
  }

  return { stores, ambiguous, demoTotal };
}

/**
 * Remove provably-demo rows. Idempotent: a second run removes nothing and says
 * so. `dryRun` reports the same numbers without writing anything.
 */
export function purgeDemoData(options: { dryRun?: boolean; now?: Date } = {}): PurgeReport {
  const at = (options.now ?? new Date()).toISOString();
  const { stores, ambiguous, demoTotal } = inventoryData();
  const removed: Partial<Record<StoreKey, number>> = {};
  let wrote = false;

  if (!options.dryRun && demoTotal > 0) {
    for (const store of STORES) {
      const rows = rowsOf(store.key);
      const kept = rows.filter((row) => classifyRow(row) !== 'demo');
      const gone = rows.length - kept.length;
      if (gone > 0) {
        removed[store.key] = gone;
        wrote = true;
        if (kept.length === 0) remove(store.key);
        else write(store.key, kept);
      }
    }
  } else if (options.dryRun && demoTotal > 0) {
    for (const store of stores) {
      if (store.demo > 0) removed[store.key] = store.demo;
    }
  }

  const report: PurgeReport = {
    at,
    ran: true,
    skipped: null,
    stores,
    removed,
    removedTotal: Object.values(removed).reduce((sum, n) => sum + (n ?? 0), 0),
    preservedAmbiguous: ambiguous,
    wrote,
  };

  if (!options.dryRun) {
    /*
     * The record is cumulative, and the individual runs are kept: the app boots
     * (and unlocks) more than once, so a later run that finds nothing must not
     * erase the fact that three sample rows were deleted on the first one. That
     * is the difference between "clean" and "nothing ever happened here".
     */
    const previous = read<HygieneRecord>(HYGIENE_KEY, {});
    const runs = [
      ...(Array.isArray(previous.runs) ? previous.runs : []),
      { at, removedTotal: report.removedTotal, removed: report.removed },
    ].slice(-10);
    const removedAllTime = { ...(previous.removed ?? {}) };
    for (const [key, count] of Object.entries(report.removed)) {
      const store = key as StoreKey;
      removedAllTime[store] = (removedAllTime[store] ?? 0) + (count ?? 0);
    }
    write(HYGIENE_KEY, {
      firstPurgeAt: previous.firstPurgeAt ?? at,
      lastPurgeAt: at,
      removedTotal: (previous.removedTotal ?? 0) + report.removedTotal,
      removed: removedAllTime,
      preservedAmbiguous: ambiguous.length,
      runs,
    } satisfies HygieneRecord);
  }

  return report;
}

interface HygieneRun {
  at: string;
  removedTotal: number;
  removed: Partial<Record<StoreKey, number>>;
}

interface HygieneRecord {
  firstPurgeAt?: string;
  lastPurgeAt?: string;
  removedTotal?: number;
  removed?: Partial<Record<StoreKey, number>>;
  preservedAmbiguous?: number;
  runs?: HygieneRun[];
}

export interface CleanupSummary {
  /** When the first cleanup ran on this device. */
  firstPurgeAt: string | null;
  /** When the most recent cleanup ran. */
  lastPurgeAt: string | null;
  /** Everything removed on this device, across every run. */
  removedTotal: number;
  /** What the most recent run removed. */
  lastRunRemovedTotal: number;
  /** Per store, across every run. */
  removed: Partial<Record<StoreKey, number>>;
  /** Records left alone because their provenance could not be established. */
  preservedAmbiguous: number;
  /** The last (up to) ten runs, newest last. */
  runs: HygieneRun[];
}

/** What cleanup has done on this device — used by the report and the data screen. */
export function lastCleanup(): CleanupSummary {
  const raw = read<HygieneRecord>(HYGIENE_KEY, {});
  const runs = Array.isArray(raw?.runs) ? raw.runs : [];
  return {
    firstPurgeAt: typeof raw?.firstPurgeAt === 'string' ? raw.firstPurgeAt : null,
    lastPurgeAt: typeof raw?.lastPurgeAt === 'string' ? raw.lastPurgeAt : null,
    removedTotal: typeof raw?.removedTotal === 'number' ? raw.removedTotal : 0,
    lastRunRemovedTotal: runs.length > 0 ? runs[runs.length - 1].removedTotal : 0,
    removed: raw?.removed ?? {},
    preservedAmbiguous: typeof raw?.preservedAmbiguous === 'number' ? raw.preservedAmbiguous : 0,
    runs,
  };
}

/**
 * Boot-time entry point. Called after the vault opens and before the app reads
 * a collection, so a phone upgrading from a demo-carrying build never renders a
 * sample record even once.
 */
export function runBootCleanup(): PurgeReport {
  return purgeDemoData();
}
