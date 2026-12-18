/**
 * The AI stack (v1.2).
 *
 * One `createAiStack()` call wires the whole layer, with the no-provider
 * adapters in place by default. Nothing in this file can reach the network.
 *
 * In development the stack is also published on `window.__lmruAi` so the QA
 * harness can inspect capability status, validate a claim list, chunk a text,
 * and swap in a stub adapter — testing the architecture instead of trusting it.
 */

import type {
  AiCapability,
  AiProviderStatus,
  ClaimValidation,
  GroundedSummary,
  Memory,
  SummaryKind,
} from '../../types';
import type {
  AIProvider,
  AssistantService,
  MemoryService,
  SummarizationService,
  VectorIndexService,
} from '../interfaces';
import { AiProviderRegistry, LocalAiCapabilitiesService } from './registry';
import { LocalAiPrivacyService } from './privacy';
import { LocalAiUsageService } from './usage';
import {
  LocalExtractiveSummarizer,
  LocalComposerChatAdapter,
  LocalEntityProvider,
  LocalIntentProvider,
} from './localAdapters';
import {
  UnconfiguredEmbeddingProvider,
  UnconfiguredChatProvider,
  UnconfiguredSummarizationProvider,
} from './providers';
import { LocalEmbeddingService, LocalVectorIndexService, chunkText } from './embeddings';
import { LocalSummarizationService } from './summaries';
import { EvidenceGroundedOrchestrator, OrchestratedAssistant } from './orchestrator';
import { GROUNDING_CONTRACT, validateAnswer } from './grounding';
import { LocalSemanticEmbeddingProvider } from '../memory/semantic';
import { AnthropicChatProvider, AnthropicConnectionService } from './anthropic';
import { AiProviderError } from './providers';

export interface AiStack {
  providers: AiProviderRegistry;
  capabilities: LocalAiCapabilitiesService;
  privacy: LocalAiPrivacyService;
  usage: LocalAiUsageService;
  embeddings: LocalEmbeddingService;
  vectorIndex: VectorIndexService;
  summaries: SummarizationService;
  orchestrator: EvidenceGroundedOrchestrator;
  /** The `AssistantService` the screens use — same method as before. */
  assistant: AssistantService;
  /** P30: Claude connection state + verification (non-secret; the key stays server-side). */
  anthropic: AnthropicConnectionService;
}

export function createAiStack(deps: {
  memories: MemoryService;
  localAssistant: AssistantService;
}): AiStack {
  const providers = new AiProviderRegistry();

  // Real, local implementations first; the honest "nothing here" adapters last.
  providers.register(new LocalIntentProvider());
  providers.register(new LocalEntityProvider());
  providers.register(new LocalExtractiveSummarizer());
  providers.register(new LocalComposerChatAdapter());
  // v2.1: the local latent-semantic model. It reports `available()` only when a
  // model has actually been trained from this device's records, so the
  // `semantic-search` capability flips to `local` on its own — and stays
  // `unavailable` (with its reason) on a fresh install.
  providers.register(new LocalSemanticEmbeddingProvider());
  // P30: the real remote adapter. It reports `configured: true` only after a
  // live check of the LMRU proxy succeeded — until then every screen says
  // "not configured" and `canUseExternal()` stays false.
  const anthropic = new AnthropicConnectionService();
  providers.register(new AnthropicChatProvider({ connection: anthropic }));
  providers.register(new UnconfiguredChatProvider());
  providers.register(new UnconfiguredEmbeddingProvider());
  providers.register(new UnconfiguredSummarizationProvider());

  const privacy = new LocalAiPrivacyService({ providers });
  const capabilities = new LocalAiCapabilitiesService({ providers, privacy });
  const usage = new LocalAiUsageService();
  const vectorIndex = new LocalVectorIndexService();
  const embeddings = new LocalEmbeddingService({ provider: () => providers.embeddings(), index: vectorIndex });
  const summaries = new LocalSummarizationService({ provider: () => providers.summarization() });

  const orchestrator = new EvidenceGroundedOrchestrator({
    local: deps.localAssistant,
    providers,
    privacy,
    usage,
    memories: deps.memories,
  });

  return {
    providers,
    capabilities,
    privacy,
    usage,
    embeddings,
    vectorIndex,
    summaries,
    orchestrator,
    assistant: new OrchestratedAssistant(orchestrator),
    anthropic,
  };
}

/* ------------------------------------------------------------------ */
/* development inspection hook                                         */
/* ------------------------------------------------------------------ */

export interface AiDevHook {
  statuses: () => AiProviderStatus[];
  capabilities: () => Promise<AiCapability[]>;
  capabilitySummary: () => Promise<Awaited<ReturnType<LocalAiCapabilitiesService['summary']>>>;
  privacyFacts: () => ReturnType<LocalAiPrivacyService['explain']>;
  privacy: () => ReturnType<LocalAiPrivacyService['get']>;
  setPrivacy: (patch: Parameters<LocalAiPrivacyService['update']>[0]) => Promise<unknown>;
  usage: () => ReturnType<LocalAiUsageService['summary']>;
  register: (provider: AIProvider) => void;
  unregister: (id: string) => void;
  active: () => ReturnType<AiProviderRegistry['active']>;
  validate: (answer: string, evidenceMemoryIds: string[]) => Promise<ClaimValidation | null>;
  chunk: (text: string) => { index: number; text: string }[];
  indexSize: () => number;
  embeddings: () => { available: boolean; reason: string };
  summarize: (kind: SummaryKind, memoryIds: string[]) => Promise<GroundedSummary>;
  contract: string[];
  /** P30 — Claude connection state, verification, and proxy URL. */
  anthropic: () => ReturnType<AnthropicConnectionService['status']>;
  verifyAnthropic: () => Promise<ReturnType<AnthropicConnectionService['status']>>;
  setAnthropicProxy: (url: string) => Promise<ReturnType<AnthropicConnectionService['status']>>;
  /** One real provider call with an explicit token cap — for live edge-case tests. */
  anthropicComplete: (input: { messages: { role: 'system' | 'user' | 'assistant'; content: string }[]; maxOutputTokens?: number }) => Promise<{
    ok: boolean;
    text?: string;
    model?: string;
    kind?: string;
    userMessage?: string;
    retryable?: boolean;
  }>;
  ask: (question: string) => Promise<{
    status: string;
    engine: string;
    fallback?: string;
    model?: string;
    isLocal: boolean;
    stages: string[];
    answerLength: number;
  }>;
}

export function publishAiDevHook(stack: AiStack, memories: MemoryService): void {
  if (typeof window === 'undefined') return;

  const hook: AiDevHook = {
    statuses: () => stack.providers.list(),
    capabilities: () => stack.capabilities.list(),
    capabilitySummary: () => stack.capabilities.summary(),
    privacyFacts: () => stack.privacy.explain(),
    privacy: () => stack.privacy.get(),
    setPrivacy: (patch) => stack.privacy.update(patch),
    usage: () => stack.usage.summary(),
    register: (provider) => stack.providers.register(provider),
    unregister: (id) => stack.providers.unregister(id),
    active: () => stack.providers.active(),
    validate: async (answer, evidenceMemoryIds) => {
      const all = await memories.list();
      const selected: Memory[] = all.filter((memory) => evidenceMemoryIds.includes(memory.id));
      const evidence = {
        subject: null,
        memories: selected.map((memory) => ({
          memoryId: memory.id,
          title: memory.title,
          category: memory.category ?? 'other',
          categoryLabel: memory.category ?? 'other',
          excerpt: (memory.content ?? memory.transcript ?? memory.title).slice(0, 200),
          source: memory.type,
          date: memory.createdAt,
          matchReason: 'Selected for validation',
          score: 1,
          entityIds: [],
        })),
        facts: [],
        relationships: [],
        reminders: [],
        tasks: [],
        dates: [],
        conflicts: [],
        documents: [],
        transcripts: [],
        calendar: [],
        contacts: [],
      };
      return validateAnswer(answer, evidence, all);
    },
    chunk: (text) => chunkText(text),
    indexSize: () => stack.vectorIndex.size(),
    embeddings: () => ({ available: stack.embeddings.available(), reason: stack.embeddings.reason() }),
    summarize: (kind, memoryIds) => stack.summaries.summarize({ kind, memoryIds }),
    contract: [...GROUNDING_CONTRACT],
    anthropic: () => stack.anthropic.status(),
    verifyAnthropic: () => stack.anthropic.verify(),
    setAnthropicProxy: (url) => stack.anthropic.setProxyUrl(url),
    anthropicComplete: async (input) => {
      const provider = stack.providers.chat();
      if (!provider || provider.descriptor.id !== 'anthropic') {
        return { ok: false, kind: 'unavailable', userMessage: 'Claude is not the active chat provider.' };
      }
      try {
        const result = await provider.complete({
          messages: input.messages,
          maxOutputTokens: input.maxOutputTokens,
          context: { capability: 'complex-qa', purpose: 'live edge-case probe', memoryIds: [] },
        });
        return { ok: true, text: result.text, model: result.model };
      } catch (error) {
        if (error instanceof AiProviderError) {
          return { ok: false, kind: error.kind, userMessage: error.userMessage, retryable: error.retryable };
        }
        return { ok: false, kind: 'unknown', userMessage: 'The provider call failed.' };
      }
    },
    ask: async (question) => {
      const { reply, orchestration } = await stack.orchestrator.answer({ question });
      return {
        status: reply.status,
        engine: orchestration.engine,
        fallback: orchestration.fallback,
        model: orchestration.model,
        isLocal: reply.isLocal,
        stages: orchestration.steps.map((step) => `${step.stage}:${step.ok ? 'ok' : 'fail'}`),
        answerLength: reply.answer.length,
        answer: reply.answer,
        sourceTitles: reply.sources.map((source) => source.title),
      };
    },
  };

  (window as unknown as { __lmruAi?: AiDevHook }).__lmruAi = hook;
}
