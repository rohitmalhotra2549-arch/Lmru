/**
 * Service registry — the single swap point for data providers.
 *
 * CURRENT PHASE: local development. All services are local implementations
 * backed by browser storage. Nothing here talks to a server.
 *
 * LATER PHASE: replace each `new Local*Service()` with its Supabase / AI /
 * native counterpart. Screens and components import `services` and never
 * change.
 */

import { searchTranscripts, composeTranscriptAnswer, transcriptSearchNotice } from './audio/askBridge';
import type { ServiceRegistry } from './interfaces';
import { LocalAuthService } from './local/LocalAuthService';
import { LocalMemoryService } from './local/LocalMemoryService';
import { LocalReminderService } from './local/LocalReminderService';
import { LocalTaskService } from './local/LocalTaskService';
import { LocalSearchService } from './local/LocalSearchService';
import { LocalNotificationService } from './local/LocalNotificationService';
import { LocalIntegrationService } from './local/LocalIntegrationService';
import { createFakeProvider as createGalleryFakeProvider } from './gallery/fake';
import { nativeGalleryProvider as nativeGalleryProviderFactory } from './gallery/provider';
import {
  cancelScan as galleryCancelScan,
  pauseScan as galleryPauseScan,
  resetScanControl as galleryResetScanControl,
  resumeScan as galleryResumeScan,
  runScan as galleryRunScan,
  scanControlState as galleryScanControlState,
  scanProgress as galleryScanProgress,
} from './gallery/scanner';
import {
  clearIndex as galleryClearIndex,
  indexStats as galleryIndexStats,
  loadIndex as galleryLoadIndex,
  loadScanState as galleryLoadScanState,
  removeRecord as galleryRemoveRecord,
  saveScanState as gallerySaveScanState,
  vaultLocked as galleryVaultLocked,
} from './gallery/store';
/* P28 — the picked-photo ledger and the screen's controller, published so the
 * QA suite can drive the same code the UI runs (not a copy of it). */
import {
  clearImports as galleryClearImports,
  importStats as galleryImportStats,
  loadImports as galleryLoadImports,
  MAX_IMPORTS as galleryMaxImports,
  recordPicked as galleryRecordPicked,
  removeImport as galleryRemoveImport,
} from './gallery/imports';
import {
  pickPhotosFromDevice as galleryPickPhotos,
  readGalleryReadout as galleryReadReadout,
  scanGate as galleryScanGate,
} from './gallery/ui';
/* P29 — demo-data provenance: what is in the store, what was removed, what was
 * kept for manual review. The same functions the boot cleanup calls. */
import {
  inventoryData as provenanceInventory,
  lastCleanup as provenanceLast,
  purgeDemoData as provenancePurge,
  runBootCleanup as provenanceBootCleanup,
} from './data/provenance';
import { base64ToBytes as galleryBase64ToBytes, decideIndexAction as galleryDecide, fingerprintBytes as galleryFingerprint } from './gallery/dedupe';
import { reconcileIndex as galleryReconcile } from './gallery/sync';
import { STATUS_COPY as galleryStatusCopy } from './gallery/sync';
import {
  ACCESS_LABEL as galleryAccessLabel,
  GALLERY_OPTIONS as galleryOptions,
  canStartScan as galleryCanStartScan,
  computeGalleryAccess as computeGalleryAccessLevel,
  readGalleryAccess as readGalleryAccessLevel,
} from './gallery/permissions';
import { LocalAnswerEngine } from './assistant/LocalAnswerEngine';
import { clearSensitiveCaches } from './memory';
import * as memoryEngine from './memory';
import { onSensitiveCacheClear } from './security/vault';
import { LocalContactsService } from './people';
import { LocalCalendarService } from './calendar';
import { ScheduledReminderService } from './reminders';
import { refreshJobs, runOpenAppMaintenance } from './jobs';
import { LocalAnswerFeedbackService } from './assistant/feedback';
import { LocalSuggestionService } from './assistant/suggestions';
import { LocalConversationService } from './local/LocalConversationService';
import { LocalVoiceService } from './local/LocalVoiceService';
import { LocalSourceRegistry } from './sources/registry';
import { LocalPermissionManager } from './sources/permissions';
import { LocalSourceConnectionManager } from './sources/connections';
import { LocalImportManager } from './sources/imports';
import { LocalImportHistoryService, LocalSourceDataRepository } from './sources/data';
import { LocalPrivacyControlService } from './sources/privacy';
import { LocalMemoryProcessor } from './intelligence/processor';
import { LocalContentExtractionService, LocalMetadataExtractionService } from './intelligence/metadata';
import { LocalEntityExtractionService } from './intelligence/entities';
import { LocalRelationshipEngine } from './intelligence/relationships';
import { LocalKnowledgeGraphService } from './intelligence/graph';
import { LocalMemoryIndexService } from './intelligence/searchIndex';
import { LocalPersonalFactsService } from './intelligence/facts';
import { LocalProcessingQueueService } from './intelligence/queue';
import { LocalIntelligenceAnalyticsService } from './intelligence/analytics';
import { LocalIntelligenceEngine } from './intelligence/engine';
import { setMemoryLifecycleHooks } from './local/LocalMemoryService';
import { createAiStack, publishAiDevHook } from './ai';
import { LocalGlobalSearchService } from './search/global';
import { LocalBackupService } from './data/backup';
import { LocalDataHealthService } from './data/health';
import { LocalDocumentService } from './documents';
import * as securityApi from './security';
import * as storageApi from './local/storage';
import * as idbApi from './documents/idb';
import { registerRestoreHooks } from './security/restore';
import { registerDeletionHooks } from './security/deletion';
import { LocalAudioService } from './audio';
import * as proactiveApi from './proactive';
import * as deviceVerifyApi from './deviceVerify/runner';
import { TESTS as deviceVerifyCatalog } from './deviceVerify/catalog';

/* ---- Sources & connections: one instance each, wired to the services above ---- */

const sourceRegistry = new LocalSourceRegistry();
const permissionManager = new LocalPermissionManager();
const sourceData = new LocalSourceDataRepository();
const importHistory = new LocalImportHistoryService();
const memories = new LocalMemoryService();
// v1.9: reminders are wrapped so every change also arms or cancels the phone alarm.
const reminders = new ScheduledReminderService(new LocalReminderService());
// v1.9: contacts and calendar are read-only mirrors of what the user chose to import.
const contacts = new LocalContactsService();
const calendar = new LocalCalendarService();
const tasks = new LocalTaskService();
const connections = new LocalSourceConnectionManager({
  registry: sourceRegistry,
  permissions: permissionManager,
  data: sourceData,
  history: importHistory,
  reminders,
});
const imports = new LocalImportManager({
  registry: sourceRegistry,
  memories,
  data: sourceData,
  history: importHistory,
  connections,
});
const privacy = new LocalPrivacyControlService({
  registry: sourceRegistry,
  connections,
  data: sourceData,
  history: importHistory,
  memories,
  reminders,
  tasks,
});

/* ---- Memory Intelligence Engine (v1.0) ---- */

const processor = new LocalMemoryProcessor({ memories });
const entityExtraction = new LocalEntityExtractionService();
const relationships = new LocalRelationshipEngine();
const facts = new LocalPersonalFactsService();
const index = new LocalMemoryIndexService();
const graph = new LocalKnowledgeGraphService({ memories });
const analytics = new LocalIntelligenceAnalyticsService({ memories });
const queue = new LocalProcessingQueueService({ processor, memories });
const intelligenceEngine = new LocalIntelligenceEngine({ memories, processor, relationships, facts });

// The memory store announces changes; the engine keeps derived data in step.
// v2.1: decrypted conversation context and the semantic vocabulary are cleared
// with the rest of the vault's in-memory state, never on their own schedule.
onSensitiveCacheClear(clearSensitiveCaches);

setMemoryLifecycleHooks({
  onSaved: (memory) => {
    void intelligenceEngine.onMemorySaved(memory);
  },
  onRemoved: (memoryId) => {
    void intelligenceEngine.onMemoryRemoved(memoryId);
    // v2.2: a deleted record takes its suggestions and alerts with it, so the
    // assistant cannot keep nudging about something that no longer exists.
    try {
      proactiveApi.purgeForMemory(memoryId);
    } catch {
      /* Nothing to purge is the same as a successful purge. */
    }
  },
});

/* ---- AI provider architecture (v1.2) ----
 * The local answer engine is wrapped, not replaced: the orchestrator adds intent
 * classification, evidence validation and citation checks around it, and falls
 * back to it whenever a provider is missing, unverifiable, slow or cancelled.
 */
const localAnswerEngine = new LocalAnswerEngine({ index, calendar, contacts });
contacts.connect({ memories });
calendar.connect({ memories, contacts });

// Both mirrors are read from IndexedDB as soon as the app boots, so a question
// asked in the first second is answered from stored rows rather than from "nothing
// has been synced yet". Neither call touches a provider — `init()` only opens the
// database.
void contacts.init().catch(() => undefined);
void calendar.init().catch(() => undefined);

const ai = createAiStack({ memories, localAssistant: localAnswerEngine });

if (import.meta.env.DEV) publishAiDevHook(ai, memories);

/*
 * P30: re-check the Claude proxy in the background only when the user already
 * turned external processing on — so a device that never consented makes no
 * request at start-up, and one that did gets an honest "connected / unreachable"
 * state without opening the settings screen. Failure here is never fatal.
 */
void (async () => {
  try {
    const privacy = await ai.privacy.get();
    if (!privacy.externalProcessing) return;
    const state = ai.anthropic.get();
    if (!state.proxyUrl && !state.verified) return;
    await ai.anthropic.verify();
  } catch {
    /* the settings screen reports the reason */
  }
})();

const documentService = new LocalDocumentService();
const audioService = new LocalAudioService();

export const services: ServiceRegistry = {
  auth: new LocalAuthService(),
  memories,
  reminders,
  tasks,
  search: new LocalSearchService(),
  notifications: new LocalNotificationService(),
  // Personal Answer Engine (v1.1): seven local layers behind one interface.
  assistant: ai.assistant,
  answerFeedback: new LocalAnswerFeedbackService({ facts, relationships }),
  suggestions: new LocalSuggestionService(),
  conversations: new LocalConversationService(),
  integrations: new LocalIntegrationService(),
  // Voice uses browser speech APIs today; the native bridge contract is in
  // `src/services/voice/native.ts` for the Kotlin phase.
  voice: new LocalVoiceService(),
  // Sources & connections centre. The Android implementations of these
  // interfaces are specified in `src/services/sources/native.ts`.
  sources: sourceRegistry,
  permissions: permissionManager,
  connections,
  imports,
  importHistory,
  sourceData,
  privacy,
  // Memory Intelligence Engine — rule-based, local, replaceable per interface.
  extraction: new LocalContentExtractionService(),
  metadata: new LocalMetadataExtractionService(),
  entityExtraction,
  processor,
  relationships,
  graph,
  index,
  facts,
  queue,
  analytics,
  // AI provider architecture (v1.2): registry, capability truth table, privacy,
  // usage, embeddings/vector readiness, summarisation. No provider is configured.
  aiProviders: ai.providers,
  aiCapabilities: ai.capabilities,
  aiUsage: ai.usage,
  aiPrivacy: ai.privacy,
  // P30: Claude connection state (no key client-side — the proxy holds it).
  aiAnthropic: ai.anthropic,
  // v1.3: one unified search across every record type, and local backup/restore.
  globalSearch: new LocalGlobalSearchService(),
  backup: new LocalBackupService(),
  // v1.5: schema + migrations, integrity checks, quarantine and undo.
  data: new LocalDataHealthService(),
  // v1.6: document & media understanding — extraction, review, approval.
  documents: documentService,
  // v1.8 (Prompt 20): audio intelligence — import, transcribe, review, approve.
  audio: audioService,
  // v1.9: contacts, calendar and background jobs.
  contacts,
  calendar,
  jobs: {
    refresh: refreshJobs,
    maintain: runOpenAppMaintenance,
    records: () => [],
  },
  embeddings: ai.embeddings,
  vectorIndex: ai.vectorIndex,
  summaries: ai.summaries,
};

// The document service needs the memory + reminder services, which are created
// above; wiring here keeps the import graph acyclic.
documentService.connect({ memories, reminders });
audioService.connect({ memories });
void audioService.init().catch(() => undefined);

/* ---- v2.0: the security engine's two callbacks --------------------------------
 * A restore must rebuild derived data from the records it just committed, and a
 * deletion must stop the alarms and jobs that would otherwise keep firing into
 * an empty database. Both are registered here because this is the only place
 * where the document, audio, reminder and intelligence services all exist.
 */
registerRestoreHooks({
  rebuildIndexes: async () => {
    await intelligenceEngine.reconcile();
    const rebuilt = ['search index', 'knowledge graph'];
    try {
      await documentService.init();
      rebuilt.push('document index');
    } catch {
      // A document index that refuses to rebuild is reported by the documents
      // screen; the restore itself already succeeded and must not be undone.
    }
    return rebuilt;
  },
  refresh: async () => {
    await Promise.all([contacts.init().catch(() => undefined), calendar.init().catch(() => undefined)]);
  },
});

registerDeletionHooks({
  cancelScheduled: async () => {
    let alarms = 0;
    let jobs = 0;
    try {
      const reminders = await services.reminders.list();
      for (const reminder of reminders) {
        await services.reminders.update(reminder.id, { status: 'paused' });
        alarms += 1;
      }
    } catch {
      // Nothing scheduled is a valid state, not a failure.
    }
    try {
      jobs = (await refreshJobs()).jobs.length;
    } catch {
      jobs = 0;
    }
    return {
      alarms,
      jobs,
      message:
        alarms + jobs === 0
          ? 'Nothing was scheduled.'
          : `${alarms} reminders were paused and ${jobs} maintenance jobs were cancelled first.`,
    };
  },
  clearCaches: () => {
    // Derived state is rebuilt from records on the next open; clearing the
    // in-memory copies here is what makes "deleted" mean deleted this session.
    try {
      window.dispatchEvent(new CustomEvent('lmru.cache.clear'));
    } catch {
      /* no window */
    }
  },
});

// v1.7: the document repository opens (and migrates the v1.6 localStorage rows)
// as soon as the app starts, so Ask AI can quote a page even if the user has
// never opened the Documents screen in this session. Failure is reported by the
// Documents screen; it is never fatal.
void documentService.init().catch(() => undefined);

// A development-only handle, matching the `window.__lmruAi` pattern, so the QA
// suite can drive cases the UI cannot reach (a file whose bytes refuse to read,
// cancelling a queue mid-flight) without shipping a test backdoor.
if (import.meta.env.DEV) {
  (window as unknown as { __lmruDocuments?: LocalDocumentService }).__lmruDocuments = documentService;
  // The audio handle exists so the QA suite can install a *labelled* test engine
  // and drive cases the UI cannot reach. It is not in a production build.
  (window as unknown as { __lmruAudio?: LocalAudioService }).__lmruAudio = audioService;
  // Read-only helpers for the audio QA suite: the same search the Ask AI evidence
  // pipeline calls, so a citation can be asserted without scraping the answer UI.
  (window as unknown as { __lmruAudioAsk?: unknown }).__lmruAudioAsk = {
    searchTranscripts,
    composeTranscriptAnswer,
    transcriptSearchNotice,
  };
  // v1.9 QA handles. Contacts and calendar cannot be read in a browser, but their
  // *logic* can be driven — linking, event classification, window parsing and the
  // proposal → memory path — with synthetic rows inserted through the repository.
  // The native bridges are never stubbed: they answer `unsupported`, as they do in
  // the app, and the QA suite asserts that answer rather than hiding it.
  (window as unknown as { __lmruPeople?: unknown }).__lmruPeople = { services, contacts, calendar, refreshJobs, runOpenAppMaintenance };

  // v2.0 QA handle: the *same module instances the app itself uses*. Vite gives
  // `/x.ts` and `/x` separate module records, so a suite that imports the
  // modules itself can silently get a second copy of the vault's state — and
  // then "the app cannot read its own data" is a test artefact, not a bug.
  (window as unknown as { __lmruSecurity?: unknown }).__lmruSecurity = {
    security: securityApi,
    storage: storageApi,
    idb: idbApi,
  };

  // v2.1 QA handle: the advanced memory engine, as the same module instance the
  // answer engine uses. Exposed so a suite can assert the *model* (vocabulary,
  // vector count, incremental behaviour, lock clearing) rather than only what a
  // sentence looks like.
  (window as unknown as { __lmruMemory?: unknown }).__lmruMemory = memoryEngine;

  // v2.2 QA handle: the proactive layer, the same modules the screens use.
  (window as unknown as { __lmruProactive?: unknown }).__lmruProactive = proactiveApi;

  // v2.2.1 QA handle: the device verification harness. A suite can drive the
  // probes and the export; it cannot make a browser result count as device
  // evidence, because every result records the environment it ran in.
  (window as unknown as { __lmruDeviceVerify?: unknown }).__lmruDeviceVerify = {
    ...deviceVerifyApi,
    catalog: deviceVerifyCatalog,
  };

  /**
   * P29 QA handle: data provenance. `inventory()` reports what is stored and how
   * each row classifies; `purge()` removes only provably-demo rows; `last()`
   * reports what the boot cleanup did. Nothing here is a mock — the suite reads
   * the same sealed store the app reads.
   */
  (window as unknown as { __lmruHygiene?: unknown }).__lmruHygiene = {
    inventory: provenanceInventory,
    purge: provenancePurge,
    last: provenanceLast,
    bootCleanup: provenanceBootCleanup,
    storagePrefix: storageApi.storagePrefix,
    qaMode: storageApi.qaMode,
  };

  // P26 QA handle: the gallery access ladder. `computeAccess` is pure, so a
  // suite can drive every permission combination a phone might report —
  // including the ones this browser can never produce.
  (window as unknown as { __lmruGallery?: unknown }).__lmruGallery = {
    // Phase 2 — the access ladder.
    computeAccess: computeGalleryAccessLevel,
    readAccess: readGalleryAccessLevel,
    options: galleryOptions,
    labels: galleryAccessLabel,
    canStartScan: galleryCanStartScan,
    // Phase 3 — discovery. `fake` builds a deterministic provider so the
    // pagination/resume/dedupe behaviour can be tested without a photo library.
    fake: createGalleryFakeProvider,
    nativeProvider: nativeGalleryProviderFactory,
    runScan: galleryRunScan,
    pauseScan: galleryPauseScan,
    resumeScan: galleryResumeScan,
    cancelScan: galleryCancelScan,
    resetScanControl: galleryResetScanControl,
    scanControl: galleryScanControlState,
    progress: galleryScanProgress,
    index: galleryLoadIndex,
    indexStats: galleryIndexStats,
    clearIndex: galleryClearIndex,
    removeRecord: galleryRemoveRecord,
    scanState: galleryLoadScanState,
    saveScanState: gallerySaveScanState,
    vaultLocked: galleryVaultLocked,
    decide: galleryDecide,
    fingerprint: galleryFingerprint,
    base64ToBytes: galleryBase64ToBytes,
    reconcile: galleryReconcile,
    statusCopy: galleryStatusCopy,
    // P28 — the picked-photo ledger. `list()` is what the screen renders; the
    // suites use it to prove nothing but metadata is ever stored.
    imports: {
      list: galleryLoadImports,
      record: galleryRecordPicked,
      remove: galleryRemoveImport,
      clear: galleryClearImports,
      stats: galleryImportStats,
      max: galleryMaxImports,
    },
    // P28 — the screen's own controller: one readout, one gate, one picker call.
    ui: {
      readout: galleryReadReadout,
      gate: galleryScanGate,
      pick: galleryPickPhotos,
    },
  };
}

/** The engine facade (processing + rebuilds + lifecycle), for screens that need it. */
export { intelligenceEngine };

export type { ServiceRegistry } from './interfaces';
