/**
 * Voice UI pieces shared by the Voice Assistant screen, the Ask screen's voice
 * sheet and Quick Capture.
 *
 * Everything here is presentation + local state. Speech itself comes from
 * `services.voice`, so swapping in a native Android implementation changes
 * nothing in this file.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CircleStop,
  Loader2,
  Mic,
  MicOff,
  Pencil,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Volume2,
  X,
} from 'lucide-react';
import { services } from '../services';
import { Button, Sheet } from './ui';
import type { SpeechCapability, VoiceCommandDraft, VoiceError, VoiceParseResult } from '../types';
import { INTENT_ACCENT, INTENT_LABEL, describeCommand } from '../lib/voiceCommand';
import { categoryMeta, priorityMeta, repeatLabel } from '../lib/reminders';

/* ---------------- waveform ---------------- */

/**
 * A calm, premium waveform. Bars animate only while listening — an idle screen
 * must never look like it is recording.
 */
export function Waveform({
  active,
  bars = 32,
  height = 56,
}: {
  active: boolean;
  bars?: number;
  height?: number;
}) {
  const delays = useMemo(
    () => Array.from({ length: bars }, (_, i) => `${(i % 8) * 0.09}s`),
    [bars],
  );
  return (
    <div
      className={`voice-wave ${active ? 'active' : ''}`}
      style={{ height }}
      aria-hidden
      data-active={active}
    >
      {delays.map((delay, i) => (
        <span
          key={i}
          className="voice-wave-bar"
          style={{ animationDelay: delay, height: active ? undefined : `${6 + (i % 3) * 3}px` }}
        />
      ))}
    </div>
  );
}

/* ---------------- microphone control ---------------- */

export function MicOrb({
  listening,
  busy,
  disabled,
  onPress,
  label,
}: {
  listening: boolean;
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
  label: string;
}) {
  return (
    <div className={`voice-orb-wrap ${listening ? 'listening' : ''}`}>
      {listening && (
        <>
          <span className="voice-ring r1" aria-hidden />
          <span className="voice-ring r2" aria-hidden />
        </>
      )}
      <button
        className={`voice-orb ${listening ? 'listening' : ''}`}
        onClick={onPress}
        disabled={disabled || busy}
        aria-label={label}
        aria-pressed={listening}
        data-listening={listening}
      >
        {busy ? (
          <Loader2 size={34} className="voice-spin" />
        ) : listening ? (
          <CircleStop size={34} />
        ) : (
          <Mic size={34} />
        )}
      </button>
    </div>
  );
}

/* ---------------- state chip ---------------- */

export type VoiceVisualState =
  | 'idle'
  | 'requesting'
  | 'listening'
  | 'processing'
  | 'review'
  | 'saved'
  | 'results'
  | 'empty'
  | 'denied'
  | 'error';

const STATE_COPY: Record<VoiceVisualState, { label: string; line: string; tone: string }> = {
  idle: {
    label: 'Ready to listen',
    line: 'Tap the microphone and say what you need.',
    tone: 'idle',
  },
  requesting: {
    label: 'Asking for the microphone',
    line: 'Your browser is asking for permission. Nothing is recorded until you allow it.',
    tone: 'busy',
  },
  listening: {
    label: 'Listening',
    line: 'I’m listening — speak naturally, then tap stop.',
    tone: 'live',
  },
  processing: {
    label: 'Processing',
    line: 'Reading what I heard and working out what to save…',
    tone: 'busy',
  },
  review: {
    label: 'Awaiting confirmation',
    line: 'Check this before I save it. Nothing is stored yet.',
    tone: 'review',
  },
  saved: { label: 'Saved', line: 'Done — it’s on this device now.', tone: 'ok' },
  results: { label: 'Results found', line: 'Here is what matched in your memories.', tone: 'ok' },
  empty: {
    label: 'No matching memory',
    line: 'I couldn’t find anything like that in what you’ve saved.',
    tone: 'muted',
  },
  denied: {
    label: 'Microphone blocked',
    line: 'Access was denied. You can allow it in your browser settings, or type instead.',
    tone: 'warn',
  },
  error: { label: 'Something went wrong', line: 'Nothing was saved.', tone: 'warn' },
};

export function VoiceStateChip({
  state,
  override,
}: {
  state: VoiceVisualState;
  override?: { label: string; line: string; tone: string };
}) {
  const copy = override ?? STATE_COPY[state];
  return (
    <div className={`voice-state ${copy.tone}`} role="status" aria-live="polite">
      <span className="voice-state-dot" aria-hidden />
      <div>
        <strong>{copy.label}</strong>
        <span>{copy.line}</span>
      </div>
    </div>
  );
}

export function voiceStateCopy(state: VoiceVisualState) {
  return STATE_COPY[state];
}

/* ---------------- capability panel ---------------- */

export function VoiceCapabilityPanel({
  cap,
  compact = false,
}: {
  cap: SpeechCapability;
  compact?: boolean;
}) {
  const permissionLabel: Record<SpeechCapability['permission'], string> = {
    granted: 'Allowed',
    denied: 'Blocked',
    prompt: 'Not asked yet',
    unknown: 'Unknown',
    unsupported: 'Not available',
  };

  return (
    <section className={`voice-cap ${compact ? 'compact' : ''}`} aria-label="Voice capability">
      <div className="voice-cap-row">
        <span className="voice-cap-icon">
          {cap.canTranscribe ? <Mic size={15} /> : <MicOff size={15} />}
        </span>
        <div>
          <strong>
            {cap.canTranscribe ? 'Speech-to-text is available' : 'Speech-to-text is not available here'}
          </strong>
          <span>
            Microphone: {permissionLabel[cap.permission]} · Language: {cap.language} ·{' '}
            {cap.speechSynthesis ? 'replies can be read aloud' : 'no speech synthesiser'}
          </span>
        </div>
      </div>

      {cap.limitations.length > 0 && (
        <ul className="voice-cap-list">
          {cap.limitations.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}

      <details className="voice-cap-native">
        <summary>
          <AlertTriangle size={12} /> Native Android requirements
        </summary>
        <ul>
          {cap.nativeRequirements.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <p>
          This build uses browser speech APIs only. Closing the app stops everything, and no audio
          recording is stored.
        </p>
      </details>
    </section>
  );
}

/* ---------------- transcript ---------------- */

export function TranscriptField({
  value,
  interim,
  onChange,
  readOnly,
  label = 'Transcript',
  hint,
}: {
  value: string;
  interim?: string;
  onChange: (next: string) => void;
  readOnly?: boolean;
  label?: string;
  hint?: string;
}) {
  return (
    <div className="field voice-transcript">
      <label htmlFor="voice-transcript">
        {label}
        <span className="voice-transcript-flag">
          <Pencil size={11} /> editable
        </span>
      </label>
      <textarea
        id="voice-transcript"
        className="textarea"
        rows={3}
        value={value}
        readOnly={readOnly}
        onChange={(e) => onChange(e.target.value)}
        placeholder="What you say appears here — you can fix it before saving."
      />
      {interim && <p className="voice-interim">{interim}</p>}
      {hint && <p className="field-hint">{hint}</p>}
    </div>
  );
}

/* ---------------- command confirmation card ---------------- */

export function VoiceCommandCard({
  parsed,
  draft,
  onChange,
  onChoose,
}: {
  parsed: VoiceParseResult;
  draft: VoiceCommandDraft;
  onChange: (patch: Partial<VoiceCommandDraft>) => void;
  onChoose: (choice: { id: string; label: string; iso?: string }) => void;
}) {
  const accent = INTENT_ACCENT[draft.intent];
  const due = draft.dueAt ? new Date(draft.dueAt) : null;
  const isTimeTarget = draft.intent === 'reminder' || draft.intent === 'task';

  const dateValue = due
    ? `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`
    : '';
  const timeValue = due
    ? `${String(due.getHours()).padStart(2, '0')}:${String(due.getMinutes()).padStart(2, '0')}`
    : '';

  const setDue = (date: string, time: string) => {
    if (!date) {
      onChange({ dueAt: undefined, hasDate: false, hasTime: false });
      return;
    }
    const [h, m] = (time || '09:00').split(':').map(Number);
    const [y, mo, d] = date.split('-').map(Number);
    onChange({
      dueAt: new Date(y, mo - 1, d, h, m).toISOString(),
      hasDate: true,
      hasTime: Boolean(time),
    });
  };

  return (
    <div className="voice-card" data-intent={draft.intent} data-status={parsed.status}>
      <div className="voice-card-head">
        <span className="voice-intent" style={{ background: `${accent}22`, color: accent }}>
          <Sparkles size={13} /> {INTENT_LABEL[draft.intent]}
        </span>
        <span className="voice-card-action">{describeCommand(draft)}</span>
      </div>

      <div className="field">
        <label htmlFor="voice-title">
          {draft.intent === 'search' || draft.intent === 'ask' ? 'Looking for' : 'Title'}
        </label>
        <input
          id="voice-title"
          className="input"
          value={draft.title}
          onChange={(e) => onChange({ title: e.target.value })}
        />
      </div>

      {isTimeTarget && (
        <div className="voice-card-grid">
          <div className="field">
            <label htmlFor="voice-date">{draft.intent === 'task' ? 'Deadline' : 'Date'}</label>
            <input
              id="voice-date"
              type="date"
              className="input"
              value={dateValue}
              onChange={(e) => setDue(e.target.value, timeValue)}
            />
          </div>
          <div className="field">
            <label htmlFor="voice-time">Time</label>
            <input
              id="voice-time"
              type="time"
              className="input"
              value={timeValue}
              onChange={(e) => setDue(dateValue, e.target.value)}
            />
          </div>
        </div>
      )}

      <div className="voice-facts">
        <span className="rm-chip rm-prio">
          <i className="rm-dot" style={{ background: priorityMeta(draft.priority).accent }} />
          {priorityMeta(draft.priority).label} priority
        </span>
        <span className="rm-chip rm-cat">
          <i className="rm-dot" style={{ background: categoryMeta(draft.category).accent }} />
          {categoryMeta(draft.category).label}
        </span>
        {isTimeTarget && (
          <span className="rm-chip rm-repeat">
            {repeatLabel({ frequency: draft.repeat, repeatEveryDays: draft.repeatEveryDays })}
          </span>
        )}
        {isTimeTarget && !draft.hasTime && <span className="rm-chip rm-warn">no time spoken</span>}
      </div>

      {draft.description && <p className="voice-card-desc">{draft.description}</p>}

      {due && isTimeTarget && (
        <p className="voice-due">
          Will be saved for{' '}
          <strong>
            {due.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} ·{' '}
            {due.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
          </strong>
        </p>
      )}

      {parsed.question && (
        <div className="voice-ask">
          <strong>{parsed.question}</strong>
          <div className="voice-choices">
            {parsed.choices.map((choice) => (
              <button
                key={choice.id}
                className="voice-choice"
                onClick={() => onChoose(choice)}
                data-choice={choice.id}
              >
                {choice.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {draft.matched.length > 0 && (
        <p className="voice-heard">I heard: {draft.matched.join(' · ')}</p>
      )}
      {draft.notes.map((note) => (
        <p key={note} className="voice-note">
          {note}
        </p>
      ))}
      {draft.missing.length > 0 && (
        <p className="voice-note warn">
          Still missing: {draft.missing.join(', ')} — nothing is saved until you fill it in.
        </p>
      )}
    </div>
  );
}

/* ---------------- text-to-speech control ---------------- */

export function SpeakButton({
  text,
  label = 'Read aloud',
  className = '',
}: {
  text: string;
  label?: string;
  className?: string;
}) {
  const [speaking, setSpeaking] = useState(false);
  const [reason, setReason] = useState<string | null>(null);
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
      void services.voice.stopSpeaking();
    },
    [],
  );

  const toggle = async () => {
    if (speaking) {
      await services.voice.stopSpeaking();
      setSpeaking(false);
      return;
    }
    const result = await services.voice.speak(text);
    setReason(result.spoken ? null : result.reason);
    if (!result.spoken) return;
    setSpeaking(true);
    // The Web Speech API has no reliable completion callback in every browser,
    // so poll the synthesiser instead of pretending it finished.
    const poll = () => {
      if (!services.voice.isSpeaking()) {
        setSpeaking(false);
        return;
      }
      timer.current = window.setTimeout(poll, 400);
    };
    timer.current = window.setTimeout(poll, 400);
  };

  return (
    <div className={`voice-speak ${className}`}>
      <button className="voice-speak-btn" onClick={toggle} aria-pressed={speaking}>
        {speaking ? <Square size={13} /> : <Volume2 size={13} />}
        {speaking ? 'Stop reading' : label}
      </button>
      {reason && <p className="voice-speak-reason">{reason}</p>}
    </div>
  );
}

/* ---------------- reusable listening sheet (Ask + Quick Capture) ---------------- */

export function VoiceInputSheet({
  open,
  onClose,
  onUse,
  title = 'Speak your question',
  submitLabel = 'Use this text',
}: {
  open: boolean;
  onClose: () => void;
  onUse: (text: string) => void;
  title?: string;
  submitLabel?: string;
}) {
  const [cap, setCap] = useState<SpeechCapability | null>(null);
  const [listening, setListening] = useState(false);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<VoiceError | null>(null);
  const sessionRef = useRef<{ stop: () => void; cancel: () => void } | null>(null);

  useEffect(() => {
    if (!open) return;
    setText('');
    setInterim('');
    setError(null);
    setListening(false);
    void services.voice.capability().then(setCap);
    return () => {
      sessionRef.current?.cancel();
      sessionRef.current = null;
      void services.voice.stopSpeaking();
    };
  }, [open]);

  const start = async () => {
    setBusy(true);
    setError(null);
    const next = await services.voice.requestPermission();
    setCap(next);
    if (next.permission === 'denied') {
      setError({
        code: 'not-allowed',
        message:
          'Microphone access is blocked. Allow it in your browser settings, or type your question below.',
      });
      setBusy(false);
      return;
    }
    try {
      sessionRef.current = await services.voice.startListening({
        onStart: () => {
          setListening(true);
          setBusy(false);
        },
        onPartial: (t) => setInterim(t),
        onFinal: (t) => {
          setText(t);
          setInterim('');
        },
        onError: (e) => {
          setError(e);
          setListening(false);
          setBusy(false);
        },
        onEnd: () => {
          setListening(false);
          setBusy(false);
        },
      });
    } catch {
      setError({ code: 'unknown', message: 'The microphone could not be started.' });
      setBusy(false);
    }
  };

  const stop = () => {
    sessionRef.current?.stop();
    sessionRef.current = null;
    setListening(false);
  };

  return (
    <Sheet open={open} onClose={onClose} title={title}>
      <div className="voice-sheet">
        <Waveform active={listening} height={44} />
        <MicOrb
          listening={listening}
          busy={busy}
          disabled={!cap?.canTranscribe}
          onPress={listening ? stop : start}
          label={listening ? 'Stop listening' : 'Start listening'}
        />
        <p className="voice-sheet-status">
          {error
            ? error.message
            : listening
              ? 'Listening… speak now. This stops by itself after one sentence.'
              : cap?.canTranscribe
                ? cap.permission === 'granted'
                  ? 'Microphone ready.'
                  : 'Microphone access will be requested when you tap.'
                : 'Speech-to-text is not available in this browser. Type instead.'}
        </p>

        <div className="field">
          <label htmlFor="voice-sheet-text">Transcript</label>
          <textarea
            id="voice-sheet-text"
            className="textarea"
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="Speak, or type here."
          />
          {interim && <p className="voice-interim">{interim}</p>}
        </div>

        <div className="voice-sheet-actions">
          <Button
            variant="secondary"
            onClick={() => {
              sessionRef.current?.cancel();
              sessionRef.current = null;
              setListening(false);
              setText('');
              setInterim('');
              onClose();
            }}
          >
            Cancel
          </Button>
          <Button
            disabled={!text.trim()}
            onClick={() => {
              onUse(text.trim());
              onClose();
            }}
          >
            <Send size={15} /> {submitLabel}
          </Button>
        </div>
      </div>
    </Sheet>
  );
}

/* ---------------- small helpers used by screens ---------------- */

export function RetryRow({ onRetry, onType }: { onRetry: () => void; onType: () => void }) {
  return (
    <div className="voice-retry">
      <Button variant="secondary" size="sm" onClick={onRetry}>
        <RotateCcw size={14} /> Try again
      </Button>
      <Button variant="ghost" size="sm" onClick={onType}>
        <Pencil size={14} /> Type it instead
      </Button>
    </div>
  );
}

export function SavedPill({ children }: { children: React.ReactNode }) {
  return (
    <span className="voice-saved-pill">
      <Check size={12} /> {children}
    </span>
  );
}

export function CancelX({ onCancel }: { onCancel: () => void }) {
  return (
    <button className="icon-btn small" onClick={onCancel} aria-label="Cancel">
      <X size={15} />
    </button>
  );
}
