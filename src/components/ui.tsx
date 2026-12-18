/**
 * Reusable UI primitives. Screens compose these; nothing here knows about
 * data providers.
 */

import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { registerBackInterceptor } from '../lib/back';
import type { Memory, Reminder } from '../types';

/* ---------------- Button ---------------- */

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'md' | 'sm';
}

export function Button({ variant = 'primary', size = 'md', className = '', ...rest }: ButtonProps) {
  return (
    <button
      className={`btn btn-${variant} ${size === 'sm' ? 'btn-sm' : ''} ${className}`}
      {...rest}
    />
  );
}

/* ---------------- Badges ---------------- */

export function DemoBadge() {
  return <span className="badge badge-demo">Demo</span>;
}

export function TypeBadge({ type }: { type: Memory['type'] }) {
  const label: Record<Memory['type'], string> = {
    note: 'Note',
    photo: 'Photo',
    voice: 'Voice',
    link: 'Link',
    event: 'Event',
  };
  return <span className="badge badge-blue">{label[type]}</span>;
}

export function FreqBadge({ frequency }: { frequency: Reminder['frequency'] }) {
  const label: Record<Reminder['frequency'], string> = {
    once: 'Once',
    daily: 'Daily',
    weekly: 'Weekly',
    monthly: 'Monthly',
    yearly: 'Yearly',
    custom: 'Custom',
  };
  return <span className="badge badge-violet">{label[frequency]}</span>;
}

/* ---------------- Empty state ---------------- */

export function EmptyState({
  icon,
  title,
  body,
  action,
}: {
  icon: ReactNode;
  title: string;
  body: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon}</div>
      <h3>{title}</h3>
      <p>{body}</p>
      {action}
    </div>
  );
}

/* ---------------- Bottom sheet ---------------- */

export function Sheet({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  const titleId = useId();
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<Element | null>(null);

  /**
   * v1.5 accessibility + back handling, in one effect because they share a
   * lifetime: while the sheet is open it is a real dialog (role, aria-modal,
   * labelledby), focus moves inside it and is trapped there, Escape and the
   * Android back gesture both close it, and focus returns to whatever opened it.
   */
  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    root.classList.add('sheet-open');
    returnFocusRef.current = document.activeElement;

    const focusables = () =>
      Array.from(
        sheetRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((el) => el.offsetParent !== null);

    // Move focus into the sheet on the next frame, after it is mounted.
    const raf = window.requestAnimationFrame(() => {
      const first = focusables()[0];
      (first ?? sheetRef.current)?.focus();
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    const unregister = registerBackInterceptor(onClose);

    return () => {
      root.classList.remove('sheet-open');
      window.removeEventListener('keydown', onKey);
      window.cancelAnimationFrame(raf);
      unregister();
      const previous = returnFocusRef.current;
      if (previous instanceof HTMLElement && document.contains(previous)) previous.focus();
    };
  }, [open, onClose]);

  if (!open) return null;
  // Sheets are portalled to the app shell so they always cover the full phone
  // column — even when the screen underneath has been scrolled (an ancestor
  // with a transform would otherwise become their containing block).
  const host = document.querySelector('.app') ?? document.body;
  return createPortal(
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        ref={sheetRef}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="row-between" style={{ marginBottom: 14 }}>
          <h2 id={titleId}>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    host,
  );
}

/* ---------------- Toasts ---------------- */

export function Toasts() {
  const { toasts, dismissToast } = useApp();
  return (
    // Errors are announced assertively; everything else politely. The region
    // itself is always present so a screen reader notices the first toast.
    <div className="toasts" role="region" aria-label="Notifications">
      <div aria-live="polite" aria-atomic="false">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`toast ${t.kind}`}
            role={t.kind === 'error' ? 'alert' : 'status'}
          >
            {t.kind === 'success' && <CheckCircle2 size={17} color="var(--success)" />}
            {t.kind === 'error' && <AlertTriangle size={17} color="var(--danger)" />}
            {t.kind === 'info' && <Info size={17} color="var(--blue)" />}
            <span>{t.message}</span>
            {t.action && (
              <button
                className="toast-action"
                onClick={() => {
                  t.action?.run();
                  dismissToast(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------- Demo notice ---------------- */

export function DemoNotice({ children }: { children: ReactNode }) {
  return (
    <div className="demo-note">
      <AlertTriangle size={16} />
      <span>{children}</span>
    </div>
  );
}

/* ---------------- Toggle ---------------- */

export function Toggle({
  on,
  onChange,
  label,
  disabled = false,
}: {
  on: boolean;
  onChange: (v: boolean) => void;
  label: string;
  /** v1.2: a locked switch — used where the feature genuinely does not exist yet. */
  disabled?: boolean;
}) {
  return (
    <button
      className={`toggle ${on ? 'on' : ''} ${disabled ? 'is-locked' : ''}`}
      onClick={() => {
        if (!disabled) onChange(!on);
      }}
      aria-label={label}
      aria-pressed={on}
      aria-disabled={disabled}
      disabled={disabled}
    />
  );
}

/* ---------------- Helpers ---------------- */

/**
 * Due-date label that is consistent with the actual clock: anything already
 * past its time reads "Overdue" — never "Today" or "Upcoming".
 */
export function formatDueLabel(dueAt: string): {
  text: string;
  tone: 'today' | 'overdue' | 'upcoming';
} {
  const due = new Date(dueAt);
  const now = new Date();
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfDay(due) - startOfDay(now)) / 86_400_000);
  const time = due.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  if (due.getTime() < now.getTime()) {
    if (diffDays === 0) return { text: `Overdue · ${time}`, tone: 'overdue' };
    const past = due.toLocaleDateString([], { month: 'short', day: 'numeric' });
    return { text: `Overdue · ${past}`, tone: 'overdue' };
  }
  if (diffDays === 0) return { text: `Today · ${time}`, tone: 'today' };
  if (diffDays === 1) return { text: `Tomorrow · ${time}`, tone: 'upcoming' };
  const date = due.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  return { text: `${date} · ${time}`, tone: 'upcoming' };
}

/**
 * One label per reminder that matches its real state, so a card never shows two
 * competing statuses.
 */
export function reminderStatusLabel(reminder: Reminder): {
  text: string;
  tone: 'overdue' | 'today' | 'upcoming' | 'completed' | 'snoozed';
} {
  if (reminder.status === 'completed') {
    return { text: formatCompletedLabel(reminder), tone: 'completed' };
  }
  const due = new Date(reminder.dueAt);
  const now = new Date();
  const time = due.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const sameDay = due.toDateString() === now.toDateString();

  if (due.getTime() < now.getTime()) {
    return {
      text: sameDay ? `Overdue · ${time}` : `Overdue · ${due.toLocaleDateString([], { month: 'short', day: 'numeric' })}`,
      tone: 'overdue',
    };
  }
  if (reminder.status === 'snoozed') return { text: `Snoozed · ${time}`, tone: 'snoozed' };

  const label = formatDueLabel(reminder.dueAt);
  return { text: label.text, tone: label.tone };
}

/** Completion label used wherever a completed reminder is shown. */
export function formatCompletedLabel(reminder: { completedAt?: string; dueAt: string }): string {
  const stamp = reminder.completedAt ?? reminder.dueAt;
  return `Completed · ${new Date(stamp).toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
  })}`;
}

export function formatRelative(iso: string): string {
  const then = new Date(iso).getTime();
  const diff = Date.now() - then;
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
}

export function initials(name: string): string {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');
}
