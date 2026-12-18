# Implementation report — v1.9 Contacts, Calendar & Android Background Intelligence

13 December 2026. Fifteen sections, in the order the brief asked for them.

A note before anything else: **no physical device or emulator was available.** Every
piece of Kotlin in this report compiles; none of it has been executed on Android. Where
that matters — permission dialogs, provider reads, alarm delivery, reboot recovery — the
report says so instead of implying a test that did not happen.

---

## 1. Files

### Native (Kotlin)

| File | Lines | Status |
| --- | --- | --- |
| `bridges/ContactsBridge.kt` | 259 | **new** — read-only, paged `ContactsContract` |
| `bridges/CalendarBridge.kt` | 286 | **new** — read-only `CalendarContract` list/instances/reminders |
| `bridges/BackgroundTaskBridge.kt` | 326 | **rewritten** — route, dedupe key, snooze, rescheduleAll, fired ledger |
| `bridges/NotificationBridge.kt` | 243 | **rewritten** — two channels, actions, pending route, maintenance note |
| `bridges/IsoTime.kt` | — | `fromMillis` added |
| `receivers/AlarmReceiver.kt` | 58 | **rewritten** — dedupe before posting, actions attached |
| `receivers/NotificationActionReceiver.kt` | 93 | **new** — Snooze / Done |
| `receivers/BootReceiver.kt` | 75 | **rewritten** — boot, update, time and time-zone changes |
| `work/LmruWorker.kt` | 222 | **new** — three jobs, persisted results |
| `work/WorkBridge.kt` | 140 | **new** — enqueue/cancel/status with constraints and backoff |
| `LmruNativePlugin.kt` | 1077 | 16 new `@PluginMethod`s (65 total) |
| `AndroidManifest.xml` | — | `NotificationActionReceiver`; `TIME_SET` + `TIMEZONE_CHANGED` added to `BootReceiver` |
| `app/build.gradle`, `variables.gradle` | — | `work-runtime-ktx` 2.9.1, `workManagerVersion` |

### App (TypeScript / React)

| File | Lines | Status |
| --- | --- | --- |
| `src/services/people/types.ts` | 96 | new |
| `src/services/people/text.ts` | 54 | new |
| `src/services/people/repo.ts` | 287 | new |
| `src/services/people/link.ts` | 221 | new |
| `src/services/people/index.ts` | 439 | new |
| `src/services/calendar/types.ts` | 107 | new |
| `src/services/calendar/range.ts` | 194 | new |
| `src/services/calendar/classify.ts` | 74 | new |
| `src/services/calendar/repo.ts` | 228 | new |
| `src/services/calendar/index.ts` | 626 | new |
| `src/services/calendar/askBridge.ts` | 127 | new |
| `src/services/reminders/scheduler.ts` | 319 | new |
| `src/services/reminders/index.ts` | 116 | new — `ScheduledReminderService` |
| `src/services/jobs/index.ts` | 211 | new |
| `src/services/native/contacts.ts` | 203 | new |
| `src/services/native/calendar.ts` | 226 | new |
| `src/services/native/work.ts` | 146 | new |
| `src/services/documents/idb.ts` | — | **DB_VERSION 3**, seven additive stores |
| `src/services/native/types.ts`, `notifications.ts`, `background.ts`, `index.ts` | — | v1.9 methods and rows |
| `src/services/assistant/{evidence,citations,composer,LocalAnswerEngine}.ts` | — | calendar + contact evidence and citations |
| `src/types/index.ts` | — | `SourceKind += calendar|contact`, calendar/contact citation fields, `EvidenceCalendarRef`, `EvidenceContactRef` |
| `src/screens/Contacts.tsx` | 587 | new |
| `src/screens/Calendar.tsx` | 430 | new |
| `src/screens/Sources.tsx`, `NativeStatus.tsx`, `src/App.tsx`, `src/store/AppContext.tsx`, `src/components/ask.tsx` | — | navigation, on-device panel, five runtime rows, citation rendering, notification route hand-off |
| `qa-contacts.mjs` / `qa-calendar.mjs` / `qa-background.mjs` / `qa-reminders.mjs` | 374 / 337 / 197 / 671 | new + extended |
| `docs/CONTACTS-AND-CALENDAR.md`, `docs/REMINDERS-AND-BACKGROUND.md` | — | new |
| `README.md`, `CHANGELOG.md`, `docs/PRIVACY-AND-DATA-FLOW.md`, `docs/RELEASE-READINESS.md`, `docs/ANDROID-TESTING-CHECKLIST.md` | — | updated |

---

## 2. Contacts

- **Read-only.** `READ_CONTACTS` only; the manifest has no `WRITE_CONTACTS` and the
  bridge exposes exactly three methods (`capability`, `count`, `page`). The QA suite
  asserts both facts against the module source.
- **Permission on activation, with an explanation first.** The permission sheet lists
  what is read, that there is no write permission, that nothing is uploaded, and that
  deletion only removes LMRU's copy.
- **Never a silent import.** `importSelected` takes exactly the ticked rows;
  `importAll` refuses unless called with `confirmAll: true` (proven by a test that calls
  it without the flag and gets zero imported).
- **Fields:** display name, every phone (value + digits + label), every email, provider
  update time, import time. Missing fields stay missing and are labelled as such.
- **Duplicates:** by provider id, then by normalised name *plus* a shared number or
  address. A second import of unchanged rows is reported as "already up to date";
  a changed number updates in place (tested).
- **Denial and revocation:** state read from the OS each time (`granted`, `denied`,
  `permanently-denied`, `prompt`); a revoked permission fails new reads with a readable
  reason and leaves stored copies until the user deletes them.
- **No logging:** no contact field is written to the console, and the QA suite scans all
  of `localStorage` for an imported number and email and finds neither.

---

## 3. Calendar

- **Read-only, opt-in per calendar.** `refreshCalendars` records the provider list with
  `selected: false` on every entry; a sync with nothing selected is *refused*
  (`noSelection`), not answered with an empty list.
- **Bounded reads:** −30 / +120 days by default (clamped to ±365), ≤ 800 occurrences,
  id-list filtered on the native side (an empty id list is a refusal in Kotlin too), and
  a capped read reported as `truncated`.
- **Fields:** calendar (name, account, type, owner, colour, access level, read-only,
  primary, visible, time zone) and occurrence (title, description, location, start/end,
  all-day, recurrence rule, `STATUS_*`, time zone, reminder offsets where exposed).
- **Awkward cases, handled explicitly:** missing descriptions stay empty; cancelled
  events are shown as cancelled and never proposed; tentative events are labelled;
  recurrence is stored per occurrence with the rule kept; the event's own zone is kept
  while display uses the phone's zone, labelled with name and offset; duplicate copies
  across calendars are listed separately; deselection forgets that calendar's mirror.
- **No mutation:** no insert/update/delete exists in `CalendarBridge.kt` and the QA
  suite asserts that `WRITE_CALENDAR` appears nowhere in the calendar module.

---

## 4. Permissions and privacy

| Permission | When | Why |
| --- | --- | --- |
| `READ_CONTACTS` | tap on *Allow contacts access* | paged read of chosen contacts |
| `READ_CALENDAR` | tap on *Allow calendar access* | read of chosen calendars |
| `POST_NOTIFICATIONS` (33+) | reminders screen | system reminders with actions |

Not requested: `WRITE_CONTACTS`, `WRITE_CALENDAR`, `SCHEDULE_EXACT_ALARM`,
`FOREGROUND_SERVICE`, `QUERY_ALL_PACKAGES`, `READ_SMS`, `READ_CALL_LOG`. The contract
script confirms **9 manifest permissions, all accounted for**.

Stored locally only: IndexedDB `lmru-documents` v3 (`contacts`, `contactLinks`,
`calendars`, `calendarEvents`, `syncState`, `reminderSchedule`, `jobs`) plus
SharedPreferences `lmru.alarms` / `lmru.notifications` / `lmru.work` holding alarm ids,
fired markers and action presses — no titles in the ledger. Notifications are generic by
default. Nothing leaves the device.

---

## 5. Contact → memory: measured results

All from `qa-contacts.mjs` (52 checks) with synthetic contacts and memories:

| Case | Result |
| --- | --- |
| Unique full-name match ("Call with Rahul Sharma") | auto-confirmed, evidence `name`, strong |
| First-name-only mention ("Rahul mentioned the audit") | **proposed**, never confirmed, first name quoted |
| Phone number in a memory, no name | auto-confirmed, evidence `phone` |
| Email address in a memory | strong evidence (same rule) |
| Two contacts both called "Rahul" | question returns **ambiguous**, no contact chosen |
| Full name given when two share a first name | resolved correctly |
| Rejected link | never re-proposed |
| Excluded contact | zero links, immediately |
| Memory deleted | link pruned |
| Memory created in the app and linked | answerable by name; contact shown as its own citation kind |
| Import 2 of 3 rows (one with no name/number/email) | 2 imported, 1 reported unusable |
| Re-import unchanged | 0 imported, 2 reported as already up to date |
| `importAll` without confirmation | refused with a stated reason |
| Changed number | updated in place, count unchanged |
| Delete all imported data | contacts 0, links 0, memories intact |

---

## 6. Calendar → memory: measured results

From `qa-calendar.mjs` (61 checks):

| Case | Result |
| --- | --- |
| Calendar list read, nothing selected | 2 calendars, 0 selected |
| Meeting / appointment / deadline / birthday | all four proposed |
| Plain "Busy" block | not proposed |
| Cancelled event | never proposed |
| Same meeting in two calendars | reported as one duplicate pair |
| `tomorrow`, `today`, `next week`, `December`, `in 3 days`, ISO date | correct windows |
| `this weekend` | flagged **ambiguous** with "this weekend or next weekend?" |
| No date phrase | no window; caller falls back to "the next two weeks" |
| Classification | standup→meeting, dentist→appointment, invoice→deadline, birthday, release→project event, exam→important date, all-day→important date, unknown→event |
| State wording | future = "scheduled — has not happened yet"; past = "was scheduled — LMRU does not know whether it happened"; cancelled = "cancelled in the calendar" |
| Approve a proposal | exactly 1 memory, containing "was scheduled" and "LMRU did not attend it", `sourceId: calendar`, `sourceLabel: Work` |
| Approve again | same memory id, no duplicate |
| Reject | not offered again |
| Deselect calendar | its mirrored occurrences gone |

---

## 7. WorkManager

- Three **unique** jobs (`lmru-schedule-rearm`, `lmru-missed-reminders`,
  `lmru-integrity-check`) with `ExistingWorkPolicy.KEEP`, `NetworkType.NOT_REQUIRED`,
  battery-not-low (and optional charging) constraints, exponential backoff at 30 s with
  up to 3 attempts, and a 7-day delay clamp.
- Idempotent by construction: the re-arm calls the same `rescheduleAll()` as the boot
  receiver; the missed-reminder summary writes an `id@at` marker so each reminder is
  counted once; the integrity job only removes unparseable or duplicate entries.
- **Status persisted** (WorkManager state + worker's own `lastStatus` / `lastDetail` /
  `lastRunIso`) and mirrored to the `jobs` store; `workStatus` returns it.
- **No polling, no periodic work, no scanning.** A `Worker` cannot run JavaScript, so
  documents, audio and answers are explicitly out of scope for it.
- **Not a substitute for an exact alarm:** reminders use `AlarmManager`, never
  WorkManager. `qa-background.mjs` asserts the scheduler source contains
  `backgroundTaskBridge.schedule` and no reference to the work bridge at all.
- In a browser the whole layer reports `unavailable` with a reason; maintenance returns
  `skipped: [3 kinds]` and the status rows say "Unsupported here".

---

## 8. Reminders and notifications

- One alarm per active reminder, keyed `rem_<id>`, with
  `dedupeKey = <id>@<dueAtIso>` — an edit replaces, a re-sync cannot double-arm.
- **Snooze** (notification action, 10 minutes) moves the existing alarm; **Done**
  cancels it; both clear the notification and record `{alarmId, action, atMs}` in a
  ledger of the last 50, which the app drains on next open and applies to the list.
- **Deep links:** every reminder notification carries `route = reminder:<id>`; consumed
  exactly once (so a relaunch does not reopen a dismissed reminder).
- **Two channels:** `lmru.reminders` (default importance, with actions) and
  `lmru.maintenance` (quiet summaries, notification id 42001).
- **Generic text by default:** title "Reminder", body naming only the time. Asserted by
  a QA check that fails if the reminder's own words appear.
- **Overdue reminders are not armed** — they are shown in the app and recorded as
  overdue.
- **No exact alarms.** `SCHEDULE_EXACT_ALARM` is absent; `NativeStatus` states that
  reminders may arrive minutes late.

---

## 9. Boot and app recovery

- `BootReceiver` listens for `BOOT_COMPLETED`, `MY_PACKAGE_REPLACED`, `TIME_SET` and
  `TIMEZONE_CHANGED`, and in every case calls `rescheduleAll()` (restoring only alarms
  still ahead of now) and enqueues one unique WorkManager re-arm with `REPLACE`.
- It never starts the activity, never posts a notification by itself, never scans, and
  never re-fires a passed occurrence — those are counted and reported as `overdue`.
- The app also re-arms on start (`runOpenAppMaintenance`) and reconciles anything
  Android changed while it was closed.
- **Stated limitation:** after a force-stop Android blocks receivers until the app is
  launched again. This appears word-for-word on the capability screen and in
  `docs/REMINDERS-AND-BACKGROUND.md`.

---

## 10. IndexedDB migration

- `DB_VERSION` **2 → 3**; seven stores added: `contacts`, `contactLinks`, `calendars`,
  `calendarEvents`, `syncState` (keyPath `source`), `reminderSchedule`, `jobs`
  (keyPath `kind`).
- Purely additive: no store renamed, rewritten or dropped; `onupgradeneeded` creates
  only what is missing, so a failure aborts the transaction instead of half-applying it.
- Batch writes go through `putRows` (one transaction per batch) so a failed sync leaves
  the previous window intact; deletions are recorded (`removed`) rather than dropped
  when an approved memory depends on the row.
- Verified at runtime: all four v1.9 suites read `indexedDB.open` and find version 3
  with the expected stores, and every earlier suite (documents, audio, release,
  intelligence, integration) still passes unchanged — including the blocked-database
  path, which falls back to memory and says so.
- **No personal data in `localStorage`**: asserted by scanning every key for an imported
  number and email.

---

## 11. Ask AI integration

- `gatherEvidence` now collects **calendar** and **contact** evidence; the calendar is
  consulted only for time/event-shaped questions, so an invoice question does not drag a
  stand-up into the answer.
- `withCalendarEvidence` composes the calendar sentence: a list with times in the
  phone's zone, the calendar name per row, and a closing line that the entries were
  **scheduled**, or "Nothing in your selected calendars for <window>", or "No calendar
  is connected to LMRU yet" — three different sentences on purpose.
- Ambiguous windows ("this weekend") produce a **clarifying question**, not an answer.
- Citations gain two kinds: `calendar` (with `startIso`, `endIso`, `allDay`, `timeZone`,
  `calendarStatus`, `scheduledOnly`) and `contact` (with the confirmed memory ids). Both
  render as their own cards; a calendar card carries a `scheduled` marker.
- The composer no longer short-circuits with "your library is empty" when a calendar can
  answer — that combination was a real defect caught by `qa-calendar.mjs` and fixed.
- Contact answers use **confirmed links only**; a first name shared by two imported
  people produces a clarifying question.

---

## 12. Exact test results

| Suite | Result |
| --- | --- |
| `qa-contacts.mjs` (new) | **52 / 52**, 0 console errors |
| `qa-calendar.mjs` (new) | **61 / 61**, 0 console errors |
| `qa-background.mjs` (new) | **41 / 41**, 0 console errors |
| `qa-reminders.mjs` | **112 / 112** (16 new v1.9 checks), 0 console errors |
| `qa-documents.mjs` | **82 / 82** |
| `qa-intelligence.mjs` | **97 / 97** |
| `qa-answer-engine.mjs` | **57 / 57** |
| `qa-integration.mjs` | **82 / 82** |
| `qa-release.mjs` | **65 / 65** |
| `qa-native.mjs` | **40 / 40** |
| `qa-audio.mjs` | **51 / 51** (one assertion updated from "IndexedDB is at version 2" to 3) |
| `qa-home.mjs` | **0 failures** (one expectation updated: 5 source groups, because the on-device panel is a new group) |
| `scripts/verify-native-contract.mjs` | **holds** — 64 TS calls, 65 Kotlin `@PluginMethod`s, 7 aliases (2 used), 9 permissions, 19 TS modules, 1 plugin |
| `npx tsc -p tsconfig.app.json --noEmit` | clean |
| `npx oxlint src` | **0 errors**, 70 warnings (all pre-existing stylistic rules) |
| `npx vite build` | success — main JS 804,240 B (242,494 B gzip), CSS 135,115 B (22,704 B gzip), `dist` 1.3 MB |
| `npx cap sync android` | success |
| `./gradlew :app:compileDebugKotlin` | **BUILD SUCCESSFUL** |
| `./gradlew :app:assembleDebug` | **BUILD SUCCESSFUL** in 2 m 18 s (then re-run in 39 s after the tab-strip fix) |

Two earlier QA suites had stale expectations caused by this phase (the database version
number, and the source-group count). Both were corrected to match the new, intended
behaviour — not loosened.

### 12.1 One defect the tests could not see

Every suite was green while the Contacts and Calendar tab strips were rendering as bare
concatenated text — `ImportImportedLinks`, `CalendarsEntriesTo remember` — with no
padding and no background. The two screens used `className="segmented"` with
`className={active ? 'active' : ''}` buttons, and no rule for either selector exists in
any stylesheet (`grep -rn segmented src/` matched only the two `.tsx` files). Behavioural
tests query `role="tab"` and the accessible name, so nothing they assert was affected.

Found by looking at `qa/contacts/02-contacts-screen-browser.png`, not by a test. Fixed by
moving both screens onto the tab strip that already exists and is already in use on the
Sources and Intelligence screens — `.src-tabs` / `.src-tab` / `.src-tab.on` in
`src/index.css` — and by wrapping both screens in `.screen-body` so the strip and the
cards below it get the app's standard 20 px gutter instead of sitting flush against the
screen edges. No new CSS was written; only existing classes were adopted.

Re-verified after the fix: `qa-contacts.mjs` 52 / 52, `qa-calendar.mjs` 61 / 61, tsc
clean, `vite build` unchanged at 804,240 B JS / 135,115 B CSS (the classes already
existed in the bundle), `cap sync` and `assembleDebug` re-run to keep the APK in step with
the source — **BUILD SUCCESSFUL in 39 s**, APK 96,458,582 B, 609 entries, SHA-256
`d67cc1159ef73953ad8c50ce26ba02f799af2c68b2bb6f254841e669262ce884`.

The lesson worth keeping: a passing suite proves the accessible tree, not the pixels.

---

## 13. APK

- Path: `android/app/build/outputs/apk/debug/app-debug.apk`
- Size: **96,458,582 bytes** (v1.8: 91,972,247 — +4.4 MB, mostly `work-runtime` and its
  lifecycle dependencies)
- SHA-256: `d67cc1159ef73953ad8c50ce26ba02f799af2c68b2bb6f254841e669262ce884`
- Entries: **609** (v1.8: 597)
- Built with: JDK 21, AGP from the project, `work-runtime-ktx:2.9.1`

It has not been installed anywhere.

---

## 14. Device testing

**None.** No emulator, no physical device, no `adb`. Everything in §1 under "Native
(Kotlin)" is compile-and-contract verified only. Specifically unproven on hardware:

- the `READ_CONTACTS` and `READ_CALENDAR` dialogs, and the "don't ask again" state;
- any actual `ContactsContract` or `CalendarContract` read, including which fields a
  given provider exposes;
- alarm delivery, Doze interaction, notification action buttons, deep-link cold start;
- WorkManager execution, constraints and retry;
- reboot / time-change recovery;
- anything at all about exact timing.

`docs/ANDROID-TESTING-CHECKLIST.md` §v1.9 lists the 35 steps that would prove these, in
order, with the expected on-device result for each.

---

## 15. Remaining limitations

1. **No device verification** — the dominant limitation, and the reason every capability
   row reads "implemented, not device-tested" rather than "tested".
2. **Reminders are inexact.** No `SCHEDULE_EXACT_ALARM`, so delivery may be minutes
   late; stated on the capability screen and in the docs.
3. **Force-stop silences everything** until the app is opened again — Android behaviour,
   documented rather than worked around.
4. **Contacts read is paged at 200/page and capped at 2,000 per import**, so an enormous
   address book is a deliberate, visible truncation.
5. **Calendar reads are windowed** (−365…+365, ≤ 800 occurrences); older or distant
   events are simply not mirrored.
6. **Provider field availability varies** — descriptions, reminders, colours and account
   labels are used when present and tolerated when absent; nobody has confirmed a
   specific device's behaviour.
7. **Contact linking is textual.** It will miss a person mentioned only by nickname and
   will propose a first-name match the user must confirm; there is no fuzzy/embedding
   matching on this path by design.
8. **Calendar memories are proposals only.** Nothing is auto-saved, and "scheduled" can
   never become "completed" without the user writing that down.
9. **Duplicates across calendars are surfaced, not merged** — merging would require
   deciding which calendar is authoritative.
10. **Contacts and calendars are not synced in the background.** There is no periodic
    sync, by design; the WorkManager jobs do maintenance only.
11. **Automatic device tests exist only in a browser.** The four new suites drive logic
    and screens; they cannot reach a provider, an alarm or a worker.
12. **APK size grew by 4.4 MB**, mostly WorkManager; it has not been profiled on a device.
