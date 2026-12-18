# Changelog

## v2.6.0-dev — consent-gated Claude answers (P30)

Claude can now write answers from records LMRU has already retrieved. The model does not search the
library: local retrieval selects the records first; the app sends only permitted excerpts through a
same-origin `/api` route to the small Node proxy. The proxy owns the Anthropic key, enforces its model,
request-size and rate limits, and never places that key in the web app or APK.

### Added

- `src/services/ai/anthropic.ts` — remote chat provider with verification, model selection, bounded
  requests, streaming support, connection status and safe error states.
- `proxy/anthropic-proxy.mjs` — dependency-free Node proxy; explicit model allow-list; request,
  message-count, content-size and output-token caps; rate limiting; origin/client-token controls;
  upstream timeout; JSON errors; SSE normalization; health endpoint; key-free logs.
- `src/services/ai/notice.ts` and AI Providers/Ask UI — honest states for not configured, unverified,
  verified with consent off, verified but text-restricted, connected and temporarily unavailable.
- Grounded provider flow — retrieved records are quoted as untrusted data; citation markers and verbatim
  quotes are checked against the exact retrieved evidence. Unsupported, uncited or rejected content
  falls back to the local answer. One bounded repair attempt can correct a rejected format without
  weakening validation.
- Privacy gating — the Claude switch is explicit consent. Turning it on permits relevant memory and
  document excerpts; turning it off revokes text permissions. Per-type text permissions gate the
  actual records sent, and the UI states when excerpts remain on-device.
- `qa-anthropic-live.mjs` — live end-to-end checks for proxy validation, model selection, consent,
  excerpt minimization, citations/conflicts/injection, fallback, UI states, no direct browser-to-
  Anthropic traffic, and recovery after backend loss.

### Changed

- Privacy settings and orchestration now build and validate against `providerEvidence`, the exact
  subset allowed to leave the device. Withheld records are not used to validate a remote answer.
- Explicitly asserting consent on restores the text permissions unless that same update explicitly
  disables them; switching consent off clears them. This closes the already-on/permission-off edge.
- A response-generation repair round handles uncited headings or truncated citations while preserving
  strict evidence validation. Output budgets are 500 tokens for quick answers and 900 for detailed and
  explore answers.
- Proxy oversized-body handling drains the request and returns a valid JSON `413` rather than
  destroying the client socket. Upstream 400 details are bounded and surfaced without exposing keys.
- Android versionCode 7 → 8; versionName `2.6.0-dev`.

### Limitations

- The app never calls `api.anthropic.com` from the browser. The Vite `/api` route is for local
  development; the APK has no shipped Claude backend or embedded API key. A production/mobile deploy
  needs an authenticated HTTPS proxy endpoint configured for the app.
- The developer key used for live QA is outside the repository and must be rotated before any shared
  or production deployment. Do not put it in Vite variables, source, assets, logs or APKs.
- Only retrieved, permitted evidence can ground a reply. If retrieval misses a record, Claude cannot
  answer from it; local retrieval remains the product's source of evidence.

### Verification

Live Anthropic flow: **98/98**; whole QA sweep: **2,505 PASS / 0 FAIL across 45 suites with checks**;
TypeScript, production Vite build and native contract passed. Oxlint: 0 errors (existing warnings).

## v2.5.0-dev — no more demo data (P29, 16 December 2026)

The sample library is gone. LMRU no longer loads, offers, or could insert 28 invented records
(warranties, fake bills, fake due dates) that a new user read as their own life. A fresh install is
genuinely empty; every count, card, timeline event and Ask answer now comes from records the person
actually wrote — or it is an honest empty state. A boot-time cleanup also removes any provable demo
rows an older version left behind, without touching a row it cannot classify.

**Still true: removing demo data is not a feature.** AI retrieval is still local keyword matching; no
AI provider is connected; online sources are still "not connected". Nothing here makes the app
production-ready.

### Removed

- `src/services/local/seed.ts` (473 lines, the 28-row sample library) and
  `src/services/local/LocalDemoDataService.ts` (+ the `DemoDataService` interface and the registry
  entry).
- The "Explore with DEMO sample data" button on Home, the sample-data button on Memories, and the
  Settings "Sample data" load/clear section (replaced by a statement that no sample library exists).

### Added

- `src/services/data/provenance.ts` — one classification rule used by every screen, the cleanup and
  the suites: **demo** = `isDemo === true` or id `demo_…`; **ambiguous** = non-boolean flag (**kept**,
  reported for manual review); **user** = everything else, including rows with no flag. Exposes
  `inventoryData()`, `purgeDemoData({dryRun})`, `runBootCleanup()`, `lastCleanup()`.
- Boot cleanup on cold start and on resume-after-unlock: rewrites only the four arrays it owns
  (`memories`, `reminders`, `tasks`, `notifications`) through the storage layer; never clears storage,
  never deletes IndexedDB, never destroys vault keys; idempotent; records what it did in
  `data.hygiene` (shown on Data & recovery: "No sample records are stored. This build has no demo
  library, and nothing is added at start-up.").
- Honest empty states on Memories, Ask AI, Timeline, Reminders, Gallery, Contacts, Documents and
  Intelligence; the Home Connected-sources tile counts only sources that really hold records.
- `qa-fixtures.mjs` — a suite-owned fixture corpus seeded into an isolated `lmru.qa.*` namespace only;
  `seedFixture()` throws outside `?qa=1`.
- `qa-clean-data.mjs` — 52 checks: inventory, dry run, boot purge, genuine + ambiguous preservation,
  restart persistence, empty-state accuracy, fixture isolation (production namespace stays empty),
  vault integrity.
- `docs/DEMO-DATA-AUDIT.md` (Phase-1 inventory) and `docs/IMPLEMENTATION-REPORT-DEMO-REMOVAL.md`.

### Changed

- `src/services/local/storage.ts`: one namespace switch — `lmru.local.` in production, `lmru.qa.` when
  the URL carries `?qa=1`; every write goes through it (including places that had hard-coded the
  prefix). The one deliberate production key is `lmru.local.onboarding.done` (a flag).
- `src/services/sources/privacy.ts`: the Sources "Delete everything" wipe now goes through
  `ownedKeys()`/`remove()` instead of a hard-coded prefix (it deleted nothing under the QA namespace —
  caught by `qa-sources.mjs`).
- QA suites re-based onto `qa-fixtures.mjs`: `qa-memories`, `qa-home`, `qa-functional`, `qa-flow`,
  `qa-ask`, `qa-refine`, `qa-encryption`, `qa-security-migration`, `qa-sources`.
- Android: versionCode 6 → 7, `2.5.0-dev`.

### Tests

51 suites · **2,353 assertions · 0 failures**; `tsc` clean, `oxlint` 0 errors, `vite build` ok,
native contract intact (80 methods). `qa-clean-data.mjs` 52/52.

## v2.4.0-dev — the phone gallery reaches the app (P28, 15 December 2026)

The #27 gallery engine is now in the app instead of only behind a QA facade. A **Phone gallery** screen
carries the access ladder, MediaStore's own photo count, a discovery run the user starts, pauses, resumes
or cancels, and a separate list of the photos they picked. **Import from phone** is reachable from Add a
memory, from the Ask AI paperclip and from Profile. `Browse library` still opens LMRU's own library.

**Still true: LMRU cannot see inside a photograph in this build.** No OCR, no classification, no
embeddings, no visual search, no background scanning, no upload.

### Added

- `src/screens/Gallery.tsx` (529 lines) — counts, scan progress, pause/resume/cancel, last-scan status,
  permission status, and a "What is not happening" card. **A count the phone did not give is rendered as
  `—` with the reason, never as `0` and never as an estimate.**
- `src/services/gallery/ui.ts` — one readout over the existing permission ladder, bridge and scanner;
  no second gallery engine and no new Kotlin.
- `src/services/gallery/imports.ts` — the picked-photo ledger: URI, name, type, size, timestamp,
  `bytesStored: false`. Sealed with the existing vault, deduped by URI, capped at 500 rows.
- `qa-gallery-ui.mjs` — 54 checks, including the picker driven end to end.

### Changed

- Add a memory: "Import from phone" is the first row (7 → 8 entries).
- Ask AI paperclip: the sheet gains "Import from phone" (3 → 4 rows).
- Profile: "Phone gallery" row.
- `navigate()` now also sets the active tab when the destination is one of the five tabs, so Browse
  library no longer opens Memories while the nav highlights Ask.
- versionCode 6, `2.4.0-dev`.

### Verified

- Full regression on a fresh dev server: **50 suites, 2,292 assertions, 0 failures**, every suite exit 0.
- `tsc --noEmit` clean · `oxlint src` 75 warnings / 0 errors · contract ✓ (80 methods, no new permissions).
- APK `artifacts/lmru-2.4.0-dev.apk` — 45,121,574 B, SHA-256
  `92c4f664eb4b22b71ae4e6a2e42d3af248f1ba79c8c699823ee102af313cc26f`.
- **Not verified on hardware.** No device or ADB here; the seven device steps stay open in
  `docs/DEVICE-TEST-CHECKLIST.md`.

---

## v2.3.1-dev — the gallery discovery engine (P27, 15 December 2026)

LMRU can now read the photo library it is permitted to read: paginated MediaStore discovery, a resumable
encrypted index, bounded byte access and downsampled thumbnails. **It still cannot see inside a
photograph** — no OCR, no classification, no embeddings, no visual search — and nothing scans in the
background. That is the honest boundary of this phase.

### Added — `GalleryBridge.kt` (native, 7 methods)

`galleryCapability`, `galleryPermissionState`, `galleryCount`, `galleryQueryPage`, `galleryGetItem`,
`galleryOpenThumbnail`, `galleryReadBytes`. Platform methods **73 → 80**.

- Only `MediaStore.Images` is queried; the deprecated `DATA` path is never touched and the contract script
  fails the build if it appears.
- Every method calls `requireAccess()` first: no query happens before the permission, and a failure is
  `permission-required`, not an empty list.
- Reads are capped at 12 MB and refuse with `too-large` — never truncated and called a success.
- Thumbnails are decoded with `inJustDecodeBounds` + `inSampleSize` and compressed to a base64 JPEG; no
  file is ever written and no full-resolution bitmap is decoded for a 320 px preview.

### Added — the scanner (`src/services/gallery/`)

- **Keyset pagination** on `(dateAdded, id)`: a photo added mid-scan cannot shift the window. Offset
  pagination was not used anywhere.
- **Resume** from the stored cursor after pause, cancel, revocation, vault lock or restart; a bounded scan
  reports `partial`, never `complete`.
- Gates in order: vault locked → paused → no permission → cancelled. One page in memory, one sealed write
  per page.
- **Dedupe**: index keyed by media id, SHA-256 fingerprint when the whole file was read, and
  `duplicateOf` when the same pixels appear under two ids. An unfingerprinted file is labelled
  `fingerprintKind: 'unavailable'` — a partial hash is never called SHA-256.
- **Reconciliation** distinguishes `deleted`, `revoked` and `inaccessible`, and deletes nothing: revoking
  permission is not the same event as deleting a photo.

### Added — tests (5 suites, 173 checks, all passing)

`qa-gallery-bridge` (55) · `qa-gallery-pagination` (23) · `qa-gallery-scanner` (38) ·
`qa-gallery-dedupe` (34) · `qa-gallery-privacy` (23). They caught three real defects: an API 33 permission
report being honoured as partial access, a fake provider that skipped its own permission check, and a
"deleted" item that the fake still served.

### Changed

- Device verification gains a **`gallery` phase** (catalogue 58 → 61 tests): the permission dialog, the
  Android 14 "Select photos" subset, and "revoking access breaks nothing". All three are runnable on a
  phone today, without waiting for the gallery screen.
- Build: versionCode 5, `2.3.1-dev`, 45,109,116 B, SHA-256
  `12f0402dfee7cf34588a0af0ffb30dd56fd34b7ae1b67977d169c1ddab813c8c`.

### Verified

- Full regression, fresh dev server: **49 suites, 49 exit code 0, 2,173 assertions, 0 failures**.
- `tsc --noEmit` clean · oxlint 75 warnings / 0 errors · `verify-native-contract.mjs` ✓ (80 methods).
- **Not verified on hardware.** No device or ADB here; every on-device claim stays open in
  `docs/DEVICE-TEST-CHECKLIST.md`.

---

## v2.3.0-dev — gallery discovery, in progress (P26, 15 December 2026)

Phase 1 (audit) and Phase 2 (the access ladder) of the gallery work. **No gallery scanning ships in this
build** — it is a development artefact so the permission behaviour can be tested on a real phone.

### Added — `docs/GALLERY-INTELLIGENCE-AUDIT.md`

A 20-area capability audit with `file:line` evidence: media access is picker-only today (`MediaBridge.kt`,
max 10 items), OCR is real and bundled (`OcrBridge`, ML Kit Latin, no confidence score — so none is ever
stored), storage is already vault-sealed (`local/storage.ts:46`, `documents/idb.ts:47`), the Ask pipeline
is real and already folds documents into its corpus (`LocalAnswerEngine.ts:476`), there is **no** visual
model of any kind, and the "Local keyword demo" on Home comes from a legacy stub
(`local/LocalSearchService.ts:5`) that was never rewired to `services.assistant`.

### Added — the gallery access ladder (`src/services/gallery/permissions.ts`)

Six levels — `full`, `partial`, `picker`, `denied`, `permanently-denied`, `unavailable` — computed by a
pure function so every combination a phone could report is testable in a browser. `canScanGallery` is true
only for a real grant; Android 12 and below is `picker` **by policy**, because reading other apps' photos
there needs `READ_EXTERNAL_STORAGE`, which this manifest deliberately omits and the contract script
rejects. Two options, each explaining exactly what it allows and what it does not.

### Changed — Android

- **New permission: `READ_MEDIA_VISUAL_USER_SELECTED`** (API 34+). Without it a "Select photos" grant is
  temporary and the app cannot tell a subset from a refusal.
- `PermissionBridge` now reports `partial` for `READ_MEDIA_IMAGES` when only the subset grant exists, and
  has a spec for the subset permission (min 34).
- Plugin alias `mediaImagesSelected` added; contract script: 8 aliases, **10 manifest permissions, all
  accounted for**.

### Tests

`qa-gallery-permissions.mjs` — **48 checks, 48 pass**. It caught one real defect: a `partial` report on
API 33 was being honoured as partial access, on a version where partial access does not exist; the ladder
now requires API 34+ and falls through to the picker otherwise.

Gates: `tsc` clean · `oxlint` 75 warnings / 0 errors · `gradlew assembleDebug` BUILD SUCCESSFUL ·
APK `artifacts/lmru-2.3.1-dev.apk`, 45,109,116 B, SHA-256
`12f0402dfee7cf34588a0af0ffb30dd56fd34b7ae1b67977d169c1ddab813c8c`, versionCode 4.

---

## v2.2 P25 — a build you can install, and an app that records its own device evidence (15 December 2026)

The phase where "it compiles" stopped being the end of the sentence. A debug APK is produced from the
current tree, audited against the native contract, and handed over with instructions a non-developer can
follow — and the app itself now carries a 58-test verification screen so that the next round of claims
can be made by a person holding a phone instead of by me guessing.

**What this phase did not do:** run anything on a physical device. No phone and no emulator were
available. Class A evidence is 0, class B is 0, and every document from this phase says so in its first
paragraph rather than in a footnote.

### Added — on-device verification (`src/services/deviceVerify/`)

- `catalog.ts` — **58 tests across 8 phases** (vault, documents, audio, people, reminders, lifecycle,
  privacy, product): 9 automatic, 49 human, 3+ destructive. Each carries steps, an expected result and a
  severity, so "correct" is defined before the test starts.
- `runner.ts` — automatic probes call the **real** APIs (`biometricStatus`, `vaultStatus`, native status,
  audio capability, permission state, worker registration) and stamp the environment into every result.
  In a browser those probes return **Unsupported**, never Passed. `runOne()` refuses manual tests,
  `recordManualResult()` refuses automatic ones, manual verdicts are stamped `source:'user'`, and
  destructive passes force the note "…with a backup taken first."
- `buildReport()` emits an allowlist of fields only; record text, contact details, transcripts,
  passphrases and keys cannot reach the export. The `statement` field changes with the environment — in a
  browser it reads *"Generated in a browser. No result in this file is physical-device evidence."*
- `DeviceVerify.tsx` — the screen (Profile → Device verification): environment banner, counts, phase
  groups, per-row Run, detail sheet, manual verdicts, backup gate, withheld-list card, copy/save report.
- `qa-device-verify.mjs` — 49 checks that attack the harness itself: no default passes, runner refusals,
  honest browser degradation, redaction canaries (`CANARY-MEMORY-TEXT-7f3a`, `canary@example.com`,
  `canary-passphrase-never-exported`), persistence across reload and a real lock/unlock.

### Added — build and audit

- `artifacts/lmru-2.2.0-debug.apk` — 45,108,905 B, SHA-256
  `2875219cf096b17dd24d82a2b3c37c0f3bda3e0897611da836cc7ed63ec06440`, versionCode 3 / `2.2.0-debug`,
  debug-signed, minSdk 23, targetSdk 35, `native-code: arm64-v8a, armeabi-v7a`, production Capacitor
  config inside (no `server.url`).

### Changed — a phone-sized APK (and a corrected permission count)

- The first build of this phase was universal: 89,794,387 B, of which about 43 MB was x86 and x86_64
  copies of `libmlkit_google_ocr_pipeline.so` and `libvosk.so` — libraries for desktop emulators that no
  phone ever loads. `ndk { abiFilters 'arm64-v8a', 'armeabi-v7a' }` was added to `android/app/build.gradle`;
  no app code, asset or behaviour changed (the JS bundle is byte-identical: `index-DgpstaZg.js`,
  1,015,480 B), and the APK is now **45,108,905 B**. The build no longer runs on an x86 emulator.
- The report previously said the packaged manifest "requests exactly nine permissions". Nine is what the
  **app's own** `AndroidManifest.xml` declares; the **packaged** APK carries **15**, the other six merged
  in from libraries (`USE_BIOMETRIC`, `USE_FINGERPRINT`, `WAKE_LOCK`, `FOREGROUND_SERVICE`,
  `ACCESS_NETWORK_STATE`, `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`). `aapt2 dump badging` is the number
  that counts, and the documents now quote it.
- `docs/ANDROID-BUILD-AUDIT.md` — 72 TypeScript call sites ↔ 73 Kotlin `@PluginMethod`s, 20 bridge
  modules, 9 manifest permissions, the three `exported="false"` receivers, the Keystore path, the
  biometric ladder, and findings A1–A7 (including the correction that `BootReceiver` *does* handle
  `TIMEZONE_CHANGED`, and that the Vosk speech model is **not** bundled).

### Added — documents a tester can use

`docs/INSTALL-AND-FIRST-RUN.md` · `docs/DEVICE-TEST-CHECKLIST.md` (30 groups, ★ priorities, disposable
sample data) · `docs/DEVICE-VERIFICATION-STATUS.md` (A–F, 0/0/10/8/40) ·
`docs/IMPLEMENTATION-REPORT-ANDROID-DEVICE.md` (15 acceptance points).

### Gates

`tsc` clean · `oxlint` 75 warnings, 0 errors · `vite build` → `index-DgpstaZg.js` (1,015,480 B) +
`index-Dl3DWik5.css` (154,054 B) · `cap sync` + `gradlew assembleDebug` successful · native contract ✓ ·
`qa-device-verify.mjs` 49/49.

---

## v2.2 — Proactive Personal AI Assistant: daily intelligence, commitment detection, smart reminders and life management (13 December 2026)

The phase where LMRU stopped waiting to be asked. It now reads the notes you already saved, notices
the sentences that read like commitments, resolves the dates inside them, and offers each one as a
**suggestion** — never as a task. It builds a daily briefing from real records, raises alerts in
language that does not accuse you of anything, and answers "what should I do today?" from the
library instead of from a model. Everything it knows is a sentence you wrote, quoted back with its
source; when it has nothing to say it says so and shows an empty screen.

Nine defects were found by the new suites before this entry was written and fixed: "end of month"
resolved six days early instead of to the last day; "I promised Rahul the revised proposal" was
classified as nothing at all because the sentence had no action verb; "the invoice is due on 20
March" was invisible for the same reason; "I should visit Mumbai someday" fell through every branch
instead of being labelled an intention; "I sent the contract yesterday" was not recognised as
already done; "Waiting on Priya…" was parsed as a *blocked* project line rather than a follow-up; a
person's dossier borrowed a sentence that named somebody else because both appeared in one note;
deleting a detection brought it straight back on the next scan; and a suggestion sheet read
"Kind: Task" for a sentence that had asked for a reminder.

### Added — commitment detection (`src/services/proactive/detect.ts`)

- Six classes, because "commitment" is not one thing: `explicit-reminder`, `explicit-task`,
  `inferred-commitment`, `possible-commitment`, `general-intention`, `completed-commitment`.
- **Only `explicit-reminder` is auto-approvable.** `general-intention` and `completed-commitment` are
  never schedulable and `approve()` returns `{ ok: false, reason }` explaining why.
- Every detection stores the **exact excerpt**, the memory or document it came from, the person and
  project the sentence names, the resolved date, the rule that fired, and a confidence that is
  capped at 0.95 because it is a pattern and not a statement. A candidate whose excerpt is not a
  literal substring of the record is discarded.
- A hedge caps the class at `possible-commitment`; a question is never a commitment; someone else's
  obligation ("She said she would…") is not yours; "Remind him to call" is a message, not a task.
- People are named **only** from the preposition or speech verb in front of a capitalised name
  ("promised Rahul", "waiting on Priya"). No entity is created, and two people are never merged.

### Added — natural-language dates (`when.ts`)

- `tomorrow`, `next Monday`, `this weekend`, `in three days`, `two weeks from today`, `end of month`,
  `before Friday`, `by 20 March`, and the plain forms the reminder parser already handled.
- The **original expression and the resolved date are kept separately**, and relative phrases resolve
  against the record's own timestamp, not "now". Ambiguous phrasing is returned as `ambiguous` with
  `needsConfirmation`; a year is only inferred forward, and that is flagged. A phrase that resolves to
  nothing is `unresolved` — an undated intention is never given a date it does not have.

### Added — approvals that cannot double-create (`proactive/index.ts`)

- `approve(id)` turns one suggestion into **one** task or reminder, with `memoryId`, `sourceLabel` and
  `evidenceExcerpt` attached, and refuses a second time by returning the existing record
  (`alreadyExisted: true`). Tasks arrive as `pending`, never `completed`.
- Dismissing keeps the decision across rescans; deleting records a **tombstone** so the same sentence
  cannot reappear on the next pass.

### Added — daily briefing, alerts, dossiers (`briefing.ts`, `alerts.ts`, `dossier.ts`)

- Briefing: **Today / Remember / Recently**, every row carrying its evidence and a ref to the record
  it came from, with `suggested` vs `confirmed` vs `noted` distinguished. An empty briefing is a
  correct briefing: `emptyReason` tells "nothing saved yet" apart from "a quiet day".
- Alerts: eight kinds with language that says **"This may need your attention"** and never "you
  forgot". Per-kind cooldowns (12 h → 7 days), a hard cap of three notifications per alert, snooze,
  dismiss, mute-a-kind, and lock-screen text that reveals nothing by default.
- Dossiers: one consolidated, evidence-backed view per person or project — confirmed, in progress,
  pending, planned, follow-ups — where a sentence belongs to a subject only if **it names them**.
  Completion is only ever *proposed* from a later note, never applied.

### Added — the assistant screen (`src/screens/Proactive.tsx`) and its home card

- A briefing you can scan, suggestions with Approve / Dismiss, alerts with Snooze / Dismiss / Mute /
  "would it notify?", people and projects, your own past decisions, and controls that fit on one
  sheet. **No sixth tab**: Home card → assistant screen, plus a Profile row.
- Ask AI now answers work-state questions from the library: "What should I do today?", "What am I
  waiting for from Priya?", "Which tasks are overdue?", "Did I finish everything from yesterday's
  meeting?", "Show me all commitments I made this week" — evidence first, suggested vs confirmed
  always distinguished, and **"Remind me about the invoice tomorrow at 10am" only claims success
  after the record exists**.

### Privacy

- Proactive data lives behind the v2.0 vault (`proactive.settings|detections|alerts|tombstones|scan`).
- **Locking the vault makes every proactive read return nothing**; the reminder briefing alarm is the
  only thing that survives the app closing, and its notification is generic.
- Pre-scheduled local alarms only: `jobs` runs no JavaScript, so there is no background scan of
  decrypted data — a limit this release states rather than hides. In a browser nothing is armed and
  the screen says so.
- A deleted memory invalidates its detections, alerts and briefing lines through the existing memory
  lifecycle hook. Scanning, briefing and alerting make **zero network requests** (asserted in the
  suite by intercepting every one).

### Testing

- Three new suites: `qa-proactive.mjs` (117 checks), `qa-proactive-privacy.mjs` (41),
  `qa-shots-proactive.mjs` (12, at 360×800 and 1280×900). Full sweep: **42 suites, 0 failures.**

## v2.1 — Advanced AI Memory Engine: semantic search, multi-memory reasoning, memory that remembers the conversation (13 December 2026)

The phase where Ask AI stopped answering one question at a time. Retrieval now runs across every
source on the device, the answers add figures up from the records that actually contain them and
show their working, and the conversation keeps track of what it is talking about — without a model,
without a network, and without a single number that was not in a record first.

Seven product defects were found by the new suites and fixed before this entry was written: an
approved document and the memory it created were indexed twice, so every figure in it was counted
twice; the new reasoner pre-empted the document pipeline and answered "how much was the electricity
bill?" with a number scraped from a scanned layout instead of the quoted page; a "fee" was counted
as *both* money spent and a price; a long answer scrolled itself off the top of a 360 px screen
while its citations stayed visible; the Ask heading rule targeted `h1` while the markup renders
`h2`; the six-tab Intelligence strip wrapped a label instead of scrolling; and the mode hint was
truncated to "…strongest evid…".

### Added — real local semantic search (`src/services/memory/semantic.ts`)

- TF-IDF over the user's own records followed by truncated SVD — a **latent-semantic index built on
  this device**, no random vectors, no network, no model file. Reported as `lmru-lsa` v1 with its
  training time; when the corpus is too small to learn anything it reports **unavailable** and
  keyword search answers alone.
- Cosine similarity **scaled by query coverage**, because one incidental shared word must never
  score 1.00 for an unrelated question.
- `sync()` is genuinely incremental: `built | updated | unchanged | rebuilt`, with a fingerprint
  fast path, a size gate on the rare-term filter, and drift measured on term occurrences with a
  corpus-size gate.
- The index is sealed as `lmru.local.embeddings.semantic` under the P22 vault, dropped from memory
  on lock, re-sealed on key rotation, and purged when a memory is deleted.

### Added — multi-memory reasoning (`reasoning.ts`, `amounts.ts`, `hybrid.ts`, `corrections.ts`)

- Question shapes it will answer: spend total, single amount lookup, comparison, pending tasks,
  sequence — each retrieved first, computed second, with `used[]`, `conflicts[]`, `unknowns[]` and a
  coverage-based confidence.
- Separate rules for payments and prices; mixed currencies refused with each currency listed; a
  record that states two figures keeps both in the answer text; "why/how" questions without
  support are refused; a pronoun with no history behind it is refused rather than invented.
- **A "fee" is now ambiguous by design**: it is counted in neither total and named in the answer,
  because the same words describe a fee quoted and a fee already paid.
- User corrections (`memory.corrections`) are decisions, not edits: a corrected amount is used and
  labelled "your correction", and a project/person correction can bring a record into a subject's
  scope even when the name never appears in its text.

### Added — conversation memory and summaries (`thread.ts`, `summaries.ts`, `aliases.ts`)

- Per-conversation `{active, stack, turns}`: pronouns resolve, topics switch and switch back, a
  fresh subject is answered on its own terms, and the vault lock clears the thread.
- Extractive summaries per person/project/topic with citations, `sourceCount`, `strength: derived`
  and `updatedAt`, refreshed when records change and shrunk when a quoted record is deleted.
- Alias suggestions only when every word of one name appears in another (honorifics understood),
  each with a reason and a confidence — never on spelling alone, never applied automatically.

### Added — evidence and privacy surface

- `ReasoningPanel` and `SourceCard` inside the answer bubble: which records were used, what each
  contributed, the match strength, and the warnings.
- A **Memory engine** tab in Intelligence: records learned, vocabulary, dimensions, model id and
  training time, and the summaries with their citations.
- Capability registry derives `semantic-search` from the engine's real state (`local` /
  `unavailable`) and says "Keyword search still works" when it is not available.

### Changed

- A document that created a memory is no longer a second corpus record; the memory carries the
  document as its evidence reference. Questions that name a document are answered *from the page* by
  the document pipeline instead of by the reasoner.
- Ask AI: heading size fixed at every width, post-answer scroll lands on the answer rather than past
  it, mode hint wraps to two lines, the Intelligence tab strip scrolls, and a scroll-clipped
  suggestion chip fades at the edge.

### Verification

- `tsc` clean · `oxlint` 0 errors (114 warnings, 263 files) · `vite build` clean
  (`index-BLVOibfg.js` 919,485 B, `index-DKFStDQ6.css` 142,950 B).
- **33 suites, 1,769 checks, 0 failures**, 0 console errors — including three new suites:
  `qa-semantic.mjs` 26/26, `qa-reasoning.mjs` 28/28, `qa-memory-engine.mjs` 35/35.
- 13 screenshots at 360 px and 1280 px in `/home/user/qa/memory-engine-review/`.
- Full acceptance report: `docs/IMPLEMENTATION-REPORT-MEMORY-ENGINE.md`.
- Not claimed: no neural embedding model, no language model, no provider connected, no physical
  device, no production readiness.

## v2.0 — Secure local memory: encryption, lock, backup and restore (13 December 2026)

The phase where "local-first" stopped meaning "readable by anyone with the phone".
Every record is now ciphertext at rest, the app can be locked in a way that removes the key
from the process, and a backup can be restored on a *different* device with nothing but its
password. No cloud, no upload, no new dependency.

Three defects were found by the new tests and fixed before this entry was written: a backup
whose payload used compact keys (`{s,c,v}`) but was read back as `{source,category,value}` —
so a restored file produced records with no category and no value; a migration ledger that
trusted its own bookkeeping over the disk and skipped a key whose plaintext had reappeared;
and a rotation that could drop the old key while records still named it.

### Added — crypto core (`src/services/security/crypto.ts`)

- **AES-256-GCM** with a 96-bit random nonce per seal, a 128-bit tag, and AAD that binds each
  ciphertext to its record (`local:<key>`, `idb:<store>:<id>`, `backup:<hash>|<chunk>`,
  `wrap:<kid>`). Moving a ciphertext to another record fails its tag instead of decrypting.
- **Versioned envelope** `{ v: 1, alg: 'A256GCM', kid, iv, ct }`; a newer `v` is refused as
  `bad-envelope` rather than guessed at.
- Typed failures (`VaultCryptoError` with `auth-failed`, `bad-envelope`, `missing-key`,
  `unsupported`) so callers can tell "wrong key" from "damaged record" from "not supported".
- PBKDF2-SHA256 at 600 000 iterations with a 16-byte salt. Argon2id was rejected on purpose:
  it would add a dependency in the key path, and a hand-written one would be worse.

### Added — key management and the vault (`keyring.ts`, `vault.ts`)

- **Two keys**: a data key (DDK) sealed by a wrapping key (KEK). The DDK is imported
  **non-extractable** — `crypto.subtle.exportKey('raw', …)` throws — so a script that uses it
  cannot exfiltrate it.
- **Key ids** (`k_YYYY-MM-DD_xxxxxxxx`) recorded in every envelope; the keyring keeps up to
  three retired generations so a record sealed before a rotation still opens.
- **Rotation in three verified steps**: generate → re-encrypt and compare every record →
  drop the old key only if nothing failed. Exposed as *Rotate encryption key* on the Security
  screen, with the count it re-encrypted.
- **Change passphrase** re-wraps the DDK; existing ciphertext is untouched and the old
  passphrase stops working immediately after.
- **Missing/invalidated keys** are reported (`invalidated`, `needs-key`) — never replaced with a
  new key, which would look like "your data vanished".
- Browser vaults are off until a passphrase vault is created; Android uses Keystore aliases
  `lmru.vault.kek.v1` (silent) and `lmru.vault.kek.auth.v1` (`setUserAuthenticationRequired`,
  zero validity, invalidated by biometric enrolment).

### Added — encrypted storage (`local/storage.ts`, `documents/idb.ts`)

- `localStorage` values are written through a plaintext cache and sealed in the same
  microtask, with `flushStorage()` / `writeManyDurable()` for durable writes; reads go
  through the cache and open sealed values with the active key.
- IndexedDB rows and blobs are stored as `{ id, __sealed }`; `meta` stays unsealed because it
  holds the keyring and the ledgers.
- A locked vault **refuses writes** (`write()` returns `false`) and **refuses plaintext reads**:
  a plaintext value planted in `localStorage` while the vault is locked is not served.
- Sealed values that cannot be opened while locked report `state: 'locked'` instead of
  `corrupt`, so a passphrase install no longer quarantines its own database on every cold start.
- `lmru.local.onboarding.done` is deliberately never sealed: it must be readable while locked
  and after the key is destroyed, or "delete everything" would replay onboarding and create a
  new demo account. It is listed with its reason in `RETAINED_SETTINGS`.

### Added — migration (`security/migrate.ts`)

- Inventory first, then per-unit migration: read, seal, **decrypt again and compare**, and only
  then overwrite. A unit that fails verification leaves the original untouched.
- A ledger in `meta` after every batch, so a killed process resumes instead of restarting or
  skipping; the ledger is cross-checked against the disk, so plaintext that reappears under an
  already-migrated key is encrypted again.
- Failures are reported per key with a reason (invalid JSON, quota, refused write) and nothing
  is deleted; a retry continues from where it stopped.
- `plaintextRemaining()` / `inventory()` drive the Security screen's "N records still unencrypted",
  which now excludes the intentionally-plaintext flag.

### Added — encrypted backup (`security/backup.ts`)

- File format `LMRUBK01` + versioned JSON header + AES-256-GCM chunks (64 KiB default), each
  bound to the header hash and its index. The header carries the format version, timestamp,
  schema version, KDF parameters, chunk count and a category manifest — and no record.
- Twelve categories (memories, tasks, reminders, notifications, conversations, knowledge graph,
  documents, audio, contacts, calendar, sources, settings), selectable individually.
- Password rules (≥ 10 characters) enforced before any work; progress per phase; cancel writes
  nothing; the file is a download, never written into app storage.
- Reading back: `inspectBackup`, `verifyFraming`, `decryptBackup` — all workable without the
  app's key, which is what makes cross-device restore possible.

### Added — restore (`security/restore.ts`)

- Modes `empty` (requires explicit confirmation) and `merge` (duplicate detection, newer local
  record wins, conflicts reported).
- Staged: pre-images sealed before the first live write, a journal at each phase, verification
  by reading staged rows back, automatic rollback on any failure, and a discoverable journal if
  the process was killed mid-commit.
- Preserves ids, relationships, tags, timestamps and provenance; rebuilds the search index,
  knowledge graph and document index from the restored records rather than importing them.

### Added — export and deletion (`security/deletion.ts`)

- Plain JSON export per category with the "this file is NOT encrypted" warning inside the file.
- `deleteCategory`, `clearConversations`, `deleteAllPersonalData({confirm, destroyKeys})`:
  scheduled work cancelled first, derived data and staging removed, records deleted, quarantine
  cleared, then an independent audit; the key is destroyed **last** and only if the audit is clean.
- Two retained settings with documented reasons; the onboarding flag is rewritten as plaintext
  when the key is destroyed.

### Added — app lock (`security/applock.ts`, `components/lock.tsx`)

- Real lock: the key is dropped, so a locked process cannot read or write. Triggers: manual,
  background (`visibilitychange`/`pagehide`), inactivity (5 s tick against the timeout), and a
  fresh authentication for export/restore/deletion.
- Lock screen with passphrase (browser) or biometric gate (Android); no PIN in `localStorage`,
  no bypass flag, no "remember for 30 days".
- Auto-lock listeners are installed on boot **and** after a lock-screen unlock — the second path
  was missing and meant an unlocked session had no timers.

### Added — Android (`VaultKeyBridge.kt`, `MainActivity.java`, gradle)

- `VaultKeyBridge` owns Keystore generation, wrapping, `BiometricPrompt` with a
  `CryptoObject`, invalidation reporting and `FLAG_SECURE`. `isInsideSecureHardware` is read
  from `KeyInfo` and never assumed.
- Eight new plugin methods on `LmruNativePlugin` (73 in total); `androidx.biometric:1.1.0`.
- `allowBackup="false"`, `usesCleartextTraffic="false"`, backup rules reviewed.

### Added — Security screen (`src/screens/Security.tsx`)

Encryption status with the algorithm and key protection, key generation and rotation count,
what is still plaintext, lock status and timeout, biometric availability, last backup, backup /
restore / rotate / export / delete actions, storage usage per category, migration status, an
audit line, and the limitations written out. Compiled-only rows say "implemented — not verified
on a device".

### Tests — seven new suites, 292 executed checks

| Suite | Result |
| --- | --- |
| `qa-encryption.mjs` | 60/60 |
| `qa-key-management.mjs` | 36/36 |
| `qa-biometric.mjs` | 34/34 |
| `qa-backup.mjs` | 39/39 |
| `qa-restore.mjs` | 46/46 |
| `qa-data-deletion.mjs` | 43/43 |
| `qa-security-migration.mjs` | 34/34 |

All thirty existing suites were re-run: **1,709 checks, 0 failures, 0 console errors, 0 external
requests** (see `docs/IMPLEMENTATION-REPORT-SECURITY.md` §13 for the per-suite table). Three suites
needed stale assertions repaired (`qa-sources` group count, `qa-release` encryption claim wording,
`qa-voice` mic-sheet labels) and `qa-calendar` needed a dev-server restart; the product behaviour
was correct in each case.

### Not verified on hardware

Android Keystore generation/wrapping, `BiometricPrompt` (cancel, lockout, device credential),
auth-bound key invalidation, and `FLAG_SECURE` are **compiled only** — there is no device or
emulator in this environment. The refusal path (no keystore → honest refusal) is tested.

## v1.9 — Contacts, Calendar & Android Background Intelligence (13 December 2026)

The phase where LMRU learns your week without touching it. Phone contacts and calendars
are read **read-only**, only for what you choose, and become memories only when you say
so. Reminders now reach you while the app is closed, via inexact alarms; WorkManager
carries the deferrable maintenance and never a reminder's moment.

### Added — the contacts layer (`src/services/people/`)

- **`types.ts`** — `ImportedContact` (name, every phone with digits, every email,
  provider update time, import time, exclusion flag, confirmed memory ids, provenance
  notes), `ContactLink` with typed evidence and a `proposed | confirmed | rejected`
  state, and an import result that counts new/updated/duplicates/unusable rows.
- **`repo.ts`** — the contact and link repository over IndexedDB (v3): `contacts`,
  `contactLinks`, `syncState`. Duplicate detection by provider id, then by normalised
  name **plus** an overlapping number or address; batch writes in one transaction;
  links pruned with their memory; `stats()` reporting how many are imported, excluded,
  proposed and confirmed.
- **`text.ts`** — digit normalisation (last 10), accent/case/punctuation folding, name
  tokens, initials, whole-word and digit matching. One place, so "Rahul", "rahul" and
  "RAHUL" compare equal while "Rahul Sharma" and "Rahul Verma" never do.
- **`link.ts`** — the linking engine. A full name, a phone number or an email is
  *strong* evidence; a first-name-only or non-adjacent-token mention is *medium* and is
  always a proposal. Auto-confirmation requires a strong, unambiguous single best
  candidate (≥ 20 points ahead of the runner-up). Rejections are permanent, decisions
  survive re-linking, and `resolveContactFromQuestion` returns `ambiguous` instead of
  choosing when two imported people share the name.
- **`index.ts`** — `LocalContactsService`: capability and permission on tap, a paged
  preview, `importSelected` (exactly what was ticked), `importAll({confirmAll:true})`
  which **refuses without the flag** and caps at 2,000, re-sync that updates rows in
  place, exclusion that removes links immediately, and deletion of LMRU's copies only.

### Added — the calendar layer (`src/services/calendar/`)

- **`types.ts`** — `StoredCalendar` (with `selected: false` by default), `StoredEvent`
  per *occurrence* with kind, status, zone, recurrence and proposal state,
  `CalendarSyncState`, and `EventProposal`.
- **`range.ts`** — window parsing in local time: today, tonight, tomorrow, the day after
  tomorrow, yesterday, "in N days", this/next week (Monday-based), **this weekend
  (reported ambiguous with a clarifying question)**, this/next month, month names with
  an optional year, ISO dates; `describeSlot` and `localZoneLabel` for wording.
- **`classify.ts`** — explainable classification (`meeting`, `appointment`, `deadline`,
  `birthday`, `important-date`, `project-event`, `event`) and `stateLabel`, which can
  say *scheduled*, *was scheduled — LMRU does not know whether it happened* and
  *cancelled in the calendar*, and can say nothing else.
- **`repo.ts`** — `calendars`, `calendarEvents`, `syncState` over IndexedDB v3, with
  deselection forgetting that calendar's mirror and removal recorded rather than
  deleted (so an approved memory keeps its provenance).
- **`index.ts`** — `LocalCalendarService`: calendar list with per-calendar opt-in,
  windowed sync (−30/+120 days, ≤ 800 occurrences, `truncated` reported), duplicate
  detection across calendars, proposals for six kinds only, `approveProposal` (one
  memory, `sourceId: 'calendar'`, body containing "was scheduled", idempotent),
  `rejectProposal`, and `answerQuestion` with window, hits, matched words, named people
  and the calendars used.

### Added — native Kotlin (five new files, four rewritten)

- **`bridges/ContactsBridge.kt`** — paged, read-only `ContactsContract` reads
  (`capability`, `count`, `page` with `afterId`, `limit` ≤ 200 and an optional query),
  aggregating every phone and email per contact. No write API exists.
- **`bridges/CalendarBridge.kt`** — `capability`, `calendarList`, `calendarInstances`
  over `CalendarContract.Instances` for a bounded window with an explicit calendar-id
  list (an empty list is a refusal), and `calendarReminders(eventId)`. Read-only.
- **`bridges/BackgroundTaskBridge.kt`** (rewritten) — route and dedupe key per alarm,
  `snooze`, `rescheduleAll`, a fired-ledger so an occurrence fires once, and `pending`
  in the capability report.
- **`bridges/NotificationBridge.kt`** (rewritten) — two channels (`lmru.reminders`,
  `lmru.maintenance`), generic-by-default text, Snooze/Done actions, `postMaintenance`,
  `takePendingRoute`/`rememberRoute`, and a capability that lists the channels.
- **`receivers/AlarmReceiver.kt`** (rewritten) — route extra, fired-ledger dedupe before
  posting, actions attached.
- **`receivers/NotificationActionReceiver.kt`** (new) — Snooze → `alarms.snooze(id, 10)`,
  Done → `alarms.cancel(id)`, both clearing the notification and recording the press in
  a ledger of alarm ids only.
- **`receivers/BootReceiver.kt`** (rewritten) — `BOOT_COMPLETED`, `MY_PACKAGE_REPLACED`,
  `TIME_SET` and `TIMEZONE_CHANGED` all call the same `rescheduleAll()` and enqueue one
  unique WorkManager re-arm; never starts the app, never re-fires a past occurrence.
- **`work/LmruWorker.kt`** + **`work/WorkBridge.kt`** (new) — three unique jobs
  (`schedule-rearm`, `missed-reminders`, `integrity-check`), battery-not-low defaults,
  exponential backoff (30 s, 3 attempts), a handled-marker ledger so a missed reminder
  is summarised once, and `status()` merging WorkManager state with the worker's own
  last result.
- **`LmruNativePlugin.kt`** — sixteen new `@PluginMethod`s wired and listed in `METHODS`
  (66 total); `postNotification` now takes `route`, `alarmId` and `actions`.

### Added — app layer

- **IndexedDOM schema v3** — seven additive stores (`contacts`, `contactLinks`,
  `calendars`, `calendarEvents`, `syncState`, `reminderSchedule`, `jobs`). Nothing is
  rewritten or dropped; v2 data is untouched by the upgrade.
- **`src/services/native/{contacts,calendar,work}.ts`** — validated bridges that report
  `unsupported` in a browser instead of passing an empty list off as data.
- **`src/services/reminders/scheduler.ts`** — one alarm per active reminder keyed
  `rem_<id>` with `dedupeKey = <id>@<dueAtIso>`, a persisted mirror with a truthful
  state per reminder, snooze that moves the same alarm, cancel on completion or delete,
  re-arm with an overdue count, and generic notification text.
- **`src/services/reminders/index.ts`** — `ScheduledReminderService`, a wrapper that
  keeps the existing screens unchanged: the record is written first, then the alarm.
- **`src/services/jobs/index.ts`** — the job ledger, enqueue/cancel/refresh, and
  `runOpenAppMaintenance()` which enqueues the re-arm and integrity jobs on app start
  and says "skipped" in a browser.
- **Screens** — `Contacts.tsx` (import by selection, import-all confirmation, search,
  preview, exclude, re-sync, delete, link review) and `Calendar.tsx` (per-calendar
  opt-in, sync, entries grouped by day with kind/state chips, proposals with the exact
  memory wording before approval, forget-the-mirror). `Sources.tsx` gained an
  "On this device" panel with real counts; `NativeStatus.tsx` gained five runtime rows;
  Ask renders `calendar` and `contact` citations, with a `scheduled` marker.
- **Ask AI** — calendar evidence and windows in `evidence.ts`, the calendar sentence in
  `LocalAnswerEngine`, and `calendarToChatSource` / `contactToChatSource` citations. A
  connected calendar is now treated as a real source, so an empty memory library no
  longer short-circuits the answer; an ambiguous window asks instead.

### Changed

- `NativeStatus`'s v1.4 row "Contacts & calendar reads — no code reads a contact or a
  calendar event yet" now reads *implemented, not device-tested*, because that sentence
  became false with this release.
- The composer no longer answers "nothing to search" when a calendar can answer.

### Verified

- `qa-contacts.mjs` **52/52**, `qa-calendar.mjs` **61/61**, `qa-background.mjs`
  **41/41**, `qa-reminders.mjs` **112/112** (16 new v1.9 checks) — all with 0 console
  errors, re-run after the final UI fix.
- Every earlier suite re-run unchanged: documents 82/82, intelligence 97/97,
  answer-engine 57/57, integration 82/82, release 65/65, native 40/40, audio 51/51,
  home 0 failures. Two stale expectations were corrected to the new intended behaviour
  (audio: database version 2 → 3; home: 5 source groups, not 4).
- Native contract holds: 64 TS calls, 65 Kotlin `@PluginMethod`s, 7 aliases (2 used),
  9 manifest permissions, 19 TS modules, 1 plugin.
- `tsc` clean, `oxlint` 198 files → **0 errors**, 70 warnings (pre-existing stylistic),
  `vite build` success (JS 804,240 B / 242,494 B gzip, CSS 135,115 B / 22,704 B gzip),
  `cap sync` success, `:app:assembleDebug` **BUILD SUCCESSFUL**.
- Debug APK `app-debug.apk` — 96,458,582 bytes, 609 entries, SHA-256
  `d67cc1159ef73953ad8c50ce26ba02f799af2c68b2bb6f254841e669262ce884` (+4,486,335 B on
  v1.8, almost all of it `work-runtime`). Never installed on a device.

### Fixed

- The Contacts and Calendar tab strips rendered as concatenated text (`ImportImportedLinks`)
  because both screens used a `.segmented` class that no stylesheet defines. Behavioural
  tests could not catch it: they query `role="tab"` and the accessible name. Both screens
  now use the existing `.src-tabs` / `.src-tab` strip and the standard `.screen-body`
  gutter. Found by reading a screenshot, not a test — 52/52 and 61/61 were green before
  and after.

### Not verified

- **No physical device.** Contacts and calendar reads, permission dialogs, revocation,
  alarm delivery, Doze, reboot recovery and notification actions are compile-only. The
  checklist in `docs/ANDROID-TESTING-CHECKLIST.md` (v1.9 section) lists the 35 steps that
  would prove them.

## v1.8 — Audio Intelligence, On-Device Transcription & Voice Memory Engine (13 December 2026)

The phase where recordings become searchable. Audio is imported (SAF or a file
input) or recorded with a visible panel, decoded to 16 kHz mono PCM on the device,
transcribed by **Vosk** with a model the user installs deliberately, reviewed part by
part, and turned into memories only when approved. Ask AI can then answer *who said
what, when* — with a timestamp that reopens the recording. No cloud, no API key, no
invented words.

### Added — the audio service (`src/services/audio/`)

- **`wav.ts`** — a WAV parser and PCM converter written here: RIFF chunk walking,
  8/16/24/32-bit integer and 32-bit float samples, mono down-mix, resampling to
  16 kHz, with a sample-level duration that is measured rather than guessed.
- **`repo.ts`** — the audio repository over the existing `lmru-documents` database
  (**v2**): stores `audio`, `transcripts`, `segments`, `audioJobs`, `audioBlobs`.
  Transactional writes, `storage()` reporting strategy/counts/quota, `saveAudioChecked`
  so an import that could not be stored is reported instead of pretended, and a
  stated memory-only fallback when IndexedDB is unavailable.
- **`engine.ts`** — one engine interface. `native` is Vosk behind
  `transcribePcmChunk`; `test-double` exists only for the QA suite and is labelled
  "TEST DOUBLE — no speech model was used" on every surface. When neither can run,
  the reason is returned, never a transcript.
- **`pipeline.ts`** — a fixed 30-second chunk plan stored with the job, so a resumed
  job does the same work at the same byte offsets. Persisted progress, restart
  recovery (a job found running becomes *paused* with a sentence explaining why),
  pause, resume, cancel (persisted as `cancelled`, parts kept, job released), retry
  of only the failed parts, and reprocessing that replaces rather than appends.
- **`extract.ts`** — rule-based proposals for people, meetings, projects, decisions,
  commitments, tasks, reminders, dates and phone numbers, each with the exact quote,
  the timestamp range, the rule that fired, and a review flag when the name or date
  is ambiguous.
- **`askBridge.ts`** — `searchTranscripts`, `composeTranscriptAnswer`,
  `transcriptSearchNotice`: the same functions the answer engine calls.

### Added — native (`AudioDecodeBridge.kt`, `TranscriptionBridge.kt`)

- **Decoding:** `MediaExtractor` + `MediaCodec` streaming to a cache PCM file, with a
  resampler that carries state across buffers; never a whole file in memory.
- **Transcription:** Vosk `Model`/`Recognizer`, 16 kHz mono chunks read from the PCM
  file with `RandomAccessFile`; word timings kept, confidence reported as the mean of
  Vosk's word confidences or **null** when the engine gives none.
- **Models:** `vosk-model-small-en-us-0.15` (~42 MB) and `vosk-model-small-hi-0.22`
  (~45 MB). Installed **only** from a sheet that shows the size and the source URL;
  archive verified by an `am/` directory, then deleted; failure rolls back.
- **Recording:** pause/resume/status added to `AudioCaptureBridge`, with elapsed time
  excluding the paused span and a level read without opening a second microphone.
- Nine new `@PluginMethod`s on a dedicated `audioWorker` executor.

### Added — UI

- **Voice & Audio** (`AudioLibrary.tsx`): import, record with a live meter and
  pause/resume/cancel, an engine card that states what can actually run, a model
  sheet, and one row per recording with its own progress.
- **Transcript review** (`TranscriptDetail.tsx`): player, engine and progress,
  searchable timestamped parts, inline correction that keeps the original, delete a
  part, retry failed parts, reprocess, exclusion, deletion sheets, and a proposals
  list where nothing is selected by default when it is flagged for review.
- **Ask AI:** a mic button that puts recognised speech **into the question** for
  editing — it never submits; transcript citations render as their own card with
  "· at 2:14" and a `corrected` chip.
- **Native capabilities:** eight new live rows (microphone permission, recording,
  decoding, engine, offline model, languages, storage, background processing) built
  from what the platform answers, using only the truthful labels.

### Changed

- User-facing imports now refuse a file that is not audio, and refuse an empty file,
  naming the type; a PDF dropped on the audio screen is no longer stored as a
  useless "unsupported recording".
- `services.audio` is part of the service registry; a DEV-only handle exists for the
  QA suite.
- Ask AI evidence gains `transcripts: EvidenceTranscriptRef[]`; document and memory
  citations keep their order and semantics.

### Verified

`tsc` clean · oxlint 97 warnings / 0 errors · `vite build` entry 750,499 B
(227,408 B gzip) · `cap sync` ✓ · `:app:compileDebugKotlin` BUILD SUCCESSFUL ·
`:app:assembleDebug` BUILD SUCCESSFUL, APK 91,972,247 B
sha256 `0ba3a313…37ca655` · native contract ✓ (49 TS / 50 Kotlin / 7 aliases /
9 permissions) · `qa-audio` **51/51** · `qa-documents` 82/82 · `qa-release` 65/65 ·
`qa-intelligence` 97/97 · `qa-answer-engine` 57/57 · `qa-integration` 82/82 ·
`qa-native` 40/40 · `qa-home` 0 failures.

**Not device-tested:** Vosk recognition in either language, model download and
unpack, platform decoding of MP3/M4A/OGG/FLAC/3GP, microphone capture with
interruption, and recovery after the activity is killed. See
`docs/ANDROID-TESTING-CHECKLIST.md` and `docs/RELEASE-READINESS.md` §12.

## v1.7 — Android File Access, On-Device OCR & IndexedDB Storage (13 December 2026)

The phase that made documents work on a phone. A file chosen in Android's system
picker is now read as **real bytes**, parsed by the same extractors the browser
uses; a picture or a scanned page is read by **ML Kit on the device** (the model
ships inside the APK); and records, text and page-level text live in
**IndexedDB**, with a verified, resumable migration from the v1.6 localStorage
rows. No cloud service, no uploaded pixels, no storage permission.

### Added — native byte access (`DocumentBytesBridge.kt`, `src/services/native/documentBytes.ts`)

- **`documentInfo(uri)`** — display name, MIME type, size, and whether the grant
  resolves *right now*.
- **`readDocumentBytes(uri, maxBytes)`** — one message for files up to 3 MB.
- **`readDocumentChunk(uri, offset, length)`** — 1 MB slices for everything else,
  so a 40 MB scan never crosses the WebView boundary in one piece.
- Only `content://` URIs are accepted, and only ones the picker returned; a path
  or `file://` reference is refused with a reason. There is no directory walking,
  no MediaStore query, and no `MANAGE_EXTERNAL_STORAGE` anywhere in the app.
- Failures are typed — `permissionDenied`, `missing`, `invalidUri`, `readFailed`,
  `unsupported` (over the 64 MB cap, with the real size quoted) — never an empty
  array that would parse as an empty file.

### Added — IndexedDB storage (`src/services/documents/idb.ts`, `repo.ts`)

- Database `lmru-documents` v1 with five stores: `records`, `content`, `blobs`,
  `thumbs`, `meta`. Writes are transactional and batched; reads stay synchronous
  from an in-memory cache, so no screen had to be rewritten.
- **Migration** from `lmru.local.documents.*` in batches of ten: write → verify
  (row counts plus per-record text length) → hydrate → only then strip the
  localStorage rows to metadata. Any failure marks the state `failed` with a
  reason, leaves every original row untouched, and offers a retry button.
- Originals are stored only when the user turns **Keep original copies** on
  (default off) and the file is under 12 MB. Extracted text, page text, OCR
  output, thumbnails and processing state are always stored.
- Quota is monitored (`navigator.storage.estimate()`), a `QuotaExceededError`
  becomes a plain-English message, and a closed or blocked database is reported
  instead of silently falling back.

### Added — on-device OCR (`OcrBridge.kt`, `src/services/native/ocr.ts`)

- **ML Kit text recognition (Latin) 16.0.1**, bundled in the APK: JPG, JPEG, PNG,
  WebP, bitmap screenshots and photographs. Nothing is downloaded at runtime and
  nothing is uploaded.
- **Scanned PDFs**: only the pages without a text layer are rendered (with
  `PdfRenderer`, through a temporary file deleted in a `finally` block), and each
  recognised page keeps its **original page number**. At most 40 pages per call.
- Recognised text carries its provenance: `source: 'ocr'`, the page list, and a
  null confidence rather than an invented one — ML Kit's Latin model reports no
  per-block confidence, and the UI says "confidence not reported".
- Review screen: recognised pages are labelled, the text can be corrected before
  saving, and the correction is what the memory records.
- Where ML Kit is missing (the browser, or a build without the dependency) the
  answer is `available: false` with a reason — never a fake transcript.

### Added — Ask AI

- Citations now carry `ocrPage` and `ocrConfidence`. An answer drawn from a
  recognised page says so in the sentence itself, and a confidence below 70% is
  called out as low. Text-layer pages are quoted exactly as before.
- The document index is opened at app start, so a question asked in a fresh
  session can still quote page 7 of a bill.

### Added — user control

- Pause/resume processing (saved as a setting), re-read a file, exclude from
  search, delete only the extracted text, delete the whole document and its
  stored bytes, retry a failed migration, and export document memories as JSON
  (text only — originals are never included in the export).

### Verified

- `tsc` clean · oxlint 65 warnings / 0 errors · `vite build` 697.24 kB
  (213.47 kB gzip) · native contract 41 methods across 1 plugin.
- `qa-documents.mjs` **82/82** (25 new v1.7 checks: IndexedDB strategy, migrated
  identity, verified strip, blocked-migration retry, OCR honesty, page-level OCR
  provenance, base64 transport, retry/export/clear).
- `qa-release` 65/65 · `qa-intelligence` 97/97 · `qa-answer-engine` 57/57 ·
  `qa-integration` 82/82 · `qa-home` pass.
- `assembleDebug` succeeds: `android/app/build/outputs/apk/debug/app-debug.apk`,
  48,030,330 B (the bundled OCR model and its native libraries account for almost
  all of the growth from 4.6 MB).

### Not verified / limitations

- **No emulator or device was available**, so the SAF byte read, the chunked
  transport and ML Kit recognition were **compiled but not executed**. They are
  reported as unverified, not as working.
- The release APK remains unsigned; there is no AAB.
- OCR is Latin-script only (that is what the bundled model covers).
- localStorage is still unencrypted; IndexedDB is not encrypted either.

## v1.6 — Universal Document & Media Understanding Engine (13 December 2026)

The phase that made LMRU read the files people actually keep. A PDF bill, a Word
warranty, a receipt, a photo, a voice note — each is now detected by its **bytes**,
read by a real parser written for this app, and shown to the user for approval
before anything becomes a memory. Nothing is uploaded, no model is called, and no
text is ever invented: where the app cannot read a file, it says so.

### Added — the pipeline (`src/services/documents/`)

- **`detect.ts`** — content sniffing for PDF, PNG/JPEG/WebP/GIF, RTF, PostScript,
  ZIP→DOCX, WAV/MP3/M4A/OGG/FLAC, MP4/MOV/WebM, UTF-8 text. Verdicts are three-way
  (`supported` / `reference` / `unsupported`) and a file whose bytes disagree with
  its name is reported as a mismatch.
- **`zip.ts`** — dependency-free ZIP reader (stored + deflate via
  `DecompressionStream('deflate-raw')`); ZIP64 and encrypted archives refused with
  a readable reason.
- **`extract/pdf.ts`** — linear object scan, FlateDecode, `Tj`/`TJ`/`'`/`"` text
  operators, `ToUnicode` bfchar/bfrange CMaps, per-page text and page numbers,
  scanned-page detection, low-confidence font flagging, `/Encrypt` refusal, and a
  named note when a file uses a filter the reader does not decode.
- **`extract/docx.ts`** — headings (`w:pStyle`), paragraphs, table rows with cells.
- **`extract/text.ts`** — UTF-8 with a reported Windows-1252 fallback; empty ≠ unreadable.
- **`extract/media.ts`** — image dimensions, audio duration, video duration +
  dimensions + decoded first-frame thumbnail, each with honest failure reasons.
- **`capabilities.ts`** — OCR and file transcription reported as **unavailable**,
  with the dependency that would add them, derived from the runtime and the native
  method list so the app cannot quietly pretend.
- **`fields.ts`** — amounts, invoice numbers, order IDs, booking references,
  warranty expiry, dates (including numeric `dd/mm/yyyy` at lower confidence),
  phones, emails, addresses, instructions, tasks, plus the existing entity rules for
  people/organisations/places. Every field carries confidence and verbatim
  evidence with character offsets, page and block.
- **`classify.ts`** — the fourteen requested document types, two-signal rule
  matching, user-editable, with a sensitivity guard for previews.
- **`queue.ts`** — sequential, pausable, cancellable, retry-able, idempotent by
  content hash; pauses on `visibilitychange` and **does not claim** to be an
  Android background job.
- **`store.ts` / `process.ts` / `index.ts`** — `lmru.local.documents.*` storage with
  the v1.5 primitives, the review→approve workflow, and duplicate protection by
  hash plus the existing file-identity twin check.
- **`askBridge.ts`** — document search by extracted text, field-intent matching,
  verbatim excerpts with page/block, and the answer sentence Ask AI appends.

### Added — screens and wiring

- **Documents** (`Settings → Documents & files`): import, queue progress with
  pause/cancel, pending/saved groups, the capability sheet, and a processing log.
- **Document review**: original metadata, extracted text with page markers, editable
  title and type, fields with confidence and quotes, *proposed* reminders (unticked
  by default), approve / exclude / delete-text / remove.
- **Ask AI**: `EvidenceDocumentRef` in the evidence set, `document` citations with
  page and excerpt, a document sentence in the answer, and a notice when documents
  exist but none could be read.
- `SourceKind` gained `document`; citation cards show the page; tapping one opens
  that file's review screen.

### Verified (executed, not asserted)

- **`qa-documents.mjs` — 57 / 57 passed**, 0 console errors, 0 external requests,
  against nine synthetic fixtures generated by the suite itself (no personal data).
- Re-run without regression: qa-release 65/65, qa-intelligence 97/97,
  qa-answer-engine 57/57, qa-home pass.
- Gates: `tsc` clean · `oxlint src` 0 errors · native contract ✓ (35 Kotlin methods,
  9 permissions, 1 plugin — **no native change in this phase**) · `vite build`
  673.91 kB / 206.22 kB gzip.
- Measured: 120-page 564 KB PDF → 79 ms; 6.96 MB text → 47 ms; DOCX+table → 56 ms;
  whole 7.5 MB import (hashing + storage included) → 2.1 s, 1.2 MB stored.

### Not done, and said so

OCR, file transcription, video understanding, byte-level reads through the SAF
bridge, IndexedDB for large text, and any run on Android hardware. The APK in
`android/app/build/outputs/apk/` still carries v1.5 assets (`cap sync` has been run,
so the next Gradle build picks up v1.6). Details: `docs/DOCUMENTS-AND-MEDIA.md`.

## v1.5 — Production Release Preparation & Android App Hardening (12 December 2026)

The phase that stopped adding features and asked whether this thing can be handed
to a person. It found fifteen real defects, reworked the local data layer so a
failure cannot silently destroy records, gave Back and the accessibility tree
something to hold on to, and produced a **release** APK with R8 enabled for the
first time. It still has never been installed on a device — see the blockers.

### Fixed — data safety
- **A corrupt key was read as "empty" and then overwritten.** A key whose JSON
  stopped parsing is now copied verbatim into `recovery.quarantine` *before*
  anything can write over it, reported in the UI, and included in exports.
- **Replace-import could leave a device half-restored.** Imports now compute every
  key first and write them through a transactional `writeMany()` that rolls back
  to the previous bytes if the device refuses a write; replace mode additionally
  snapshots the current data first and refuses to run if that snapshot cannot be
  stored.
- **Deletes were irreversible.** A recovery point is captured before every
  memory, reminder, task and bulk-memory delete, offered as **Undo** in the toast,
  and kept on Settings → Data & recovery so it survives a reload.
- **A toast swallowed taps on the content beneath it** for its whole lifetime.
  Toasts are now transparent to the pointer; only their action button is
  interactive. (Found by a real-coordinate click in the new suite, not by an
  element-level click.)
- **Two screens ignored promise rejections** (Settings storage health, Home source
  status), which could leave a panel blank forever.
- **A refused write during sign-in** produced a session that vanished on reload;
  auth writes are now checked and throw.

### Fixed — navigation, accessibility, dates
- **Back navigation did not exist.** Android's back gesture exited the app from a
  detail screen and the browser's Back left the app entirely. One rule set now
  decides: close an overlay → step back in in-app history → return to the Home tab
  → only then exit. Fed by the Capacitor `App` plugin on Android and a `popstate`
  sentinel on the web.
- **Sheets were not dialogs.** They are now labelled modal dialogs with a focus
  trap, Escape, back-gesture close and focus restore to the triggering control.
- **No landmarks, no skip link, duplicate `h1`s, no visible focus ring, one
  unlabelled textarea.** All fixed; `qa-release.mjs` asserts each.
- **Unreadable dates rendered as `in NaNd` / `Invalid Date`** and left a broken
  reminder classified as "upcoming". Guarded, and repaired at boot.
- **A `javascript:` URL in a restored record rendered as a clickable link.**
  Every anchor now goes through `safeExternalUrl()`; non-http(s) values render as
  text with an explanation.

### Added — local data reliability
- **Schema versioning and migrations** (`services/data/schema.ts`): schema v2,
  idempotent migration chain, version stamp written with the data, pre-upgrade
  snapshot, corrupt-key detection.
- **Integrity checks and safe repairs** (`services/data/integrity.ts`): corrupt
  keys, wrong-shaped collections, unusable rows, duplicate ids, exact duplicate
  memories, unreadable dates, dangling links, stale index rows, quota pressure and
  refused writes — each reported in plain language, each repair quarantining what
  it removes.
- **Data & recovery screen** (`screens/DataHealth.tsx`, Settings → Data &
  recovery): schema + migration history, integrity report with per-issue repairs,
  storage usage with the browser's own quota estimate, quarantine inventory,
  recent deletions with Restore, export / rebuild-index / remove-everything.
- **Recovery points for deletes** (`services/data/deletions.ts`), with reminder
  re-linking on restore.
- **`writeMany()` transactional writes, `readResult()`, quota estimation** in the
  storage layer.

### Changed — Android release configuration
- `versionCode 2` / `versionName 1.5.0`; debug builds carry `-debug` in the
  version name.
- **Release build hardened for the first time**: `minifyEnabled true`,
  `shrinkResources true`, `proguard-android-optimize.txt` plus rules that keep
  Capacitor's reflection surface and this app's plugin from being renamed away.
- **Signing is explicit**: read from `android/keystore.properties` (not in the
  repo); when absent the build produces an unsigned APK and warns loudly instead
  of silently signing with a debug key.
- `android:usesCleartextTraffic="false"` plus a network-security-config that
  refuses cleartext on every domain; `windowSoftInputMode="adjustResize"`; dark
  status/navigation bars, cutout mode, no white flash; `viewport-fit=cover` so
  `env(safe-area-inset-*)` resolves on notched phones.
- `@capacitor/app` 7.1.2 added (hardware back button, app info) — the only
  Capacitor plugin in the build besides the runtime-registered `LmruNative`.

### Verified
`tsc --noEmit` clean · `oxlint src` 64 warnings / 0 errors · native contract ✓ ·
`vite build` ✓ · `cap sync android` ✓ · **`assembleDebug` BUILD SUCCESSFUL
(1m 48s)** · **`assembleRelease` BUILD SUCCESSFUL (1m 9s, R8 + resource
shrinking)** · `qa-release` **65/65** · all **16** pre-existing assertion suites plus the screenshot tour re-run
green (integration 82, reminders 95, tasks 64, sources 108, intelligence 97, voice
82, timeline 77, answer-engine 57, ai-provider 54, native 40, the rest FAILS 0),
every suite 0 console errors, 0 external requests.

Artifacts: `app-debug.apk` **4,598,448 B** (md5 `c884c7f5…`),
`app-release-unsigned.apk` **1,439,431 B** (md5 `e34b3bde…`), both verified with
`aapt2`/`unzip`/`dexdump`; the plugin class survives R8 (113 references in
`classes.dex`).

### Not done — stated plainly
**Neither APK has ever been installed or run.** No permission dialog, picker,
alarm, notification, Keystore call, back gesture or keyboard resize has been
observed on Android. The release APK is **unsigned** — no keystore exists in this
repository, and generating one is the owner's decision. No AAB, no store listing,
no Data Safety form, no privacy-policy URL. Contacts/calendar remain
declared-but-unsupported and should be removed or implemented before a store
submission. See `docs/RELEASE-READINESS.md` §8.

## v1.4 — Native Android Foundation (11 December 2026)

The phase that turned "Android integration required" into a real Android project, a typed native
bridge and a built APK — and stopped short of the one thing it could not do here: run it on a device.

### Added
- **Capacitor 7.6.11 Android project** (`android/`) with AGP 8.7.2, Gradle 8.11.1, Kotlin 2.0.21,
  compileSdk/targetSdk 35, minSdk 23, applicationId `com.letmeremindyou.app`.
- **One native plugin, `LmruNative`, 35 `@PluginMethod`s** across eleven Kotlin bridges —
  `DeviceInfoBridge`, `PermissionBridge`, `MediaBridge`, `DocumentBridge`, `NotificationBridge`,
  `BackgroundTaskBridge`, `AudioCaptureBridge`, `SpeechBridge`, `SecureStorageBridge`, plus
  `UriSupport`, `Results` and `IsoTime`. Every method returns the same `{ok, data, source}` /
  `{ok:false, error:{code, message}}` envelope, so TypeScript never has to tell a throw from a refusal.
- **Two receivers** — `AlarmReceiver` (fires a scheduled task and posts its notification) and
  `BootReceiver` (re-arms schedules after a reboot). Plugin registered at runtime in
  `MainActivity.java` before the WebView loads.
- **Thirteen TypeScript modules** in `src/services/native/` behind a single seam (`bridge.ts` is the
  only file that touches `Capacitor.Plugins.LmruNative`), with a typed reason for every refusal.
- **Capability screen** (`src/screens/NativeStatus.tsx`, route `native`, linked from Settings):
  19 rows with the live verdict for *this* runtime and a Re-check button. Browser twins (`media-web`,
  `speech-web`, …) sit beside the native rows so the browser's real capability is never hidden.
- **`scripts/verify-native-contract.mjs`** — fails if the TS call sites, the Kotlin `@PluginMethod`
  list and the manifest permissions drift apart. Currently `34 TS / 35 Kotlin / 7 aliases / 9
  permissions`.
- **`qa-native.mjs`** — 40-check Playwright suite driving the native modules through their real
  TypeScript seam. **40/40, 0 console errors, 0 external requests.**
- **A built debug APK** — `android/app/build/outputs/apk/debug/app-debug.apk`, 4,578,796 bytes,
  inspected with `aapt2`, `unzip` and `dexdump`.
- Docs: `docs/IMPLEMENTATION-REPORT-NATIVE-FOUNDATION.md`, roadmap §24.

### Fixed
- **The build environment, which was the real defect.** Eight Gradle runs died of "daemon
  disappeared". It was not the heap: `dmesg` showed `global_oom, task_memcg=/user` — a container-wide
  OOM — because `/tmp` here is tmpfs and the 592 MB Android SDK plus 212 MB JDK were eating RAM on a
  1,982 MB, swap-less box. Moving both toolchains to ext4 `/var/tmp` freed 553 MB and the next build
  passed with the *original* `-Xmx896m`. The proven settings (896 m heap, in-process Kotlin, forked
  javac at 320 m, one worker, no daemon) are committed in `android/gradle.properties` with the reason
  written next to each.
- **aapt2 rejected `--` inside an XML comment** in `ic_launcher_background.xml` (a CSS custom-property
  name had been pasted into a comment). Rewritten; `mergeDebugResources` passes.
- **Tests that had drifted from the UI**: `qa-refine.mjs` and `qa-flow.mjs` clicked the *first* Home
  header icon expecting notifications, but since v1.3 that icon is Search — so one suite graded the
  wrong screen and one filed a screenshot of Search as `17-notifications`. Both now select the
  notifications icon by accessible name.

### Verified
`tsc --noEmit` clean · `oxlint src` 63 warnings / 0 errors · native contract ✓ · `vite build` ✓ ·
`cap sync android` ✓ · standalone `kotlinc` 29 classes / 0 errors · **`gradlew assembleDebug` BUILD
SUCCESSFUL** · **APK generated and inspected** · `qa-native` **40/40** · all **21** pre-existing
suites re-run green (integration 82, reminders 94, tasks 64, sources 108, intelligence 97, voice 82,
timeline 77, answer-engine 57, ai-provider 54, the rest FAILS 0), every suite 0 console errors.

### Not done — stated plainly
**The APK has never been installed or run on a device or emulator.** The plugin has never executed on
Android: no permission dialog, picker, alarm, notification, TTS engine or keystore call has been
observed. `assets/capacitor.plugins.json` is `[]` inside the APK because the plugin is registered at
runtime, not auto-discovered. Only `assembleDebug` has run — no release build, no signing, no shrinker
rules. Device testing is the immediate next step; no further native surface should be added first.

## v1.3 — Integration Audit, Data Safety & Scale (12 December 2026)

The phase that tested the layers as one product, then fixed what broke.

### Added
- **`qa-integration.mjs`** — an 82-check Playwright suite over the whole app: five end-to-end
  workflows (capture → pipeline → Ask → Timeline; voice reminder → Home → complete; edit propagation;
  deletion; source import), duplicate and bulk-delete integrity, backup export/refusal/restore/merge,
  reload and offline persistence, refused writes, 100- and 1,000-memory scale, and 360 px/desktop
  viewports. Screenshots in `qa/integration/`.
- **Bulk selection in Memories** — select mode with per-row checkboxes, select all, star/unstar/delete,
  and a confirmation sheet that states derived entities, links and facts go too and recommends an
  export first.
- **Windowed lists** — 60 rows per layout with "Show 60 more of N remaining" and a "Showing all N"
  note, so a large library stays responsive and never implies completeness.
- **Unified search** (`services/search/global.ts`, header search) — grouped results across memories,
  reminders, tasks, people, projects, events and imported documents, each hit carrying its match
  reason and the record type.
- **Local backup & restore** (`services/data/backup.ts`) — real JSON export of every owned key,
  validation with a stated reason for a refused file, merge and replace imports, storage health,
  reset, and derived-data rebuild.
- **Storage health** (`services/local/storage.ts`) — write-failure events, owned-key inventory,
  approximate byte counts; a failed save now raises a banner instead of disappearing.
- **Connectivity banner** — plain-language offline state: what still works, and that nothing is synced.
- **Provenance on records** — imported memories carry source id and label into search, detail and the
  graph.
- **Code splitting** (16 lazy screens) plus idle-time chunk warming so offline navigation still works.
- Docs: `docs/IMPLEMENTATION-REPORT-INTEGRATION-AUDIT.md`, roadmap §23.

### Fixed
- Ask AI read "invoice" as an audio question (substring match on the category label "Voice") and
  answered "nothing found"; category hints are now whole-word and a named subject wins.
- The derived intelligence layer was never reconciled when the app opened, so restored or re-indexed
  records were invisible to Ask, search and the graph; boot now reconciles in the background.
- A 1,000-memory library froze the tab: relationship building was O(n²) over every pair and the
  processor rewrote the whole derived table once per memory. Both are index-driven now and a full
  pass writes once — `processAll` on 1,000 memories went from minutes to **52 ms**, relationship
  rebuild to **289 ms**.
- The same file imported from two different sources became two memories; file identity (name + size)
  is now checked across the library and the second source adds provenance to the existing record.
- The full "Add memory" screen saved duplicates; it now uses the same duplicate gate as quick capture
  and opens the existing record.
- The floating capture button covered the bulk action bar's delete button; it steps aside during
  selection.
- A capped knowledge graph looked complete; it now states how many nodes of how many it is showing.
- Lazy screens failed to load offline; split chunks are warmed during idle after first paint.

### Verification
`qa-integration` **82/82**, 0 console errors · `qa-answer-engine` 57/57 · `qa-ai-provider` 54/54 ·
`qa-timeline` 77/77 · `qa-memories`, `qa-reminders`, `qa-tasks`, `qa-voice`, `qa-ask`,
`qa-intelligence`, `qa-sources`, `qa-home`, `qa-functional`, `qa-flow`, `qa-empty`, `qa-refine` all
pass with 0 console errors. Type-check clean. Build: 588.5 kB JS (main) · 133.4 kB CSS · 16 screen
chunks.

### Not done
No Supabase, no AI provider, no cross-device sync, no native Android work, no demo data in real
states, and no "adaptive learning" claim.

## v1.2 — AI Provider Architecture & LLM Integration Readiness

Provider-independent AI layer: registry, capability truth table, evidence grounding, orchestration
with visible fallbacks, privacy/consent, usage tracking, embedding and vector-index abstraction, an
AI Providers screen. No provider connected, no data transmitted. See
`docs/IMPLEMENTATION-REPORT-AI-PROVIDERS.md`.

## v1.1 — Personal Answer Engine

Evidence-based answers with citations, shown match reasons, explore mode, follow-ups and explicit
feedback ranking. See `docs/IMPLEMENTATION-REPORT-ANSWER-ENGINE.md`.

## v1.0 — Memory Intelligence

Processing pipeline, entity extraction with evidence, scored relationships, knowledge graph, keyword
index, personal-fact suggestions. See `docs/IMPLEMENTATION-REPORT-INTELLIGENCE.md`.
