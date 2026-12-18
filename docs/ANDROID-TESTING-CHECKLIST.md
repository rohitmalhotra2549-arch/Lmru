# Android testing checklist — before anyone calls this app release-ready

> **Superseded for the current build (v2.2.0).** This file is the historical, per-release list
> (v1.7 → v2.0) written before the app could record its own results. For the build in
> `artifacts/lmru-2.2.0-debug.apk`, use **`docs/DEVICE-TEST-CHECKLIST.md`** (58 tests, matching the
> 58 in the app at Profile → Device verification) and see **`docs/DEVICE-VERIFICATION-STATUS.md`** for
> what is and is not proven. This file is kept because its per-version notes are still useful reading.

This is the list of things that **have never been observed running on Android**.
Everything in it compiles, is wired, and has a browser-side test where a browser
test is possible — but a browser test cannot prove a permission dialog appears,
an alarm fires, or a Keystore key is readable after a cold start.

Nothing below is marked done. Tick items off as they are actually run, on a real
device, and record the device and OS version next to each one.

---

## 0. Devices and builds to test

| Build | Where | Why |
| --- | --- | --- |
| **debug APK** | `android/app/build/outputs/apk/debug/app-debug.apk` | Fastest way to exercise the WebView + native plugin |
| **release APK (unsigned or signed)** | `android/app/build/outputs/apk/release/app-release.apk` | R8/minify is on only in release; a renamed plugin class is invisible in debug |
| **API 35 device or emulator** | Android 15 | targetSdk 35 edge-to-edge behaviour, notification permission, foreground service rules |
| **API 23 device or emulator** | Android 6 | The declared `minSdk` — the oldest supported runtime, with runtime permissions and a much older WebView |

Record for each run: device model, Android version, WebView version
(`chrome://version` in the WebView, or Settings → Apps → Android System WebView).

---

## 1. Install and first launch

- [ ] `adb install -r app-debug.apk` succeeds.
- [ ] The launcher icon appears with the correct label ("Let Me Remind You") and
      the adaptive icon is not letterboxed on a launcher that shows masks.
- [ ] Splash shows the brand background — no white flash between splash and the
      first WebView paint.
- [ ] Onboarding → auth → Home all work offline (airplane mode **on**).
- [ ] The status bar and navigation bar are the app's dark background, with light
      icons (no dark-on-dark or light-on-light).
- [ ] On a notched/punch-hole device, the header is not under the cutout and the
      bottom nav is not under the gesture bar (`env(safe-area-inset-*)` is
      resolving, which depends on `viewport-fit=cover` in the built HTML).
- [ ] Rotate to landscape: layout stays usable, no horizontal scroll.
- [ ] Kill and relaunch: data persists, session persists.

## 2. Back navigation (the item most likely to be wrong)

The app registers a Capacitor `App` `backButton` listener and calls
`App.exitApp()` itself only at the Home root. Capacitor's own "exit when there is
no web history" behaviour is therefore replaced — verify the replacement.

- [ ] On Home, Back exits the app (and does **not** show a blank white screen
      first).
- [ ] From any tab other than Home, Back returns to Home instead of exiting.
- [ ] From a detail screen (memory, reminder, source), Back returns to the list.
- [ ] With a bottom sheet open (Quick Capture, delete confirmation, Smart add),
      Back closes the sheet and does **not** navigate.
- [ ] Two Back presses in a row from a detail screen do not exit the app.
- [ ] Back during the splash/loading state does nothing harmful.
- [ ] If the WebView reloads (e.g. after a storage error), Back still works.

## 3. Keyboard

- [ ] Tapping a text field in Quick Capture, Ask, Add memory and Add reminder
      raises the keyboard **without covering the input** (`adjustResize`).
- [ ] The bottom nav and the floating capture button stay out of the way while
      the keyboard is open, or disappear — they must not sit on top of the input.
- [ ] The Ask composer stays visible while typing a multi-line question.
- [ ] Dismissing the keyboard restores the layout (no permanently shrunken page).
- [ ] A hardware/Bluetooth keyboard does not cause double input.

## 4. Permissions

For each, check the dialog text is the system's own (not a fake in-app prompt),
and check the **denied** path as carefully as the granted path.

- [ ] `RECORD_AUDIO` — granted: a voice note records and transcribes.
- [ ] `RECORD_AUDIO` — denied: the app explains it cannot record and offers the
      system settings route; nothing pretends to have recorded.
- [ ] `POST_NOTIFICATIONS` (API 33+) — granted: a reminder that comes due while
      the app is in the background raises a system notification.
- [ ] `POST_NOTIFICATIONS` — denied: the app says notifications are off, and the
      in-app inbox still works.
- [ ] Media permissions — granted: the photo picker returns an image and a
      thumbnail is stored.
- [ ] Media permissions — denied: the picker closes with a clear message.
- [ ] Contacts/calendar: the capability screen reports what is true. No dialog is
      raised by any flow in this build (the feature is not implemented).
- [ ] "Don't ask again" / permanent denial is represented honestly in Settings →
      Native capabilities (no "permanently denied" claim that the platform does
      not make).

## 5. Documents, media and URI grants

- [ ] SAF document picker opens, a file is chosen, name/size/type are stored.
- [ ] A plain-text file's content is captured; a binary file is stored as a
      reference only.
- [ ] Folder picker (`pickFolder`) returns a tree URI or fails cleanly.
- [ ] `releaseUri` drops the grant — re-opening the same URI after a restart
      requires re-picking rather than failing silently.
- [ ] Cancelling a picker returns `cancelled`, not an error and not a phantom
      record (browser-side equivalent is already tested).
- [ ] The image picker + `fileToThumbnail` produces a stored thumbnail whose size
      matches what the Data & recovery screen reports.

## 6. Notifications and alarms (the highest-risk area)

- [ ] A reminder scheduled for +2 minutes, app in the foreground → notification.
- [ ] Same, app in the background → notification arrives.
- [ ] Same, app **swiped away** → notification arrives (this is the one that
      historically fails on Chinese OEMs; check battery optimisation settings).
- [ ] `AlarmReceiver` fires with the app killed; the notification opens the app
      to the correct reminder.
- [ ] Reboot the device → `BootReceiver` re-arms the reminder; it still fires.
- [ ] Do Not Disturb: the notification is suppressed as the OS dictates and the
      app does not claim it was delivered.
- [ ] Cancelling a reminder cancels the alarm (it does not fire afterwards).
- [ ] `cancelAllBackgroundTasks` clears every scheduled alarm.
- [ ] Notification channel shows the app's own name/description, not Capacitor's.

## 7. Secure storage (currently **unproven — treat as non-functional**)

- [ ] `secureCapability()` returns available on a real device.
- [ ] `secureSet` then `secureGet` after a **cold start** returns the same value.
- [ ] Values survive an app update (not just a restart).
- [ ] `secureRemove` and `secureKeys` behave.
- [ ] Uninstalling the app makes the Keystore key unrecoverable.
- [ ] Confirm nothing in the UI claims secure storage is in use until the above
      pass. (In this build, nothing does.)

## 8. Speech and audio

- [ ] `startSpeechRecognition` works with the device's speech service; the
      transcript lands in the composer.
- [ ] On a device without Google services: the app reports speech as unavailable
      instead of hanging.
- [ ] `speak` / `stopSpeaking` use the device TTS engine; stopping mid-sentence
      works; the voice-language mismatch is reported rather than silent.
- [ ] `startAudioRecording` → `stopAudioRecording` produces a file; discarding
      removes it; deleting removes it from storage.
- [ ] Audio continues correctly when the app is backgrounded mid-recording (or
      is explicitly stopped and says so).

## 9. WebView and storage behaviour

- [ ] Force-stop the app: data is still there on next launch.
- [ ] Update the app over itself (`adb install -r`): data survives, and the
      schema migration runs — the boot toast appears once and says "nothing was
      deleted".
- [ ] Corrupt a key on purpose (via `adb shell run-as` + editing the WebView's
      Local Storage leveldb is impractical; instead use the app's own
      Data & recovery screen), then confirm the quarantine entry exists.
- [ ] Clear app storage from Android settings: the app starts at onboarding with
      honest empty states.
- [ ] Airplane mode: every feature works; the offline banner appears and does not
      claim any sync.
- [ ] Low storage (<50 MB free): a save that fails shows an error, does not show
      a success toast, and the Data & recovery screen reports the refused write.

## 10. Release-build specific (R8)

Run these **only** on the release build — they are invisible in debug:

- [ ] The app launches without a `ClassNotFoundException`.
- [ ] `LmruNative` is present: Settings → Native capabilities shows the device
      rows as available (not "unavailable because the plugin is missing").
- [ ] One call per bridge works after minification (device info, a picker, a
      notification, a schedule).
- [ ] The toolbar/WebView console contains no `Capacitor plugin "LmruNative" not
      implemented on Android` message.
- [ ] If the APK is signed: `apksigner verify --print-certs app-release.apk`
      shows the expected certificate.

## 11. Accessibility spot checks on device

- [ ] TalkBack: swiping through Home announces sensible labels and never reads
      decorative icons as content.
- [ ] TalkBack: opening a sheet moves focus into it and closing returns focus to
      the control that opened it.
- [ ] TalkBack: a toast is announced (status region) without stealing focus.
- [ ] Font size / display size at maximum: no text clipped, no button unreachable.
- [ ] High contrast / colour correction enabled: the UI stays legible.

## 12. Performance on a real device

Record numbers rather than impressions:

| Measurement | How | Target |
| --- | --- | --- |
| Cold start to interactive Home | `adb shell am start -W` + first paint | < 3 s on a mid-range device |
| Memory (PSS) after 5 minutes of use | `adb shell dumpsys meminfo` | < 200 MB |
| 300-memory library scroll | Manual | No dropped frames visible |
| Search with 300 memories | Stopwatch | < 500 ms to first result |
| Knowledge graph with a capped node set | Manual | No freeze |

Reference numbers from this repository's desktop-class test environment
(production build, Chromium): first contentful paint **144 ms**, DOMContentLoaded
**96 ms**, boot with 300 memories **101 ms**, memories library first paint
**13 ms**, JS heap after load **10 MB**, total JS transferred **804 kB** across
37 files. A phone will be several times slower; the point of the table above is
to have a real number to compare against.

---

## What "done" means

This checklist is done when every box that applies to the shipped build is ticked
**with the device and OS version recorded**, the release APK has been signed and
installed from the same artifact that would be uploaded, and any failing item has
been either fixed or written into `docs/RELEASE-READINESS.md` under
"Outstanding blockers".

Until then the accurate description of the Android app is: **built, packaged,
and never run.**

---

## v1.7 — file access, OCR and IndexedDB, on a real device

None of the boxes below has been ticked, because **no emulator or device was
available**. They are ordered so the first failure is the informative one.

### A. Bytes through the SAF picker

- [ ] Install `app-debug.apk` and open **Documents → Import**.
- [ ] Confirm the **system picker** opens (not a WebView file chooser) and that the
      app requested **no storage permission**.
- [ ] Pick a 2-page PDF bill from Downloads: the review screen shows its text and
      page numbers, and the import note says how many bytes were read.
- [ ] Pick a **15 MB** PDF: the transport is `chunked` (check
      `/src/services/native/documentBytes.ts` logging or the report line) and the
      app stays responsive.
- [ ] Pick a file **over 64 MB**: the app refuses with the real size, not a crash
      and not a truncated parse.
- [ ] Move the file in a file manager, then **Re-read this file**: the failure says
      the file could not be found, and nothing is deleted.
- [ ] Revoke the grant (Settings → Apps → LMRU → Storage, or uninstall the source
      provider), then re-read: the failure says access was withdrawn.
- [ ] Rotate the device during an import; the queue state survives the activity
      recreation.

### B. On-device OCR

- [ ] Import a **photograph of a printed receipt**: text appears, the review screen
      says "Read with text recognition", and the confidence line reads
      "confidence not reported" (the Latin model reports none — a percentage here
      would be a bug).
- [ ] Correct a word in *Correct the recognised text*, approve, and confirm the
      memory contains the corrected word.
- [ ] Import a **screenshot** with text: recognised.
- [ ] Import a scanned PDF (no text layer): only the blank pages are recognised,
      page numbers in the citation match the original document, and pages with a
      text layer are unchanged.
- [ ] Import a PDF with 50+ blank pages: the first 40 are recognised and the rest
      are reported as unread rather than silently skipped.
- [ ] Airplane mode on, Wi-Fi off, then recognise a photo: **it still works**
      (there is no network path at all).
- [ ] Ask AI a question answered only by an OCR'd page: the answer says the text
      was recognised, and the source card shows the "recognised text" badge.

### C. IndexedDB and migration

- [ ] Install over a v1.6 build that already holds documents: on first launch the
      library still lists them, and `lmru.local.documents.records` no longer holds
      their text (inspect with `chrome://inspect`).
- [ ] Kill the app mid-migration and relaunch: the migration either finishes or
      reports a failure with a **Try again** button, and no document is lost.
- [ ] Fill storage until a write fails: the message is a plain-English quota
      sentence, not a stack trace.
- [ ] Turn on **Keep original copies**, import a small PDF, re-read it after a
      relaunch: it re-reads without asking for the file again.
- [ ] Delete the document: its text, pages, thumbnail and kept original are gone
      from IndexedDB; the memory it created stays.
- [ ] Export document memories: the JSON contains text and no original bytes.

### D. Regressions that must still hold on the device

- [ ] Memories, Ask AI, Timeline and Knowledge Graph are unchanged.
- [ ] No notification, toast or log line contains document text.
- [ ] The app never asks for a storage permission, and
      `adb shell dumpsys package com.letmeremindyou.app | grep -i permission`
      shows no `READ_EXTERNAL_STORAGE` / `MANAGE_EXTERNAL_STORAGE`.

Record the device, OS version and the exact APK hash for every run.

---

## v1.8 — audio, transcription and voice memories, on a real device

Do these in order on a physical Android phone (Android 8+; the APK targets the
SDK in `variables.gradle`). Each step states what the screen must say. A step is
only "passed" when the phone shows the stated result.

### A. First run and honesty screen

1. Install `app-debug.apk`, open the app, finish onboarding.
2. Profile → Settings → **Native capabilities**. Scroll to **Audio & transcripts, right now**.
   - Expect eight rows: microphone permission, recording, audio decoding, speech
     recognition engine, offline language model, languages, audio & transcript
     storage, processing in the background.
   - Expect the model row to say **Model unavailable** and the background row
     **Unsupported here**. Nothing may claim "Available and tested" on a first run.

### B. Model install (consent)

3. Settings → **Audio & transcripts** → the engine card → **Install a model**.
   - Expect a sheet showing each language, its size and its source URL.
4. Tap Install for **English**. Watch: the download starts only now.
   - Expect progress, then a state that says the model is installed.
5. Pull the network mid-download (airplane mode), repeat.
   - Expect a failure message, no half-unpacked model, and the engine still
     reporting "Model unavailable". Nothing may be left behind in `filesDir/vosk`.
6. Re-run step 2: the model row must now say installed, and the languages row must
   name English only.

### C. Import and decode

7. Copy a real MP3 and a real M4A to the phone. Audio screen → **Import audio** →
   pick both.
   - Expect both rows to show a real duration read from the file, not "unknown".
8. Import a screenshot `.png` and a `.txt`.
   - Expect both refused, naming the type. No row may be created.
9. Import the same MP3 twice.
   - Expect the second import refused as already present.

### D. Transcription

10. Tap Transcribe on the MP3.
    - Expect progress that advances with the parts, timestamps that start at 0:00
      and are contiguous, and a visible note that the words were recognised on this
      device.
    - Expect no confidence percentage anywhere (Vosk does not report one).
11. Lock the phone mid-transcription, then unlock.
    - Expect either continuation or a truthful statement that it stopped; when it
      stopped, **Resume** must continue from the same part, with no duplicated or
      missing timestamps.
12. Open the transcript, search a word, tap a timestamp.
    - Expect the audio to play from that second.
13. Correct one part, delete another, retry a failed part (if any).
    - Expect the original words to remain visible beside the correction, deleted
      parts to disappear, and a retry to change only the failed part.

### E. Recording

14. Tap **Record**, deny the microphone.
    - Expect an explanation and **no** recording row.
15. Tap Record again, allow the microphone, speak ~20 s, Pause 5 s, Resume, Stop & keep.
    - Expect the elapsed time to exclude the paused 5 seconds, a moving level meter,
      and one new row whose duration matches.
16. Tap Record, then Cancel.
    - Expect no row and no leftover file (check storage if possible).
17. Receive a phone call during a take.
    - Expect the take to stop or pause with a message; nothing may record silently.
18. From the recents screen, kill the app during a take.
    - Expect no phantom row on relaunch; if a job was mid-flight, expect it marked
      paused with a reason.

### F. Voice memories

19. Open a transcript, review the proposals.
    - Expect each proposal to show its own words in quotes and its timestamp range,
      and ambiguous names/dates to be flagged for review and not pre-selected.
20. Select two, tap Approve.
    - Expect exactly two new memories, each containing Source, Timestamps, Exact
      words and Extraction lines. Approve again: nothing new must appear.
21. Exclude the recording, then ask Ask AI about it.
    - Expect the answer not to cite it. Un-exclude and repeat: it must cite it with
      a timestamp that opens the recording.

### G. Ask AI and voice input

22. In Ask AI tap the mic, say "what did we decide about the launch", review the
    recognised text, edit one word, send.
    - Expect the text to appear in the composer first, never auto-sent, and the
      answer to be typed rather than spoken unless the speaker button is tapped.
23. Ask "what did Rahul say", "when is the deadline", "summarise this recording".
    - Expect answers that either quote a real part with a timestamp or say plainly
      that nothing in the recordings covers it.

### H. Storage and deletion

24. Fill the device storage, then import a large file.
    - Expect a storage failure message naming the problem, and the existing library
      intact.
25. Delete a recording with "delete the memories it created" ticked.
    - Expect the record, its transcript, its parts and those memories to disappear.
26. Check a reminder created from a proposal appears in the notification shade.
    - Expect the reminder's own title/preview; **no transcript text** in the preview.

### What to report back

For each numbered step: pass / fail, the screen's exact wording, and a screenshot.
Steps 5, 10, 11, 17, 18 and 24 are the ones most likely to expose real bugs, because
they are the paths that cannot be exercised without a device.

---

## v1.9 — contacts, calendar, background jobs and reminder alarms, on a real device

Nothing in this section has been run. Each step states what the phone must show; a step
is only passed when the phone shows it. Record the device and Android version.

### A. Permission honesty

1. Install the debug APK, finish onboarding, open **Sources**. Under **On this device**
   expect **Contacts** and **Calendar** cards, each reading *permission required* with
   **0 records held · never read**.
2. Tap **Open contacts**. Expect the read-only explanation, the three bullets about not
   importing automatically, and an enabled **Allow contacts access** button. Nothing may
   be listed before the permission is granted.
3. Press it. Expect Android's own `READ_CONTACTS` dialog. Choose **Don't allow**.
   - Expect the screen to stay on the empty state, with the permission state reading
     `denied` and no contact listed.
   - Reopen the app: it must not ask again unprompted.
4. Tap again and allow this time. Expect the preview list to fill with real contacts and
   **Import 0 selected** to be disabled.
5. On Android 11+, choose **Don't allow twice** (or deny from settings) and reopen.
   Expect *Blocked in Android settings* wording and no repeated dialog.

### B. Contacts import

6. Select exactly two contacts, tap **Import 2 selected**. Expect "Imported 2, updated 0"
   and the *Imported* tab to show those two names with their numbers.
7. Open the phone's Contacts app and confirm nothing changed — no new contact, no edit,
   no deletion, no "LMRU" account.
8. Edit one of those two contacts on the phone (change a number), return to LMRU, tap
   **Re-sync imported**. Expect `updated: 1` and the new number on the card.
9. Tap **Import all…** → expect a confirmation sheet that states the count copied; cancel
   it and confirm nothing was added.
10. Exclude one contact with the include toggle; expect its links to disappear and Ask AI
    to stop using it. Re-include it.
11. **Delete all imported contact data**; expect the *Imported* tab to be empty, memories
    untouched, and the phone's address book untouched.

### C. Calendar

12. **Sources → Open calendar**. Expect every calendar listed with *0 of N selected* and
    every switch off. Tap **Sync now** with nothing selected: expect a refusal, not an
    empty list.
13. Switch one calendar on and tap **Sync now**. Expect "Read N entries from 1 calendar"
    and the *Entries* tab grouped by day.
14. Check a repeating event appears once per occurrence with a `repeats` chip; check an
    all-day event shows *all day* and no time.
15. Change the phone's time zone (Settings → System → Date & time), return to the app:
    times must be shown in the new zone and labelled with it. Re-sync and confirm nothing
    was duplicated.
16. Open the phone's calendar app and confirm no event was created, edited or deleted.
17. Switch the calendar off; expect its mirrored entries to disappear from *Entries*.
18. **To remember**: approve one proposal. Expect a memory whose text contains
    *was scheduled* and *LMRU did not attend it*, with source *Calendar · <name>*. Open
    that memory and confirm no wording claims the meeting happened.
19. Approve the same proposal again (it is gone from the list) — confirm no second memory
    appears.

### D. Ask AI with real data

20. Ask **"what meetings do I have tomorrow?"**. Expect a list with times in the phone's
    zone, the calendar name on each row, a `scheduled` chip on each citation card, and a
    closing sentence saying the entries were scheduled.
21. Ask **"appointments for December"** and **"anything this weekend?"**. The second must
    ask *this weekend or next weekend* rather than answering.
22. Ask about a person whose contact you imported and linked: expect the memory, and the
    contact card. Ask about a first name shared by two imported contacts: expect a
    clarifying question, never a merged answer.
23. Revoke `READ_CONTACTS` in Android settings, restart the app, ask again: the answer must
    stop using contact links and the Sources panel must read *permission required*.

### E. Reminders, notifications and recovery

24. Create a reminder two minutes ahead with the app closed. Expect a notification around
    that time — **inexact**, so allow a few minutes of slack; record the actual delay.
    The notification must read "Reminder" and a time, with **Snooze** and **Done**.
25. Press **Snooze**. Reopen the app: the reminder's due time must be 10 minutes later and
    only one alarm must exist for it.
26. Create another reminder, let it fire, press **Done**, reopen: the reminder must be
    completed.
27. Tap a reminder notification from a cold start: the app must open on that reminder, and
    a second launch must not reopen it.
28. Reboot the phone with one reminder pending. Expect it to still fire (once), and
    `adb shell dumpsys alarm | grep lmru` to show one alarm, not two.
29. Change the system clock forward past a pending reminder, then back. Nothing may be
    duplicated, and a passed occurrence must not be re-fired.
30. **Force-stop** the app (Settings → Apps → Force stop) with a reminder pending. Expect
    **no** notification — this is documented behaviour, not a bug; confirm the app says so
    on **Native capabilities**.
31. `adb shell dumpsys jobscheduler | grep -i lmru` after opening the app: expect at most
    the three unique jobs (`schedule-rearm`, `missed-reminders`, `integrity-check`), no
    periodic jobs.
32. Turn the notification permission off in Android settings and create a reminder. The
    capability screen must read *Disabled by you in Android settings*; the in-app reminder
    list must still work.

### F. Storage and honesty

33. **Native capabilities** → **Contacts, calendar & background, right now**: every row
    must be one of *Available — implemented, not device-tested*, *Permission required*,
    *Disabled by you*, *Unsupported here*. Nothing may read *Available and tested* — that
    label is reserved for paths that were actually run on this device.
34. Confirm the **Reminder alarms** row states the inexact limitation and the force-stop
    limitation.
35. Airplane mode, then repeat an import and a sync: both must work, because nothing leaves
    the device.

---

## v2.0 — encryption, app lock, biometrics, backup and restore, on a real device

Everything in this section is **unrun**. There is no device or emulator in the
environment where v2.0 was built, so the Keystore, `BiometricPrompt` and
`FLAG_SECURE` paths are compiled and reviewed only. Run these in order; the first
four decide whether the rest is worth attempting.

### A. The vault exists and protects real data

1. Fresh install → onboarding → **Profile → Settings → Security**. The Encryption
   card must read **Off**, with "No key yet — nothing is encrypted", and offer
   *Create an encrypted vault*. It must **not** claim anything is protected.
2. Create a vault. Expect: the card switches to **On**, key protection reads
   *Android Keystore, non-exportable AES-256 key*, key generation shows a `k_…` id,
   and "Still in plaintext" counts down to zero as the migration runs.
3. Add a memory, then inspect the app's data on the device:
   `adb shell run-as com.letmeremindyou.app ls -R app_webview/Default/Local\ Storage/leveldb`
   — the LevelDB files must **not** contain the memory's text (`grep -c "Aurora"` on
   the copied files, adapted to the test string). Meta values (key names, ids,
   `v`/`alg`/`kid`) will be visible; that is expected and documented.
4. Force-stop the app, reopen. Expect the security state to read **Locked** if app
   lock is on, and **On** if it is off (silent Keystore unwrap). A locked start must
   not show an empty library.

### B. BiometricPrompt (the row that has never executed)

5. Security → turn **App lock** on. Expect a real system biometric prompt, not an
   in-app dialog. Cancel it: the toggle must stay off, with a message that says the
   authentication was cancelled — no fallback to "unlocked anyway".
6. Turn it on and authenticate. Expect the keyring mode to become `keystore` with
   `authBound: true`, and the key protection row to say the data key is unwrapped
   only after authentication.
7. Background the app (`Home`), wait, return. Expect the lock screen, not the
   library.
8. Press **Lock now**, then try to unlock with a *wrong* biometric (a non-enrolled
   finger). Expect refusal and the app still locked.
9. Trigger the platform lockout (five failures). Expect a distinct message about the
   lockout, and the **device credential** fallback to be offered if it is enabled.
10. Add a new fingerprint in Android settings, then unlock the app. Expect the
    Security screen to report the key as **invalidated** (or the unlock to fail with
    that explanation) — not a silent new vault and not an empty library. Recovery
    must be the encrypted backup.
11. Repeat 5–7 with the app lock **off**: the app must unlock silently via the
    non-auth-bound alias, with no prompt at all.

### C. Screenshot and recents protection

12. Security → turn **Block screenshots** on. Expect the switch to report it was
    applied *by the platform*, then try to screenshot: the system must refuse, and
    the recents thumbnail must be blank or the app icon.
13. Turn it off; screenshots must work again on the same screen without a restart.
14. Lock the app, open recents: the preview must not show the library.

### D. Inactivity and background lock

15. Set **After 30 seconds**, leave the app open and untouched. Expect the lock
    screen after ~30 s (the timer ticks every 5 s, so up to 5 s of slack).
16. Set **Never (only when I leave the app)** and background it: the app must still
    lock on `pagehide`/`visibilitychange`.
17. Kill the app from the task switcher and reopen: the app must start locked.

### E. Encrypted backup, on the device

18. Security → *Create encrypted backup* → choose all categories → password of 9
    characters: refused with the "at least 10" message before any work.
19. Use a valid password: progress is shown, the download/share sheet appears, and
    the file is a `.lmrub`. Copy it off the device (`adb pull`) and confirm the bytes
    do not contain a known memory title (`strings file | grep -c Aurora` = 0).
20. Create two backups in a row: two files, no overwrite prompt inside the app, and
    the record count on the security screen is unchanged.
21. Cancel a backup halfway: expect "cancelled, nothing was written" and no file.

### F. Restore on a *second* device (the whole point)

22. Install on a second device (or wipe app data on the first: Settings → Apps →
    Storage → Clear data). Confirm the app reports **no vault**.
23. Create a **new** vault with a **different** passphrase, then restore the file
    with only the backup password. Expect: preview (date, categories, counts) →
    progress → the records appear.
24. Verify three things: a memory's title, its tags, and its link to a document.
    Then check the key generation id on the Security screen is the **new** device's
    id — the restored rows must be re-sealed under it.
25. Restore the same file again in **merge** mode: expect "skipped" entries with the
    reason *local-newer* / *duplicate*, and no duplicated records in the library.
26. Edit a memory on device 2, then restore the older file again in merge mode: the
    edited version must survive and the conflict must be listed.

### G. Failure paths on the device

27. Restore a file whose password is wrong: expect a refusal before any write.
28. Corrupt one byte in the middle of the file (`dd`), then restore: expect a
    refusal naming the damaged chunk, and the library unchanged.
29. Start a restore and kill the app mid-way (task switcher). Reopen: expect the
    interrupted-restore banner on the Security screen offering **Roll back**; the
    library must be the pre-restore state after rolling back.
30. Fill the device's storage (download a large file) and run a migration: expect
    the "ran out of space, nothing deleted, retry" message, and the original records
    still readable.

### H. Deletion

31. Delete one category (e.g. memories) and confirm other categories are untouched.
32. **Delete everything** with the key kept: the audit line must read zero personal
    records; the app must keep the security preferences and the onboarding flag; the
    vault must still be unlockable.
33. **Delete everything** *and* the keys: after that, reopen the app — no vault, no
    data, none of the demo account re-created, and the Keystore aliases gone
    (`adb shell dumpsys` or a follow-up `createVault` must not find an old key).
34. Repeat 31–33 with a backup taken first, and restore it afterwards to prove the
    deletion is not a one-way door.

### I. Honesty pass (the checklist that matters most)

35. The Security screen must never say **tested**, **verified** or **hardware-backed**
    for a path this run did not exercise. `isInsideSecureHardware` is a reading, not a
    promise: if the device reports a software keystore, the row must say so.
36. Every "implemented — not verified on a device" label must disappear **only**
    after the corresponding test above has passed on that device.
37. Record the device model, Android version and API level in
    `docs/SECURITY-ARCHITECTURE.md` §8 when these tests are first run.
