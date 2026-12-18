/**
 * The transcription engine boundary.
 *
 * There is exactly one engine interface and two implementations:
 *
 *   · **`native`** — Vosk inside the Android app via `transcribePcmChunk`. It is
 *     offline, model-based, and reports word timings but **no confidence**, so the
 *     field stays `null` all the way to the UI.
 *   · **`test-double`** — registered only by the QA suite through a DEV-only
 *     handle. It exists so the pipeline (chunk maths, ordering, persistence,
 *     review, provenance, citations) can be exercised with synthetic audio on a
 *     machine with no speech model. A transcript produced by it is labelled
 *     `test-double` everywhere it appears, and a build that has not registered it
 *     cannot produce one.
 *
 * There is no third option that invents text. When neither engine can run (the
 * browser build, a device with no model installed), `resolveEngine` returns a
 * `null` engine and the caller reports exactly why.
 */

import { transcriptionBridge, type PcmChunkResult } from '../native/transcription';
import { isAndroidShell } from '../native/bridge';

export interface ChunkRequest {
  /** PCM file inside the app cache, for the native engine. */
  pcmPath: string | null;
  /** Samples, for an in-process engine (WAV decoded in JavaScript). */
  pcm: Int16Array | null;
  /** Byte offset of this chunk inside `pcmPath` (16-bit mono). */
  startByte: number;
  byteLength: number;
  sampleRate: number;
  /** Where this chunk starts in the recording, in ms. */
  offsetMs: number;
  language: string;
  /** Aborts a chunk that is already running when the user cancels. */
  signal?: AbortSignal;
}

export interface ChunkOutcome {
  text: string;
  words: { word: string; startMs: number; endMs: number }[];
  /** Only when the engine reports one. */
  confidence: number | null;
  /** Language the engine was loaded for (not a detection result). */
  language: string;
  /** Audio actually consumed, so the pipeline can verify its own maths. */
  consumedMs: number;
}

export interface TranscriptionEngine {
  id: 'native' | 'test-double';
  label: string;
  language: string;
  onDevice: boolean;
  model: string | null;
  reportsConfidence: boolean;
  wordTimings: boolean;
  transcribeChunk(request: ChunkRequest): Promise<ChunkOutcome>;
}

export interface EngineResolution {
  engine: TranscriptionEngine | null;
  /** Why there is no engine, phrased for a person. */
  reason?: string;
  /** What the user can do about it. */
  remedy?: 'install-model' | 'android-only' | 'none';
  /** Languages this build can offer right now (installed + installable). */
  languages: { installed: string[]; available: string[] };
  defaultLanguage: string;
}

function nativeEngine(language: string, modelLabel: string | null): TranscriptionEngine {
  return {
    id: 'native',
    label: 'Vosk (offline, on device)',
    language,
    onDevice: true,
    model: modelLabel,
    reportsConfidence: false,
    wordTimings: true,
    async transcribeChunk(request) {
      if (!request.pcmPath) {
        throw new Error('The native engine needs a decoded PCM file, and none was produced.');
      }
      const result = await transcriptionBridge.transcribeChunk({
        pcmPath: request.pcmPath,
        startByte: request.startByte,
        byteLength: request.byteLength,
        sampleRate: request.sampleRate,
        language: request.language,
      });
      if (!result.ok) throw new Error(result.error.message);
      const data: PcmChunkResult = result.data;
      return {
        text: data.text,
        words: data.words.map((word) => ({
          word: word.word,
          startMs: request.offsetMs + (word.startMs ?? 0),
          endMs: request.offsetMs + (word.endMs ?? word.startMs ?? 0),
        })),
        // Vosk reports no per-utterance confidence; null is the honest value.
        confidence: data.confidence,
        language: data.language,
        consumedMs: data.consumedMs,
      };
    },
  };
}

/* ---------------- test double (QA only) ---------------- */

let testDouble: TranscriptionEngine | null = null;

/**
 * Register a deterministic engine for the QA suite. Called only from
 * `window.__lmruAudio.installTestEngine()` under `import.meta.env.DEV`; nothing in
 * the production bundle calls it, and every segment it produces says so.
 */
export function installTestEngine(
  engine: TranscriptionEngine | null = null,
): TranscriptionEngine | null {
  testDouble =
    engine ??
    ({
      id: 'test-double',
      label: 'TEST DOUBLE — no speech model was used',
      language: 'en-US',
      onDevice: true,
      model: 'qa-audio synthetic',
      reportsConfidence: false,
      wordTimings: true,
      async transcribeChunk(request) {
        // Deterministic text derived from the chunk position. This is *not* a
        // recognition result and the label says so on every screen and citation.
        const second = Math.round(request.offsetMs / 1000);
        const lines = [
          `At ${second} seconds Rahul said the invoice export is due on Friday.`,
          `At ${second} seconds we agreed to send the TrainConnect deck before the budget review.`,
          `At ${second} seconds Priya will call the vendor about the warranty and the deposit.`,
          `At ${second} seconds the meeting decided to move the launch to 12 March 2027.`,
        ];
        const text = lines[Math.floor(second / 30) % lines.length];
        const words = text.split(' ').map((word, index) => ({
          word,
          startMs: request.offsetMs + index * 240,
          endMs: request.offsetMs + index * 240 + 220,
        }));
        return {
          text,
          words,
          confidence: null,
          language: request.language,
          consumedMs: Math.round((request.byteLength / (request.sampleRate * 2)) * 1000),
        };
      },
    } satisfies TranscriptionEngine);
  return testDouble;
}

export function testEngineRegistered(): boolean {
  return testDouble !== null;
}

/* ---------------- resolution ---------------- */

export async function resolveEngine(language?: string): Promise<EngineResolution> {
  if (testDouble) {
    return {
      engine: { ...testDouble, language: language ?? testDouble.language },
      languages: { installed: ['en-US'], available: ['en-US'] },
      defaultLanguage: language ?? testDouble.language,
    };
  }

  if (!isAndroidShell()) {
    return {
      engine: null,
      reason:
        'Transcribing recorded audio needs the on-device engine, which runs in the Android app. In a browser, audio is imported, measured and stored but not transcribed.',
      remedy: 'android-only',
      languages: { installed: [], available: [] },
      defaultLanguage: 'en-US',
    };
  }

  const capability = await transcriptionBridge.capability();
  if (!capability.ok) {
    return {
      engine: null,
      reason: capability.error.message,
      remedy: 'none',
      languages: { installed: [], available: [] },
      defaultLanguage: 'en-US',
    };
  }
  const data = capability.data;
  const installed = data.installedLanguages;
  const preferred = language ?? installed[0] ?? data.defaultLanguage;
  const model = data.models.find((entry) => entry.language === preferred && entry.installed);

  if (!data.available) {
    return {
      engine: null,
      reason: data.reason ?? 'The offline speech engine is not available in this build.',
      remedy: 'none',
      languages: { installed, available: data.availableLanguages },
      defaultLanguage: data.defaultLanguage,
    };
  }

  if (!data.modelReady || !model) {
    return {
      engine: null,
      reason:
        installed.length === 0
          ? 'No speech model is installed yet. Installing one is a one-time download of about 40–50 MB, and it stays on this device.'
          : `No installed model matches ${preferred}. Install it, or choose one of: ${installed.join(', ')}.`,
      remedy: 'install-model',
      languages: { installed, available: data.availableLanguages },
      defaultLanguage: data.defaultLanguage,
    };
  }

  return {
    engine: nativeEngine(preferred, `${data.engine} · ${model.label}`),
    languages: { installed, available: data.availableLanguages },
    defaultLanguage: preferred,
  };
}
