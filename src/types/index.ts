/**
 * Domain types for Let Me Remind You (LMRU).
 *
 * These types are provider-agnostic: they describe the app's domain, not any
 * particular backend. When Supabase is connected in a later phase, the service
 * layer will map database rows to these types — UI components never change.
 */

export type MemoryType = 'note' | 'photo' | 'voice' | 'link' | 'event';

/**
 * The library's organising dimension. `MemoryType` describes how a record was
 * captured (note, photo, link…), while `MemoryCategory` is where it lives in
 * the Memories library. Records created before categories existed are migrated
 * on read by `categoryOf()` in `src/lib/categories.tsx`.
 */
export type MemoryCategory =
  | 'photos'
  | 'documents'
  | 'videos'
  | 'audio'
  | 'notes'
  | 'google'
  | 'purchases'
  | 'travel'
  | 'people'
  | 'dates'
  | 'work'
  | 'other';

/** Where a memory came from — shown on cards and used by the source filter. */
export type MemorySource = 'note' | 'link' | 'document' | 'photo' | 'voice' | 'date';

export type ReminderFrequency = 'once' | 'daily' | 'weekly' | 'monthly' | 'yearly' | 'custom';

/** How pressing a reminder feels. Presentation + sorting only. */
export type ReminderPriority = 'low' | 'medium' | 'high' | 'urgent';

/** Where a reminder or task belongs in the user's life. */
export type ReminderCategory =
  | 'personal'
  | 'work'
  | 'bills'
  | 'health'
  | 'travel'
  | 'shopping'
  | 'followups'
  | 'dates'
  | 'other';

export type ReminderStatus = 'active' | 'completed' | 'snoozed' | 'paused';

export type NotificationType = 'reminder' | 'memory' | 'system';

export interface Memory {
  id: string;
  title: string;
  content: string;
  type: MemoryType;
  tags: string[];
  /** Optional image reference (data URI in local mode; storage URL later). */
  imageUrl?: string;
  location?: string;
  /**
   * Optional reference to a document or link saved with the memory
   * (file name, URL or description). No upload happens in this build —
   * whatever the user types is stored verbatim.
   */
  documentName?: string;
  documentUrl?: string;
  /** Optional important date (deadline, renewal, warranty expiry, birthday). */
  importantDate?: string; // ISO 8601
  /** How the important date should be described, e.g. "Warranty expires". */
  importantDateLabel?: string;
  isPinned: boolean;
  /** Legacy favourite flag, kept so existing local records keep working. */
  isFavorite: boolean;
  /** Starred / important — the primary "star" the library sorts and filters by. */
  isImportant?: boolean;
  /** Library category. Optional in the type so old local rows can be migrated. */
  category?: MemoryCategory;
  /** When the thing itself happened (may differ from when it was saved). */
  memoryDate?: string; // ISO 8601
  /** Saved link. Rendered as a real anchor and included in search. */
  url?: string;
  /** Text transcript for a voice note (recording itself is not captured). */
  transcript?: string;
  /** Metadata of a file attached with the system file/image picker. */
  fileName?: string;
  fileType?: string;
  fileSize?: number;
  reminderId?: string;
  /** v1.3: provenance — which connected source this record came from, if any. */
  sourceId?: string;
  sourceLabel?: string;
  /** Set when the record was created by an import rather than typed by the user. */
  importedAt?: string;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
  /**
   * True when this record was seeded as sample/demo content.
   * Demo records must always be visually identified in the UI.
   */
  isDemo: boolean;
}

export interface Reminder {
  id: string;
  memoryId?: string;
  title: string;
  description?: string;
  dueAt: string; // ISO 8601
  frequency: ReminderFrequency;
  status: ReminderStatus;
  /** Set when the reminder was marked complete (used for consistent labels). */
  completedAt?: string; // ISO 8601
  isDemo: boolean;
  createdAt: string; // ISO 8601
  /** Optional in the type so records written before priorities existed still load. */
  priority?: ReminderPriority;
  category?: ReminderCategory;
  /** Free-form notes shown in the detail view. */
  notes?: string;
  /** Only for `frequency: 'custom'` — repeat every N days. */
  repeatEveryDays?: number;
  updatedAt?: string; // ISO 8601
  /** Last time a foreground notification was fired for this occurrence. */
  notifiedAt?: string; // ISO 8601
  /**
   * Repeating reminders roll forward instead of spawning a second record, so
   * their completion history is kept as a count plus the last completion time.
   */
  completedCount?: number;
  lastCompletedAt?: string; // ISO 8601
}

export type TaskStatus = 'pending' | 'in_progress' | 'completed';

/**
 * A task is a unit of work — separate from a reminder (a time to be nudged) and
 * from a memory (something to remember). Stored in its own local collection.
 */
export interface Task {
  id: string;
  title: string;
  description?: string;
  /** When the task must be done. Optional — "no deadline" is a real state. */
  deadline?: string; // ISO 8601
  priority: ReminderPriority;
  category: ReminderCategory;
  status: TaskStatus;
  createdAt: string; // ISO 8601
  updatedAt: string; // ISO 8601
  completedAt?: string; // ISO 8601
  isDemo: boolean;

  /* ---- v2.2: evidence and provenance (all optional, no migration) ---- */

  /** The memory this task came from, when it was not typed by hand. */
  memoryId?: string;
  /** The label of that memory, so the detail screen can name it without a lookup. */
  sourceLabel?: string;
  /** The sentence that created the task, quoted. */
  evidenceExcerpt?: string;
  /** The person the task is about, when the library knows one. */
  person?: string;
  /** The project it belongs to. */
  project?: string;
  /** The detection that proposed it, so approval is traceable in both directions. */
  detectionId?: string;
  /** Set when the user moved the deadline instead of finishing it. */
  rescheduledFrom?: string; // ISO 8601
  /** Times the user has snoozed it, for the "repeatedly postponed" signal. */
  snoozeCount?: number;
}

export interface User {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string;
  createdAt: string; // ISO 8601
}

export interface NotificationItem {
  id: string;
  title: string;
  body: string;
  type: NotificationType;
  read: boolean;
  /** True for seeded sample notifications so they can be labelled DEMO. */
  isDemo?: boolean;
  createdAt: string; // ISO 8601
}

export interface CreateMemoryInput {
  title: string;
  content: string;
  type: MemoryType;
  category?: MemoryCategory;
  isImportant?: boolean;
  memoryDate?: string;
  tags?: string[];
  imageUrl?: string;
  location?: string;
  documentName?: string;
  documentUrl?: string;
  url?: string;
  transcript?: string;
  fileName?: string;
  fileType?: string;
  fileSize?: number;
  importantDate?: string;
  importantDateLabel?: string;
  /** v1.3: provenance for imported records. */
  sourceId?: string;
  sourceLabel?: string;
  importedAt?: string;
}

export interface CreateReminderInput {
  title: string;
  description?: string;
  dueAt: string;
  frequency?: ReminderFrequency;
  memoryId?: string;
  priority?: ReminderPriority;
  category?: ReminderCategory;
  notes?: string;
  repeatEveryDays?: number;
}

export interface CreateTaskInput {
  title: string;
  description?: string;
  deadline?: string;
  priority?: ReminderPriority;
  category?: ReminderCategory;
}

/* ---------------- conversations & assistant ---------------- */

export type ChatRole = 'user' | 'assistant';

/** What kind of record a citation points at. */
export type SourceKind = 'memory' | 'reminder' | 'task' | 'document' | 'transcript' | 'calendar' | 'contact';

/** A citation shown under an assistant answer. */
export interface ChatSource {
  kind: SourceKind;
  id: string;
  title: string;
  /** Category label (memory) or "Reminder". */
  label: string;
  /** Why this record matched — human readable, derived from the scoring. */
  reason: string;
  /** Which field carried the strongest match (title, tags, description…). */
  field: string;
  snippet: string;
  /** Memory date / due date used for the citation line. */
  date?: string;
  /** What that date represents ("Warranty expires", "Due", "Memory date"). */
  dateLabel?: string;
  /** Relative match strength 0–1, used only for a qualitative indicator. */
  score: number;
  isDemo?: boolean;
  /** The quoted part of the record that matched (memory text, verbatim). */
  excerpt?: string;
  /** How the record was captured ("Typed note", "Imported file"…). */
  sourceLabel?: string;
  /** True when this row is a rule-based fact, not a stored record. */
  suggested?: boolean;
  /** What kind of support this is — drives the badge on the card. */
  support?: 'record' | 'fact-confirmed' | 'fact-suggested' | 'relationship';
  /** True when this record disagrees with another cited record. */
  conflict?: boolean;
  /** Set on fact rows so a correction can target exactly one fact. */
  factId?: string;
  /** Set on relationship rows so an irrelevant link can be removed. */
  relationshipId?: string;

  /* ---- v1.6: document evidence ---- */

  /** Page of the PDF the excerpt was quoted from (null for other formats). */
  page?: number | null;
  /** The imported document this citation points at. */
  documentId?: string;
  /** Position of the excerpt inside the document's extracted text. */
  excerptStart?: number;
  /** v1.7: true when the cited page's words came from on-device text recognition. */
  ocrPage?: boolean;
  /** Mean recogniser confidence for that page, when the engine reported one. */
  ocrConfidence?: number | null;

  /* ---- v1.8: transcript evidence ---- */

  /** Recording this citation points at. */
  audioId?: string;
  /** Where the words were spoken, in ms from the start of the recording. */
  startMs?: number;
  endMs?: number;
  /** True when the quote is the user's correction rather than recognition. */
  corrected?: boolean;
  /** Language the speech model was loaded for (not a detection result). */
  transcriptLanguage?: string | null;
  excerptEnd?: number;

  /* ---- v1.9: calendar evidence ---- */

  /** Occurrence id (`eventId@startMs`) the citation points at. */
  calendarEventId?: string;
  calendarId?: string;
  calendarName?: string;
  /** Local start/end, ISO. Shown with the zone the app is running in. */
  startIso?: string;
  endIso?: string;
  allDay?: boolean;
  timeZone?: string;
  /** Android's STATUS_* value: 1 confirmed, 0 tentative, 2 cancelled. */
  calendarStatus?: number;
  /** True for every calendar row: an entry is a schedule, never an outcome. */
  scheduledOnly?: boolean;
  /** The memory the user approved from this event, when there is one. */
  calendarMemoryId?: string | null;

  /* ---- v1.9: contact evidence ---- */

  contactId?: string;
  /** Confirmed memories behind a contact citation. */
  contactMemoryIds?: string[];
}

/**
 * `partial` means some evidence was found but it does not fully answer the
 * question; `clarify` means the question needs the user to pick one subject.
 */
export type ReplyStatus = 'answered' | 'partial' | 'clarify' | 'no_results';

/** Deterministic local reply. Never generated by an LLM in this build. */
export interface AssistantReply {
  answer: string;
  sources: ChatSource[];
  /** Intent the local query-understanding step detected. */
  intent: string;
  status: ReplyStatus;
  /** True when the answer reused the previous turn's result set. */
  followUp: boolean;
  /** Ids offered as context to the next question (never shown raw). */
  contextIds: string[];
  /**
   * True when the LMRU local rule engine wrote the answer. False only when a
   * configured provider wrote it and its claims passed citation validation.
   */
  isLocal: boolean;

  /* ---- v1.1 additions (all optional so older readers keep working) ---- */

  /** The answer mode that produced this reply. */
  mode?: AnswerMode;
  /** The classified question kind. */
  kind?: QuestionKind;
  /** Citable evidence, including facts, relationships, dates, tasks. */
  evidence?: AnswerEvidence;
  /** Present when `status === 'clarify'`: pick one. */
  clarification?: { question: string; options: ClarificationOption[] };
  /** True when the subject came from the previous turn. */
  usedContext?: boolean;
  /** v1.2: which engine produced the answer and the stages it went through. */
  orchestration?: OrchestrationInfo;

  /* ---- v2.1: multi-memory reasoning ---- */

  /**
   * Present when the answer required combining records (a total, a comparison,
   * a sequence). Carries the arithmetic, every record used, the conflicts found
   * and what was missing — so the UI can show the working instead of asking the
   * user to trust a sentence.
   */
  reasoning?: ReasoningResult;

  /** v2.1: what this conversation is about, across turns. */
  thread?: { label: string; description: string; turns: number };
}

/* ------------------------------------------------------------------ */
/* v2.1: multi-memory reasoning                                        */
/* ------------------------------------------------------------------ */

export type ReasoningKind =
  | 'spend-total'
  | 'amount-lookup'
  | 'compare'
  | 'pending-tasks'
  | 'sequence'
  | 'project-dossier';

export interface ReasoningUsedRecord {
  recordId: string;
  title: string;
  kindLabel: string;
  dateIso: string | null;
  dateKind: 'event' | 'saved' | 'none';
  excerpt: string;
  contribution: string;
  amount?: { value: number; currency: string; raw: string; label: string };
}

export interface ReasoningConflictView {
  recordId: string;
  title: string;
  values: string[];
  note: string;
}

export interface ReasoningResult {
  kind: ReasoningKind;
  verdict: 'answered' | 'partial' | 'refused';
  text: string;
  used: ReasoningUsedRecord[];
  conflicts: ReasoningConflictView[];
  unknowns: string[];
  /** 0–1: the share of the subject's records that actually carried evidence. */
  confidence: number;
  subjectLabel: string | null;
  arithmetic?: { total: number; currency: string; count: number };
}

export interface ChatMessage {
  id: string;
  role: ChatRole;
  text: string;
  createdAt: string;
  /** Assistant messages only. */
  status?: ReplyStatus | 'error';
  sources?: ChatSource[];
  intent?: string;
  followUp?: boolean;
  /** v1.1: which mode produced this answer. */
  mode?: AnswerMode;
  /** v1.1: evidence summary (also embedded in `sources`). */
  evidence?: AnswerEvidence;
  /** v1.1: the answer needs the user to choose a subject first. */
  clarification?: { question: string; options: ClarificationOption[] };
  /** v1.1: feedback the user left on this answer. */
  feedback?: AnswerFeedbackKind | null;
  /** v1.2: how this answer was produced (engine, pipeline stages, fallback). */
  orchestration?: OrchestrationInfo;
  /** v2.1: the working behind a multi-memory answer (total, comparison, order). */
  reasoning?: ReasoningResult;
  /** v2.1: what the conversation is about, carried across turns. */
  thread?: { label: string; description: string; turns: number };
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

export interface AIAnswer {
  /** Human-readable answer text. */
  answer: string;
  /** Memories the answer is based on. */
  sources: Memory[];
  /**
   * Always true in local mode. The UI must label AI answers as demo/local
   * until a real retrieval backend is connected.
   */
  isDemo: boolean;
}

/** Which integration a capability depends on — used to render honest states. */
export type IntegrationKind = 'supabase-auth' | 'supabase-db' | 'ai-retrieval' | 'native' | 'external-api';

/**
 * Honest report of what notifications can actually do in this build. Nothing
 * here promises background delivery.
 */
export interface NotificationCapability {
  /** The browser exposes the Notification API at all. */
  browserSupported: boolean;
  permission: 'default' | 'granted' | 'denied' | 'unsupported';
  /** Notifications only fire while the app is open in a tab. */
  foregroundOnly: true;
  /** No service worker / OS scheduling is implemented in this build. */
  backgroundScheduling: false;
  /** What a native Android build would have to add. */
  nativeRequirements: string[];
}

export interface NotificationResult {
  shown: boolean;
  /** Why it was or was not shown — shown in the UI verbatim. */
  reason: string;
}

export interface IntegrationStatus {
  kind: IntegrationKind;
  label: string;
  connected: boolean;
  detail: string;
}

/* ================================================================== */
/* Voice assistant & quick capture (v0.8)                              */
/* ================================================================== */

/** Microphone permission as the browser reports it — never optimistic. */
export type MicPermission = 'granted' | 'denied' | 'prompt' | 'unknown' | 'unsupported';

/** What the assistant is doing right now. Drives every visual state. */
export type VoiceSessionState =
  | 'idle'
  | 'requesting'
  | 'listening'
  | 'processing'
  | 'review'
  | 'saved'
  | 'error';

/**
 * Honest capability report for speech in this environment. Everything the UI
 * says about voice is derived from this object.
 */
export interface SpeechCapability {
  /** A SpeechRecognition implementation exists (live speech-to-text). */
  speechRecognition: boolean;
  /** Interim (live) results are supported by that implementation. */
  interimResults: boolean;
  /** `window.speechSynthesis` exists (text-to-speech). */
  speechSynthesis: boolean;
  /** `MediaRecorder` + `getUserMedia` exist (audio could be captured). */
  audioRecording: boolean;
  /** The Permissions API can report the microphone state without prompting. */
  canQueryPermission: boolean;
  permission: MicPermission;
  /** Page is on https/localhost — microphone APIs require a secure context. */
  secureContext: boolean;
  /** BCP-47 tag the recogniser will use. */
  language: string;
  /** True when speech-to-text can actually run here (recogniser + secure context). */
  canTranscribe: boolean;
  /** Short, user-facing sentences explaining what will not work. */
  limitations: string[];
  /** What a native Android build would have to provide. */
  nativeRequirements: string[];
}

/** Result of a text-to-speech request. */
export interface SpeechResult {
  spoken: boolean;
  /** Why it was or was not spoken — shown verbatim in the UI. */
  reason: string;
}

export type VoiceErrorCode =
  | 'not-supported'
  | 'not-allowed'
  | 'no-microphone'
  | 'network'
  | 'aborted'
  | 'unknown';

export interface VoiceError {
  code: VoiceErrorCode;
  /** Friendly, non-technical sentence for the UI. */
  message: string;
  /** Raw browser error name, kept for the details line. */
  raw?: string;
}

/** What a single listening session emits. One session, one utterance. */
export interface VoiceSessionHandlers {
  onPartial?: (text: string) => void;
  onFinal?: (text: string) => void;
  onError?: (error: VoiceError) => void;
  onEnd?: () => void;
  onStart?: () => void;
}

/** Handle to a session that is already running. */
export interface VoiceSession {
  /** Stop cleanly and keep what was heard. */
  stop(): void;
  /** Abort and discard — used by the Cancel button. */
  cancel(): void;
  readonly active: boolean;
}

/**
 * Voice intents the local command parser understands. `unknown` means the text
 * was not recognised as an action — the UI then offers to save it as a note
 * instead of guessing.
 */
export type VoiceIntent = 'note' | 'memory' | 'reminder' | 'task' | 'search' | 'ask' | 'unknown';

/** A structured command draft, always shown for confirmation before saving. */
export interface VoiceCommandDraft {
  intent: VoiceIntent;
  title: string;
  description?: string;
  /** ISO 8601 — reminders only (and task deadlines). */
  dueAt?: string;
  hasDate: boolean;
  hasTime: boolean;
  repeat: ReminderFrequency;
  repeatEveryDays?: number;
  priority: ReminderPriority;
  category: ReminderCategory;
  /** Search/ask text. */
  query?: string;
  /** Phrases the parser used, shown as “I heard …”. */
  matched: string[];
  /** Warnings such as “Read '13/12' as day/month”. */
  notes: string[];
  /** Fields the parser could not fill and will ask about. */
  missing: ('title' | 'date' | 'time' | 'query')[];
  /** The raw transcript this draft came from. */
  raw: string;
}

export interface VoiceParseResult {
  status: 'ready' | 'needs_date' | 'needs_time' | 'needs_meridiem' | 'needs_query' | 'unparseable';
  draft: VoiceCommandDraft | null;
  question?: string;
  choices: { id: string; label: string; iso?: string }[];
}

/* ================================================================== */
/* Sources & connections centre (v0.9)                                 */
/* ================================================================== */

/** The four groups the Sources centre organises sources into. */
export type SourceGroupId = 'phone' | 'personal' | 'online' | 'other';

/**
 * How LMRU would reach a source. This is the honest capability axis: it decides
 * both what a source can do today and which explanation the card shows.
 */
export type SourceAccessKind =
  /** Needs an Android runtime permission — impossible in a web build. */
  | 'native-permission'
  /** Works through the system document/file picker, with the user choosing files. */
  | 'system-picker'
  /** Works by the user handing a link to LMRU (share / paste). */
  | 'share'
  /** Would need an official OAuth/API integration — deliberately not implemented. */
  | 'oauth'
  /** LMRU's own records: always available because they live in the app. */
  | 'internal'
  /** No legitimate path exists at all (another app's private data). */
  | 'blocked';

/**
 * The status a card shows. Derived from real evidence — an actual import, an
 * actual permission result, or an actual absence of capability. Never set by a
 * button tap alone.
 */
export type SourceStatus =
  | 'not-connected'
  | 'connected'
  | 'permission-required'
  | 'partial'
  | 'paused'
  | 'unavailable'
  | 'coming-soon';

/** Android permission states, including the two partial outcomes. */
export type NativePermissionState =
  | 'granted'
  | 'partial'
  | 'denied'
  | 'permanently-denied'
  | 'prompt'
  | 'unsupported';

export type SourceId =
  | 'photos'
  | 'videos'
  | 'audio'
  | 'documents'
  | 'downloads'
  | 'notes'
  | 'contacts'
  | 'calendar'
  | 'reminders'
  | 'google-account'
  | 'google-search'
  | 'gmail'
  | 'drive'
  | 'google-photos'
  | 'web-links'
  | 'imported-files'
  | 'future';

export interface SourceDefinition {
  id: SourceId;
  group: SourceGroupId;
  name: string;
  /** One line: what LMRU would read from this source. */
  summary: string;
  access: SourceAccessKind;
  /** The Android permission a native build would request, e.g. READ_MEDIA_IMAGES. */
  nativePermission?: string;
  /** File picker accept list, when importing through the system picker works. */
  accept?: string;
  /** True when several files can be picked at once. */
  multiple?: boolean;
  /** What LMRU reads from a file it does receive. */
  readNote?: string;
  /** Honest limits (partial media access, scoped storage, no sync). */
  limits?: string[];
  /** Extra status copy, e.g. "Automatic sync not available". */
  statusNote?: string;
  /** Why the source cannot work at all here. */
  blockedReason?: string;
}

/** A group heading with its sources, as the Sources screen renders them. */
export interface SourceGroup {
  id: SourceGroupId;
  label: string;
  hint: string;
  sources: SourceDefinition[];
}

/** The live state of one source. Every field is evidence, never decoration. */
export interface SourceState {
  id: SourceId;
  status: SourceStatus;
  /** Set only when the source is genuinely connected. */
  connectedAt?: string;
  /** Set only after a real import or read completed. */
  lastSyncAt?: string;
  paused: boolean;
  /** Android scope when the grant is partial ("selected" = only picked files). */
  scope?: 'all' | 'selected' | 'none';
  /** How LMRU got this data, in plain words. */
  connectedVia?: string;
  /** True for LMRU's own records (reminders) — nothing to connect or pause. */
  builtIn?: boolean;
  /** Real number of records actually imported through this source. */
  importedCount: number;
}

export type ImportEventType =
  | 'connected'
  | 'permission'
  | 'import-started'
  | 'import-completed'
  | 'import-failed'
  | 'paused'
  | 'resumed'
  | 'disconnected'
  | 'memory-deleted';

/** One line in the activity log. Only real events are ever written. */
export interface ImportEvent {
  id: string;
  sourceId: SourceId;
  type: ImportEventType;
  at: string; // ISO 8601
  message: string;
  count?: number;
}

/** A record LMRU holds that came from a source. Origin lives here, not in UI state. */
export interface ImportedItem {
  memoryId: string;
  sourceId: SourceId;
  /** Stable identity of the original item, used to prevent duplicate imports. */
  externalId: string;
  originalName: string;
  importedAt: string; // ISO 8601
  kind: 'file' | 'link' | 'record';
  bytes?: number;
}

/* ================================================================== */
/* Memory Intelligence Engine (v1.0)                                   */
/* ================================================================== */

/**
 * What kind of thing an extracted entity is. Extraction is rule-based
 * (pattern + lexicon), never a language model — every screen that shows these
 * labels them as rule-based.
 */
export type EntityType =
  | 'person'
  | 'organisation'
  | 'brand'
  | 'place'
  | 'product'
  | 'project'
  | 'event'
  | 'date'
  | 'topic';

/**
 * A canonical entity. The id is derived from type + normalised name, so the
 * same person mentioned in five memories is one entity by construction — there
 * is no "dedupe pass" that can be skipped.
 */
export interface Entity {
  id: string;
  type: EntityType;
  /** Display name, as first seen in the user's own text. */
  name: string;
  /** Normalised key used for identity and merging. */
  key: string;
  /** Other spellings merged into this entity. */
  aliases: string[];
  memoryIds: string[];
  mentions: number;
  /** 0–100. Highest confidence any mention carried. */
  confidence: number;
  /** `extracted` = found by rules; `user` = created/edited/merged by the user. */
  origin: 'extracted' | 'user';
  /** True once the user has confirmed, renamed or merged this entity. */
  verified: boolean;
  createdAt: string;
  updatedAt: string;
}

/** One entity as it appears in one memory, with the phrase that justified it. */
export interface EntityMention {
  entityId: string;
  type: EntityType;
  name: string;
  /** The exact words the extractor matched, quoted for the user. */
  evidence: string;
  confidence: number;
}

export type ExtractedDateKind = 'explicit' | 'recurring';

export interface ExtractedDate {
  id: string;
  /** ISO date (day precision) the phrase resolves to. */
  iso: string;
  /** The phrase as it appeared. */
  label: string;
  kind: ExtractedDateKind;
  /** True when the text carried no year and the current year was assumed. */
  yearInferred: boolean;
  confidence: number;
  field: 'title' | 'content';
  context: string;
}

/** What the pipeline could actually read. */
export type ContentKind =
  | 'note'
  | 'link'
  | 'document-text'
  | 'document-binary'
  | 'photo'
  | 'audio-transcript'
  | 'audio'
  | 'event'
  | 'unknown';

export type ProcessingStatus = 'pending' | 'processing' | 'done' | 'partial' | 'unsupported' | 'failed';

/**
 * Everything the pipeline derived from one memory.
 *
 * This is DERIVED data: it never replaces or mutates the memory. `summary` stays
 * null unless a real summariser produced it — the UI shows a verbatim excerpt
 * instead and labels it as such.
 */
export interface MemoryIntelligence {
  memoryId: string;
  status: ProcessingStatus;
  contentKind: ContentKind;
  readable: boolean;
  charCount: number;
  wordCount: number;
  entities: EntityMention[];
  dates: ExtractedDate[];
  category: MemoryCategory;
  /** How sure the pipeline is about this record's extraction. 0–100. */
  confidence: number;
  /** Always `rule-based` today; a future model would add `ai`. */
  method: 'rule-based';
  version: number;
  /** Honest limitations, e.g. "PDF text was not extracted". */
  notes: string[];
  /** Generated summary — null because no summariser exists in this build. */
  summary: null;
  error?: string;
  attempts: number;
  processedAt?: string;
  /** Hash of the source text; a change means the memory needs re-processing. */
  fingerprint: string;
}

export type RelationshipType =
  | 'shared-person'
  | 'shared-project'
  | 'shared-place'
  | 'shared-event'
  | 'shared-organisation'
  | 'shared-topic'
  | 'same-date'
  | 'shared-tag'
  | 'similar-text'
  | 'same-source';

/**
 * How a connection came to exist.
 *   extracted      – both memories name the same entity in their own text
 *   inferred       – weaker signal (tags, wording, date)
 *   user-confirmed – the user accepted the suggestion
 *   user-rejected  – the user said no; it must never be suggested again
 */
export type RelationshipMethod = 'extracted' | 'inferred' | 'user-confirmed' | 'user-rejected';

export interface Relationship {
  id: string;
  /** Memory ids, stored sorted so one pair can never appear twice. */
  a: string;
  b: string;
  type: RelationshipType;
  /** 0–100. Below 50 is a suggestion, never a fact. */
  score: number;
  evidence: string[];
  method: RelationshipMethod;
  createdAt: string;
  updatedAt: string;
}

export type FactKind = 'project' | 'preference' | 'important-date' | 'topic' | 'fact';

/**
 * A personal fact the user can review. `suggested` facts are rule-based
 * candidates and must never be presented as established truth.
 */
export interface PersonalFact {
  id: string;
  kind: FactKind;
  statement: string;
  subject: string;
  entityId?: string;
  /** Memories that actually support this statement. */
  memoryIds: string[];
  confidence: number;
  status: 'suggested' | 'confirmed' | 'rejected';
  origin: 'rule-based' | 'user';
  recordedAt: string;
  /** When the user should look at this again (ISO), where relevant. */
  reviewAt?: string;
}

export interface GraphNode {
  /** `mem_…` for memories, `ent_…` for entities. */
  id: string;
  kind: 'memory' | EntityType;
  label: string;
  /** Secondary line (category, mention count…). */
  detail: string;
  memoryId?: string;
  entityId?: string;
  /** Node importance, drives radius. */
  weight: number;
}

export interface GraphEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  evidence: string[];
  score: number;
  method: RelationshipMethod;
  relationshipId?: string;
  /** Set on memory → entity edges (the mention evidence). */
  entityId?: string;
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /**
   * v1.3: set when the graph was capped for rendering. The screen must say so —
   * a truncated graph is never presented as the whole picture.
   */
  truncated?: {
    memoriesShown: number;
    memoriesTotal: number;
    entitiesShown: number;
    entitiesTotal: number;
  };
}

export interface IntelligenceSummary {
  indexed: number;
  completed: number;
  pending: number;
  failed: number;
  unsupported: number;
  people: number;
  projects: number;
  places: number;
  events: number;
  topics: number;
  datesFound: number;
  upcomingDates: number;
  suggestedConnections: number;
  confirmedConnections: number;
  factsSuggested: number;
  factsConfirmed: number;
  lastProcessedAt?: string;
}

export interface IntelligenceSearchQuery {
  text?: string;
  /** Restrict to these memory ids (used for source-scoped searches). */
  memoryIds?: string[];
  category?: MemoryCategory;
  tag?: string;
  entityId?: string;
  person?: string;
  project?: string;
  source?: string;
  from?: string;
  to?: string;
  limit?: number;
}

export interface IntelligenceSearchHit {
  memoryId: string;
  score: number;
  /** Why this memory matched — shown to the user, never invented. */
  reasons: string[];
}

/* ================================================================== */
/* Personal Memory Assistant (v1.1)                                    */
/*                                                                     */
/* The answer engine is rule-based local retrieval + composition.      */
/* Nothing here implies a language model: every field is either a      */
/* stored record, a match reason, or an honest uncertainty marker.     */
/* ================================================================== */

/** How much the user wants back for one question. */
export type AnswerMode = 'quick' | 'detailed' | 'explore';

/** What the question is asking for, as classified by the rules. */
export type QuestionKind =
  | 'who'
  | 'what'
  | 'when'
  | 'where'
  | 'why'
  | 'how'
  | 'project'
  | 'person'
  | 'date'
  | 'category'
  | 'reminder'
  | 'task'
  | 'count'
  | 'list'
  | 'general';

export type TimeWindow = 'today' | 'yesterday' | 'week' | 'month' | 'year' | null;

/**
 * A back-reference in the question ("it", "this project", "that person").
 * It is only ever resolved from the current conversation's own last answer.
 */
export interface QuestionReference {
  /** The literal words used. */
  term: string;
  /** What kind of thing the user means. */
  wants: 'project' | 'person' | 'memory' | 'any';
}

export interface UnderstoodQuestion {
  question: string;
  kind: QuestionKind;
  /** Significant lowercase words. */
  tokens: string[];
  timeWindow: TimeWindow;
  /** Library categories named or implied by the question. */
  categoryHints: string[];
  reference: QuestionReference | null;
  isFollowUp: boolean;
  wantsDate: boolean;
  wantsPerson: boolean;
  /** A literal date the question named ("15 December", "Dec 15"), ISO day. */
  explicitDate: string | null;
  /** The words that produced `explicitDate`, for the answer text. */
  explicitDateLabel: string | null;
  /** "why" — only answerable when a reason is written down. */
  wantsReason: boolean;
  /** "how" — only answerable when instructions were saved. */
  wantsInstructions: boolean;
  asksForConnections: boolean;
  mode: AnswerMode;
}

/** What the current conversation is allowed to remember (Layer 3). */
export interface ConversationState {
  /** The subject the last answer was about, when it had one. */
  priorSubject: ResolvedSubject | null;
  /** Every named entity the last answer cited — the pool a pronoun may point at. */
  priorEntities: { id: string; label: string; type: string }[];
  /** Memory ids cited by the last answer. */
  priorMemoryIds: string[];
  /** Entity ids touched by the last answer's records (names resolved on use). */
  priorEntityIds: string[];
  priorQuestion: string;
  priorKind: QuestionKind | null;
  /** True when this conversation has at least one answered turn. */
  hasPriorAnswer: boolean;
}

/** What the question is about, once resolved. */
export type ResolvedSubject =
  | {
      type: 'entity';
      id: string;
      label: string;
      entityType: EntityType;
      source: 'question' | 'context';
    }
  | { type: 'memory'; id: string; label: string; source: 'question' | 'context' }
  | { type: 'category'; id: string; label: string; source: 'question' }
  /** A name the user typed that is not (yet) in the entity table. */
  | { type: 'text'; label: string; source: 'question' };

export interface ClarificationOption {
  id: string;
  label: string;
  detail: string;
  kind: 'entity' | 'memory';
}

export interface ContextResolution {
  subject: ResolvedSubject | null;
  /** The literal reference the question used, when it used one. */
  reference: string | null;
  /** Two or more equally plausible subjects — the assistant must ask. */
  ambiguous: boolean;
  options: ClarificationOption[];
  /** True when the subject came from the conversation rather than the words. */
  usedContext: boolean;
}

/** One memory offered as evidence, with everything its card displays. */
export interface EvidenceMemoryRef {
  memoryId: string;
  title: string;
  /** The matching part of the record, quoted — never rewritten. */
  excerpt: string;
  category: string;
  categoryLabel: string;
  source: string;
  date?: string;
  /** What that date means for this record ("Warranty expires", "Memory date"). */
  dateLabel?: string;
  matchReason: string;
  /** 0–1 within this result set. Used only for a qualitative label. */
  score: number;
  entityIds: string[];
  /** Set when the memory was reached through a relationship, not a word match. */
  relationshipNote?: string;
}

/** v1.9: one calendar occurrence, with the reason it matched. */
export interface EvidenceCalendarRef {
  /** `${eventId}@${startMs}`. */
  eventId: string;
  calendarId: string;
  calendarName: string;
  title: string;
  description: string;
  location: string;
  startIso: string;
  endIso: string;
  allDay: boolean;
  timeZone: string;
  /** 1 confirmed, 0 tentative, 2 cancelled. */
  status: number;
  /** meeting / appointment / deadline / birthday / important-date / project-event / event. */
  kind: string;
  score: number;
  /** Why this occurrence matched the question, in the user's words. */
  reason: string;
  /** Words from the question that appear in the entry. */
  matched: string[];
  /** Contacts named in the entry, when their full name is in the title. */
  people: string[];
  /** The memory approved from this event, if the user made one. */
  memoryId: string | null;
  /** Always true: LMRU only ever reports what the calendar scheduled. */
  scheduledOnly: true;
}

/** v1.9: a contact the question named, with the links the user confirmed. */
export interface EvidenceContactRef {
  contactId: string;
  name: string;
  memoryIds: string[];
  reason: string;
}

export interface EvidenceFactRef {
  factId: string;
  statement: string;
  status: 'confirmed' | 'suggested';
  confidence: number;
  memoryIds: string[];
}

export interface EvidenceRelationshipRef {
  id: string;
  type: string;
  otherMemoryId: string;
  otherTitle: string;
  evidence: string[];
  method: RelationshipMethod;
}

export interface EvidenceReminderRef {
  id: string;
  title: string;
  dueAt: string;
  status: string;
  reason: string;
}

export interface EvidenceTaskRef {
  id: string;
  title: string;
  deadline?: string;
  status: string;
  priority: string;
  reason: string;
}

export interface EvidenceDateRef {
  memoryId: string;
  iso: string;
  label: string;
  kind: string;
  context: string;
}

/** Two records that disagree about the same thing. Never silently resolved. */
export interface EvidenceConflict {
  id: string;
  topic: string;
  a: { memoryId: string; title: string; value: string };
  b: { memoryId: string; title: string; value: string };
  note: string;
}

/**
 * v1.6: a document excerpt offered as evidence. Everything here is quoted from
 * text the app really extracted — a page number, a block, and the words.
 */
export interface EvidenceDocumentRef {
  documentId: string;
  memoryId: string | null;
  title: string;
  fileName: string;
  categoryLabel: string;
  score: number;
  reason: string;
  /** Verbatim excerpt. */
  excerpt: string;
  page: number | null;
  blockIndex: number | null;
  excerptStart: number;
  excerptEnd: number;
  /** Set when the question asked for a specific value (amount, invoice no…). */
  fieldLabel?: string;
  fieldValue?: string;
  date: string | null;
  dateLabel: string;
  /** v1.7: the cited page was recognised, not read from a text layer. */
  ocrPage?: boolean;
  ocrConfidence?: number | null;
}

/** v1.8: one spoken passage that answers a question. */
export interface EvidenceTranscriptRef {
  audioId: string;
  transcriptId: string;
  segmentId: string;
  title: string;
  fileName: string;
  score: number;
  reason: string;
  excerpt: string;
  startMs: number;
  endMs: number;
  corrected: boolean;
  confidence: number | null;
  language: string | null;
  date: string;
}

export interface AnswerEvidence {
  subject: ResolvedSubject | null;
  memories: EvidenceMemoryRef[];
  /** v1.8: passages from approved transcripts, with timestamps. */
  transcripts: EvidenceTranscriptRef[];
  /** v1.6: excerpts from imported documents, searched by their text. */
  documents: EvidenceDocumentRef[];
  facts: EvidenceFactRef[];
  relationships: EvidenceRelationshipRef[];
  reminders: EvidenceReminderRef[];
  tasks: EvidenceTaskRef[];
  dates: EvidenceDateRef[];
  conflicts: EvidenceConflict[];
  /** v1.9: calendar occurrences inside the window the question named. */
  calendar: EvidenceCalendarRef[];
  /** v1.9: the contact a question named, when one was resolved. */
  contacts: EvidenceContactRef[];
  /** v1.9: the time window the calendar search used, already worded. */
  calendarWindowLabel?: string;
  /** v1.9: true when the calendar said the window was ambiguous. */
  calendarClarify?: string | null;
}

/** Feedback on one answer. Stored locally; never sent anywhere. */
export type AnswerFeedbackKind =
  | 'helpful'
  | 'not-helpful'
  | 'wrong-evidence'
  | 'irrelevant-relationship'
  | 'wrong-fact';

export interface AnswerFeedbackEntry {
  id: string;
  conversationId: string;
  messageId: string;
  kind: AnswerFeedbackKind;
  /** The record the user pointed at, when the report is about one. */
  sourceId?: string;
  note?: string;
  createdAt: string;
}

/** A question offered to the user, derived from a real local record. */
export interface SuggestedQuestion {
  text: string;
  /** Why it is being suggested — shown as a tooltip, never invented. */
  reason: string;
  /** The record it came from, when it came from one. */
  sourceId?: string;
  kind: 'entity' | 'date' | 'task' | 'reminder' | 'library';
}

/* ================================================================== */
/* AI provider architecture (v1.2)                                     */
/*                                                                     */
/* Everything here describes what MIGHT be connected. In this build    */
/* no provider is configured, no transport exists and no personal data */
/* leaves the device. Statuses are computed from real state, never set */
/* by hand.                                                            */
/* ================================================================== */

/** A capability the app can offer, and who could provide it. */
export type AiCapabilityId =
  | 'nlu'
  | 'semantic-search'
  | 'summarization'
  | 'entity-extraction'
  | 'relationship-understanding'
  | 'complex-qa'
  | 'conversation-context'
  | 'recommendations';

/** What can actually provide a capability right now. */
export type AiAvailability = 'local' | 'provider' | 'unavailable' | 'disabled';

/** Provider feature a capability depends on. */
export type AiProviderFeature =
  | 'chat'
  | 'embeddings'
  | 'summarization'
  | 'entity'
  | 'intent';

export type AiQuality = 'rule-based' | 'extractive' | 'model' | 'none';

export interface AiCapability {
  id: AiCapabilityId;
  label: string;
  description: string;
  status: AiAvailability;
  /** Human name of what provides it (an engine or a provider). */
  source: string;
  quality: AiQuality;
  /** Why this status — shown to the user verbatim. */
  reason: string;
  /** Which provider feature would upgrade it. `null` = nothing can. */
  requires: AiProviderFeature | null;
  /** True when the user can turn it off. */
  userToggle: boolean;
}

export type AiProviderKind = 'none' | 'local' | 'remote';

export interface AiProviderDescriptor {
  id: string;
  name: string;
  kind: AiProviderKind;
  features: AiProviderFeature[];
  /** Where inference would happen. */
  processing: 'local' | 'remote';
  /** True only when credentials/endpoint exist. Always false in this build. */
  configured: boolean;
  /** `none` means there is no code path that could send a request. */
  transport: 'none' | 'adapter';
  /** Honest one-liner for the settings screen. */
  note: string;
}

export interface AiProviderStatus {
  descriptor: AiProviderDescriptor;
  health: 'not-configured' | 'ready' | 'error';
  lastError?: string;
}

/* ---------------- chat completions ---------------- */

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiRequestContext {
  capability: AiCapabilityId;
  purpose: string;
  /** Memory ids whose text is included in this request. Empty = none. */
  memoryIds: string[];
  conversationId?: string;
  /** P30: the answer mode the user chose, so a provider can size its answer. */
  mode?: AnswerMode;
}

export interface AiChatRequest {
  messages: AiChatMessage[];
  temperature?: number;
  maxOutputTokens?: number;
  context: AiRequestContext;
  signal?: AbortSignal;
}

/** Only ever populated when the provider itself reports it. */
export interface AiTokenUsage {
  inputTokens: number;
  outputTokens: number;
  /** Present only when the provider supplies pricing for the model used. */
  estimatedCost?: { amount: number; currency: string };
}

export interface AiChatResult {
  text: string;
  model: string;
  usage?: AiTokenUsage;
  finishReason?: string;
}

/* ---------------- embeddings & vector index ---------------- */

export interface AiEmbeddingRequest {
  inputs: string[];
  model?: string;
  signal?: AbortSignal;
}

export interface AiEmbeddingResult {
  vectors: number[][];
  model: string;
  /** Model version the caller must store with the vectors. */
  modelVersion: string;
  dimensions: number;
  usage?: AiTokenUsage;
}

export interface EmbeddingRecord {
  memoryId: string;
  chunkIndex: number;
  chunkText: string;
  vector: number[];
  model: string;
  modelVersion: string;
  createdAt: string;
}

export interface VectorIndexQuery {
  vector: number[];
  limit: number;
  minScore?: number;
  memoryIds?: string[];
}

export interface VectorIndexHit {
  memoryId: string;
  chunkIndex: number;
  score: number;
  chunkText: string;
}

/* ---------------- summarisation ---------------- */

export type SummaryKind =
  | 'short'
  | 'detailed'
  | 'project'
  | 'person'
  | 'timeline'
  | 'multi-memory';

export interface SummaryRequest {
  kind: SummaryKind;
  memoryIds: string[];
  /** Optional focus, e.g. a person or project name. */
  focus?: string;
  signal?: AbortSignal;
}

export interface SummaryCitation {
  memoryId: string;
  title: string;
  /** Verbatim text the summary drew from this record. */
  excerpt: string;
}

export interface GroundedSummary {
  text: string;
  kind: SummaryKind;
  citations: SummaryCitation[];
  /** `extractive` quotes real sentences; `model` would be a provider. */
  method: 'extractive' | 'model';
  model?: string;
  createdAt: string;
}

/* ---------------- evidence-grounding contract ---------------- */

/** One factual claim, tied to the record that supports it. */
export interface GroundedClaim {
  id: string;
  text: string;
  memoryId: string;
  /** P30: which kind of record the claim cites (`memory` when absent). */
  docKind?: 'memory' | 'document' | 'transcript';
  excerpt: string;
  source: string;
  date?: string;
  retrievalReason: string;
  verified: boolean;
  note?: string;
}

export interface ClaimValidation {
  claims: GroundedClaim[];
  /** Claims that could not be tied to a record. Never shown as fact. */
  rejected: { text: string; reason: string }[];
  /** 0–1 share of returned claims that survived validation. */
  coverage: number;
  grounded: boolean;
}

/* ---------------- orchestration ---------------- */

export type PipelineStage =
  | 'intent'
  | 'retrieval'
  | 'evidence'
  | 'generation'
  | 'citation'
  | 'final';

export interface PipelineStep {
  stage: PipelineStage;
  engine: 'local' | 'provider';
  ok: boolean;
  ms: number;
  note: string;
}

export interface OrchestrationInfo {
  /** Human name of the engine that wrote the answer. */
  engine: string;
  providerConfigured: boolean;
  steps: PipelineStep[];
  /** Set when a provider failed and the local engine answered instead. */
  fallback?: string;
  grounded: boolean;
  /** P30: the model that wrote the answer, when a provider wrote it. */
  model?: string;
}

/* ---------------- usage & cost ---------------- */

export type AiUsageOutcome = 'success' | 'error' | 'timeout' | 'cancelled' | 'fallback';

export interface AiUsageRecord {
  id: string;
  at: string;
  capability: AiCapabilityId | 'local-answer' | 'local-summary';
  provider: string;
  engine: 'local' | 'provider';
  outcome: AiUsageOutcome;
  latencyMs: number;
  /** Only present when a provider reported it. */
  inputTokens?: number;
  outputTokens?: number;
  estimatedCost?: { amount: number; currency: string };
  /** P30: the model id the provider reported for this call. */
  model?: string;
  error?: string;
}

export interface AiUsageSummary {
  requests: number;
  successes: number;
  errors: number;
  timeouts: number;
  cancelled: number;
  fallbacks: number;
  localRequests: number;
  inputTokens: number;
  outputTokens: number;
  /** False while no provider has ever reported token usage. */
  tokensKnown: boolean;
  costKnown: boolean;
  estimatedCost?: { amount: number; currency: string };
  averageLatencyMs: number;
}

/* ---------------- privacy & consent ---------------- */

export interface AiPrivacySettings {
  /** Master switch for any external provider. Off by default, and locked on
   *  until a provider is configured. */
  externalProcessing: boolean;
  /** Which kinds of content would be sent, if external processing were on. */
  sendMemoryText: boolean;
  sendDocumentText: boolean;
  sendConversationHistory: boolean;
  /** Capabilities the user turned off. */
  disabledCapabilities: AiCapabilityId[];
  updatedAt: string;
}

export interface AiPrivacyFact {
  label: string;
  value: string;
  /** True when this line is a guarantee of the current build. */
  guaranteed: boolean;
}


/* ==================================================================
   v1.3 — unified search, backup & storage health
   ================================================================== */

/** Every kind of record the unified search can return. */
export type SearchResultKind =
  | 'memory'
  | 'person'
  | 'project'
  | 'document'
  | 'event'
  | 'reminder'
  | 'task';

export interface SearchResult {
  kind: SearchResultKind;
  /** Id of the record this result opens (memory, reminder or task id). */
  id: string;
  title: string;
  subtitle: string;
  /** ISO date the row should display, when it has one. */
  date?: string;
  /** Extra label, e.g. "Work & Projects" or "Person". */
  badge?: string;
  /** Set for entity results: the entity id, so Intelligence can open it. */
  entityId?: string;
  /** Why this row matched — shown in the UI, never invented. */
  reason: string;
  score: number;
}

export interface SearchGroup {
  kind: SearchResultKind;
  label: string;
  results: SearchResult[];
  /** How many rows exist in total for this group (may exceed `results.length`). */
  total: number;
}

export interface SearchResponse {
  query: string;
  groups: SearchGroup[];
  total: number;
  /** Milliseconds the search took, measured. */
  tookMs: number;
}

/** What a storage write did — surfaced in Settings and as a toast. */
export interface StorageHealth {
  /** Writes that failed because the browser refused them (quota, private mode). */
  failedWrites: number;
  lastError: string | null;
  lastErrorAt: string | null;
  /** Rough size of everything LMRU stores on this device, in bytes. */
  approxBytes: number;
  /** localStorage is reachable at all. */
  available: boolean;
  /** v1.5: keys whose stored text could not be parsed (a copy is quarantined). */
  corruptKeys: string[];
  /** v1.5: how many unreadable payloads are held in quarantine. */
  quarantined: number;
}

/** v1.5: one finding from the local data integrity check. */
export interface IntegrityIssue {
  /** Stable id, used to request the matching repair. */
  id: string;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  detail: string;
  count: number;
  /** True when `repairIntegrity` knows a safe way to fix it. */
  fixable: boolean;
}

export interface IntegrityReport {
  checkedAt: string;
  schema: { version: number; updatedAt: string; migrations: string[] };
  /** No critical findings. Warnings and info can still be present. */
  ok: boolean;
  issues: IntegrityIssue[];
  duplicates: Array<{ fingerprint: string; ids: string[]; title: string }>;
  stats: {
    memories: number;
    reminders: number;
    tasks: number;
    keys: number;
    bytes: number;
    /** null when this browser does not report a quota — never assumed to be fine. */
    quota: { used: number; total: number } | null;
  };
}

/** v1.5: an unreadable payload held aside so a write cannot destroy it. */
export interface QuarantineEntry {
  id: string;
  /** The original `lmru.local.*` key (without the prefix). */
  key: string;
  at: string;
  reason: 'unparseable' | 'wrong-type' | 'unreadable-row';
  bytes: number;
  /** Verbatim copy of the raw string, so nothing is lost. */
  raw: string | null;
  /** False when the payload was too large to copy (the original is still there). */
  copied: boolean;
}

/** v1.5: a recovery point written before a delete, so it can be undone. */
export interface DeletionSnapshot {
  id: string;
  kind: 'memory' | 'reminder' | 'task';
  at: string;
  /** Human label for the list, e.g. "3 memories". */
  label: string;
  memories: Memory[];
  reminders: Reminder[];
  tasks: Task[];
  /** Reminder ids whose `memoryId` pointed at a deleted memory. */
  unlinkedReminders: string[];
}

export interface IntegrityRepairResult {
  ok: boolean;
  repaired: number;
  quarantined: number;
  notes: string[];
}

export interface BackupBundle {
  app: 'lmru';
  /** Envelope version (the file format). */
  version: number;
  /** v1.5: the data schema the file was written with. */
  schemaVersion?: number;
  exportedAt: string;
  counts: Record<string, number>;
  data: Record<string, unknown>;
}

export interface BackupValidation {
  ok: boolean;
  /** Problems that stop an import. */
  errors: string[];
  /** Things worth telling the user but not fatal. */
  warnings: string[];
  counts: Record<string, number>;
}

export interface ImportSummary {
  ok: boolean;
  added: number;
  updated: number;
  skipped: number;
  message: string;
}
