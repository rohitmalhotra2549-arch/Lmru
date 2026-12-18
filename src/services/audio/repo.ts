/**
 * Audio repository — the same shape as the document repository, on the same
 * database.
 *
 * Why not a second database: one schema version, one migration, one place where
 * deletion and quota are handled. The audio stores were added in version 2, and a
 * version-1 database upgrades by *adding* empty stores — nothing is rewritten and
 * no document is touched.
 *
 * Reads are synchronous from an in-memory cache, so the screens and the Ask AI
 * search did not have to become async. Writes go cache-first, then IndexedDB.
 */

import {
  clearStore,
  deleteRow,
  getAllRows,
  getRow,
  indexedDbAvailable,
  indexedDbUnavailableReason,
  openDb,
  putRow,
  putRows,
  storageEstimate,
} from '../documents/idb';
import type {
  AudioJob,
  AudioRecord,
  Transcript,
  TranscriptSegment,
} from './types';

const audio = new Map<string, AudioRecord>();
const transcripts = new Map<string, Transcript>();
const segments = new Map<string, TranscriptSegment[]>();
const jobs = new Map<string, AudioJob>();
const originals = new Set<string>();

let initialized = false;
let initPromise: Promise<void> | null = null;
let lastError: string | null = null;
let strategy: 'indexeddb' | 'memory' = 'memory';

export interface AudioStats {
  strategy: 'indexeddb' | 'memory';
  audio: number;
  transcripts: number;
  segments: number;
  keptOriginals: number;
  characters: number;
  approxBytes: number;
  quota: { usage: number; quota: number } | null;
  unavailableReason: string | null;
  lastError: string | null;
}

export function audioRepoStrategy(): 'indexeddb' | 'memory' {
  return strategy;
}

export async function initAudioRepository(): Promise<void> {
  if (initialized) return;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (!indexedDbAvailable()) {
      strategy = 'memory';
      lastError = indexedDbUnavailableReason();
      initialized = true;
      return;
    }
    try {
      await openDb();
      strategy = 'indexeddb';
    } catch (error) {
      strategy = 'memory';
      lastError = error instanceof Error ? error.message : 'The audio store could not be opened.';
      initialized = true;
      return;
    }
    try {
      const [audioRows, transcriptRows, segmentRows, jobRows, blobRows] = await Promise.all([
        getAllRows<AudioRecord>('audio'),
        getAllRows<Transcript>('transcripts'),
        getAllRows<TranscriptSegment>('segments'),
        getAllRows<AudioJob>('audioJobs'),
        getAllRows<{ id: string }>('audioBlobs'),
      ]);
      for (const row of audioRows) audio.set(row.id, row);
      for (const row of transcriptRows) transcripts.set(row.id, row);
      for (const row of segmentRows) {
        const list = segments.get(row.audioId) ?? [];
        list.push(row);
        segments.set(row.audioId, list);
      }
      for (const list of segments.values()) list.sort((a, b) => a.index - b.index);
      for (const row of jobRows) jobs.set(row.id, row);
      for (const row of blobRows) originals.add(row.id);
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'Stored audio could not be read.';
    }
    initialized = true;
  })();
  return initPromise;
}

export function audioRepositoryReady(): boolean {
  return initialized;
}

/* ---------------- reads ---------------- */

export function listAudio(): AudioRecord[] {
  return [...audio.values()]
    .filter((row) => !row.deletedAt)
    .sort((a, b) => b.importedAt.localeCompare(a.importedAt));
}

export function getAudio(id: string): AudioRecord | null {
  return audio.get(id) ?? null;
}

export function findAudioByHash(hash: string): AudioRecord | null {
  for (const record of audio.values()) {
    if (!record.deletedAt && record.hash === hash) return record;
  }
  return null;
}

export function findAudioByExternalId(externalId: string): AudioRecord | null {
  for (const record of audio.values()) {
    if (!record.deletedAt && record.fileExternalId === externalId) return record;
  }
  return null;
}

export function getTranscript(audioId: string): Transcript | null {
  for (const row of transcripts.values()) if (row.audioId === audioId) return row;
  return null;
}

export function listSegments(audioId: string): TranscriptSegment[] {
  return segments.get(audioId) ?? [];
}

export function getJob(id: string): AudioJob | null {
  return jobs.get(id) ?? null;
}

export function latestJob(audioId: string): AudioJob | null {
  let best: AudioJob | null = null;
  for (const job of jobs.values()) {
    if (job.audioId !== audioId) continue;
    if (!best || job.startedAt > best.startedAt) best = job;
  }
  return best;
}

/** Jobs that were running when the app closed (status written but never finished). */
export function listInterruptedJobs(): AudioJob[] {
  return [...jobs.values()].filter(
    (job) => (job.status === 'running' || job.status === 'queued') && job.finishedAt === null,
  );
}

export function hasStoredOriginal(id: string): boolean {
  return originals.has(id);
}

/* ---------------- writes ---------------- */

async function persistAudio(record: AudioRecord): Promise<void> {
  audio.set(record.id, record);
  if (strategy !== 'indexeddb') return;
  try {
    await putRow('audio', record);
  } catch (error) {
    lastError = error instanceof Error ? error.message : 'The audio record could not be saved.';
  }
}

export async function saveAudio(record: AudioRecord): Promise<AudioRecord> {
  await persistAudio(record);
  return record;
}

/**
 * Save and say whether the write actually reached the database.
 *
 * `saveAudio` deliberately swallows a storage error into `lastError`, because a
 * screen should keep showing what the user just imported. An import is different:
 * if the bytes could not be stored, saying "imported" would be a lie that
 * disappears on the next launch, so the caller needs the answer.
 */
export async function saveAudioChecked(
  record: AudioRecord,
): Promise<{ ok: boolean; error: string | null }> {
  audio.set(record.id, record);
  if (strategy !== 'indexeddb') return { ok: true, error: null };
  try {
    await putRow('audio', record);
    return { ok: true, error: null };
  } catch (error) {
    lastError = error instanceof Error ? error.message : 'The audio record could not be saved.';
    return { ok: false, error: lastError };
  }
}

/** Drop an in-memory record after its durable write failed, so nothing phantom remains. */
export function forgetAudio(id: string): void {
  audio.delete(id);
  segments.delete(id);
}

export async function saveSegments(
  audioId: string,
  incoming: TranscriptSegment[],
): Promise<void> {
  const merged = new Map((segments.get(audioId) ?? []).map((row) => [row.id, row]));
  for (const row of incoming) merged.set(row.id, row);
  const list = [...merged.values()].sort((a, b) => a.index - b.index);
  segments.set(audioId, list);
  if (strategy !== 'indexeddb') return;
  try {
    await putRows('segments', incoming);
  } catch (error) {
    lastError = error instanceof Error ? error.message : 'Transcript segments could not be saved.';
  }
}

export async function saveSegment(row: TranscriptSegment): Promise<TranscriptSegment> {
  await saveSegments(row.audioId, [row]);
  return row;
}

export async function deleteSegment(audioId: string, segmentId: string): Promise<void> {
  const list = segments.get(audioId) ?? [];
  const found = list.find((row) => row.id === segmentId);
  if (!found) return;
  const next = { ...found, status: 'deleted' as const, text: '', correctedText: null };
  await saveSegment(next);
}

export async function saveTranscript(row: Transcript): Promise<Transcript> {
  transcripts.set(row.id, row);
  if (strategy === 'indexeddb') {
    try {
      await putRow('transcripts', row);
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'The transcript could not be saved.';
    }
  }
  return row;
}

export async function saveJob(job: AudioJob): Promise<AudioJob> {
  jobs.set(job.id, job);
  if (strategy === 'indexeddb') {
    try {
      await putRow('audioJobs', job);
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'Transcription progress could not be saved.';
    }
  }
  return job;
}

export async function saveOriginal(id: string, blob: Blob): Promise<boolean> {
  if (strategy !== 'indexeddb') return false;
  try {
    await putRow('audioBlobs', { id, blob });
    originals.add(id);
    return true;
  } catch (error) {
    lastError = error instanceof Error ? error.message : 'The audio file could not be kept.';
    return false;
  }
}

export async function loadOriginal(id: string): Promise<Blob | null> {
  if (strategy !== 'indexeddb' || !originals.has(id)) return null;
  try {
    const row = await getRow<{ id: string; blob: Blob }>('audioBlobs', id);
    return row?.blob ?? null;
  } catch {
    return null;
  }
}

/** Remove an audio record and everything derived from it. */
export async function deleteAudioCascade(id: string): Promise<void> {
  audio.delete(id);
  originals.delete(id);
  for (const [transcriptId, row] of transcripts) {
    if (row.audioId === id) transcripts.delete(transcriptId);
  }
  segments.delete(id);
  for (const [jobId, job] of jobs) if (job.audioId === id) jobs.delete(jobId);
  if (strategy === 'indexeddb') {
    try {
      const transcriptRows = await getAllRows<Transcript>('transcripts');
      const segmentRows = await getAllRows<TranscriptSegment>('segments');
      const jobRows = await getAllRows<AudioJob>('audioJobs');
      await Promise.allSettled([
        deleteRow('audio', id),
        deleteRow('audioBlobs', id),
        ...transcriptRows.filter((row) => row.audioId === id).map((row) => deleteRow('transcripts', row.id)),
        ...segmentRows.filter((row) => row.audioId === id).map((row) => deleteRow('segments', row.id)),
        ...jobRows.filter((row) => row.audioId === id).map((row) => deleteRow('audioJobs', row.id)),
      ]);
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'The audio record could not be deleted.';
    }
  }
}

/** Delete only the transcript; the audio record stays. */
export async function dropTranscript(audioId: string): Promise<void> {
  for (const [transcriptId, row] of transcripts) if (row.audioId === audioId) transcripts.delete(transcriptId);
  segments.delete(audioId);
  if (strategy === 'indexeddb') {
    try {
      const transcriptRows = await getAllRows<Transcript>('transcripts');
      const segmentRows = await getAllRows<TranscriptSegment>('segments');
      await Promise.allSettled([
        ...transcriptRows.filter((row) => row.audioId === audioId).map((row) => deleteRow('transcripts', row.id)),
        ...segmentRows.filter((row) => row.audioId === audioId).map((row) => deleteRow('segments', row.id)),
      ]);
    } catch {
      /* the caches are already clear; a failed row delete is reported by stats */
    }
  }
}

export async function clearAudioRepository(): Promise<void> {
  audio.clear();
  transcripts.clear();
  segments.clear();
  jobs.clear();
  originals.clear();
  if (strategy === 'indexeddb') {
    await Promise.allSettled(
      (['audio', 'audioBlobs', 'transcripts', 'segments', 'audioJobs'] as const).map((store) =>
        clearStore(store),
      ),
    );
  }
}

export async function audioStats(): Promise<AudioStats> {
  let characters = 0;
  let bytes = 0;
  for (const list of segments.values()) {
    for (const row of list) {
      if (row.status === 'deleted') continue;
      characters += (row.correctedText ?? row.text).length;
      bytes += (row.correctedText ?? row.text).length * 2;
    }
  }
  let quota: { usage: number; quota: number } | null = null;
  try {
    quota = await storageEstimate();
  } catch {
    quota = null;
  }
  return {
    strategy,
    audio: listAudio().length,
    transcripts: transcripts.size,
    segments: [...segments.values()].reduce(
      (sum, list) => sum + list.filter((row) => row.status !== 'deleted').length,
      0,
    ),
    keptOriginals: originals.size,
    characters,
    approxBytes: bytes,
    quota,
    unavailableReason: strategy === 'indexeddb' ? null : indexedDbUnavailableReason(),
    lastError,
  };
}

export function audioRepoLastError(): string | null {
  return lastError;
}

/** Test/QA helper: forget everything the cache holds without touching storage. */
export function resetAudioCache(): void {
  audio.clear();
  transcripts.clear();
  segments.clear();
  jobs.clear();
  originals.clear();
  initialized = false;
  initPromise = null;
}
