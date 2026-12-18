/**
 * Native bridge contracts (v1.4) — the single vocabulary React and Kotlin share.
 *
 * Every bridge answers with the same envelope so a screen never has to guess
 * what happened:
 *
 *   { ok: true,  data }        the call ran
 *   { ok: false, error }       the call did not run, and why
 *
 * `error.code` is one of a closed set. There is no "silently ignored" outcome
 * and no bridge ever throws across the boundary.
 *
 * `source` says where the answer came from, which is the honesty rule for this
 * whole layer:
 *
 *   'android'  a real Kotlin implementation answered
 *   'browser'  the web fallback answered (the browser build, or a desktop)
 *   'none'     neither exists; the feature is genuinely unavailable here
 *
 * A feature is only ever described as active when `source === 'android'`.
 */

/** Where an answer came from. */
export type BridgeSource = 'android' | 'browser' | 'none';

export type BridgeErrorCode =
  | 'unavailable' /* the bridge itself does not exist on this platform */
  | 'unsupported' /* the platform exists but cannot do this */
  | 'permission-denied'
  | 'cancelled' /* the user closed the picker / dialog */
  | 'not-found'
  | 'failed'
  | 'timeout';

export interface BridgeError {
  code: BridgeErrorCode;
  /** One sentence, safe to show to the user. */
  message: string;
  /** Optional technical detail for the diagnostics screen. */
  detail?: string;
}

export interface BridgeOk<T> {
  ok: true;
  source: BridgeSource;
  data: T;
}

export interface BridgeFail {
  ok: false;
  source: BridgeSource;
  error: BridgeError;
}

export type BridgeResult<T> = BridgeOk<T> | BridgeFail;

export const bridgeOk = <T>(data: T, source: BridgeSource = 'android'): BridgeOk<T> => ({
  ok: true,
  source,
  data,
});

export const bridgeFail = (
  code: BridgeErrorCode,
  message: string,
  source: BridgeSource = 'none',
  detail?: string,
): BridgeFail => ({ ok: false, source, error: { code, message, ...(detail ? { detail } : {}) } });

/** Runtime facts about the shell the app is running in. */
export interface NativeRuntimeInfo {
  /** True only inside the Android app shell (Capacitor native platform). */
  isNative: boolean;
  platform: 'android' | 'ios' | 'web';
  /** True when the `LmruNative` plugin answered a probe call. */
  bridgeAvailable: boolean;
  pluginVersion: string | null;
  userAgent: string;
  /** Why the bridge is unavailable, when it is. */
  reason?: string;
}

/* ------------------------------------------------------------------ */
/* 1. Device                                                          */
/* ------------------------------------------------------------------ */

/**
 * Deliberately limited: no IMEI, no serial, no phone number, no accounts, no
 * unique hardware id. The app needs none of those, so the bridge cannot leak
 * them even if a screen asked.
 */
export interface DeviceSnapshot {
  platform: 'android' | 'ios' | 'web';
  osVersion: string;
  sdkInt: number | null;
  manufacturer: string;
  model: string;
  appVersionName: string;
  appVersionCode: number | null;
  deviceName: string | null;
  /** True when the OS looks like an emulator (a hint, not a guarantee). */
  emulatorLikely: boolean;
  locale: string;
  timezone: string;
  screenWidthDp: number | null;
  screenHeightDp: number | null;
  /** Free space in the app's own storage, in bytes. Coarse on purpose. */
  freeStorageBytes: number | null;
  /** Facts the app must never collect, listed so the UI can say so. */
  withheld: string[];
}

export interface DeviceInfoBridge {
  /** `source: 'browser'` returns a reduced snapshot from `navigator`. */
  info(): Promise<BridgeResult<DeviceSnapshot>>;
}

/* ------------------------------------------------------------------ */
/* 2. Permissions                                                     */
/* ------------------------------------------------------------------ */

export type NativePermissionState =
  | 'granted'
  | 'partial'
  | 'denied'
  | 'permanently-denied'
  | 'prompt'
  | 'unsupported';

/** The Android permissions this app can ever ask for. Nothing else exists. */
export type AndroidPermission =
  | 'READ_MEDIA_IMAGES'
  | 'READ_MEDIA_VIDEO'
  | 'READ_MEDIA_AUDIO'
  | 'READ_MEDIA_VISUAL_USER_SELECTED'
  | 'READ_CONTACTS'
  | 'READ_CALENDAR'
  | 'RECORD_AUDIO'
  | 'POST_NOTIFICATIONS';

export interface PermissionReport {
  permission: AndroidPermission;
  state: NativePermissionState;
  /** True when Android will not show the dialog again (user picked "Don't allow"). */
  permanentlyDenied: boolean;
  /** Android 14+: how many items the user granted, when the OS reports it. */
  selectedCount?: number;
  /** The OS version below which this permission does not exist. */
  minSdk?: number;
}

export interface PermissionBridge {
  /** Reads state without ever prompting. */
  check(permissions: AndroidPermission[]): Promise<BridgeResult<PermissionReport[]>>;
  /** Prompts. Only ever called from an explicit user tap. */
  request(permissions: AndroidPermission[]): Promise<BridgeResult<PermissionReport[]>>;
  canOpenSettings(): Promise<BridgeResult<boolean>>;
  openSettings(): Promise<BridgeResult<true>>;
}

/* ------------------------------------------------------------------ */
/* 3. Media                                                           */
/* ------------------------------------------------------------------ */

export type MediaKind = 'images' | 'videos' | 'audio';

export interface PickedMedia {
  /** Android content:// URI, or a browser object URL. */
  uri: string;
  displayName: string;
  mimeType: string;
  sizeBytes: number | null;
  /** True when the app may re-open this URI after a restart. */
  persisted: boolean;
  /** Only set by the browser fallback, where the bytes are already local. */
  browserPreviewUrl?: string;
}

export interface MediaAccessBridge {
  pick(kind: MediaKind, options?: { multiple?: boolean }): Promise<BridgeResult<PickedMedia[]>>;
}

/* ------------------------------------------------------------------ */
/* 3b. Gallery discovery (P27)                                        */
/* ------------------------------------------------------------------ */

/**
 * One image as MediaStore reports it.
 *
 * Every optional field is `| null` and stays null when the provider does not
 * give it — nothing here is filled with a default that would look like a fact.
 */
export interface GalleryMediaItem {
  mediaId: number;
  /** content://media/external/images/media/{id} — never a filesystem path. */
  contentUri: string;
  displayName: string | null;
  mimeType: string | null;
  width: number | null;
  height: number | null;
  sizeBytes: number | null;
  /** Seconds since epoch, as MediaStore defines them. */
  dateAdded: number | null;
  dateModified: number | null;
  dateTaken: number | null;
  relativePath: string | null;
  bucketName: string | null;
}

export interface GalleryCapabilityReport {
  /** False below Android 13: no scoped photo permission exists there. */
  supported: boolean;
  sdkInt: number;
  permissionState: NativePermissionState;
  canQuery: boolean;
  partial: boolean;
  pageSize: number;
  maxPageSize: number;
  maxImageBytes: number;
  collection: 'images';
  notes: string[];
}

export interface GalleryPageResult {
  items: GalleryMediaItem[];
  count: number;
  /** Keyset cursor of the last row on this page; null on an empty page. */
  nextCursor: string | null;
  hasMore: boolean;
  pageSize: number;
}

export interface GalleryCountResult {
  /** Null when the provider refused to count — the UI must not show a number then. */
  total: number | null;
  exact: boolean;
  note?: string;
}

export interface GalleryBytesResult {
  base64: string;
  sizeBytes: number;
  mimeType: string;
  /** Always false: an oversized image is refused, never truncated. */
  truncated: false;
}

export interface GalleryThumbnailResult {
  dataUri: string;
  width: number;
  height: number;
  bytes: number;
  sourceWidth: number;
  sourceHeight: number;
  downsampled: boolean;
}

export interface GalleryBridge {
  capability(): Promise<BridgeResult<GalleryCapabilityReport>>;
  permissionState(): Promise<BridgeResult<{ sdkInt: number; reports: PermissionReport[] }>>;
  count(): Promise<BridgeResult<GalleryCountResult>>;
  queryPage(cursor: string | null, limit: number): Promise<BridgeResult<GalleryPageResult>>;
  getItem(mediaId: number): Promise<BridgeResult<GalleryMediaItem>>;
  thumbnail(mediaId: number, maxPx: number): Promise<BridgeResult<GalleryThumbnailResult>>;
  readBytes(mediaId: number): Promise<BridgeResult<GalleryBytesResult>>;
}

/* ------------------------------------------------------------------ */
/* 4. Documents (Storage Access Framework)                            */
/* ------------------------------------------------------------------ */

export interface PickedDocument extends PickedMedia {
  /** Text content, only for small plain-text files the user picked. */
  text?: string;
  /** True when the text was truncated because the file was too large. */
  textTruncated?: boolean;
}

export interface PickedFolder {
  uri: string;
  displayName: string;
  persisted: boolean;
}

export interface DocumentAccessBridge {
  /**
   * `ACTION_OPEN_DOCUMENT` — single or multiple files, no storage permission
   * required, and the grant can be persisted for later re-reads.
   */
  pick(options?: { mimeTypes?: string[]; multiple?: boolean; readText?: boolean }): Promise<
    BridgeResult<PickedDocument[]>
  >;
  /** `ACTION_OPEN_DOCUMENT_TREE` — one folder the user chose, nothing wider. */
  pickFolder(): Promise<BridgeResult<PickedFolder>>;
  /** Give a persisted grant back when the user disconnects a source. */
  release(uri: string): Promise<BridgeResult<true>>;
}

/* ------------------------------------------------------------------ */
/* 5. Notifications                                                   */
/* ------------------------------------------------------------------ */

export interface NotificationCapabilityReport {
  /** Runtime permission state for POST_NOTIFICATIONS (Android 13+). */
  permission: NativePermissionState;
  /** True when a notification channel can be (or already is) created. */
  channelReady: boolean;
  /** Channels Android reports as created (v1.9). Empty in a browser. */
  channels?: string[];
  /** True when notifications can be posted while the app is closed. */
  worksWhenClosed: boolean;
  /** Android version gate for the runtime permission, when relevant. */
  minSdk: number | null;
  notes: string[];
}

export interface NotificationBridge {
  capability(): Promise<BridgeResult<NotificationCapabilityReport>>;
  requestPermission(): Promise<BridgeResult<NotificationCapabilityReport>>;
  post(input: NotificationInput): Promise<BridgeResult<{ posted: true }>>;
  cancelAll(): Promise<BridgeResult<{ cancelled: true }>>;
  /** The screen a notification tap asked for, consumed once. */
  pendingRoute(): Promise<BridgeResult<string | null>>;
  /** Snooze/Done presses made from a notification while the app was closed. */
  takeActions(): Promise<BridgeResult<NotificationActionTaken[]>>;
}

export interface NotificationInput {
  title: string;
  body: string;
  id?: number;
  atIso?: string;
  /** LMRU screen a tap should open, e.g. "reminders" or "reminder:rem_1". */
  route?: string;
  /** Adds Snooze and Done, which only exist when an alarm backs the reminder. */
  actions?: boolean;
  /** The alarm this notification belongs to, so its buttons can re-arm or cancel it. */
  alarmId?: string;
}

export interface NotificationActionTaken {
  alarmId: string;
  action: 'snooze' | 'done';
  atMs: number;
}

/* ------------------------------------------------------------------ */
/* 6. Background work                                                 */
/* ------------------------------------------------------------------ */

export interface BackgroundCapabilityReport {
  /**
   * Inexact alarms: no restricted permission is required, and Android may
   * shift the time by a few minutes in Doze.
   */
  inexactAlarms: boolean;
  /** Exact alarms need SCHEDULE_EXACT_ALARM, which LMRU does not request. */
  exactAlarms: boolean;
  /** Continuous background execution (a mini-service) is not offered. */
  continuousExecution: boolean;
  notes: string[];
}

export interface ScheduledBackgroundTask {
  id: string;
  atIso: string;
  title: string;
  body: string;
  /** LMRU screen a tap should open (v1.9). */
  route?: string;
  /** "this reminder, this occurrence" — one alarm per key, not three after a re-sync. */
  dedupeKey?: string;
}

export interface BackgroundTaskBridge {
  capability(): Promise<BridgeResult<BackgroundCapabilityReport>>;
  /** Schedules a notification for the given moment while the app is closed. */
  schedule(input: ScheduledBackgroundTask): Promise<BridgeResult<ScheduledBackgroundTask>>;
  cancel(id: string): Promise<BridgeResult<{ cancelled: true }>>;
  cancelAll(): Promise<BridgeResult<{ cancelled: number }>>;
  list(): Promise<BridgeResult<ScheduledBackgroundTask[]>>;
  /** Re-arm every stored alarm still ahead of now. Idempotent. */
  rearm(): Promise<BridgeResult<ReminderRearmReport>>;
  /** Move one scheduled reminder later (native side of snooze). */
  snooze(id: string, minutes: number): Promise<BridgeResult<{ id: string; atIso: string }>>;
}

export interface ReminderRearmReport {
  ok: boolean;
  restored: number;
  overdue: number;
  stored: number;
  reason?: string;
}

/* ------------------------------------------------------------------ */
/* 7. Audio capture                                                   */
/* ------------------------------------------------------------------ */

export interface AudioCapabilityReport {
  canRecord: boolean;
  permission: NativePermissionState;
  /** The format the recorder writes, stated instead of implied. */
  format: string;
  maxDurationMs: number;
}

export interface AudioSession {
  sessionId: string;
}

export interface AudioRecordingStatus {
  sessionId: string;
  recording: boolean;
  paused: boolean;
  /** Wall-clock length of the take so far, excluding paused time. */
  elapsedMs: number;
  /** 0–1 peak level of the most recent buffer; 0 when the platform gives none. */
  level: number;
  sizeBytes: number;
}

export interface AudioCaptureBridge {
  capability(): Promise<BridgeResult<AudioCapabilityReport>>;
  requestPermission(): Promise<BridgeResult<AudioCapabilityReport>>;
  start(): Promise<BridgeResult<AudioSession>>;
  /** Pause without losing the take. Reports `paused: false` when unsupported. */
  pause(sessionId: string): Promise<BridgeResult<AudioRecordingStatus>>;
  resume(sessionId: string): Promise<BridgeResult<AudioRecordingStatus>>;
  /** Polled while the meter is on screen; never opens the microphone itself. */
  status(sessionId: string): Promise<BridgeResult<AudioRecordingStatus>>;
  stop(sessionId: string): Promise<BridgeResult<{ filePath: string | null; durationMs: number; sizeBytes: number }>>;
  /** Deletes the temporary file and keeps nothing. */
  discard(sessionId: string): Promise<BridgeResult<true>>;
  delete(filePath: string): Promise<BridgeResult<true>>;
}

/* ------------------------------------------------------------------ */
/* 8. Speech                                                          */
/* ------------------------------------------------------------------ */

export interface SpeechCapabilityReport {
  /** A recognizer that can return text exists on this device. */
  recognitionAvailable: boolean;
  /** Live partial results are delivered while the user speaks. */
  partialResults: boolean;
  /** Text-to-speech is installed. */
  synthesisAvailable: boolean;
  /** True when recognition may leave the device (some engines are cloud-based). */
  mayUseNetwork: boolean;
  notes: string[];
}

export interface SpeechHandlers {
  onPartial?: (text: string) => void;
  onFinal?: (text: string) => void;
  onError?: (code: string, message: string) => void;
  onEnd?: () => void;
}

export interface SpeechRecognitionBridge {
  capability(): Promise<BridgeResult<SpeechCapabilityReport>>;
  start(handlers: SpeechHandlers, options?: { language?: string }): Promise<BridgeResult<{ started: true }>>;
  stop(): Promise<BridgeResult<{ stopped: true }>>;
  speak(text: string, options?: { rate?: number }): Promise<BridgeResult<{ spoken: true }>>;
  stopSpeaking(): Promise<BridgeResult<{ stopped: true }>>;
}

/* ------------------------------------------------------------------ */
/* 9. Secure storage                                                  */
/* ------------------------------------------------------------------ */

export interface SecureStorageReport {
  /** True only when a hardware-backed Keystore key is in use. */
  nativeSecureStore: boolean;
  hardwareBacked: boolean;
  algorithm: string;
  notes: string[];
}

/**
 * For secrets the app must hold (a future provider key, never a password).
 * The browser fallback is *refusal*, not `localStorage`: a secret must not be
 * quietly written in plain text because the platform cannot protect it.
 */
export interface SecureStorageBridge {
  capability(): Promise<BridgeResult<SecureStorageReport>>;
  get(key: string): Promise<BridgeResult<string | null>>;
  set(key: string, value: string): Promise<BridgeResult<true>>;
  remove(key: string): Promise<BridgeResult<true>>;
  keys(): Promise<BridgeResult<string[]>>;
}

/* ------------------------------------------------------------------ */
/* Status reporting (bridge 10, for the diagnostics screen)           */
/* ------------------------------------------------------------------ */

export type CapabilityStatus =
  | 'implemented-tested'
  | 'implemented-untested'
  | 'interface-only'
  | 'not-implemented'
  | 'unsupported';

export interface CapabilityRow {
  id: string;
  name: string;
  /** What the row is describing: the Kotlin implementation or the web path. */
  channel: 'android' | 'browser';
  status: CapabilityStatus;
  /** One sentence a non-engineer can act on. */
  detail: string;
  /** Human-readable evidence (file, test, or what is missing). */
  evidence: string;
}
