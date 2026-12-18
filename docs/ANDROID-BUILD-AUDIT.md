# Audit — Android implementation (Prompt 25, Phase 1)

**Version under audit:** v2.2 (the tree that produced the APK below) · **Date:** 15 December 2026
**Environment:** this container. No phone is attached, so every row below is a *code* finding. Anything
that only a phone can answer is marked **needs device** and is listed again in the verification report.

## 0. The one number that matters

`node scripts/verify-native-contract.mjs` → **72 TypeScript calls / 73 Kotlin `@PluginMethod`s / 7
permission aliases (2 used) / 9 manifest permissions, all accounted for.** The one unmatched Kotlin
method is `bridgeInfo`, which the TS layer reads through `collectNativeStatus()` rather than calling
directly. No TS call is missing from Kotlin: that is the failure mode that would crash at runtime.

## 1. What is in the Android project

| Area | File(s) | Lines | State |
| --- | --- | --- | --- |
| Capacitor config | `capacitor.config.json` (production), `capacitor.config.dev.json` (live-reload only) | — | production config has **no** `server.url`; the dev file must be passed explicitly |
| Gradle | `android/build.gradle`, `app/build.gradle`, `variables.gradle`, `gradle.properties` | — | AGP 8.7.2, Kotlin 2.0.21, Gradle 8.11.1, compile/target 35, min 23 |
| Plugin | `LmruNativePlugin.kt` | 1,201 | 73 `@PluginMethod`s, one plugin, `registerPlugin` in `MainActivity` |
| Bridges | `bridges/*.kt` | 4,367 | 20 bridge files (document bytes, OCR, audio, speech, transcription, contacts, calendar, notifications, background, secure storage, vault key, media, permissions, device info, URI support, results, ISO time) |
| Receivers | `receivers/*.kt` | 226 | `AlarmReceiver`, `NotificationActionReceiver`, `BootReceiver` |
| Work | `work/*.kt` | 362 | WorkManager jobs: `schedule-rearm`, `missed-reminders`, `integrity-check` |
| Manifest | `AndroidManifest.xml` | — | 9 permissions, every one explained inline; two hardening attributes |

## 2. Findings by the list the brief asked for

### 2.1 Capacitor configuration — **sound, with one trap that was checked**

`capacitor.config.json` declares `androidScheme: https`, `hostname: localhost`, `cleartext: false`,
`webContentsDebuggingEnabled: false`. A second file, `capacitor.config.dev.json`, points at
`http://10.0.2.2:5173` with `cleartext: true` — the emulator's route to a Vite dev server.

*Trap:* if that dev config were copied over `capacitor.config.json`, the release APK would try to load a
dev server that does not exist on the phone and show a blank screen. **Verified in this build:** the
APK's own `assets/capacitor.config.json` contains the production values (no `server.url`), so the trap
did not fire. This is worth re-checking after any live-reload session, and it is the first thing the
device test watches for (a blank first screen).

### 2.2 Gradle configuration — **memory-safe, and it had to be**

`gradle.properties` pins `-Xmx896m`, `MaxMetaspaceSize=320m`, `workers.max=1`, `parallel=false`,
`kotlin.compiler.execution.strategy=in-process`, `kotlin.incremental=false`. These are not defaults;
they are the settings that survive a 2 GB container. The file says so in a comment.

*Build-environment finding (new this phase):* the container's default JDK is a **JRE 21 without
`javac`**, and the only other JDK present is 11, which AGP 8.7 rejects. The first `assembleDebug`
failed with `Toolchain installation '/usr/lib/jvm/java-21-openjdk-amd64' does not provide the required
capabilities: [JAVA_COMPILER]`. Fixed by installing a Temurin JDK 21 into the build environment and
passing `-Dorg.gradle.java.home`. This is an environment fix, not a product change.

### 2.3 Kotlin plugin registration — **sound**

`MainActivity.java` (55 lines) registers `LmruNativePlugin` in `onCreate` before `super.onCreate`-style
webview setup, and sets the window flags (`FLAG_SECURE`) in the same place. Nothing else overrides
Capacitor's lifecycle.

### 2.4 Manifest permissions — **minimal and justified**

9 permissions: `READ_MEDIA_IMAGES/VIDEO/AUDIO`, `READ_CONTACTS`, `READ_CALENDAR`, `RECORD_AUDIO`,
`POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`, `INTERNET`. Deliberately absent and documented in the
file: `MANAGE_EXTERNAL_STORAGE`, `READ/WRITE_EXTERNAL_STORAGE`, `QUERY_ALL_PACKAGES`,
`ACCESS_FINE_LOCATION`, `READ_SMS`, `READ_CALL_LOG`, `SCHEDULE_EXACT_ALARM`.

*Consequence to state plainly:* reminders use **inexact** alarms (`setAndAllowWhileIdle`), so Android
may deliver them a few minutes late under Doze. The capability screen says "inexact" rather than
pretending, and the device test asks the user to allow a few minutes of slack.

### 2.5 Native bridge methods — **73 methods, 20 TS modules, contract holds**

Compared field by field by `scripts/verify-native-contract.mjs` (method names, permission aliases,
manifest entries). No signature mismatch found in this pass.

### 2.6 DocumentBytesBridge — **present, chunked**

`bridges/DocumentBytesBridge.kt` (224 lines) exposes `readDocumentBytes` and `readDocumentChunk`; both
were already on the contract. It reads through `ContentResolver` from the SAF URI, so no storage
permission is involved. *Needs device:* a real `content://` URI from a real picker.

### 2.7 OCR bridge — **present, ML Kit bundled Latin model**

`bridges/OcrBridge.kt` (319 lines): `ocrCapability`, `recognizeTextImage`, `ocrPdfPages`. The dependency
is `com.google.mlkit:text-recognition:16.0.1` (bundled model, not the Play-Services variant), so a phone
without Play Services can still OCR. *Needs device:* whether the model actually recognises a low-contrast
photo is a hardware and lighting question, not a compilation question.

### 2.8 Audio capture & speech — **capture is native, transcription is Vosk, model is not bundled**

`AudioCaptureBridge.kt` (197), `AudioDecodeBridge.kt` (410), `SpeechBridge.kt` (224),
`TranscriptionBridge.kt` (367); Vosk `0.3.75`. The model files are **not** in the APK — the search for
model assets inside the APK returns only strings, no model directory. That is intentional (the model is
installed separately) and it has a user-visible consequence the device test must check: **transcription
is unavailable until the model is installed, and the UI must say exactly that** instead of producing
invented text.

### 2.9 Contacts & calendar bridges — **present, permission-gated**

`ContactsBridge.kt` (259) with `contactsCapability`, `contactsCount`, `contactsPage`;
`CalendarBridge.kt` (286) with `calendarCapability`, `calendarList`, `calendarInstances`,
`calendarReminders`. Both are read-only and both must prompt at the point of use. There is no
`WRITE_CONTACTS` or `WRITE_CALENDAR` permission: the app cannot modify either.

### 2.10 Notification & alarm receivers — **three receivers, all `exported=false`**

`AlarmReceiver` fires on an `AlarmManager` PendingIntent and posts through
`NotificationBridge`. `NotificationActionReceiver` handles the snooze/done buttons **natively**, which
matters: the action works without the WebView being alive. `BootReceiver` handles `BOOT_COMPLETED`,
`MY_PACKAGE_REPLACED`, `TIME_SET` and `TIMEZONE_CHANGED`.

*Note for the P24 briefing alarm:* it is armed through the same `backgroundTaskBridge.schedule` path
with a fixed alarm id (`proactive_briefing`) and a dedupe key of `id@atIso`, so it re-arms by
replacement rather than stacking, and the boot receiver re-arms the ledger it writes. The P24 report's
"D: timezone/DST not handled" row is therefore too pessimistic for **reminders** (the boot receiver
handles `TIMEZONE_CHANGED`), and correct for the JS-side date maths only. This audit corrects that row.

### 2.11 WorkManager — **three unique jobs, no periodic work**

`work/LmruWorker.kt` (222), `work/WorkBridge.kt` (140). Kinds: `schedule-rearm`, `missed-reminders`,
`integrity-check`, all `uniqueWork` so a second enqueue replaces the first. **No periodic worker
exists**, which is why the P24 claim "no background scanning" is architectural rather than a setting.

### 2.12 Secure storage & Android Keystore — **Keystore-backed, software fallback refused in browser**

`SecureStorageBridge.kt` (138) / `VaultKeyBridge.kt` (431). The vault key is wrapped by a Keystore key
(`AES/GCM/NoPadding`), and the bridge reports `nativeSecureStore`, `hardwareBacked` and `algorithm`
rather than asserting strength. *Needs device:* whether `hardwareBacked` is true is a per-phone answer.

### 2.13 BiometricPrompt — **present, with an honest status ladder**

`VaultKeyBridge` exposes `biometricCapability` and the prompt. The status union is
`ok | no-hardware | none-enrolled | unavailable | security-update-required | lockout`; the lock screen
maps each to its own sentence. No prompt is ever shown without a user tap.

### 2.14 FLAG_SECURE — **set at startup; not readable from JavaScript**

Set in `MainActivity`. This is the one item where the audit must be blunt: **a JS-level probe cannot
see a window flag.** The verification harness therefore reports it as *blocked* with an explanation and
requires the human screenshot test as the actual proof. That is weaker than a runtime assertion, and
the report says so rather than colouring the row green.

### 2.15 BootReceiver — **present, four actions**

`BOOT_COMPLETED`, `MY_PACKAGE_REPLACED`, `TIME_SET`, `TIMEZONE_CHANGED`, all re-arming from the stored
schedule ledger. `exported=false`. *Needs device:* a reboot is the only proof.

### 2.16 Proactive briefing alarm — **one alarm, same path as reminders**

Fixed id, dedupe key, `notificationText(..., 'private')` by default. In a browser the bridge answers
`unsupported` and the screen prints that sentence verbatim.

### 2.17 Reminder scheduling — **inexact, deduped, mirrored**

`AlarmManager.setAndAllowWhileIdle`; a `dedupeKey` of `{id}@{dueIso}`; a schedule mirror row per reminder
with `alarmId`, `route` and `state`. Past occurrences are marked `overdue` rather than fired late.

### 2.18 Encrypted IndexedDB — **documents live in IndexedDB, sealed**

`src/services/documents/idb.ts` stores document records and bytes; under the vault every value is
sealed before it is written. The QA suites assert that a deleted document leaves no readable trace.

## 3. Problems found in this audit

| # | Finding | Severity | Action |
| --- | --- | --- | --- |
| A1 | Container JDK 21 has no `javac`; AGP 8.7 needs a compiler | build-blocking | installed Temurin 21, passed `org.gradle.java.home` (environment only) |
| A2 | `versionCode 2 / versionName 1.5.0` still described a phase four releases old | release hygiene | bumped to `versionCode 3 / versionName 2.2.0` (verified in the APK) |
| A3 | The v2.0 APK predates P24's proactive assistant entirely | release blocking | rebuilt; the new bundle and its strings are verified inside the APK |
| A4 | The P24 report's DST row understated the reminder path (the boot receiver handles `TIMEZONE_CHANGED`) | documentation | corrected in this document and in the verification report |
| A5 | `capacitor.config.dev.json` is one `cp` away from shipping a dev-server build | latent | verified absent from this APK; called out in the install guide |
| A6 | No in-app way to run device tests existed at all | gap vs. Prompt 25 | added the Device verification screen (58 tests, 9 automatic) |
| A7 | Transcription model is not bundled, so the voice path fails until installed | expected, but silent if untested | the checklist makes the user look for the *stated limitation*, not a transcript |

Nothing was changed in Kotlin, in the manifest, in `gradle.properties` or in any receiver: the native
layer compiled and the contract held, so the standing rule applied — do not modify working native code.

## 4. What only a phone can answer

These are the audit items that no amount of reading settles, and they are exactly what the harness and
the checklist exist for: Keystore hardware-backing, real biometric prompt behaviour (success, cancel,
failure), FLAG_SECURE against the screenshot shortcut, notification delivery with the app closed, alarm
survival across a reboot, SAF content-URI reads, ML Kit recognition quality, Vosk with a real model,
contacts/calendar reads against a real provider, and battery/Doze behaviour. All are marked **E** (not
tested) in `docs/ANDROID-REAL-DEVICE-VERIFICATION.md` until the user reports them.
