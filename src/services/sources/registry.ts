/**
 * The catalogue of sources LMRU knows about.
 *
 * This file is data, not behaviour: it describes what each source is, how LMRU
 * could reach it (`SourceAccessKind`) and what the honest limits are. The
 * connection manager turns these definitions into live states by looking at
 * real evidence — imported records and actual permission results.
 *
 * Nothing here claims a source is connected. `access` decides what is even
 * possible: `native-permission` needs the Android build, `oauth` needs an
 * official integration, and only `system-picker`, `share` and `internal` can
 * genuinely work in the browser today.
 */

import type { SourceDefinition, SourceGroupId } from '../../types';
import type { SourceRegistry } from '../interfaces';

export interface SourceGroupMeta {
  id: SourceGroupId;
  label: string;
  hint: string;
}

export const SOURCE_GROUPS: SourceGroupMeta[] = [
  { id: 'phone', label: 'Phone content', hint: 'Files and media on your device' },
  { id: 'personal', label: 'Personal information', hint: 'Notes, people, dates and nudges' },
  { id: 'online', label: 'Online accounts', hint: 'Google services — official integrations only' },
  { id: 'other', label: 'Other sources', hint: 'Things you hand to LMRU yourself' },
];

export const SOURCE_DEFINITIONS: SourceDefinition[] = [
  /* ---------------- A. Phone content ---------------- */
  {
    id: 'photos',
    group: 'phone',
    name: 'Photos & Screenshots',
    summary: 'Photos and screenshots you choose — dates, places and visible text could become memories.',
    access: 'native-permission',
    nativePermission: 'READ_MEDIA_IMAGES',
    accept: 'image/*',
    multiple: true,
    readNote: 'File name, type, size and the date you picked it.',
    limits: [
      'Android 14+ can grant access to selected photos only — LMRU asks for nothing more.',
      'In this web build you pick individual files; nothing scans your gallery.',
      'The picture itself is not copied into LMRU — only its details are stored.',
    ],
  },
  {
    id: 'videos',
    group: 'phone',
    name: 'Videos',
    summary: 'Recorded videos and clips you want to be able to find again later.',
    access: 'native-permission',
    nativePermission: 'READ_MEDIA_VIDEO',
    accept: 'video/*',
    multiple: true,
    readNote: 'File name, type, size and import date.',
    limits: [
      'Video files are never uploaded, copied or analysed in this build.',
      'Partial media access is respected — only files you pick are read.',
    ],
  },
  {
    id: 'audio',
    group: 'phone',
    name: 'Audio & Voice Recordings',
    summary: 'Voice memos and recordings, kept as searchable notes about your day.',
    access: 'native-permission',
    nativePermission: 'READ_MEDIA_AUDIO',
    accept: 'audio/*',
    multiple: true,
    readNote: 'File name, type, size and import date — no audio is transcribed automatically.',
    limits: [
      'Automatic transcription is not implemented; you can add a transcript yourself.',
      'Recordings are not copied into LMRU.',
    ],
  },
  {
    id: 'documents',
    group: 'phone',
    name: 'Documents & PDFs',
    summary: 'PDFs, Word files and scans, chosen one at a time through the system picker.',
    access: 'system-picker',
    accept: '.pdf,.doc,.docx,.txt,.md,.rtf,.odt,application/pdf,text/plain',
    multiple: true,
    readNote: 'File name, type and size. Document contents are not parsed in this build.',
    limits: [
      'Uses the system document picker — no unrestricted storage access is requested.',
      'Android scoped storage means LMRU only keeps a reference to what you picked.',
      'Choosing a whole folder is not supported in this build; pick the files you want.',
    ],
  },
  {
    id: 'downloads',
    group: 'phone',
    name: 'Downloads',
    summary: 'Bring in the files sitting in your Downloads folder — pick the ones that matter.',
    access: 'system-picker',
    accept: '*/*',
    multiple: true,
    readNote: 'File name, type and size of each file you pick.',
    limits: [
      'Downloads is a folder, not a permission: LMRU cannot list it, so you choose the files.',
      'Folder-wide picking is not offered in this build — a native build can use the Storage Access Framework for that.',
      'Nothing is read from the folder in the background.',
    ],
  },

  /* ---------------- B. Personal information ---------------- */
  {
    id: 'notes',
    group: 'personal',
    name: 'Notes',
    summary: 'Import a note file, or write the note here — LMRU can never read another app’s notes.',
    access: 'system-picker',
    accept: '.txt,.md,.markdown,.rtf,text/plain',
    multiple: true,
    readNote: 'The note text you pick, stored as a memory.',
    limits: [
      'Android grants no permission to read another app’s private notes.',
      'Plain-text and Markdown files work; other formats are stored as a reference only.',
    ],
  },
  {
    id: 'contacts',
    group: 'personal',
    name: 'Contacts',
    summary: 'Names, numbers and birthdays, so you can ask “when is Priya’s birthday?”.',
    access: 'native-permission',
    nativePermission: 'READ_CONTACTS',
    readNote: 'Names, phone numbers and birthday fields you choose to import.',
    limits: [
      'Needs the Android contacts permission — unavailable in a web browser.',
      'No continuous sync: a native build would import once, then only when you ask.',
    ],
  },
  {
    id: 'calendar',
    group: 'personal',
    name: 'Calendar & Events',
    summary: 'Your calendar events, so reminders and memories line up with what actually happened.',
    access: 'native-permission',
    nativePermission: 'READ_CALENDAR',
    readNote: 'Event titles, times and locations you choose to import.',
    limits: [
      'Needs the Android calendar permission — unavailable in a web browser.',
      'Calendar provider access never leaves the device in the native plan.',
    ],
  },
  {
    id: 'reminders',
    group: 'personal',
    name: 'Reminders & Tasks',
    summary: 'Everything you track inside LMRU — always available, because LMRU owns these records.',
    access: 'internal',
    readNote: 'Your own reminders and tasks, read straight from local storage.',
    limits: ['These records live in LMRU, so there is nothing to connect or pause.'],
  },

  /* ---------------- C. Online accounts ---------------- */
  {
    id: 'google-account',
    group: 'online',
    name: 'Google Account',
    summary: 'A single sign-in that could later unlock Drive, Photos and Calendar.',
    access: 'oauth',
    statusNote: 'Connect when integration is available',
    limits: [
      'No OAuth flow exists in this build, and LMRU never asks for your Google password.',
      'The card stays inert until an official integration is approved and added.',
    ],
  },
  {
    id: 'google-search',
    group: 'online',
    name: 'Google Search Activity',
    summary: 'What you searched for recently, saved as memories you can ask about.',
    access: 'oauth',
    statusNote: 'Automatic sync not available',
    blockedReason:
      'There is no general Android permission for another app’s search history, and LMRU does not read Chrome or Google app history.',
    limits: [
      'Automatic sync is not available — no legitimate API is connected.',
      'Share a search result link into LMRU instead, or import a Takeout file you export yourself.',
    ],
  },
  {
    id: 'gmail',
    group: 'online',
    name: 'Gmail',
    summary: 'Emails you choose to turn into memories — receipts, bookings, confirmations.',
    access: 'oauth',
    statusNote: 'Connect when integration is available',
    limits: [
      'Needs Google’s official Gmail API and a verified OAuth client — neither exists in this build.',
      'LMRU never asks for an email password.',
    ],
  },
  {
    id: 'drive',
    group: 'online',
    name: 'Google Drive',
    summary: 'Documents stored in Drive, so they sit next to everything else you remember.',
    access: 'oauth',
    statusNote: 'Connect when integration is available',
    limits: ['Needs the Google Drive API and OAuth consent — not implemented, not simulated.'],
  },
  {
    id: 'google-photos',
    group: 'online',
    name: 'Google Photos',
    summary: 'Photos from your Google library, findable in LMRU alongside local ones.',
    access: 'oauth',
    statusNote: 'Connect when integration is available',
    limits: [
      'The Google Photos Library API requires OAuth and app verification — not implemented.',
      'No Google account is connected, and none is pretended to be.',
    ],
  },

  /* ---------------- D. Other sources ---------------- */
  {
    id: 'web-links',
    group: 'other',
    name: 'Web links shared with LMRU',
    summary: 'Paste or share a link and it becomes a memory with its address kept.',
    access: 'share',
    readNote: 'The address you give, plus a title you can edit.',
    limits: [
      'LMRU stores the address — it does not fetch, scrape or read the page.',
      'Android share-sheet targeting needs the native build; pasting works today.',
    ],
  },
  {
    id: 'imported-files',
    group: 'other',
    name: 'Manually imported files',
    summary: 'Any file you import by hand, grouped in one place so you can review it.',
    access: 'system-picker',
    accept: '*/*',
    multiple: true,
    readNote: 'File name, type and size.',
    limits: ['Files are references, not copies: deleting a memory here never deletes your file.'],
  },
  {
    id: 'future',
    group: 'other',
    name: 'Future integrations',
    summary: 'Health data, bank statements, receipts from email — planned, not available.',
    access: 'oauth',
    statusNote: 'Coming soon',
    blockedReason: 'Nothing is implemented behind this card. It exists so the roadmap is visible.',
  },
];

export class LocalSourceRegistry implements SourceRegistry {
  async list(): Promise<SourceDefinition[]> {
    return SOURCE_DEFINITIONS;
  }

  async get(id: string): Promise<SourceDefinition | null> {
    return SOURCE_DEFINITIONS.find((s) => s.id === id) ?? null;
  }

  async groups(): Promise<import('../../types').SourceGroup[]> {
    return SOURCE_GROUPS.map((g) => ({
      ...g,
      sources: SOURCE_DEFINITIONS.filter((s) => s.group === g.id),
    }));
  }
}
