# Installing LMRU on your Android phone (v2.6.0 debug build)

This guide is for the person holding the phone. Every step is a tap, not a terminal command.

## The file you need

| | |
| --- | --- |
| File | `lmru-2.6.0-dev.apk` |
| Path in the project | `artifacts/lmru-2.6.0-dev.apk` (the Gradle output is `android/app/build/outputs/apk/debug/app-debug.apk`) |
| Size | 45,127,156 bytes (about 43 MiB) |
| SHA-256 | `7f74759a24e247b808ccaef966d4e0ac8c58220d882f9eb19990fff9bca8fdae` |
| Package | `com.letmeremindyou.app` |
| Version | versionName `2.6.0-dev-debug`, versionCode `8` |
| CPU | `arm64-v8a` and `armeabi-v7a` only — every phone shipped in the last decade |
| Signing | Debug signing certificate; not for distribution |

> **What this particular build contains.** This is the first build with **no demo data**: the
> 28-record sample library is gone, nothing is pre-filled, and the app opens genuinely empty — every
> count, card, timeline event and Ask AI answer comes from what you actually wrote, or is an honest
> empty state ("No memories saved yet", "Your library is empty", …). If an older build left provable
> demo rows behind (a row flagged `isDemo`, or an id starting `demo_`), a boot cleanup removes them;
> a row it cannot classify is kept and reported. Ask AI remains local by default. Claude is an optional
> consent-gated writer over retrieved records, but this APK does not include a Claude backend or API
> key; the live `/api` proxy described in the integration handover is for local development until a
> secure mobile/production endpoint is deployed. The phone gallery is list-only (**no OCR, no reading
> inside photographs**). See [`HANDOVER-ANTHROPIC.md`](HANDOVER-ANTHROPIC.md) for the boundary and
> safe deployment notes.
>
> On first run you will see empty screens. That is correct — there is nothing to delete, and nothing
> was ever added for you.

It is a **debug** build: signed with Android's debug key, and it can be installed beside nothing else
(you cannot install it over a Play Store copy of a different app, but there is no Play Store version of
LMRU). Debug builds are the right artefact for testing; they are **not** suitable for distribution.

This build contains only the two CPU architectures a phone has. Earlier builds also carried x86/x86_64
copies of the OCR and speech libraries, which exist purely for desktop emulators and added about 43 MB
for nothing — that is why this file is less than half the size. **It will not run in an x86 emulator**;
it runs on phones.

## Before you start: what will happen to the phone

- Installing creates an app with its own private storage. It does not read your other apps' data.
- LMRU asks for permissions **only when you use the feature**: microphone when you record, contacts
  when you import a contact, calendar when you import an event, notifications when you turn them on.
- Nothing is uploaded. The release config contains no server address at all.
- **Uninstalling deletes everything LMRU stored.** If you have records you care about, export a backup
  first (see "Uninstalling safely" below).

## 1. Move the APK onto the phone

Any of these works:

- **USB cable:** copy the file to the phone's `Download` folder, then unplug.
- **Cloud drive or chat:** send it to yourself and download it on the phone. (This is the one moment
  your file passes through someone else's server — if that matters, use the cable.)
- **Local:** if the phone can reach your computer over Wi-Fi, serve the file and open it in the phone's
  browser.

## 2. Allow this one install

Android blocks apps from outside the Play Store by default.

1. Open the phone's **Files** app and tap `lmru-2.6.0-dev.apk`.
2. Android shows **"For your security, your phone is not allowed to install unknown apps from this
   source"** with a **Settings** button. Tap it.
3. Turn on **Allow from this source**, then press Back.
4. Tap **Install**. If Play Protect warns about an unknown developer, tap **Install anyway** — this
   build is not in Google's database because it is a private debug build.

If the Install button is greyed out, the APK was truncated in transfer: re-copy it and compare the
SHA-256 with the value above (on the phone, a file manager that shows checksums or the `Files by Google`
info sheet will do).

## 3. First launch

1. Tap the LMRU icon.
2. **Onboarding:** read or skip the introduction.
3. **Create an account:** a name, an email you do not mind typing, and a password. This account is
   **local** — it exists on this phone only, and nothing is sent anywhere. Its only job is to let the
   app know whose library it is.
4. **You start empty on purpose — and there is no way to fill it with fake data.** This build has
   no sample library at all. Every screen shows an honest empty state until you write something:
   tap the **+** button and add a note of your own, or Add a memory → **Import from phone** for the
   gallery. (An upgraded install from an older build has its provable demo rows removed on boot.)
5. **Set up the vault** before you save anything real: Profile → Security → Set up vault, and choose a
   passphrase you do not use anywhere else. **There is no recovery.** If you forget it, the records
   cannot be opened by anyone, including me.
6. Turn on notifications only when you want them: Profile → Assistant → **Notifications**.

## 4. Check the version you installed

Two ways, both in the app or the OS:

- **In the app:** Profile → **Native status** shows the app version name and code that the native
  bridge reports, next to the Android version.
- **In Android:** Settings → Apps → **Let Me Remind You** → scroll to the bottom: version `2.6.0`.

If it does not say `2.6.0`, you installed an older file. (Previous builds were `2.4.0` versionCode 6, `2.2.0` versionCode 3 and `1.5.0` versionCode 2.)

## 5. Collect diagnostics if something goes wrong

The app has a purpose-built screen for this: **Profile → Device verification**.

1. Tap **Run 9 automatic checks** — it fills in what the phone itself can answer.
2. Tap **Copy report** (or **Save report**). It writes a plain-text file you can paste into a message.
3. The report contains: phone manufacturer and model, Android version, app version, whether the vault is
   locked, and the status of each test with a timestamp.
4. It **never** contains: your memories, tasks, reminders or documents, contact details, recordings,
   passphrases, backup passwords or keys. The screen lists this before you export.

## 6. Report a crash

1. Note **what you tapped just before it closed**, and roughly what time it was.
2. Reopen the app. If it opens, go to Profile → Device verification → **Copy report** and include it.
3. If it does not open, or it opens locked and will not unlock, say so — that is the most useful fact.
4. If you can, capture a screenshot of the previous screen (note: LMRU blocks screenshots by design once
   records are visible, so a photo of the phone with another camera is the fallback).
5. Include the APK SHA-256 from the table above, so we both know which build it was.

Do **not** send your passphrase, backup password or the contents of a memory. None of that is needed to
diagnose a crash, and the app will never ask for it.

## 7. Uninstalling safely

**Warning — uninstalling deletes the app's storage, including every record and the vault key.** There is
no cloud copy. Do this only if you are finished with the data or have a backup you can restore.

1. First, export a backup: Profile → Security → **Export backup**, choose a backup password, save the
   `.lmruba` file somewhere off the phone (computer or USB drive).
2. Confirm the file opens on the computer (it is a normal file, not a folder).
3. Then: long-press the LMRU icon → **App info** → **Uninstall**.
4. On reinstall, use Profile → Security → **Restore** and the backup password to bring the records back.

Do not use "Clear app data" as a troubleshooting step. It deletes everything and is almost never the
fix: if the app is misbehaving, send the verification report first, because clearing data destroys the
evidence as well as your records.

## 8. Two phone settings that affect reminders

- **Battery optimisation.** On many phones (Xiaomi, Oppo, Vivo, Samsung, OnePlus) the OS delays or drops
  alarms for apps it does not like. LMRU deliberately does **not** ask for an exemption on its own.
  If a test reminder arrives late, open Android Settings → Apps → Let Me Remind You → Battery and choose
  **Unrestricted** yourself, then say so in the report — that is a known limitation, not a bug you
  caused.
- **Do Not Disturb.** If DND is on, notifications are silent or hidden. Turn it off for the
  notification tests (Test A–E in the checklist), or record the result as *Blocked* rather than *Failed*.

## 9. Uninstalling the *test* build only

If you installed this APK to test and your real records live somewhere else (another phone, or a
backup file), the safe order is: export a backup → uninstall → reinstall → restore → confirm one record
opens. Nothing else is needed.

## 10. Delivering the APK: keep the workspace small

The APK is 45,121,574 B, and the workspace that carries it is snapshotted with a soft cap of roughly
128 MB / 10,000 files. Two things used to blow through it and make the newest artefact fail to arrive:

| folder | size before | after | what it is |
| --- | --- | --- | --- |
| `~/.gradle` | 1.58 GB, ~29,000 files | deleted | Gradle's download/transform cache — regenerable |
| `~/qa/` screenshots | 87 MB (354 PNGs) | 27 MB | evidence screenshots, recompressed in place |

Rules for the next build:

1. **`~/.gradle` never stays inside the workspace.** Delete it (`rm -rf ~/.gradle`) once the APK is in
   `artifacts/`. A rebuild recreates it and re-downloads the dependencies — a few extra minutes, nothing
   else lost.
2. **Screenshots get recompressed after a QA run** (resize to 900 px wide, 200-colour PNG) before the run
   is considered finished. Same filenames, same evidence, a third of the bytes.
3. `node_modules/`, `dist/`, `android/app/build/`, `~/.cache` and `~/.npm` are excluded from the snapshot
   automatically — they are not worth deleting by hand.

After the cleanup the snapshot-eligible tree is **81 MB / 885 files**: the 45 MB APK, 27 MB of test
evidence, and the source.
