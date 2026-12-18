/**
 * Audio decoding and on-device transcription over the bridge — Prompt 20.
 *
 * Two separate native concerns, deliberately not merged:
 *
 *   · **Decoding** (`decodeAudioToPcm`) turns any container Android can read —
 *     MP3, M4A/AAC, OGG/Opus, FLAC, 3GP, WAV — into the one format a speech
 *     engine wants: 16 kHz, mono, 16-bit PCM, written to a file inside the app's
 *     own cache. Android's `MediaExtractor` + `MediaCodec` do the work, so the
 *     list of supported formats is the device's list, reported at runtime instead
 *     of promised here.
 *   · **Recognition** (`transcribePcmChunk`) feeds a bounded slice of that PCM to
 *     Vosk, an offline engine whose model is downloaded only after the user
 *     agrees. One chunk in, one chunk of text plus word timings out.
 *
 * Everything is bounded: a chunk is at most `CHUNK_SECONDS` of audio, a decode is
 * refused above `MAX_DECODE_SECONDS`, and the model install has an explicit size
 * and an explicit URL that the user can see before anything is fetched.
 */

import { callNative, isAndroidShell, LONG_CALL_TIMEOUT_MS, nativeRuntime } from './bridge';
import { bridgeFail, bridgeOk, type BridgeResult } from './types';

/* ------------------------------------------------------------------ */
/* Decoding                                                            */
/* ------------------------------------------------------------------ */

export interface AudioDecodeCapability {
  /** MediaExtractor + MediaCodec exist on this platform. */
  available: boolean;
  /** MIME types the platform reports it can decode, lower-cased. */
  supportedMimeTypes: string[];
  /** Human list used by the UI and the docs. */
  formats: string[];
  /** Largest file this build will decode. */
  maxBytes: number;
  /** Longest audio this build decodes in one go, in seconds. */
  maxSeconds: number;
  notes: string[];
  reason?: string;
}

/** What the platform can tell us about a file *without* decoding it. */
export interface AudioFileInfo {
  mimeType: string;
  durationSeconds: number | null;
  sampleRate: number | null;
  channels: number | null;
  /** True when this platform has a decoder for the file's MIME type. */
  decodable: boolean;
  /** "MPEG audio", "MPEG-4 audio", "WAV (PCM)", … */
  label: string;
  reason?: string;
}

export interface DecodedAudio {
  /** Path of the 16 kHz mono PCM file inside the app's cache. */
  pcmPath: string;
  sampleRate: number;
  channels: 1;
  bitsPerSample: 16;
  /** Total PCM bytes (excluding the header — the file has no header). */
  byteLength: number;
  durationSeconds: number;
  /** How long the decode itself took, measured. */
  durationMs: number;
  /** Container the platform reported. */
  sourceMimeType: string;
}

/* ------------------------------------------------------------------ */
/* Transcription engine                                                */
/* ------------------------------------------------------------------ */

export interface TranscriptionModelStatus {
  language: string;
  /** "English (US)", "Hindi" */
  label: string;
  installed: boolean;
  /** Download size in bytes, as published by the model host. */
  sizeBytes: number;
  /** Where the model would come from — shown before anything is downloaded. */
  source: string;
  installedAt: string | null;
  /** Version string the engine reports for an installed model. */
  version: string | null;
}

export interface TranscriptionCapability {
  /** The engine library is present in this build *and* loadable. */
  available: boolean;
  engine: string;
  /** Always true for Vosk: it never touches the network at recognition time. */
  onDeviceOnly: boolean;
  /** True when a model is installed and a recogniser could be created. */
  modelReady: boolean;
  /** Languages with a model installed right now. */
  installedLanguages: string[];
  /** Every language this build can install a model for. */
  availableLanguages: string[];
  models: TranscriptionModelStatus[];
  /** Language used when the caller does not pick one. */
  defaultLanguage: string;
  /** True when reporting confidence is genuinely supported (Vosk: false). */
  reportsConfidence: boolean;
  /** Words with individual timings. */
  wordTimings: boolean;
  notes: string[];
  reason?: string;
}

export interface PcmChunkResult {
  text: string;
  words: { word: string; startMs: number; endMs: number }[];
  /** Language the model was loaded for (not a detection result). */
  language: string;
  /** Always null unless the engine reports one. */
  confidence: number | null;
  /** Audio the engine actually consumed, in ms — used to verify chunk maths. */
  consumedMs: number;
  durationMs: number;
}

function validateDecodeCapability(raw: unknown): AudioDecodeCapability {
  const value = raw as Partial<AudioDecodeCapability> | null;
  if (!value || typeof value.available !== 'boolean') {
    throw new Error('audioDecodeCapability returned an unexpected shape');
  }
  return {
    available: value.available,
    supportedMimeTypes: Array.isArray(value.supportedMimeTypes) ? value.supportedMimeTypes : [],
    formats: Array.isArray(value.formats) ? value.formats : [],
    maxBytes: typeof value.maxBytes === 'number' ? value.maxBytes : 0,
    maxSeconds: typeof value.maxSeconds === 'number' ? value.maxSeconds : 0,
    notes: Array.isArray(value.notes) ? value.notes : [],
    reason: value.reason,
  };
}

function validateDecoded(raw: unknown): DecodedAudio {
  const value = raw as Partial<DecodedAudio> | null;
  if (!value || typeof value.pcmPath !== 'string' || !value.pcmPath) {
    throw new Error('decodeAudioToPcm returned no PCM file');
  }
  if (typeof value.byteLength !== 'number' || value.byteLength <= 0) {
    throw new Error('decodeAudioToPcm produced no samples');
  }
  return {
    pcmPath: value.pcmPath,
    sampleRate: typeof value.sampleRate === 'number' ? value.sampleRate : 16_000,
    channels: 1,
    bitsPerSample: 16,
    byteLength: value.byteLength,
    durationSeconds:
      typeof value.durationSeconds === 'number'
        ? value.durationSeconds
        : value.byteLength / 32_000,
    durationMs: typeof value.durationMs === 'number' ? value.durationMs : 0,
    sourceMimeType: typeof value.sourceMimeType === 'string' ? value.sourceMimeType : 'audio/*',
  };
}

function validateCapability(raw: unknown): TranscriptionCapability {
  const value = raw as Partial<TranscriptionCapability> | null;
  if (!value || typeof value.available !== 'boolean') {
    throw new Error('transcriptionCapability returned an unexpected shape');
  }
  return {
    available: value.available,
    engine: typeof value.engine === 'string' ? value.engine : 'none',
    onDeviceOnly: value.onDeviceOnly !== false,
    modelReady: value.modelReady === true,
    installedLanguages: Array.isArray(value.installedLanguages) ? value.installedLanguages : [],
    availableLanguages: Array.isArray(value.availableLanguages) ? value.availableLanguages : [],
    models: Array.isArray(value.models)
      ? value.models.map((model) => ({
          language: String(model?.language ?? ''),
          label: String(model?.label ?? model?.language ?? ''),
          installed: model?.installed === true,
          sizeBytes: Number(model?.sizeBytes ?? 0),
          source: String(model?.source ?? ''),
          installedAt: model?.installedAt ?? null,
          version: model?.version ?? null,
        }))
      : [],
    defaultLanguage: typeof value.defaultLanguage === 'string' ? value.defaultLanguage : 'en-US',
    reportsConfidence: value.reportsConfidence === true,
    wordTimings: value.wordTimings === true,
    notes: Array.isArray(value.notes) ? value.notes : [],
    reason: value.reason,
  };
}

function validateChunk(raw: unknown): PcmChunkResult {
  const value = raw as Partial<PcmChunkResult> | null;
  if (!value || typeof value.text !== 'string') {
    throw new Error('transcribePcmChunk returned an unexpected shape');
  }
  return {
    text: value.text,
    words: Array.isArray(value.words)
      ? value.words.filter(
          (word) =>
            word && typeof word.word === 'string' && typeof word.startMs === 'number',
        )
      : [],
    language: typeof value.language === 'string' ? value.language : 'unknown',
    confidence: typeof value.confidence === 'number' ? value.confidence : null,
    consumedMs: typeof value.consumedMs === 'number' ? value.consumedMs : 0,
    durationMs: typeof value.durationMs === 'number' ? value.durationMs : 0,
  };
}

const BROWSER_DECODE: AudioDecodeCapability = {
  available: false,
  supportedMimeTypes: [],
  formats: ['WAV (16-bit PCM)'],
  maxBytes: 0,
  maxSeconds: 0,
  notes: [
    'In a browser, WAV files are decoded in JavaScript; MP3, M4A, OGG and FLAC need the Android app, which uses the platform decoder.',
  ],
  reason:
    'MP3, M4A, OGG, FLAC, 3GP and other Android formats are decoded by the platform (MediaExtractor + MediaCodec), which only exists in the Android app.',
};

const BROWSER_ENGINE: TranscriptionCapability = {
  available: false,
  engine: 'none',
  onDeviceOnly: true,
  modelReady: false,
  installedLanguages: [],
  availableLanguages: [],
  models: [],
  defaultLanguage: 'en-US',
  reportsConfidence: false,
  wordTimings: false,
  notes: [
    'Speech recognition for recorded audio runs through Vosk inside the Android app, using a model the user installs on the device.',
    'Nothing is uploaded, and the browser build has no such engine — it reports that plainly instead of returning an empty transcript.',
  ],
  reason:
    'On-device transcription of recorded audio is available in the Android app only. In a browser, audio is imported and described but not transcribed.',
};

let cachedCapability: TranscriptionCapability | null = null;

export const audioDecodeBridge = {
  /** Metadata only: no decoding, no samples, no microphone. */
  async info(
    source: { uri: string } | { path: string },
  ): Promise<BridgeResult<AudioFileInfo>> {
    if (!isAndroidShell()) {
      return bridgeFail('unsupported', BROWSER_DECODE.reason ?? 'Audio inspection needs Android.', 'browser');
    }
    return callNative<AudioFileInfo>(
      'audioFileInfo',
      {
        uri: 'uri' in source ? source.uri : undefined,
        path: 'path' in source ? source.path : undefined,
      },
      (raw) => {
        const value = raw as Partial<AudioFileInfo> | null;
        if (!value || typeof value.mimeType !== 'string') {
          throw new Error('audioFileInfo returned an unexpected shape');
        }
        return {
          mimeType: value.mimeType,
          durationSeconds: typeof value.durationSeconds === 'number' ? value.durationSeconds : null,
          sampleRate: typeof value.sampleRate === 'number' ? value.sampleRate : null,
          channels: typeof value.channels === 'number' ? value.channels : null,
          decodable: value.decodable === true,
          label: typeof value.label === 'string' ? value.label : value.mimeType,
          reason: value.reason,
        };
      },
    );
  },

  async capability(): Promise<BridgeResult<AudioDecodeCapability>> {
    if (!isAndroidShell()) return bridgeOk(BROWSER_DECODE, 'browser');
    return callNative<AudioDecodeCapability>(
      'audioDecodeCapability',
      undefined,
      validateDecodeCapability,
    );
  },

  /** Decode a picker URI or an app-cache recording to 16 kHz mono PCM. */
  async decode(
    source: { uri: string } | { path: string },
    options: { maxSeconds?: number } = {},
  ): Promise<BridgeResult<DecodedAudio>> {
    if (!isAndroidShell()) {
      return bridgeFail('unsupported', BROWSER_DECODE.reason ?? 'Decoding needs Android.', 'browser');
    }
    return callNative<DecodedAudio>(
      'decodeAudioToPcm',
      {
        uri: 'uri' in source ? source.uri : undefined,
        path: 'path' in source ? source.path : undefined,
        maxSeconds: options.maxSeconds ?? 0,
      },
      validateDecoded,
      { timeoutMs: LONG_CALL_TIMEOUT_MS },
    );
  },
};

export const transcriptionBridge = {
  async capability(force = false): Promise<BridgeResult<TranscriptionCapability>> {
    if (!isAndroidShell()) return bridgeOk(BROWSER_ENGINE, 'browser');
    if (cachedCapability && !force) return bridgeOk(cachedCapability, 'android');
    const result = await callNative<TranscriptionCapability>(
      'transcriptionCapability',
      undefined,
      validateCapability,
    );
    if (result.ok) cachedCapability = result.data;
    return result;
  },

  /**
   * Install a model — with the user's consent, obtained before this is called.
   * The native side streams the archive, reports the size, unpacks it into the
   * app's private storage and leaves nothing behind if it fails.
   */
  async installModel(language: string): Promise<BridgeResult<TranscriptionModelStatus>> {
    if (!isAndroidShell()) {
      return bridgeFail('unsupported', BROWSER_ENGINE.reason ?? 'Models need Android.', 'browser');
    }
    const result = await callNative<TranscriptionModelStatus>(
      'installTranscriptionModel',
      { language },
      (raw) => {
        const value = raw as Partial<TranscriptionModelStatus> | null;
        if (!value || value.installed !== true) {
          throw new Error('installTranscriptionModel did not report a usable model');
        }
        return {
          language: String(value.language ?? language),
          label: String(value.label ?? language),
          installed: true,
          sizeBytes: Number(value.sizeBytes ?? 0),
          source: String(value.source ?? ''),
          installedAt: value.installedAt ?? new Date().toISOString(),
          version: value.version ?? null,
        };
      },
      { timeoutMs: LONG_CALL_TIMEOUT_MS },
    );
    if (result.ok) cachedCapability = null;
    return result;
  },

  /** Recognise one bounded slice of PCM. Bytes are 16-bit mono at `sampleRate`. */
  async transcribeChunk(input: {
    pcmPath: string;
    startByte: number;
    byteLength: number;
    sampleRate: number;
    language: string;
  }): Promise<BridgeResult<PcmChunkResult>> {
    if (!isAndroidShell()) {
      return bridgeFail('unsupported', BROWSER_ENGINE.reason ?? 'Transcription needs Android.', 'browser');
    }
    return callNative<PcmChunkResult>(
      'transcribePcmChunk',
      {
        pcmPath: input.pcmPath,
        startByte: input.startByte,
        byteLength: input.byteLength,
        sampleRate: input.sampleRate,
        language: input.language,
      },
      validateChunk,
      { timeoutMs: LONG_CALL_TIMEOUT_MS },
    );
  },

  /** Drop the cached capability so the next call re-reads the device state. */
  resetCache(): void {
    cachedCapability = null;
  },

  /** True when this build can actually recognise speech on this device. */
  async ready(): Promise<boolean> {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return false;
    const result = await transcriptionBridge.capability();
    return result.ok && result.data.available && result.data.modelReady;
  },
};

export const AUDIO_LIMITS = {
  /** Audio per recognised chunk. Short enough to bound RAM, long enough for context. */
  CHUNK_SECONDS: 30,
  MAX_DECODE_SECONDS: 3 * 60 * 60,
  /** 16 kHz × 2 bytes × 1 channel. */
  PCM_BYTES_PER_SECOND: 32_000,
};
