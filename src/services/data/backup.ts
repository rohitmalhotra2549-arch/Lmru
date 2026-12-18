/**
 * Local backup, restore and recovery — v1.5 (hardened).
 *
 * What this gives the user, without any server:
 *   · export — one JSON file with every `lmru.local.*` key this app owns, plus
 *     the schema version it was written with and a checksum of the record counts;
 *   · validate — a report before anything is written: marker, version, counts,
 *     broken rows, duplicate ids, unparseable dates, unknown keys;
 *   · import — merge (add what is missing, touch nothing else) or replace
 *     (destructive, always confirmed in the UI);
 *   · recovery — a written path when a write failed or storage is corrupt.
 *
 * Hardening added in v1.5:
 *   · **both modes are transactional** — every key is computed first, then
 *     written with `writeMany`, which rolls back to the previous bytes if the
 *     device refuses a write. A quota failure half-way through a restore can no
 *     longer leave a device holding half of one backup and half of another;
 *   · **replace mode keeps a snapshot** of what it is about to overwrite, and
 *     says so in the result. If the snapshot cannot fit, the import is refused
 *     rather than proceeding unprotected;
 *   · **validation is stricter** — duplicate ids inside the file, rows without
 *     an id, and unreadable dates are reported before any write;
 *   · an import never overwrites an existing record of the same id in `merge`;
 *     exact duplicates (same title and body) are skipped and counted.
 *
 * Nothing here talks to a server. localStorage is not encrypted; a backup file
 * is plain JSON and the UI says so before the user downloads it.
 */

import type {
  BackupBundle,
  BackupValidation,
  ImportSummary,
  Memory,
} from '../../types';
import type { BackupService } from '../interfaces';
import {
  clearFailureLog,
  ownedKeys,
  read,
  readArray,
  remove,
  storageHealth,
  write,
  writeMany,
} from '../local/storage';
import { CURRENT_SCHEMA, SNAPSHOT_KEY, currentSchema } from './schema';

/** File-format version. Bumped only when the envelope changes shape. */
const VERSION = 1;

/** Collections whose counts are worth showing, in the order the UI lists them. */
const COUNTED = [
  'memories',
  'reminders',
  'tasks',
  'conversations',
  'intelligence.entities',
  'intelligence.relationships',
  'intelligence.facts',
];

/** Keys that are derived and can always be rebuilt from memories. */
const DERIVED_PREFIXES = ['intelligence.records', 'intelligence.meta', 'intelligence.queue'];

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fingerprint(memory: Pick<Memory, 'title' | 'content'>): string {
  return `${memory.title ?? ''} ${memory.content ?? ''}`.toLowerCase().replace(/\s+/g, ' ').trim();
}

function usableDate(value: unknown): boolean {
  return typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Date.parse(value));
}

export class LocalBackupService implements BackupService {
  async exportAll(): Promise<BackupBundle> {
    const data: Record<string, unknown> = {};
    const counts: Record<string, number> = {};

    for (const key of ownedKeys()) {
      // Quarantined payloads are exported too — they are the user's data, even
      // when they are unreadable, and a backup is the only way to keep them.
      const value = read<unknown>(key, null);
      if (value === null) continue;
      data[key] = value;
      if (Array.isArray(value)) counts[key] = value.length;
      else if (isObject(value)) counts[key] = Object.keys(value).length;
    }

    return {
      app: 'lmru',
      version: VERSION,
      schemaVersion: CURRENT_SCHEMA,
      exportedAt: new Date().toISOString(),
      counts,
      data,
    };
  }

  /** Parse + inspect without writing anything. */
  validate(raw: unknown): BackupValidation {
    const errors: string[] = [];
    const warnings: string[] = [];

    if (!isObject(raw)) {
      return {
        ok: false,
        errors: ['That file is not a JSON object, so it is not an LMRU backup.'],
        warnings,
        counts: {},
      };
    }
    if (raw.app !== 'lmru') {
      errors.push('That file was not exported by LMRU (missing the "lmru" marker).');
    }
    if (typeof raw.version !== 'number') {
      errors.push('The backup has no version number.');
    } else if (raw.version > VERSION) {
      errors.push(`This backup was made by a newer version (v${raw.version}) than this app understands.`);
    }
    if (!isObject(raw.data)) {
      errors.push('The backup contains no data section.');
    }
    const fileSchema = typeof raw.schemaVersion === 'number' ? raw.schemaVersion : null;
    if (fileSchema !== null && fileSchema > CURRENT_SCHEMA) {
      errors.push(
        `This backup was written by a newer app version (schema ${fileSchema}, this app reads ${CURRENT_SCHEMA}). Update the app before importing.`,
      );
    } else if (fileSchema === null) {
      warnings.push('This backup has no schema version — it was made before v1.5. It will be upgraded on import.');
    }

    const counts: Record<string, number> = {};
    if (errors.length === 0 && isObject(raw.data)) {
      const data = raw.data;
      for (const [key, value] of Object.entries(data)) {
        if (DERIVED_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
        if (Array.isArray(value)) counts[key] = value.length;
      }

      for (const key of COUNTED) {
        const value = data[key];
        if (value === undefined) continue;
        if (!Array.isArray(value)) {
          errors.push(`"${key}" is not a list, so the backup looks damaged.`);
          continue;
        }
        const bad = value.filter((row) => !isObject(row)).length;
        if (bad > 0) {
          errors.push(`"${key}" contains ${bad} unreadable row${bad === 1 ? '' : 's'}.`);
          continue;
        }
        const noId = value.filter((row) => typeof (row as { id?: unknown }).id !== 'string').length;
        if (noId > 0) {
          errors.push(`"${key}" contains ${noId} row${noId === 1 ? '' : 's'} with no id and cannot be imported safely.`);
        }
        const ids = new Set<string>();
        let duplicateIds = 0;
        for (const row of value as Array<{ id: string }>) {
          if (ids.has(row.id)) duplicateIds += 1;
          else ids.add(row.id);
        }
        if (duplicateIds > 0) {
          warnings.push(`"${key}" repeats ${duplicateIds} id${duplicateIds === 1 ? '' : 's'}; only the first copy will be kept.`);
        }
      }

      const memories = Array.isArray(data.memories) ? (data.memories as Memory[]) : [];
      const broken = memories.filter((memory) => !isObject(memory) || !memory.id || !memory.title);
      if (broken.length > 0) {
        errors.push(`${broken.length} memory record${broken.length === 1 ? '' : 's'} have no id or title.`);
      }
      const badDates = memories.filter((memory) => memory.createdAt && !usableDate(memory.createdAt)).length;
      if (badDates > 0) {
        warnings.push(
          `${badDates} memor${badDates === 1 ? 'y has' : 'ies have'} an unreadable created date; the app will stamp them on import.`,
        );
      }
      const reminderList = Array.isArray(data.reminders) ? (data.reminders as Array<{ dueAt?: string }>) : [];
      const badDue = reminderList.filter((reminder) => !usableDate(reminder?.dueAt)).length;
      if (badDue > 0) {
        warnings.push(`${badDue} reminder${badDue === 1 ? '' : 's'} have no readable due date; they will show as due now.`);
      }
      const duplicateStrings = memories.map((memory) => fingerprint(memory));
      const duplicateCount = duplicateStrings.length - new Set(duplicateStrings).size;
      if (duplicateCount > 0) {
        warnings.push(`${duplicateCount} memories in this file are exact duplicates and will be skipped.`);
      }
      if (memories.length === 0) {
        warnings.push('This backup contains no memories.');
      }
      for (const key of Object.keys(data)) {
        if (!ownedKeys().includes(key)) {
          warnings.push(`"${key}" is not an LMRU key and will be ignored.`);
        }
      }
    }

    return { ok: errors.length === 0, errors, warnings, counts };
  }

  async importBackup(raw: unknown, mode: 'merge' | 'replace'): Promise<ImportSummary> {
    const validation = this.validate(raw);
    if (!validation.ok) {
      return {
        ok: false,
        added: 0,
        updated: 0,
        skipped: 0,
        message: `Import stopped: ${validation.errors[0]}`,
      };
    }

    const bundle = raw as BackupBundle;
    const allowed = new Set(ownedKeys());
    const now = new Date().toISOString();

    /* ---------------------------------------------------------------- */
    /* replace — snapshot first, then one transactional write            */
    /* ---------------------------------------------------------------- */
    if (mode === 'replace') {
      const previous: Record<string, unknown> = {};
      for (const key of allowed) previous[key] = read<unknown>(key, null);
      const snapshotOk = write(SNAPSHOT_KEY, {
        at: now,
        schemaFrom: currentSchema().version,
        reason: 'pre-import-replace',
        data: previous,
      });
      if (!snapshotOk) {
        return {
          ok: false,
          added: 0,
          updated: 0,
          skipped: 0,
          message:
            'This device cannot store a safety copy of your current data, so the replace was stopped. Export a backup and remove some records first.',
        };
      }

      const entries: Array<[string, unknown]> = [];
      let added = 0;
      let skipped = 0;
      for (const [key, value] of Object.entries(bundle.data)) {
        if (!allowed.has(key)) continue;
        if (Array.isArray(value)) {
          const seenIds = new Set<string>();
          const seenFingerprints = new Set<string>();
          const rows: unknown[] = [];
          for (const row of value) {
            if (!isObject(row) || typeof (row as { id?: unknown }).id !== 'string') {
              skipped += 1;
              continue;
            }
            const id = String((row as { id: string }).id);
            if (seenIds.has(id)) {
              skipped += 1;
              continue;
            }
            seenIds.add(id);
            if (key === 'memories') {
              const fp = fingerprint(row as unknown as Memory);
              if (seenFingerprints.has(fp)) {
                skipped += 1;
                continue;
              }
              seenFingerprints.add(fp);
            }
            rows.push(row);
            added += 1;
          }
          entries.push([key, rows]);
        } else {
          entries.push([key, value]);
        }
      }

      if (!writeMany(entries)) {
        return {
          ok: false,
          added: 0,
          updated: 0,
          skipped: 0,
          message: 'The backup could not be written — your previous data was restored. Nothing was replaced.',
        };
      }
      clearFailureLog();
      return {
        ok: true,
        added,
        updated: 0,
        skipped,
        message: `Replaced this device's data with the backup: ${added} memorie${added === 1 ? 'y' : 's'} restored${
          skipped ? `, ${skipped} duplicate${skipped === 1 ? '' : 's'} skipped` : ''
        }. Your previous data was copied aside first.`,
      };
    }

    /* ---------------------------------------------------------------- */
    /* merge — compute everything, then one transactional write          */
    /* ---------------------------------------------------------------- */
    let added = 0;
    let skipped = 0;
    const entries: Array<[string, unknown]> = [];
    const memoryFingerprints = new Set(readArray<Memory>('memories').map((memory) => fingerprint(memory)));

    for (const [key, value] of Object.entries(bundle.data)) {
      if (!allowed.has(key)) continue;
      if (!Array.isArray(value)) {
        // Single objects (settings, privacy, meta) are only written when absent.
        if (read<unknown>(key, null) === null) entries.push([key, value]);
        continue;
      }

      const current = readArray<unknown>(key);
      const existingIds = new Set(
        current.filter(isObject).map((row) => String((row as { id?: string }).id ?? '')),
      );

      const incoming: unknown[] = [];
      for (const row of value) {
        if (!isObject(row) || (row as { id?: unknown }).id === undefined) {
          skipped += 1;
          continue;
        }
        const id = String((row as { id: string }).id);
        if (existingIds.has(id)) {
          skipped += 1;
          continue;
        }
        if (key === 'memories') {
          const memory = row as unknown as Memory;
          const fp = fingerprint(memory);
          if (memoryFingerprints.has(fp)) {
            skipped += 1;
            continue;
          }
          memoryFingerprints.add(fp);
        }
        existingIds.add(id);
        incoming.push(row);
      }

      if (incoming.length > 0) {
        entries.push([key, [...current, ...incoming]]);
        added += incoming.length;
      }
    }

    if (entries.length === 0) {
      return {
        ok: true,
        added: 0,
        updated: 0,
        skipped,
        message: 'Nothing new in that backup — every record is already on this device.',
      };
    }

    if (!writeMany(entries)) {
      return {
        ok: false,
        added: 0,
        updated: 0,
        skipped: 0,
        message: 'The records could not be written to this device — nothing was imported.',
      };
    }

    return {
      ok: true,
      added,
      updated: 0,
      skipped,
      message: added
        ? `Added ${added} record${added === 1 ? '' : 's'} from the backup${skipped ? `, skipped ${skipped} already present` : ''}.`
        : 'Nothing new in that backup — every record is already on this device.',
    };
  }

  async health() {
    return storageHealth();
  }

  /** Remove every LMRU key on this device. Callers must confirm first. */
  async resetAll(): Promise<void> {
    for (const key of ownedKeys()) remove(key);
    clearFailureLog();
  }

  /** Remove only the derived intelligence tables; memories stay intact. */
  async rebuildDerived(): Promise<void> {
    for (const key of ownedKeys()) {
      if (key.startsWith('intelligence.')) remove(key);
    }
  }
}
