/**
 * Quick actions. Each one either navigates to a working screen or opens a
 * functional sheet — none is decorative.
 */

import type { ReactNode } from 'react';
import {
  BellRing,
  BrainCircuit,
  Clock3,
  ListChecks,
  Mic,
  NotebookPen,
  Plug,
  Plus,
  StickyNote,
} from 'lucide-react';

export type QuickActionId =
  | 'memory'
  | 'voice'
  | 'reminder'
  | 'note'
  | 'reminders'
  | 'tasks'
  | 'source'
  | 'intelligence';

const ACTIONS: { id: QuickActionId; label: string; icon: ReactNode; hint: string }[] = [
  { id: 'memory', label: 'Add a memory', icon: <Plus size={18} />, hint: 'Capture anything' },
  { id: 'voice', label: 'Voice assistant', icon: <Mic size={18} />, hint: 'Speak instead of typing' },
  { id: 'reminder', label: 'Add reminder', icon: <BellRing size={18} />, hint: 'Never forget it' },
  { id: 'note', label: 'Save a note', icon: <StickyNote size={18} />, hint: 'Quick capture' },
  { id: 'reminders', label: 'Reminders', icon: <Clock3 size={18} />, hint: 'Everything you track' },
  { id: 'tasks', label: 'Tasks', icon: <ListChecks size={18} />, hint: 'Work with deadlines' },
  { id: 'source', label: 'Sources', icon: <Plug size={18} />, hint: 'Connect & manage' },
  {
    id: 'intelligence',
    label: 'Intelligence',
    icon: <BrainCircuit size={18} />,
    hint: 'What LMRU understood',
  },
];

export function QuickActions({ onAction }: { onAction: (id: QuickActionId) => void }) {
  return (
    <section>
      <div className="section-title" style={{ marginBottom: 10 }}>
        Quick actions
      </div>
      <div className="qa-grid">
        {ACTIONS.map((a) => (
          <button key={a.id} className="qa-tile" onClick={() => onAction(a.id)}>
            <span className="qa-icon">{a.icon}</span>
            <span className="qa-text">
              <strong>{a.label}</strong>
              <span>{a.hint}</span>
            </span>
          </button>
        ))}
      </div>
      <p className="qa-foot">
        <NotebookPen size={12} /> Everything you save stays on this device. Nothing is uploaded.
      </p>
    </section>
  );
}
