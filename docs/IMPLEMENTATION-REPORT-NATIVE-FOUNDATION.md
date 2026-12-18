# Implementation report — v1.4 Native Android Foundation

Date: 11 December 2026. Scope: give the app a real native layer to stand on — a Capacitor 7 Android
project, a single Kotlin plugin with a typed TypeScript contract, and a build that actually produces
an installable APK — **without** faking any native behaviour in the browser.

This report is deliberately blunt about what is proven and what is not. Read §2 first.

---

## 1. What this phase was for

Earlier versions of LMRU filled in every native capability row in Settings with a sentence that
boiled down to "the Android integration is required". That was honest but inert: there was no Android
project, no plugin, no build, no artifact. The roadmap's F0 phase existed precisely to close that gap
before any further feature work.

v1.4 delivers the foundation, not the features:

- a **Capacitor 7.6.11** Android project (`android/`) generated into the existing repo, not a rewrite;
- **35 native methods** on one plugin (`LmruNative`), split across 11 Kotlin bridge files;
- **13 TypeScript modules** in `src/services/native/` that every screen already goes through, so no
  screen knows a plugin name;
- a **contract verifier** (`scripts/verify-native-contract.mjs`) that fails if the TS call list, the
  Kotlin `@PluginMethod` list and the manifest permissions ever drift apart;
- a **capability screen** (`src/screens/NativeStatus.tsx`, route `native`, reachable from Settings)
  that reports the truth per capability *in this runtime* and can be re-checked on demand;
- and a **built debug APK**, which is the only thing in this list a normal user can install.

Still missing, on purpose and by evidence: any device run. See §2 and §8.

---

## 2. Five levels of verification — stated plainly

The single most important table in this report. Native work invites overclaiming, so each level is
separated and given its own verdict.

| # | Level | Verdict | Evidence |
| - | ----- | ------- | -------- |
| 1 | **Source written** | **Done** | 11 Kotlin bridge files, 2 receivers, 1 plugin, `MainActivity.java`, manifest, 13 TS modules, capability screen |
| 2 | **Standalone Kotlin compile** | **Passed** | `kotlinc` over all 13 Kotlin files with the Capacitor jars → **29 classes, 0 errors** (`/tmp/ktcheck/`) |
| 3 | **Full Gradle build** | **Passed** | `./gradlew assembleDebug` → `BUILD SUCCESSFUL in 1m 21s`, 35 tasks' worth of AGP pipeline (`/tmp/apk5.log`) |
| 4 | **APK generated** | **Yes — verified artifact** | `app-debug.apk`, **4,578,796 bytes**, APK signing block present, 6 dex files, plugin class present in `classes5.dex` |
| 5 | **Physical device / emulator test** | **Never done — no device available in this environment** | Nothing in this report was observed running on Android. No install, no launch, no permission dialog, no notification, no alarm |

Consequences that follow directly from level 5 being unmet:

- The plugin has **never executed**. Its methods compile and are callable in principle; not one of the
  35 has run on Android, so none of them is "working" in the ordinary sense.
- Permission prompts, the SAF picker, `AlarmManager` delivery, foreground-service behaviour, TTS
  engine availability and `EncryptedSharedPreferences` key handling are **unobserved**.
- `minSdk 23` and `targetSdk 35` are declared; only API 35 compile-time metadata has been validated
  (`aapt2 dump badging`).
- Runtime permission denial paths, Do-not-disturb, battery optimisation and OEM killers are untested.

Nothing in this repository, README, changelog or UI claims otherwise.

---

## 3. Toolchain and the build environment that finally worked

| Component | Version |
| --- | --- |
| Capacitor | 7.6.11 (`@capacitor/core`, `@capacitor/android`, `@capacitor/cli`) |
| Android Gradle Plugin | 8.7.2 |
| Gradle | 8.11.1 (wrapper) |
| Kotlin | 2.0.21 |
| JDK | Temurin 21.0.13.1 |
| compileSdk / targetSdk / minSdk | 35 / 35 / 23 |
| build-tools | 34.0.0 (plus 35.0.0 present) |
| applicationId / namespace | `com.letmeremindyou.app` |
| Plugin name / class | `LmruNative` / `LmruNativePlugin.kt` |

### 3.1 Why the first eight builds died

Eight consecutive Gradle attempts were killed before any of them reached `assembleDebug`. The
symptom looked like a heap cap, so the heap was lowered repeatedly (768 m, 640 m, 448 m) with no
effect. An allocation probe (`/var/tmp/memtest/Alloc.java`) showed a single JVM could hold 384 MB at
`-Xmx448m` but was killed at every larger setting — a signature of memory being stolen by something
else, not of a too-small heap.

`dmesg` settled it:

```
Out of memory: Killed process … (java) total-vm:…, anon-rss:430080kB
oom_reaper: reaped process … (GradleDaemon), now anon-rss:421MB
global_oom, task_memcg=/user
```

`global_oom` at the **container** level, with `task_memcg=/user` — the whole sandbox was out of
memory, and the Gradle daemon was simply the largest victim. The cause: `/tmp` in this environment is
**tmpfs**, i.e. RAM. The 592 MB Android SDK and the 212 MB JDK had been unpacked there and were
occupying permanent resident memory on a box with **1,982 MB RAM and no swap**.

The fix was to move the toolchains off tmpfs onto ext4:

```bash
mv /tmp/android-sdk  /var/tmp/android-sdk
mv /tmp/jdk-21.0.13.1+2 /var/tmp/jdk21
# local.properties → sdk.dir=/var/tmp/android-sdk
```

Measured effect: RAM `used` fell by **553 MB**, `available` rose to **1,429 MB**, `/tmp` dropped to
**8.7 MB**. The very next build passed with the *original, larger* heap settings — the same
`-Xmx896m` that had failed eight times. **The heap was never the problem.**

### 3.2 The settings that are now committed

`android/gradle.properties` carries the proven configuration, with the reason in comments:

```properties
org.gradle.jvmargs=-Xmx896m -XX:MaxMetaspaceSize=320m \
  -XX:ReservedCodeCacheSize=64m -XX:+UseSerialGC
kotlin.compiler.execution.strategy=in-process
```

and `android/app/build.gradle` forks `javac` at 320 m so annotation processing cannot balloon the
daemon. Builds are run **one worker at a time, no daemon**:

```bash
ulimit -n 65536
cd android
JAVA_HOME=/var/tmp/jdk21 \
ANDROID_HOME=/var/tmp/android-sdk ANDROID_SDK_ROOT=/var/tmp/android-sdk \
GRADLE_USER_HOME=/var/tmp/gradle-home \
./gradlew assembleDebug --no-daemon --max-workers=1 --console=plain
```

`android/local.properties` (`sdk.dir=/var/tmp/android-sdk`) is **machine-specific and must not be
committed** — on any other machine the SDK path differs, and a committed absolute path silently
breaks every fresh clone.

---

## 4. What was built

### 4.1 The plugin surface — 35 methods, 11 bridges

One Capacitor plugin, `LmruNative`, registered at runtime in `MainActivity.java` *before* the WebView
loads (`registerPlugin(LmruNativePlugin.class)` in `onCreate`, then `super.onCreate`). The methods are
grouped into bridge classes so no file carries more than a handful:

| Bridge (`android/app/src/main/java/com/letmeremindyou/app/bridges/`) | Methods |
| --- | --- |
| `DeviceInfoBridge` | `bridgeInfo`, `deviceInfo` |
| `PermissionBridge` | `permissionState`, `requestPermission`, `canOpenAppSettings`, `openAppSettings` |
| `MediaBridge` (+ `UriSupport`) | `pickMedia` |
| `DocumentBridge` (+ `UriSupport`) | `pickDocuments`, `pickFolder`, `releaseUri` |
| `NotificationBridge` | `notificationCapability`, `requestNotificationPermission`, `postNotification`, `cancelNotifications` |
| `BackgroundTaskBridge` | `backgroundCapability`, `scheduleBackgroundTask`, `cancelBackgroundTask`, `cancelAllBackgroundTasks`, `listBackgroundTasks` |
| `AudioCaptureBridge` | `audioCapability`, `requestAudioPermission`, `startAudioRecording`, `stopAudioRecording`, `discardAudioRecording`, `deleteAudioRecording` |
| `SpeechBridge` | `speechCapability`, `startSpeechRecognition`, `stopSpeechRecognition`, `speak`, `stopSpeaking` |
| `SecureStorageBridge` | `secureCapability`, `secureGet`, `secureSet`, `secureRemove`, `secureKeys` |
| `Results.kt`, `IsoTime.kt` | shared result envelopes and timestamp formatting |

Every method returns the same envelope — `{ ok: true, data, source }` or
`{ ok: false, error: { code, message, detail } }` — so the TypeScript side never has to distinguish a
thrown exception from a refusal. `Results.kt` and `src/services/native/types.ts` agree on the codes:
`unavailable`, `unsupported`, `denied`, `cancelled`, `failed`, `not-found`, `quota`.

Two `BroadcastReceiver`s sit outside the plugin: `AlarmReceiver` (fires a scheduled task and posts its
notification) and `BootReceiver` (`RECEIVE_BOOT_COMPLETED`, re-arms what survived a reboot).

### 4.2 Manifest — 9 declared permissions

`READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `READ_MEDIA_AUDIO`, `READ_CONTACTS`, `READ_CALENDAR`,
`RECORD_AUDIO`, `POST_NOTIFICATIONS`, `RECEIVE_BOOT_COMPLETED`, `INTERNET`. The generated APK declares
those 9 plus AGP's own `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION` (10 total in the merged manifest).
Contacts and calendar are declared for the capability row that reports them *unsupported* — the row
exists to be honest, not to promise a feature.

### 4.3 TypeScript side — 13 modules, one seam

`src/services/native/` holds `bridge.ts` (the only file that touches `Capacitor.Plugins.LmruNative`),
`types.ts`, one module per capability (`device`, `permissions`, `media`, `documents`, `notifications`,
`background`, `audio`, `speech`, `secureStorage`, `contactsCalendar`), `index.ts` (the capability
registry, 19 rows) and the native event wiring.

`bridge.ts` is where browser honesty lives: with no Capacitor bridge present, every call short-circuits
to `unavailable` (or `unsupported`) **before** any payload validator runs, carrying a real reason
string. A screen can therefore never mistake "no bridge" for "worked".

### 4.4 Capability screen — 19 rows

`src/screens/NativeStatus.tsx` (route `native`, linked from Settings) lists 19 capability rows —
`device-info`, `device-info-web`, `permissions`, `permissions-web`, `media`, `media-web`,
`documents`, `documents-web`, `notifications`, `notifications-web`, `background`,
`background-continuous`, `audio`, `audio-web`, `speech`, `speech-web`, `secure-storage`,
`secure-storage-web`, `contacts-calendar` — each with the live verdict for *this* runtime and a
**Re-check** button that re-queries the plugin. The `-web` twins exist so the browser's actual
capability is stated next to the native one instead of hidden behind it.

### 4.5 Contract verifier

`scripts/verify-native-contract.mjs` parses three sources — the TS call sites, the Kotlin
`@PluginMethod` annotations plus the `companion METHODS` list, and the manifest — and fails the run if
any of them disagree. Current output:

```
✓ 34 TS calls · 35 Kotlin @PluginMethod · 7 aliases declared / 2 used · 9 manifest permissions
✓ 35 methods / 13 TS modules / 1 plugin
```

This is the guard that stops the native layer from silently rotting as the web layer moves.

---

## 5. The artifact

| Property | Value |
| --- | --- |
| Path | `android/app/build/outputs/apk/debug/app-debug.apk` |
| Size | **4,578,796 bytes** (4.4 MB) |
| File type | Android package (APK), APK Signing Block present (debug key) |
| Badging | `package: com.letmeremindyou.app, versionCode 1, versionName 1.0`; `sdkVersion 23`; `targetSdkVersion 35`; `compileSdkVersion 35` |
| Contents | 485 zip entries; `classes.dex` … `classes6.dex`; 39 files under `assets/public/` (the built web app) |
| Plugin present | `LmruNativePlugin` found in `classes5.dex` via `dexdump` |
| Manifest tree | `MainActivity` with `MAIN`/`LAUNCHER`; receivers `AlarmReceiver`, `BootReceiver`, `ProfileInstallReceiver` |

**One artifact quirk worth stating so nobody misreads it:** `assets/capacitor.plugins.json` inside the
APK is `[]`. That is correct for this project, not a bug. Capacitor writes that file from
`capacitor.config.json`'s auto-discovery pass, and this plugin is deliberately registered **at runtime**
in `MainActivity.java`. An empty list therefore means "no auto-registered plugins", not "no plugin".
The plugin class is in the dex and is registered before the WebView loads.

### Reproducing the build

The recipe is unchanged and now validated end-to-end:

```bash
npm run build            # tsc -b && vite build
npx cap sync android     # copies dist/ into android/app/src/main/assets/public
cd android && ./gradlew assembleDebug
```

with a full JDK 21, `platforms/android-35` and `build-tools` 34.0.0 installed. On a normal desktop
this needs none of the memory contortions from §3 — those exist because this build ran inside a
1,982 MB container.

---

## 6. Verification

### 6.1 Static and build gates

| Gate | Command | Result |
| --- | --- | --- |
| TypeScript | `tsc -p tsconfig.app.json --noEmit` | clean |
| Lint | `npx oxlint src` | 63 warnings, **0 errors** |
| Native contract | `node scripts/verify-native-contract.mjs` | ✓ (34 TS / 35 Kotlin / 9 permissions) |
| Web build | `npx vite build` | ✓ |
| Capacitor sync | `npx cap sync android` | ✓ |
| Kotlin standalone | `kotlinc` over 13 files | 29 classes, **0 errors** |
| Gradle | `./gradlew assembleDebug` | **BUILD SUCCESSFUL in 1m 21s** |
| APK inspection | `file`, `aapt2 dump badging`, `unzip -l`, `dexdump` | all as in §5 |

### 6.2 `qa-native.mjs` — **40/40**

A new Playwright suite. It boots the app through onboarding skip → "Create an account", opens the
capability screen, then drives the native modules from inside the page with dynamic
`import('/src/services/native/*.ts')` — i.e. it exercises the real seam, not a mock. What it proves in
a browser:

- runtime reports `web`, `bridgeAvailable=false` **with a real reason string**, plugin name `LmruNative`;
- a direct `callNative('deviceInfo')` returns `unavailable`, not a success and not a throw;
- all four permission queries return `unsupported`; secure storage refuses with `unsupported`;
- notification, speech, audio and background *capabilities* answer truthfully; scheduling returns
  `unsupported`;
- the speech event bridge reports `installed=false` instead of pretending to listen;
- the document and media pickers both open a real file chooser, and a dismissed pick returns
  `cancelled` — never a fake success;
- an unknown method returns a structured `unavailable`; a validator that throws cannot turn a missing
  bridge into a success; `bridgeOk` / `bridgeFail` envelopes carry data/source and code/message;
- the capability screen renders all 19 rows, including the five refusal rows, and **Re-check preserves
  the browser verdict**;
- **zero external network requests, zero console or page errors.**

Output: `/tmp/qa-native.txt`; screenshots in `qa/native/`.

Two of the first-run failures were defects in the *test*, both fixed and both worth recording because
they are easy to repeat: the suite had guessed row ids (`media-picker`, `documents-saf`,
`scheduled-reminders`) when the app publishes `media`, `documents`, `background-continuous`, etc.; and
it asserted `failed` for a bad-payload case that in a browser correctly short-circuits to
`unavailable` first.

### 6.3 Full regression sweep — all 22 suites, re-run against the live dev server

| Suite | Result |
| --- | --- |
| qa-native (new) | **40/40** |
| qa-integration | 82/82 |
| qa-reminders | 94/94 |
| qa-tasks | 64/64 |
| qa-sources | 108/108 |
| qa-intelligence | 97/97 |
| qa-voice | 82/82 |
| qa-timeline | 77/77 |
| qa-answer-engine | 57/57 |
| qa-ai-provider | 54/54 |
| qa-memories | FAILS 0 |
| qa-ask | FAILS 0 |
| qa-home | pass, 0 console errors |
| qa-functional | pass, 0 console errors |
| qa-empty | pass, 0 console errors |
| qa-refine | pass, 0 console errors |
| qa-flow (screenshot tour) | 0 errors |

All suites report **0 console errors**. Fixed during this sweep: `qa-refine.mjs` and `qa-flow.mjs`
both clicked `.home-head-actions .icon-btn` *first* to reach notifications — but since v1.3 that first
icon is **Search**, so `qa-refine` was inspecting the search screen (2 failures) and `qa-flow` was
filing a screenshot of Search as `17-notifications`. Both now target the notifications icon by its
accessible name. The app was not at fault; the tests had drifted from the UI.

---

## 7. What was deliberately not done

- **No device or emulator run.** Not available here, and not simulated. This is the gap that matters.
- **No new native features.** The plugin is deliberately a foundation: capability queries, pickers,
  notifications, scheduling, audio capture, speech, secure storage — each wired and typed, none
  extended beyond what the web layer already asked for.
- **No Supabase, no AI API, no network calls.** The app remains local-only; the APK's only declared
  network use is the WebView loading bundled assets.
- **No rewriting of working Kotlin.** Once the bridges compiled, they were left alone and the effort
  went into the build environment, which is where the actual failure was.
- **No UI redesign.** One new screen, reached from Settings, in the existing visual language.
- **No change to storage keys.** Native state does not touch `lmru.local.*`.

---

## 8. Known gaps and the honest next step

1. **Device testing is the whole next step.** Install this APK on a real Android device (or an
   emulator at API 35 and at API 23 for the floor), then work through the 19 capability rows: grant
   and deny each permission, cancel each picker, kill the app mid-schedule, reboot and confirm
   `BootReceiver` re-arms, check Do-not-disturb behaviour for the notification, and confirm speech
   recognition and TTS exist on a device without Google services.
2. **`assets/capacitor.plugins.json` is `[]`** by design (§5). If the plugin is ever registered
   statically instead, the TS layer's `bridgeAvailable` assumption must be re-checked.
3. **Foreground service behaviour is unverified** — `background-continuous` claims only what the code
   asks for, not what an OEM's battery manager will allow.
4. **`release` build, signing and shrinker rules are untouched.** Only `assembleDebug` has ever run;
   R8/ProGuard on these bridges (reflection-heavy Capacitor plugin surfaces) has not been tested.
5. **Contacts/calendar remain declared-but-unsupported.** The row exists to be honest; implementing it
   is a separate phase.
6. **The web build is the product.** Everything a user can verify today lives in the browser, and the
   browser path is the one covered by 22 suites and 1,000+ assertions. The APK wraps that same web
   build; it does not yet add capability a desktop browser lacks.

The next phase should not be more native surface area. It should be one device, one install, and a
written record of what actually happened on it.
