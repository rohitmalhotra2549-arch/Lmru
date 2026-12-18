# AI Providers — architecture baseline (v1.2), updated by P30

> **Current-state correction (P30):** Claude/Anthropic is now an optional registered chat provider when
> a proxy is configured and verified. The user must explicitly enable external processing. Only locally
> retrieved excerpts permitted by the privacy settings may be sent. The browser talks to the same-origin
> `/api` proxy, never directly to Anthropic; the app stores no Anthropic key. The Android APK contains no
> backend or key, so Claude is not available in a distributed native build until a secure mobile proxy is
> deployed. See [`ANTHROPIC-INTEGRATION-AUDIT.md`](ANTHROPIC-INTEGRATION-AUDIT.md),
> [`IMPLEMENTATION-REPORT-ANTHROPIC.md`](IMPLEMENTATION-REPORT-ANTHROPIC.md) and
> [`HANDOVER-ANTHROPIC.md`](HANDOVER-ANTHROPIC.md).
>
> The details below preserve the v1.2 architecture baseline and its no-provider default. Any sentence
> below claiming "no network path" or "provider unavailable" describes that unconfigured/default state,
> not a configured and consented P30 development proxy.

This document describes the original provider boundary, local implementations, and the architecture
that still governs the current integration.

---

## 1. The rule everything else follows from

> Nothing may be shown as intelligent unless it genuinely is, and nothing may be sent anywhere without a
> provider, explicit consent, and a verified answer at the other end.

Three consequences shaped the code:

1. **Every feature is an interface, and the default implementation says no.**
   `ChatCompletionProvider`, `EmbeddingProvider`, `SummarizationProvider`, `EntityUnderstandingProvider`
   and `IntentClassificationProvider` all exist today. With no provider configured, the chat and
   embedding implementations are honest stubs that throw a plain-language "needs a provider" error —
   they never return placeholder text, empty-but-plausible vectors, or fake scores.

2. **Capability status is computed, never hardcoded.**
   `LocalAiCapabilitiesService` derives each of the eight capabilities from the registered adapter, the
   adapter's own `available()`, the user's consent settings and whether a local implementation exists.
   A capability cannot say "provider" unless an adapter is registered, configured and consented to.

3. **The local engine is the floor, not the fallback of last resort.**
   The v1.1 seven-service answer engine is wrapped, never replaced. The orchestrator always runs it for
   retrieval and evidence; a provider may only *write* the answer, and only from those records.

---

## 2. Layers

```
                     ┌─────────────────────────────┐
screens  ──────────► │ services.assistant.ask()    │   unchanged v1.1 signature
                     └──────────────┬──────────────┘
                                    ▼
                     ┌─────────────────────────────┐
                     │ OrchestratedAssistant       │   adapts AiOrchestrator → AssistantService
                     └──────────────┬──────────────┘
                                    ▼
   ┌────────────────────────────────────────────────────────────────────┐
   │ EvidenceGroundedOrchestrator                                       │
   │  1 intent → 2 retrieval → 3 evidence → 4 generation →              │
   │  5 citation validation → 6 final                                   │
   └───┬───────────────┬───────────────┬───────────────┬────────────────┘
       │               │               │               │
       ▼               ▼               ▼               ▼
 AiProviderRegistry  AiPrivacyService  LocalAnswerEngine  AiUsageService
 (adapters)          (consent)         (v1.1, unchanged)  (real counters)
       │
       ├── LocalIntentProvider          rule-based intent     (available)
       ├── LocalEntityProvider          rule extractor        (available)
       ├── LocalExtractiveSummarizer    quoted sentences      (available)
       ├── LocalComposerChatAdapter     refuses generation    (not available, by design)
       └── Unconfigured{Chat,Embedding,Summarization}Provider   (not available, by design)
```

### Files

| File | What it holds |
| --- | --- |
| `src/services/ai/providers.ts` | Timeout + retry + cancellation host, `AiProviderError`, the unconfigured adapters. No `fetch`, no URL, no key. |
| `src/services/ai/registry.ts` | Provider registry and the eight-row capability truth table. |
| `src/services/ai/localAdapters.ts` | Real local implementations of the provider interfaces. |
| `src/services/ai/privacy.ts` | Consent settings, the "what could be sent" facts, `canUseExternal()`. |
| `src/services/ai/usage.ts` | Request/latency/outcome counters; tokens and cost only when a provider reports them. |
| `src/services/ai/grounding.ts` | The evidence contract and the claim validator (accept/reject). |
| `src/services/ai/embeddings.ts` | Chunker, cosine similarity, persistent vector index, embedding service. |
| `src/services/ai/summaries.ts` | Summarisation pipeline + citation validation of the summary itself. |
| `src/services/ai/orchestrator.ts` | The six-stage pipeline, the grounded prompt builder, fallback handling. |
| `src/services/ai/index.ts` | `createAiStack()` wiring, plus the `__lmruAi` inspection hook (dev only). |
| `src/screens/AiProviders.tsx` | The AI providers & privacy screen. |

---

## 3. The eight capabilities and their honest state

Computed by `services.aiCapabilities.list()`. "Local" means a real local implementation exists and runs.

| Capability | Status today | What actually happens |
| --- | --- | --- |
| Natural-language understanding | **local** | Rules classify the question (who/what/when/how many/project/person/date/task). Paraphrase and idiom are not understood. |
| Advanced entity extraction | **local** | Capitalisation + cue-word extraction. Unusual names and implied entities are missed. |
| Relationship understanding | **local** | Scored links from shared entities and dates. Differently worded records are not matched semantically. |
| Conversation context | **local** | Only the last answered turn, only for pronouns. |
| Memory summarization | **local** (extractive) | Quotes the user's own sentences with references. No paraphrase. |
| Semantic search | **unavailable** | Needs an embedding model. Nothing is indexed; no similarity is computed or shown. |
| Complex question answering | **unavailable** | Needs a language model. Such questions fall back to the local engine, which cannot reason across records. |
| Personal recommendations | **unavailable** | Needs a language model. No recommendations are generated. |

Every row carries a one-sentence reason shown in the UI, and every row can be switched **off** by the
user — an off capability reports `disabled` and runs nothing, locally or remotely.

---

## 4. Orchestration: what each stage does

| Stage | Runs today | Notes |
| --- | --- | --- |
| **1 intent** | `LocalIntentProvider` | Measured on its own; reports `rule-based` and a coarse confidence band, never a fake percentage. |
| **2 retrieval** | LocalAnswerEngine | Warm keyword index + structured records; reports how many candidate records were found. |
| **3 evidence** | LocalAnswerEngine | Each evidence row carries memory id, verbatim excerpt, source, date and retrieval reason. |
| **4 generation** | Local composer (or a consented provider) | A provider writes only from the retrieved excerpts and must cite each line. |
| **5 citation validation** | `grounding.ts` | Provider claims are checked against the cited records; failures are rejected. |
| **6 final** | Orchestrator | Returns the reply with `orchestration.steps`, `engine`, `fallback`. |

Steps 2–5 are executed inside the local engine, so their individual timings are not separable; the
pipeline reports the whole local run under **generation** and marks the others as served by the engine.
The Ask footer shows a compact summary: `LMRU local rule engine · 6/6 stages · no AI provider used`.

### Fallbacks (never silent)

| Situation | Behaviour |
| --- | --- |
| No provider | Local engine answers; footer states no provider was used. |
| Provider answer fails citation validation | Local answer + a sentence saying the provider's answer could not be verified. `fallback: 'unverified-claims'`. |
| Provider error / timeout / cancellation | Local answer + the provider's plain-language error. `fallback: 'transport' / 'timeout' / 'cancelled'`. |
| Consent off | Provider is never called, even if registered and reachable. |

---

## 5. The evidence-grounded response contract

A provider answer is a list of claims. Each claim must carry a `[memory:<id>]` marker and either a quoted
span or a verbatim sentence. `validateClaims()` accepts a claim only when:

- the memory id was **retrieved for this question** (a different record is not evidence), and
- the memory still exists on this device, and
- the claim's own quoted text — or the whole claim sentence — literally appears in that record.

The cited record's excerpt is **not** used as a fallback for the test; otherwise every claim about a
retrieved record would pass. A document-shaped `GroundedClaim` records memory id, excerpt, source, date
and retrieval reason for every accepted line; rejected lines are kept in `ClaimValidation.rejected` with
a reason. A provider answer with any rejected claim is not shown as fact.

`validateSummary()` applies the same test to summariser citations: a citation whose excerpt is not in
its record is removed, and a summary that loses all citations is not shown at all.

---

## 6. Semantic search readiness (with no fake vectors)

Implemented and tested today:

- **Chunking** — sentence-boundary splitting with overlap, stable indices, deterministic output, and an
  FNV-1a fingerprint per chunk so re-indexing can skip unchanged text.
- **Similarity** — real cosine similarity over stored vectors.
- **Index** — persistent `EmbeddingRecord[]` per memory id (add / remove / clear), with `model` and
  `modelVersion` stored alongside so a model change can invalidate stale vectors.
- **Hybrid plan** — keyword 1.0 / semantic 1.2, `enabled: false`, with the reason recorded in code.

Deliberately absent: any vector generator. `LocalEmbeddingService.available()` is `false`, `reason()`
says why, `embed()` throws, `indexMemory()` throws, and the index reports `0` vectors. There is no
random-vector stub, no hashed-text-as-embedding, and no similarity score anywhere in the UI.

---

## 7. Privacy

`services.aiPrivacy.explain()` returns the facts shown on the screen. In this build:

| Fact | Value |
| --- | --- |
| Provider connected | None. |
| Where processing happens | Entirely on this device. |
| Data that could be sent | Nothing — there is no network transport in the code path. |
| Memory text / documents / conversation history | Off. |
| External processing | Off, and the switch is **locked** because there is nothing to enable. |
| API keys | Never requested, never stored. |

`update({ externalProcessing: true })` is refused unless a remote provider is actually registered and
configured — the setting records reality, it does not wish for it.

---

## 8. Usage and cost

`services.aiUsage` records one row per answer: capability, engine, provider, outcome, latency, and tokens
or cost **only if the provider supplied them**.

- `tokensKnown` and `costKnown` stay `false` with no provider, and the UI prints **"not known"** rather
  than `0`.
- Local runs are counted, with real latency and no token fields at all.
- Errors, timeouts, cancellations and fallbacks each have their own counter.

---

## 9. Reliability primitives

`runWithPolicy()` wraps any adapter call with:

- a hard per-attempt timeout via `AbortController` (default 8 s),
- bounded retries with linear backoff (default 2 attempts),
- propagation of caller cancellation (never retried),
- no retry for `unavailable` — retrying something that does not exist would only hide the state,
- typed errors: `unavailable`, `timeout`, `cancelled`, `transport`, `rejected`, `invalid-response`,
  each with a `userMessage` safe to show.

---

## 10. Swapping in a real provider (the intended path)

```ts
// somewhere at startup, before first render
services.aiProviders.register(openAiChatAdapter);   // implements ChatCompletionProvider
await services.aiPrivacy.update({ externalProcessing: true }); // now allowed, because one exists
```

Then:

1. `services.aiCapabilities.list()` flips the capabilities that adapter declares to **provider**.
2. The orchestrator calls it only for those capabilities, only with retrieved excerpts.
3. Its answer is validated claim-by-claim; failures fall back to the local answer **with a visible note**.
4. Usage records tokens/cost as reported.

No screen changes. No new store. No conditional rendering keyed on a provider name.

The QA harness does exactly this with stub adapters (`qa-ai-provider.mjs`, checks 3a–3j) and confirms
that unregistering restores the shipped state.

---

## 11. Testing

`node qa-ai-provider.mjs` — 54 checks, everything green:

| Group | Covers |
| --- | --- |
| 1 · local engine | answers still produced; footer names the engine; 6/6 stages; no fallback |
| 2 · citations | every card matches a record; excerpts verbatim; unsupported claim rejected; non-retrieved id rejected; correct claim accepted |
| 3 · replaceability | stub embedding + stub chat adapters registered/unregistered in-page; consent gate; unverified answer rejected then labelled; verified answer accepted; prompt contains only excerpts; usage records provider tokens; registry restored |
| 4/5 · transmission | whole-run network log: **0 external requests**, no personal data in any URL |
| 6 · capabilities | 8 rows, accurate statuses, no row claims a provider, all have reasons |
| 7 · semantic search | unavailable, reason names the missing model, index size 0, chunking deterministic |
| 8 · memories | count and byte content unchanged |
| 9 · no provider | Home, Memories, Timeline and Ask all work |
| S · screen | provider status, locked consent switch, capability toggle round-trip, extractive summary citations |

Regression: `qa-answer-engine` 57/57, `qa-ask` 69/69, plus every earlier suite — 0 console errors.

---

## 12. What is still missing (honestly)

- No provider, therefore **no model-written sentence anywhere in the app**.
- No embeddings, therefore **no semantic search**, no hybrid ranking, no dedupe-by-vector.
- Summaries are selections, not summaries in the human sense — they cannot connect two records.
- Intent understanding is rule-based: unusual phrasing falls back to retrieval-only answers.
- The orchestrator measures only the intent stage and the whole run; per-stage timings for the local
  engine would need instrumentation inside `LocalAnswerEngine`.
- Multi-turn context is still one turn deep.
- Cost estimation, rate limiting, and key storage are designed (interfaces exist) but unimplemented —
  they need a provider to be meaningful.
