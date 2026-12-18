# Implementation report — Android real-device work (P25)

**Contract:** #25 · **Delivered:** 15 December 2026 · **Version:** 2.2.0 (versionCode 3) ·
**Artefact:** `artifacts/lmru-2.2.0-debug.apk` (superseded — the current artefact is `artifacts/lmru-2.3.0-dev.apk`)

---

## 0. What was asked, and the honest one-line answer

The ask was to get this app *onto a real Android phone*, prove it builds and installs as a native app,
audit what the native layer actually claims, and produce the material a human tester needs — without
pretending anything is verified that isn't.

**Answer:** the build is real, packaged, inspectable and installable; the native contract is audited;
and the app now contains a 58-test verification harness that records the phone's own evidence and exports
a redacted report. **No physical device was available, so zero tests have been run on hardware.** That
gap is documented in `docs/DEVICE-VERIFICATION-STATUS.md` (A = 0, B = 0, C = 10, D = 8, E = 40) rather
than papered over.

---

## 1. Acceptance items

Each item is marked **PASS** (done and evidenced), **PASS, caveated** (done, with a limitation stated), or
**NOT VERIFIED** (cannot be claimed without hardware).

### 1. A debug APK built from the current source tree — PASS

`./gradlew assembleDebug` → BUILD SUCCESSFUL in 4 m 17 s.

- `android/app/build/outputs/apk/debug/app-debug.apk` = 45,108,905 B, copied to
  `artifacts/lmru-2.2.0-debug.apk`.
- SHA-256 `2875219cf096b17dd24d82a2b3c37c0f3bda3e0897611da836cc7ed63ec06440`.
- Built after the P25 screen, runner, CSS and route were in the tree: the bundled JS
  (`assets/public/assets/index-DgpstaZg.js`, 1,015,480 B) contains the string `Device verification`, and
  `index-Dl3DWik5.css` (154,054 B) matches the build output.
- Debug-signed (`CN=Android Debug`), minSdk 23, target/compileSdk 35.
- **Phones only, by construction:** `ndk { abiFilters 'arm64-v8a', 'armeabi-v7a' }`. The first build of
  this phase was a universal APK at 89,794,387 B, of which roughly 43 MB was x86/x86_64 copies of the
  ML Kit OCR pipeline and the Vosk engine — code that only a desktop emulator can load. Dropping them
  changed no app code and no packaged asset (the JS and CSS bundles are byte-identical:
  `index-DgpstaZg.js` 1,015,480 B, `index-Dl3DWik5.css` 154,054 B), and the APK is now 45,108,905 B.
  **Consequence to state honestly:** this build will not install/run on an x86 or x86_64 emulator.

### 2. Version identity that upgrades over anything previously installed — PASS

`versionCode 3`, `versionName "2.2.0-debug"`, confirmed by `aapt2 dump badging` on the built APK. The
earlier build (`1.5.0`, versionCode 2) is superseded and is not the artefact offered for install
(audit finding A3). Version is also visible in-app at Profile → Native status, so a tester can confirm
which build they are holding.

### 3. The packaged app carries the production config, not the dev config — PASS

Inside the APK, `assets/capacitor.config.json` is the production file: `https` scheme,
`cleartext: false`, `webContentsDebuggingEnabled: false`, and **no `server.url`**. The dev config
(`capacitor.config.dev.json`, pointing at `10.0.2.2:5173`) exists in the repo but is **not** what
`cap sync` copies. This was the highest-risk packaging trap (audit A5) and it is verified absent, not
assumed.

### 4. The JS↔native contract is intact — PASS

`node scripts/verify-native-contract.mjs` → `✓ native contract holds`.

- 72 TypeScript call sites ↔ 73 Kotlin `@PluginMethod`s (the extra method is a native-side helper),
  20 bridge modules (4,367 lines), 7 permission aliases in the bridge, 2 permissions used by Android
  itself, 9 manifest permissions — all accounted for.
- No native source was modified in this pass. The only Android-side change was the version bump.

### 5. Permissions are minimal and feature-scoped — PASS, caveated

The **app's own manifest declares nine**: `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `READ_MEDIA_AUDIO`,
`READ_CONTACTS`, `READ_CALENDAR`, `RECORD_AUDIO`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`,
`INTERNET`.

The **packaged APK contains fifteen**, because six arrive in the manifest merge from libraries rather than
from this app: `USE_BIOMETRIC` and `USE_FINGERPRINT` (from the AndroidX biometric prompt), `WAKE_LOCK`
and `FOREGROUND_SERVICE` (WorkManager), `ACCESS_NETWORK_STATE` (Capacitor/WebView plumbing), and
`com.letmeremindyou.app.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` (a self-scoped permission Android's
`androidx.core` adds for its own exported-receiver accounting). This distinction was under-stated in the
first version of this report — `aapt2 dump badging` on the actual APK is the number that counts, and it
says 15. None of the six is requested at runtime, and none grants access to user data.

- Contacts and calendar are **read-only** — no write permission is requested.
- `allowBackup=false` and `usesCleartextTraffic=false` are both set.
- **`SCHEDULE_EXACT_ALARM` is deliberately not requested**, so alarm delivery is inexact by design.
- **Caveat:** `INTERNET` is present. It is retained only so a dev build can live-reload; the release
  config has no server, and cleartext is blocked. A reviewer will still see the permission and is
  entitled to ask about it. That question has an answer, but the permission is real.

### 6. A non-developer install guide — PASS

`docs/INSTALL-AND-FIRST-RUN.md`: exact file path, size, SHA-256, package id and version; how to get the
file onto the phone; the unknown-sources toggle; the Play Protect warning; first run (empty by default,
demo data clearly labelled, vault before real records); how to check the installed version two ways; how
to collect diagnostics; how to report a crash; how to uninstall safely; and the two phone settings
(battery optimisation, DND) that change reminder behaviour.

It also states explicitly: **do not use "Clear app data" as a troubleshooting step** — it destroys both
the records and the evidence.

### 7. First run is honest about state — PASS

No fabricated records on first launch. Two explicit paths: **Explore with DEMO sample data** (labelled,
removable) or a blank library with a `+` button. Vault setup is offered before anything real is saved, and
the UI states there is no recovery if the passphrase is lost.

### 8. Every native claim has a test, in the app — PASS

`src/services/deviceVerify/catalog.ts`: **58 tests** across 8 phases (vault, documents, audio, people,
reminders, lifecycle, privacy, product) — 9 automatic, 49 human, 3+ destructive. Every entry carries
title, steps, expected result and severity, so a tester never has to guess what "correct" means.

`src/screens/DeviceVerify.tsx` (≈470 lines) exposes it at **Profile → Device verification**: environment
banner, counts, collapsible phase groups, per-row Run for automatic tests, a detail sheet with
steps/expected, manual verdict buttons, and report export.

### 9. Automatic probes tell the truth — PASS

`src/services/deviceVerify/runner.ts` probes real APIs (`biometricStatus`, `vaultStatus`,
`NativeStatus`, audio capability, permission state, worker registrations), and every probe records the
environment it ran in.

- In a browser: `vault.keystore` → **Unsupported**, `vault.biometric-available` → **Unsupported**,
  `env.identity` → *"Running in a web browser — this is not device evidence."*
- A browser result can therefore never masquerade as device evidence. Confirmed by the QA suite.

### 10. No default passes; a human must be the source of a human verdict — PASS

- Unrun tests read "Not run".
- `runOne()` throws on a manual test; `recordManualResult()` throws on an automatic one.
- Manual verdicts are stamped `source: 'user'` with a timestamp.
- Verdicts persist across reload **and** across a real vault lock/unlock cycle (verified in QA).

### 11. Destructive tests are gated — PASS

Destructive tests (vault rotation, delete cascade, key rotation paths) cannot be marked passed until the
tester confirms a backup was taken; the confirmation is a separate explicit step, and the recorded note
is forced to include "…with a backup taken first." So a destructive "pass" in the report always carries
proof that the tester was warned.

### 12. The exported report is redacted and self-describing — PASS

`buildReport()` emits an allowlist only: `kind, version, generatedAt, environment, environmentLabel,
device, vault, counts, tests, withheld, statement`. Manual test names and free-text notes are included;
**record content is not**.

Verified by canary in QA: `CANARY-MEMORY-TEXT-7f3a`, `canary@example.com` and
`canary-passphrase-never-exported` do not appear anywhere in the serialised report (checked over object
*keys* as well as values). The report also contains a `withheld` list naming what was deliberately
excluded, and a `statement` that changes with the environment — in a browser: *"Generated in a browser.
No result in this file is physical-device evidence."*

### 13. Gates are green at delivery — PASS

Re-run at the time of writing:

| gate | result |
| --- | --- |
| `tsc -p tsconfig.app.json --noEmit` | exit 0, no output |
| `oxlint src` | 75 warnings, **0 errors** |
| `vite build` | success — `index-DgpstaZg.js`, `index-Dl3DWik5.css` |
| `cap sync android` | success, production config |
| `gradlew assembleDebug` | BUILD SUCCESSFUL |
| `verify-native-contract.mjs` | ✓ holds |
| `qa-device-verify.mjs` | **49 checks, 49 PASS, 0 FAIL** (~20 s) |
| all 43 suites, run end to end for this report | **2,034 PASS lines, 0 FAIL, every suite exit code 0, "console errors: 0" in all 29 suites that report it** (~22 min wall clock) |

### 14. A verification status that classifies every claim — PASS

`docs/DEVICE-VERIFICATION-STATUS.md` defines A–F, then states the counts without softening:
**A (physical device) = 0, B (emulator) = 0** — the emulator is *unavailable* in this environment, not
"not attempted" — C (browser) = 10, D (static/compile) = 8, E (needs a phone) = **40**. Each E test is
listed with what the phone must show.

### 15. A non-developer test checklist — PASS

`docs/DEVICE-TEST-CHECKLIST.md`: 30 numbered groups covering all 58 tests, in the order a person should
do them, with ★ marking the ten that matter most. For each: what to open, what to tap, the exact sample
text to type, what should happen, and what to report. Disposable sample data only (`TEST vault canary`,
`Test Person LMRU`, `Test Event LMRU`, `TEST reminder A/B/C`). No terminal, no developer options except
one settings toggle. Plus what to send back, and an explicit "never send your passphrase" line.

*(The older `docs/ANDROID-TESTING-CHECKLIST.md` is retained but now marked superseded at the top, so the
two cannot be confused.)*

---

## 2. Release readiness

| dimension | state |
| --- | --- |
| Code complete for the 25 contracts | yes |
| Compiles and packages | yes (D) |
| Web layer tested | yes (C — 43 suites, 0 failures) |
| Native contract consistent | yes (D) |
| Installable on a phone | **very likely** — APK is valid, badging is correct, config is production |
| Behaviour on a phone | **unverified** (E — 40 tests) |
| Fit for distribution | **no** — debug-signed, no release keystore, no R8 pass, no store listing |

**Verdict: ready to hand to a tester, not ready to claim "works on a phone".** The next pass moves rows
from E to A, and the app now collects that evidence itself.

## 3. What the next 45 minutes should produce

1. Install from `artifacts/lmru-2.2.0-debug.apk` (guide: `docs/INSTALL-AND-FIRST-RUN.md`).
2. Open **Profile → Device verification → Run 9 automatic checks → Copy report**. That one message
   converts 9 rows and tells me the ROM, the API level, and whether the bridge is live.
3. Run the starred tests in `docs/DEVICE-TEST-CHECKLIST.md` — vault, notifications (A/B/C/D/E), one
   PDF, one recording, one contact, screenshots, and the whole-app smoke test.
4. Send the report plus Passed/Failed/Blocked/Unsupported per test.

## 4. Caveats a reviewer should read

1. **Zero hardware evidence.** Every "works on the phone" claim is pending.
2. **Alarms are inexact** (no `SCHEDULE_EXACT_ALARM`). Late delivery on aggressive OEMs is expected.
3. **`INTERNET` remains** in the manifest for dev live-reload, with cleartext disabled and no server URL.
4. **Vosk speech model is not bundled** (audit A7). Transcription may report "model not installed"; the
   checklist treats that as a pass-with-limitation and a **fabricated transcript as a failure**.
5. **`FLAG_SECURE` proof is human-only** — the JS layer cannot observe it. Code and manifest support it;
   only a screenshot attempt on a phone demonstrates it.
6. **Debug signing** means Play Protect warns, and the APK is not distributable.
7. **No native source modified** in this pass beyond the version bump, so the audit describes the same
   code the APK contains.

## 5. Files added or changed in this pass

| path | what |
| --- | --- |
| `src/services/deviceVerify/catalog.ts` | 58-test catalogue, 8 phases, types and labels |
| `src/services/deviceVerify/runner.ts` | automatic probes, manual recorder, redacted report builder |
| `src/screens/DeviceVerify.tsx` | the verification screen |
| `src/index.css` | `.dv-*` styles (~430 lines) |
| `src/App.tsx`, `src/context/AppContext.tsx`, `src/screens/Profile.tsx`, `src/services/index.ts` | route, view type, Profile row, QA facade `window.__lmruDeviceVerify` |
| `qa-device-verify.mjs` | 49-check suite for the harness |
| `docs/ANDROID-BUILD-AUDIT.md` | Phase 1 audit (contract, manifest, 73 methods, findings A1–A7) |
| `docs/INSTALL-AND-FIRST-RUN.md` | install + first run for a non-developer |
| `docs/DEVICE-TEST-CHECKLIST.md` | the 30-group test script |
| `docs/DEVICE-VERIFICATION-STATUS.md` | A–F classification and counts |
| `docs/IMPLEMENTATION-REPORT-ANDROID-DEVICE.md` | this report |
| `artifacts/lmru-2.2.0-debug.apk` | the build to install |
