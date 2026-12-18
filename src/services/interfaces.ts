/**
 * Service interfaces — the contract between UI and data.
 *
 * UI components and screens depend ONLY on these interfaces, never on a
 * concrete provider. In the current local-development phase, the registry in
 * `src/services/index.ts` binds them to local implementations. In a later
 * phase, the same interfaces will be bound to Supabase / AI / native
 * implementations without touching any screen or component.
 */

import type {
  DeletionSnapshot,
  IntegrityRepairResult,
  IntegrityReport,
  QuarantineEntry,
  AIAnswer,
  BackupBundle,
  BackupValidation,
  Entity,
  EntityMention,
  ExtractedDate,
  GraphData,
  ImportedItem,
  IntelligenceSearchHit,
  IntelligenceSearchQuery,
  IntelligenceSummary,
  MemoryIntelligence,
  PersonalFact,
  Relationship,
  ImportEvent,
  ImportEventType,
  ImportSummary,
  SearchResponse,
  SearchResult,
  StorageHealth,
  NativePermissionState,
  SourceDefinition,
  SourceGroup,
  SourceId,
  SourceState,
  AssistantReply,
  ChatMessage,
  Conversation,
  CreateMemoryInput,
  CreateReminderInput,
  CreateTaskInput,
  IntegrationStatus,
  Memory,
  MemoryCategory,
  NotificationCapability,
  NotificationItem,
  NotificationResult,
  Reminder,
  SpeechCapability,
  SpeechResult,
  Task,
  User,
  VoiceSession,
  VoiceSessionHandlers,
  AiCapability,
  AiCapabilityId,
  AiChatRequest,
  AiChatResult,
  AiEmbeddingRequest,
  AiEmbeddingResult,
  AiPrivacyFact,
  AiPrivacySettings,
  AiProviderDescriptor,
  AiProviderStatus,
  AiUsageRecord,
  AiUsageSummary,
  ClaimValidation,
  EmbeddingRecord,
  GroundedSummary,
  OrchestrationInfo,
  SummaryRequest,
  VectorIndexHit,
  VectorIndexQuery,
  AnswerEvidence,
  AnswerFeedbackEntry,
  AnswerFeedbackKind,
  AnswerMode,
  ChatSource,
  ClarificationOption,
  ContextResolution,
  ConversationState,
  QuestionKind,
  ReplyStatus,
  ResolvedSubject,
  SuggestedQuestion,
  UnderstoodQuestion,
} from '../types';

export interface AuthService {
  /** Local demo sign-in: any email + password creates a local-only session. */
  signIn(email: string, password: string): Promise<User>;
  signUp(name: string, email: string, password: string): Promise<User>;
  signOut(): Promise<void>;
  getCurrentUser(): Promise<User | null>;
  /** True while running on local/demo services (no server involved). */
  isDemoMode(): boolean;
}

export interface MemoryService {
  list(): Promise<Memory[]>;
  get(id: string): Promise<Memory | null>;
  create(input: CreateMemoryInput): Promise<Memory>;
  update(id: string, patch: Partial<Memory>): Promise<Memory>;
  remove(id: string): Promise<void>;
  /** v1.3: the same title *and* body already stored, if any. Never auto-merged. */
  findDuplicate?(input: { title: string; content: string }): Promise<Memory | null>;
}

export interface ReminderService {
  list(): Promise<Reminder[]>;
  create(input: CreateReminderInput): Promise<Reminder>;
  update(id: string, patch: Partial<Reminder>): Promise<Reminder>;
  complete(id: string): Promise<void>;
  /** Push the due time forward by N minutes from now (or from the due time). */
  snooze(id: string, minutes?: number): Promise<Reminder>;
  /** Snooze to an exact moment — used by "Tomorrow 9am" and custom times. */
  snoozeUntil(id: string, iso: string): Promise<Reminder>;
  remove(id: string): Promise<void>;
  /** Detach every reminder linked to a memory (used when a memory is deleted). */
  unlinkMemory(memoryId: string): Promise<void>;
}

/**
 * Tasks are work to finish; reminders are nudges at a time. They live in
 * separate collections so a completed task can never be mistaken for a pending
 * reminder and vice versa.
 */
export interface TaskService {
  list(): Promise<Task[]>;
  get(id: string): Promise<Task | null>;
  create(input: CreateTaskInput): Promise<Task>;
  update(id: string, patch: Partial<Task>): Promise<Task>;
  complete(id: string): Promise<void>;
  /** Reopen a completed task — it becomes pending again, never "done". */
  reopen(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  removeDemo(): Promise<void>;
}

/** v1.3: one search entry point over every record type. */
export interface GlobalSearchService {
  search(query: string, options?: { limitPerGroup?: number }): Promise<SearchResponse>;
  kinds(): { kind: SearchResult['kind']; label: string }[];
}

/** v1.3: local backup / restore / storage recovery. */
export interface BackupService {
  exportAll(): Promise<BackupBundle>;
  validate(raw: unknown): BackupValidation;
  importBackup(raw: unknown, mode: 'merge' | 'replace'): Promise<ImportSummary>;
  health(): Promise<StorageHealth>;
  resetAll(): Promise<void>;
  rebuildDerived(): Promise<void>;
}

/**
 * v1.5: the local database's own state — schema, integrity, quarantine, undo.
 *
 * Implemented by `services/data/health.ts`. Screens read this instead of
 * touching storage modules, so a future backend can answer the same questions.
 */
export interface DataHealthService {
  /** Version stamp currently on this device. */
  schema(): { version: number; updatedAt: string; migrations: string[] };
  /** Apply pending migrations. Idempotent; safe to call on every boot. */
  migrate(): {
    from: number;
    to: number;
    applied: string[];
    notes: string[];
    corruptKeys: string[];
    snapshot: 'taken' | 'skipped-too-large' | 'skipped' | 'failed';
    ok: boolean;
  };
  /** The pre-migration snapshot, if one was taken — null means "none". */
  snapshot(): { at: string; schemaFrom: number } | null;
  check(): Promise<IntegrityReport>;
  repair(kinds: string[]): Promise<IntegrityRepairResult>;
  quarantine(): QuarantineEntry[];
  releaseQuarantine(id: string): boolean;
  clearQuarantine(): void;
  deletions(): DeletionSnapshot[];
  restoreDeletion(id: string): { ok: boolean; restored: number; message: string; memoryIds: string[] };
  forgetDeletion(id: string): boolean;
  clearDeletions(): void;
  /** `null` when the browser does not report a quota — never assumed to be fine. */
  quota(): Promise<{ usedBytes: number; quotaBytes: number } | null>;
  health(): StorageHealth;
  exportAll(): Promise<BackupBundle>;
}

export interface SearchService {
  /** Keyword search over local memories (demo until AI retrieval lands). */
  searchMemories(query: string): Promise<Memory[]>;
  /** Search terms the user has run before, most recent first (library only). */
  listRecentSearches(): Promise<string[]>;
  /** Remember a library search term. */
  recordSearch(term: string): Promise<void>;
  clearRecentSearches(): Promise<void>;
  /**
   * Natural-language question answering. Local implementation performs simple
   * keyword matching and MUST report `isDemo: true` in its answer.
   */
  askAI(question: string): Promise<AIAnswer>;
  /** Questions the user has asked before, most recent first. */
  listRecentQuestions(): Promise<string[]>;
  /** Remember a question for the "recent questions" list. */
  recordQuestion(question: string): Promise<void>;
  clearRecentQuestions(): Promise<void>;
}

/**
 * The assistant the UI talks to. A future implementation may call a real model
 * through a server; today's implementation is a local, deterministic pipeline.
 */

/* ------------------------------------------------------------------ */
/* AI provider architecture (v1.2)                                     */
/*                                                                     */
/* Provider-independent contracts. Each is implemented today by the    */
/* local rule-based engine or by an explicitly-unavailable provider,   */
/* and can be replaced by a real adapter without touching a screen.    */
/* ------------------------------------------------------------------ */

/** Common shape every adapter declares about itself. */
export interface AIProvider {
  readonly descriptor: AiProviderDescriptor;
  /** True only when this adapter can genuinely serve a request. */
  available(): boolean;
}

export interface ChatCompletionProvider extends AIProvider {
  complete(request: AiChatRequest): Promise<AiChatResult>;
}

export interface EmbeddingProvider extends AIProvider {
  readonly model: string;
  readonly modelVersion: string;
  readonly dimensions: number;
  embed(request: AiEmbeddingRequest): Promise<AiEmbeddingResult>;
}

export interface SummarizationProvider extends AIProvider {
  summarize(request: SummaryRequest): Promise<GroundedSummary>;
}

export interface EntityUnderstandingProvider extends AIProvider {
  extract(input: {
    text: string;
    memoryId?: string;
    signal?: AbortSignal;
  }): Promise<{
    entities: { type: string; name: string; phrase: string; confidence: number }[];
    model: string;
  }>;
}

export interface IntentClassificationProvider extends AIProvider {
  classify(input: {
    question: string;
    signal?: AbortSignal;
  }): Promise<{ intent: string; confidence: number; method: 'rule-based' | 'model' }>;
}

/** Registration point for adapters — nothing is hardcoded to one vendor. */
export interface AiProviderRegistryService {
  list(): AiProviderStatus[];
  active(): AiProviderDescriptor | null;
  register(provider: AIProvider): void;
  unregister(id: string): void;
  chat(): ChatCompletionProvider | null;
  embeddings(): EmbeddingProvider | null;
  summarization(): SummarizationProvider | null;
  entities(): EntityUnderstandingProvider | null;
  intent(): IntentClassificationProvider | null;
}

export interface AiCapabilitiesService {
  list(): Promise<AiCapability[]>;
  get(id: AiCapabilityId): Promise<AiCapability | null>;
  summary(): Promise<{
    availableLocally: number;
    availableViaProvider: number;
    awaitingProvider: number;
    unavailable: number;
    disabled: number;
  }>;
}

export interface AiUsageService {
  record(input: Omit<AiUsageRecord, 'id' | 'at'>): Promise<AiUsageRecord>;
  list(): Promise<AiUsageRecord[]>;
  summary(): Promise<AiUsageSummary>;
  clear(): Promise<void>;
}

export interface AiPrivacyService {
  get(): Promise<AiPrivacySettings>;
  update(patch: Partial<AiPrivacySettings>): Promise<AiPrivacySettings>;
  /** What would be sent, in plain words, for the settings screen. */
  explain(): Promise<AiPrivacyFact[]>;
  /** True only when consent AND a configured provider both exist. */
  canUseExternal(capability: AiCapabilityId): Promise<boolean>;
}

/* P30 — Anthropic Claude connection (non-secret). The API key lives on the proxy. */

export type AnthropicAvailability = 'ready' | 'not-configured' | 'unverified' | 'unreachable';

export interface AnthropicConnectionStatus {
  availability: AnthropicAvailability;
  configured: boolean;
  verified: boolean;
  verifiedAt: string | null;
  lastOkAt: string | null;
  model: string | null;
  models: { quick: string | null; detailed: string | null; explore: string | null };
  proxyUrl: string;
  pinned: boolean;
  lastError: string | null;
}

export interface AnthropicConnection {
  status(): AnthropicConnectionStatus;
  verify(): Promise<AnthropicConnectionStatus>;
  setProxyUrl(url: string): Promise<AnthropicConnectionStatus>;
  setClientAccessCode(value: string): Promise<boolean>;
  clearClientAccessCode(): Promise<void>;
  hasClientAccessCode(): Promise<boolean>;
}

/** Vector index abstraction — real math, no vectors until a model exists. */
export interface VectorIndexService {
  add(records: EmbeddingRecord[]): void;
  remove(memoryId: string): void;
  search(query: VectorIndexQuery): VectorIndexHit[];
  size(): number;
  clear(): void;
  /** Model + version the stored vectors came from, if any. */
  modelInfo(): { model: string; modelVersion: string } | null;
}

/** Semantic search, honestly unavailable until an embedding model exists. */
export interface EmbeddingService {
  available(): boolean;
  reason(): string;
  model(): { model: string; modelVersion: string; dimensions: number } | null;
  embed(texts: string[]): Promise<AiEmbeddingResult>;
  indexMemory(memoryId: string, text: string): Promise<number>;
  search(query: string, limit?: number): Promise<VectorIndexHit[]>;
}

export interface SummarizationService {
  available(): boolean;
  reason(): string;
  summarize(request: SummaryRequest): Promise<GroundedSummary>;
}

/** The answer pipeline: intent → retrieval → evidence → generation → citations. */
export interface AiOrchestrator {
  answer(input: {
    question: string;
    history?: ChatMessage[];
    mode?: AnswerMode;
    conversationId?: string;
    signal?: AbortSignal;
  }): Promise<{ reply: AssistantReply; orchestration: OrchestrationInfo }>;
  /** Validate a provider-produced answer against retrieved evidence. */
  validate(answer: string, evidence: AnswerEvidence): ClaimValidation;
}

export interface AskOptions {
  question: string;
  history?: ChatMessage[];
  /** v1.1: how much the user wants back. Defaults to `quick`. */
  mode?: AnswerMode;
  /** v1.2: lets the caller cancel an in-flight answer. */
  signal?: AbortSignal;
}

export interface AssistantService {
  ask(input: AskOptions): Promise<AssistantReply>;
}

/* ------------------------------------------------------------------ */
/* Personal Memory Assistant (v1.1) — seven named services             */
/*                                                                     */
/* Each interface is implemented by a rule-based local service. The    */
/* names are stable so a real model can be swapped in later without    */
/* touching the screens.                                               */
/* ------------------------------------------------------------------ */

/** Layers 1–2: read the question and work out what it is about. */
export interface QuestionUnderstandingService {
  understand(question: string, mode?: AnswerMode): UnderstoodQuestion;
}

export interface ContextResolverService {
  resolve(input: {
    understanding: UnderstoodQuestion;
    entities: Entity[];
    state: ConversationState;
  }): ContextResolution;
}

/** Layer 3: what the current conversation remembers. */
export interface ConversationContextService {
  state(history: ChatMessage[]): ConversationState;
  options(state: ConversationState): ClarificationOption[];
  describe(state: ConversationState): string;
}

/** Layer 4: which local records may support an answer. */
export interface EvidenceRetrievalService {
  gather(input: EvidenceInputShape): Promise<AnswerEvidence>;
}

export interface EvidenceInputShape {
  understanding: UnderstoodQuestion;
  subject: ResolvedSubject | null;
  memories: Memory[];
  reminders: Reminder[];
  tasks: Task[];
  deps: { index: MemoryIndexService };
  priorMemoryIds?: string[];
}

/** Layer 5: turn evidence into sentences. */
export interface AnswerComposer {
  compose(input: {
    understanding: UnderstoodQuestion;
    resolution: ContextResolution;
    evidence: AnswerEvidence;
    librarySize: number;
    usedContext: boolean;
    openTasks: number;
    openReminders: number;
  }): {
    text: string;
    status: ReplyStatus;
    kind: QuestionKind;
    mode: AnswerMode;
    clarification?: { question: string; options: ClarificationOption[] };
  };
}

/** Layer 6: evidence → citation cards. */
export interface AnswerCitationService {
  cite(evidence: AnswerEvidence, subject: ResolvedSubject | null): ChatSource[];
}

/** Dynamic suggestion chips, derived from records that exist locally. */
export interface SuggestionService {
  list(input?: { limit?: number }): Promise<SuggestedQuestion[]>;
}

/** Layer 7: feedback and single-record corrections. */
export interface AnswerFeedbackService {
  record(input: {
    conversationId: string;
    messageId: string;
    kind: AnswerFeedbackKind;
    sourceId?: string;
    note?: string;
  }): Promise<AnswerFeedbackEntry>;
  list(): Promise<AnswerFeedbackEntry[]>;
  forConversation(conversationId: string): Promise<AnswerFeedbackEntry[]>;
  verdictFor(messageId: string): Promise<AnswerFeedbackKind | null>;
  clear(): Promise<void>;
  correctFact(factId: string, statement: string): Promise<PersonalFact | null>;
  dismissFact(factId: string): Promise<void>;
  removeRelationship(relationshipId: string): Promise<void>;
}

/** Conversations are chat history only — never personal memory records. */
export interface ConversationService {
  list(): Promise<Conversation[]>;
  get(id: string): Promise<Conversation | null>;
  create(firstQuestion?: string): Promise<Conversation>;
  append(conversationId: string, message: ChatMessage): Promise<Conversation>;
  rename(id: string, title: string): Promise<Conversation>;
  remove(id: string): Promise<void>;
  /** Clear the messages but keep the conversation slot. */
  clear(id: string): Promise<Conversation>;
  activeId(): Promise<string | null>;
  setActive(id: string | null): Promise<void>;
}

export interface NotificationService {
  list(): Promise<NotificationItem[]>;
  markRead(id: string): Promise<void>;
  markAllRead(): Promise<void>;
  unreadCount(): Promise<number>;
  /** What this environment can honestly do — never optimistic. */
  capability(): Promise<NotificationCapability>;
  /** Ask the browser for permission (a real user-gesture request). */
  requestPermission(): Promise<NotificationCapability>;
  /** Fire a notification while the app is open, and record it in the inbox. */
  show(input: { title: string; body: string }): Promise<NotificationResult>;
}

export interface IntegrationService {
  /** Honest capability report — never fabricate a connected state. */
  listStatuses(): Promise<IntegrationStatus[]>;
}

/**
 * Voice: speech-to-text, text-to-speech and microphone permission.
 *
 * The local implementation uses the browser's Web Speech APIs. A future native
 * implementation (Kotlin) implements the same interface with the Android
 * `SpeechRecognizer` / `TextToSpeech` engines — see
 * `src/services/voice/native.ts` for the prepared bridge contract.
 *
 * Rules baked into this contract:
 *   • permission is only ever requested from inside `requestPermission()`,
 *     which the UI calls from a real user gesture;
 *   • `startListening()` opens ONE session that ends by itself — there is no
 *     continuous background listening;
 *   • audio is never persisted: only text transcripts leave a session.
 */
export interface VoiceService {
  /** What speech can honestly do here — never optimistic. */
  capability(): Promise<SpeechCapability>;
  /** Ask for microphone access. Must be called from a user gesture. */
  requestPermission(): Promise<SpeechCapability>;
  /** Start one listening session. Throws `not-supported` when unavailable. */
  startListening(handlers: VoiceSessionHandlers, options?: { language?: string }): Promise<VoiceSession>;
  /** Speak text aloud (text-to-speech). Returns why it did or did not speak. */
  speak(text: string, options?: { rate?: number; pitch?: number; language?: string }): Promise<SpeechResult>;
  /** Stop any speech that is currently playing. */
  stopSpeaking(): Promise<void>;
  /** True while the synthesiser is speaking. */
  isSpeaking(): boolean;
}

/* ================================================================== */
/* Sources & connections (v0.9)                                        */
/* ================================================================== */

/**
 * The catalogue of known sources. Pure data + grouping; it never claims a
 * connection state (that is the connection manager's job).
 */
export interface SourceRegistry {
  list(): Promise<SourceDefinition[]>;
  get(id: SourceId | string): Promise<SourceDefinition | null>;
  groups(): Promise<SourceGroup[]>;
}

/** One honest permission result. `unsupported` is the normal answer on the web. */
export interface PermissionReport {
  state: NativePermissionState;
  /** A full sentence explaining the state, safe to render verbatim. */
  detail: string;
  /** True when a native (Android) build is the only way to change this. */
  nativeRequired: boolean;
  /** True when the platform can deep-link to its own settings screen. */
  canOpenSettings: boolean;
}

/**
 * Native permission handling, behind one interface.
 *
 * The web implementation answers `unsupported` for every Android permission and
 * says so — it never reports a grant that did not happen. The Android
 * implementation (contract in `src/services/sources/native.ts`) maps
 * `checkSelfPermission` / `requestPermissions` onto the same four states.
 */
export interface PermissionManager {
  /** Read-only probe. Never prompts, ever. */
  status(permission: string): Promise<PermissionReport>;
  /** Ask. Only ever called from a user gesture (a tap on Connect). */
  request(permission: string): Promise<PermissionReport>;
  /** Where the user can change a refused permission. */
  openSettings(permission: string): Promise<{ opened: boolean; message: string }>;
  /** Permissions this build can actually request — empty on the web. */
  supported(): Promise<string[]>;
}

/** Result of connect / pause / resume / disconnect. */
export interface SourceActionOutcome {
  ok: boolean;
  state: SourceState;
  message: string;
  /** Branch the UI reads instead of parsing the message. */
  code: 'ok' | 'native-required' | 'not-supported' | 'paused-all' | 'built-in';
}

export interface SourceConnectionManager {
  list(): Promise<SourceState[]>;
  get(id: SourceId): Promise<SourceState | null>;
  connect(id: SourceId): Promise<SourceActionOutcome>;
  pause(id: SourceId): Promise<SourceActionOutcome>;
  resume(id: SourceId): Promise<SourceActionOutcome>;
  /** Stop future imports. Previously imported memories are kept. */
  disconnect(id: SourceId): Promise<SourceActionOutcome>;
  /** Recompute a source after an import so counts and dates stay truthful. */
  touch(id: SourceId, at?: string): Promise<void>;
  setGlobalPause(paused: boolean): Promise<void>;
  isGloballyPaused(): Promise<boolean>;
}

export interface ImportResult {
  ok: boolean;
  imported: number;
  skipped: number;
  failed: number;
  memoryIds: string[];
  message: string;
}

export interface ImportCapability {
  mode: 'files' | 'link' | 'none';
  accept?: string;
  multiple?: boolean;
  /** Why the mode is `none`, in plain words. */
  reason?: string;
}

export interface ImportManager {
  /** What can be imported from this source in this environment, honestly. */
  capability(id: SourceId): Promise<ImportCapability>;
  /** Import files the user actually picked. Duplicates are skipped, not doubled. */
  importFiles(id: SourceId, files: File[]): Promise<ImportResult>;
  /** Import a link the user pasted or shared. */
  importLink(id: SourceId, url: string): Promise<ImportResult>;
}

export interface ImportHistoryService {
  /** Newest first. Only real events are ever recorded. */
  list(limit?: number): Promise<ImportEvent[]>;
  forSource(id: SourceId): Promise<ImportEvent[]>;
  record(input: {
    sourceId: SourceId;
    type: ImportEventType;
    message: string;
    count?: number;
  }): Promise<ImportEvent>;
  clear(): Promise<void>;
}

/**
 * Where the origin of imported records lives: every record knows which source
 * it came from, when, and what it was called at the source.
 */
export interface SourceDataRepository {
  listAll(): Promise<ImportedItem[]>;
  listBySource(id: SourceId): Promise<ImportedItem[]>;
  find(externalId: string): Promise<ImportedItem | null>;
  link(item: ImportedItem): Promise<void>;
  countAll(): Promise<number>;
  countsBySource(): Promise<Record<string, number>>;
  forgetMemory(memoryId: string): Promise<void>;
  forgetSource(id: SourceId): Promise<number>;
  clear(): Promise<void>;
}

export interface PrivacySummary {
  connected: { id: SourceId; name: string; items: number }[];
  pending: { id: SourceId; name: string }[];
  pausedAll: boolean;
  importedTotal: number;
  localRecords: { memories: number; reminders: number; tasks: number };
}

export interface PrivacyControlService {
  summary(): Promise<PrivacySummary>;
  /** Build the export in memory; the user downloads it themselves. */
  exportData(): Promise<{ filename: string; json: string; bytes: number }>;
  /** Delete imported memories (optionally only one source's). Keeps originals. */
  deleteImported(sourceId?: SourceId): Promise<{ deleted: number; message: string }>;
  /** Wipe every LMRU record in this browser. Callers must confirm first. */
  deleteAllLocalData(): Promise<void>;
}

/* ================================================================== */
/* Memory Intelligence Engine (v1.0)                                   */
/* ================================================================== */

/** Stage 2 output: the text LMRU actually has, plus what it could not read. */
export interface ExtractedContent {
  kind:
    | 'note'
    | 'link'
    | 'document-text'
    | 'document-binary'
    | 'photo'
    | 'audio-transcript'
    | 'audio'
    | 'event'
    | 'unknown';
  text: string;
  title: string;
  readable: boolean;
  notes: string[];
}

export interface ContentExtractionService {
  extract(memory: Memory): ExtractedContent;
}

export interface ExtractedMetadata {
  charCount: number;
  wordCount: number;
  category: MemoryCategory;
  knownDates: string[];
}

export interface MetadataExtractionService {
  extract(memory: Memory, content: ExtractedContent): ExtractedMetadata;
}

/**
 * Entity extraction plus the small amount of entity *management* the user needs
 * (rename / merge / delete) so a wrong extraction is correctable.
 */
export interface EntityExtractionService {
  detect(text: string, title: string, dates: ExtractedDate[]): EntityMention[];
  list(): Promise<Entity[]>;
  rename(id: string, name: string): Promise<Entity | null>;
  merge(fromId: string, intoId: string): Promise<Entity | null>;
  remove(id: string): Promise<void>;
}

/** The ten-stage pipeline. Local, synchronous, deterministic. */
export interface MemoryProcessor {
  process(memoryId: string): Promise<MemoryIntelligence | null>;
  processAll(): Promise<{ processed: number; failed: number; skipped: number }>;
  /** Bring derived data back in step with the memory store. */
  reconcile(): Promise<{ indexed: number; removed: number; processed: number }>;
  /** Remove everything derived from one memory. */
  forget(memoryId: string): void;
  get(memoryId: string): MemoryIntelligence | null;
  all(): Record<string, MemoryIntelligence>;
}

export interface RelationshipEngine {
  rebuild(): Promise<{ total: number; suggestions: number; confirmed: number }>;
  rebuildWithMemories(memories: Memory[]): Promise<{ total: number; suggestions: number; confirmed: number }>;
  list(): Promise<Relationship[]>;
  forMemory(memoryId: string): Promise<Relationship[]>;
  confirm(id: string): Promise<Relationship | null>;
  reject(id: string): Promise<Relationship | null>;
  remove(id: string): Promise<void>;
  forget(memoryId: string): Promise<number>;
}

export interface KnowledgeGraphService {
  build(): Promise<GraphData>;
  filtered(types: ('memory' | Entity['type'])[]): Promise<GraphData>;
  explain(fromId: string, toId: string): Promise<{ label: string; evidence: string[]; score: number } | null>;
  entities(): Promise<Entity[]>;
}

export interface MemoryIndexService {
  rebuild(memories: Memory[]): void;
  /** Keep the index warm: rebuild only when a record actually changed. */
  ensure(memories: Memory[]): void;
  /** Incremental patch after a create or edit. */
  upsert(memory: Memory): void;
  /** Incremental removal after a delete. */
  remove(memoryId: string): void;
  isWarm(): boolean;
  search(query: IntelligenceSearchQuery, memories: Memory[]): Promise<IntelligenceSearchHit[]>;
  vocabulary(memories: Memory[]): Promise<{
    people: string[];
    projects: string[];
    tags: string[];
    categories: string[];
  }>;
  size(): number;
}

export interface PersonalFactsService {
  list(): Promise<PersonalFact[]>;
  refresh(memories: Memory[]): Promise<{ suggested: number; confirmed: number }>;
  confirm(id: string): Promise<PersonalFact | null>;
  reject(id: string): Promise<PersonalFact | null>;
  update(id: string, patch: { statement?: string; reviewAt?: string }): Promise<PersonalFact | null>;
  remove(id: string): Promise<void>;
  add(input: { statement: string; kind?: PersonalFact['kind']; memoryIds?: string[] }): Promise<PersonalFact>;
  forgetMemory(memoryId: string): Promise<void>;
}

export interface ProcessingQueueItem {
  memoryId: string;
  title: string;
  status: 'pending' | 'processing' | 'failed';
  attempts: number;
  error?: string;
  reason: string;
  updatedAt: string;
}

export interface ProcessingQueueService {
  list(): Promise<ProcessingQueueItem[]>;
  retry(memoryId: string): Promise<MemoryIntelligence | null>;
  retryAll(): Promise<{ processed: number; failed: number; skipped: number }>;
  counts(): Promise<{ pending: number; failed: number }>;
}

export interface IntelligenceAnalyticsService {
  summary(now?: Date): Promise<IntelligenceSummary>;
  topEntities(limit?: number): Promise<Entity[]>;
  upcomingDates(
    limit?: number,
    now?: Date,
  ): Promise<{ memoryId: string; iso: string; label: string; kind: string; context: string }[]>;
}

/**
 * v1.6: documents — import, extract, review, and (only on approval) save.
 *
 * Typed loosely here on purpose: the document types live beside the pipeline in
 * `services/documents/types.ts`, and the screens import them from there.
 */
export interface DocumentService {
  init(): Promise<import('./documents/store').MigrationState>;
  list(): import('./documents/types').DocumentRecord[];
  get(id: string): import('./documents/types').DocumentRecord | null;
  capabilities(): Promise<import('./documents/capabilities').DocumentCapabilities>;
  settings(): import('./documents/store').DocumentSettings;
  saveSettings(patch: Partial<import('./documents/store').DocumentSettings>): import('./documents/store').DocumentSettings;
  addFiles(files: File[], sourceId?: string): Promise<import('./documents/index').AddFilesResult>;
  addSources(
    sources: import('./documents/understand').DocumentSource[],
    sourceId?: string,
  ): Promise<import('./documents/index').AddFilesResult>;
  importViaPicker(options?: { mimeTypes?: string[] }): Promise<import('./documents/index').PickerImportResult>;
  onQueue(listener: import('./documents/queue').QueueListener): () => void;
  queueState(): import('./documents/types').QueueState;
  pause(): void;
  resume(): void;
  cancel(): void;
  retryRecord(id: string): Promise<{ ok: boolean; record?: import('./documents/types').DocumentRecord; reason?: string }>;
  remove(id: string, options?: { deleteMemory?: boolean }): Promise<boolean>;
  deleteText(id: string): Promise<import('./documents/types').DocumentRecord | null>;
  exclude(id: string, excluded: boolean): Promise<import('./documents/types').DocumentRecord | null>;
  errors(): import('./documents/types').DocumentError[];
  clearErrors(): void;
  clearAll(): Promise<boolean>;
  previewFor(record: import('./documents/types').DocumentRecord): string;
  storageInfo(): Promise<import('./documents/repo').RepositoryStats>;
  migrationState(): import('./documents/store').MigrationState;
  retryMigration(): Promise<import('./documents/store').MigrationState>;
  thumbnail(id: string): Promise<string | null>;
  original(id: string): Promise<Blob | null>;
  content(id: string): import('./documents/repo').DocumentContent | null;
  exportBundle(): Promise<{ filename: string; json: string; documents: number }>;
  approve(
    id: string,
    options: import('./documents/index').ApprovalOptions,
  ): Promise<import('./documents/index').ApprovalResult | null>;
  isDuplicate(file: File): Promise<import('./documents/types').DocumentRecord | null>;
}

export interface ServiceRegistry {
  /** v1.8: audio import, on-device transcription, review and voice memories. */
  audio: import('./audio').LocalAudioService;
  /** v1.9: phone contacts — imported only by explicit selection, read-only. */
  contacts: import('./people').LocalContactsService;
  /** v1.9: calendar mirror — opt-in per calendar, read-only, proposals only. */
  calendar: import('./calendar').LocalCalendarService;
  /** v1.9: deferrable maintenance jobs (WorkManager on Android). */
  jobs: {
    refresh(): ReturnType<typeof import('./jobs').refreshJobs>;
    maintain(): ReturnType<typeof import('./jobs').runOpenAppMaintenance>;
    records(): ReturnType<typeof import('./jobs').jobRecords>;
  };
  tasks: TaskService;
  auth: AuthService;
  memories: MemoryService;
  reminders: ReminderService;
  search: SearchService;
  notifications: NotificationService;
  assistant: AssistantService;
  conversations: ConversationService;
  integrations: IntegrationService;
  /**
   * P29: there is no demo-data service. A build either shows your records or an
   * empty state — never a sample library that looks like yours.
   */
  voice: VoiceService;
  /** Sources & connections centre. */
  sources: SourceRegistry;
  permissions: PermissionManager;
  connections: SourceConnectionManager;
  imports: ImportManager;
  importHistory: ImportHistoryService;
  sourceData: SourceDataRepository;
  privacy: PrivacyControlService;
  /** Memory Intelligence Engine. */
  extraction: ContentExtractionService;
  metadata: MetadataExtractionService;
  entityExtraction: EntityExtractionService;
  processor: MemoryProcessor;
  relationships: RelationshipEngine;
  graph: KnowledgeGraphService;
  index: MemoryIndexService;
  facts: PersonalFactsService;
  queue: ProcessingQueueService;
  analytics: IntelligenceAnalyticsService;
  /** Personal Memory Assistant (v1.1) — feedback loop and dynamic suggestions. */
  answerFeedback: AnswerFeedbackService;
  suggestions: SuggestionService;
  /** AI provider architecture (v1.2). */
  /** v1.3: unified search + backup/restore. */
  globalSearch: GlobalSearchService;
  backup: BackupService;
  /** v1.5: schema, integrity, quarantine and undo for the local database. */
  data: DataHealthService;
  aiProviders: AiProviderRegistryService;
  aiCapabilities: AiCapabilitiesService;
  aiUsage: AiUsageService;
  aiPrivacy: AiPrivacyService;
  /** P30: Claude connection state and verification. Never holds a key. */
  aiAnthropic: AnthropicConnection;
  /** v1.6: universal document & media understanding. */
  documents: DocumentService;
  embeddings: EmbeddingService;
  vectorIndex: VectorIndexService;
  summaries: SummarizationService;
}
