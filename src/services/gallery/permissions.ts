/**
 * Gallery access levels (P26, Phase 2).
 *
 * Android's photo access is not one permission, it is a ladder:
 *
 *   · API 33+  READ_MEDIA_IMAGES granted        → the whole photo library
 *   · API 34+  READ_MEDIA_VISUAL_USER_SELECTED  → exactly the photos the user ticked
 *   · API 13+  system photo picker              → whatever the user hands over, once
 *   · API ≤32  nothing this app will ask for    → picker only, by policy
 *
 * The last line is the important one. On Android 12 and below, reading other
 * apps' photos requires READ_EXTERNAL_STORAGE, which this app has refused to
 * declare since v1.7 (see the manifest's "Deliberately absent" list and
 * `scripts/verify-native-contract.mjs`, which fails the build if it appears).
 * So on those devices the honest answer is "picker only", not "denied".
 */

import { nativeBridges } from '../native';
import type { AndroidPermission, PermissionReport } from '../native/types';

/** What the app is allowed to do with the gallery right now. */
export type GalleryAccessLevel =
  | 'full' // whole library, stable across restarts
  | 'partial' // a subset the user picked, stable on API 34+
  | 'picker' // nothing granted; only what the user hands over per pick
  | 'denied' // asked and refused
  | 'permanently-denied' // refused with "Don't allow"; only Settings can change it
  | 'unavailable'; // no native layer at all (browser), or no media on this platform

export interface GalleryAccess {
  level: GalleryAccessLevel;
  /** True only when a MediaStore query over the permitted library is allowed. */
  canScanGallery: boolean;
  /** Always true — the system picker never needs a permission. */
  canUsePicker: boolean;
  /** True when the OS can be asked again (so the UI may show a button). */
  canRequest: boolean;
  /** True when only Settings can change the answer. */
  mustOpenSettings: boolean;
  /** Android API level, or null when unknown (browser). */
  sdkInt: number | null;
  /** Why this is the level, in one sentence the UI can show verbatim. */
  reason: string;
  /** What the user can do about it, in one sentence. */
  nextStep: string;
  /** Reports the ladder was computed from, for the "inspect" view. */
  reports: PermissionReport[];
}

export interface GalleryAccessInput {
  native: boolean;
  sdkInt: number | null;
  platform: 'android' | 'ios' | 'web' | null;
  reports: PermissionReport[];
}

/** The API level that introduced scoped media permissions. */
export const MEDIA_PERMISSION_SDK = 33;
/** The API level that introduced "Select photos" (partial access). */
export const PARTIAL_ACCESS_SDK = 34;

function find(reports: PermissionReport[], permission: AndroidPermission): PermissionReport | null {
  return reports.find((r) => r.permission === permission) ?? null;
}

/**
 * Pure mapping from permission reports to an access level.
 *
 * Kept separate from the bridge call so the ladder can be tested exhaustively in
 * a browser, with every combination of reports — including the combinations a
 * phone will produce but no test device here can.
 */
export function computeGalleryAccess(input: GalleryAccessInput): GalleryAccess {
  const base = { reports: input.reports, sdkInt: input.sdkInt };

  if (!input.native || input.platform !== 'android') {
    return {
      ...base,
      level: 'unavailable',
      canScanGallery: false,
      canUsePicker: true,
      canRequest: false,
      mustOpenSettings: false,
      reason:
        input.platform === 'ios'
          ? 'iOS is not supported by this build — the native layer is Android only.'
          : 'Running in a browser. There is no photo library to scan here; use “Choose photos” to pick files.',
      nextStep: 'Open LMRU on the Android phone to scan the gallery.',
    };
  }

  const sdk = input.sdkInt;
  const images = find(input.reports, 'READ_MEDIA_IMAGES');
  const selected = find(input.reports, 'READ_MEDIA_VISUAL_USER_SELECTED');

  // Android 12 and below: the only way to read the library is a permission this
  // app refuses to hold. Say so instead of pretending the user denied anything.
  if (sdk !== null && sdk < MEDIA_PERMISSION_SDK) {
    return {
      ...base,
      level: 'picker',
      canScanGallery: false,
      canUsePicker: true,
      canRequest: false,
      mustOpenSettings: false,
      reason: `This phone runs Android ${sdk} (API ${sdk}). Reading the whole gallery there needs a storage permission LMRU deliberately does not request, so scanning is not offered on this version.`,
      nextStep: 'Use “Choose photos” — the picker works on any Android version and needs no permission.',
    };
  }

  if (images?.state === 'granted') {
    return {
      ...base,
      level: 'full',
      canScanGallery: true,
      canUsePicker: true,
      canRequest: true,
      mustOpenSettings: false,
      reason: 'LMRU can read the photos and screenshots in your gallery.',
      nextStep: 'Scanning only happens when you start it, or when a scheduled scan is on.',
    };
  }

  // API 34+ subset grant. `partial` on the images report comes from the bridge's
  // own mapping; the explicit selected-report branch covers the case where the
  // OS reports the subset permission but the images report was read separately.
  // Partial access only exists on API 34+. A `partial` report from an older
  // version would mean the bridge invented a state, so it is not honoured here —
  // the ladder falls through to the picker rather than trusting it.
  const partialSupported = sdk !== null && sdk >= PARTIAL_ACCESS_SDK;
  const partialReport =
    partialSupported && (images?.state === 'partial' || selected?.state === 'granted');
  if (partialReport) {
    return {
      ...base,
      level: 'partial',
      canScanGallery: true,
      canUsePicker: true,
      canRequest: true,
      mustOpenSettings: false,
      reason:
        'You chose specific photos to share with LMRU. It can read those, and nothing else in your gallery.',
      nextStep: 'Pick more photos any time — the selection is yours to change.',
    };
  }

  if (images?.state === 'permanently-denied' || selected?.state === 'permanently-denied') {
    return {
      ...base,
      level: 'permanently-denied',
      canScanGallery: false,
      canUsePicker: true,
      canRequest: false,
      mustOpenSettings: true,
      reason: 'Gallery access was refused with “Don’t allow”, so Android will not show the dialog again.',
      nextStep: 'You can change it in Android Settings → Apps → Let Me Remind You → Photos and videos.',
    };
  }

  if (images?.state === 'denied' || images?.state === 'prompt' || images === null) {
    const asked = images?.state === 'denied';
    return {
      ...base,
      level: asked ? 'denied' : 'picker',
      canScanGallery: false,
      canUsePicker: true,
      canRequest: true,
      mustOpenSettings: false,
      reason: asked
        ? 'Gallery access was refused. Nothing in your photos has been read.'
        : 'LMRU has not asked for gallery access yet. Until you allow it, it can only see photos you pick.',
      nextStep: asked
        ? 'You can allow it later — or keep using “Choose photos”, which needs no permission.'
        : 'Allow full access to let LMRU find bills, receipts and screenshots you already saved.',
    };
  }

  // `unsupported` on a modern Android would mean the OS has no such permission.
  return {
    ...base,
    level: 'picker',
    canScanGallery: false,
    canUsePicker: true,
    canRequest: false,
    mustOpenSettings: false,
    reason: 'This Android version does not offer a gallery permission LMRU can use.',
    nextStep: 'Use “Choose photos” — it works everywhere.',
  };
}

/** The two options the permission screen offers, and exactly what each allows. */
export interface GalleryAccessOption {
  id: 'selected' | 'full';
  title: string;
  allows: string[];
  doesNotAllow: string[];
  availableWhen: string;
}

export const GALLERY_OPTIONS: GalleryAccessOption[] = [
  {
    id: 'selected',
    title: 'Selected photos only',
    allows: [
      'LMRU reads the photos and screenshots you pick, one batch at a time',
      'You can add more later; the selection is always yours',
      'Works on every Android version, and needs no gallery permission',
    ],
    doesNotAllow: [
      'It cannot see anything you did not pick',
      'It cannot notice a new screenshot on its own',
    ],
    availableWhen: 'Always.',
  },
  {
    id: 'full',
    title: 'Your whole gallery',
    allows: [
      'LMRU finds bills, receipts, tickets and screenshots you already saved',
      'New photos can be picked up by a scan you allow',
      'Only image files are read — never video, audio, messages or other apps’ data',
    ],
    doesNotAllow: [
      'It never copies your photos out of the gallery or deletes them',
      'It never sends them anywhere; everything is processed on this phone',
      'It cannot read photos in other apps’ private storage',
    ],
    availableWhen: 'Android 13 or newer. On Android 14+ you can choose “Select photos” instead.',
  },
];

export const ACCESS_LABEL: Record<GalleryAccessLevel, string> = {
  full: 'Whole gallery',
  partial: 'Selected photos',
  picker: 'Choose photos only',
  denied: 'Not allowed',
  'permanently-denied': 'Blocked in Settings',
  unavailable: 'Not available here',
};

/** Whether a scan may start at all, given access and user settings. */
export function canStartScan(access: GalleryAccess, settings: { paused: boolean }): {
  ok: boolean;
  reason: string;
} {
  if (settings.paused) return { ok: false, reason: 'Scanning is paused. Resume it to scan again.' };
  if (!access.canScanGallery) return { ok: false, reason: access.reason };
  return { ok: true, reason: 'Ready to scan.' };
}


/* ------------------------------------------------------------------ */
/* Bridge-backed reads. Pure mapping above; these two functions are   */
/* the only places that touch Android, and neither ever prompts by    */
/* itself — `requestGalleryAccess()` must be called from a tap.       */
/* ------------------------------------------------------------------ */

const GALLERY_PERMISSIONS: AndroidPermission[] = [
  'READ_MEDIA_IMAGES',
  'READ_MEDIA_VISUAL_USER_SELECTED',
];

/** Read the current level. Never prompts. */
export async function readGalleryAccess(): Promise<GalleryAccess> {
  const [device, checked] = await Promise.all([
    nativeBridges.device.info().catch(() => null),
    nativeBridges.permissions.check(GALLERY_PERMISSIONS).catch(() => null),
  ]);

  const snapshot = device && device.ok ? device.data : null;
  const reports = checked && checked.ok ? checked.data : [];

  return computeGalleryAccess({
    native: snapshot !== null && snapshot.platform === 'android',
    platform: snapshot ? snapshot.platform : null,
    sdkInt: snapshot ? snapshot.sdkInt : null,
    reports,
  });
}

/**
 * Ask for the whole gallery. Only from an explicit tap.
 *
 * Returns the level that applies *after* the dialog, which may be `full`,
 * `partial` (Android 14 "Select photos"), `denied` or `permanently-denied` — the
 * caller must render all four, not treat anything but `full` as an error.
 */
export async function requestGalleryAccess(): Promise<GalleryAccess> {
  const requested = await nativeBridges.permissions
    .request(['READ_MEDIA_IMAGES'])
    .catch(() => null);
  if (requested && !requested.ok) {
    const current = await readGalleryAccess();
    return { ...current, reason: requested.error.message };
  }
  return readGalleryAccess();
}
