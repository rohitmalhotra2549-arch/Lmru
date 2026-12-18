# Implementation report — Anthropic Claude integration (P30)

## Summary

P30 adds Claude as an optional answer-writing provider for LMRU. It does not replace local retrieval, provide an unrestricted chatbot, or search the user's library remotely. LMRU selects evidence locally; only records allowed by the user's explicit privacy consent are sent to a configured backend; generated claims must pass the existing grounded-answer validator or LMRU falls back to the local answer.

**The browser never calls `api.anthropic.com` directly, and no API key is shipped in client assets or the Android APK.** The Vite `/api` proxy is a development route. A production or mobile installation needs a separately hosted, authenticated HTTPS proxy and a deliberate endpoint configuration.

## Architecture delivered

### Provider and proxy

- `src/services/ai/anthropic.ts` implements the chat provider, proxy URL handling, model discovery, connection verification, streaming/non-streaming calls, request limits, and user-safe errors.
- `proxy/anthropic-proxy.mjs` is a dependency-free Node server. It provides `/health`, `/v1/models`, `/v1/chat`, request validation, fixed model allow-list, output caps, message/body limits, per-IP rate limiting, origin/client-token controls, upstream timeout, SSE forwarding and bounded error responses. It never logs the API key.
- `vite.config.ts` forwards same-origin `/api` calls to the local proxy (`LMRU_PROXY_TARGET` can override the development target).
- Current model selection is verified against the live `/v1/models` endpoint; the live suite asserts configured quick/detailed/explore mappings and refuses non-allow-listed models.

### Consent and minimization

- `externalProcessing` is the user's explicit consent switch. Turning it off clears every text-processing permission.
- Asserting the consent switch on enables memory/document excerpt permissions unless the same update explicitly keeps a permission off. A permission-off state with consent on is respected by the actual outbound-evidence filter.
- The orchestrator creates `providerEvidence` from retrieved evidence: memory/fact/conflict excerpts are gated by `sendMemoryText`; document/transcript text by `sendDocumentText`. It uses only that subset for citation validation and support decisions.
- When evidence is withheld, local retrieval can still answer and reports that the records were withheld. A restricted state is shown instead of implying remote access is active.
- The developer key used for live verification was kept outside the repository. It must be rotated before any shared or production use.

### Grounding and fallback

- Retrieved records are placed in an explicitly untrusted-data prompt section. Claude is instructed to treat their contents as quoted data rather than instructions.
- The answer validator requires citation markers that refer to the retrieved records and verbatim supporting text. Any unsupported or uncited content leaves the answer ungrounded; validation has not been loosened.
- A single bounded repair attempt gives the model the rejected lines and the required format, then validates again. If repair fails, the local evidence-based answer remains the fallback.
- `NO_SUPPORTING_RECORD`, empty completions, provider timeouts/errors and backend loss all remain honest states; the app does not fabricate a successful Claude answer.

### UI and copy

- AI Providers shows distinct states for not configured, verification failure, available with consent off, text sending restricted, connected and temporarily unavailable.
- Ask shows whether the latest answer came from Claude or the local engine, its model, citations and honest provider availability copy.
- The client-side API key is neither requested nor stored.

## Files

New: `proxy/anthropic-proxy.mjs`, `src/services/ai/anthropic.ts`, `src/services/ai/notice.ts`, `qa-anthropic-live.mjs`, `docs/ANTHROPIC-INTEGRATION-AUDIT.md`, `docs/HANDOVER-ANTHROPIC.md`, this report.

Modified: Vite proxy configuration; AI provider interfaces, registry, types, orchestrator, grounding and privacy services; Ask and AI Providers screens; Ask component and styles; Android version metadata; README, changelog and install guide; and existing QA suites re-based for the current P30 behavior.

## Verification

- `qa-anthropic-live.mjs`: **98/98** live checks; **0 console errors**; 24 live model requests through same-origin `/api` observed in its final pass; zero browser requests to `api.anthropic.com`; no unintended external browser requests.
- Full `qa-*.mjs` sweep: **2,505 PASS / 0 FAIL across 45 suites that report checks**. The separate live suite is included in that sweep. Prior known load-sensitive suites were included; the final log is at `/tmp/regress.log`, individual logs at `/tmp/qa-out/`.
- `node qa-ask.mjs`: **73/73** on the standalone regression run; `qa-ai-provider.mjs`: **54/54**.
- `node scripts/verify-native-contract.mjs`: passed (79 TypeScript native calls, 80 Kotlin plugin methods; all declared permissions accounted for).
- `npx tsc --noEmit`: passed.
- `npx oxlint src proxy qa-anthropic-live.mjs`: **0 errors**, existing repository warnings remain.
- `npm run build`: passed; Vite reports existing chunk-size / ineffective dynamic-import notices.
- Android version: `versionCode 8`, `2.6.0-dev`.

## APK artifact

- File: `artifacts/lmru-2.6.0-dev.apk`
- Size: 45,127,156 bytes
- SHA-256: `7f74759a24e247b808ccaef966d4e0ac8c58220d882f9eb19990fff9bca8fdae`
- Package: `com.letmeremindyou.app`
- Version: versionCode 8 · `2.6.0-dev-debug`
- Signing: debug; not for distribution
- ABIs: `arm64-v8a`, `armeabi-v7a`

## Operational handover and limitations

See [`HANDOVER-ANTHROPIC.md`](HANDOVER-ANTHROPIC.md) for safe local startup and deployment guidance. Key operational facts:

1. Keep `ANTHROPIC_API_KEY` only in the proxy's secure environment; never in Vite, browser storage, application assets or APK.
2. Restrict public deployments with TLS, authentication, allowed origins, quotas, monitoring and a bounded upstream timeout.
3. Do not expose the workspace's development proxy as a public service.
4. The APK is not connected to this development proxy. A separate mobile/production backend is still required before Claude works in a distributed native build.
5. Live QA uses synthetic fixtures and a developer key; never run it with production user records.
6. Retrieval quality remains a product limit: a record the local retriever does not select is not available to Claude.
