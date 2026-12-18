/**
 * Audio capture bridge.
 *
 * Android: `MediaRecorder` writing AAC/MP4 into the app's own cache directory.
 * The microphone is opened only inside `start()`, which only runs from a tap;
 * `stop()` returns the file, and `discard()` deletes it. No audio is uploaded
 * anywhere — there is no network code in this bridge.
 *
 * Browser: `MediaRecorder` producing a blob the app can keep or drop. Same
 * contract, different container — and the capability report names the format
 * so the difference is visible instead of implied.
 */

import { callNative, nativeRuntime } from './bridge';
import {
  bridgeFail,
  bridgeOk,
  type AudioCapabilityReport,
  type AudioCaptureBridge,
  type AudioRecordingStatus,
  type AudioSession,
  type BridgeResult,
} from './types';

interface BrowserSession {
  recorder: MediaRecorder;
  chunks: Blob[];
  startedAt: number;
  /** Wall-clock time already spent paused, subtracted from the take length. */
  pausedMs: number;
  pausedAt: number | null;
  stream: MediaStream;
  /** Live level, measured from the microphone through an analyser. */
  analyser?: AnalyserNode;
  audioContext?: AudioContext;
  level: number;
  blobUrl?: string;
}

function validateStatus(raw: unknown, sessionId: string): AudioRecordingStatus {
  const value = raw as Partial<AudioRecordingStatus> | null;
  if (!value) throw new Error('The recorder returned no status');
  return {
    sessionId: typeof value.sessionId === 'string' ? value.sessionId : sessionId,
    recording: value.recording !== false,
    paused: value.paused === true,
    elapsedMs: typeof value.elapsedMs === 'number' ? value.elapsedMs : 0,
    level: typeof value.level === 'number' ? Math.max(0, Math.min(1, value.level)) : 0,
    sizeBytes: typeof value.sizeBytes === 'number' ? value.sizeBytes : 0,
  };
}

/** Reads the current RMS level from the analyser without blocking the UI. */
function sampleLevel(session: BrowserSession): number {
  if (!session.analyser) return session.level;
  const buffer = new Float32Array(session.analyser.fftSize);
  session.analyser.getFloatTimeDomainData(buffer);
  let sum = 0;
  for (let i = 0; i < buffer.length; i += 1) sum += buffer[i] * buffer[i];
  const rms = Math.sqrt(sum / buffer.length);
  // A little smoothing so the meter does not flicker.
  session.level = session.level * 0.6 + Math.min(1, rms * 4) * 0.4;
  return session.level;
}

const browserSessions = new Map<string, BrowserSession>();

function browserCapability(): AudioCapabilityReport {
  const canRecord =
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined';
  return {
    canRecord,
    permission: canRecord ? 'prompt' : 'unsupported',
    format: 'browser MediaRecorder (webm/opus where supported)',
    maxDurationMs: 120_000,
  };
}

export const audioCaptureBridge: AudioCaptureBridge = {
  async capability() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return bridgeOk(browserCapability(), 'browser');
    return callNative<AudioCapabilityReport>('audioCapability', undefined, (raw) => {
      const value = raw as Partial<AudioCapabilityReport> | null;
      if (!value || typeof value.canRecord !== 'boolean') {
        throw new Error('audioCapability returned an unexpected shape');
      }
      return {
        canRecord: value.canRecord,
        permission: value.permission ?? 'prompt',
        format: value.format ?? 'unknown',
        maxDurationMs: value.maxDurationMs ?? 120_000,
      };
    });
  },

  async requestPermission() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      // In a browser the prompt happens inside getUserMedia, not here.
      return bridgeOk(browserCapability(), 'browser');
    }
    return callNative<AudioCapabilityReport>('requestAudioPermission', undefined, (raw) => {
      const value = raw as Partial<AudioCapabilityReport> | null;
      if (!value) throw new Error('requestAudioPermission returned nothing');
      return {
        canRecord: Boolean(value.canRecord),
        permission: value.permission ?? 'prompt',
        format: value.format ?? 'unknown',
        maxDurationMs: value.maxDurationMs ?? 120_000,
      };
    });
  },

  async start(): Promise<BridgeResult<AudioSession>> {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      if (!browserCapability().canRecord) {
        return bridgeFail('unsupported', 'This browser cannot record audio.', 'browser');
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const recorder = new MediaRecorder(stream);
        const sessionId = `browser_${Date.now()}`;
        const session: BrowserSession = {
          recorder,
          chunks: [],
          startedAt: Date.now(),
          pausedMs: 0,
          pausedAt: null,
          stream,
          level: 0,
        };
        // The level meter listens to the same stream the recorder writes; it does
        // not open a second microphone.
        try {
          const context = new AudioContext();
          const source = context.createMediaStreamSource(stream);
          const analyser = context.createAnalyser();
          analyser.fftSize = 512;
          source.connect(analyser);
          session.analyser = analyser;
          session.audioContext = context;
        } catch {
          /* a level meter is optional; recording still works without it */
        }
        recorder.ondataavailable = (event) => {
          if (event.data.size > 0) session.chunks.push(event.data);
        };
        recorder.start();
        browserSessions.set(sessionId, session);
        return bridgeOk<AudioSession>({ sessionId }, 'browser');
      } catch {
        return bridgeFail('permission-denied', 'The microphone is not available to this page.', 'browser');
      }
    }
    return callNative<AudioSession>('startAudioRecording', undefined, (raw) => {
      const value = raw as Partial<AudioSession> | null;
      if (!value?.sessionId) throw new Error('startAudioRecording returned no session id');
      return { sessionId: value.sessionId };
    });
  },

  async stop(sessionId: string) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      const session = browserSessions.get(sessionId);
      if (!session) return bridgeFail('not-found', 'That recording session has already ended.', 'browser');
      const durationMs = Date.now() - session.startedAt;
      await new Promise<void>((resolve) => {
        session.recorder.onstop = () => resolve();
        try {
          session.recorder.stop();
        } catch {
          resolve();
        }
      });
      session.stream.getTracks().forEach((track) => track.stop());
      void session.audioContext?.close().catch(() => undefined);
      const blob = new Blob(session.chunks, { type: session.recorder.mimeType || 'audio/webm' });
      session.blobUrl = URL.createObjectURL(blob);
      browserSessions.delete(sessionId);
      return bridgeOk(
        { filePath: session.blobUrl, durationMs, sizeBytes: blob.size },
        'browser',
      );
    }
    return callNative<{ filePath: string | null; durationMs: number; sizeBytes: number }>(
      'stopAudioRecording',
      { sessionId },
      (raw) => {
        const value = raw as { filePath?: string | null; durationMs?: number; sizeBytes?: number } | null;
        return {
          filePath: value?.filePath ?? null,
          durationMs: typeof value?.durationMs === 'number' ? value.durationMs : 0,
          sizeBytes: typeof value?.sizeBytes === 'number' ? value.sizeBytes : 0,
        };
      },
    );
  },

  async pause(sessionId: string) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      const session = browserSessions.get(sessionId);
      if (!session) return bridgeFail('not-found', 'That recording has already ended.', 'browser');
      try {
        session.recorder.pause();
      } catch {
        return bridgeFail('unsupported', 'This browser cannot pause a recording.', 'browser');
      }
      session.pausedAt = Date.now();
      return bridgeOk<AudioRecordingStatus>(
        {
          sessionId,
          recording: true,
          paused: true,
          elapsedMs: Date.now() - session.startedAt - session.pausedMs,
          level: 0,
          sizeBytes: session.chunks.reduce((sum, chunk) => sum + chunk.size, 0),
        },
        'browser',
      );
    }
    return callNative<AudioRecordingStatus>('pauseAudioRecording', { sessionId }, (raw) =>
      validateStatus(raw, sessionId),
    );
  },

  async resume(sessionId: string) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      const session = browserSessions.get(sessionId);
      if (!session) return bridgeFail('not-found', 'That recording has already ended.', 'browser');
      try {
        session.recorder.resume();
      } catch {
        return bridgeFail('unsupported', 'This browser cannot resume a recording.', 'browser');
      }
      if (session.pausedAt) session.pausedMs += Date.now() - session.pausedAt;
      session.pausedAt = null;
      return bridgeOk<AudioRecordingStatus>(
        {
          sessionId,
          recording: true,
          paused: false,
          elapsedMs: Date.now() - session.startedAt - session.pausedMs,
          level: sampleLevel(session),
          sizeBytes: session.chunks.reduce((sum, chunk) => sum + chunk.size, 0),
        },
        'browser',
      );
    }
    return callNative<AudioRecordingStatus>('resumeAudioRecording', { sessionId }, (raw) =>
      validateStatus(raw, sessionId),
    );
  },

  async status(sessionId: string) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      const session = browserSessions.get(sessionId);
      if (!session) return bridgeFail('not-found', 'That recording has already ended.', 'browser');
      const paused = session.pausedAt !== null;
      return bridgeOk<AudioRecordingStatus>(
        {
          sessionId,
          recording: true,
          paused,
          elapsedMs:
            (paused ? session.pausedAt! : Date.now()) - session.startedAt - session.pausedMs,
          level: paused ? 0 : sampleLevel(session),
          sizeBytes: session.chunks.reduce((sum, chunk) => sum + chunk.size, 0),
        },
        'browser',
      );
    }
    return callNative<AudioRecordingStatus>('audioRecordingStatus', { sessionId }, (raw) =>
      validateStatus(raw, sessionId),
    );
  },

  async discard(sessionId: string) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      const session = browserSessions.get(sessionId);
      if (session) {
        session.stream.getTracks().forEach((track) => track.stop());
        void session.audioContext?.close().catch(() => undefined);
        browserSessions.delete(sessionId);
      }
      return bridgeOk(true as const, 'browser');
    }
    return callNative<true>('discardAudioRecording', { sessionId }, (raw) => {
      if ((raw as { discarded?: unknown } | null)?.discarded !== true) {
        throw new Error('There was no recording left to discard.');
      }
      return true as const;
    });
  },

  async delete(filePath: string) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      if (filePath.startsWith('blob:')) URL.revokeObjectURL(filePath);
      return bridgeOk(true as const, 'browser');
    }
    return callNative<true>('deleteAudioRecording', { filePath }, (raw) => {
      if ((raw as { deleted?: unknown } | null)?.deleted !== true) {
        throw new Error('That recording could not be deleted from this app’s storage.');
      }
      return true as const;
    });
  },
};
