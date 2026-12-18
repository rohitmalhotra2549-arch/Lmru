/**
 * Voice Assistant — speak (or type) a command, review what was understood, then
 * save it into the real local collections.
 *
 * Ground rules this screen enforces:
 *   • the microphone is only ever opened from a tap, one utterance at a time;
 *   • every state shown comes from a real event (permission, onstart, onerror);
 *   • nothing is saved until the confirmation card is accepted;
 *   • transcripts are editable before saving, and audio is never stored.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BellRing,
  CheckCircle2,
  ListChecks,
  Mic,
  MicOff,
  NotebookPen,
  Search,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { storageKey } from '../services/local/storage';
import { services } from '../services';
import { Header } from '../components/chrome';
import { Button } from '../components/ui';
import {
  MicOrb,
  SpeakButton,
  TranscriptField,
  VoiceCapabilityPanel,
  VoiceCommandCard,
  VoiceStateChip,
  Waveform,
  voiceStateCopy,
  type VoiceVisualState,
} from '../components/voice';
import { parseVoiceCommand } from '../lib/voiceCommand';
import type {
  Memory,
  SpeechCapability,
  VoiceCommandDraft,
  VoiceError,
  VoiceParseResult,
  VoiceSession,
} from '../types';

const TTS_KEY = 'voice.tts';

export default function Voice() {
  const { goBack, navigate, refresh, toast, openMemory, openReminder, openTasks, openAsk, voiceSeed } =
    useApp();
  const mode = voiceSeed?.mode ?? 'assistant';

  const [cap, setCap] = useState<SpeechCapability | null>(null);
  const [state, setState] = useState<VoiceVisualState>('idle');
  const [transcript, setTranscript] = useState('');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<VoiceError | null>(null);
  const [parsed, setParsed] = useState<VoiceParseResult | null>(null);
  const [draft, setDraft] = useState<VoiceCommandDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Memory[]>([]);
  const [saved, setSaved] = useState<{ kind: string; label: string; id?: string } | null>(null);
  const [tts, setTts] = useState(() => window.localStorage.getItem(storageKey(TTS_KEY)) === '1');

  const sessionRef = useRef<VoiceSession | null>(null);
  const listeningRef = useRef(false);

  useEffect(() => {
    void services.voice.capability().then(setCap);
    return () => {
      sessionRef.current?.cancel();
      sessionRef.current = null;
      void services.voice.stopSpeaking();
    };
  }, []);

  const toggleTts = () => {
    const next = !tts;
    setTts(next);
    window.localStorage.setItem(storageKey(TTS_KEY), next ? '1' : '0');
    if (!next) void services.voice.stopSpeaking();
  };

  const speakIfEnabled = useCallback(
    async (text: string) => {
      if (!tts) return;
      await services.voice.speak(text);
    },
    [tts],
  );

  /* ---------------- interpretation ---------------- */

  const interpret = useCallback(
    (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      setState('processing');
      // A short beat so "processing" is perceivable; parsing itself is instant.
      window.setTimeout(() => {
        const result = parseVoiceCommand(clean);
        setParsed(result);
        setDraft(result.draft);
        setState(result.status === 'unparseable' || !result.draft ? 'error' : 'review');
        if (result.status === 'unparseable' || !result.draft) {
          setError({ code: 'unknown', message: result.question ?? 'I could not understand that.' });
        } else {
          setError(null);
        }
      }, 260);
    },
    [],
  );

  /* ---------------- listening ---------------- */

  const stopListening = useCallback(() => {
    sessionRef.current?.stop();
    sessionRef.current = null;
    listeningRef.current = false;
    if (state === 'listening') setState('processing');
  }, [state]);

  const cancelAll = useCallback(() => {
    sessionRef.current?.cancel();
    sessionRef.current = null;
    listeningRef.current = false;
    setState('idle');
    setTranscript('');
    setInterim('');
    setParsed(null);
    setDraft(null);
    setError(null);
    setSaved(null);
    setResults([]);
  }, []);

  const startListening = useCallback(async () => {
    setError(null);
    setSaved(null);
    setResults([]);
    setParsed(null);
    setDraft(null);
    setState('requesting');
    setBusy(true);

    // Permission is requested here — inside the tap handler, never on mount.
    const next = await services.voice.requestPermission();
    setCap(next);
    if (!next.canTranscribe) {
      setBusy(false);
      setState('error');
      setError({
        code: 'not-supported',
        message:
          'This browser does not support speech recognition. Nothing was recorded — you can type your command below.',
      });
      return;
    }
    if (next.permission === 'denied') {
      setBusy(false);
      setState('denied');
      setError({
        code: 'not-allowed',
        message:
          'Microphone access is blocked in this browser. Allow it for this site and try again, or type below.',
      });
      return;
    }

    try {
      const session = await services.voice.startListening({
        onStart: () => {
          listeningRef.current = true;
          setBusy(false);
          setState('listening');
          // The recogniser only starts if the browser actually allowed it.
          setCap((prev) => (prev ? { ...prev, permission: 'granted' } : prev));
        },
        onPartial: (text) => setInterim(text),
        onFinal: (text) => {
          setInterim('');
          setTranscript(text);
          listeningRef.current = false;
          interpret(text);
        },
        onError: (e) => {
          listeningRef.current = false;
          setBusy(false);
          setInterim('');
          setError(e);
          setState(e.code === 'not-allowed' ? 'denied' : 'error');
        },
        onEnd: () => {
          listeningRef.current = false;
          setBusy(false);
          setInterim('');
          setState((prev) => (prev === 'listening' ? 'idle' : prev));
        },
      });
      sessionRef.current = session;
      if (!session.active) setBusy(false);
    } catch {
      setBusy(false);
      setState('error');
      setError({ code: 'unknown', message: 'The microphone could not be started.' });
    }
  }, [interpret]);

  /* ---------------- saving ---------------- */

  const saveDisabled = useMemo(() => {
    if (!draft) return true;
    if (busy) return true;
    if (!draft.title.trim()) return true;
    if (parsed?.status === 'needs_meridiem') return true;
    if (draft.intent === 'reminder' && !draft.dueAt) return true;
    if (draft.intent === 'reminder' && draft.dueAt && new Date(draft.dueAt).getTime() < Date.now() - 60_000)
      return true;
    return false;
  }, [busy, draft, parsed?.status]);

  const save = useCallback(async () => {
    if (!draft) return;
    setBusy(true);
    try {
      if (draft.intent === 'reminder') {
        const record = await services.reminders.create({
          title: draft.title,
          description: draft.description,
          dueAt: draft.dueAt ?? new Date().toISOString(),
          frequency: draft.repeat,
          priority: draft.priority,
          category: draft.category,
        });
        await refresh();
        setSaved({ kind: 'reminder', label: 'Reminder saved', id: record.id });
        setState('saved');
        toast('Reminder saved');
        void speakIfEnabled(`Saved. I'll remind you about ${record.title}.`);
      } else if (draft.intent === 'task') {
        const record = await services.tasks.create({
          title: draft.title,
          description: draft.description,
          deadline: draft.dueAt,
          priority: draft.priority,
          category: draft.category,
        });
        await refresh();
        setSaved({ kind: 'task', label: 'Task saved', id: record.id });
        setState('saved');
        toast('Task saved');
        void speakIfEnabled(`Saved the task ${record.title}.`);
      } else {
        // note / memory / unknown → a memory record. Voice notes keep the
        // transcript; nothing else is captured.
        const isVoiceNote = mode === 'note';
        const record = await services.memories.create({
          title: draft.title,
          content: draft.description ?? transcript.trim(),
          type: isVoiceNote ? 'voice' : 'note',
          category: isVoiceNote ? 'audio' : 'notes',
          transcript: isVoiceNote ? transcript.trim() : undefined,
          importantDate: draft.dueAt,
          importantDateLabel: draft.dueAt ? 'Mentioned date' : undefined,
          tags: ['voice'],
        });
        await refresh();
        setSaved({ kind: 'memory', label: isVoiceNote ? 'Voice note saved' : 'Memory saved', id: record.id });
        setState('saved');
        toast(isVoiceNote ? 'Voice note saved' : 'Memory saved');
        void speakIfEnabled(`Saved ${record.title}.`);
      }
    } catch {
      setState('error');
      setError({ code: 'unknown', message: 'That could not be saved. Nothing was added.' });
    } finally {
      setBusy(false);
    }
  }, [draft, mode, refresh, speakIfEnabled, toast, transcript]);

  const runSearch = useCallback(async () => {
    if (!draft?.query) return;
    setBusy(true);
    try {
      const found = await services.search.searchMemories(draft.query);
      setResults(found);
      setState(found.length ? 'results' : 'empty');
      if (found.length) {
        void speakIfEnabled(`I found ${found.length} matching ${found.length === 1 ? 'memory' : 'memories'}.`);
      } else {
        void speakIfEnabled('I could not find anything like that in your memories.');
      }
    } finally {
      setBusy(false);
    }
  }, [draft?.query, speakIfEnabled]);

  const handOver = useCallback(() => {
    if (!draft?.query) return;
    openAsk(draft.query);
  }, [draft?.query, openAsk]);

  const primaryAction = useCallback(() => {
    if (!draft) return;
    if (draft.intent === 'search') void runSearch();
    else if (draft.intent === 'ask') handOver();
    else void save();
  }, [draft, handOver, runSearch, save]);

  const choose = (choice: { id: string; label: string; iso?: string }) => {
    if (!choice.iso || !draft) return;
    setDraft({ ...draft, dueAt: choice.iso, hasDate: true, hasTime: true });
    setParsed((prev) => (prev ? { ...prev, status: 'ready', question: undefined, choices: [] } : prev));
  };

  const listening = state === 'listening';
  // Once there is something to confirm or read, the stage shrinks so the card
  // (the thing the user actually has to act on) is not pushed off screen.
  const compactStage = state === 'review' || state === 'saved' || state === 'results' || state === 'empty';

  const intro = useMemo(() => {
    if (mode === 'note') return 'Record a voice note — the transcript is what gets saved.';
    if (mode === 'ask') return 'Speak your question, check the transcript, then send it to the assistant.';
    return 'Say it the way you’d say it to a person. I’ll show you what I understood first.';
  }, [mode]);

  return (
    <div className="screen voice-screen">
      <Header title={mode === 'note' ? 'Voice note' : 'Voice assistant'} onBack={goBack} showNotifications={false} />

      <div className="screen-body voice-body">
        <div className="voice-hero">
          <p className="voice-sub">{intro}</p>
          <button
            className={`voice-tts ${tts ? 'on' : ''}`}
            onClick={toggleTts}
            aria-pressed={tts}
            aria-label={tts ? 'Turn spoken replies off' : 'Turn spoken replies on'}
          >
            {tts ? <Volume2 size={13} /> : <VolumeX size={13} />}
            {tts ? 'Replies read aloud' : 'Replies silent'}
          </button>
        </div>

        <div className="voice-stage">
          <VoiceStateChip
            state={state}
            override={
              state === 'error' && error
                ? { label: voiceStateCopy('error').label, line: error.message, tone: 'warn' }
                : state === 'denied' && error
                  ? { label: voiceStateCopy('denied').label, line: error.message, tone: 'warn' }
                  : undefined
            }
          />

          <Waveform active={listening} height={compactStage ? 26 : 56} />

          {!compactStage && (
            <>
              <MicOrb
                listening={listening}
                busy={state === 'requesting' || state === 'processing'}
                disabled={!cap?.canTranscribe}
                onPress={listening ? stopListening : startListening}
                label={listening ? 'Stop listening' : 'Start listening'}
              />

              <p className="voice-privacy">
                <Mic size={12} /> The microphone is only on while you see “Listening”. Nothing is
                recorded in the background and no audio file is ever saved.
              </p>
            </>
          )}

          {listening && (
            <div className="voice-live">
              <span className="voice-live-dot" aria-hidden />
              {interim ? <span className="voice-live-text">“{interim}”</span> : 'Listening for your voice…'}
            </div>
          )}

          {!cap ? null : !cap.canTranscribe ? (
            <div className="voice-unsupported">
              <MicOff size={18} />
              <div>
                <strong>Speech-to-text isn’t available in this browser</strong>
                <p>
                  Chrome, Edge and Safari support the Web Speech API; Firefox does not. Type your
                  command below — everything else works exactly the same.
                </p>
              </div>
            </div>
          ) : null}

          {compactStage && (
            <Button variant="secondary" size="sm" onClick={startListening} disabled={!cap?.canTranscribe}>
              <Mic size={14} /> Speak again
            </Button>
          )}

          {state === 'denied' || (state === 'error' && error?.code === 'not-allowed') ? (
            <div className="voice-denied">
              <strong>Microphone blocked</strong>
              <p>
                Allow microphone access for this site in your browser settings, then try again. You
                can also type the command below — nothing is lost.
              </p>
              <Button variant="secondary" size="sm" onClick={startListening}>
                Try again
              </Button>
            </div>
          ) : null}

          {(state === 'listening' || (transcript && state !== 'review')) && (
            <div className="voice-controls">
              {listening && (
                <Button variant="secondary" onClick={stopListening}>
                  <CheckCircle2 size={16} /> Stop recording
                </Button>
              )}
              <Button variant="ghost" onClick={cancelAll}>
                Cancel
              </Button>
            </div>
          )}
        </div>

        {/* ---------- typing fallback, always available ---------- */}
        {(state === 'idle' || state === 'denied' || state === 'error') && (
          <div className="voice-type">
            <TranscriptField
              value={transcript}
              interim={interim}
              onChange={setTranscript}
              hint="You can always type instead of speaking. Press interpret to continue."
            />
            <Button disabled={!transcript.trim()} onClick={() => interpret(transcript)}>
              <Sparkles size={15} /> Interpret
            </Button>
          </div>
        )}

        {/* ---------- confirmation ---------- */}
        {state === 'review' && draft && parsed && (
          <div className="voice-review">
            <TranscriptField
              value={transcript}
              onChange={(next) => setTranscript(next)}
              label="What I heard"
              hint="Edit the wording if the transcription was off, then interpret again."
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => interpret(transcript)}
              disabled={!transcript.trim()}
            >
              <Sparkles size={14} /> Interpret again
            </Button>

            <VoiceCommandCard
              parsed={parsed}
              draft={draft}
              onChange={(patch) => setDraft({ ...draft, ...patch })}
              onChoose={choose}
            />

            {draft.intent === 'reminder' && draft.dueAt && new Date(draft.dueAt).getTime() < Date.now() - 60_000 && (
              <p className="field-error" role="alert">
                That time is in the past — pick a future time before saving.
              </p>
            )}

            <div className="voice-confirm">
              <Button variant="ghost" onClick={cancelAll}>
                Cancel
              </Button>
              <Button onClick={primaryAction} disabled={saveDisabled}>
                {draft.intent === 'reminder' && <BellRing size={15} />}
                {draft.intent === 'task' && <ListChecks size={15} />}
                {(draft.intent === 'note' || draft.intent === 'memory' || draft.intent === 'unknown') && (
                  <NotebookPen size={15} />
                )}
                {draft.intent === 'search' && <Search size={15} />}
                {draft.intent === 'ask' && <Sparkles size={15} />}
                {draft.intent === 'search'
                  ? 'Search memories'
                  : draft.intent === 'ask'
                    ? 'Ask the assistant'
                    : mode === 'note'
                      ? 'Save voice note'
                      : 'Confirm & save'}
              </Button>
            </div>
          </div>
        )}

        {/* ---------- saved ---------- */}
        {state === 'saved' && saved && (
          <div className="voice-result">
            <div className="voice-result-head ok">
              <CheckCircle2 size={18} />
              <div>
                <strong>{saved.label}</strong>
                <span>Stored on this device. Refresh-safe and separate from your other records.</span>
              </div>
            </div>
            <div className="voice-result-actions">
              {saved.kind === 'reminder' && saved.id && (
                <Button size="sm" onClick={() => openReminder(saved.id!)}>
                  Open reminder
                </Button>
              )}
              {saved.kind === 'memory' && saved.id && (
                <Button size="sm" onClick={() => openMemory(saved.id!)}>
                  Open memory
                </Button>
              )}
              {saved.kind === 'task' && (
                <Button size="sm" onClick={openTasks}>
                  Open tasks
                </Button>
              )}
              <Button size="sm" variant="secondary" onClick={cancelAll}>
                Speak another
              </Button>
            </div>
          </div>
        )}

        {/* ---------- search results ---------- */}
        {(state === 'results' || state === 'empty') && (
          <div className="voice-result">
            <div className={`voice-result-head ${state === 'results' ? 'ok' : 'muted'}`}>
              <Search size={18} />
              <div>
                <strong>
                  {state === 'results'
                    ? `${results.length} matching ${results.length === 1 ? 'memory' : 'memories'}`
                    : 'No matching memory'}
                </strong>
                <span>
                  {state === 'results'
                    ? 'Matched by local keyword search — not an AI retrieval engine.'
                    : 'I only search what you have saved on this device.'}
                </span>
              </div>
            </div>
            {results.length > 0 && (
              <div className="voice-result-list">
                {results.slice(0, 5).map((memory) => (
                  <button key={memory.id} className="voice-result-row" onClick={() => openMemory(memory.id)}>
                    <span className="voice-result-title">{memory.title}</span>
                    <span className="voice-result-meta">{memory.content.slice(0, 60)}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="voice-result-actions">
              <Button size="sm" variant="secondary" onClick={cancelAll}>
                Start over
              </Button>
              <Button size="sm" variant="ghost" onClick={() => navigate('memories')}>
                Open Memories
              </Button>
            </div>
          </div>
        )}

        {state === 'saved' && tts && <SpeakButton text={saved?.label ?? 'Saved.'} label="Read confirmation" />}

        <VoiceCapabilityPanel cap={cap ?? FALLBACK_CAP} />
      </div>
    </div>
  );
}

/** Shown for the first frame before `capability()` resolves. */
const FALLBACK_CAP: SpeechCapability = {
  speechRecognition: false,
  interimResults: false,
  speechSynthesis: false,
  audioRecording: false,
  canQueryPermission: false,
  permission: 'unknown',
  secureContext: true,
  language: 'en-US',
  canTranscribe: false,
  limitations: ['Checking what this browser supports…'],
  nativeRequirements: [],
};
