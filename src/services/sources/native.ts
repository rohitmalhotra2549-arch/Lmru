/**
 * Native (Kotlin/Android) sources bridge — a prepared contract, NOT an
 * implementation.
 *
 * Nothing in this file runs in the web build. It exists so the Android phase has
 * an agreed shape, and so the app can be precise about what is missing: media
 * permissions, the Storage Access Framework, contacts and calendar providers all
 * live behind these methods.
 *
 * The web equivalent is the local implementation in this folder, which answers
 * `unsupported` for every native permission rather than inventing a grant.
 */

import type { NativePermissionState } from '../../types';

/** Result of an Android runtime permission request, partial grants included. */
export interface NativePermissionResult {
  permission: string;
  state: NativePermissionState;
  /** True when Android will no longer show a dialog (user chose "Don't allow"). */
  shouldShowRationale: boolean;
  /** Android 14+: the user selected individual items. */
  selectedCount?: number;
}

/**
 * Media + contact + calendar permissions via `ActivityCompat.requestPermissions`.
 *
 * `checkSelfPermission` must be used for reads: a native build may never prompt
 * without an explicit user tap on Connect.
 */
export interface AndroidPermissionBridge {
  check(permission: string): Promise<NativePermissionState>;
  request(permission: string): Promise<NativePermissionResult>;
  /** True when the OS can deep-link into this app's permission page. */
  canOpenAppSettings(): Promise<boolean>;
  openAppSettings(): Promise<void>;
}

/**
 * Scoped-storage access for documents.
 *
 * Uses the Storage Access Framework: `ACTION_OPEN_DOCUMENT` /
 * `ACTION_OPEN_DOCUMENT_TREE` with
 * `takePersistableUriPermission(uri, FLAG_GRANT_READ_URI_PERMISSION)`.
 * No `MANAGE_EXTERNAL_STORAGE` and no whole-filesystem scanning, ever.
 */
export interface AndroidDocumentPickerBridge {
  openFiles(options: { mimeTypes: string[]; multiple: boolean }): Promise<{
    uris: { uri: string; displayName: string; size: number; mimeType: string }[];
  }>;
  openFolder(): Promise<{ treeUri: string | null; displayName?: string }>;
  /** Release a persisted grant when the user disconnects the source. */
  releasePermission(uri: string): Promise<void>;
}

/** Contacts / calendar providers, read-only. */
export interface AndroidProviderBridge {
  queryContacts(): Promise<{ id: string; displayName: string; phones: string[]; birthday?: string }[]>;
  queryEvents(range: { fromIso: string; toIso: string }): Promise<
    { id: string; title: string; startIso: string; endIso: string; location?: string }[]
  >;
}

/** Media rows from `MediaStore`, always filtered by the granted scope. */
export interface AndroidMediaBridge {
  queryImages(limit: number): Promise<{ id: string; displayName: string; takenAt?: string; size: number }[]>;
  queryVideos(limit: number): Promise<{ id: string; displayName: string; durationMs: number; size: number }[]>;
  queryAudio(limit: number): Promise<{ id: string; displayName: string; durationMs: number; size: number }[]>;
}

/** What the Android build still has to provide, verbatim in the UI. */
export const NATIVE_SOURCE_REQUIREMENTS: string[] = [
  'Android app (Kotlin) with RECORD_AUDIO-free, read-only media access declared in the manifest.',
  'Runtime permission requests (READ_MEDIA_IMAGES / VIDEO / AUDIO, READ_CONTACTS, READ_CALENDAR) triggered only by a tap on Connect.',
  'Handling of Android 14 partial media access and “Don’t allow” (permanently denied), with a deep link to app settings.',
  'Storage Access Framework for documents and folders — no MANAGE_EXTERNAL_STORAGE, no full-device scanning.',
  'MediaStore queries filtered by the granted scope, with a stable MediaStore id used to prevent duplicate imports.',
  'Persisted URI permissions released when a source is disconnected.',
  'Contacts and CalendarContract providers read-only, with a visible per-source pause.',
  'A SourceConnectionManager/PermissionManager implementation registered in ServiceRegistry so no screen changes.',
];

/** Future online integrations — official APIs only. */
export const OAUTH_REQUIREMENTS: Record<string, string[]> = {
  'google-account': ['Google OAuth 2.0 with PKCE', 'verified consent screen', 'server-side token exchange'],
  gmail: ['Gmail API scope gmail.readonly', 'Google verification for restricted scopes'],
  drive: ['Google Drive API scope drive.readonly or drive.file'],
  'google-photos': ['Photos Library API scope photoslibrary.readonly', 'app verification'],
  'google-search': [
    'No public API exists for a user’s Google Search history',
    'the supported path is a user-initiated Takeout export, imported as a file',
  ],
};
