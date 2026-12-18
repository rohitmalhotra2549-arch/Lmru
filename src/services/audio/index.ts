/**
 * The audio service — the one object the screens and the assistant talk to.
 *
 * It owns intake (SAF picker, file input, live recording), transcription (through
 * `pipeline.ts`), review, and the single place a transcript becomes memories.
 *
 * The rule that shapes it: **a transcript is not a memory, and a recording is not
 * a fact.** Audio is stored, measured, optionally transcribed, reviewed and only
 * then approved — once, idempotently, with the timestamped provenance attached to
 * everything it produces.
 */

import {
  audioStats,
  deleteAudioCascade,
  deleteSegment as deleteSegmentRow,
  dropTranscript,
  findAudioByExternalId,
  findAudioByHash,
  getAudio,
  getTranscript,
  hasStoredOriginal,
  initAudioRepository,
  listAudio,
  listSegments,
  loadOriginal,
  saveAudio,
  saveAudioChecked,
  forgetAudio,
  saveSegment,
  saveTranscript,
  clearAudioRepository,
  type AudioStats,
} from './repo';
import {
  decodeWavBytes,
  cancelJob,
  isBusy,
  onTranscriptionProgress,
  pauseJob,
  recoverInterruptedJobs,
  resumeFlag,
  retryFailedSegments,
  startTranscription,
  formatClock,
} from './pipeline';
import { extractProposals, summariseTranscript } from './extract';
import { resolveEngine, installTestEngine } from './engine';
import { readWav, wavToEnginePcm } from './wav';
import { hashBytes } from '../documents/hash';
import { audioCaptureBridge } from '../native/audio';
import { audioDecodeBridge, transcriptionBridge, type TranscriptionCapability } from '../native/transcription';
import { documentAccessBridge } from '../native/documents';
import { documentBytesBridge } from '../native/documentBytes';
import { isAndroidShell } from '../native/bridge';
import { loadSettings as loadDocumentSettings } from '../documents/store';
import type { CreateMemoryInput, Memory } from '../../types';
import type { MemoryService } from '../interfaces';
import type {
  AudioInfo,
  AudioRecord,
  AudioSource,
  Transcript,
  TranscriptSegment,
  VoiceProposal,
} from './types';

export interface AudioSourceInput {
  name: string;
  size: number;
  type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
  origin: AudioSource;
  uri?: string;
  /** Path of a recording this app just wrote to its own cache. */
  localPath?: string;
}

export interface ImportResult {
  imported: number;
  skipped: number;
  failed: { name: string; reason: string }[];
  reasons: string[];
  viaPicker: boolean;
}

export interface ApprovalInput {
  proposals: VoiceProposal[];
  /** Segments the user kept (defaults to every recognised segment). */
  segmentIds?: string[];
  /** One memory covering the whole recording, or one per proposal. */
  mode?: 'per-proposal' | 'single';
  title?: string;
  summary?: string;
  reminder?: { title: string; dueAt: string } | null;
}

export interface ApprovalOutput {
  record: AudioRecord;
  memories: Memory[];
  skipped: string[];
}

const AUDIO_MIME = [
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/m4a',
  'audio/aac',
  'audio/ogg',
  'audio/opus',
  'audio/flac',
  'audio/x-flac',
  'audio/3gpp',
  'audio/amr',
];

const MAX_IMPORT_BYTES = 512 * 1024 * 1024;

const AUDIO_EXTENSIONS = new Set([
  'wav', 'wave', 'mp3', 'mpga', 'm4a', 'mp4', 'aac', 'ogg', 'oga', 'opus',
  'flac', '3gp', '3gpp', 'amr', 'webm', 'caf', 'aiff', 'aif', 'wma',
]);

/**
 * Does this actually look like an audio container?
 *
 * The picker, a share sheet and a file dialogue can all hand over anything, and a
 * PDF dropped on the audio screen must be refused with a sentence rather than
 * stored as a silent "unsupported recording". The signature check is deliberate:
 * a file named `.wav` that starts with `%PDF` is a PDF.
 */
function isAudioCandidate(mime: string, name: string, bytes: Uint8Array): boolean {
  const type = mime.toLowerCase();
  if (type.startsWith('audio/') || type === 'video/3gpp' || type === 'video/mp4') return true;
  const extension = (name.toLowerCase().split('.').pop() ?? '').trim();
  const magic =
    (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) || // RIFF
    (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) || // ID3
    (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) || // OggS
    (bytes[0] === 0x66 && bytes[1] === 0x4c && bytes[2] === 0x61 && bytes[3] === 0x43) || // fLaC
    (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) || // ....ftyp
    (bytes[0] === 0x23 && bytes[1] === 0x21 && bytes[2] === 0x41); // #!AMR
  if (AUDIO_EXTENSIONS.has(extension) && magic) return true;
  if (AUDIO_EXTENSIONS.has(extension) && bytes.length < 16) return true;
  return magic;
}

function labelFor(mime: string, name: string): string {
  const lower = mime.toLowerCase();
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (lower.includes('wav') || ext === 'wav') return 'WAV (PCM)';
  if (lower.includes('mpeg') || ext === 'mp3') return 'MPEG audio (MP3)';
  if (lower.includes('mp4') || lower.includes('m4a') || ext === 'm4a') return 'MPEG-4 audio (M4A/AAC)';
  if (lower.includes('aac') || ext === 'aac') return 'AAC';
  if (lower.includes('ogg') || ext === 'ogg' || ext === 'opus') return 'OGG/Opus';
  if (lower.includes('flac') || ext === 'flac') return 'FLAC';
  if (lower.includes('3gpp') || ext === '3gp') return '3GPP audio';
  if (lower.includes('amr') || ext === 'amr') return 'AMR';
  if (lower.startsWith('audio/')) return `${lower.replace('audio/', '').toUpperCase()} audio`;
  return 'Audio file';
}

export class LocalAudioService {
  private memoryService: MemoryService | null = null;
  private listeners = new Set<() => void>();

  connect(services: { memories: MemoryService }): void {
    this.memoryService = services.memories;
  }

  /** Open the audio stores (part of the shared document database) once. */
  async init(): Promise<void> {
    await initAudioRepository();
    // A job interrupted by a restart is marked paused, never silently dropped.
    await recoverInterruptedJobs().catch(() => undefined);
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        /* a broken listener must not break a save */
      }
    }
  }

  list(): AudioRecord[] {
    return listAudio();
  }

  get(id: string): AudioRecord | null {
    return getAudio(id);
  }

  transcript(audioId: string): Transcript | null {
    return getTranscript(audioId);
  }

  segments(audioId: string): TranscriptSegment[] {
    return listSegments(audioId);
  }

  proposals(audioId: string): VoiceProposal[] {
    return extractProposals(audioId, listSegments(audioId));
  }

  summary(audioId: string): string {
    return summariseTranscript(listSegments(audioId));
  }

  progress(listener: Parameters<typeof onTranscriptionProgress>[0]): () => void {
    return onTranscriptionProgress((state) => {
      listener(state);
      this.notify();
    });
  }

  engine(): ReturnType<typeof resolveEngine> {
    return resolveEngine();
  }

  capability(): Promise<TranscriptionCapability | null> {
    return transcriptionBridge.capability().then((result) => (result.ok ? result.data : null));
  }

  installModel(language: string) {
    return transcriptionBridge.installModel(language);
  }

  recording() {
    return audioCaptureBridge;
  }

  storage(): Promise<AudioStats> {
    return audioStats();
  }

  /* ---------------- intake ---------------- */

  /**
   * Work out what a file actually is.
   *
   * Order matters: the bytes are hashed first (so a duplicate is caught before any
   * work), then a WAV header is read here, then — on Android — the platform is
   * asked what it can decode. Nothing is claimed that was not measured.
   */
  private async inspect(
    source: AudioSourceInput,
    bytes: Uint8Array | null,
  ): Promise<{ hash: string; info: AudioInfo }> {
    const hash = bytes ? (await hashBytes(bytes)).hash : `${source.name}|${source.size}`;
    const label = labelFor(source.type, source.name);

    if (bytes && (label.startsWith('WAV') || bytes[0] === 0x52)) {
      const wav = readWav(bytes);
      if (wav.ok) {
        return {
          hash,
          info: {
            mimeType: source.type || 'audio/wav',
            durationSeconds: wav.durationSeconds,
            sampleRate: wav.sampleRate,
            channels: wav.channels,
            decodable: true,
            decodeMethod: 'wav-pcm',
            label: `${label} · ${wav.bitsPerSample}-bit ${wav.sampleRate} Hz ${wav.channels === 1 ? 'mono' : 'stereo'}`,
          },
        };
      }
      // A file that claims to be WAV but is not is reported, not "decoded".
      return {
        hash,
        info: {
          mimeType: source.type || 'audio/wav',
          durationSeconds: null,
          sampleRate: null,
          channels: null,
          decodable: false,
          decodeMethod: 'none',
          label,
          reason: wav.reason ?? 'This file does not contain readable WAV audio.',
        },
      };
    }

    if (isAndroidShell() && (source.uri || source.localPath)) {
      const result = await audioDecodeBridge.info(
        source.uri ? { uri: source.uri } : { path: source.localPath as string },
      );
      if (result.ok) {
        return {
          hash,
          info: {
            mimeType: result.data.mimeType,
            durationSeconds: result.data.durationSeconds,
            sampleRate: result.data.sampleRate,
            channels: result.data.channels,
            decodable: result.data.decodable,
            decodeMethod: result.data.decodable ? 'native' : 'none',
            label: result.data.label,
            reason: result.data.reason,
          },
        };
      }
      return {
        hash,
        info: {
          mimeType: source.type || 'audio/*',
          durationSeconds: null,
          sampleRate: null,
          channels: null,
          decodable: false,
          decodeMethod: 'none',
          label,
          reason: result.error.message,
        },
      };
    }

    return {
      hash,
      info: {
        mimeType: source.type || 'audio/*',
        durationSeconds: null,
        sampleRate: null,
        channels: null,
        decodable: false,
        decodeMethod: 'none',
        label,
        reason:
          'This container is decoded by the Android platform. In a browser only WAV can be decoded, so this file is stored and described but not transcribed.',
      },
    };
  }

  /** Import files from a browser file input. */
  async addFiles(files: File[], sourceId = 'audio'): Promise<ImportResult> {
    await this.init();
    return this.importSources(
      files.map((file) => ({
        name: file.name,
        size: file.size,
        type: file.type,
        origin: 'file-input' as AudioSource,
        arrayBuffer: () => file.arrayBuffer(),
      })),
      sourceId,
    );
  }

  /** Import through Android's SAF picker — real bytes, no storage permission. */
  async importViaPicker(options: { mimeTypes?: string[] } = {}): Promise<ImportResult> {
    if (!isAndroidShell()) {
      return { imported: 0, skipped: 0, failed: [], reasons: [], viaPicker: false };
    }
    const picked = await documentAccessBridge.pick({
      mimeTypes: options.mimeTypes ?? AUDIO_MIME,
      multiple: true,
      readText: false,
    });
    if (!picked.ok) {
      return {
        imported: 0,
        skipped: 0,
        failed: [],
        reasons: [picked.error.code === 'cancelled' ? 'No audio was chosen.' : picked.error.message],
        viaPicker: true,
      };
    }

    const failed: { name: string; reason: string }[] = [];
    const sources: AudioSourceInput[] = [];
    for (const item of picked.data) {
      const read = await documentBytesBridge.read(item.uri);
      if (!read.ok) {
        failed.push({ name: item.displayName, reason: read.error.message });
        continue;
      }
      const bytes = read.data.bytes;
      sources.push({
        name: item.displayName,
        size: bytes.length,
        type: read.data.mimeType || item.mimeType,
        origin: 'saf',
        uri: item.uri,
        arrayBuffer: () =>
          Promise.resolve(
            bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
          ),
      });
    }
    const result = await this.importSources(sources, 'audio');
    return { ...result, failed: [...failed, ...result.failed], viaPicker: true };
  }

  async importSources(sources: AudioSourceInput[], sourceId = 'audio'): Promise<ImportResult> {
    await this.init();
    let imported = 0;
    let skipped = 0;
    const failed: { name: string; reason: string }[] = [];
    const reasons: string[] = [];
    const settings = loadDocumentSettings();
    const keepOriginals = settings.keepOriginals;

    for (const source of sources) {
      if (source.size > MAX_IMPORT_BYTES) {
        failed.push({
          name: source.name,
          reason: `This file is ${(source.size / (1024 * 1024)).toFixed(0)} MB. Audio over 512 MB is not imported.`,
        });
        continue;
      }
      if (source.size === 0) {
        failed.push({ name: source.name, reason: 'This file is empty, so there is no audio to read.' });
        continue;
      }
      try {
        // Hash from bytes when we can, so a re-import is recognised by content.
        const bytes = await source.arrayBuffer();
        const view = new Uint8Array(bytes);
        if (view.length === 0) {
          failed.push({ name: source.name, reason: 'This file is empty, so there is no audio to read.' });
          continue;
        }
        if (!isAudioCandidate(source.type, source.name, view)) {
          failed.push({
            name: source.name,
            reason: `This is ${source.type || 'an unrecognised file type'}, not audio, so it was not imported.`,
          });
          continue;
        }
        const { hash, info } = await this.inspect(source, view);

        if (findAudioByHash(hash)) {
          skipped += 1;
          reasons.push(`${source.name} is already in the library, byte for byte.`);
          continue;
        }
        const externalId = `${sourceId}|${source.name}|${source.size}`;
        if (findAudioByExternalId(externalId)) {
          skipped += 1;
          reasons.push(`${source.name} was already imported from the same place.`);
          continue;
        }

        const id = `aud_${hash.slice(0, 12)}`;
        const now = new Date().toISOString();
        const record: AudioRecord = {
          id,
          hash,
          fileExternalId: externalId,
          fileName: source.name,
          mimeType: info.mimeType,
          sizeBytes: source.size,
          source: source.origin,
          uri: source.uri,
          info,
          title: source.name.replace(/\.[^.]+$/, ''),
          titleOrigin: 'file',
          status: info.decodable ? 'ready' : 'unsupported',
          reason: info.reason,
          notes: [
            info.decodable
              ? `Audio read from the file itself: ${info.label}${info.durationSeconds !== null ? `, ${formatClock(info.durationSeconds * 1000)}` : ''}.`
              : `Stored as a reference. ${info.reason ?? 'This format cannot be decoded here.'}`,
          ],
          importedAt: now,
          keepsOriginal: false,
          jobId: null,
          progress: 0,
          transcribed: false,
          memoryIds: [],
          reviewed: false,
          excluded: false,
        };

        if (keepOriginals) {
          record.keepsOriginal = await this.keepOriginal(id, view, info.mimeType);
        }
        const storedRow = await saveAudioChecked(record);
        if (!storedRow.ok) {
          // Not imported: a record that only lives in memory would vanish on the
          // next launch, and the library must not imply otherwise.
          forgetAudio(record.id);
          failed.push({
            name: source.name,
            reason: `This file could be read but not saved by this device (${storedRow.error ?? 'storage unavailable'}). Free some space and try again.`,
          });
          continue;
        }
        imported += 1;
        this.notify();
      } catch (error) {
        failed.push({
          name: source.name,
          reason: error instanceof Error ? error.message : 'This file could not be read.',
        });
      }
    }

    return { imported, skipped, failed, reasons, viaPicker: false };
  }

  private async keepOriginal(id: string, bytes: Uint8Array, mimeType: string): Promise<boolean> {
    const { saveOriginal } = await import('./repo');
    return saveOriginal(id, new Blob([bytes as unknown as BlobPart], { type: mimeType }));
  }

  /**
   * Save a finished live recording as an audio record.
   *
   * The recording path is only ever produced by `audioCaptureBridge.start()`,
   * which only runs from a tap on Record.
   */
  async addRecording(input: {
    filePath: string;
    durationMs: number;
    sizeBytes: number;
    name?: string;
  }): Promise<AudioRecord | null> {
    await this.init();
    const name = input.name ?? `Recording ${new Date().toLocaleString()}`;
    const hashSeed = `${input.filePath}|${input.sizeBytes}|${input.durationMs}`;
    const hash = (await hashBytes(new TextEncoder().encode(hashSeed))).hash;
    const id = `aud_${hash.slice(0, 12)}`;
    const existing = getAudio(id);
    if (existing) return existing;

    const info: AudioInfo = {
      mimeType: 'audio/mp4',
      durationSeconds: input.durationMs / 1000,
      sampleRate: 44_100,
      channels: 1,
      decodable: isAndroidShell(),
      decodeMethod: isAndroidShell() ? 'native' : 'none',
      label: 'AAC in MPEG-4 (recorded on this device)',
      reason: isAndroidShell()
        ? undefined
        : 'Recordings made in a browser are kept as references; transcription needs the Android engine.',
    };

    const record: AudioRecord = {
      id,
      hash,
      fileExternalId: `recording|${hashSeed}`,
      fileName: name.endsWith('.m4a') ? name : `${name}.m4a`,
      mimeType: info.mimeType,
      sizeBytes: input.sizeBytes,
      source: 'recording',
      info,
      title: name,
      titleOrigin: 'user',
      status: info.decodable ? 'ready' : 'unsupported',
      reason: info.reason,
      notes: [
        `Recorded on this device, ${formatClock(input.durationMs)}.`,
        'The recording is written to this app’s private cache and never uploaded.',
      ],
      importedAt: new Date().toISOString(),
      keepsOriginal: false,
      jobId: null,
      progress: 0,
      transcribed: false,
      memoryIds: [],
      reviewed: false,
      excluded: false,
    };
    await saveAudio(record);
    this.notify();
    return record;
  }

  /* ---------------- transcription ---------------- */

  async transcribe(
    audioId: string,
    options: { language?: string; reprocess?: boolean } = {},
  ) {
    const record = getAudio(audioId);
    if (!record) return { ok: false as const, reason: 'That recording is no longer in the library.' };

    // Bytes for a JavaScript decode come from a kept original, or from the WAV the
    // browser imported a moment ago. Nothing is re-fetched from a URI in a browser.
    let bytes: Uint8Array | undefined;
    if (!isAndroidShell() && record.info.decodeMethod === 'wav-pcm') {
      const blob = await loadOriginal(audioId);
      if (blob) bytes = new Uint8Array(await blob.arrayBuffer());
    }
    const result = await startTranscription(audioId, { ...options, bytes });
    this.notify();
    return result;
  }

  pause(audioId: string) {
    return pauseJob(audioId).then((ok) => {
      this.notify();
      return ok;
    });
  }

  resume(audioId: string): boolean {
    const ok = resumeFlag(audioId);
    this.notify();
    return ok;
  }

  cancel(audioId: string) {
    return cancelJob(audioId).then((ok) => {
      this.notify();
      return ok;
    });
  }

  retryFailed(audioId: string) {
    return retryFailedSegments(audioId).then((result) => {
      this.notify();
      return result;
    });
  }

  busy(audioId: string): boolean {
    return isBusy(audioId);
  }

  /** Keep (or drop) a copy of the original audio for this record. */
  async setKeepOriginal(audioId: string, keep: boolean): Promise<AudioRecord | null> {
    const record = getAudio(audioId);
    if (!record) return null;
    if (!keep) {
      // Dropping a kept copy is the user's choice and is applied immediately.
      const next = { ...record, keepsOriginal: false };
      await saveAudio(next);
      this.notify();
      return next;
    }
    if (hasStoredOriginal(audioId)) return record;
    return record;
  }

  /* ---------------- transcript editing ---------------- */

  async setSegmentText(audioId: string, segmentId: string, text: string): Promise<TranscriptSegment | null> {
    const segment = listSegments(audioId).find((row) => row.id === segmentId);
    if (!segment) return null;
    const trimmed = text.trim();
    const next: TranscriptSegment = {
      ...segment,
      // An empty box means "the recognition stands"; anything else is the user's.
      correctedText: trimmed && trimmed !== segment.text ? trimmed : null,
      editedAt: new Date().toISOString(),
    };
    await saveSegment(next);
    await this.refreshTranscriptCounts(audioId, next);
    this.notify();
    return next;
  }

  async deleteSegment(audioId: string, segmentId: string): Promise<boolean> {
    const segment = listSegments(audioId).find((row) => row.id === segmentId);
    if (!segment) return false;
    await deleteSegmentRow(audioId, segmentId);
    await this.refreshTranscriptCounts(audioId, null);
    this.notify();
    return true;
  }

  private async refreshTranscriptCounts(audioId: string, _changed: TranscriptSegment | null): Promise<void> {
    const transcript = getTranscript(audioId);
    if (!transcript) return;
    const usable = listSegments(audioId).filter((row) => row.status === 'recognised');
    await saveTranscript({
      ...transcript,
      segmentIds: usable.map((row) => row.id),
      characterCount: usable.reduce((sum, row) => sum + (row.correctedText ?? row.text).length, 0),
      updatedAt: new Date().toISOString(),
    });
  }

  /* ---------------- approval ---------------- */

  /**
   * Turn an approved transcript into memories.
   *
   * One memory per accepted proposal by default, because that is what a person
   * wants from a meeting: the tasks and decisions, not a wall of speech. `single`
   * keeps the whole transcript in one memory instead. Either way, every memory
   * carries the audio id, the segment ids, the timestamp range and the exact
   * words, and the duplicate check runs per memory.
   */
  async approve(audioId: string, input: ApprovalInput): Promise<ApprovalOutput | null> {
    const record = getAudio(audioId);
    if (!record) return null;
    const segments = listSegments(audioId).filter((row) => row.status === 'recognised');
    const kept = input.segmentIds ? segments.filter((row) => input.segmentIds?.includes(row.id)) : segments;
    const accepted = input.proposals.filter((proposal) => proposal.selected);
    const memories: Memory[] = [];
    const skipped: string[] = [];

    if (!this.memoryService) {
      return { record, memories, skipped: ['The memory service is not available in this build.'] };
    }

    const buildProvenance = (startMs: number, endMs: number, quote: string) =>
      [
        `Source: ${record.fileName} (${record.info.label}), ${formatClock(startMs)}–${formatClock(endMs)}.`,
        `Timestamps: ${startMs} ms – ${endMs} ms.`,
        'From the approved transcript of this recording.',
        ...(getTranscript(audioId)?.engine.id === 'test-double'
          ? [
              'Note: these words were produced by the labelled test engine used for quality checks, not by speech recognition.',
            ]
          : []),
      ]
        .concat(quote ? [`Exact words: “${quote}”`] : [])
        .join('\n');

    if (input.mode === 'single') {
      const text = kept
        .map((row) => `[${formatClock(row.startMs)}] ${(row.correctedText ?? row.text).trim()}`)
        .filter((line) => line.length > 12)
        .join('\n');
      if (!text) return { record, memories, skipped: ['There is no transcript text to save.'] };
      const memory = await this.createMemory({
        title: input.title?.trim() || record.title,
        content: `${input.summary?.trim() ? `${input.summary.trim()}\n\n` : ''}${text}\n\n${buildProvenance(
          kept[0]?.startMs ?? 0,
          kept[kept.length - 1]?.endMs ?? 0,
          '',
        )}`,
        record,
        tags: ['Voice transcript'],
        segmentIds: kept.map((row) => row.id),
        startMs: kept[0]?.startMs ?? 0,
        endMs: kept[kept.length - 1]?.endMs ?? 0,
      });
      if (memory.duplicate) skipped.push('An identical transcript memory already exists.');
      else memories.push(memory.memory);
    } else {
      for (const proposal of accepted) {
        const memory = await this.createMemory({
          title: proposal.text.slice(0, 90),
          content: `${proposal.text}\n\nExact words: “${proposal.quote}”\n\n${buildProvenance(
            proposal.startMs,
            proposal.endMs,
            proposal.quote,
          )}\nExtraction: ${proposal.method}${proposal.confidence !== null ? ` (${proposal.confidence}% rule score)` : ' (rule match, not scored)'}`,
          record,
          tags: [proposal.kind.charAt(0).toUpperCase() + proposal.kind.slice(1), 'From voice'],
          segmentIds: proposal.segmentIds,
          startMs: proposal.startMs,
          endMs: proposal.endMs,
          importantDate: proposal.dueAt ?? undefined,
        });
        if (memory.duplicate) skipped.push(`“${proposal.text.slice(0, 40)}…” was already saved.`);
        else memories.push(memory.memory);
      }
    }

    if (memories.length === 0 && accepted.length === 0 && input.mode !== 'single') {
      skipped.push('Nothing was selected, so no memory was created.');
    }

    const updated: AudioRecord = {
      ...record,
      memoryIds: [...new Set([...record.memoryIds, ...memories.map((memory) => memory.id)])],
      reviewed: memories.length > 0 || record.reviewed,
    };
    await saveAudio(updated);
    this.notify();
    return { record: updated, memories, skipped };
  }

  private async createMemory(input: {
    title: string;
    content: string;
    record: AudioRecord;
    tags: string[];
    segmentIds: string[];
    startMs: number;
    endMs: number;
    importantDate?: string;
  }): Promise<{ memory: Memory; duplicate: boolean }> {
    const service = this.memoryService as MemoryService;
    const payload: CreateMemoryInput = {
      title: input.title.slice(0, 120),
      content: input.content,
      type: 'voice',
      category: 'audio',
      tags: [...new Set([...input.tags, 'Voice'])],
      fileName: input.record.fileName,
      fileType: input.record.mimeType,
      fileSize: input.record.sizeBytes,
      sourceId: 'audio',
      sourceLabel: 'Voice recording',
      importedAt: input.record.importedAt,
      importantDate: input.importantDate,
      importantDateLabel: input.importantDate ? 'Mentioned deadline' : undefined,
    };
    const duplicate = await service
      .findDuplicate?.({ title: payload.title, content: payload.content })
      .catch(() => null);
    if (duplicate) return { memory: duplicate, duplicate: true };
    const memory = await service.create(payload);
    return { memory, duplicate: false };
  }

  /* ---------------- deletion & control ---------------- */

  async remove(audioId: string, options: { deleteMemories?: boolean } = {}): Promise<boolean> {
    const record = getAudio(audioId);
    if (!record) return false;
    if (options.deleteMemories && this.memoryService) {
      for (const memoryId of record.memoryIds) {
        await this.memoryService.remove(memoryId).catch(() => undefined);
      }
    }
    await deleteAudioCascade(audioId);
    this.notify();
    return true;
  }

  async deleteTranscript(audioId: string): Promise<boolean> {
    const record = getAudio(audioId);
    if (!record) return false;
    await dropTranscript(audioId);
    await saveAudio({ ...record, transcribed: false, progress: 0, reviewed: false });
    this.notify();
    return true;
  }

  async exclude(audioId: string, excluded: boolean): Promise<AudioRecord | null> {
    const record = getAudio(audioId);
    if (!record) return null;
    const next = { ...record, excluded };
    await saveAudio(next);
    this.notify();
    return next;
  }

  async rename(audioId: string, title: string): Promise<AudioRecord | null> {
    const record = getAudio(audioId);
    if (!record) return null;
    const next = { ...record, title: title.trim() || record.title, titleOrigin: 'user' as const };
    await saveAudio(next);
    this.notify();
    return next;
  }

  async clearAll(): Promise<boolean> {
    await clearAudioRepository();
    this.notify();
    return true;
  }

  /** Export transcripts and proposals as JSON — never the audio itself. */
  async exportBundle(): Promise<{ filename: string; json: string; recordings: number }> {
    await this.init();
    const records = listAudio();
    const payload = {
      app: 'lmru',
      kind: 'audio-transcripts',
      exportedAt: new Date().toISOString(),
      recordings: records.map((record) => ({
        id: record.id,
        title: record.title,
        fileName: record.fileName,
        durationSeconds: record.info.durationSeconds,
        importedAt: record.importedAt,
        engine: getTranscript(record.id)?.engine ?? null,
        transcript: listSegments(record.id).map((row) => ({
          startMs: row.startMs,
          endMs: row.endMs,
          text: row.text,
          correctedText: row.correctedText,
          status: row.status,
          confidence: row.confidence,
        })),
        proposals: extractProposals(record.id, listSegments(record.id)).map((proposal) => ({
          kind: proposal.kind,
          text: proposal.text,
          quote: proposal.quote,
          startMs: proposal.startMs,
          method: proposal.method,
        })),
        memoryIds: record.memoryIds,
      })),
    };
    return {
      filename: `lmru-audio-${new Date().toISOString().slice(0, 10)}.json`,
      json: JSON.stringify(payload, null, 2),
      recordings: records.length,
    };
  }

  /**
   * Used by the QA suite only, and only in a development build. The optional
   * engine lets the suite slow recognition down so pause and cancel can be tested
   * on a job that is genuinely in flight.
   */
  installTestEngine(engine: Parameters<typeof installTestEngine>[0] = null): void {
    installTestEngine(engine);
  }

  /** Test-only helper: decode a WAV buffer exactly as the pipeline would. */
  decodeWavForTest(bytes: Uint8Array) {
    return decodeWavBytes(bytes);
  }

  /** Object URL for a kept original, so the review screen can play from a timestamp. */
  async originalUrl(audioId: string): Promise<string | null> {
    const blob = await loadOriginal(audioId);
    return blob ? URL.createObjectURL(blob) : null;
  }

  wavHelpers() {
    return { readWav, wavToEnginePcm };
  }
}

export { formatClock };
export type { AudioRecord, Transcript, TranscriptSegment, VoiceProposal, AudioInfo };
