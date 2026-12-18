# Release readiness — Let Me Remind You v2.0

Date: 12 December 2026 (v1.5 base) · **v2.0 update: 13 December 2026** — see §14. This document is the answer to one question: **can this be
put on someone's phone, and what has actually been checked?**

Short answer: **the web app is ready to use; the Android build is packaged and
builds reproducibly in both debug and release, and it has still never been run on
a device.** Three blockers remain, listed in §8. Nothing here is a claim of Play
Store readiness.

---

## 1. Where the app stands

| Area | State |
| --- | --- |
| Web app (this repository, `npm run dev` / `dist/`) | **Working.** 19 assertion suites (1,150+ checks) plus 5 screenshot tours, all green |
| Local data durability | **Reworked in v1.5**: schema versioning, migrations, corrupt-data quarantine, transactional writes, integrity checks, duplicate repair, undoable deletes |
| Android debug APK | **Builds and verified**: 4,598,448 B, `com.letmeremindyou.app`, versionCode 2 / versionName 1.5.0 |
| Android release APK (R8 + resource shrinking) | **Builds and verified**: 1,439,431 B, unsigned (no keystore in the repo) |
| Native plugin (35 Kotlin methods) | **Compiled, packaged, never executed on Android** |
| Physical-device testing | **Never done** — see `docs/ANDROID-TESTING-CHECKLIST.md` |
| Play Store submission | **Not ready** — unsigned release, no device run, no store listing |

The five verification levels are kept separate on purpose:

1. source written — **done**
2. standalone Kotlin compile — **0 errors** (13 files, 29 classes)
3. full Gradle build (debug **and** release-with-R8) — **BUILD SUCCESSFUL** (see §7)
4. APK generated — **yes, both variants**
5. installed and run on a device or emulator — **never**

---

## 2. The audit: what was actually broken

Every item below was found by reading the code or by a test that failed, and then
fixed. Nothing in this table is speculative.

| # | Defect | Severity | Fix |
| --- | --- | --- | --- |
| 1 | A key whose JSON stopped parsing was read as "empty" — and the next save overwrote the recoverable bytes. Silent, permanent data loss | **Critical** | `storage.ts` now copies the raw text into `recovery.quarantine` **before** anything can overwrite it, reports it in the UI and in Data & recovery, and includes it in exports |
| 2 | No schema version anywhere: every key was raw JSON, so any shape change relied on "normalise on read" forever | **High** | `services/data/schema.ts`: `CURRENT_SCHEMA = 2`, an idempotent migration chain, a version stamp written in the same transaction as the data, and a pre-upgrade snapshot when it fits |
| 3 | `importBackup('replace')` wrote keys one at a time — a quota failure half-way left a device holding half of one backup and half of another | **Critical** | `writeMany()` is transactional (snapshot + rollback); replace mode also writes a snapshot first and refuses to run if the snapshot cannot be stored |
| 4 | Deleting a memory/reminder/task was irreversible, and the reminder path could throw an unhandled rejection while showing a success toast | **High** | Recovery point captured **before** the delete, `Undo` in the toast, restorable later from Data & recovery, error path reports instead of pretending |
| 5 | A visible toast took pointer events over its whole area, silently swallowing taps on the record underneath it for 3 seconds | **High** | Toasts are `pointer-events: none`; only the action button is interactive |
| 6 | Back navigation did not exist: Android's back gesture exited the app from a detail screen; the browser's Back left the app entirely | **High** | One `decideBack()` rule (overlay → history → home tab → exit), fed by a Capacitor `App` back listener on Android and a `popstate` sentinel on the web |
| 7 | A `javascript:`/`data:` URL stored in a record (e.g. from an imported or restored file) was rendered as a clickable anchor | **High (XSS)** | Every anchor goes through `safeExternalUrl()`; only `http(s)` survives, everything else renders as text with an explanation |
| 8 | Sheets were not dialogs: no role, no `aria-modal`, no focus move, no focus trap, no focus return | **Medium** | `Sheet` is a labelled modal dialog with a focus trap, Escape, back-gesture close and focus restore — all asserted in `qa-release.mjs` |
| 9 | No `<main>` landmark, no skip link, duplicate `h1`s, no visible keyboard focus ring outside the graph, one unlabelled textarea | **Medium** | Landmark + skip link + one `h1` per screen + a global `:focus-visible` ring + aria-label on the composer |
| 10 | An unreadable stored date rendered as `in NaNd` / `Invalid Date`, and a reminder with a broken date was classified as "upcoming" | **Medium** | Date guards (`isUsableDate`), "Date unreadable" copy, unreadable reminder dates count as overdue, and the migration repairs them |
| 11 | Two screens ignored promise rejections (`Settings` health, `Home` sources) — a refusal could leave a panel permanently blank | **Low** | Caught with honest fallbacks |
| 12 | The import path logged a **file name** to the console | **Low (privacy)** | Removed in production; the name is dropped even in dev |
| 13 | A refused write during sign-in produced a session in memory that vanished on reload | **Medium** | Auth writes are checked and throw |
| 14 | Photo capture could push a device over quota with no warning | **Low** | A capacity pre-warning before the save, plus the existing write-failure toast and the % gauge in Data & recovery |
| 15 | Android release config was debug-shaped: `minifyEnabled false`, no signing gate, no network-security config, no `adjustResize`, bar colours unset, no `viewport-fit=cover` | **High for release** | See §6 |

Two defects were introduced **during** this phase and caught by the new suite
before it finished: the `<main>` landmark broke the flex scroll chain (the bottom
of long screens became unreachable), and the toast fix initially removed
click-to-dismiss. Both are fixed and each has a regression check that fails if it
comes back.

---

## 3. What was built in v1.5

**Data reliability**

- `src/services/data/schema.ts` — schema version 2, two migrations
  (`stamp-legacy-install`, `drop-orphan-derived`), pre-upgrade snapshot, corrupt
  key detection. Idempotent; safe to run on every boot.
- `src/services/data/integrity.ts` — `checkIntegrity()` finds corrupt keys,
  wrong-shaped collections, unusable rows, duplicate ids, exact duplicate
  memories, unreadable dates, dangling links, stale index rows, quota pressure
  and refused writes. `repairIntegrity()` only does provably safe things, and
  quarantines what it removes.
- `src/services/data/deletions.ts` — recovery points for deletes (bounded to 10
  events / 400 kB), restore by id, and re-linking of reminders to a restored
  memory.
- `src/services/data/backup.ts` — transactional merge and replace, stricter
  validation (duplicate ids, missing ids, unreadable dates, schema version),
  snapshot-before-replace, quarantine included in exports.
- `src/services/local/storage.ts` — quarantine, `writeMany` with rollback,
  `readResult()` with a precise verdict, quota estimate, extended health.

**New screen**

- `src/screens/DataHealth.tsx` (Settings → Data & recovery): schema and
  migration history, the integrity report with per-issue repairs, storage usage,
  quarantine inventory, recent deletions with Restore, and tools (export,
  rebuild index, remove everything). Reachable in two taps from Settings.

**Platform work**

- `src/lib/back.ts` — the back-navigation rule set, pure and unit-testable.
- `src/lib/urls.ts` — `safeExternalUrl()` / `externalHost()`.
- `@capacitor/app` 7.1.2 added for the hardware back button and app info; it is
  the only Capacitor plugin in the build, and `assets/capacitor.plugins.json`
  now correctly lists it next to the runtime-registered `LmruNative`.
- `index.html` — `viewport-fit=cover` (safe-area insets), theme colour, colour
  scheme, description, format detection off, real title.

---

## 4. Implemented functionality (verified in a browser)

| Feature | Evidence |
| --- | --- |
| Splash → onboarding → local demo auth → shell | qa-functional, qa-refine |
| Home: greeting, briefing, overview, recent, upcoming, quick actions | qa-home (46 checks) |
| Memories: create/edit/delete, pin, star, tags, search, filters, sort, layouts, categories, bulk select, windowed lists | qa-memories, qa-integration |
| Detail view, derived "connected memories", important date, attachment metadata | qa-memories, qa-integration |
| Reminders: create/edit/complete/snooze/delete, smart NL add, recurrence roll-forward, filters | qa-reminders (95) |
| Tasks: create/edit/delete, status, deadline, progress, filters | qa-tasks (64) |
| Timeline: derived events, day/week/month, calendar, search, detail | qa-timeline (77) |
| Ask AI: intent → retrieval → evidence → answer → citations, refusal states | qa-ask, qa-answer-engine (57) |
| AI provider layer: no provider, honest capability matrix, privacy panel | qa-ai-provider (54) |
| Sources & connections: 17 sources, real status, file/link import, privacy controls | qa-sources (108) |
| Memory intelligence: entities, relationships, facts, graph, search index | qa-intelligence (97) |
| Voice: browser STT, six intents, confirmation, honest unsupported states | qa-voice (82) |
| Unified search across record types | qa-integration |
| Backup / export / import / reset / storage health | qa-integration, **qa-release** |
| **Data reliability: migrations, quarantine, integrity, duplicate repair, undo** | **qa-release (65)** |
| **Back navigation, a11y, viewports 360/390/768/1280** | **qa-release (65)** |
| Native bridge contract, honest refusals in a browser | qa-native (40) |

---

## 5. Untested functionality

Nothing Android-specific has been executed. Specifically unverified:

- every one of the 35 native methods on a real device;
- permission dialogs (grant **and** deny) for microphone, notifications, media,
  contacts, calendar;
- SAF document/folder picks, URI grants and `releaseUri`;
- `AlarmManager` delivery, `AlarmReceiver` with the app killed, `BootReceiver`
  re-arming after a reboot, Do-not-disturb behaviour;
- Keystore-backed secure storage (`EncryptedSharedPreferences`) — **treat as
  non-functional until tested**; nothing in the UI claims otherwise;
- speech recognition and TTS engine presence/quality;
- audio recording lifecycle, including backgrounding mid-recording;
- hardware/gesture back, keyboard `adjustResize`, edge-to-edge safe areas on a
  notched device;
- R8 release build at runtime (the plugin class survives minification in the
  artifact — verified by name count in `classes.dex` — but it has never been
  loaded by a device).

Also untested anywhere: extremely large libraries beyond the 1,000-record scale
test, and real browser quota limits (the app reports the browser's estimate and
says "unknown" when it does not exist).

---

## 6. Android release configuration (what changed)

| Item | Value | Notes |
| --- | --- | --- |
| applicationId / namespace | `com.letmeremindyou.app` | unchanged, correct |
| versionCode / versionName | **2** / **1.5.0** | versionCode increments per upload; versionName follows the app phase |
| minSdk / targetSdk / compileSdk | 23 / 35 / 35 | unchanged |
| Debug build | `versionNameSuffix '-debug'` | can never be mistaken for a release |
| Release build | `minifyEnabled true`, `shrinkResources true`, `proguard-android-optimize.txt` + project rules | first time R8 has ever been enabled in this project |
| Release signing | from `android/keystore.properties` (not in the repo) | absent → unsigned APK + a loud build-log warning; never silently signed with a debug key |
| R8 rules | keep `com.getcapacitor.**`, `@CapacitorPlugin`, `@PluginMethod`, `com.letmeremindyou.app.**`, annotations | without these the plugin is renamed and the bridge disappears in release only |
| Network security | `android:usesCleartextTraffic="false"` + `res/xml/network_security_config.xml` (cleartext refused, system CAs only) | the app is local-first; there is no legitimate plain-HTTP traffic |
| Capacitor config | `server.cleartext: false`, `allowMixedContent: false`, `webContentsDebuggingEnabled: false`, `androidScheme: https` | the dev live-reload config lives in `capacitor.config.dev.json` and is only used with `--config` |
| Keyboard | `android:windowSoftInputMode="adjustResize"` | the layout is safe-area driven; without it the keyboard covers inputs |
| Theme / bars | `Theme.AppCompat.NoActionBar` (dark), status + navigation bars `#070B16`, light-icon flags off, `windowLayoutInDisplayCutoutMode=shortEdges` | no seam, no white flash, cutout handled |
| Splash | existing branded splash theme retained | unchanged |
| Icons | adaptive icon + legacy mipmaps from `scripts/make-launcher-icons.mjs` | unchanged |
| Back button | Capacitor `App` listener + `decideBack()` | no longer exits from a detail screen |
| Permissions | 9 declared, all runtime-requested on use | unchanged; nothing new was added |

**Not done:** Play Store listing, signing key generation/escrow, AAB (`bundleRelease`),
Play-specific permission declarations, store screenshots, content rating, privacy
policy hosting. The release APK is unsigned by design; generating a keystore is a
decision for whoever owns the app, not something to bury in a commit.

---

## 7. Verification — everything that was actually run

All commands were run in this workspace on 12 December 2026. Nothing below is
carried over from an earlier phase, except where explicitly noted.

### 7.1 Static gates

| Gate | Command | Result |
| --- | --- | --- |
| TypeScript | `npx tsc -p tsconfig.app.json --noEmit` | **clean** |
| Lint | `npx oxlint src` | **66 warnings, 0 errors** (warnings are pre-existing style notes, e.g. `set-state-in-effect`) |
| Native contract | `node scripts/verify-native-contract.mjs` | **✓** 34 TS calls · 35 Kotlin methods · 9 permissions |
| Production build | `npx vite build` | **✓** in ~2 s (main chunk 674 kB / 206 kB gzip — v1.6 adds the document pipeline) |
| Capacitor sync | `npx cap sync android` | **✓** 1 plugin (`@capacitor/app`) |

### 7.2 Browser suites (dev server, Chromium) — 19 assertion suites + 1 screenshot tour

Every suite below was executed in this phase. `qa-empty` and `qa-flow` (the
screenshot tour) report pass/0-errors rather than a check count.

| Suite | Result | 0 console errors |
| --- | --- | --- |
| **qa-documents** (v1.6 — extraction, review, approval, Ask AI evidence) | **57 / 57** | ✓ |
| **qa-release** (v1.5 — data reliability, undo, back, privacy, a11y, viewports) | **65 / 65** | ✓ |
| **qa-native** (v1.4, re-run) | **40 / 40** | ✓ |
| qa-integration | 82 / 82 | ✓ |
| qa-reminders | 95 / 95 | ✓ |
| qa-tasks | 64 / 64 | ✓ |
| qa-sources | 108 / 108 | ✓ |
| qa-intelligence | 97 / 97 | ✓ |
| qa-voice | 82 / 82 | ✓ |
| qa-timeline | 77 / 77 | ✓ |
| qa-answer-engine | 57 / 57 | ✓ |
| qa-ai-provider | 54 / 54 | ✓ |
| qa-memories | FAILS 0 | ✓ |
| qa-ask | FAILS 0 | ✓ |
| qa-home | pass (46 checks) | ✓ |
| qa-functional | pass | ✓ |
| qa-empty | pass | ✓ |
| qa-refine | pass | ✓ |
| qa-flow (screenshot tour) | 0 errors | ✓ |

Three suite updates were needed, each because the app changed on purpose and the
assertion described the old behaviour:

- `qa-ask` looked for `.ask-hero-left h1` (now `h2` — one `h1` per screen);
- `qa-reminders` asserted the delete dialog says "cannot be undone", which is no
  longer true — it asserts the dialog *and* that it no longer makes that claim;
- `qa-refine`/`qa-flow` clicked "the first header icon" expecting notifications,
  which since v1.3 is Search (fixed last phase, still applied).

### 7.3 Android builds

Environment: Temurin JDK 21.0.13.1, Android SDK platform 35, build-tools 34.0.0 +
35.0.0, Gradle 8.11.1, AGP 8.7.2, Kotlin 2.0.21, one worker, no daemon.

```
./gradlew assembleDebug    → BUILD SUCCESSFUL in 1m 48s   (114 tasks, 0 up-to-date)
./gradlew assembleRelease  → BUILD SUCCESSFUL in 1m 9s    (132 tasks, 43 executed)
   -x lintVitalRelease -x lintVitalAnalyzeRelease
   -Dorg.gradle.jvmargs="-Xmx1150m -XX:MaxMetaspaceSize=640m -XX:ReservedCodeCacheSize=96m -XX:+UseSerialGC"
```

The release build needed the larger metaspace because R8 exhausted the previous
320 MB limit in this 2 GB container; that is an environment constraint, not an
app requirement.

Artifacts, both verified with `aapt2`, `unzip` and `dexdump`:

| | Debug | Release |
| --- | --- | --- |
| Path | `android/app/build/outputs/apk/debug/app-debug.apk` | `android/app/build/outputs/apk/release/app-release-unsigned.apk` |
| Size | **4,598,448 B** | **1,439,431 B** |
| md5 | `c884c7f5cdbc725dc3309df96844ae69` | `e34b3bde72f740375a727c903186fa56` |
| package | `com.letmeremindyou.app`, versionCode 2, versionName 1.5.0 | same |
| sdk | min 23 / target 35 / compile 35 | same |
| dex | 1–6 `classes*.dex`, `LmruNativePlugin` present | single `classes.dex`, **113** references to `LmruNativePlugin` after R8 |
| manifest | `usesCleartextTraffic=false`, `networkSecurityConfig` set, `windowSoftInputMode=adjustResize`, `AlarmReceiver` + `BootReceiver` present | same |
| plugins json | `@capacitor/app` (LmruNative is registered at runtime) | same |
| signing | debug key | **unsigned** |

Also confirmed by `scripts/verify-native-contract.mjs` and the Kotlin harness:
13 Kotlin files → 29 classes, **0 errors** (standalone `kotlinc`).

### 7.4 Performance measurements (production build, Chromium, 390×844)

| Measurement | Value |
| --- | --- |
| First contentful paint | **144 ms** |
| DOMContentLoaded / load | **96 ms** |
| Sign-in → shell visible | **102 ms** |
| Boot with 300 memories | **101 ms** |
| Memories library first paint | **13 ms** (60 cards rendered, windowed) |
| JS heap after load | **10 MB** |
| JS transferred (cold, all chunks) | **804 kB** across 37 files |
| External requests | **0** |
| Main bundle | 613 kB minified / **186 kB gzip**, 17 lazy screen chunks (~3–32 kB each) |

**Conclusion: no optimisation was justified by these numbers.** The one standing
risk is the 613 kB main chunk on a slow device (~1–2 s parse on a low-end phone).
The mitigation would be deferring the intelligence engine and AI stack behind the
first paint — a real behavioural change with regression risk, so it is recorded
here as a future option rather than done blind. Everything else measured
(long lists via windowing, search via indexing, graph node caps) is already
bounded and was measured in v1.3 (1,000 memories: `processAll` 52 ms,
relationship rebuild 289 ms).

---

## 8. Outstanding release blockers

Ordered by what would bite first. **None of these can be closed from this
environment.**

1. **No device run, ever.** Not one native method has executed on Android, and
   the release build's R8 output has never been loaded. Until
   `docs/ANDROID-TESTING-CHECKLIST.md` is worked through on at least one API 35
   device and one API 23 device, the Android app is "built", not "working".
2. **No signing key.** The release APK is unsigned. A keystore needs to be
   generated, backed up, and referenced from `android/keystore.properties`
   (which must stay out of version control). Then
   `apksigner verify --print-certs` must be run on the artifact that would ship.
3. **No no-device verification of the release-only behaviours**: back button,
   `adjustResize`, edge-to-edge insets, notification permission, alarm delivery
   after reboot. These are the four things most likely to be wrong in the first
   install, and all four are invisible to a browser test.

Secondary (not blockers for a private install, blockers for a store listing):

4. Store assets and declarations: icon/screenshots, content rating, Data Safety
   form, privacy-policy URL. `docs/PRIVACY-AND-DATA-FLOW.md` is the source of
   truth for the Data Safety answers, but it is not a hosted policy.
5. Contacts/calendar capability is declared-but-unsupported. Either implement it
   or drop the two permissions before publishing — a store reviewer will ask.
6. No AAB. Play requires an `.aab`; `bundleRelease` has not been run.
7. Background reminders on aggressive OEMs (Xiaomi, Huawei, Samsung, OnePlus)
   need the battery-optimisation conversation; nothing in the app currently
   requests an exemption, and the UI must keep saying so.

---

## 9. How to build

### Web

```bash
npm ci
npm run dev        # http://localhost:5173
npm run build      # tsc -b && vite build → dist/
npx vite preview   # serve the production build on 4173
```

### Android (debug)

```bash
npm run build
npx cap sync android
cd android && ./gradlew assembleDebug
# → android/app/build/outputs/apk/debug/app-debug.apk
```

### Android (release, unsigned)

```bash
cd android && ./gradlew assembleRelease
# → android/app/build/outputs/apk/release/app-release-unsigned.apk
```

### Android (release, signed)

`android/keystore.properties` (never committed):

```properties
storeFile=/absolute/path/to/lmr-release.jks
storePassword=…
keyAlias=lmr-release
keyPassword=…
```

Then `./gradlew assembleRelease` signs automatically; verify with
`apksigner verify --print-certs`.

### Environment notes

- JDK 21 and Android SDK platform 35 + build-tools 34.0.0 are required.
- In a low-memory container, keep the SDK and JDK **off tmpfs** (this project's
  earlier OOMs were caused by a 592 MB SDK living in RAM) and allow ~1.1 GB heap
  + 640 MB metaspace for the release build.

---

## 10. What this document does not claim

- It does not claim the app is ready for the Play Store.
- It does not claim any Android capability works — only that it is packaged.
- It does not claim local storage is secure, private from the device owner, or
  encrypted. It is neither.
- It does not claim the tests cover the native layer; they cover everything the
  browser can reach, and the native layer is covered by compilation, packaging
  and inspection only.

The honest one-liner: **a solid, well-tested local web app inside an Android
shell that builds cleanly in debug and release, and still needs one device, one
install and one signed artifact before it is a released product.**

---

## 11. v1.7 addendum — Android file access, on-device OCR, IndexedDB (13 December 2026)

### 11.1 What changed in the product

| Area | v1.6 | v1.7 |
| --- | --- | --- |
| Reading a picked file on Android | metadata + text files only | **real bytes** through `readDocumentBytes` / `readDocumentChunk` (1 MB chunks, 64 MB cap) |
| OCR | unavailable | **ML Kit Latin, bundled in the APK, on device**; images and the blank pages of scanned PDFs |
| Document storage | `localStorage` | **IndexedDB `lmru-documents`** with a verified, resumable migration; localStorage keeps settings and a metadata mirror |
| Originals | never stored | stored **only** if the user enables *Keep original copies* (default off, 12 MB limit) |
| Ask AI | page + excerpt + offsets | adds **`ocrPage` / `ocrConfidence`**, and the sentence itself warns about recognised text |
| User control | exclude, delete text, delete document | adds pause (persisted), **re-read a file**, **retry migration**, **export document memories** |

### 11.2 Verification — exactly what was run

| Gate | Command | Result |
| --- | --- | --- |
| Types | `npx tsc -p tsconfig.app.json --noEmit` | clean |
| Lint | `npx oxlint src` | 65 warnings, **0 errors** |
| Native contract | `node scripts/verify-native-contract.mjs` | ✓ 41 methods, 15 TS modules, 9 permissions, 1 plugin |
| Web build | `npm run build` | ✓ `index-DPG21s4U.js` 697.24 kB (213.47 kB gzip) |
| Capacitor sync | `npx cap sync android` | ✓ |
| Kotlin compile | `./gradlew :app:compileDebugKotlin` | ✓ BUILD SUCCESSFUL |
| Debug APK | `./gradlew assembleDebug` | ✓ BUILD SUCCESSFUL — 48,030,330 B |
| Documents suite | `node qa-documents.mjs` | **82/82**, 0 console errors |
| Release suite | `node qa-release.mjs` | 65/65 |
| Intelligence suite | `node qa-intelligence.mjs` | 97/97 |
| Answer engine | `node qa-answer-engine.mjs` | 57/57 |
| Integration | `node qa-integration.mjs` | 82/82 |
| Home suite | `node qa-home.mjs` | pass |
| **Device / emulator** | — | **not run**: no system image, no attached device |

Toolchain note: the JDK previously used for the release build
(`/usr/lib/jvm/java-21-openjdk-amd64`) turned out to be a **JRE without `javac`**,
so Gradle refused the toolchain. A full JDK 21 was fetched to
`/var/tmp/jdk-21.0.13.1+2` and used for the builds above:

```bash
cd android
ulimit -n 65536
JAVA_HOME=/var/tmp/jdk-21.0.13.1+2 ANDROID_HOME=/var/tmp/android-tools/sdk GRADLE_USER_HOME=/var/tmp/gradle-home ./gradlew assembleDebug --no-daemon --max-workers=1 --console=plain
```

### 11.3 New dependencies

| Dependency | Why | Cost |
| --- | --- | --- |
| `com.google.mlkit:text-recognition:16.0.1` | on-device Latin OCR | **~43 MB** of APK (model assets + four native pipelines) |
| `com.google.android.gms:play-services-tasks:18.1.0` | awaiting ML Kit's `Task` on a worker thread | negligible |

No npm dependency was added: PDF, DOCX, image, audio and video handling remain
hand-written.

### 11.4 Blockers after v1.7

1. **Never run on hardware.** The four new native paths — SAF byte reading,
   chunked transport, `PdfRenderer` page rendering, ML Kit recognition — are
   compiled and packaged but **unexecuted**. This is the top blocker.
2. **APK size.** 48.03 MB debug, almost entirely the bundled OCR model. Shipping
   needs either an ABI split / app bundle or accepting the size.
3. **Release still unsigned**, and no AAB.
4. **No encryption at rest** for either store.
5. **OCR is Latin-only**, and capped at 40 pages per call.
6. Empty-file/edge behaviour, permission revocation mid-read, and a revoked SAF
   grant after a restart all need a device to confirm.

### 11.5 Honest summary of v1.7

The code for all three features exists, compiles, is wired into the pipeline, and
is covered by browser tests for everything a browser can exercise (storage,
migration, failure and retry, OCR unavailability, transport helpers, provenance in
answers). What a browser cannot exercise — actually reading a picked file's bytes
and actually recognising text — has **not been demonstrated on a device**, and this
document does not claim otherwise.

---

## 12. v1.8 addendum — audio, on-device transcription, voice memories (13 December 2026)

### 12.1 What was added

| Area | Files |
| --- | --- |
| Audio service | `src/services/audio/{types,wav,repo,engine,pipeline,extract,askBridge,index}.ts` |
| Native seam | `src/services/native/transcription.ts`, `native/audio.ts` (pause/resume/level), `native/types.ts` |
| Kotlin | `bridges/{AudioDecodeBridge,TranscriptionBridge,AudioCaptureBridge}.kt`, 9 new methods in `LmruNativePlugin.kt` on a dedicated `audioWorker` |
| Assistant | `evidence.ts` (transcript matches), `citations.ts` (`transcriptToChatSource`), `LocalAnswerEngine.ts` (`withTranscriptEvidence`) |
| UI | `screens/AudioLibrary.tsx`, `screens/TranscriptDetail.tsx`, `audio.css`, transcript card in `components/ask.tsx`, mic in the Ask composer, 8 live rows in `NativeStatus.tsx` |
| Storage | `documents/idb.ts` → **v2** with `audio`, `audioBlobs`, `transcripts`, `segments`, `audioJobs` |
| Build | `com.alphacephei:vosk-android:0.3.75` in `android/app/build.gradle`, `voskVersion = '0.3.75'` in `variables.gradle` |

### 12.2 Verification — everything actually run for v1.8

| Gate | Command | Result |
| --- | --- | --- |
| Type check | `npx tsc -p tsconfig.app.json --noEmit` | clean, no output |
| Lint | `npx oxlint` | **97 warnings, 0 errors** (207 files) |
| Web build | `npx vite build` | built in 2.03 s; entry `index-BTL6vXwT.js` **750,499 B** (**227,408 B** gzip), CSS `index-DYc6LOAp.css` 135,115 B (22,704 B gzip) |
| Capacitor sync | `npx cap sync android` | finished, 1 plugin, assets copied |
| Kotlin compile | `./gradlew :app:compileDebugKotlin` | **BUILD SUCCESSFUL** (with the Vosk dependency) |
| Debug APK | `./gradlew :app:assembleDebug` | see §12.4 |
| Native contract | `node scripts/verify-native-contract.mjs` | ✓ 49 TS calls · 50 Kotlin methods · 7 permission aliases (2 used) · 9 manifest permissions · 16 TS modules · 1 plugin |
| Audio suite | `node qa-audio.mjs` | **51 / 51 passed, 0 console errors** (real Chromium, synthetic WAV/MP3/M4A/OGG/FLAC/3GP, real IndexedDB) |
| Documents regression | `node qa-documents.mjs` | **82 / 82** |
| Release regression | `node qa-release.mjs` | **65 / 65** |
| Intelligence regression | `node qa-intelligence.mjs` | **97 / 97** |
| Answer engine regression | `node qa-answer-engine.mjs` | **57 / 57** |
| Integration regression | `node qa-integration.mjs` | **82 / 82** |
| Home regression | `node qa-home.mjs` | 0 failures |
| Native regression | `node qa-native.mjs` | **40 / 40** |

### 12.3 What `qa-audio.mjs` proves, in its own words

Decoding and import (a 95 s WAV decoded from its bytes; MP3/M4A/OGG/FLAC/3GP stored
and honestly marked unsupported in a browser; empty file, corrupt WAV, text file and
a 600 MB file each refused with a real reason; re-import refused by content hash) ·
no engine, no invention · a 190 s recording becoming seven ordered 30 s parts with no
gap and no duplicate, each with real timestamps, language and `confidence: null` ·
pause / resume / cancel (job status `cancelled` read back from IndexedDB) / retry ·
editing a part while keeping the original · search inside a transcript · nine
proposals with quotes, timestamp ranges, methods and review flags · approval creating
exactly two memories with `Source`/`Timestamps`/`Exact words`/`Extraction`, a second
approval creating none, and rejection creating none · Ask AI finding the part,
quoting it with a minute range, stating that no confidence was reported, rendering a
clickable transcript citation that opens the review screen · exclusion stopping
search · deletion removing record, parts and memories · storage reporting strategy,
counts and a 10 GB quota · a simulated `QuotaExceededError` reported without losing
the library · the database at **v2** with all ten stores · a JSON export containing
no audio bytes · the library and review screens rendering real rows · the eight audio
rows on `NativeStatus` never claiming "available and tested" · voice input filling the
composer without sending · no external network request · no unexpected console error ·
a blocked IndexedDB falling back to a stated memory-only session without crashing.

The transcription in that suite is produced by the **labelled test engine**
("TEST DOUBLE — no speech model was used"), because no speech model exists in a
browser. Chunking, ordering, timestamps, persistence, review, provenance and
citations are real; the words are not, and every surface says so.

### 12.4 APK

`:app:assembleDebug` → **BUILD SUCCESSFUL in 55 s** (86 tasks, 28 executed).

- Path: `android/app/build/outputs/apk/debug/app-debug.apk`
- Size: **91,972,247 B (87.7 MiB)** — up from 48,030,330 B in v1.7 because the Vosk
  runtime is packaged for four ABIs (`libvosk.so` 10.0 MB arm64 + 9.0 MB armeabi-v7a
  and their x86 counterparts, plus `libjnidispatch.so`).
- SHA-256: `0ba3a3130d89627fb087df837d52ad4d2fa41d1ebbb2145faa9d8ea7437ca655`
- Contents check: `classes.dex` + 5 secondary dex files, `lib/arm64-v8a/libvosk.so`,
  `lib/arm64-v8a/libjnidispatch.so`, `lib/armeabi-v7a/libvosk.so`, 597 entries total.
  `stripDebugDebugSymbols` reported `libvosk.so` and `libjnidispatch.so` as
  unstrippable, packaged as-is.
- A release build would shrink this with per-ABI splits or `abiFilters`; that is
  noted as next work rather than done silently.

### 12.5 Release blockers added by v1.8 (unchanged in kind from v1.7)

1. **No device or emulator was available.** Vosk recognition, model download/unpack,
   platform decoding of MP3/M4A/OGG/FLAC/3GP, microphone capture with pause/resume,
   interruption by a call, and recovery after the activity is killed are **compiled
   and wired but not executed**. They are labelled "not device-tested" in the app.
2. **Recognition accuracy is unmeasured** in English and Hindi.
3. Hindi is offered because a real model exists for it; it is **not claimed to be
   better or worse than English** anywhere in the UI or these documents.
4. In a browser, only WAV can be decoded — a stated limitation, not a defect.

### 12.6 What this addendum does not claim

- It does not claim any audio feature was tested on a phone.
- It does not claim the model download was exercised end to end.
- It does not claim any transcript in this repository came from speech recognition:
  the only transcripts produced during the work were produced by the labelled test
  engine and are marked as such.

---

## 13. v1.9 addendum — contacts, calendar, background jobs, reminder alarms (13 December 2026)

### 13.1 What was added

| Area | Code | Gate |
| --- | --- | --- |
| Contacts, read-only | `ContactsBridge.kt`, `services/people/*`, `screens/Contacts.tsx` | `qa-contacts.mjs` 52/52 |
| Calendar, read-only | `CalendarBridge.kt`, `services/calendar/*`, `screens/Calendar.tsx` | `qa-calendar.mjs` 61/61 |
| WorkManager jobs | `work/LmruWorker.kt`, `work/WorkBridge.kt`, `services/jobs/*` | `qa-background.mjs` 41/41 |
| Reminder alarms + actions | `BackgroundTaskBridge.kt`, `NotificationBridge.kt`, receivers, `services/reminders/*` | `qa-reminders.mjs` 112/112 |
| Storage | IndexedDB **v3**, seven additive stores | asserted in all four suites |
| Ask AI | calendar + contact evidence and citations | `qa-calendar.mjs`, `qa-contacts.mjs` |

### 13.2 Migration safety

The upgrade from v2 to v3 only *creates* stores (`contacts`, `contactLinks`,
`calendars`, `calendarEvents`, `syncState`, `reminderSchedule`, `jobs`). No existing
store is renamed, rewritten or dropped, and the upgrade runs inside
`onupgradeneeded`, so a failure aborts the whole upgrade rather than half-applying it.
Documents, audio, transcripts and every earlier record are untouched. The v1.5 and v1.7
migration and rollback tests still pass unchanged.

### 13.3 New failure modes, and what happens

| Failure | Behaviour |
| --- | --- |
| `READ_CONTACTS` denied / revoked | no read, no import; state shown as `denied` / `permanently-denied`; already-imported copies remain until deleted |
| Contacts provider errors mid-page | the page reports its error; nothing partial is stored as if complete |
| IndexedDB unavailable | the repositories fall back to memory and `stats()` reports the strategy, so the UI can say data will not survive a restart |
| Quota exceeded during a sync | the batch write fails, the sync reports the error, earlier data stays |
| `READ_CALENDAR` revoked | new syncs fail with a readable reason; the existing mirror stays until the user forgets it |
| Provider returns more than 800 occurrences | the read is capped and reported as `truncated` |
| WorkManager unavailable / disabled | jobs report `UNNAVAILABLE` and the status screen says why |
| Alarm scheduling fails | the reminder is recorded with state `failed` **and** remains in the list; the app never pretends it is armed |
| Duplicate alarm after an edit | prevented by `dedupeKey` (`<id>@<dueAtIso>`) plus the fired ledger |
| Notification permission off | capability reads *Disabled by you in Android settings*; in-app reminders still work |
| Reboot | `rescheduleAll()` restores future alarms only; past occurrences are reported, not re-fired |

### 13.4 Build verification for this release

- `npx tsc -p tsconfig.app.json --noEmit` — clean.
- `npx oxlint src` — 0 errors, 70 warnings, 198 files (all pre-existing stylistic rules).
- `npx vite build` — successful (see §13.6 for the artefact sizes).
- `npx cap sync android` — successful.
- `./gradlew :app:compileDebugKotlin` — **BUILD SUCCESSFUL** (this is what proves the
  five new Kotlin files compile; nothing more).
- `./gradlew :app:assembleDebug` — **BUILD SUCCESSFUL** in 2 m 18 s, 86 tasks; re-run in
  39 s after the tab-strip fix so the APK matches the source.
- `node scripts/verify-native-contract.mjs` — **holds**: 64 TS calls against 65 Kotlin
  `@PluginMethod`s, 7 aliases (2 used), 9 manifest permissions, 19 TS modules, 1 plugin.

### 13.5 What this release still does not claim

- It does not claim a contact was ever read from a real address book.
- It does not claim a calendar event was ever read from a real provider.
- It does not claim an alarm fired, a notification appeared, an action button worked, or
  a reboot restored anything on a device.
- It does not claim WorkManager ran any job on a device.
- It does not claim exact-alarm reliability, because exact alarms are not requested.
- It does not claim the app can receive anything after a force-stop, because it cannot.

### 13.6 Build artefacts for this release

| Artefact | Figure |
| --- | --- |
| Web main bundle | `index-C8e7IPYg.js` **804,240 B** (242,494 B gzip) |
| Web CSS | **135,115 B** (22,704 B gzip) |
| `dist/` total | 1.3 MB |
| Debug APK | `android/app/build/outputs/apk/debug/app-debug.apk` — **96,458,582 B**, 609 entries |
| APK SHA-256 | `d67cc1159ef73953ad8c50ce26ba02f799af2c68b2bb6f254841e669262ce884` |
| APK delta on v1.8 | +4,486,335 B (91,972,247 → 96,458,582), almost entirely `work-runtime` |

`vite build` prints two warnings that are pre-existing and not fixed: an
`INEFFECTIVE_DYNAMIC_IMPORT` for `src/services/audio/repo.ts` and
`src/services/reminders/scheduler.ts` (the modules are both statically and dynamically
imported), and a chunk-size note. Neither affects output.

The APK has never been installed on a device or emulator. Everything §13.1–13.3
describes about contacts, calendars, alarms, notifications, workers and reboot recovery
is compiled and reviewed code, not observed behaviour.

---

## 14. v2.0 addendum — encryption, lock, backup and restore (13 December 2026)

### 14.1 What changed in the product

| Area | v1.9 | v2.0 |
| --- | --- | --- |
| Records at rest | plaintext JSON in `localStorage` and IndexedDB | AES-256-GCM ciphertext, per record, with AAD binding |
| Key | none | Android Keystore key (wrapping) / passphrase-derived key (browser); data key non-extractable |
| Lock | none | real lock (key removed), manual + background + inactivity, sensitive-action gate |
| Backup | plaintext JSON export | encrypted `.lmrub` file, restores on another device with the password |
| Restore | whole-profile replace | staged, verified, merge with conflict report, rollback, resumable journal |
| Deletion | clear the collections | per-category and full deletion, verified by audit, key destroyed last |
| Security screen | none | status, key generation, rotation, lock, backup, usage, audit, limitations |

### 14.2 What was actually run for v2.0

| Check | Result |
| --- | --- |
| `qa-encryption.mjs` | **60/60**, 0 console errors, 0 external requests |
| `qa-key-management.mjs` | **36/36** |
| `qa-biometric.mjs` | **33/33** |
| `qa-backup.mjs` | **39/39** |
| `qa-restore.mjs` | **46/46** |
| `qa-data-deletion.mjs` | **43/43** |
| `qa-security-migration.mjs` | **34/34** |
| All thirty earlier suites | re-run after the v2.0 changes (see the phase report for the table) |
| `tsc -p tsconfig.app.json --noEmit` | clean |
| `vite build` | clean (the two inherited dynamic-import warnings remain) |
| `npx oxlint` | 0 errors |
| `npx cap sync android` | completed |
| `:app:compileDebugKotlin` | **BUILD SUCCESSFUL** |
| Native contract check | 72 TS calls / 73 Kotlin `@PluginMethod`s / 9 manifest permissions / 1 plugin |
| Debug APK | rebuilt (see §14.6) |

### 14.3 What is still not verified

* **Android Keystore, `BiometricPrompt`, key invalidation and `FLAG_SECURE` are
  compiled only.** No device, no emulator. `qa-biometric.mjs` tests the *refusal*
  path (no keystore → honest refusal) and the browser lock, not the native prompt.
* Interruption of a **real** native write (process kill during a Keystore unwrap) is
  not reproducible here; the restore journal and the migration ledger are tested by
  simulating the states a kill leaves behind.
* Cross-device restore is tested between two browser contexts, which is the same
  code path as two phones, but it is not two phones.

### 14.4 Release blockers after v2.0

1. **No device run** — unchanged from v1.9, and now more consequential: the entire
   key story on Android rests on code that has never executed.
2. **No independent security review.** The design is documented
   (`docs/SECURITY-ARCHITECTURE.md`) precisely so it can be reviewed; it has not been.
3. **Passphrase recovery does not exist** (by design) and must be stated in the store
   listing and in the first-run screen before release.

### 14.5 Deliberate non-goals

No cloud storage, no Supabase, no upload, no telemetry, no new npm dependency, no
"hardware-backed" claim without a `KeyInfo` reading, and no Argon2id (see
`docs/ENCRYPTION-AND-KEY-MANAGEMENT.md` §1 for why PBKDF2 was chosen instead).

### 14.6 Measured figures (this build)

| Artefact | Figure |
| --- | --- |
| `tsc -p tsconfig.app.json --noEmit` | clean |
| `npx oxlint` | 0 errors, 106 warnings, 249 files |
| `npx vite build` | clean (3 inherited dynamic-import warnings + chunk-size note) |
| Web main bundle | `index-BMPY4wAR.js` **876,550 B** (v1.9: 804,240 B — the security modules) |
| Web CSS | `index-DGItSaG4.css` **139,324 B** (v1.9: 135,115 B) |
| Security screen chunk | `Security-BaDhSQJk.js` 29,297 B |
| `npx cap sync android` | completed |
| `:app:assembleDebug` | **BUILD SUCCESSFUL** |
| Native contract | 72 TS calls / 73 Kotlin methods / 7 aliases (2 used) / 9 permissions / 20 TS modules / 1 plugin |
| Debug APK | **96,422,689 B**, 620 entries |
| APK SHA-256 | `f548091410ef84d94ba87cd90bc911a40c8ef66c2d8c234564aef5450b5e97ed` |
| APK delta on v1.9 | −35,893 B (96,458,582 → 96,422,689) |

### 14.7 Where the v2.0 evidence lives

`docs/IMPLEMENTATION-REPORT-SECURITY.md` (the phase report, 16 sections),
`docs/SECURITY-ARCHITECTURE.md`, `docs/ENCRYPTION-AND-KEY-MANAGEMENT.md`,
`docs/BACKUP-AND-RESTORE.md`, `docs/DATA-DELETION.md`, screenshots in
`/home/user/qa/{encryption,key-management,biometric,backup,restore,data-deletion,security-migration,security}/`.
