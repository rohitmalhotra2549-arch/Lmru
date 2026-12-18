/**
 * The "Ask me anything" hero. Presentational: it owns only the input value and
 * delegates every action to the Home screen (which talks to services).
 */

import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Brain, History, Mic, Sparkles, X } from 'lucide-react';

export const ASK_SUGGESTIONS = [
  'What tasks are pending?',
  'When does my warranty expire?',
  'Where is my electricity bill?',
  'What did I save about my business idea?',
];

export function AskCard({
  recentQuestions,
  onSubmit,
  onMic,
  onClearRecent,
}: {
  recentQuestions: string[];
  onSubmit: (question: string) => void;
  onMic: () => void;
  onClearRecent: () => void;
}) {
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  // The composer grows with the question so the full placeholder (and any
  // longer question) stays readable on narrow screens.
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 96)}px`;
  }, [value]);

  const submit = (question: string) => {
    const q = question.trim();
    if (!q) return;
    onSubmit(q);
    setValue('');
  };

  return (
    <section className="ask-hero">
      <div className="ask-hero-head">
        <div className="ask-hero-title">
          <span className="ask-orb">
            <Brain size={17} />
          </span>
          <div>
            <h2>Ask me anything</h2>
            <p>Local keyword demo — not AI retrieval yet.</p>
          </div>
        </div>
      </div>

      <div className="ask-field">
        <textarea
          ref={inputRef}
          className="ask-input"
          rows={1}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit(value);
            }
          }}
          placeholder="Ask me anything. I'll help you remember..."
          aria-label="Ask me anything"
        />
        <button className="ask-mic" onClick={onMic} aria-label="Voice input">
          <Mic size={18} />
        </button>
        <button
          className={`ask-send ${value.trim() ? 'ready' : ''}`}
          onClick={() => submit(value)}
          aria-label="Ask"
        >
          <ArrowUp size={19} strokeWidth={2.6} />
        </button>
      </div>

      <div className="ask-hint">
        <span className="badge badge-demo">Local demo</span>
        <span>Matched from your saved memories on this device — not AI retrieval yet.</span>
      </div>

      <div className="ask-suggestions">
        {ASK_SUGGESTIONS.map((s) => (
          <button key={s} className="ask-chip" onClick={() => submit(s)}>
            <Sparkles size={12} />
            {s}
          </button>
        ))}
      </div>

      {recentQuestions.length > 0 && (
        <div className="ask-recent">
          <div className="ask-recent-head">
            <span>Recent questions</span>
            <button onClick={onClearRecent}>
              <X size={12} /> Clear
            </button>
          </div>
          <ul>
            {recentQuestions.slice(0, 3).map((q) => (
              <li key={q}>
                <button onClick={() => submit(q)}>
                  <History size={13} />
                  <span>{q}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
