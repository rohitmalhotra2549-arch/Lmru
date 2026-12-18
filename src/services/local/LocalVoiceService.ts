/**
 * LocalVoiceService — the browser implementation of the voice contract.
 *
 * What this really uses:
 *   • `SpeechRecognition` / `webkitSpeechRecognition` for live speech-to-text
 *     (Chrome, Edge, Safari 14.1+; Firefox does not ship it);
 *   • `speechSynthesis` for text-to-speech;
 *   • `navigator.permissions.query({name:'microphone'})` to *read* the current
 *     microphone state without prompting;
 *   • `getUserMedia` only as a permission probe, and the tracks are stopped
 *     immediately — nothing is recorded, buffered or stored.
 *
 * What it deliberately does NOT do:
 *   • continuous or background listening — every session is single-utterance
 *     and ends on its own (`continuous = false`);
 *   • persist audio — transcripts are text, and only after the user confirms;
 *   • claim success when the browser refused, had no microphone, or was offline.
 */

import type { VoiceService } from '../interfaces';
import type {
  MicPermission,
  SpeechCapability,
  SpeechResult,
  VoiceError,
  VoiceSession,
  VoiceSessionHandlers,
} from '../../types';

/* ---- minimal typings for the Web Speech API (not in lib.dom for all TS) ---- */

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}
interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}
interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: { length: number; [index: number]: SpeechRecognitionResultLike };
}
interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}
interface SpeechRecognitionLike extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onstart: (() => void) | null;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function recognitionCtor(): SpeechRecognitionCtor | null {
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function synthesis(): SpeechSynthesis | null {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
    ? window.speechSynthesis
    : null;
}

function errorFor(raw: string): VoiceError {
  switch (raw) {
    case 'not-allowed':
    case 'service-not-allowed':
      return {
        code: 'not-allowed',
        message: 'Microphone access was blocked. Allow it in your browser settings and try again.',
        raw,
      };
    case 'audio-capture':
      return {
        code: 'no-microphone',
        message: 'No microphone was found. Check that one is connected and not in use by another app.',
        raw,
      };
    case 'network':
      return {
        code: 'network',
        message:
          'The browser’s speech service could not be reached. Nothing was recorded — you can type instead.',
        raw,
      };
    case 'aborted':
      return { code: 'aborted', message: 'Listening stopped.', raw };
    case 'no-speech':
      return {
        code: 'unknown',
        message: 'I didn’t hear anything. Try again and speak a little closer to the microphone.',
        raw,
      };
    default:
      return { code: 'unknown', message: 'Speech recognition stopped unexpectedly.', raw };
  }
}

/** Read the microphone permission without ever prompting. */
async function queryPermission(): Promise<MicPermission> {
  const permissions = navigator.permissions as
    | (Permissions & { query?: (d: { name: string }) => Promise<PermissionStatus> })
    | undefined;
  if (!permissions?.query) return 'unknown';
  try {
    const status = await permissions.query({ name: 'microphone' });
    const state = status.state;
    if (state === 'granted') return 'granted';
    if (state === 'denied') return 'denied';
    if (state === 'prompt') return 'prompt';
    return 'unknown';
  } catch {
    // Chrome/Safari throw for unsupported names — that is not an error, it just
    // means we cannot know the state before asking.
    return 'unknown';
  }
}

const NATIVE_REQUIREMENTS = [
  'A real Android project — this build is a web app using browser speech APIs.',
  'RECORD_AUDIO runtime permission requested from an explicit tap, with a visible recording indicator.',
  'Android SpeechRecognizer (on-device or system service) for transcription, or a cloud STT client.',
  'TextToSpeech engine initialised on demand for spoken responses, with a stop control.',
  'Foreground/background service only if continuous listening is ever added — it is not part of this build.',
  'A VoiceService implementation registered in ServiceRegistry so screens stay unchanged.',
];

export class LocalVoiceService implements VoiceService {
  private active: SpeechRecognitionLike | null = null;

  async capability(): Promise<SpeechCapability> {
    const Ctor = recognitionCtor();
    const synth = synthesis();
    const secureContext = window.isSecureContext !== false;
    const canQueryPermission = Boolean(
      (navigator.permissions as { query?: unknown } | undefined)?.query,
    );
    const permission: MicPermission = canQueryPermission ? await queryPermission() : 'unknown';

    const limitations: string[] = [];
    if (!Ctor) {
      limitations.push(
        'This browser does not expose the Web Speech API, so speech-to-text is unavailable. Typing works everywhere.',
      );
    }
    if (!synth) {
      limitations.push('This browser has no speech synthesiser, so replies cannot be read aloud.');
    }
    if (!secureContext) {
      limitations.push('Microphone access needs https or localhost. This page is on an insecure origin.');
    }
    if (Ctor && secureContext) {
      limitations.push(
        'Recognition runs in the browser and may use the browser vendor’s speech service — audio is not stored by this app.',
      );
      limitations.push('Listening stops by itself after one utterance. There is no background listening.');
    }

    return {
      speechRecognition: Boolean(Ctor) && secureContext,
      interimResults: Boolean(Ctor),
      speechSynthesis: Boolean(synth),
      audioRecording: Boolean(navigator.mediaDevices?.getUserMedia) && Boolean(window.MediaRecorder),
      canQueryPermission,
      permission: Ctor ? permission : 'unsupported',
      secureContext,
      language: (navigator.language || 'en-US').replace('_', '-'),
      canTranscribe: Boolean(Ctor) && secureContext,
      limitations,
      nativeRequirements: NATIVE_REQUIREMENTS,
    };
  }

  async requestPermission(): Promise<SpeechCapability> {
    // A probe stream is the only way to trigger the browser prompt from JS.
    // The tracks are stopped immediately: nothing is recorded or kept.
    if (navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        stream.getTracks().forEach((track) => track.stop());
      } catch (err) {
        const name = (err as DOMException)?.name ?? 'unknown';
        // Denial is reported through capability(); nothing is thrown to the UI.
        if (name !== 'NotAllowedError') {
          // A missing device is not a denial, so let capability() re-read state.
        }
      }
    }
    return this.capability();
  }

  async startListening(
    handlers: VoiceSessionHandlers,
    options?: { language?: string },
  ): Promise<VoiceSession> {
    const Ctor = recognitionCtor();
    if (!Ctor || window.isSecureContext === false) {
      handlers.onError?.({
        code: 'not-supported',
        message:
          'Speech recognition is not available in this browser. Type your command instead — nothing was recorded.',
      });
      return { stop: () => undefined, cancel: () => undefined, active: false };
    }

    // One session at a time: starting again stops the previous recogniser.
    this.active?.abort();

    const recognition = new Ctor();
    this.active = recognition;
    let finished = false;
    let heard = '';

    recognition.lang = options?.language ?? (navigator.language || 'en-US').replace('_', '-');
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => handlers.onStart?.();

    recognition.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const text = result[0]?.transcript ?? '';
        if (result.isFinal) heard += text;
        else interim += text;
      }
      const partial = `${heard}${interim}`.trim();
      if (partial) handlers.onPartial?.(partial);
    };

    recognition.onerror = (event) => {
      finished = true;
      if (event.error === 'aborted') {
        handlers.onEnd?.();
        return;
      }
      handlers.onError?.(errorFor(event.error));
      handlers.onEnd?.();
    };

    recognition.onend = () => {
      if (finished) return;
      finished = true;
      if (this.active === recognition) this.active = null;
      const text = heard.trim();
      if (text) handlers.onFinal?.(text);
      handlers.onEnd?.();
    };

    try {
      recognition.start();
    } catch {
      finished = true;
      this.active = null;
      handlers.onError?.({
        code: 'unknown',
        message: 'The microphone could not be started. Another tab may be using it.',
      });
      handlers.onEnd?.();
    }

    return {
      stop: () => {
        if (!finished) {
          try {
            recognition.stop();
          } catch {
            /* already stopped */
          }
        }
      },
      cancel: () => {
        if (finished) return;
        finished = true;
        heard = '';
        try {
          recognition.abort();
        } catch {
          /* already stopped */
        }
        if (this.active === recognition) this.active = null;
        handlers.onEnd?.();
      },
      get active() {
        return !finished;
      },
    };
  }

  async speak(
    text: string,
    options?: { rate?: number; pitch?: number; language?: string },
  ): Promise<SpeechResult> {
    const synth = synthesis();
    const clean = text.trim();
    if (!clean) return { spoken: false, reason: 'There was nothing to read aloud.' };
    if (!synth) {
      return {
        spoken: false,
        reason: 'This browser has no speech synthesiser, so replies cannot be read aloud.',
      };
    }
    try {
      synth.cancel();
      const utterance = new SpeechSynthesisUtterance(
        // Markdown-ish answers read better without the citation markers.
        clean.replace(/[*_`#>]/g, '').replace(/\s+/g, ' '),
      );
      utterance.rate = options?.rate ?? 1;
      utterance.pitch = options?.pitch ?? 1;
      utterance.lang = options?.language ?? (navigator.language || 'en-US').replace('_', '-');
      synth.speak(utterance);
      return {
        spoken: true,
        reason: 'Reading the reply with your device’s speech synthesiser.',
      };
    } catch {
      return { spoken: false, reason: 'The speech synthesiser refused to start.' };
    }
  }

  async stopSpeaking(): Promise<void> {
    synthesis()?.cancel();
  }

  isSpeaking(): boolean {
    return synthesis()?.speaking ?? false;
  }
}
