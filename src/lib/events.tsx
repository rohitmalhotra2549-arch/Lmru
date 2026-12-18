/**
 * Life-event taxonomy for the Timeline.
 *
 * A timeline item is *derived* from an existing memory or reminder — nothing is
 * copied or duplicated. These types only describe how a record is presented in
 * the chronological view.
 */

import type { ReactNode } from 'react';
import {
  BellRing,
  Briefcase,
  CalendarHeart,
  Camera,
  Clock3,
  FileText,
  MapPin,
  ShoppingBag,
  Sparkles,
  Stethoscope,
  StickyNote,
} from 'lucide-react';
import type { Memory, MemoryCategory, Reminder } from '../types';

export type LifeEventType =
  | 'personal'
  | 'work'
  | 'purchases'
  | 'travel'
  | 'documents'
  | 'dates'
  | 'appointments'
  | 'reminders'
  | 'notes'
  | 'other';

export interface EventTypeMeta {
  id: LifeEventType;
  label: string;
  short: string;
  icon: ReactNode;
  accent: string;
  tint: string;
}

export const EVENT_TYPES: EventTypeMeta[] = [
  {
    id: 'personal',
    label: 'Personal events',
    short: 'Personal',
    icon: <Camera size={14} />,
    accent: '#60a5fa',
    tint: 'rgba(96, 165, 250, 0.14)',
  },
  {
    id: 'work',
    label: 'Work & projects',
    short: 'Work',
    icon: <Briefcase size={14} />,
    accent: '#2dd4bf',
    tint: 'rgba(45, 212, 191, 0.14)',
  },
  {
    id: 'purchases',
    label: 'Purchases',
    short: 'Purchases',
    icon: <ShoppingBag size={14} />,
    accent: '#fbbf24',
    tint: 'rgba(251, 191, 36, 0.14)',
  },
  {
    id: 'travel',
    label: 'Travel & bookings',
    short: 'Travel',
    icon: <MapPin size={14} />,
    accent: '#38bdf8',
    tint: 'rgba(56, 189, 248, 0.14)',
  },
  {
    id: 'documents',
    label: 'Documents',
    short: 'Documents',
    icon: <FileText size={14} />,
    accent: '#a78bfa',
    tint: 'rgba(167, 139, 250, 0.14)',
  },
  {
    id: 'dates',
    label: 'Important dates',
    short: 'Dates',
    icon: <CalendarHeart size={14} />,
    accent: '#fb7185',
    tint: 'rgba(251, 113, 133, 0.14)',
  },
  {
    id: 'appointments',
    label: 'Appointments',
    short: 'Appointments',
    icon: <Stethoscope size={14} />,
    accent: '#c084fc',
    tint: 'rgba(192, 132, 252, 0.14)',
  },
  {
    id: 'reminders',
    label: 'Tasks & reminders',
    short: 'Reminders',
    icon: <BellRing size={14} />,
    accent: '#4f7cff',
    tint: 'rgba(79, 124, 255, 0.14)',
  },
  {
    id: 'notes',
    label: 'Saved notes',
    short: 'Notes',
    icon: <StickyNote size={14} />,
    accent: '#8b5cf6',
    tint: 'rgba(139, 92, 246, 0.14)',
  },
  {
    id: 'other',
    label: 'Other activities',
    short: 'Other',
    icon: <Sparkles size={14} />,
    accent: '#94a3b8',
    tint: 'rgba(148, 163, 184, 0.14)',
  },
];

const BY_ID: Record<string, EventTypeMeta> = Object.fromEntries(
  EVENT_TYPES.map((t) => [t.id, t]),
);

export function eventTypeMeta(id: LifeEventType): EventTypeMeta {
  return BY_ID[id] ?? BY_ID.other;
}

const APPOINTMENT_LABEL = /appointment|visit|check-?up|consult|dentist|doctor/i;

/** Maps a memory's library category onto a timeline event type. */
export function eventTypeForMemory(memory: Memory, category?: MemoryCategory): LifeEventType {
  const cat = category ?? memory.category ?? 'other';
  switch (cat) {
    case 'work':
      return 'work';
    case 'purchases':
      return 'purchases';
    case 'travel':
      return 'travel';
    case 'documents':
      return 'documents';
    case 'dates':
      return APPOINTMENT_LABEL.test(memory.importantDateLabel ?? '') ? 'appointments' : 'dates';
    case 'notes':
      return 'notes';
    case 'people':
    case 'photos':
    case 'videos':
    case 'audio':
      return 'personal';
    default:
      return 'other';
  }
}

/** Filters offered as chips on the Timeline screen. */
export const EVENT_FILTERS: { id: 'all' | 'important' | LifeEventType; label: string }[] = [
  { id: 'all', label: 'All events' },
  { id: 'important', label: 'Important' },
  { id: 'purchases', label: 'Purchases' },
  { id: 'travel', label: 'Travel' },
  { id: 'work', label: 'Work' },
  { id: 'documents', label: 'Documents' },
  { id: 'reminders', label: 'Reminders' },
  { id: 'personal', label: 'Personal' },
  { id: 'dates', label: 'Dates' },
  { id: 'appointments', label: 'Appointments' },
  { id: 'notes', label: 'Notes' },
  { id: 'other', label: 'Other' },
];

/** Timeline icons that differ from the type icon when the source is a reminder. */
export function reminderEventIcon(reminder: Reminder): ReactNode {
  if (reminder.status === 'completed') return <Clock3 size={14} />;
  return <BellRing size={14} />;
}
