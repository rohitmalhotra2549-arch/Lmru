# Implementation report — complete demo-data removal & real-data cleanup (P29)

**Contract:** #29 · **Delivered:** 16 December 2026 ·
**Build:** `artifacts/lmru-2.5.0-dev.apk` — **45,118,643 B** · SHA-256
`83ce7595b2bee97d84daac09c81620268bf633be2236a127a7ec6c6e2cbf74d6` · versionCode **7** · `2.5.0-dev-debug` ·
`arm64-v8a` + `armeabi-v7a` · debug-signed.
**Audit (Phase 1, written before any deletion):** `docs/DEMO-DATA-AUDIT.md`.

**What this phase delivers:** LMRU no longer ships a sample library, no longer offers a button that loads
one, and no longer has a code path that could insert one at start-up. A fresh install is genuinely
empty — every count, card, timeline event and Ask answer is derived from records the person actually
wrote, or it is an honest empty state. The build also removes any provable demo rows left behind by an
older version, without touching a single row it cannot classify.

**What it does not deliver, and must not be described as delivering:** production-readiness. Removing
synthetic data makes the app *honest*; it does not make the AI retrieval, the online source connectors
or the gallery understander exist. Those limits are still stated on screen, and the class labels
(A–E) in `docs/DEVICE-VERIFICATION-STATUS.md` are unchanged.

---

## 1. What the audit found (summary — full inventory in `docs/DEMO-DATA-AUDIT.md`)

| # | Demo-data source | Where it lived | Records | Status |
| --- | --- | --- | --- | --- |
| 1 | Sample library (`seed.ts`, 473 lines) | written into the **same** `memories` / `reminders` / `tasks` / `notifications` keys as real rows, flagged only by `isDemo: true` | **28** (16 memories, 5 reminders, 4 tasks, 3 notifications) | source **deleted**; rows purged on boot |
| 2 | `LocalDemoDataService` + `DemoDataService` interface + registry entry | service layer | — | **deleted** |
| 3 | Home "Explore with DEMO sample data" button | `Home.tsx` | — | **removed** |
| 4 | Memories "load sample data" button | `Memories.tsx` | — | **removed** |
| 5 | Settings "Sample data" load/clear section | `Settings.tsx` | — | **replaced** by a static "no sample library" statement |
| 6 | Onboarding | `Onboarding.tsx` | creates nothing (verified) | untouched |
| 7 | Start-up / boot | `AppContext.tsx` | never inserted; now runs the **removal** step | changed |
| 8 | IndexedDB (`documents/idb.ts`) | never seeded | — | untouched |
| 9 | Encrypted vault (`security/vault.ts`) | never seeded | — | untouched |
| 10 | Gallery counts | never seeded — MediaStore is real | — | unchanged |

Kept **deliberately** (labels, not data): `isDemo: true` honesty labels in `LocalSearchService` and
`LocalAuthService.isDemoMode()`; `DemoNotice` / `.badge-demo` vocabulary; `gallery/fake.ts` (a
test-only read-only MediaStore stand-in, reachable only as `window.__lmruGallery.fake`, never imported
by a screen); `lmru.local.onboarding.done` (a boolean flag, no personal data).

---

## 2. The provenance rule (one file, used everywhere)

`src/services/data/provenance.ts` is the only place that decides what is demo:

| verdict | condition | action |
| --- | --- | --- |
| **demo** | `isDemo === true`, **or** id starts with `demo_` | deleted by the cleanup |
| **ambiguous** | `isDemo` exists but is not a boolean | **kept**, listed in `preservedAmbiguous` for manual review |
| **user** | everything else, including rows with **no** `isDemo` field | never touched |

A missing flag is not evidence of demo data; a broken flag is not evidence either. The cleanup only
rewrites the four arrays it owns (`memories`, `reminders`, `tasks`, `notifications`) through the storage
layer — it never calls `localStorage.clear()`, never deletes the IndexedDB database, never destroys a
vault key, never touches the encrypted vault. An emptied store is `remove()`d, not written as `[]`.

`runBootCleanup()` runs after the vault opens and before the first collection is read — on cold start
and again on `resumeAfterUnlock()` — is idempotent, swallows its own errors, and records what it did
(`data.hygiene`: `lastPurgeAt`, cumulative `removedTotal`, per-store totals, `preservedAmbiguous`, last
10 runs).

---

## 3. Demo records removed, per category

The app ships with **no** demo rows, so "removed" has two meanings and both are reported:

| category | rows the deleted sample library contained | rows a boot cleanup removes from an old install (provable demo rows only) |
| --- | --- | --- |
| memories | 16 | every row with `isDemo: true` or a `demo_` id |
| reminders | 5 | same |
| tasks | 4 | same |
| notifications | 3 | same |
| **total** | **28** | counted at runtime in `data.hygiene`, shown on Data & recovery |

Verified by `qa-clean-data.mjs`: a seeded legacy profile with `demo_mem_1` (memories), `demo_rem_1`
(reminders), `user_mem_keep` (a genuine row) and `ambiguous_mem_1` (malformed flag) → boot removed
exactly the 2 demo rows and kept the 2 non-demo rows; the cleanup log records `removedTotal: 2`;
a second pass removes 0.

**Ambiguous records preserved:** in that same run, `ambiguous_mem_1` (flag value not a boolean) was
kept and reported in the inventory as `unknown: 1` for manual review — the suite re-reads it after a
restart to prove it survives.

**Genuine-data preservation:** `user_mem_keep` survived the boot cleanup, the restart, and the
vault lock/unlock cycle; the suite asserts its exact title renders in the library afterwards.

---

## 4. Files changed

**New**
| File | Purpose |
| --- | --- |
| `src/services/data/provenance.ts` | the classifier, `inventoryData()`, `purgeDemoData({dryRun})`, `runBootCleanup()`, `lastCleanup()` |
| `qa-fixtures.mjs` | suite-owned fixture corpus (16 memories + 2 reminders + 3 tasks + 2 notifications, all `isDemo: false`), written only into `lmru.qa.*` after asserting `__lmruHygiene.qaMode` and `storagePrefix() === 'lmru.qa.'` |
| `qa-clean-data.mjs` | 52-check P29 suite (inventory, dry run, boot purge, preservation, restart, isolation, vault) |
| `docs/DEMO-DATA-AUDIT.md` | Phase-1 inventory (written before deletion) |
| `docs/IMPLEMENTATION-REPORT-DEMO-REMOVAL.md` | this document |

**Deleted**
`src/services/local/seed.ts` · `src/services/local/LocalDemoDataService.ts`

**Edited — app source**
`src/services/local/storage.ts` (namespace prefix: `lmru.local.` in production, `lmru.qa.` under
`?qa=1`; `storagePrefix()`, `ownedKeys()`, `remove()`) · `src/store/AppContext.tsx` (boot cleanup on
cold start + on resume after unlock) · `src/services/index.ts` (`__lmruHygiene` QA facade) ·
`src/services/interfaces.ts` (`DemoDataService` removed) · `src/screens/Home.tsx`,
`Memories.tsx`, `Settings.tsx`, `Voice.tsx`, `Intelligence.tsx`, `DataHealth.tsx` (sample-data entry
points removed; honest empty states; "Sample data" section replaced with a statement) ·
`src/services/assistant/evidence.ts` · `src/services/deviceVerify/runner.ts` ·
`src/services/local/LocalTaskService.ts` · `src/services/proactive/briefingAlarm.ts` ·
`src/services/documents/repo.ts` · `src/services/security/migrate.ts`, `deletion.ts` (namespace-aware
retention key matching) · `src/services/sources/privacy.ts` (**the full local wipe now goes through
`ownedKeys()`/`remove()` instead of a hard-coded `lmru.local.` prefix — caught by `qa-sources.mjs`
during this phase's regression: under `?qa=1` the old wipe deleted nothing**) ·
`android/app/build.gradle` (versionCode 6→7, `2.5.0-dev`).

**Edited — QA suites re-based onto `qa-fixtures.mjs` (the demo loader they clicked no longer exists)**
`qa-memories.mjs` · `qa-home.mjs` · `qa-functional.mjs` · `qa-flow.mjs` · `qa-ask.mjs` ·
`qa-refine.mjs` · `qa-encryption.mjs` · `qa-security-migration.mjs` · `qa-sources.mjs`.
What changed in them, in one sentence each: they seed the fixture instead of clicking a demo button;
checks that hard-coded "16 memories", a demo-row title, or an exact demo wording now derive the
expected value from the seeded store; the two plaintext-flag checks were re-based because the single
deliberately-plaintext flag keeps its fixed production key `lmru.local.onboarding.done` (outside the
QA namespace) — the checks now assert *every data key is sealed* and *the flag is still readable*;
`qa-sources`' wipe check uncovered the real `privacy.ts` bug above.

---

## 5. Truthful empty states (Phase 3) — all verified on a fresh QA install

| Screen | Empty state | Verified by |
| --- | --- | --- |
| Memories | "No memories saved yet" | `qa-clean-data`, `qa-empty`, `qa-memories` |
| Ask AI | "Your library is empty" | `qa-clean-data`, `qa-refine` |
| Timeline | "No events discovered yet" | `qa-clean-data`, `qa-timeline` |
| Reminders | "No reminders created" | `qa-clean-data`, `qa-reminders` |
| Gallery | "No gallery scan completed" + count `—` when the phone gave none | `qa-gallery-ui`, `qa-clean-data` |
| Contacts | "No contacts imported" | `qa-contacts` |
| Documents | "No documents imported" | `qa-documents` |
| Intelligence | "Not enough personal information yet" | `qa-intelligence` |
| Home | nothing is pre-filled; Connected sources `0/17 · None yet` | `qa-home` |

No screen invents a count, an insight, an event or an answer; no unavailable capability is labelled
connected (the Connected sources tile is computed from `services.connections.list()` and counts only
sources that actually hold records — with a seeded library that is `1/17`, the built-in LMRU store,
and no online source is ever listed).

---

## 6. Fixture isolation (Phase 4)

| mode | when | prefix |
| --- | --- | --- |
| production | the normal URL | `lmru.local.` |
| QA | the URL carries `?qa=1` | `lmru.qa.` |

The prefix is resolved once per page load; every read/write goes through it (including the places that
used to hard-code the literal). `seedFixture(page)` **throws** unless `__lmruHygiene.qaMode === true`
and `storagePrefix() === 'lmru.qa.'`. `qa-clean-data.mjs` proves: a QA run wrote nothing into
`lmru.local.*` except `lmru.local.onboarding.done` (the one deliberate production key, a flag);
a normally-opened page is not in QA mode and uses `lmru.local.`; the production namespace is still
empty after the whole suite; a fresh production install starts with 0 records of any kind.

---

## 7. Verification (Phase 5) and automated tests (Phase 6)

**Static gates:** `tsc --noEmit` clean · `oxlint` 0 errors (116 pre-existing style warnings, 0 in the
files changed by this phase) · `vite build` 1.79 s · `scripts/verify-native-contract.mjs` — 80
methods, 21 TS modules, 1 plugin, manifest 10 permissions all accounted for.

**P29 suite — `qa-clean-data.mjs`: 52 / 52 PASS.** It covers: demo-data detection (inventory reports 0
on fresh install, dry run counts exactly the demo rows), cleanup (boot purge removes demo rows, keeps
genuine + ambiguous, writes its own record, is idempotent, total is cumulative), genuine-data
preservation (survives purge, restart, lock/unlock), fresh install zero demo records, restart
persistence (demo stays gone, genuine stays, ambiguous stays), empty-state accuracy (Memories, Ask AI,
Timeline, Reminders, Home, Settings copy), fixture isolation (above), vault integrity (records sealed
once a vault exists, app comes back locked, unlocking restores genuine memory and does not resurrect
the demo row), and the source tree no longer containing `seed.ts` / `LocalDemoDataService`.

**Full regression — 51 suites, 2,353 assertions, 0 failures** (run serially, 16 December 2026,
warm Vite on `:5173`):

| suite | pass | | suite | pass | | suite | pass |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ai-provider | 54 | | gallery-scanner | 38 | | qa-refine | 66 |
| answer-engine | 57 | | gallery-ui | 54 | | release | 65 |
| ask | 73 | | home | 48 | | reminders | 112 |
| audio | 51 | | integration | 82 | | restore | 46 |
| background | 41 | | intelligence | 97 | | security-migration | 34 |
| backup | 39 | | key-management | 36 | | semantic | 26 |
| biometric | 34 | | memories | 95 | | sources | 108 |
| calendar | 61 | | memory-engine | 35 | | tasks | 64 |
| clean-data | 52 | | native | 40 | | timeline | 77 |
| contacts | 52 | | proactive-privacy | 41 | | voice | 82 |
| data-deletion | 43 | | proactive | 117 | | *(7 screenshot-only suites + qa-empty, qa-flow, qa-shots-*, qa-timeline-shots: exit 0, no errors)* | — |
| device-verify | 49 | | reasoning | 28 | | | |
| documents | 82 | | encryption | 61 | | | |
| functional | 18 | | gallery-bridge | 55 | | **total** | **2,353 / 0** |
| | | | gallery-dedupe | 34 | | | |
| | | | gallery-pagination | 23 | | | |
| | | | gallery-permissions | 48 | | | |
| | | | gallery-privacy | 23 | | | |

New P29 test coverage inside the suite above: demo-data detection, cleanup, genuine-data preservation,
fresh-install zero demo records, restart persistence, empty-state accuracy, fixture isolation, vault
integrity — all in `qa-clean-data.mjs`.

---

## 8. Fresh APK

| | |
| --- | --- |
| File | `artifacts/lmru-2.5.0-dev.apk` |
| Size | **45,118,643 bytes** (≈ 43 MB) |
| SHA-256 | `83ce7595b2bee97d84daac09c81620268bf633be2236a127a7ec6c6e2cbf74d6` |
| Version | versionCode **7** · `2.5.0-dev-debug` · `com.letmeremindyou.app` |
| CPU | `arm64-v8a` + `armeabi-v7a` (phones only — no x86 emulator ABIs) |
| Built | 16 December 2026, `assembleDebug`, debug-signed, minSdk 23 / targetSdk 35 |

Verified after the build: `aapt2 dump badging` reports `versionCode='7'
versionName='2.5.0-dev-debug'`; the packaged web bundle is the current `dist` build
(`index-C6nx_-U4.js`) and contains **no** demo-loader strings (0 matches for
"Explore with DEMO" / "Load sample data"). The previous `artifacts/lmru-2.4.0-dev.apk`
(vc 6) was deleted to stay inside the workspace cap, and the 1.5 GB Gradle cache used
for the build was removed afterwards for the same reason — the next build re-downloads it.

---

## 9. Remaining limitations (stated, not hidden)

1. **Removing demo data is not a feature.** AI retrieval is still local keyword matching; no AI
   provider is connected; online sources are still "not connected"; the gallery still lists photos
   without understanding them. `docs/DEVICE-VERIFICATION-STATUS.md` class labels are unchanged.
2. **Device verification is still not claimed.** Everything above ran in the browser QA environment
   and the build toolchain; nothing in this phase was exercised on a physical phone.
3. **`window.__lmruGallery.fake`** remains reachable from a devtools console (read-only, writes
   nothing, needed by the suites) — should be compiled out before any distribution beyond the team.
4. **`RETAINED_SETTINGS`** in `security/deletion.ts` was not extended (that is a product decision);
   only the namespace matching was fixed so QA and production retain the same flag.
5. **A row with a non-boolean `isDemo` flag** is still preserved and reported, never auto-resolved —
   by design.
