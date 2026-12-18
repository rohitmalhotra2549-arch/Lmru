/**
 * Notification bridge.
 *
 * Android: a real notification channel plus the POST_NOTIFICATIONS runtime
 * permission (Android 13+). Combined with the alarm bridge, a notification can
 * fire while the app is closed.
 * Browser: the Notification API, which only fires while a tab is open — and the
 * capability report says exactly that instead of implying OS scheduling.
 */

import { callNative, nativeRuntime } from './bridge';
import {
  bridgeFail,
  bridgeOk,
  type BridgeResult,
  type NotificationActionTaken,
  type NotificationBridge,
  type NotificationCapabilityReport,
} from './types';

function browserCapability(): NotificationCapabilityReport {
  const api =
    typeof window !== 'undefined' && 'Notification' in window
      ? (window.Notification as unknown as { permission: NotificationPermission })
      : null;
  const permission: NotificationCapabilityReport['permission'] = !api
    ? 'unsupported'
    : api.permission === 'granted'
      ? 'granted'
      : api.permission === 'denied'
        ? 'permanently-denied'
        : 'prompt';
  return {
    permission,
    channelReady: false,
    channels: [],
    worksWhenClosed: false,
    minSdk: null,
    notes: [
      'In a browser, notifications only fire while a tab is open.',
      'The Android build adds a notification channel and POST_NOTIFICATIONS, so a scheduled reminder can fire with the app closed.',
    ],
  };
}

function validateReport(raw: unknown): NotificationCapabilityReport {
  const value = raw as Partial<NotificationCapabilityReport> | null;
  if (!value || typeof value.permission !== 'string') {
    throw new Error('the notification capability returned an unexpected shape');
  }
  return {
    permission: value.permission as NotificationCapabilityReport['permission'],
    channelReady: Boolean(value.channelReady),
    channels: Array.isArray(value.channels)
      ? value.channels.filter((name): name is string => typeof name === 'string')
      : [],
    worksWhenClosed: Boolean(value.worksWhenClosed),
    minSdk: value.minSdk ?? null,
    notes: value.notes ?? [],
  };
}

export const notificationBridge: NotificationBridge = {
  async capability(): Promise<BridgeResult<NotificationCapabilityReport>> {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return bridgeOk(browserCapability(), 'browser');
    return callNative<NotificationCapabilityReport>('notificationCapability', undefined, validateReport);
  },

  async requestPermission(): Promise<BridgeResult<NotificationCapabilityReport>> {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      if (typeof window === 'undefined' || !('Notification' in window)) {
        return bridgeOk(browserCapability(), 'browser');
      }
      try {
        await window.Notification.requestPermission();
      } catch {
        /* the capability read below reports the real outcome either way */
      }
      return bridgeOk(browserCapability(), 'browser');
    }
    return callNative<NotificationCapabilityReport>(
      'requestNotificationPermission',
      undefined,
      validateReport,
    );
  },

  async post(input) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      if (typeof window === 'undefined' || !('Notification' in window)) {
        return bridgeFail('unsupported', 'This browser has no notification support.', 'browser');
      }
      if (window.Notification.permission !== 'granted') {
        return bridgeFail('permission-denied', 'Notifications are not allowed in this browser.', 'browser');
      }
      new window.Notification(input.title, { body: input.body });
      return bridgeOk({ posted: true as const }, 'browser');
    }
    return callNative<{ posted: true }>(
      'postNotification',
      {
        title: input.title,
        body: input.body,
        id: input.id ?? null,
        route: input.route ?? null,
        alarmId: input.alarmId ?? null,
        actions: input.actions === true,
      },
      () => ({ posted: true as const }),
    );
  },

  /**
   * The route a notification tap asked for, handed over once.
   *
   * The screen is a string the app resolves ("reminders", "calendar",
   * "reminder:rem_1"); the notification itself therefore carries no personal text
   * beyond what the caller already put on it.
   */
  async pendingRoute() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return bridgeOk<string | null>(null, 'browser');
    return callNative<string | null>('pendingNotificationRoute', undefined, (raw) => {
      const value = (raw as { route?: string | null } | null)?.route;
      return typeof value === 'string' && value.trim() ? value.trim() : null;
    });
  },

  /** Snooze and Done presses made while the app was closed. Consumed once. */
  async takeActions() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return bridgeOk<NotificationActionTaken[]>([], 'browser');
    return callNative<NotificationActionTaken[]>('takeNotificationActions', undefined, (raw) => {
      const value = (raw as { actions?: { alarmId?: string; action?: string; atMs?: number }[] } | null)?.actions;
      if (!Array.isArray(value)) return [];
      return value
        .map((row) => ({
          alarmId: String(row.alarmId ?? ''),
          action: row.action === 'done' ? ('done' as const) : row.action === 'snooze' ? ('snooze' as const) : null,
          atMs: typeof row.atMs === 'number' ? row.atMs : 0,
        }))
        .filter((row): row is NotificationActionTaken => row.action !== null && row.alarmId !== '');
    });
  },

  async cancelAll() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return bridgeOk({ cancelled: true as const }, 'browser');
    return callNative<{ cancelled: true }>('cancelNotifications', undefined, () => ({
      cancelled: true as const,
    }));
  },
};
