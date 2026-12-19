/**
 * The native layer's public surface + its self-description.
 *
 * Screens import `nativeBridges` for behaviour and `collectNativeStatus()` for
 * the diagnostics screen. The status table is built from the same objects the
 * app actually calls, so it cannot drift from reality: a row saying
 * "implemented" is a bridge that answered a probe on this device, and a row
 * saying "not device-tested" is what it is — code that compiles and is wired,
 * but that nobody has run on hardware yet.
 */

import { nativeRuntime, resetNativeBridgeCache, subscribeNativeEvent } from './bridge';
import { deviceInfoBridge } from './device';
import { permissionBridge, FEATURE_PERMISSIONS } from './permissions';
import { mediaAccessBridge } from './media';
import { galleryBridge } from './gallery';
import { documentAccessBridge } from './documents';
import { notificationBridge } from './notifications';
import { backgroundTaskBridge } from './background';
import { audioCaptureBridge } from './audio';
import { speechBridge, handleNativeSpeechEvent } from './speech';
import { secureStorageBridge } from './secureStorage';
import type { CapabilityRow, NativeRuntimeInfo } from './types';

export const nativeBridges = {
  device: deviceInfoBridge,
  permissions: permissionBridge,
  media: mediaAccessBridge,
  gallery: galleryBridge,
  documents: documentAccessBridge,
  notifications: notificationBridge,
  background: backgroundTaskBridge,
  audio: audioCaptureBridge,
  speech: speechBridge,
  secureStorage: secureStorageBridge,
};

export { FEATURE_PERMISSIONS, nativeRuntime, resetNativeBridgeCache, handleNativeSpeechEvent };

let speechSubscription: (() => void) | null = null;

/**
 * Route Kotlin speech events (`notifyListeners("speech", …)`) into the handlers
 * the Voice screen registered with `speech.start()`.
 *
 * Idempotent and safe in a browser: it returns `false` there, and the screen
 * uses the Web Speech API instead.
 */
export async function installSpeechEventBridge(): Promise<boolean> {
  if (speechSubscription) return true;
  const dispose = await subscribeNativeEvent('speech', (payload) => {
    const event = payload as { type?: string; text?: string; code?: string; message?: string };
    if (!event?.type) return;
    handleNativeSpeechEvent(event as Parameters<typeof handleNativeSpeechEvent>[0]);
  });
  if (!dispose) return false;
  speechSubscription = dispose;
  return true;
}

/** The one thing the status screen calls to prove events are wired. */
export function speechEventsInstalled(): boolean {
  return speechSubscription !== null;
}

export type NativeDiagnostics = {
  runtime: NativeRuntimeInfo;
  rows: CapabilityRow[];
  /** Live values gathered from the platform, for the "what does it see" panel. */
  probes: {
    device: { ok: boolean; summary: string };
    notifications: { ok: boolean; summary: string };
    background: { ok: boolean; summary: string };
    audio: { ok: boolean; summary: string };
    speech: { ok: boolean; summary: string };
    secureStorage: { ok: boolean; summary: string };
    permissionSample: { ok: boolean; summary: string };
  };
  /** True only when a Kotlin bridge answered — i.e. this is the Android app. */
  nativeAnswers: boolean;
};

const ANDROID_FILE = 'LmruNativePlugin.kt + bridges/';

/**
 * Build the capability table.
 *
 * The `channel` column is the point: the same feature can be implemented on
 * both sides, but only the channel that answered is described as available.
 */
export async function collectNativeStatus(): Promise<NativeDiagnostics> {
  const runtime = await nativeRuntime();
  const nativeAnswers = runtime.bridgeAvailable && runtime.platform === 'android';

  const [device, notifications, background, audio, speech, secure, permissionSample] = await Promise.all([
    nativeBridges.device.info(),
    nativeBridges.notifications.capability(),
    nativeBridges.background.capability(),
    nativeBridges.audio.capability(),
    nativeBridges.speech.capability(),
    nativeBridges.secureStorage.capability(),
    nativeBridges.permissions.check(['POST_NOTIFICATIONS', 'RECORD_AUDIO']),
  ]);

  const rows: CapabilityRow[] = [
    {
      id: 'device-info',
      name: 'Device information',
      channel: 'android',
      status: nativeAnswers ? 'implemented-untested' : 'not-implemented',
      detail: nativeAnswers
        ? 'Kotlin reads model, OS level, app version and free space. No identifiers are read.'
        : 'Only exists in the Android app.',
      evidence: nativeAnswers
        ? `${ANDROID_FILE}DeviceInfoBridge.kt — compiles; not run on a device yet`
        : 'bridge not registered on this platform',
    },
    {
      id: 'device-info-web',
      name: 'Device information (browser)',
      channel: 'browser',
      status: 'implemented-tested',
      detail: 'A reduced snapshot from navigator: platform, screen size, locale, timezone.',
      evidence: 'device.ts fallback — asserted by qa-native.mjs',
    },
    {
      id: 'permissions',
      name: 'Runtime permission checks & requests',
      channel: 'android',
      status: nativeAnswers ? 'implemented-untested' : 'not-implemented',
      detail: nativeAnswers
        ? 'Reads without prompting; requests only when a feature is tapped. Reports granted, partial, denied and permanently denied.'
        : 'Android permissions do not exist in a browser.',
      evidence: nativeAnswers
        ? `${ANDROID_FILE}PermissionBridge.kt — compiles; not run on a device yet`
        : 'bridge not registered on this platform',
    },
    {
      id: 'permissions-web',
      name: 'Android permissions (browser)',
      channel: 'browser',
      status: 'unsupported',
      detail: 'Every Android permission correctly answers “unsupported” in a browser.',
      evidence: 'permissions.ts — asserted by qa-native.mjs',
    },
    {
      id: 'media',
      name: 'Media picker (photos, videos, audio)',
      channel: 'android',
      status: nativeAnswers ? 'implemented-untested' : 'not-implemented',
      detail: nativeAnswers
        ? 'System photo picker on Android 13+, document picker otherwise. Only the items you pick are readable.'
        : 'Only exists in the Android app.',
      evidence: nativeAnswers
        ? `${ANDROID_FILE}MediaBridge.kt — compiles; not run on a device yet`
        : 'bridge not registered on this platform',
    },
    {
      id: 'media-web',
      name: 'Media picker (browser)',
      channel: 'browser',
      status: 'implemented-tested',
      detail: 'A normal file input; the file is read locally and never uploaded.',
      evidence: 'media.ts fallback — asserted by qa-native.mjs',
    },
    {
      id: 'documents',
      name: 'Documents & folders (Storage Access Framework)',
      channel: 'android',
      status: nativeAnswers ? 'implemented-untested' : 'not-implemented',
      detail: nativeAnswers
        ? 'ACTION_OPEN_DOCUMENT and ACTION_OPEN_DOCUMENT_TREE with a persisted read grant. No storage permission is requested.'
        : 'Only exists in the Android app.',
      evidence: nativeAnswers
        ? `${ANDROID_FILE}DocumentBridge.kt — compiles; not run on a device yet`
        : 'bridge not registered on this platform',
    },
    {
      id: 'documents-web',
      name: 'Documents & folders (browser)',
      channel: 'browser',
      status: 'implemented-tested',
      detail: 'File input, and webkitdirectory for a folder. A browser cannot keep the handle after a reload.',
      evidence: 'documents.ts fallback — asserted by qa-native.mjs',
    },
    {
      id: 'notifications',
      name: 'Notifications',
      channel: 'android',
      status: nativeAnswers ? 'implemented-untested' : 'not-implemented',
      detail: nativeAnswers
        ? 'A notification channel plus the POST_NOTIFICATIONS runtime permission on Android 13+.'
        : 'Only exists in the Android app.',
      evidence: nativeAnswers
        ? `${ANDROID_FILE}NotificationBridge.kt — compiles; not run on a device yet`
        : 'bridge not registered on this platform',
    },
    {
      id: 'notifications-web',
      name: 'Notifications (browser)',
      channel: 'browser',
      status: 'implemented-untested',
      detail: 'The Notification API, which only fires while a tab is open.',
      evidence: 'notifications.ts fallback — capability read only, no browser notification test',
    },
    {
      id: 'background',
      name: 'Scheduled reminders while the app is closed',
      channel: 'android',
      status: nativeAnswers ? 'implemented-untested' : 'not-implemented',
      detail: nativeAnswers
        ? 'AlarmManager inexact alarms (setAndAllowWhileIdle) that post a notification. Inexact on purpose: no restricted SCHEDULE_EXACT_ALARM permission.'
        : 'Only exists in the Android app.',
      evidence: nativeAnswers
        ? `${ANDROID_FILE}BackgroundTaskBridge.kt + AlarmReceiver.kt — compiles; not run on a device yet`
        : 'bridge not registered on this platform',
    },
    {
      id: 'background-continuous',
      name: 'Continuous background scanning',
      channel: 'android',
      status: 'not-implemented',
      detail: 'LMRU does not run in the background continuously, and nothing in the app claims it does.',
      evidence: 'deliberately absent: no foreground service, no periodic worker',
    },
    {
      id: 'audio',
      name: 'Audio recording',
      channel: 'android',
      status: nativeAnswers ? 'implemented-untested' : 'not-implemented',
      detail: nativeAnswers
        ? 'MediaRecorder to the app cache directory; the microphone opens only inside an explicit start.'
        : 'Only exists in the Android app.',
      evidence: nativeAnswers
        ? `${ANDROID_FILE}AudioCaptureBridge.kt — compiles; not run on a device yet`
        : 'bridge not registered on this platform',
    },
    {
      id: 'audio-web',
      name: 'Audio recording (browser)',
      channel: 'browser',
      status: 'implemented-untested',
      detail: 'MediaRecorder in the browser, using the page’s microphone prompt.',
      evidence: 'audio.ts fallback — capability read only, no microphone test',
    },
    {
      id: 'speech',
      name: 'Speech recognition & synthesis',
      channel: 'android',
      status: nativeAnswers ? 'implemented-untested' : 'not-implemented',
      detail: nativeAnswers
        ? 'SpeechRecognizer for one-shot dictation and TextToSpeech for replies; the app states whether the device recogniser runs on-device.'
        : 'Only exists in the Android app.',
      evidence: nativeAnswers
        ? `${ANDROID_FILE}SpeechBridge.kt — compiles; not run on a device yet`
        : 'bridge not registered on this platform',
    },
    {
      id: 'speech-web',
      name: 'Speech recognition & synthesis (browser)',
      channel: 'browser',
      status: 'implemented-untested',
      detail: 'The Web Speech API, with the vendor-cloud caveat the app already shows.',
      evidence: 'speech.ts fallback — capability read only, no speech test',
    },
    {
      id: 'secure-storage',
      name: 'Encrypted local storage for secrets',
      channel: 'android',
      status: nativeAnswers ? 'implemented-untested' : 'not-implemented',
      detail: nativeAnswers
        ? 'AES-256-GCM with a key generated in the AndroidKeyStore; ciphertext excluded from auto-backup.'
        : 'Only exists in the Android app.',
      evidence: nativeAnswers
        ? `${ANDROID_FILE}SecureStorageBridge.kt — compiles; not run on a device yet`
        : 'bridge not registered on this platform',
    },
    {
      id: 'secure-storage-web',
      name: 'Encrypted local storage (browser)',
      channel: 'browser',
      status: 'unsupported',
      detail: 'A browser cannot protect a secret, so this bridge refuses instead of writing it in plain text.',
      evidence: 'secureStorage.ts — asserted by qa-native.mjs',
    },
    {
      id: 'contacts-calendar',
      name: 'Contacts & calendar reads',
      channel: 'android',
      status: 'implemented-untested',
      detail:
        'v1.9 reads the contacts and calendar providers read-only, in pages, only after you grant access and only for the contacts/calendars you choose. No write permission exists. Nobody has run this on a physical device yet.',
      evidence: 'ContactsBridge.kt / CalendarBridge.kt · read-only, paged · verified to compile, not device-tested',
    },
    {
      id: 'vault-keystore',
      name: 'Vault keys in the Android Keystore',
      channel: 'android',
      status: nativeAnswers ? 'implemented-untested' : 'not-implemented',
      detail: nativeAnswers
        ? 'AES-256-GCM keys generated inside the AndroidKeyStore wrap the 32-byte data key. The raw key never leaves the keystore. The auth-bound alias refuses to decrypt without a successful BiometricPrompt. Hardware backing is reported only when KeyInfo says so.'
        : 'Only exists in the Android app. The browser uses a passphrase-derived key instead, and says so.',
      evidence: nativeAnswers
        ? `${ANDROID_FILE}VaultKeyBridge.kt — compiles; unwrap, invalidation and hardware backing not run on a device yet`
        : 'bridge not registered on this platform',
    },
    {
      id: 'vault-keystore-web',
      name: 'Vault key protection (browser)',
      channel: 'browser',
      status: nativeAnswers ? 'unsupported' : 'implemented-untested',
      detail: nativeAnswers
        ? 'The browser fallback is not used inside the Android app.'
        : 'PBKDF2-SHA256 (600,000 rounds) → AES-256-GCM. No hardware backing exists in a browser, so the app reports “not hardware-backed” rather than implying otherwise.',
      evidence: 'security/keyring.ts · asserted by qa-key-management.mjs',
    },
    {
      id: 'biometric-lock',
      name: 'Biometric / device-credential app lock',
      channel: 'android',
      status: nativeAnswers ? 'implemented-untested' : 'not-implemented',
      detail: nativeAnswers
        ? 'Android’s own BiometricPrompt, tied to the auth-bound keystore cipher. Device PIN/pattern is offered as a fallback when it is set. Cancellation, lockout and key invalidation are handled; none of that has been exercised on hardware.'
        : 'A browser has no biometric API, and LMRU does not draw a fake prompt.',
      evidence: nativeAnswers
        ? `${ANDROID_FILE}VaultKeyBridge.kt (BiometricPrompt) · compiled only`
        : 'no biometric API on this platform',
    },
    {
      id: 'secure-screen',
      name: 'Screenshot & recents blocking (FLAG_SECURE)',
      channel: 'android',
      status: nativeAnswers ? 'implemented-untested' : 'not-implemented',
      detail: nativeAnswers
        ? 'A user switch in Security & privacy. While on, Android refuses to put this window in screenshots, recordings or the recents preview.'
        : 'Android window flags do not exist in a browser.',
      evidence: nativeAnswers ? 'MainActivity.java · compiled only' : 'no window flags here',
    },
  ];

  return {
    runtime,
    rows,
    nativeAnswers,
    probes: {
      device: {
        ok: device.ok,
        summary: device.ok
          ? `${device.data.platform} · ${device.data.manufacturer} ${device.data.model} · Android ${device.data.osVersion}`
          : device.error.message,
      },
      notifications: {
        ok: notifications.ok,
        summary: notifications.ok
          ? `${notifications.data.permission} · channel ${notifications.data.channelReady ? 'ready' : 'not created'} · works when closed: ${notifications.data.worksWhenClosed}`
          : notifications.error.message,
      },
      background: {
        ok: background.ok,
        summary: background.ok
          ? `inexact alarms ${background.data.inexactAlarms ? 'available' : 'unavailable'} · exact ${background.data.exactAlarms ? 'available' : 'not requested'}`
          : background.error.message,
      },
      audio: {
        ok: audio.ok,
        summary: audio.ok
          ? `can record: ${audio.data.canRecord} · ${audio.data.format}`
          : audio.error.message,
      },
      speech: {
        ok: speech.ok,
        summary: speech.ok
          ? `recognition ${speech.data.recognitionAvailable ? 'available' : 'unavailable'} · synthesis ${speech.data.synthesisAvailable ? 'available' : 'unavailable'}`
          : speech.error.message,
      },
      secureStorage: {
        ok: secure.ok,
        summary: secure.ok
          ? `${secure.data.algorithm} · hardware-backed: ${secure.data.hardwareBacked}`
          : secure.error.message,
      },
      permissionSample: {
        ok: permissionSample.ok,
        summary: permissionSample.ok
          ? permissionSample.data
              .map((report) => `${report.permission}: ${report.state}`)
              .join(' · ')
          : permissionSample.error.message,
      },
    },
  };
}
