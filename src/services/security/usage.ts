/**
 * Storage usage — v2.0.
 *
 * "How much of my life is in here, and where?" answered per category, for the
 * security screen and for the deletion flow (which needs to tell the user what
 * a specific deletion will actually remove before they confirm it).
 *
 * Everything here is read-only. It counts keys and rows; it does not decrypt
 * anything, so it works while the vault is locked and it cannot leak content.
 */

import { countRows, getAllRows, KEY_PATHS, openDb, SEALED_STORES, type StoreName } from '../documents/idb';
import { approxBytes, ownedKeys, readResult } from '../local/storage';
import { isSealedKey } from '../local/storage';
import { securityOwnedKeys, readPrefs } from './vault';
import { DB_NAME } from '../documents/idb';

export type UsageGroup =
  | 'memories'
  | 'tasks'
  | 'reminders'
  | 'conversations'
  | 'intelligence'
  | 'documents'
  | 'audio'
  | 'contacts'
  | 'calendar'
  | 'sources'
  | 'settings'
  | 'vault';

export interface UsageCategory {
  group: UsageGroup;
  label: string;
  /** Rows or keys counted in this category. */
  items: number;
  /** Approximate bytes on disk. */
  bytes: number;
  /** Where it lives. */
  location: 'localStorage' | 'IndexedDB' | 'both';
  /** True when this build has no vault, or this category is not covered by it. */
  encrypted: 'sealed' | 'plaintext' | 'mixed' | 'n/a';
}

export interface UsageReport {
  categories: UsageCategory[];
  totalItems: number;
  totalBytes: number;
  localBytes: number;
  localKeys: number;
  idbRows: number;
  /** Keys whose stored form is ciphertext right now. */
  sealedLocalKeys: number;
  /** Rows across the sealed stores that are ciphertext. */
  sealedIdbRows: number;
  idbRowsTotal: number;
  prefsBytes: number;
}

const LOCAL_GROUPS: Array<{ group: UsageGroup; label: string; prefixes: string[] }> = [
  { group: 'memories', label: 'Memories', prefixes: ['memories', 'recovery.undo.memory'] },
  { group: 'tasks', label: 'Tasks', prefixes: ['tasks'] },
  { group: 'reminders', label: 'Reminders', prefixes: ['reminders', 'notifications'] },
  { group: 'conversations', label: 'Conversations', prefixes: ['conversations'] },
  {
    group: 'intelligence',
    label: 'Knowledge graph & AI summaries',
    prefixes: ['intelligence.', 'assistant.', 'embeddings', 'vectors'],
  },
  { group: 'documents', label: 'Documents (index)', prefixes: ['documents.', 'imports.'] },
  { group: 'audio', label: 'Audio (index)', prefixes: ['audio.'] },
  { group: 'contacts', label: 'Contacts (index)', prefixes: ['contacts.', 'people.'] },
  { group: 'calendar', label: 'Calendar (index)', prefixes: ['calendar.'] },
  { group: 'sources', label: 'Sources & imports', prefixes: ['sources.', 'connections.', 'privacy.'] },
  { group: 'settings', label: 'Settings & sessions', prefixes: ['settings', 'auth', 'user', 'voice.', 'onboarding'] },
];

const IDB_GROUPS: Array<{ group: UsageGroup; label: string; stores: StoreName[] }> = [
  { group: 'documents', label: 'Documents & extracted text', stores: ['records', 'content', 'blobs', 'thumbs'] },
  { group: 'audio', label: 'Audio, transcripts & segments', stores: ['audio', 'audioBlobs', 'transcripts', 'segments', 'audioJobs'] },
  { group: 'contacts', label: 'Imported contacts & links', stores: ['contacts', 'contactLinks'] },
  { group: 'calendar', label: 'Calendar mirror', stores: ['calendars', 'calendarEvents', 'syncState'] },
  { group: 'reminders', label: 'Reminder schedules & jobs', stores: ['reminderSchedule', 'jobs'] },
];

function bytesOf(value: unknown): number {
  try {
    const text = JSON.stringify(value);
    return (text?.length ?? 0) * 2;
  } catch {
    return 0;
  }
}

/** Approximate on-disk size of a store, by reading its rows' keys only. */
async function storeBytes(store: StoreName): Promise<number> {
  try {
    const rows = await getAllRows<unknown>(store).catch(() => []);
    let total = 0;
    for (const row of rows) total += bytesOf(row);
    return total;
  } catch {
    return 0;
  }
}

export async function computeUsage(): Promise<UsageReport> {
  const keys = ownedKeys();
  const categories: UsageCategory[] = [];

  for (const group of LOCAL_GROUPS) {
    const owned = keys.filter((key) => group.prefixes.some((prefix) => key === prefix || key.startsWith(prefix)));
    if (owned.length === 0) continue;
    let bytes = 0;
    let items = 0;
    let sealed = 0;
    for (const key of owned) {
      const result = readResult<unknown>(key, null);
      if (Array.isArray(result.value)) items += result.value.length;
      else if (result.value && typeof result.value === 'object') items += Object.keys(result.value).length;
      else if (result.value !== null) items += 1;
      bytes += bytesOf(result.value);
      if (isSealedKey(key)) sealed += 1;
    }
    categories.push({
      group: group.group,
      label: group.label,
      items,
      bytes,
      location: 'localStorage',
      encrypted: sealed === owned.length ? 'sealed' : sealed === 0 ? 'plaintext' : 'mixed',
    });
  }

  let idbRows = 0;
  let sealedIdbRows = 0;
  let idbTotal = 0;
  for (const group of IDB_GROUPS) {
    let items = 0;
    let bytes = 0;
    let sealedStores = 0;
    for (const store of group.stores) {
      const rows = await countRows(store).catch(() => 0);
      items += rows;
      idbRows += rows;
      const sealed = await countSealedRaw(store);
      sealedIdbRows += sealed;
      idbTotal += rows;
      if (rows > 0 && sealed === rows) sealedStores += 1;
      bytes += await storeBytes(store);
    }
    if (items === 0) continue;
    categories.push({
      group: group.group,
      label: group.label,
      items,
      bytes,
      location: 'IndexedDB',
      encrypted: sealedStores === group.stores.length ? 'sealed' : sealedStores === 0 ? 'plaintext' : 'mixed',
    });
  }

  const prefsKeys = securityOwnedKeys();
  let prefsBytes = 0;
  for (const key of prefsKeys) {
    try {
      prefsBytes += (window.localStorage.getItem(key)?.length ?? 0) * 2;
    } catch {
      /* ignore */
    }
  }
  if (prefsKeys.length > 0) {
    categories.push({
      group: 'vault',
      label: 'Security settings',
      items: prefsKeys.length,
      bytes: prefsBytes,
      location: 'localStorage',
      // Deliberately plaintext: it holds no personal data, and it must be
      // readable while the vault is locked.
      encrypted: 'plaintext',
    });
  }

  const totalItems = categories.reduce((sum, item) => sum + item.items, 0);
  const totalBytes = categories.reduce((sum, item) => sum + item.bytes, 0);
  void readPrefs();
  void approxBytes();

  return {
    categories,
    totalItems,
    totalBytes,
    localBytes: approxBytes(),
    localKeys: keys.length,
    idbRows,
    sealedLocalKeys: keys.filter((key) => isSealedKey(key)).length,
    sealedIdbRows,
    idbRowsTotal: idbTotal,
    prefsBytes,
  };
}

async function countSealedRaw(store: StoreName): Promise<number> {
  try {
    const db = await openDb();
    return await new Promise<number>((resolve) => {
      const transaction = db.transaction(store, 'readonly');
      const request = transaction.objectStore(store).getAll();
      request.onsuccess = () => {
        const rows = (request.result ?? []) as Array<Record<string, unknown>>;
        resolve(rows.filter((row) => row && typeof row === 'object' && '__sealed' in row).length);
      };
      request.onerror = () => resolve(0);
    });
  } catch {
    return 0;
  }
}

export const USAGE_DB_NAME = DB_NAME;
export const USAGE_STORES = SEALED_STORES;
export const USAGE_KEY_PATHS = KEY_PATHS;
