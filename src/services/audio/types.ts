/**
 * Audio intelligence — the data model (Prompt 20).
 *
 * Three ideas shape every type here:
 *
 *   1. **A transcript is evidence, not truth.** Every segment records where it
 *      came from (chunk, byte range, time range) and *how* it was produced
 *      (which engine), so a correction can be told apart from a recognition and a
 *      recognition from a guess. Nothing is ever reported as "spoken" without a
 *      segment behind it.
 *   2. **Confidence only when the engine gives one.** Vosk reports none, so the
 *      field is `null` and the UI says so. A percentage is never invented.
 *   3. **Provenance survives approval.** A memory made from a transcript keeps the
 *      audio id, the segment ids, the timestamp range and the exact words, so a
 *      claim can always be traced back to the moment it was said.
 */

export type AudioSource = 'saf' | 'file-input' | 'recording';

/** What the importer could work out about a file's audio content. */
export interface AudioInfo {
  /** Container/codec as the platform reports it ("audio/mpeg", "audio/mp4"). */
  mimeType: string;
  /** Duration in seconds, when the file's own metadata gives one. */
  durationSeconds: number | null;
  sampleRate: number | null;
  channels: number | null;
  /** True when this app can turn the file into samples it can transcribe. */
  decodable: boolean;
  /** How decoding was/will be done: native MediaCodec, a WAV parse, or not at all. */
  decodeMethod: 'native' | 'wav-pcm' | 'none';
  /** Why it cannot be decoded, if it cannot. */
  reason?: string;
  /** Container name for the UI ("MPEG audio", "MPEG-4 audio", "WAV (PCM)"). */
  label: string;
}

export type AudioStatus =
  | 'ready' // metadata read, waiting for the user to start transcription
  | 'unsupported' // could not be decoded; kept as a reference with a reason
  | 'failed'; // processing failed; retryable

export type JobStatus = 'queued' | 'running' | 'paused' | 'cancelled' | 'done' | 'failed';

/** One chunk of work. Chunks are fixed-length so ordering is checkable. */
export interface AudioChunkPlan {
  index: number;
  startMs: number;
  endMs: number;
}

/** Where a transcription actually came from. */
export interface TranscriptionEngineInfo {
  /** "vosk" | "test-double" | "none" */
  id: string;
  label: string;
  /** Language the model was loaded for, as the model reports it. */
  language: string | null;
  /** True when the engine ran without touching a network at the time of use. */
  onDevice: boolean;
  /** Model name/version when the engine reports one. */
  model: string | null;
}

export interface TranscriptSegment {
  id: string;
  audioId: string;
  /** Position in the transcript, 0-based, stable and used for ordering. */
  index: number;
  chunkIndex: number;
  /** Milliseconds from the start of the audio. */
  startMs: number;
  endMs: number;
  /** The recognised words, verbatim from the engine. */
  text: string;
  /** Words the user typed over the top; when set it is what memories use. */
  correctedText: string | null;
  /** Language the engine reported for this segment, when it reports one. */
  language: string | null;
  /** Only when the engine genuinely provides one (0–100), else null. */
  confidence: number | null;
  status: 'recognised' | 'empty' | 'failed' | 'deleted';
  /** Why a segment failed, when it did. */
  error?: string;
  /** Words with their own timings, when the engine provides them. */
  words?: { word: string; startMs: number; endMs: number }[];
  createdAt: string;
  /** Last time the user edited this segment. */
  editedAt?: string;
}

export interface Transcript {
  id: string;
  audioId: string;
  /** 0–100 progress of the job that produced it. */
  progress: number;
  /** Segment ids in order — the transcript's own table of contents. */
  segmentIds: string[];
  engine: TranscriptionEngineInfo;
  /** Languages detected/requested, with the uncertainty kept visible. */
  languages: {
    requested: string;
    /** What the engine actually loaded. */
    loaded: string | null;
    /** True when the app could not confirm the language of the audio. */
    uncertain: boolean;
    note?: string;
  };
  /** Total recognised characters, for a fast "is this useful" test. */
  characterCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface AudioRecord {
  id: string;
  /** Content hash (SHA-256) — the same file imported twice is the same record. */
  hash: string;
  fileExternalId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  source: AudioSource;
  /** SAF URI, when the bytes came through the picker. */
  uri?: string;
  info: AudioInfo;
  title: string;
  titleOrigin: 'file' | 'user' | 'rule';
  status: AudioStatus;
  reason?: string;
  notes: string[];
  importedAt: string;
  /** Set when the user chose to keep a copy of the original audio. */
  keepsOriginal: boolean;
  /** Job id of the most recent transcription attempt. */
  jobId: string | null;
  /** 0–100, mirrored from the job for the list row. */
  progress: number;
  /** True when a transcript with at least one segment exists. */
  transcribed: boolean;
  /** Set once the user approves; the memories created from it. */
  memoryIds: string[];
  reviewed: boolean;
  excluded: boolean;
  deletedAt?: string;
}

export interface AudioJob {
  id: string;
  audioId: string;
  status: JobStatus;
  /** Plan is fixed at creation so a resumed job does the same work. */
  plan: AudioChunkPlan[];
  cursor: number;
  completedChunks: number;
  failedChunks: number;
  /** Segment ids written so far, in order. */
  segmentIds: string[];
  engine: TranscriptionEngineInfo;
  language: string;
  startedAt: string;
  updatedAt: string;
  finishedAt: string | null;
  error?: string;
  /** Bytes of PCM per chunk, so a resumed job re-seeks to the same offsets. */
  chunkBytes: number;
  sampleRate: number;
}

/** A memory proposal extracted from approved transcript text. */
export type VoiceProposalKind =
  | 'task'
  | 'commitment'
  | 'decision'
  | 'meeting'
  | 'project'
  | 'person'
  | 'date'
  | 'reminder'
  | 'contact'
  | 'statement';

export interface VoiceProposal {
  id: string;
  kind: VoiceProposalKind;
  /** One line the user will recognise ("Finish the invoice export by Friday"). */
  text: string;
  /** The exact words from the transcript that support it. */
  quote: string;
  segmentIds: string[];
  /** Timestamp range spanned by the supporting segments. */
  startMs: number;
  endMs: number;
  /** Which rule produced it, e.g. "commitment-verb". */
  method: string;
  /** 0–100, only when a rule genuinely scored it; null otherwise. */
  confidence: number | null;
  /** Needs the user's eye: an unclear name, an ambiguous date, an unsure verb. */
  needsReview: boolean;
  reviewReason?: string;
  /** Pre-filled values the review screen can accept in one tap. */
  dueAt?: string | null;
  people?: string[];
  /** True when the user kept it (default: high-confidence rules only). */
  selected: boolean;
}

/** A transcript segment turned into an Ask AI citation. */
export interface TranscriptMatch {
  audioId: string;
  transcriptId: string;
  segmentId: string;
  title: string;
  fileName: string;
  durationSeconds: number | null;
  score: number;
  reasons: string[];
  excerpt: string;
  startMs: number;
  endMs: number;
  /** Timestamp range of the whole supporting run, for a wider jump target. */
  contextStartMs: number;
  contextEndMs: number;
  /** True when the words are the user's correction rather than recognition. */
  corrected: boolean;
  confidence: number | null;
  language: string | null;
  date: string;
}
