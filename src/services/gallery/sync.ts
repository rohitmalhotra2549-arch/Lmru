/**
 * Reconciliation between the index and the gallery (P27).
 *
 * A scan only ever sees what exists. This module answers the other half: what
 * happened to the things that were indexed before and were not in this scan?
 *
 * Three states, kept apart on purpose:
 *
 *   · **deleted** — the provider says the id is gone;
 *   · **revoked** — the read failed because permission was withdrawn;
 *   · **inaccessible** — the read failed for any other reason (provider busy,
 *     file unreadable, phone under memory pressure).
 *
 * None of them deletes a memory. Revocation is not deletion, and an unreadable
 * file is not evidence that its photo was removed.
 */

import { loadIndex, saveIndex, vaultLocked } from './store';
import { mediaKey } from './types';
import type { GalleryProvider } from './types';

export interface ReconcileOptions {
  provider: GalleryProvider;
  /** How many stored ids to check in one pass. */
  batchSize?: number;
  onProgress?: (checked: number, total: number) => void;
}

export interface ReconcileResult {
  checked: number;
  deleted: number;
  revoked: number;
  inaccessible: number;
  restored: number;
  skipped: boolean;
  reason?: string;
}

/**
 * Check stored ids against the gallery and update their status.
 *
 * Deliberately serial and batched: this runs on a phone, over content URIs, and
 * a burst of 50 open queries is how you get an ANR. One at a time keeps the cost
 * of a "phone got hot" bug at zero.
 */
export async function reconcileIndex(options: ReconcileOptions): Promise<ReconcileResult> {
  if (vaultLocked()) {
    return { checked: 0, deleted: 0, revoked: 0, inaccessible: 0, restored: 0, skipped: true, reason: 'vault-locked' };
  }

  const index = loadIndex();
  const keys = Object.keys(index);
  const batch = Math.max(1, options.batchSize ?? 50);
  const ids = keys.slice(0, batch).map((key) => index[key].mediaId);

  let deleted = 0;
  let revoked = 0;
  let inaccessible = 0;
  let restored = 0;

  for (const mediaId of ids) {
    const key = mediaKey(mediaId);
    const record = index[key];
    if (!record) continue;
    const now = new Date().toISOString();
    try {
      const item = await options.provider.getItem(mediaId);
      if (item === null) {
        if (record.status !== 'deleted') {
          index[key] = { ...record, status: 'deleted', lastCheckedAt: now, error: { code: 'not-found', message: 'That photo is no longer in the gallery.', mediaId } };
          deleted += 1;
        }
      } else if (record.status !== 'indexed') {
        index[key] = { ...record, status: 'indexed', lastCheckedAt: now, error: null };
        restored += 1;
      } else {
        index[key] = { ...record, lastCheckedAt: now };
      }
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      const message = error instanceof Error ? error.message : 'That photo could not be checked.';
      if (code === 'permission-required') {
        if (record.status !== 'revoked') {
          index[key] = { ...record, status: 'revoked', lastCheckedAt: now, error: { code: 'permission-required', message, mediaId } };
          revoked += 1;
        }
      } else if (record.status !== 'inaccessible') {
        index[key] = { ...record, status: 'inaccessible', lastCheckedAt: now, error: { code: 'unavailable', message, mediaId } };
        inaccessible += 1;
      }
    }
  }

  saveIndex(index);
  options.onProgress?.(ids.length, keys.length);

  return { checked: ids.length, deleted, revoked, inaccessible, restored, skipped: false };
}

/** Human sentence for a status, used by the UI and the report. */
export const STATUS_COPY = {
  indexed: 'Readable at the last check',
  changed: 'Changed since it was indexed',
  inaccessible: 'Could not be read at the last check',
  deleted: 'No longer in the gallery',
  revoked: 'Hidden because gallery access was withdrawn',
} as const;
