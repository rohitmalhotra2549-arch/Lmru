/**
 * The incremental gallery scanner (P27).
 *
 * One page at a time, newest photo first, resumable from a keyset cursor. The
 * rules it obeys, in the order it checks them:
 *
 *   1. **vault locked** → do not run, and do not read the index;
 *   2. **paused by the user** → do not run;
 *   3. **no permission** → do not query (the native bridge would refuse anyway);
 *   4. **cancelled** → stop at the next page boundary, never mid-write.
 *
 * It never promises a complete scan it did not finish: `status: 'complete'` is
 * only set when the provider reported no more pages *and* nothing failed. Any
 * early stop leaves `'partial'`, `'paused'` or `'cancelled'` with the cursor it
 * reached, so the next run continues rather than starting over. The cursor is
 * advanced only after a full page has been committed to the index.
 *
 * It does not OCR anything. That is the next phase, and this one must be able to
 * say "I found 412 photos and stored nothing about what is in them" truthfully.
 */

import { GalleryQueue } from './queue';
import { nativeGalleryProvider } from './provider';
import { base64ToBytes, decideIndexAction, fingerprintBytes, mergeRecord } from './dedupe';
import {
  indexStats,
  loadIndex,
  loadScanState,
  saveIndex,
  saveScanState,
  vaultLocked,
} from './store';
import type {
  GalleryProvider,
  GalleryScanError,
  GalleryScanProgress,
  GalleryScanSummary,
  GalleryIndexRecord,
} from './types';
import { mediaKey } from './types';

export interface ScanOptions {
  /** Defaults to the native provider; the suites pass a deterministic fake. */
  provider?: GalleryProvider;
  pageSize?: number;
  /** Stop after this many items — used to keep a manual scan bounded. */
  maxItems?: number;
  /**
   * Compute SHA-256 over each file. Off by default: it reads 1–12 MB per photo
   * and this phase must not turn a metadata scan into a multi-gigabyte read.
   */
  fingerprint?: boolean;
  onProgress?: (progress: GalleryScanProgress) => void;
}

interface ScanControl {
  paused: boolean;
  cancelled: boolean;
  running: boolean;
  blockingReason: string | null;
}

const control: ScanControl = { paused: false, cancelled: false, running: false, blockingReason: null };

export function pauseScan(): void {
  control.paused = true;
}

/** Un-pausing does not restart a scan by itself; call `runScan()` again. */
export function resumeScan(): boolean {
  if (!control.paused) return false;
  control.paused = false;
  return true;
}

export function cancelScan(): void {
  control.cancelled = true;
}

export function resetScanControl(): void {
  control.paused = false;
  control.cancelled = false;
  control.running = false;
  control.blockingReason = null;
}

export function scanControlState(): { paused: boolean; cancelled: boolean; running: boolean } {
  return { paused: control.paused, cancelled: control.cancelled, running: control.running };
}

/** Where the scan stands, including a count taken from the index. */
export function scanProgress(): GalleryScanProgress {
  const state = loadScanState();
  const stats = indexStats();
  return { ...state, indexedTotal: stats.total, currentPageItems: 0 };
}

function blocked(status: GalleryScanSummary['status'], reason: string, extra?: Partial<GalleryScanSummary>): GalleryScanSummary {
  saveScanState({ status, blockedReason: reason, lastScanAt: new Date().toISOString() });
  return {
    status,
    pagesProcessed: extra?.pagesProcessed ?? 0,
    itemsDiscovered: extra?.itemsDiscovered ?? 0,
    itemsSkipped: extra?.itemsSkipped ?? 0,
    itemsFailed: extra?.itemsFailed ?? 0,
    blockedReason: reason,
    errors: extra?.errors ?? [],
  };
}

/**
 * Run (or resume) a scan.
 *
 * Passing `reset: true` in `ScanOptions` is deliberately not supported: starting
 * over is `resetScanControl()` plus clearing the cursor through `store`, so a
 * caller cannot accidentally re-read a whole library by forgetting a flag.
 */
export async function runScan(options: ScanOptions = {}): Promise<GalleryScanSummary> {
  const provider = options.provider ?? nativeGalleryProvider();
  const pageSize = Math.min(Math.max(options.pageSize ?? 50, 1), 200);
  const maxItems = options.maxItems ?? Number.POSITIVE_INFINITY;

  if (control.running) {
    return blocked('blocked', 'A scan is already running.', {});
  }
  if (vaultLocked()) {
    return blocked('blocked', 'The vault is locked, so the gallery index cannot be read or written.', {});
  }
  if (control.paused) {
    return blocked('paused', 'Scanning is paused. Resume it to scan again.', {});
  }

  let capability;
  try {
    capability = await provider.capability();
  } catch (error) {
    return blocked('blocked', messageOf(error), {});
  }
  if (!capability.supported) {
    return blocked('blocked', 'This Android version does not offer scoped gallery access.', {});
  }
  if (!capability.canQuery) {
    return blocked('blocked', 'Gallery access has not been granted, so nothing was queried.', {});
  }

  control.running = true;
  control.cancelled = false;
  const startedAt = new Date().toISOString();
  const resume = loadScanState();
  const index = loadIndex();
  const errors: GalleryScanError[] = [];
  const queue = new GalleryQueue({ retries: 1 });
  const counters = {
    pages: 0,
    discovered: 0,
    skipped: 0,
    failed: 0,
  };

  // Resume from the stored cursor when the previous run stopped before seeing
  // the whole library. A completed scan starts again from the newest photo and
  // reconciles existing rows. Cancellation is also resumable: the last cursor
  // is written only after a whole page has been committed.
  const canResume =
    resume.status === 'partial' || resume.status === 'paused' || resume.status === 'cancelled';
  let cursor = canResume ? resume.cursor : null;
  let hasMore = true;
  let stopReason: string | null = null;

  saveScanState({
    status: 'scanning',
    startedAt,
    lastPermission: capability.partial ? 'partial' : 'full',
    blockedReason: null,
    cursor,
  });

  while (hasMore) {
    if (vaultLocked()) {
      stopReason = 'The vault locked during the scan, so it stopped at the last completed page.';
      break;
    }
    if (control.paused) {
      stopReason = 'Scanning was paused. The next run continues from here.';
      break;
    }
    if (control.cancelled) {
      stopReason = 'The scan was cancelled. The next run continues from here.';
      break;
    }
    if (counters.discovered >= maxItems) {
      stopReason = 'The scan reached its item limit.';
      break;
    }

    let page;
    try {
      page = await provider.queryPage(cursor, pageSize);
    } catch (error) {
      const code = codeOf(error);
      errors.push({ code, message: messageOf(error) });
      stopReason =
        code === 'permission-required'
          ? 'Gallery access was withdrawn during the scan, so it stopped.'
          : 'The gallery could not be read, so the scan stopped.';
      break;
    }

    if (page.items.length === 0 && !page.hasMore) {
      hasMore = false;
      break;
    }

    counters.pages += 1;

    for (const item of page.items) {
      const key = mediaKey(item.mediaId);
      const existing = index[key];
      const fingerprint = options.fingerprint ? await safeFingerprint(provider, item.mediaId, capability.maxImageBytes) : null;
      const decision = decideIndexAction(existing, item, fingerprint);

      if (!queue.accept({ key: `${key}:${counters.pages}`, run: async () => undefined })) {
        continue;
      }

      if (decision.action === 'skip') {
        counters.skipped += 1;
        continue;
      }

      try {
        // Same bytes, different MediaStore id: keep this row, but point it at the
        // first one so nothing downstream creates a second record for one photo.
        let duplicateOf: number | null = null;
        if (fingerprint) {
          const twin = Object.values(index).find(
            (record) => record.mediaId !== item.mediaId && record.fingerprint === fingerprint,
          );
          duplicateOf = twin ? (twin.duplicateOf ?? twin.mediaId) : null;
        }
        index[key] = mergeRecord(existing, item, fingerprint, new Date().toISOString(), duplicateOf);
        counters.discovered += 1;
      } catch (error) {
        counters.failed += 1;
        errors.push({ code: 'unavailable', message: messageOf(error), mediaId: item.mediaId });
      }
    }

    // One write per page: the index is sealed, and sealing 50 times per page
    // would be 50x the crypto for the same bytes.
    saveIndex(index);
    cursor = page.nextCursor;
    hasMore = Boolean(page.hasMore) && counters.discovered < maxItems;

    saveScanState({
      status: 'scanning',
      cursor,
      pagesProcessed: (canResume ? resume.pagesProcessed : 0) + counters.pages,
      itemsDiscovered: counters.discovered,
      itemsSkipped: counters.skipped,
      itemsFailed: counters.failed,
    });
    options.onProgress?.({
      ...loadScanState(),
      indexedTotal: Object.keys(index).length,
      currentPageItems: page.items.length,
    });

    if (counters.discovered >= maxItems) {
      stopReason = 'The scan reached its item limit.';
      break;
    }
  }

  control.running = false;

  const finishedCleanly = !hasMore && stopReason === null && counters.failed === 0 && !control.cancelled;
  const status: GalleryScanSummary['status'] = finishedCleanly
    ? 'complete'
    : control.cancelled
      ? 'cancelled'
      : control.paused
        ? 'paused'
        : 'partial';

  saveScanState({
    status,
    cursor,
    lastScanAt: new Date().toISOString(),
    blockedReason: stopReason,
    pagesProcessed: (canResume ? resume.pagesProcessed : 0) + counters.pages,
    itemsDiscovered: counters.discovered,
    itemsSkipped: counters.skipped,
    itemsFailed: counters.failed,
  });

  return {
    status,
    pagesProcessed: counters.pages,
    itemsDiscovered: counters.discovered,
    itemsSkipped: counters.skipped,
    itemsFailed: counters.failed,
    blockedReason: stopReason,
    errors,
  };
}

/** Read and hash one image, or report that it could not be read in full. */
async function safeFingerprint(
  provider: GalleryProvider,
  mediaId: number,
  maxImageBytes: number,
): Promise<string | null> {
  try {
    const bytes = await provider.readBytes(mediaId);
    if (bytes.sizeBytes > maxImageBytes) return null;
    return await fingerprintBytes(base64ToBytes(bytes.base64));
  } catch {
    // A photo that cannot be read is still indexed by id; it simply has no
    // fingerprint, which is recorded as `fingerprintKind: 'unavailable'`.
    return null;
  }
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'The gallery could not be read.';
}

function codeOf(error: unknown): GalleryScanError['code'] {
  const code = (error as { code?: string } | null)?.code;
  switch (code) {
    case 'permission-required':
    case 'unsupported':
    case 'not-found':
    case 'too-large':
    case 'invalid-argument':
    case 'unavailable':
      return code;
    default:
      return 'unavailable';
  }
}

export type { GalleryIndexRecord };
