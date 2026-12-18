# Claude / Anthropic integration handover (P30)

## What is implemented

- Claude is an optional chat writer for evidence already retrieved locally. It is not a library-search system.
- `src/services/ai/anthropic.ts` speaks only to the app's configured same-origin `/api` route. Browser code has no Anthropic API key and does not call `api.anthropic.com`.
- `proxy/anthropic-proxy.mjs` is a dependency-free Node proxy. It owns the secret, verifies model availability, allow-lists models, limits request body / messages / text / tokens, rate-limits requests, bounds upstream time, supports SSE, exposes `/health`, and redacts secrets from logs.
- `src/services/ai/orchestrator.ts` applies consent, sends only retrieved evidence permitted by the privacy settings, and checks generated citations and exact quotes against that same evidence. Unsupported or rejected answers fall back to local retrieval. A single repair attempt may correct a formatting/citation error; it does not bypass the validator.

## Local development

1. Supply the Anthropic key to the proxy process through `ANTHROPIC_API_KEY` using a local secret manager or a mode-600 file outside the repository. Do not put the key in source, `.env` files that may be committed, browser storage, Vite variables, APK assets, test output, or screenshots.
2. Start the proxy from the project root: `ANTHROPIC_API_KEY="$ANTHROPIC_API_KEY" PORT=8787 node proxy/anthropic-proxy.mjs`.
3. Start Vite as usual. Its `/api` development proxy targets `http://127.0.0.1:8787` by default; set `LMRU_PROXY_TARGET` only when the local proxy is elsewhere.
4. In the app, open AI Providers, verify the Claude connection, and deliberately enable **Use Claude AI**. Turning it on grants permission for relevant retrieved memory and document text to be processed externally. Turning it off clears those text permissions. Per-type permissions gate the actual excerpts.
5. Check `GET /health` on the proxy locally. Health output reports whether a key is configured, not the key itself.

## Deployment and mobile constraints

- The current development proxy is not a production deployment. Do not expose it publicly without TLS, client authentication, appropriate origin restrictions, monitoring and operational rate limits.
- The APK does **not** contain an Anthropic key or a deployed Anthropic backend. A phone cannot reach this workspace's loopback proxy. Claude therefore requires a separately deployed HTTPS proxy endpoint and a deliberate app configuration change before it can work in a distributed mobile build.
- Never use a client-side Anthropic key or proxy the user's records through a third-party service without their explicit consent.
- The live-QA developer key must be rotated before any shared/production use. The integration has no automatic credential rotation mechanism.

## Verification commands

From the project root:

```sh
npx tsc --noEmit
npx oxlint src proxy qa-anthropic-live.mjs
npm run build
node scripts/verify-native-contract.mjs
node qa-anthropic-live.mjs
```

The live suite requires a healthy proxy and a developer key available to the proxy. It exercises live model selection, empty completions, streaming, citation grounding, consent, excerpt minimization, injection handling, fallback, and backend recovery. It must not be run with production user data.

## Key files

- `proxy/anthropic-proxy.mjs` — local proxy boundary and upstream contract.
- `src/services/ai/anthropic.ts` — provider client and status.
- `src/services/ai/orchestrator.ts` — retrieval, consent filtering, generation and grounded fallback.
- `src/services/ai/privacy.ts` — consent and text permissions.
- `src/services/ai/notice.ts` — provider state copy.
- `src/screens/AiProviders.tsx`, `src/screens/Ask.tsx` — settings and answer UX.
- `qa-anthropic-live.mjs` — live acceptance checks.
- `docs/ANTHROPIC-INTEGRATION-AUDIT.md` — integration audit and risk notes.
- `docs/IMPLEMENTATION-REPORT-ANTHROPIC.md` — acceptance results and release artifact details.
