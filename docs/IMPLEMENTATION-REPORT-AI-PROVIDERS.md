# Implementation report — v1.2 AI Provider Architecture & LLM Integration Readiness

**Date:** 11 December 2026
**Scope:** architecture, local implementation and testing only.
**Explicitly not done:** no Supabase connection, no OpenAI/Gemini/Anthropic/any provider, no API keys, no
fake embeddings, no simulated model output, no removal of the local answer engine.

---

## 1. Architecture

The answer path gained one layer and kept everything else:

```
question → intent → retrieval → evidence validation → generation → citation validation → final
```

- **`orchestrator.ts`** runs the six stages and returns both the answer and a `PipelineStep[]` trace. The
  v1.1 `LocalAnswerEngine` still performs understanding, retrieval and evidence assembly; the orchestrator
  classifies intent through a provider interface, validates the evidence set, and either composes locally
  or lets a consented provider write from those excerpts.
- **Provider registry** (`registry.ts`) is the only place that knows which adapters exist. Registering an
  adapter is the entire integration story; screens never branch on provider identity.
- **Capability truth table** derives all eight capability states from the registered adapter, its
  `available()`, the user's consent, and whether a local implementation exists.
- **Fallback is first-class and never silent**: a provider error, timeout, cancellation or unverified
  answer produces the local answer plus one plain sentence in the answer text and a `fallback` code in
  `orchestration`.
- **Nothing can transmit.** There is no `fetch`, no URL, no key handling in the AI layer; the chat and
  embedding adapters that would carry traffic do not exist.

New screen `AiProviders` (`route: 'ai'`, reachable from Settings) shows provider status, the eight
capabilities with reasons and per-capability off switches, the privacy facts, semantic-search status, an
extractive summary you can actually run, usage counters, and the grounding contract. The Ask screen gained
a footer under every answer naming the engine and the stage count.

## 2. Services and interfaces

Added to `src/services/interfaces.ts` (14 interfaces) and wired into `ServiceRegistry` — the local answer
engine is now wrapped, not replaced:

| Interface | Implementation |
| --- | --- |
| `AIProvider` (base: descriptor + `available()`) | implemented by every adapter |
| `ChatCompletionProvider` | `UnconfiguredChatProvider` (throws `unavailable`), `LocalComposerChatAdapter` (refuses generation) |
| `EmbeddingProvider` | `UnconfiguredEmbeddingProvider` (throws, 0 dimensions) |
| `SummarizationProvider` | `LocalExtractiveSummarizer` (real, quotes only) |
| `EntityUnderstandingProvider` | `LocalEntityProvider` (rule extractor) |
| `IntentClassificationProvider` | `LocalIntentProvider` (rule classifier) |
| `AiProviderRegistryService` | `AiProviderRegistry` (register / unregister / list / active / per-feature lookup) |
| `AiCapabilitiesService` | `LocalAiCapabilitiesService` (8 computed statuses + summary) |
| `AiUsageService` | `LocalAiUsageService` (`lmru.local.ai.usage`, 500-row cap) |
| `AiPrivacyService` | `LocalAiPrivacyService` (`lmru.local.ai.privacy`, facts + consent gate) |
| `VectorIndexService` | `LocalVectorIndexService` (real cosine over stored vectors; empty) |
| `EmbeddingService` | `LocalEmbeddingService` (unavailable, explains why, throws) |
| `SummarizationService` | `LocalSummarizationService` (pipeline + citation validation) |
| `AiOrchestrator` | `EvidenceGroundedOrchestrator` (+ `OrchestratedAssistant` adapter) |

Supporting pieces: `providers.ts` (`runWithPolicy` timeout/retry/cancellation host, `AiProviderError`),
`grounding.ts` (`validateClaims`, `validateAnswer`, `extractClaims`, `GROUNDING_CONTRACT`),
`index.ts` (`createAiStack()`, dev-only `__lmruAi` inspection hook — stripped from the production bundle).

`AssistantService.ask()` gained an optional `signal`; every existing call site is unchanged.

## 3. Capabilities that genuinely work today

| Capability | Evidence it works |
| --- | --- |
| Natural-language understanding | rules classify every Ask question; `intent` stage measured per answer |
| Advanced entity extraction | `LocalEntityProvider` extracts with phrase + confidence (`extract()` returns `lmru-rules`) |
| Relationship understanding | v1.0 relationship engine, unchanged, feeding evidence |
| Conversation context | last answered turn used for pronouns (v1.1 behaviour) |
| Memory summarization (**extractive**) | the AI screen summarises your latest memories into quoted, attributed lines; QA asserts every citation is verbatim |
| Evidence-grounded answers | every answer carries cited records with excerpt, source, date and retrieval reason; claim validator accepts/rejects on real text |
| Usage tracking (local) | requests, local/provider counts, real latency, errors/timeouts/fallbacks |
| Privacy facts + consent gate | `explain()` returns eight facts; `canUseExternal()` is `false` |

## 4. Capabilities awaiting a provider

| Capability | What is ready | What is missing |
| --- | --- | --- |
| Semantic search | chunker (overlap, fingerprints), cosine similarity, persistent index with model/version, hybrid weights defined | an embedding model; index is empty, `available()` is `false` |
| Complex question answering | orchestration, grounded prompt builder, claim validator, fallback | a chat model |
| Personal recommendations | capability row, UI states | a chat model |
| Model-written summaries | summarization pipeline + citation validation | a chat/summarization model |
| Tokens & cost reporting | usage fields, `tokensKnown`/`costKnown` flags | a provider that reports them |

## 5. Confirmation: zero transmission

- No network transport exists in the AI layer: no `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`,
  URL or key handling in `src/services/ai/**`.
- `qa-ai-provider.mjs` installs `page.route('**')` **before first navigation** and logs every non-local
  request for the entire run — including the stub-provider tests that enable consent and accept a
  verified provider answer. **0 external requests.**
- The same log is checked for personal data (name, email, memory titles): none present, because nothing
  was requested at all.
- The grounded prompt that a provider *would* receive contains only the retrieved records' ids, titles,
  categories, dates, sources and excerpts — no account details, no full library. QA asserts this against a
  captured prompt.
- `externalProcessing` cannot be switched on without a registered, configured remote provider; with none,
  the switch is locked and the screen says so.

## 6. QA results

| Suite | Result |
| --- | --- |
| **qa-ai-provider.mjs (new)** | **54 / 54**, 0 console errors |
| qa-answer-engine | 57 / 57 |
| qa-ask | 69 / 69 (0 fails) |
| qa-home | pass, 0 errors |
| qa-memories | 0 fails, 0 errors |
| qa-timeline | 77 / 77 |
| qa-reminders | 94 / 94 |
| qa-tasks | 64 / 64 |
| qa-voice | 82 / 82 |
| qa-sources | 108 / 108 |
| qa-intelligence | 97 / 97 |
| qa-refine | pass, 0 errors |
| qa-functional | pass, 0 errors |
| qa-flow / qa-empty | 0 errors |

New coverage in `qa-ai-provider.mjs`: local engine answers and footer; six-stage trace in order; every
citation matched to a record with a verbatim excerpt; unsupported claim rejected; citation to a
non-retrieved record rejected; correctly cited claim accepted; all eight capability statuses; no
capability claiming a provider; semantic search unavailable with 0 vectors and deterministic chunking;
stub embedding adapter swapped in and out; stub chat provider rejected without consent, rejected for
unverified claims, accepted when grounded; prompt content limited to retrieved excerpts; usage recording
provider-reported tokens; registry restored; screen assertions (locked switch, capability toggle
round-trip, "not known" tokens/cost); extractive summary citations verbatim; app still working on Home,
Memories, Timeline and Ask; memory store byte-identical; zero external requests.

**Build:** `dist/assets/index-BM42bbLJ.js` 743.13 kB (gzip 212.27 kB), `index-BlUV7z6z.css` 129.85 kB
(gzip 21.73 kB). Type check `tsc -p tsconfig.app.json --noEmit` clean. The dev-only inspection hook is
absent from the production bundle (verified by grep).

## 7. Remaining limitations

- No model-written sentence exists anywhere in the app; a provider is required for that, by design.
- No embeddings → no semantic search, no hybrid ranking, no vector dedupe. Chunking and cosine maths are
  implemented but unexercised beyond determinism and the empty-index path.
- Extractive summaries select sentences; they cannot connect two records or generalise.
- Rule-based intent understanding misses paraphrases and idioms.
- Per-stage timings are only separable for the intent stage; the local engine's internal stages are
  reported as one measured block.
- Cancellation plumbing exists (`signal` through orchestrator → `runWithPolicy`) but no UI element sends
  one yet, because there is nothing slow enough to cancel.
- Rate limiting, cost estimation and secure key storage are interface-level only.
- The `ai` route is reachable from Settings; it is deliberately not a sixth bottom-nav tab (five-tab
  navigation is a v0.3 constraint).
