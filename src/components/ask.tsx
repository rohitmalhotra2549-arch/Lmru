/**
 * Presentational pieces for the Ask AI screen: the assistant avatar, message
 * bubbles, evidence cards, the mode selector, the typing indicator and the
 * composer.
 *
 * None of these touch storage — the screen passes data and callbacks in.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowUp,
  AudioLines,
  BellRing,
  Brain,
  CalendarDays,
  Check,
  ChevronDown,
  CircleAlert,
  FileText,
  Flag,
  Info,
  Link2,
  Mic,
  Paperclip,
  Pencil,
  Search,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Users,
} from 'lucide-react';
import type {
  AnswerFeedbackKind,
  AnswerMode,
  ChatMessage,
  ChatSource,
  ClarificationOption,
  ReasoningResult,
  SuggestedQuestion,
} from '../types';
import { DemoBadge } from './ui';
import { matchLabel, sourceDateLine } from '../services/assistant/citations';
import { formatClock as clockOf } from '../services/audio/pipeline';

/* ---------------- avatar ---------------- */

export function AssistantOrb({ size = 34 }: { size?: number }) {
  return (
    <span className="ai-orb" style={{ width: size, height: size }}>
      <Brain size={size * 0.52} strokeWidth={2.2} />
    </span>
  );
}

/* ---------------- mode selector ---------------- */

export const ANSWER_MODES: { id: AnswerMode; label: string; hint: string }[] = [
  { id: 'quick', label: 'Quick', hint: 'One short answer with the strongest evidence' },
  { id: 'detailed', label: 'Detailed', hint: 'Every matching record, grouped and dated' },
  { id: 'explore', label: 'Explore', hint: 'The people, projects and dates around it' },
];

export function ModeSelector({
  mode,
  onChange,
  disabled,
}: {
  mode: AnswerMode;
  onChange: (mode: AnswerMode) => void;
  disabled?: boolean;
}) {
  const active = ANSWER_MODES.find((m) => m.id === mode) ?? ANSWER_MODES[0];
  return (
    <div className="mode-select" role="group" aria-label="Answer mode">
      <div className="mode-head">
        <span className="mode-label">Answer mode</span>
        <span className="mode-hint" title={active.hint}>
          {active.hint}
        </span>
      </div>
      <div className="mode-btns">
        {ANSWER_MODES.map((option) => (
          <button
            key={option.id}
            className={`mode-btn ${option.id === mode ? 'on' : ''}`}
            onClick={() => onChange(option.id)}
            disabled={disabled}
            aria-pressed={option.id === mode}
            aria-label={`${option.label} answer mode`}
            title={option.hint}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ---------------- source card ---------------- */

const SUPPORT_LABEL: Record<NonNullable<ChatSource['support']>, string> = {
  'record': 'Record',
  'fact-confirmed': 'Confirmed by you',
  'fact-suggested': 'Unconfirmed fact',
  'relationship': 'Linked record',
};

export function SourceCard({
  source,
  onOpen,
  onReport,
  reporting,
  actions,
}: {
  source: ChatSource;
  onOpen: () => void;
  onReport?: () => void;
  reporting?: boolean;
  actions?: ReactNode;
}) {
  const isReminder = source.kind === 'reminder';
  const isTask = source.kind === 'task';
  const isDocument = source.kind === 'document';
  const isTranscript = source.kind === 'transcript';
  const isCalendar = source.kind === 'calendar';
  const isContact = source.kind === 'contact';
  const support = source.support ?? 'record';
  const excerpt = source.excerpt && source.excerpt !== source.snippet ? source.excerpt : null;

  return (
    <div className={`src-card ${source.conflict ? 'is-conflict' : ''} ${support !== 'record' ? 'is-tagged' : ''}`}>
      <button className="src-main" onClick={onOpen} aria-label={`Open ${source.title}`}>
        <span className={`src-icon ${isReminder ? 'reminder' : ''} ${isTask ? 'task' : ''}`}>
          {isReminder ? (
            <BellRing size={15} />
          ) : isTask ? (
            <Check size={15} />
          ) : isTranscript ? (
            <AudioLines size={15} />
          ) : isDocument ? (
            <Search size={15} />
          ) : isCalendar ? (
            <CalendarDays size={15} />
          ) : isContact ? (
            <Users size={15} />
          ) : support === 'relationship' ? (
            <Link2 size={15} />
          ) : (
            <FileText size={15} />
          )}
        </span>
        <span className="src-body">
          <span className="src-top">
            <span className="src-title">{source.title}</span>
            {source.isDemo && <DemoBadge />}
            {support !== 'record' && (
              <em className={`src-support ${support}`}>
                {SUPPORT_LABEL[support] ?? 'Record'}
              </em>
            )}
            {source.conflict && (
              <em className="src-flag">
                <CircleAlert size={10} /> Disagrees
              </em>
            )}
          </span>
          <span className="src-reason">{source.reason}</span>
          {excerpt && <span className="src-excerpt">“{excerpt}”</span>}
          <span className="src-meta">
            <span className="src-label">{source.label}</span>
            {source.date && <span>· {sourceDateLine(source)}</span>}
            {isDocument && source.page !== null && source.page !== undefined && (
              <span>· page {source.page}</span>
            )}
            {isTranscript && typeof source.startMs === 'number' && (
              <span>· at {clockOf(source.startMs)}</span>
            )}
            {isCalendar && source.scheduledOnly && (
              <em className="src-flag" title="A calendar entry is a schedule; LMRU does not know whether it happened">
                scheduled
              </em>
            )}
            {isCalendar && source.timeZone && <span>· {source.timeZone}</span>}
            {isContact && typeof source.contactMemoryIds?.length === 'number' && (
              <span>· {source.contactMemoryIds.length} confirmed memories</span>
            )}
            {isTranscript && source.corrected && (
              <em className="src-ocr" title="You corrected this part of the transcript">
                corrected
              </em>
            )}
            {isDocument && source.ocrPage && (
              <em className="src-ocr" title="The words on this page were recognised on-device, not read from a text layer">
                recognised text
                {typeof source.ocrConfidence === 'number' ? ` · ${source.ocrConfidence}%` : ''}
              </em>
            )}
            {source.sourceLabel && <span>· {source.sourceLabel}</span>}
            <em className="src-strength">{matchLabel(source.score)}</em>
          </span>
        </span>
      </button>

      {reporting && onReport && (
        <button className="src-report" onClick={onReport} title="Report this as incorrect evidence">
          <Flag size={12} /> Report
        </button>
      )}
      {actions}
    </div>
  );
}

/* ---------------- messages ---------------- */

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

const STATUS_LABEL: Record<string, string> = {
  partial: 'Partial answer',
  clarify: 'Needs clarification',
  no_results: 'Nothing found',
};


/**
 * v2.1 — "show the working".
 *
 * Three things a multi-memory answer owes the reader: the records it used, the
 * things it could not use, and a confidence it is willing to name. The panel
 * collapses to one line so it never crowds the answer.
 */
export function ReasoningPanel({ reasoning }: { reasoning: ReasoningResult }) {
  const [open, setOpen] = useState(false);
  const { used, conflicts, unknowns, confidence, arithmetic } = reasoning;
  const percent = Math.round(Math.max(0, Math.min(1, confidence)) * 100);
  const level = percent >= 75 ? 'strong' : percent >= 45 ? 'fair' : 'weak';

  return (
    <div className="reasoning" data-reasoning={reasoning.kind}>
      <button className="reasoning-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <span className={`reasoning-dot ${level}`} aria-hidden />
        <span className="reasoning-title">
          {arithmetic
            ? `Worked out from ${used.length} record${used.length === 1 ? '' : 's'}`
            : `${used.length} record${used.length === 1 ? '' : 's'} used`}
        </span>
        <span className={`reasoning-conf ${level}`}>
          {level === 'strong' ? 'well supported' : level === 'fair' ? 'partly supported' : 'thin evidence'} · {percent}%
        </span>
        <ChevronDown size={14} className={open ? 'is-open' : ''} />
      </button>

      {open && (
        <div className="reasoning-body">
          <p className="reasoning-why">
            {reasoning.kind === 'spend-total' || reasoning.kind === 'amount-lookup'
              ? 'Every figure below was read from the record shown; nothing was estimated.'
              : reasoning.kind === 'pending-tasks'
                ? 'Taken from the reminder and task records themselves — a completed item is never counted as pending.'
                : reasoning.kind === 'compare'
                  ? 'Both records are quoted directly so you can check the difference.'
                  : 'Ordered by the dates on the records. Anything undated is left out rather than guessed.'}
          </p>
          <ul className="reasoning-list">
            {used.map((record) => (
              <li key={record.recordId}>
                <strong>{record.title}</strong>
                <span className="reasoning-contrib">{record.contribution}</span>
                <em>
                  {record.kindLabel}
                  {record.dateIso ? ` · ${record.dateKind === 'event' ? 'dated' : 'saved'} ${record.dateIso.slice(0, 10)}` : ' · undated'}
                </em>
              </li>
            ))}
          </ul>
          {conflicts.length > 0 && (
            <div className="reasoning-warn">
              <CircleAlert size={12} />
              <div>
                {conflicts.map((conflict) => (
                  <p key={`${conflict.recordId}-${conflict.values.join()}`}>
                    <strong>{conflict.title}</strong>: {conflict.values.join(' vs ')} — {conflict.note}.
                  </p>
                ))}
              </div>
            </div>
          )}
          {unknowns.length > 0 && (
            <ul className="reasoning-gaps">
              {unknowns.map((unknown) => (
                <li key={unknown}>{unknown}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function MessageBubble({
  message,
  onOpenSource,
  onClarify,
  onFeedback,
  verdict,
  reporting,
  onToggleReporting,
  onCorrectFact,
  onRemoveRelationship,
}: {
  message: ChatMessage;
  onOpenSource: (source: ChatSource) => void;
  onClarify?: (option: ClarificationOption) => void;
  onFeedback?: (kind: AnswerFeedbackKind, sourceId?: string) => void;
  verdict?: AnswerFeedbackKind | null;
  reporting?: boolean;
  onToggleReporting?: () => void;
  onCorrectFact?: (source: ChatSource) => void;
  onRemoveRelationship?: (source: ChatSource) => void;
}) {
  // v1.3: source cards no longer stop at four — the rest are one tap away.
  const [showAllSources, setShowAllSources] = useState(false);

  if (message.role === 'user') {
    return (
      <div className="msg-row msg-row-user">
        <div className="msg msg-user">
          <p className="msg-text">{message.text}</p>
          <span className="msg-time">{formatTime(message.createdAt)}</span>
        </div>
      </div>
    );
  }

  const sources = message.sources ?? [];
  const conflicts = message.evidence?.conflicts ?? [];
  const facts = sources.filter((s) => s.support !== 'record' && s.support !== 'relationship');
  const answered = message.status === 'answered' || message.status === 'partial';

  return (
    <div className="msg-row msg-row-ai">
      <AssistantOrb size={28} />
      <article
        className={`msg msg-assistant ai-answer ${message.status === 'no_results' ? 'is-empty' : ''}`}
      >
        <div className="msg-top">
          {/*
            P30: which engine wrote this answer. "Local only" is the rule
            engine reading this device; "Claude" means a configured provider
            wrote it and every claim was verified against the cited records.
            A message stored before P30 has no orchestration and no provider
            flag, so it is honestly labelled local.
          */}
          {message.orchestration && message.orchestration.engine !== 'LMRU local rule engine' ? (
            <span className="badge badge-violet" data-engine="provider">
              Claude · {message.orchestration.model ?? 'model'}
            </span>
          ) : (
            <span className="badge badge-demo" data-engine="local">
              Local only
            </span>
          )}
          {message.mode && (
            <span className="badge badge-mode">
              {ANSWER_MODES.find((m) => m.id === message.mode)?.label ?? message.mode} mode
            </span>
          )}
          {message.followUp && <span className="badge badge-violet">Follow-up</span>}
          {message.status && STATUS_LABEL[message.status] && (
            <span className="badge badge-muted">{STATUS_LABEL[message.status]}</span>
          )}
          {message.status === 'error' && <span className="badge badge-muted">Error</span>}
          <span className="msg-time">{formatTime(message.createdAt)}</span>
        </div>
        <p className="msg-text">{message.text}</p>

        {/* v2.1: the working behind a multi-memory answer. A total, a comparison
            or a sequence shows which records produced it, what was missing and
            how sure the engine is — before the sources, not instead of them. */}
        {message.reasoning && <ReasoningPanel reasoning={message.reasoning} />}

        {/* A conflict is never resolved silently: both records are shown. */}
        {conflicts.length > 0 && (
          <div className="conflict-note">
            <CircleAlert size={13} />
            <div>
              <strong>These records disagree</strong>
              {conflicts.map((c) => (
                <p key={c.id}>
                  {c.topic}: <span>{c.a.title}</span> says {c.a.value}; <span>{c.b.title}</span> says{' '}
                  {c.b.value}.
                </p>
              ))}
              <em>Both are kept. Open either record to decide which is right.</em>
            </div>
          </div>
        )}

        {message.clarification && message.clarification.options.length > 0 && (
          <div className="clarify-block">
            <p className="clarify-q">Pick the one you meant</p>
            <div className="clarify-opts">
              {message.clarification.options.map((option) => (
                <button
                  key={`${option.kind}_${option.id}`}
                  className="clarify-opt"
                  onClick={() => onClarify?.(option)}
                >
                  <span>{option.label}</span>
                  <em>{option.detail}</em>
                </button>
              ))}
            </div>
          </div>
        )}

        {sources.length > 0 && (
          <div className="msg-sources">
            <div className="msg-sources-head">
              <Sparkles size={12} />
              {sources.length} {sources.length === 1 ? 'source' : 'sources'} from your library
            </div>
            {(showAllSources ? sources : sources.slice(0, 4)).map((s) => (
              <SourceCard
                key={`${s.kind}_${s.id}_${s.title}`}
                source={s}
                onOpen={() => onOpenSource(s)}
                reporting={reporting}
                onReport={() => onFeedback?.('wrong-evidence', s.id)}
                actions={
                  <>
                    {s.support === 'fact-suggested' && onCorrectFact && (
                      <button
                        className="src-act"
                        onClick={() => onCorrectFact(s)}
                        title="Correct this extracted fact"
                      >
                        <Pencil size={12} /> Correct
                      </button>
                    )}
                    {s.support === 'relationship' && onRemoveRelationship && (
                      <button
                        className="src-act danger"
                        onClick={() => onRemoveRelationship(s)}
                        title="Remove this link"
                      >
                        <Trash2 size={12} /> Remove link
                      </button>
                    )}
                  </>
                }
              />
            ))}
            {sources.length > 4 && (
              <button
                className="src-show-all"
                onClick={() => setShowAllSources((prev) => !prev)}
                aria-expanded={showAllSources}
                data-testid="show-all-sources"
              >
                {showAllSources
                  ? 'Show fewer sources'
                  : `Show all ${sources.length} sources`}
              </button>
            )}
          </div>
        )}

        {answered && onFeedback && (
          <div className="answer-feedback">
            <button
              className={`fb-btn ${verdict === 'helpful' ? 'on' : ''}`}
              onClick={() => onFeedback('helpful')}
              aria-label="Mark answer helpful"
            >
              <ThumbsUp size={13} /> Helpful
            </button>
            <button
              className={`fb-btn ${verdict === 'not-helpful' ? 'on' : ''}`}
              onClick={() => onFeedback('not-helpful')}
              aria-label="Mark answer not helpful"
            >
              <ThumbsDown size={13} /> Not helpful
            </button>
            {sources.length > 0 && (
              <button
                className={`fb-btn ${reporting ? 'on' : ''}`}
                onClick={onToggleReporting}
                aria-label="Report incorrect evidence"
              >
                <Flag size={13} /> Report evidence
              </button>
            )}
            {verdict && <span className="fb-state">Saved on this device</span>}
            {facts.length > 0 && (
              <span className="fb-note">
                {facts.length === 1 ? '1 row is a fact' : `${facts.length} rows are facts`} — check
                before relying on it
              </span>
            )}
          </div>
        )}

        {/*
          v1.2 orchestration footer. Says which engine answered and how the
          answer was grounded — and states plainly when no provider was used,
          so a local answer can never be mistaken for a model's.
        */}
        {message.orchestration && (
          <div className="msg-orchestration" data-engine={message.orchestration.engine}>
            <Info size={11} />
            <span>
              {message.orchestration.engine} ·{' '}
              {message.orchestration.steps.filter((step) => step.ok).length}/
              {message.orchestration.steps.length} stages ·{' '}
              {message.orchestration.engine !== 'LMRU local rule engine'
                ? `written by ${message.orchestration.model ?? 'the provider'} from the records cited below`
                : message.orchestration.providerConfigured
                  ? 'provider configured — this answer came from the local engine'
                  : 'no AI provider used'}
              {message.orchestration.fallback
                ? ` · local fallback (${message.orchestration.fallback})`
                : ''}
            </span>
          </div>
        )}
      </article>
    </div>
  );
}

export function TypingBubble() {
  return (
    <div className="msg-row msg-row-ai" aria-live="polite">
      <AssistantOrb size={28} />
      <article className="msg msg-assistant typing">
        <span className="dot" />
        <span className="dot" />
        <span className="dot" />
        <span className="typing-text">Looking through your memories…</span>
      </article>
    </div>
  );
}

/* ---------------- empty state ---------------- */

export function AskEmptyState({
  hasMemories,
  onAddMemory,
  onBrowse,
  children,
}: {
  hasMemories: boolean;
  onAddMemory: () => void;
  onBrowse: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="ask-empty">
      <AssistantOrb size={54} />
      <h2>
        {hasMemories
          ? 'Your memories are waiting to be discovered.'
          : 'Your library is empty — once you save something, I can answer from it.'}
      </h2>
      <p>
        {hasMemories
          ? 'Ask about a project, a person, a date or anything you saved. Every answer shows the records behind it.'
          : 'Nothing is guessed: with no memories saved there is nothing to search, and I will say so.'}
      </p>
      <div className="ask-empty-actions">
        <button className="ask-empty-btn primary" onClick={onAddMemory}>
          Add a memory
        </button>
        <button className="ask-empty-btn" onClick={onBrowse}>
          Browse library
        </button>
      </div>
      {children}
    </div>
  );
}

/* ---------------- suggestions ---------------- */

export function SuggestionChips({
  suggestions,
  items,
  onPick,
  disabled,
}: {
  suggestions: string[];
  items?: SuggestedQuestion[];
  onPick: (question: string) => void;
  disabled?: boolean;
}) {
  return (
    <div className="suggest-row">
      {suggestions.map((question) => (
        <button
          key={question}
          className="suggest-chip"
          onClick={() => onPick(question)}
          disabled={disabled}
        >
          {question}
        </button>
      ))}
      {(items ?? []).map((item) => (
        <button
          key={`dyn_${item.text}`}
          className="suggest-chip from-library"
          onClick={() => onPick(item.text)}
          disabled={disabled}
          title={item.reason}
        >
          <Sparkles size={10} />
          {item.text}
        </button>
      ))}
    </div>
  );
}

/* ---------------- composer ---------------- */

export function Composer({
  value,
  onChange,
  onSend,
  onMic,
  onAttach,
  busy,
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onMic: () => void;
  onAttach: () => void;
  busy?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);

  // Grow with the text, up to a ceiling, then scroll.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [value]);

  return (
    <div className="composer">
      <div className="composer-field">
        <textarea
          ref={ref}
          aria-label="Ask a question about your saved memories"
          className="composer-input"
          placeholder="Ask me anything about your life..."
          value={value}
          rows={1}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              onSend();
            }
          }}
        />
        <div className="composer-actions">
          <button className="composer-btn" onClick={onAttach} aria-label="Attach">
            <Paperclip size={17} />
          </button>
          <button className="composer-btn" onClick={onMic} aria-label="Voice input">
            <Mic size={17} />
          </button>
          <button
            className="composer-send"
            onClick={onSend}
            disabled={busy || !value.trim()}
            aria-label="Send"
          >
            <ArrowUp size={17} />
          </button>
        </div>
      </div>
    </div>
  );
}
