/**
 * Local notification service.
 *
 * What is real in this build:
 *   • When the app is open and the browser has granted permission, a reminder
 *     that comes due fires a real browser notification (and lands in the in-app
 *     inbox).
 *
 * What is NOT implemented:
 *   • Background delivery. When the app is closed, nothing fires. There is no
 *     service worker and no OS-level scheduling here — that needs a native
 *     Android build (see `nativeRequirements`).
 *
 * The UI is expected to show `capability()` verbatim rather than promising more.
 */

import type { NotificationService } from '../interfaces';
import type { NotificationCapability, NotificationItem, NotificationResult } from '../../types';
import { nowISO, read, uid, write } from './storage';

const KEY = 'notifications';

const NATIVE_REQUIREMENTS = [
  'A native Android build with AlarmManager / WorkManager scheduling',
  'POST_NOTIFICATIONS runtime permission (Android 13+)',
  'SCHEDULE_EXACT_ALARM permission for exact reminder times',
  'A notification channel for reminders and one for tasks',
  'Boot-completed receiver so scheduled reminders survive a restart',
  'Battery-optimisation exemption guidance for reliable delivery',
];

/**
 * Nothing is seeded on first run: a brand-new user sees honest empty states.
 * Sample records are inserted explicitly through the demo-data service, and
 * every one of them carries `isDemo: true`.
 */
function load(): NotificationItem[] {
  return read<NotificationItem[]>(KEY, []);
}

function save(items: NotificationItem[]): void {
  write(KEY, items);
}

function browserNotification(): typeof Notification | null {
  if (typeof window === 'undefined') return null;
  const api = (window as unknown as { Notification?: typeof Notification }).Notification;
  return typeof api === 'function' ? api : null;
}

export class LocalNotificationService implements NotificationService {
  async list(): Promise<NotificationItem[]> {
    return [...load()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async markRead(id: string): Promise<void> {
    save(load().map((n) => (n.id === id ? { ...n, read: true } : n)));
  }

  async markAllRead(): Promise<void> {
    save(load().map((n) => ({ ...n, read: true })));
  }

  async unreadCount(): Promise<number> {
    return load().filter((n) => !n.read).length;
  }

  async capability(): Promise<NotificationCapability> {
    const api = browserNotification();
    if (!api) {
      return {
        browserSupported: false,
        permission: 'unsupported',
        foregroundOnly: true,
        backgroundScheduling: false,
        nativeRequirements: NATIVE_REQUIREMENTS,
      };
    }
    return {
      browserSupported: true,
      permission: api.permission,
      foregroundOnly: true,
      backgroundScheduling: false,
      nativeRequirements: NATIVE_REQUIREMENTS,
    };
  }

  async requestPermission(): Promise<NotificationCapability> {
    const api = browserNotification();
    if (!api) return this.capability();
    try {
      await api.requestPermission();
    } catch {
      // Denied or blocked — capability() reports the truth either way.
    }
    return this.capability();
  }

  async show(input: { title: string; body: string }): Promise<NotificationResult> {
    const api = browserNotification();

    // The in-app inbox always records the event, whatever the browser says.
    const items = load();
    items.push({
      id: uid('ntf'),
      title: input.title,
      body: input.body,
      type: 'reminder',
      read: false,
      createdAt: nowISO(),
    });
    save(items);

    if (!api) {
      return {
        shown: false,
        reason:
          'This browser does not support notifications. The reminder was added to your in-app inbox instead.',
      };
    }
    if (api.permission === 'denied') {
      return {
        shown: false,
        reason:
          'Notifications are blocked for this site. The reminder was added to your in-app inbox instead.',
      };
    }
    if (api.permission !== 'granted') {
      return {
        shown: false,
        reason:
          'Notification permission has not been granted yet. The reminder was added to your in-app inbox instead.',
      };
    }

    try {
      new api(input.title, { body: input.body, tag: `lmru-${input.title}` });
      return { shown: true, reason: 'Shown as a browser notification while the app was open.' };
    } catch {
      return {
        shown: false,
        reason:
          'The browser refused to display the notification. The reminder was added to your in-app inbox instead.',
      };
    }
  }
}
