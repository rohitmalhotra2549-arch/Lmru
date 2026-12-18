/**
 * Permission handling for phone sources.
 *
 * The interesting part of this file is `describePermissionOutcome()` — a pure
 * function that turns a raw Android permission result into the copy the UI
 * shows. It is deliberately platform-free, so the same wording is used by the
 * web build (where every Android permission answers `unsupported`) and by the
 * future Kotlin implementation, and so it can be unit-tested without a device.
 *
 * Rules:
 *   • `status()` never prompts — only `request()` may, and the UI calls it from
 *     a real tap.
 *   • Nothing is ever reported as granted because a button was pressed. On the
 *     web the honest answer to every Android permission is `unsupported`, with
 *     "Native Android integration required" attached.
 */

import type { PermissionManager, PermissionReport } from '../interfaces';
import type { NativePermissionState } from '../../types';

/** Plain-language names for the permissions a native build would need. */
export const PERMISSION_LABELS: Record<string, string> = {
  READ_MEDIA_IMAGES: 'photos and images',
  READ_MEDIA_VIDEO: 'video files',
  READ_MEDIA_AUDIO: 'audio files and recordings',
  READ_MEDIA_VISUAL_USER_SELECTED: 'the photos and videos you select',
  READ_CONTACTS: 'your contacts',
  READ_CALENDAR: 'your calendar events',
  READ_EXTERNAL_STORAGE: 'files on shared storage',
  POST_NOTIFICATIONS: 'notifications',
};

export function permissionLabel(permission: string): string {
  return PERMISSION_LABELS[permission] ?? permission.replace(/_/g, ' ').toLowerCase();
}

/**
 * Where a refused permission can be changed on Android. Rendered verbatim so
 * the user is never told to "check settings" without being told where.
 */
export const ANDROID_SETTINGS_PATH =
  'Android Settings → Apps → Let Me Remind You → Permissions';

export interface PermissionOutcome {
  state: NativePermissionState;
  /** Short headline for the outcome view. */
  title: string;
  /** One or two sentences the user can act on. */
  detail: string;
  /** True when the only fix is the Android build / Android settings. */
  nativeRequired: boolean;
  canOpenSettings: boolean;
  /** True when the UI should offer a file-picker fallback instead. */
  offerPickerFallback: boolean;
}

/**
 * Map a permission result to user-facing copy.
 *
 * `partial` is the Android 14 "Select photos and videos" grant: LMRU reads only
 * the items the user picked, and says so instead of pretending to have the
 * whole gallery.
 */
export function describePermissionOutcome(
  permission: string,
  state: NativePermissionState,
  context: { sourceName?: string; hasPickerFallback?: boolean } = {},
): PermissionOutcome {
  const what = permissionLabel(permission);
  const source = context.sourceName ?? 'this source';
  const fallback = Boolean(context.hasPickerFallback);

  switch (state) {
    case 'granted':
      return {
        state,
        title: 'Access granted',
        detail: `LMRU can now read ${what} from ${source}. It still only stores what you import, and nothing leaves this device.`,
        nativeRequired: false,
        canOpenSettings: true,
        offerPickerFallback: false,
      };
    case 'partial':
      return {
        state,
        title: 'Limited access granted',
        detail: `Android shared only the items you selected. LMRU will read those and nothing else — you can widen the selection in ${ANDROID_SETTINGS_PATH}.`,
        nativeRequired: false,
        canOpenSettings: true,
        offerPickerFallback: false,
      };
    case 'denied':
      return {
        state,
        title: 'Permission declined',
        detail: `LMRU can’t read ${what} without permission. You can allow it later in ${ANDROID_SETTINGS_PATH}.${fallback ? ' You can still import individual files instead.' : ''}`,
        nativeRequired: false,
        canOpenSettings: true,
        offerPickerFallback: fallback,
      };
    case 'permanently-denied':
      return {
        state,
        title: 'Permission blocked',
        detail: `Android will not ask again — the permission was turned off for this app. Re-enable it in ${ANDROID_SETTINGS_PATH}.${fallback ? ' Importing individual files still works.' : ''}`,
        nativeRequired: false,
        canOpenSettings: true,
        offerPickerFallback: fallback,
      };
    case 'prompt':
      return {
        state,
        title: 'Permission needed',
        detail: `LMRU hasn’t asked for ${what} yet. It only asks when you tap Connect, and you can decline.`,
        nativeRequired: false,
        canOpenSettings: false,
        offerPickerFallback: fallback,
      };
    case 'unsupported':
    default:
      return {
        state: 'unsupported',
        title: 'Native Android integration required',
        detail: `This browser cannot grant Android’s ${what} permission, so LMRU will not pretend it has it.${fallback ? ' You can import individual files instead — that path works today.' : ' This card stays inactive until the Android build exists.'}`,
        nativeRequired: true,
        canOpenSettings: false,
        offerPickerFallback: fallback,
      };
  }
}

const NATIVE_ONLY =
  /^(READ_MEDIA_|READ_CONTACTS|READ_CALENDAR|READ_EXTERNAL_STORAGE|ACCESS_MEDIA_LOCATION|POST_NOTIFICATIONS|MANAGE_EXTERNAL_STORAGE)/;

/**
 * Web implementation: it can request nothing, and it reports that honestly.
 *
 * There is deliberately no `getUserMedia`-style browser analogue here — Android
 * media/contacts/calendar permissions have no web equivalent, so the only
 * truthful answer is `unsupported`.
 */
export class LocalPermissionManager implements PermissionManager {
  async supported(): Promise<string[]> {
    return [];
  }

  async status(permission: string): Promise<PermissionReport> {
    return this.report(permission, false);
  }

  async request(permission: string): Promise<PermissionReport> {
    // Called from a real tap. Even so, nothing is granted, because nothing can be.
    return this.report(permission, true);
  }

  async openSettings(permission: string): Promise<{ opened: boolean; message: string }> {
    return {
      opened: false,
      message: `Deep links into Android settings need the native build. The path is ${ANDROID_SETTINGS_PATH} — ${permissionLabel(permission)} is listed under Permissions.`,
    };
  }

  private report(permission: string, requested: boolean): PermissionReport {
    const isNativePermission = NATIVE_ONLY.test(permission);
    const what = permissionLabel(permission);
    return {
      state: 'unsupported',
      detail: isNativePermission
        ? `Native Android integration required — ${permission} (${what}) can only be granted by Android.${requested ? ' Nothing was requested and nothing was granted.' : ''}`
        : `This build cannot request “${what}”.${requested ? ' Nothing was requested.' : ''}`,
      nativeRequired: true,
      canOpenSettings: false,
    };
  }
}
