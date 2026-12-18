# Anthropic Claude integration — Phase 1 architecture audit (P30)

**Date:** 16 December 2026 · **Prompt:** 30 — *Real Anthropic Claude AI integration*
**Purpose:** what exists, what is reused, what must change — written before any code changed.

---

## 1. The contracts that already exist (reused, not replaced)

| # | File | What it gives us | Verdict |
| --- | --- | --- | --- |
| 1 | `src/services/interfaces.ts` | `ChatCompletionProvider` (`descriptor`, `available()`, `complete(request)`), `AIProvider`, `AiProviderRegistryService`, `AiPrivacyService` (`get/update/explain/canUseExternal`) | **reused as-is** — the Anthropic adapter implements `ChatCompletionProvider` |
| 2 | `src/types/index.ts` | `AiProviderDescriptor` (id, name, kind, features, processing, configured, transport, note), `AiChatRequest/Result/TokenUsage`, `AiPrivacySettings`, `OrchestrationInfo`, `GroundedClaim`, `ClaimValidation` | reused; two **optional** fields added (`OrchestrationInfo.model?`, `GroundedClaim.docKind?`); `AssistantReply.isLocal` widened `true` → `boolean` |
| 3 | `src/services/ai/providers.ts` | `AiProviderError` kinds (`unavailable·timeout·cancelled·transport·rejected·invalid-response`), `runWithPolicy` (timeout, bounded retries for retryable failures only, cancellation) | **reused** — the adapter throws these typed errors; auth failures are non-retryable |
| 4 | `src/services/ai/orchestrator.ts` | `EvidenceGroundedOrchestrator`: intent → **local retrieval** → evidence → provider → **citation validation** → final; `buildGroundedPrompt()`; silent-fallback ban | **reused and extended** (see §4) |
| 5 | `src/services/ai/grounding.ts` | `validateAnswer` / `extractClaims` / `validateClaims` — a claim is verified only when its quoted span is verbatim inside the cited record | **extended**, never weakened: `[doc:<id>]` and `[transcript:<id>]` markers added beside `[memory:<id>]` |
| 6 | `src/services/ai/registry.ts` | `AiProviderRegistry` (register/unregister/pick: `configured && available` wins), `LocalAiCapabilitiesService` (status computed from adapter + consent) | **reused as-is** |
| 7 | `src/services/ai/privacy.ts` | `externalProcessing` off by default, only enable-able when a **configured remote** provider exists; `canUseExternal()` gate | **reused**; copy changes only where it claims no key is ever stored |
| 8 | `src/services/local/storage.ts` | namespace (`lmru.local.` / `lmru.qa.`), vault sealing, `read/write` | reused to store the **non-secret** provider state |
| 9 | `src/screens/Ask.tsx` + `src/components/ask.tsx` | static `.ask-honesty` strip, "Local demo" badge, orchestration footer | **changed** to dynamic provider states (Phase 6) |
| 10 | `src/screens/AiProviders.tsx` | provider status card, privacy toggles (locked when no provider), usage, contract | **changed** to show the Claude section + live states |
| 11 | `android/` Capacitor shell | WebView loads the bundled web assets; no server URL; cleartext blocked | untouched; the app reaches the proxy over HTTPS only |

## 2. Audit of what must NOT be bypassed

- **Evidence pipeline**: `LocalAnswerEngine.ask()` always runs first; its `AnswerEvidence` is the *only* source the provider sees. The adapter never receives the memory store.
- **Citation validator**: a provider answer is shown only when `validateAnswer()` returns `grounded: true` (≥1 verified claim, 0 rejected). Otherwise the local answer is shown with a plain-language fallback line.
- **Consent**: `canUseExternal('complex-qa')` must be true — `externalProcessing` + provider configured + capability not disabled.
- **Vault**: nothing secret is stored client-side. The API key exists **only** in the proxy's server-side environment.

## 3. The infrastructure finding (Phase 2 gate)

- Arena's sandbox offers **no server-side secret store and no durable function host**. The live preview (`https://<port>-<sandboxId>.e2b.app`) is session-gated (403 without the browser session) and dies with the sandbox.
- The Supabase connector is enabled and the user's account has an empty project (`kpilrajxxkoyefgpudmi`), which *could* host the proxy as an Edge Function — but the prompt forbids Supabase unless explicitly requested, so it is **not** used. The user chose "another host" (URL to be provided later).
- Therefore the proxy is built **host-agnostic**: `proxy/anthropic-proxy.mjs` — a dependency-free Node server that reads `ANTHROPIC_API_KEY` from its own environment. It runs anywhere (VPS, container, any function host). Live tests run against an instance started inside this sandbox on `127.0.0.1:8787`, reached by the web app through the Vite same-origin `/api` proxy.
- The app's proxy base URL is a **non-secret setting** (`ai.proxyUrl`, default same-origin `/api`, or `VITE_AI_PROXY_URL` at build time). No key is ever requested, stored or shipped by the app.

## 4. What changes (planned before coding)

| Area | Change |
| --- | --- |
| `src/services/ai/anthropic.ts` (new) | `AnthropicChatProvider` implementing `ChatCompletionProvider`; non-secret state record `ai.anthropic` (`verified`, `at`, `models`, `lastError`); `AnthropicConnectionService` (`get/verify/setProxyUrl`) |
| `src/services/ai/orchestrator.ts` | `buildGroundedPrompt` adds documents (page + OCR flag), transcripts (time range), conflicts, and an untrusted-data fence; provider is consulted **only when evidence exists**; `reply.isLocal: false` when Claude wrote the answer; `orchestration.model` |
| `src/services/ai/grounding.ts` | `[doc:<id>]` and `[transcript:<id>]` markers validated against `evidence.documents` / `evidence.transcripts` (quote must still be verbatim) |
| `src/services/ai/index.ts` | register the adapter; `verify()` on boot only when consent is already on; expose `aiAnthropic` dev hook |
| `src/screens/Ask.tsx` + `src/components/ask.tsx` | dynamic `.ask-honesty` (4 states) and per-answer engine badge |
| `src/screens/AiProviders.tsx` | "Use Claude AI" card: consent toggle, provider/model names, connection status, last successful check, proxy URL field, Check connection button |
| `proxy/anthropic-proxy.mjs` (new) | `/health`, `/v1/chat`, `/v1/chat/stream`-capable (`stream:true` passthrough); model allow-list resolved from `GET /v1/models`; limits; rate limit; structured errors; no prompt logging; CORS |
| `vite.config.ts` | dev proxy `/api` → `http://127.0.0.1:8787` |
| `qa-anthropic-live.mjs` (new) | live API tests A–E (see report) |
| existing suites | only where copy changed honestly ("Local demo" badge → "Local only"/"Claude", the static notice line) |

## 5. Honest limits recorded at audit time

1. In the **APK**, there is no same-origin `/api`; until the proxy is deployed and its URL entered in AI settings (or baked via `VITE_AI_PROXY_URL`), the app honestly reports "Claude AI is not configured."
2. No streaming in the product UI: `ChatCompletionProvider.complete()` returns a whole answer; the proxy supports `stream: true` for a future streaming interface, and that path is tested at the HTTP level only.
3. No physical-device verification is claimed for this phase.
