/**
 * Permission bridge.
 *
 * Two hard rules, both enforced here rather than in the screens:
 *
 *   1. `check()` never prompts. It only reads what the OS already decided.
 *   2. `request()` is a pass-through to Android and is only called from an
 *      explicit user tap on the feature that needs it. There is no onboarding
 *      bulk request anywhere in the app: `FEATURE_PERMISSIONS` is consumed by
 *      the individual screens, one feature at a time.
 *
 * In a browser every Android permission is `unsupported` — the same answer the
 * app has always given — so no screen can show a permission as granted when a
 * button was merely pressed.
 */

import { callNative } from './bridge';
import {
  bridgeFail,
  type AndroidPermission,
  type BridgeResult,
  type PermissionBridge,
  type PermissionReport,
} from './types';

/** Feature → the exact permissions that feature may ask for. */
export const FEATURE_PERMISSIONS: Record<string, AndroidPermission[]> = {
  photos: ['READ_MEDIA_IMAGES'],
  videos: ['READ_MEDIA_VIDEO'],
  audio: ['READ_MEDIA_AUDIO'],
  contacts: ['READ_CONTACTS'],
  calendar: ['READ_CALENDAR'],
  microphone: ['RECORD_AUDIO'],
  notifications: ['POST_NOTIFICATIONS'],
};

/** Android API level a permission first appears on, for honest copy. */
export const PERMISSION_MIN_SDK: Partial<Record<AndroidPermission, number>> = {
  READ_MEDIA_IMAGES: 33,
  READ_MEDIA_VIDEO: 33,
  READ_MEDIA_AUDIO: 33,
  READ_MEDIA_VISUAL_USER_SELECTED: 34,
  POST_NOTIFICATIONS: 33,
};

function validateReports(raw: unknown): PermissionReport[] {
  const list = (raw as { reports?: unknown })?.reports ?? raw;
  if (!Array.isArray(list)) throw new Error('permission call returned no list');
  return list.map((entry) => {
    const item = entry as Partial<PermissionReport>;
    if (typeof item.permission !== 'string' || typeof item.state !== 'string') {
      throw new Error('permission report was missing its permission or state');
    }
    return {
      permission: item.permission as AndroidPermission,
      state: item.state as PermissionReport['state'],
      permanentlyDenied: Boolean(item.permanentlyDenied),
      selectedCount: typeof item.selectedCount === 'number' ? item.selectedCount : undefined,
      minSdk: PERMISSION_MIN_SDK[item.permission as AndroidPermission],
    };
  });
}

function unsupportedReport(permissions: AndroidPermission[]): PermissionReport[] {
  return permissions.map((permission) => ({
    permission,
    state: 'unsupported' as const,
    permanentlyDenied: false,
    minSdk: PERMISSION_MIN_SDK[permission],
  }));
}

export const permissionBridge: PermissionBridge = {
  async check(permissions) {
    const result = await callNative<PermissionReport[]>('permissionState', { permissions }, validateReports);
    if (result.ok) return result;
    // A browser is not an error state: every Android permission is simply
    // unsupported there, and the UI already knows how to say that.
    return { ok: true, source: 'browser', data: unsupportedReport(permissions) };
  },

  async request(permissions) {
    const result = await callNative<PermissionReport[]>('requestPermission', { permissions }, validateReports);
    if (result.ok) return result;
    return { ok: true, source: 'browser', data: unsupportedReport(permissions) };
  },

  async canOpenSettings() {
    const result = await callNative<boolean>('canOpenAppSettings', undefined, (raw) => {
      // Kotlin answers `{ value: boolean }`; anything else is a broken build,
      // not a silent "yes".
      const value = (raw as { value?: unknown } | null)?.value;
      if (typeof value !== 'boolean') throw new Error('the settings check returned no answer');
      return value;
    });
    return result.ok ? result : bridgeFail('unsupported', 'Browser settings are managed by you, not by the app.', 'browser');
  },

  async openSettings(): Promise<BridgeResult<true>> {
    const result = await callNative<true>('openAppSettings', undefined, (raw) => {
      const opened = (raw as { opened?: unknown } | null)?.opened;
      if (opened !== true) throw new Error('the system settings screen did not open');
      return true as const;
    });
    return result.ok ? result : bridgeFail('unsupported', 'Browser settings are managed by you, not by the app.', 'browser');
  },
};

/** True when every report came back granted (or partially granted). */
export function allGranted(reports: PermissionReport[]): boolean {
  return reports.every((report) => report.state === 'granted' || report.state === 'partial');
}

/** The permission state most worth showing for a feature, worst case first. */
export function worstState(reports: PermissionReport[]): PermissionReport['state'] {
  const order: PermissionReport['state'][] = [
    'permanently-denied',
    'denied',
    'unsupported',
    'prompt',
    'partial',
    'granted',
  ];
  for (const state of order) {
    if (reports.some((report) => report.state === state)) return state;
  }
  return 'prompt';
}
