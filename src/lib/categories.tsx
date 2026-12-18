/**
 * Memory library taxonomy.
 *
 * One place that defines every category (label, icon, colour, copy, empty
 * state). Screens render from this list, so adding a category later needs no
 * screen changes. Pure data + pure helpers — no storage, no providers.
 */

import type { ReactNode } from 'react';
import {
  Banknote,
  BookOpen,
  CalendarHeart,
  FileText,
  Image as ImageIcon,
  MapPin,
  Mic,
  Search,
  StickyNote,
  Video,
  Users,
  Briefcase,
} from 'lucide-react';
import type { Memory, MemoryCategory, MemorySource } from '../types';

export interface CategoryMeta {
  id: MemoryCategory;
  label: string;
  /** Short label for chips and dense UI. */
  short: string;
  icon: ReactNode;
  /** Accent used for the icon tile / soft tint. */
  accent: string;
  tint: string;
  description: string;
  emptyTitle: string;
  emptyBody: string;
  /** True when this category depends on a connection that does not exist yet. */
  requiresConnection?: boolean;
}

export const CATEGORIES: CategoryMeta[] = [
  {
    id: 'photos',
    label: 'Photos & Screenshots',
    short: 'Photos',
    icon: <ImageIcon size={18} />,
    accent: '#60a5fa',
    tint: 'rgba(96, 165, 250, 0.13)',
    description: 'Pictures and screenshots you saved with a memory.',
    emptyTitle: 'No photos yet',
    emptyBody:
      'Add a photo from your device with the photo picker — it is stored on this device with the rest of the memory.',
  },
  {
    id: 'documents',
    label: 'Documents & PDFs',
    short: 'Documents',
    icon: <FileText size={18} />,
    accent: '#a78bfa',
    tint: 'rgba(167, 139, 250, 0.13)',
    description: 'Bills, insurance papers, tickets and contracts.',
    emptyTitle: 'No documents yet',
    emptyBody:
      'Pick a file with the document option. This build stores the file name, type and size as a reference — no upload happens.',
  },
  {
    id: 'videos',
    label: 'Videos',
    short: 'Videos',
    icon: <Video size={18} />,
    accent: '#f472b6',
    tint: 'rgba(244, 114, 182, 0.13)',
    description: 'Clips and screen recordings worth keeping.',
    emptyTitle: 'No videos yet',
    emptyBody:
      'Video capture is not available in this build. You can still save a note describing the clip.',
  },
  {
    id: 'audio',
    label: 'Audio & Voice Notes',
    short: 'Voice',
    icon: <Mic size={18} />,
    accent: '#34d399',
    tint: 'rgba(52, 211, 153, 0.13)',
    description: 'Voice memos and recorded thoughts.',
    emptyTitle: 'No voice notes yet',
    emptyBody:
      'Microphone capture needs the native phase, so this build saves a typed transcript instead of audio.',
  },
  {
    id: 'notes',
    label: 'Notes & Text',
    short: 'Notes',
    icon: <StickyNote size={18} />,
    accent: '#4f7cff',
    tint: 'rgba(79, 124, 255, 0.13)',
    description: 'Everything you typed: ideas, lists, instructions.',
    emptyTitle: 'No notes yet',
    emptyBody: 'Write your first note — a title and a few details are enough.',
  },
  {
    id: 'google',
    label: 'Google Activity',
    short: 'Google',
    icon: <Search size={18} />,
    accent: '#fbbf24',
    tint: 'rgba(251, 191, 36, 0.13)',
    description: 'Searches, saved places and activity from your Google account.',
    emptyTitle: 'No Google activity',
    emptyBody:
      'Nothing from Google is imported. This build never shows invented search history — the category stays empty until a Google connection exists.',
    requiresConnection: true,
  },
  {
    id: 'purchases',
    label: 'Purchases & Receipts',
    short: 'Purchases',
    icon: <Banknote size={18} />,
    accent: '#fbbf24',
    tint: 'rgba(251, 191, 36, 0.13)',
    description: 'Warranties, invoices, order numbers and return windows.',
    emptyTitle: 'No purchases yet',
    emptyBody: 'Save a receipt reference so warranty dates are easy to find later.',
  },
  {
    id: 'travel',
    label: 'Travel & Bookings',
    short: 'Travel',
    icon: <MapPin size={18} />,
    accent: '#38bdf8',
    tint: 'rgba(56, 189, 248, 0.13)',
    description: 'Tickets, hotels, itineraries and travel dates.',
    emptyTitle: 'No travel bookings yet',
    emptyBody: 'Save a booking reference or itinerary and link it to a reminder.',
  },
  {
    id: 'people',
    label: 'People & Contacts',
    short: 'People',
    icon: <Users size={18} />,
    accent: '#c084fc',
    tint: 'rgba(192, 132, 252, 0.13)',
    description: 'Details about the people in your life.',
    emptyTitle: 'No people saved',
    emptyBody: 'Save the things you do not want to forget about someone — sizes, allergies, gifts.',
  },
  {
    id: 'dates',
    label: 'Important Dates',
    short: 'Dates',
    icon: <CalendarHeart size={18} />,
    accent: '#fb7185',
    tint: 'rgba(251, 113, 133, 0.13)',
    description: 'Birthdays, renewals, deadlines and expiry dates.',
    emptyTitle: 'No dates saved',
    emptyBody: 'Add an important date and it appears here with a countdown.',
  },
  {
    id: 'work',
    label: 'Work & Projects',
    short: 'Work',
    icon: <Briefcase size={18} />,
    accent: '#2dd4bf',
    tint: 'rgba(45, 212, 191, 0.13)',
    description: 'Project context, decisions and follow-ups.',
    emptyTitle: 'No work memories yet',
    emptyBody: 'Save project context so you never re-ask a question you already answered.',
  },
  {
    id: 'other',
    label: 'Other Memories',
    short: 'Other',
    icon: <BookOpen size={18} />,
    accent: '#94a3b8',
    tint: 'rgba(148, 163, 184, 0.13)',
    description: 'Anything that does not fit neatly elsewhere.',
    emptyTitle: 'Nothing here yet',
    emptyBody: 'Uncategorised memories collect here. You can move any memory into a category.',
  },
];

const BY_ID: Record<string, CategoryMeta> = Object.fromEntries(
  CATEGORIES.map((c) => [c.id, c]),
);

export function categoryMeta(id: MemoryCategory | undefined): CategoryMeta {
  return BY_ID[id ?? 'other'] ?? BY_ID.other;
}

export function isCategory(id: string): id is MemoryCategory {
  return Boolean(BY_ID[id]);
}

/** Category for a record, migrating pre-category rows from their capture type. */
export function categoryOf(memory: Memory): MemoryCategory {
  if (memory.category && BY_ID[memory.category]) return memory.category;
  switch (memory.type) {
    case 'photo':
      return 'photos';
    case 'voice':
      return 'audio';
    case 'link':
      return 'documents';
    case 'event':
      return 'dates';
    default:
      return memory.documentName || memory.fileName ? 'documents' : 'notes';
  }
}

/** Labels for the source filter / "Source" row on cards. */
export const SOURCE_LABELS: Record<MemorySource, string> = {
  note: 'Typed note',
  link: 'Saved link',
  document: 'File reference',
  photo: 'Photo',
  voice: 'Voice transcript',
  date: 'Important date',
};

/** Where this record came from. Derived from what was actually stored. */
export function sourceOf(memory: Memory): MemorySource {
  if (memory.transcript) return 'voice';
  if (memory.imageUrl) return 'photo';
  if (memory.fileName) return 'document';
  if (memory.url) return 'link';
  if (memory.importantDate && !memory.content) return 'date';
  if (memory.type === 'link') return 'link';
  if (memory.type === 'photo') return 'photo';
  if (memory.type === 'voice') return 'voice';
  if (memory.type === 'event') return 'date';
  return 'note';
}

export function sourceLabel(memory: Memory): string {
  return SOURCE_LABELS[sourceOf(memory)];
}
