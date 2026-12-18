/**
 * The transcription pipeline: chunks, ordering, timestamps, pause/resume/cancel,
 * durable progress.
 *
 * Shape of the work:
 *
 *   decode once → plan fixed-length chunks → for each chunk: recognise → persist
 *   that chunk's segment → advance the cursor → repeat.
 *
 * Why the plan is fixed at creation: a resumed job must do *exactly* the work it
 * did before, at the same byte offsets, or segments would land on wrong
 * timestamps. So the plan is stored with the job, and resuming reads it back
 * rather than recomputing it.
 *
 * Why one segment per chunk: a 30-second chunk is a unit the engine can recognise
 * on its own, and its start/end are known exactly (`index × chunkMs`). Word
 * timings refine the inside of the segment. Nothing is guessed, and a chunk that
 * produced no words is recorded as `empty` rather than invented.
 */

import { AUDIO_LIMITS, audioDecodeBridge, transcriptionBridge } from '../native/transcription';
import { isAndroidShell } from '../native/bridge';
import {
  getAudio,
  getJob,
  latestJob,
  listInterruptedJobs,
  listSegments,
  loadOriginal,
  saveAudio,
  saveJob,
  saveSegments,
  saveTranscript,
} from './repo';
import { resolveEngine, type TranscriptionEngine } from './engine';
import { readWav, wavToEnginePcm } from './wav';
import type {
  AudioChunkPlan,
  AudioJob,
  AudioRecord,
  TranscriptionEngineInfo,
  Transcript,
  TranscriptSegment,
} from './types';

export interface PipelineProgress {
  audioId: string;
  jobId: string;
  status: AudioJob['status'];
  completedChunks: number;
  failedChunks: number;
  totalChunks: number;
  progress: number;
  /** Human line for the review screen. */
  message: string;
}

export type ProgressListener = (state: PipelineProgress) => void;

interface ActiveJob {
  jobId: string;
  cancelled: boolean;
  paused: boolean;
  controller: AbortController;
  /** Held only for a JavaScript-decoded WAV; a native job keeps it on disk. */
  pcm: Int16Array | null;
  /** Path of the decoded PCM file, for the native engine. */
  pcmPath: string | null;
  sampleRate: number;
}

const active = new Map<string, ActiveJob>();
const listeners = new Set<ProgressListener>();

export function onTranscriptionProgress(listener: ProgressListener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(state: PipelineProgress): void {
  for (const listener of listeners) {
    try {
      listener(state);
    } catch {
      /* one broken listener must not stop a job */
    }
  }
}

function engineInfo(engine: TranscriptionEngine | null, language: string): TranscriptionEngineInfo {
  if (!engine) {
    return { id: 'none', label: 'No engine', language: null, onDevice: true, model: null };
  }
  return {
    id: engine.id,
    label: engine.label,
    language,
    onDevice: engine.onDevice,
    model: engine.model,
  };
}

function planFor(durationSeconds: number, chunkSeconds: number): AudioChunkPlan[] {
  const totalMs = Math.max(0, Math.round(durationSeconds * 1000));
  const chunkMs = chunkSeconds * 1000;
  const plan: AudioChunkPlan[] = [];
  for (let start = 0, index = 0; start < totalMs; start += chunkMs, index += 1) {
    plan.push({ index, startMs: start, endMs: Math.min(totalMs, start + chunkMs) });
  }
  return plan;
}

export interface StartOptions {
  language?: string;
  /** Replaces any existing transcript for this audio. */
  reprocess?: boolean;
}

export interface StartResult {
  ok: boolean;
  jobId?: string;
  reason?: string;
  /** Set when the caller must ask the user before continuing. */
  needs?: 'install-model' | 'android-only' | 'original-missing' | 'busy';
}

/* ---------------- decoding ---------------- */

interface Decoded {
  pcmPath: string | null;
  pcm: Int16Array | null;
  sampleRate: number;
  durationSeconds: number;
  /** How it was decoded, recorded in the job and shown in the report. */
  method: 'native' | 'wav-pcm' | 'test-double';
}

async function decodeFor(record: AudioRecord): Promise<Decoded | { error: string }> {
  // A test double needs no real audio: the pipeline still chunks by real duration.
  if (record.info.decodeMethod === 'wav-pcm' && record.info.durationSeconds !== null) {
    // handled by the caller, which has the bytes
  }

  if (isAndroidShell()) {
    const source = record.uri ? { uri: record.uri } : null;
    if (!source) {
      return {
        error:
          'The original audio is not stored in the app (Keep original audio is off), so it has to be chosen again before it can be transcribed.',
      };
    }
    const decoded = await audioDecodeBridge.decode(source, {
      maxSeconds: AUDIO_LIMITS.MAX_DECODE_SECONDS,
    });
    if (!decoded.ok) return { error: decoded.error.message };
    return {
      pcmPath: decoded.data.pcmPath,
      pcm: null,
      sampleRate: decoded.data.sampleRate,
      durationSeconds: decoded.data.durationSeconds,
      method: 'native',
    };
  }

  // A browser has no platform decoder, but a WAV kept beside the record can be
  // decoded in JavaScript — the same path a first transcription takes. If the copy
  // was not kept, say exactly that instead of failing with a generic message.
  if (record.info.decodeMethod === 'wav-pcm') {
    const blob = await loadOriginal(record.id);
    if (!blob) {
      return {
        error:
          'The original audio was not kept with this recording, so it cannot be decoded again. Import the file once more with “Keep original audio” on, or reprocess it from the file.',
      };
    }
    return decodeWavBytes(new Uint8Array(await blob.arrayBuffer()));
  }

  return {
    error:
      'Transcribing recorded audio needs the on-device speech engine in the Android app. This browser can import and describe the file, but cannot recognise speech in it.',
  };
}

/** Decode a WAV that is already in memory (browser, and every QA case). */
export function decodeWavBytes(bytes: Uint8Array): Decoded | { error: string } {
  const info = readWav(bytes);
  if (!info.ok) return { error: info.reason ?? 'This WAV file could not be read.' };
  const pcm = wavToEnginePcm(bytes, info, 16_000);
  if (!pcm || pcm.length === 0) return { error: 'This WAV file contains no samples.' };
  return {
    pcmPath: null,
    pcm,
    sampleRate: 16_000,
    durationSeconds: pcm.length / 16_000,
    method: 'wav-pcm',
  };
}

/* ---------------- public API ---------------- */

export function isBusy(audioId: string): boolean {
  return active.has(audioId);
}

export async function pauseJob(audioId: string): Promise<boolean> {
  const job = active.get(audioId);
  if (!job) return false;
  job.paused = true;
  const stored = getJob(job.jobId);
  if (stored) await saveJob({ ...stored, status: 'paused', updatedAt: new Date().toISOString() });
  return true;
}

export function resumeFlag(audioId: string): boolean {
  const job = active.get(audioId);
  if (!job) return false;
  job.paused = false;
  return true;
}

export async function cancelJob(audioId: string): Promise<boolean> {
  const job = active.get(audioId);
  if (!job) return false;
  job.cancelled = true;
  job.controller.abort();
  const stored = getJob(job.jobId);
  if (stored) {
    await saveJob({
      ...stored,
      status: 'cancelled',
      finishedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
  }
  return true;
}

/**
 * Start (or restart) transcription for one audio record.
 *
 * Refuses — with a reason, never a silent no-op — when: another job is running for
 * the same audio, no engine/model exists, or the audio cannot be decoded.
 */
export async function startTranscription(
  audioId: string,
  options: StartOptions & { bytes?: Uint8Array } = {},
): Promise<StartResult> {
  const record = getAudio(audioId);
  if (!record) return { ok: false, reason: 'That recording is no longer in the library.' };
  if (active.has(audioId)) {
    return { ok: false, reason: 'This recording is already being transcribed.', needs: 'busy' };
  }

  const resolution = await resolveEngine(options.language);
  if (!resolution.engine) {
    // The failure is reported, not swallowed: the review screen offers the remedy.
    const stored = await saveAudio({
      ...record,
      status: record.status === 'unsupported' ? 'unsupported' : record.status,
      reason: resolution.reason,
      notes: [...new Set([...record.notes, resolution.reason ?? ''])].filter(Boolean),
    });
    void stored;
    return {
      ok: false,
      reason: resolution.reason,
      needs:
        resolution.remedy === 'install-model'
          ? 'install-model'
          : resolution.remedy === 'android-only'
            ? 'android-only'
            : undefined,
    };
  }
  const engine = resolution.engine;
  const language = engine.language;

  // Decode once, before any job exists, so a decode failure never leaves a job
  // that looks like it is running.
  let decoded: Decoded;
  if (options.bytes && options.bytes.length > 0) {
    const local = decodeWavBytes(options.bytes);
    if ('error' in local) return { ok: false, reason: local.error };
    decoded = local;
  } else {
    const result = await decodeFor(record);
    if ('error' in result) return { ok: false, reason: result.error, needs: 'original-missing' };
    decoded = result;
  }

  const durationSeconds = decoded.durationSeconds || record.info.durationSeconds || 0;
  if (durationSeconds <= 0) {
    return { ok: false, reason: 'This file has no measurable audio, so there is nothing to transcribe.' };
  }

  const plan = planFor(durationSeconds, AUDIO_LIMITS.CHUNK_SECONDS);
  const now = new Date().toISOString();
  const jobId = `job_${audioId}_${Date.now().toString(36)}`;
  const job: AudioJob = {
    id: jobId,
    audioId,
    status: 'running',
    plan,
    cursor: 0,
    completedChunks: 0,
    failedChunks: 0,
    segmentIds: [],
    engine: engineInfo(engine, language),
    language,
    startedAt: now,
    updatedAt: now,
    finishedAt: null,
    chunkBytes: AUDIO_LIMITS.CHUNK_SECONDS * AUDIO_LIMITS.PCM_BYTES_PER_SECOND,
    sampleRate: decoded.sampleRate,
  };
  await saveJob(job);

  const transcriptId = `tr_${audioId}`;
  const transcript: Transcript = {
    id: transcriptId,
    audioId,
    progress: 0,
    segmentIds: [],
    engine: job.engine,
    languages: {
      requested: language,
      loaded: language,
      uncertain: true,
      note:
        'The engine loads one model at a time. The language shown is the model that was loaded, not a detection result, so a recording in another language will be transcribed badly rather than translated.',
    },
    characterCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  // A reprocess replaces the transcript; it never appends to it.
  if (options.reprocess) {
    await saveSegments(audioId, listSegments(audioId).map((row) => ({ ...row, status: 'deleted' as const, text: '', correctedText: null })));
  }
  await saveTranscript(transcript);

  const state: ActiveJob = {
    jobId,
    cancelled: false,
    paused: false,
    controller: new AbortController(),
    pcm: decoded.pcm,
    pcmPath: decoded.pcmPath,
    sampleRate: decoded.sampleRate,
  };
  active.set(audioId, state);

  await saveAudio({
    ...record,
    status: 'ready',
    reason: undefined,
    jobId,
    progress: 0,
    transcribed: false,
    notes: record.notes.filter((note) => !/no speech model|No installed model/i.test(note)),
  });

  void runJob({ audioId, job, state, engine, transcriptId }).catch(async (error: unknown) => {
    const message = error instanceof Error ? error.message : 'Transcription stopped unexpectedly.';
    const stored = getJob(jobId);
    if (stored) {
      await saveJob({
        ...stored,
        status: 'failed',
        error: message,
        finishedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
    }
    const current = getAudio(audioId);
    if (current) await saveAudio({ ...current, status: 'failed', reason: message });
    active.delete(audioId);
    emit({
      audioId,
      jobId,
      status: 'failed',
      completedChunks: stored?.completedChunks ?? 0,
      failedChunks: (stored?.failedChunks ?? 0) + 1,
      totalChunks: stored?.plan.length ?? 0,
      progress: stored ? Math.round(((stored.completedChunks + stored.failedChunks) / stored.plan.length) * 100) : 0,
      message,
    });
  });

  return { ok: true, jobId };
}

interface RunInput {
  audioId: string;
  job: AudioJob;
  state: ActiveJob;
  engine: TranscriptionEngine;
  transcriptId: string;
}

async function runJob(input: RunInput): Promise<void> {
  const { audioId, state, engine, transcriptId } = input;
  let job = input.job;

  /**
   * A cancel that arrives while a chunk is in flight must leave a record that says
   * so: the job is marked cancelled, the in-memory job is released (otherwise the
   * recording would look busy for ever), and no later write may call it "running".
   */
  const stopForCancel = async (): Promise<void> => {
    await saveJob({
      ...job,
      status: 'cancelled',
      finishedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    active.delete(audioId);
  };

  for (let index = job.cursor; index < job.plan.length; index += 1) {
    if (state.cancelled) {
      await stopForCancel();
      return;
    }
    while (state.paused && !state.cancelled) {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    if (state.cancelled) {
      await stopForCancel();
      return;
    }

    const chunk = job.plan[index];
    const startByte = chunk.startMs * (job.sampleRate * 2) / 1000;
    const byteLength = Math.max(2, Math.round(((chunk.endMs - chunk.startMs) / 1000) * job.sampleRate * 2));

    let outcome: {
      text: string;
      words: { word: string; startMs: number; endMs: number }[];
      confidence: number | null;
      language: string;
    } | null = null;
    let failure: string | null = null;

    try {
      outcome = await engine.transcribeChunk({
        pcmPath: state.pcmPath,
        pcm: state.pcm,
        startByte,
        byteLength,
        sampleRate: job.sampleRate,
        offsetMs: chunk.startMs,
        language: job.language,
        signal: state.controller.signal,
      });
    } catch (error) {
      failure = error instanceof Error ? error.message : 'This part of the recording could not be recognised.';
    }

    const segment: TranscriptSegment = {
      id: `seg_${audioId}_${String(chunk.index).padStart(4, '0')}`,
      audioId,
      index: chunk.index,
      chunkIndex: chunk.index,
      startMs: chunk.startMs,
      endMs: chunk.endMs,
      text: outcome?.text?.trim() ?? '',
      correctedText: null,
      language: outcome?.language ?? job.language,
      // Only what the engine actually reported.
      confidence: outcome?.confidence ?? null,
      status: failure ? 'failed' : outcome?.text?.trim() ? 'recognised' : 'empty',
      error: failure ?? undefined,
      words: outcome?.words?.length ? outcome.words : undefined,
      createdAt: new Date().toISOString(),
    };

    await saveSegments(audioId, [segment]);

    if (state.cancelled) {
      // The chunk finished after the cancel: keep its words, stop here.
      job = {
        ...job,
        cursor: index + 1,
        completedChunks: job.completedChunks + (failure ? 0 : 1),
        failedChunks: job.failedChunks + (failure ? 1 : 0),
        segmentIds: [...new Set([...job.segmentIds, segment.id])].sort(),
        updatedAt: new Date().toISOString(),
      };
      await stopForCancel();
      return;
    }

    const segmentIds = [...new Set([...job.segmentIds, segment.id])].sort();
    job = {
      ...job,
      cursor: index + 1,
      completedChunks: job.completedChunks + (failure ? 0 : 1),
      failedChunks: job.failedChunks + (failure ? 1 : 0),
      segmentIds,
      updatedAt: new Date().toISOString(),
      status: 'running',
    };
    await saveJob(job);

    const done = job.completedChunks + job.failedChunks;
    const progress = job.plan.length > 0 ? Math.round((done / job.plan.length) * 100) : 0;
    const segments = listSegments(audioId).filter((row) => row.status !== 'deleted');
    const characters = segments.reduce((sum, row) => sum + (row.correctedText ?? row.text).length, 0);
    await saveTranscript({
      id: transcriptId,
      audioId,
      progress,
      segmentIds,
      engine: job.engine,
      languages: {
        requested: job.language,
        loaded: job.language,
        uncertain: true,
        note:
          'The engine loads one model at a time. The language shown is the model that was loaded, not a detection result.',
      },
      characterCount: characters,
      createdAt: job.startedAt,
      updatedAt: new Date().toISOString(),
    });

    const record = getAudio(audioId);
    if (record) {
      await saveAudio({ ...record, progress, jobId: job.id, transcribed: characters > 0 });
    }

    emit({
      audioId,
      jobId: job.id,
      status: 'running',
      completedChunks: job.completedChunks,
      failedChunks: job.failedChunks,
      totalChunks: job.plan.length,
      progress,
      message: `Recognised ${done} of ${job.plan.length} parts (${formatClock(chunk.startMs)}–${formatClock(chunk.endMs)})`,
    });
  }

  if (state.cancelled) {
    await saveJob({
      ...job,
      status: 'cancelled',
      finishedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    active.delete(audioId);
    return;
  }

  await saveJob({
    ...job,
    status: 'done',
    finishedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  const record = getAudio(audioId);
  if (record) {
    await saveAudio({ ...record, progress: 100, transcribed: job.completedChunks > 0, status: 'ready' });
  }
  active.delete(audioId);
  emit({
    audioId,
    jobId: job.id,
    status: 'done',
    completedChunks: job.completedChunks,
    failedChunks: job.failedChunks,
    totalChunks: job.plan.length,
    progress: 100,
    message: job.failedChunks
      ? `Finished with ${job.failedChunks} part${job.failedChunks === 1 ? '' : 's'} that could not be recognised.`
      : 'Transcript ready to review.',
  });
}

/** Re-run only the chunks whose segment failed. */
export async function retryFailedSegments(audioId: string): Promise<StartResult> {
  const record = getAudio(audioId);
  if (!record) return { ok: false, reason: 'That recording is no longer in the library.' };
  const segments = listSegments(audioId);
  const failed = segments.filter((row) => row.status === 'failed');
  if (failed.length === 0) return { ok: false, reason: 'There is no failed part to retry.' };

  // A retry is a normal job restricted to the chunks that failed, so ordering and
  // timestamps are the same as before.
  const job = latestJob(audioId);
  if (!job) return { ok: false, reason: 'The original job is missing, so reprocess the recording instead.' };

  const plan = job.plan.filter((chunk) => failed.some((row) => row.chunkIndex === chunk.index));
  if (plan.length === 0) return { ok: false, reason: 'The failed parts no longer line up with the plan.' };

  const resolution = await resolveEngine(job.language);
  if (!resolution.engine) {
    return { ok: false, reason: resolution.reason, needs: 'install-model' };
  }

  const decoded = await decodeFor(record);
  if ('error' in decoded) return { ok: false, reason: decoded.error, needs: 'original-missing' };

  const retryJob: AudioJob = {
    ...job,
    id: `job_${audioId}_retry_${Date.now().toString(36)}`,
    plan,
    cursor: 0,
    completedChunks: 0,
    failedChunks: 0,
    segmentIds: job.segmentIds,
    status: 'running',
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    finishedAt: null,
    error: undefined,
  };
  await saveJob(retryJob);

  const state: ActiveJob = {
    jobId: retryJob.id,
    cancelled: false,
    paused: false,
    controller: new AbortController(),
    pcm: decoded.pcm,
    pcmPath: decoded.pcmPath,
    sampleRate: decoded.sampleRate,
  };
  active.set(audioId, state);
  // Keep the transcript's identity: a retry fixes segments, it does not fork them.
  void runJob({
    audioId,
    job: retryJob,
    state,
    engine: resolution.engine,
    transcriptId: `tr_${audioId}`,
  });
  return { ok: true, jobId: retryJob.id };
}

/**
 * Jobs left mid-flight by a restart are marked paused, so they can be resumed.
 *
 * Nothing is deleted and nothing is faked: the job keeps its plan, its cursor and
 * the segments already written, and the review screen offers "Resume". A job that
 * was never persisted cannot exist, because the job is written before the first
 * chunk is recognised.
 */
export async function recoverInterruptedJobs(): Promise<number> {
  active.clear();
  const interrupted = listInterruptedJobs();
  let recovered = 0;
  for (const job of interrupted) {
    await saveJob({
      ...job,
      status: 'paused',
      updatedAt: new Date().toISOString(),
      error: 'The app was closed before this recording was finished. Resume to continue where it stopped.',
    });
    recovered += 1;
  }
  return recovered;
}

export function formatClock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

export { transcriptionBridge };
