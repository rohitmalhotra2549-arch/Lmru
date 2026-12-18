/**
 * The controller behind the Gallery screen (P28).
 *
 * Every value this file returns is either read from the phone right now or is
 * `null` with the reason attached. There is no default number, no placeholder
 * count and no optimistic "scanning…" — the screen renders absence as absence.
 *
 * The three seams it talks to already existed before this phase:
 *   · `gallery/permissions.ts` — the access ladder (P26),
 *   · `native/gallery.ts` — the seven MediaStore methods (P27),
 *   · `gallery/scanner.ts` — the resumable scan (P27).
 * Nothing here enumerates MediaStore itself; duplicating that would be a second
 * gallery engine, which is exactly what this phase must not build.
 */

import { nativeBridges } from '../native';
import type { GalleryCapabilityReport, PickedMedia } from '../native/types';
import {
  ACCESS_LABEL,
  GALLERY_OPTIONS,
  canStartScan,
  readGalleryAccess,
  requestGalleryAccess,
  type GalleryAccess,
} from './permissions';
import {
  cancelScan,
  pauseScan,
  resetScanControl,
  resumeScan,
  runScan,
  scanControlState,
  scanProgress,
} from './scanner';
import { indexStats, vaultLocked as storeVaultLocked, type IndexStats } from './store';
import type { GalleryScanProgress, GalleryScanSummary } from './types';
import { importStats, loadImports, type ImportStats, type PickedPhotoRecord } from './imports';

/** Why a reading is missing. Never rendered as a zero. */
export interface MissingReading {
  code: string;
  message: string;
}

export interface GalleryReadout {
  /** The access ladder as it stands now. */
  access: GalleryAccess;
  /** What Android says it can do — `null` in a browser, with `capabilityMissing` set. */
  capability: GalleryCapabilityReport | null;
  capabilityMissing: MissingReading | null;
  /** MediaStore's own count. `null` total means the provider refused to count. */
  count: number | null;
  countExact: boolean;
  countMissing: MissingReading | null;
  index: IndexStats;
  scan: GalleryScanProgress;
  control: { paused: boolean; cancelled: boolean; running: boolean };
  imports: PickedPhotoRecord[];
  importStats: ImportStats;
  vaultLocked: boolean;
}

function missing(code: string, message: string): MissingReading {
  return { code, message };
}

export async function readGalleryReadout(): Promise<GalleryReadout> {
  const access = await readGalleryAccess();

  let capability: GalleryCapabilityReport | null = null;
  let capabilityMissing: MissingReading | null = null;
  let count: number | null = null;
  let countExact = false;
  let countMissing: MissingReading | null = null;

  const cap = await nativeBridges.gallery.capability();
  if (cap.ok) {
    capability = cap.data;
  } else {
    capabilityMissing = missing(cap.error.code, cap.error.message);
  }

  // Counting is only attempted when the bridge says it can query. Asking anyway
  // would produce a permission error that looks like a broken bridge.
  if (capability?.canQuery) {
    const counted = await nativeBridges.gallery.count();
    if (counted.ok) {
      count = counted.data.total;
      countExact = counted.data.exact;
      if (count === null) {
        countMissing = missing('no-count', counted.data.note ?? 'The gallery did not return a count.');
      }
    } else {
      countMissing = missing(counted.error.code, counted.error.message);
    }
  } else if (capabilityMissing !== null) {
    // The same reason the capability failed: one honest sentence, not two.
    countMissing = capabilityMissing;
  } else {
    countMissing = missing(
      'no-permission',
      'No count yet — LMRU only counts photos once you have allowed access.',
    );
  }

  const scan = scanProgress();

  return {
    access,
    capability,
    capabilityMissing,
    count,
    countExact,
    countMissing,
    index: indexStats(),
    scan,
    control: scanControlState(),
    imports: loadImports(),
    importStats: importStats(),
    vaultLocked: storeVaultLocked(),
  };
}

/** Whether a scan may start, and the sentence to show if it may not. */
export function scanGate(access: GalleryAccess, readout: GalleryReadout): { ok: boolean; reason: string } {
  if (readout.vaultLocked) {
    return { ok: false, reason: 'The vault is locked, so the index cannot be written.' };
  }
  if (readout.capabilityMissing) {
    return { ok: false, reason: readout.capabilityMissing.message };
  }
  return canStartScan(access, { paused: readout.control.paused });
}

/**
 * Ask for the whole library. Only ever called from a tap — never on mount —
 * and the result may be `partial`: on Android 14 the dialog itself offers
 * "Select photos", and that answer is a success, not a failure.
 */
export async function askForGalleryAccess(): Promise<GalleryAccess> {
  return requestGalleryAccess();
}

export async function openAndroidAppSettings(): Promise<boolean> {
  const opened = await nativeBridges.permissions.openSettings();
  return opened.ok;
}

/** Start or continue a scan. Returns the scanner's own summary, unedited. */
export async function startGalleryScan(options: {
  maxItems?: number;
  pageSize?: number;
  onProgress?: (progress: GalleryScanProgress) => void;
} = {}): Promise<GalleryScanSummary> {
  resetScanControl();
  return runScan({
    pageSize: options.pageSize ?? 50,
    maxItems: options.maxItems,
    onProgress: options.onProgress,
  });
}

export function pauseGalleryScan(): void {
  pauseScan();
}

export function resumeGalleryScan(): boolean {
  return resumeScan();
}

export function cancelGalleryScan(): void {
  cancelScan();
}

/** Pick photos with the system picker. Multiple by default — the flow is "import". */
export async function pickPhotosFromDevice(multiple = true): Promise<
  { ok: true; items: PickedMedia[] } | { ok: false; code: string; message: string }
> {
  const picked = await nativeBridges.media.pick('images', { multiple });
  if (!picked.ok) return { ok: false, code: picked.error.code, message: picked.error.message };
  return { ok: true, items: picked.data };
}

export const ACCESS_COPY = ACCESS_LABEL;
export const ACCESS_OPTIONS = GALLERY_OPTIONS;

/** One line per scan status: what it means, in words that cannot flatter it. */
export const SCAN_STATUS_COPY = {
  idle: 'No scan has run yet on this device.',
  scanning: 'Scanning now.',
  paused: 'Paused. Your place is kept.',
  cancelled: 'Cancelled. What was already indexed is kept.',
  complete: 'Finished — the whole library was read.',
  partial: 'Stopped early. Run again to continue from where it stopped.',
  blocked: 'Blocked before it started.',
} as const;
