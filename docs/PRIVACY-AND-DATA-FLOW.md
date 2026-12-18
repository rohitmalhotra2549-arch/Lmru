# Privacy and data flow — Let Me Remind You (v2.0)

Written for someone deciding whether to put this app on their phone. It describes
what the code actually does today, in this repository, at this commit. Where
something is not implemented or not verified, that is said in the same sentence
rather than in a footnote.

**One-line summary:** the app stores its data in the browser/WebView's
`localStorage` **and, since v1.7, in IndexedDB** under this origin; since **v2.0
every record in both stores is AES-256-GCM ciphertext** under a key that never
leaves the crypto engine; it makes no network requests of any kind; text
recognition runs **on the device** with a model bundled in the APK; and it sends
nothing anywhere.

> **v2.0 changes what is readable, not what is collected.** The inventory below is
> still accurate as a list of *what exists*; what changed is that each of these
> values is now sealed before it reaches the disk. The exceptions — the things that
> must stay readable to find a record at all — are listed in §1b, and there are
> nine of them, all metadata.

> **v1.7 added three data paths, none of them off the device:** Android's SAF
> picker returning a file's real bytes (§5), on-device ML Kit recognition (§5a),
> and an IndexedDB database for documents, text and optional originals (§1a).

---

## 1. What is stored, and where

All keys are namespaced `lmru.local.` and written to `localStorage` for the
app's origin (`https://localhost` inside the Android shell, the site origin in a
browser).

| Key | Contents | Sensitivity |
| --- | --- | --- |
| `memories` | Every saved record: title, body text, category, tags, dates, optional link, optional image thumbnail (data URI), file name/type/size, source label | **High** — this is the user's personal record |
| `reminders` | Title, notes, due time, repeat rule, status, optional link to a memory | High |
| `tasks` | Title, notes, deadline, priority, status | High |
| `notifications` | The in-app inbox: reminder titles and timestamps | High |
| `conversations` | Ask AI conversations: the user's questions and the locally generated answers | High |
| `auth.accounts` / `auth.user` | Account list on this device: name, email, id, created date. **No password is stored, and none is verified** (see §6) | Medium — an email address is personal data |
| `sources.items`, `sources.history`, `sources.flags` | Imported document *references* and an activity log (what was imported, when) | Medium |
| `intelligence.*` | Derived index: extracted entities, relationship scores, suggested facts, search records | High — derived from the records above |
| `ai.usage`, `ai.privacy` | Local counters and the user's AI privacy switches | Low |
| `search.recentSearches`, `search.recentQuestions` | The last few search terms and questions the user typed | Medium |
| `recovery.quarantine`, `recovery.rows`, `recovery.deleted` | **v1.5** — verbatim copies of unreadable payloads, repaired rows, and recently deleted records, so nothing is lost and deletes can be undone | High |
| `meta.schema`, `meta.snapshot` | **v1.5** — schema version, migration list, and a pre-upgrade copy of the user collections | High |
| `documents.records` | **v1.6** — extracted document text (capped at 200,000 characters per file), its blocks with page/offset, the fields found with their verbatim quotes, the classification, the file name/type/size and content hash. **The original file is not copied** | **High** — a bill or medical document's contents live here in plain text |
| `documents.settings` | Pause flag and the confirm-before-saving preference | Low |
| `documents.errors` | Processing failures: timestamp, document id and a **code** — never document text | Low |
| `onboarding.done`, UI preferences | Flags only | Low |

**What is never stored:** passwords, payment data, contacts, calendar entries,
location history, SMS, call logs, device identifiers, advertising IDs, or
anything read from another app. There is no field in the data model for them.

**Image thumbnails** are re-encoded in the page (max edge 900 px, JPEG q0.72)
before being stored as a data URI. The original file is never copied, uploaded
or retained.

### Storage **is** encrypted — and here is exactly what that means

Since v2.0 every value in the table above is sealed with AES-256-GCM before it is
written, and opened only after a read. Sealing happens in
`src/services/local/storage.ts` (localStorage) and
`src/services/documents/idb.ts` (IndexedDB rows and blobs), so a code path that
bypasses those two files would write plaintext — the QA suites read raw storage
cursors to prove that no path does.

The key never leaves the crypto engine. On Android it is a non-exportable AES-256
key in the **Android Keystore**; in a browser it is derived from the vault
passphrase with PBKDF2-SHA256 (600 000 rounds). The passphrase itself is never
stored, and there is no recovery key: forget it and the records are gone, which is
what "not recoverable by anyone else" costs.

Full detail: [`SECURITY-ARCHITECTURE.md`](SECURITY-ARCHITECTURE.md) and
[`ENCRYPTION-AND-KEY-MANAGEMENT.md`](ENCRYPTION-AND-KEY-MANAGEMENT.md).

#### 1b. The nine things that stay readable

A database that cannot see its own keys cannot find a record. These are the
plaintext exceptions, all metadata, none of them personal content:

| Plaintext | Why |
| --- | --- |
| `lmru.local.` key names, IndexedDB store names | the store has to know where to look |
| record **ids** inside sealed rows (`{ id, __sealed }`) | to look the row up at all |
| record **counts** and **byte sizes** | the storage screen and the deletion audit |
| envelope headers `{ v, alg, kid, iv, ct }` | the key id picks the right key after a rotation; the IV is not secret |
| the **keyring record** (a *wrapped* key) | useless without the passphrase or Keystore key |
| migration / rotation / restore **ledgers** | ids, counts, timestamps — no content |
| `lmru.security.prefs` | security toggles; must be readable while locked |
| `lmru.local.onboarding.done` | a boolean; must survive key destruction |
| quarantine copies of records that would not decrypt | verbatim bytes the app could not open — still sealed, kept so nothing is lost |

**What an observer with the raw files can still learn:** that LMRU is installed,
roughly how many records of each kind exist, when the last migration/backup
happened, the passphrase KDF parameters (iterations, salt) and the key id. They
cannot read a single memory, name, phone number, document or transcript.

**Android system backup** remains disabled (`android:allowBackup="false"`), so
neither the ciphertext nor the Keystore-wrapped key is swept into a cloud backup.

**The old `SecureStorageBridge` is not used for any of this.** v2.0 does not
reuse it: a small-string preference store is the wrong tool for a data key, and
the v2.0 bridge (`VaultKeyBridge`) is a separate implementation that performs real
Keystore wrapping, with a `BiometricPrompt`-gated alias. Both are compiled-only —
no device has run them (see `docs/ANDROID-TESTING-CHECKLIST.md` §7).

---

## 1a. v1.7 — the document stores

| Store | Where | Contents | Notes |
| --- | --- | --- | --- |
| `lmru-documents` (IndexedDB) | origin-private | document records, extracted text, page text, OCR output, thumbnails, hashes, processing state, and a kept original **if the user turns that on** | **Sealed per row since v2.0** (`{ id, __sealed }`); the `meta` store stays unsealed because it holds the keyring and ledgers. Cleared by "delete all data", and by the browser clearing site data. |
| `lmru.local.documents.records` (localStorage) | origin-private | **metadata only** after migration — no text, no binaries | Kept as a slim mirror so the app can still list documents if IndexedDB fails to open. |
| `lmru.local.documents.migration` (localStorage) | origin-private | migration progress and any failure reason | Contains counts, never document content. |
| `lmru.local.documents.settings` (localStorage) | origin-private | pause, confirm-before-saving, keep-text, **keep originals (default off)**, OCR on/off | Deliberately small and separate, so a broken database cannot hide them. |

Nothing from these stores is transmitted, and no code path puts document text into
a notification, a toast, or a console log. The document error log records a *code*
and a generic sentence (asserted by the QA suite).

## 2. Network activity

**None, by construction.**

- The production web build contains no `fetch`, `XMLHttpRequest`, WebSocket or
  beacon call to any third-party host. There is no analytics, crash reporter,
  telemetry, ad SDK, font CDN or remote image loader. Fonts are system fonts;
  icons are inline SVG components.
- The dev server and HMR only exist in development (`npm run dev`); they are not
  part of a build.
- The Android production configuration sets `server.cleartext: false`,
  `android.allowMixedContent: false`, `webContentsDebuggingEnabled: false`, and
  the manifest declares `android:usesCleartextTraffic="false"` with a
  network-security-config that refuses cleartext on every domain.
- QA asserts this rather than assuming it: `qa-native.mjs` and
  `qa-release.mjs` both intercept every request and fail the run on any URL that
  is not the app's own origin, a `data:` URI or a `blob:` URI. Both pass with
  **0 external requests**.

Known exception to be aware of: if the app is ever given an AI provider
configuration in a future phase, that would necessarily add an outbound request.
No such code path is reachable in this build — the provider registry has no
provider and the AI screen says so.

---

## 3. What leaves the device (exports and sharing)

Only what the user explicitly asks for:

| Action | What happens | Where it goes |
| --- | --- | --- |
| **Create an encrypted backup (v2.0, recommended)** | Builds an AES-256-GCM file (`.lmrub`) of the selected categories, keyed from a password the user types, and hands it to the browser's download flow | Wherever the user saves it. Restorable on another device with the password only. The app never stores a copy |
| **Export as JSON** | Builds a **plaintext** JSON file of the selected categories, with the warning inside the file, and hands it to the browser's download flow | Wherever the user saves it. This is the deliberate escape hatch and is labelled as unencrypted everywhere it appears |
| **Copy a link / open a link** | Opens the record's link in the system browser | The link's own site, which the app does not control |
| **Share sheet** | Not implemented — the app has no share target | — |
| **Clipboard** | Not used anywhere — the app never reads or writes the clipboard | — |

The backup file is plain JSON. It is not encrypted, and the UI says so before
the file is created: anyone who obtains the file can read every record in it.
That is a deliberate, stated trade-off in exchange for a backup the user can
actually read and restore.

---

## 4. Permissions, and why each one exists

**In a browser:** the app requests a microphone stream only when the user taps
the record/voice button, and it never asks for camera, geolocation,
notifications (except an explicit foreground-notification opt-in), or persistent
storage.

**In the Android shell** (manifest, all runtime-requested on first use of the
feature, never at launch):

| Permission | Used for | Requested when |
| --- | --- | --- |
| `RECORD_AUDIO` | Voice note recording / dictation | The user taps record |
| `POST_NOTIFICATIONS` | The reminder the user asked the app to notify about | The user enables notifications |
| `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `READ_MEDIA_AUDIO` | The system photo/audio picker | The user taps attach → photo |
| `READ_CONTACTS`, `READ_CALENDAR` | Declared for the contacts/calendar capability row. The row currently reports **unsupported**; no contacts or calendar data is read | Never yet — the feature is not implemented |
| `RECEIVE_BOOT_COMPLETED` | `BootReceiver` re-arms the user's own scheduled reminders after a reboot | Not runtime; no dialog |
| `INTERNET` | Required by the WebView component itself | Not runtime |

**Deliberately not requested:** `MANAGE_EXTERNAL_STORAGE`,
`READ/WRITE_EXTERNAL_STORAGE` (SAF and the media picker need neither),
`QUERY_ALL_PACKAGES`, `ACCESS_FINE_LOCATION`, `READ_SMS`, `READ_CALL_LOG`,
`SCHEDULE_EXACT_ALARM` (reminders use inexact alarms on purpose), `CAMERA`,
`BODY_SENSORS`, `ACTIVITY_RECOGNITION`.

Permission rationale is shown in-product on the capability screen
(Settings → Native capabilities), which states per capability whether the
current runtime can do it at all.

---

## 5. Files, documents and URIs

> **v1.7:** a file chosen in Android's picker is now read as **bytes** through
> `readDocumentBytes` / `readDocumentChunk`, which accept only `content://` URIs the
> picker returned. The bytes exist in memory for the duration of extraction and in
> IndexedDB only if the user enabled *Keep original copies*. No storage permission
> is involved: the SAF grant is the permission, and it can be withdrawn by the
> user, after which reads fail with "access withdrawn" instead of a stale file.
>
> **Scanned PDFs.** To recognise pages without a text layer, Kotlin writes the PDF
> to a cache file, renders the requested pages with `PdfRenderer`, and deletes the
> cache file in a `finally` block. The rendered bitmaps are recycled page by page.
>
> **§5a — On-device text recognition.** ML Kit's Latin model ships inside the APK
> (`assets/mlkit-google-ocr-models/…`, `lib/*/libmlkit_google_ocr_pipeline.so`) and
> runs in-process. There is no key, no account, no network call, and no telemetry.
> Recognised text is stored exactly where extracted text is stored, marked with its
> source so the UI and Ask AI can say it was recognised rather than read.
>
> **What "delete" means for a document (v1.7):** deleting the extracted text leaves
> the record, the file reference and any memory; deleting the document removes the
> record, its text, its page text, its thumbnail and any kept original; clearing all
> documents empties the IndexedDB stores and keeps the memories they created.

- **Documents** are chosen through the platform picker: the browser file input
  on the web, the WebView's own file chooser on Android (no storage permission).
  The app stores the chosen file's **name, type, size and a content hash**, plus
  the text it extracted locally, capped at 200,000 characters. It never copies the
  file into its own storage.
- **v1.6 extraction runs entirely in the page.** PDF objects are parsed and
  inflated with the platform's own zlib; DOCX is read with a hand-written ZIP
  reader; images/audio/video are decoded only for dimensions, duration and a video
  frame. No OCR engine, no speech-to-text service and no model is involved, so no
  document or media content is sent anywhere. `qa-documents.mjs` asserts **zero
  external network requests** for the whole suite.
- **v1.6 previews never leak content.** Rows, notifications and list subtitles go
  through `safePreview()`, which shows the type and nothing else for documents that
  look sensitive (IDs, bank details, payslips, prescriptions). Document text is
  never written into a notification.
- **Content URIs** granted by SAF are held only while the pick is in use;
  `releaseUri` exists to drop the grant explicitly.
- **Blob URLs** created for previews are revoked after use; the audio recorder
  revokes its own blob URL on discard.
- **Links** are the only external navigation. Every anchor goes through
  `safeExternalUrl()`, which returns a URL only for `http:`/`https:`; a stored
  `javascript:`, `data:`, `file:` or unparseable value is rendered as plain text
  with an explanation instead of a link. `qa-release.mjs` asserts this by
  planting a `javascript:` URL in a record and inspecting every anchor.

---

## 5b. Permissions (v1.7 unchanged)

No permission was added. The manifest still declares nine permissions and none of
them is a storage permission; `scripts/verify-native-contract.mjs` fails the build
if `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE` or `MANAGE_EXTERNAL_STORAGE`
ever appears. ML Kit's bundled model needs no Play Services download and no
permission of its own.

## 6. Accounts and authentication — the honest version

The app's "account" is local and cosmetic: any email and any password of 4+
characters creates a local session. **No password is stored and no password is
verified** — signing in with a known email address does not require the password
that was used to create it. The Auth screen and the README say this. It exists
so the app's flows can be explored, not to protect data against someone holding
the device.

Storage of the email address is the only personal identifier the app keeps.

---

## 7. Input handling and script injection

- React escapes everything by default; the codebase contains **no**
  `dangerouslySetInnerHTML`, no `innerHTML` assignment, and no dynamic `<script>`
  construction.
- `qa-release.mjs` proves it end to end: a memory titled
  `<img src=x onerror="window.__xss=1">` with a `<script>` body is rendered as
  literal text and the injected script never runs.
- Form inputs are length-bounded by the UI and validated before use: links must
  parse as `http(s)`, dates must produce a valid `Date`, numbers are clamped.
  Imported JSON is validated structurally before anything is written
  (`BackupService.validate`), and rows that fail validation stop the import
  instead of being written half-way.

---

## 8. Logging

- The production build logs nothing about the user. One `console.warn` existed
  in the import path and included a **file name**; it has been removed from
  production (kept behind `import.meta.env.DEV`, with the name removed even
  there).
- No error reporting service, no stack-trace upload, no identifiers.
- Storage failures and data-corruption events are reported **in the UI** (a
  banner, the Data & recovery screen), not in a console or a log file.

---

## 9. Deletion, and what "delete" means

| Action | What is removed |
| --- | --- |
| Delete a memory | The record, its derived index rows, and any reminder link. **A recovery copy is written first** and kept in `recovery.deleted` (bounded to the 10 most recent deletes / 400 kB) until the user restores or discards it |
| Delete a reminder or task | Same pattern: recovery copy first, then removal |
| Remove DEMO data | Only records carrying `isDemo: true` |
| **Remove all local data** | Every `lmru.local.*` key, including the recovery copies, after an explicit confirmation that says so |
| Uninstall the app / clear site data | Everything, immediately — the app has no server-side copy to fall back on |

Nothing is deleted silently: destructive actions are confirmed, are undoable for
a window, and are listed on the Data & recovery screen until they age out.

---

## 10. Verification checklist for this document

| Claim | How it is checked |
| --- | --- |
| No network requests | `qa-native.mjs` and `qa-release.mjs` intercept all requests and fail on any external URL — both pass with 0 |
| No HTML injection | `qa-release.mjs` plants markup in a record and asserts it renders as text and does not execute |
| Only http(s) links become anchors | `qa-release.mjs` plants a `javascript:` URL and inspects every anchor's `href` |
| No encryption claim | `qa-release.mjs` asserts the Settings copy never says "encrypted" without "not" |
| Corrupt data is never silently dropped | `qa-release.mjs` corrupts a key, reloads, and finds a verbatim copy in quarantine plus a visible report |
| Deletion is reversible | `qa-release.mjs` deletes a memory, presses Undo, and separately restores after a reload |
| Permissions are declared, not over-declared | `scripts/verify-native-contract.mjs` cross-checks the manifest against the TS contract (9 permissions, all accounted for) |

Anything in this document that is about the **Android shell** (Keystore-backed
secure storage, SAF grants, permission dialogs) has been written and compiled
but **never observed on a device** — those items are listed as blockers in
`docs/ANDROID-TESTING-CHECKLIST.md`.

---

## 11. v1.7 verification of this document

| Claim above | How it is checked |
| --- | --- |
| No network requests | `qa-release.mjs` fails the run if any request leaves the origin; `qa-documents.mjs` counts console errors |
| Nothing sensitive in logs | `qa-documents.mjs` asserts the document error log holds no document text |
| Records not duplicated into localStorage | `qa-documents.mjs` asserts the migrated rows carry no text and no base64 |
| Legacy data survives a failed migration | `qa-documents.mjs` blocks IndexedDB in a fresh context and asserts the old rows are still readable |
| Only the picker's URIs are readable | `DocumentBytesBridge.parse()` rejects every non-`content` scheme; `verify-native-contract.mjs` keeps `MANAGE_EXTERNAL_STORAGE` out of the manifest |
| OCR runs on the device | The APK contains the model and the native pipelines; `ocrCapability()` reports `onDeviceOnly: true` and `bundled: true` |

**Not verified by execution:** no byte was read and no page was recognised on real
Android hardware in this phase, because no emulator or device was available.

---

## 12. v1.8 — audio, speech and what it changes

### 12.1 What the microphone can do, and when

| Event | When it happens | What the app does |
| --- | --- | --- |
| Microphone permission request | Only when you tap **Record** (audio screen) or the mic on the Ask AI composer. Never at launch, never during onboarding, never twice in a row. | `RECORD_AUDIO`, one feature at a time |
| Microphone opened | Only while the recording panel is visible | `MediaRecorder` (Android) / `MediaRecorder` (browser) |
| Microphone closed | Stop & keep, Cancel, or leaving the screen | The take is written or discarded |
| Recording in the background | **Never** | No foreground service, no background worker, nothing scheduled |
| Recording without a visible indicator | **Never** | The panel is the only thing that starts a take |

A refused permission stops the take and produces a sentence, not an empty
recording. `NativeStatus` shows the permission state Android reports, and calls it
"permission required" or "blocked in Android settings" — never "works".

### 12.2 The only network access in this feature

| Action | Network | Consent |
| --- | --- | --- |
| Import, record, decode, transcribe, extract, approve, search | none | — |
| Install a speech model | one HTTPS download from the URL shown on the sheet | **explicit tap**, size and source shown first |

There is no cloud transcription, no AI provider, no API key and no automatic model
download anywhere in the audio path. `qa-audio.mjs` asserts that no request leaves
the page during the whole suite (imports, transcription, approval, Ask AI).

### 12.3 What is stored, and where

| Data | Where | Default |
| --- | --- | --- |
| Recording metadata (name, size, duration, MIME, hash, status) | IndexedDB `audio` | always |
| Transcript text and parts | IndexedDB `transcripts`, `segments` | always, after transcription |
| Your corrections | IndexedDB `segments.correctedText` (the original stays beside it) | when you edit |
| Original audio bytes | IndexedDB `audioBlobs` | **only if "keep original audio" is on** |
| Job/progress state | IndexedDB `audioJobs` | always |
| Speech model | app-private `filesDir/vosk` (not in any database) | only after install |

No audio bytes, no transcript text and no base64 ever reach `localStorage`; the QA
suite exports the library and asserts the JSON contains no audio data.

### 12.4 Deletion

| Action | Removes | Keeps |
| --- | --- | --- |
| Delete a transcript part | that part's text (marked, then removed) | the recording and the other parts |
| Delete the transcript only | transcript + parts | the recording |
| Exclude a recording | nothing — it stops being searchable and citable | everything |
| Delete the recording | record, transcript, parts, kept bytes | memories, unless you also tick "delete the memories it created" |
| Delete + memories | all of the above, including the memories approved from it | — |

Deletion is applied to the linked rows as well as the record, so no orphaned
transcript is left searchable — `qa-audio.mjs` proves that a deleted recording
leaves zero parts behind and its memories disappear only when asked.

### 12.5 Notifications

**Transcript text never appears in a notification preview.** A reminder created
from a proposal carries the reminder's own title; the preview is built from that
title and the due time, never from the transcript body or its exact-quote line.

### 12.6 Verification of this section

| Claim | How it is checked |
| --- | --- |
| No network during audio work | `qa-audio.mjs` — every request during the suite is to the local dev server only |
| Microphone only on a tap, refusal handled | `qa-audio.mjs` — stubs `getUserMedia` to reject, taps Record, asserts no record was added and a message appeared |
| No transcript in localStorage | `qa-audio.mjs` export check plus the repository code (only IndexedDB stores are written) |
| Exclusion stops answers | `qa-audio.mjs` — search returns nothing while excluded, the record still exists |
| Deleting an audio removes linked rows | `qa-audio.mjs` — parts = 0, memories removed only with the flag |
| Voice input never auto-submits | `qa-audio.mjs` — recognised text lands in the composer, zero messages sent |

**Not verified by execution:** the microphone, the foreground behaviour and the
Android permission dialogs were not exercised, because no emulator or device was
available. They are in `docs/ANDROID-TESTING-CHECKLIST.md`.

---

## 13. v1.9 — contacts, calendars, alarms and background jobs

### 13.1 New permissions

| Permission | Requested | When | What it unlocks |
| --- | --- | --- | --- |
| `READ_CONTACTS` (API 23+) | yes | only from the tap on **Contacts → Allow contacts access** | read-only, paged reads of the contacts you choose |
| `READ_CALENDAR` (API 23+) | yes | only from the tap on **Calendar → Allow calendar access** | read-only reads of the calendars you switch on |
| `POST_NOTIFICATIONS` (API 33+) | yes | from the reminders screen | system notifications, with Snooze/Done actions |

Not requested, at all: `WRITE_CONTACTS`, `WRITE_CALENDAR`, `SCHEDULE_EXACT_ALARM`,
`FOREGROUND_SERVICE`, `READ_CALL_LOG`, `READ_SMS`, `ACCESS_FINE_LOCATION`,
`QUERY_ALL_PACKAGES`. The manifest contains no write permission for contacts or
calendars, so even a bug could not modify your address book or your events.

Receivers declared: `BootReceiver` (`BOOT_COMPLETED`, `MY_PACKAGE_REPLACED`, `TIME_SET`,
`TIMEZONE_CHANGED`) and `NotificationActionReceiver` (internal, `exported=false`).

### 13.2 What is stored, and where

| Store | Keys / rows | Contents | Personal? |
| --- | --- | --- | --- |
| IndexedDB `lmru-documents` v3 | `contacts` | imported names, every phone number and email, labels, provider update time | **yes** — on-device only |
| | `contactLinks` | contact ↔ memory links with the evidence that produced them | **yes** |
| | `calendars` | calendar names, account labels, colours, zones, your opt-in flag | yes (lightly) |
| | `calendarEvents` | mirrored occurrences: title, description, location, times, zone, recurrence, status | **yes** |
| | `syncState` | per-source last read time, window, counts, last error | no |
| | `reminderSchedule` | reminder id, alarm id, due time, route, state, error | no (ids only) |
| | `jobs` | per-job WorkManager state, attempts, last result sentence | no |
| SharedPreferences `lmru.alarms` | `scheduled` | alarm id, title, body, due time, route, dedupe key | **yes** — the stored alarm payload |
| | `fired` | `alarmId@dueIso` markers, last 200 | no |
| SharedPreferences `lmru.notifications` | `actions` | `{alarmId, action, atMs}`, last 50 | no |
| SharedPreferences `lmru.work` | `results`, `handled` | last job result per kind, missed-reminder markers | no |

Nothing from any of these tables is written to `localStorage`, and none of them is sent
anywhere. There is no analytics call, no crash reporter, and no network request that
carries personal data.

### 13.3 What a notification shows

By default a reminder notification reads **"Reminder"** and the time — not the
reminder's title, not a name from a contact, not a phone number. The reason is the lock
screen: anyone holding the phone can read it. The notification id and the deep-link
route (`reminder:<id>`) contain only an identifier.

Missed-reminder summaries say *how many* arrived (`lmru.maintenance`, low importance),
never what they were.

### 13.4 What leaves the phone

**Nothing.** Contacts and calendars are read from local providers, mirrored into the
local database, and used by the local answer engine. There is no upload, no sync
account, no backup endpoint, and no AI provider — the AI provider architecture exists but
no provider is configured, and the local engine is what answers.

### 13.5 Deletion, and what it means

| Action | Deletes | Leaves alone |
| --- | --- | --- |
| Exclude a contact | that contact's links | the imported contact row (it can be re-included) |
| Remove an imported contact | LMRU's copy and its links | the record on your phone; memories it was linked to |
| Delete all imported contact data | every contact copy and every link | memories; your address book |
| Deselect a calendar | that calendar's mirrored occurrences | the calendar itself; memories approved earlier |
| Forget the calendar mirror | every mirrored occurrence, all opt-ins, the sync state | approved memories, with their provenance |
| Complete/delete a reminder | the alarm | the alarm's fired markers expire on their own (last 200) |
| "Forget everything" (existing v1.5 control) | the local databases | nothing outside the app |

### 13.6 What is *not* protected

- Imported contact and calendar copies are protected by Android's app sandbox, not by a
  second layer of encryption. On a rooted or debug-enabled device they can be read.
- A notification, even with generic text, reveals *that* a reminder exists at a time.
- Android may keep a cancelled alarm's `PendingIntent` alive briefly; the fired-ledger is
  what stops a duplicate notification, not encryption.
- After a force-stop, alarms and jobs do not run until the app is opened again. That is
  an availability limitation, not a privacy one, and it is stated on the capability
  screen.
