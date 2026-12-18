# Implementation report — Proactive Personal AI Assistant (Prompt 24)

**Version:** v2.2 · **Date:** 13 December 2026 · **Status:** implemented, executed and measured in a
Chromium browser at 360×800 and 1280×900. Nothing in this report is claimed for a physical phone, and
no AI model, embedding model or provider was added.

This is the Phase 16 acceptance report: the twenty-one points from the brief, each classified with the
strongest claim the evidence actually supports.

## The evidence box

| Gate | Result |
| --- | --- |
| `npx tsc -p tsconfig.app.json --noEmit` | clean (0 errors) |
| `npx oxlint src` | 74 warnings, **0 errors**, 233 files |
| `npx vite build` | clean — `index-DE9rP_P-.js` 979,566 B (gzip 300.3 kB), `index-C_e7w8Jd.css` 148,884 B (gzip 24.9 kB) |
| Native contract | 72 TS calls / 73 Kotlin `@PluginMethod`s / 7 permission aliases, 9 manifest permissions |
| Full regression | **42 suites, 1,983 recorded checks, 0 failures** |
| New suites | `qa-proactive.mjs` 117/117 · `qa-proactive-privacy.mjs` 41/41 · `qa-shots-proactive.mjs` 12/12 |
| Console errors | 0 in every suite |
| Screenshots | `/home/user/qa/proactive-review/` — 12 shots, 360×800 and 1280×900 |
| APK | **not rebuilt in this environment** — see point 21 |

## Classification key

- **A** — implemented and automated-tested: a suite asserts it and the suite passed.
- **B** — implemented, not runtime-tested: the code exists and type-checks, but nothing exercised it in a browser.
- **C** — compile-tested only: as B, and the path only compiles (Kotlin/native).
- **D** — not implemented.
- **E** — requires an external provider.
- **F** — requires a physical device.

## The twenty-one points

### 1. Existing proactive behaviour audited before a line of new code — **A**

`docs/AUDIT-PROACTIVE-ASSISTANT.md` (Phase 1) walks the reminder pipeline, the task service, the
notification service, the jobs layer, the document/source pipeline, the Ask engine and the vault, and
records for each: what works, what is missing, what is reusable. It names the eight gaps that shaped
this phase — no task→memory link, no proposal state, no duplicate prevention, `Reminder.memoryId`
carrying no sentence, generic `document.fields[]`, privacy-ungated notifications, `jobs` running no
JavaScript (so no background scan is even possible), and an Ask engine with no work-state intent.
Every later phase reused the existing services; nothing was duplicated.

### 2. Commitment detection over already-approved, processed memories — **A**

`src/services/proactive/detect.ts` classifies each sentence into one of six classes
(`explicit-reminder`, `explicit-task`, `inferred-commitment`, `possible-commitment`,
`general-intention`, `completed-commitment`) and stores detection id, memory id, the **exact excerpt**,
source ref (label, memory/document id, page), person, project, due date when one is stated, the
confidence, the status, the approval status and the created timestamp. A candidate whose excerpt is not
a literal substring of the record is discarded, and confidence is capped at 0.95.
`qa-proactive.mjs` asserts all ten classification behaviours, including the three negatives
(ordinary sentence, question, third party) and that every detection quotes its record.

### 3. Natural-language date understanding that never invents a date — **A**

`when.ts` resolves `tomorrow`, `next Monday`, `this weekend`, `in three days`, `two weeks from today`,
`end of month`, `before Friday`, `by 20 March` and the plain forms the reminder parser already
handled, keeping the **phrase and the resolved ISO date separately** and returning `certainty`
(`exact | relative | ambiguous | unresolved`), `yearInferred` and `needsConfirmation`. Relative
phrases resolve against the record's own timestamp. An ambiguous or unresolvable phrase yields no date
and an undated intention is never scheduled. Asserted for each phrase, including the negative case
("someday" → nothing) and the year-inference flag.

### 4. Smart reminder engine reused, with evidence and duplicate prevention — **A**

Approval reuses `ScheduledReminderService` (no second scheduler). Every reminder created this way
carries `memoryId` and can open its source from the suggestion sheet ("Open source"). Duplicates are
prevented twice: across documents by the detection dedupe key (person + action + resolved day) and at
approval time by matching an existing reminder on `memoryId` + normalised title and an existing task on
`detectionId`. `qa-proactive.mjs` asserts one task, one reminder, and `alreadyExisted` on the second
attempt. Snooze / complete / dismiss / reschedule / history were already in the reminder screens and
are unchanged; the full reminder suite still passes 112/112.

### 5. Daily briefing built from real records, with user controls — **A**

`briefing.ts` builds **Today / Remember / Recently**, each item carrying `evidence` and
`refs { memoryId, documentId, taskId, reminderId, detectionId, eventId }`, and distinguishing
`suggested`, `confirmed`, `noted` and `extracted` (from a document). An empty library produces
`isEmpty: true` with an `emptyReason` that separates "nothing saved yet" from "a quiet day" — asserted
in the suite, together with "the empty briefing invents no items". Controls exist for enable, briefing
time, which sections, muted alert kinds, notifications on/off with in-app alerts kept separately
(`alertsEnabled` vs `notifications`), and excluded sources.

### 6. Proactive memory alerts in non-accusatory language — **A**

`alerts.ts` raises eight kinds (deadline soon / overdue, task overdue, reminder overdue, unfinished
follow-up, document expiry, repeatedly postponed, unresolved decision) with the body text "This may
need your attention — it comes from <source>". The suite asserts that no alert contains "forgot" or
"forgotten", and that no alert uses "you must / urgent / immediately". Every alert carries an evidence
object, including alerts about tasks the user typed themselves (label "Your tasks").

### 7. Project intelligence with confirmed / in-progress / pending / planned / blocked — **A**

`dossier.ts` builds one consolidated view per subject from records, detections, tasks, documents and
dates, with each line's evidence. **Attribution is per sentence, not per record**: a line belongs to a
subject only if the sentence names them, because one note can name two people and listing Rahul's
promise under Priya would be a fabricated fact. Asserted directly ("a dossier never borrows a sentence
that names someone else"). "Waiting on someone" is grouped as a follow-up rather than an invented
blocker — also asserted, after the defect was found by the shot review.

### 8. People and follow-up intelligence without inferred feelings — **A**

People come from the intelligence engine's entities **or** from the names a detection's sentence
carries ("promised Rahul", "waiting on Priya" — a preposition or speech verb plus a capitalised name,
never a bare capitalised word, never a month, weekday or acronym). No entity is created by this path,
no two people are merged, contacts are only read through the existing authorised import path, and
nothing is sent to anyone. The suite asserts that dossier summaries contain no emotional or
relationship vocabulary. A suggested message is only ever produced on request; there is no
auto-messaging code path at all.

### 9. Smart task management with suggestions kept separate from confirmations — **A**

Suggestions live entirely in the proactive store and never in the task list until approved. Approving
creates a task in `pending` with `memoryId`, `sourceLabel`, `evidenceExcerpt`, `person`, `project` and
`detectionId` (additive optional fields on `Task`, no migration). Completion detection is only ever a
*proposal* (`completionCandidates`, later records only, confidence ≤ 0.8) and nothing marks a task done
automatically — the task suite's own completion flow is untouched and still passes 64/64.

### 10. Document and financial intelligence — **A**

`docDates.ts` extracts eight dated kinds (due date, warranty expiry, subscription/renewal, return
deadline, booking, appointment, validity, payment term) **only from labelled lines**, and marks
`validity`, `booking` and `appointment` as non-deadlines so they cannot masquerade as money owed.
Amounts keep their existing P23 categories; a "fee" that is ambiguous is excluded from totals with the
explanation the P23 suite already asserts, and duplicates are still never totalled twice. The
proactive layer adds no new money arithmetic — it reuses `documentDates()` and the existing evidence
labels, which is why `qa-documents` 82/82 and `qa-reasoning` 28/28 are unchanged.

### 11. Home upgrade without crowding and without a sixth tab — **A**

Home keeps its five-tab navigation and existing sections; the assistant contributes one card
(`NeedsAttention`) that renders **nothing at all** when there is nothing to say, otherwise a briefing
headline, up to two alerts and a count of suggestions, with "See all" → the assistant screen (also
reachable from a Profile row). The screen itself is four collapsible-in-spirit blocks with more below
(people and projects, your decisions, controls). Geometry is asserted at 360×800 and 1280×900: card
inside the viewport, no horizontal overflow, controls sheet fits.

### 12. Notification and background intelligence, honestly bounded — **A / C**

A: the briefing alarm is a **single pre-scheduled local alarm** at the user's time, idempotent by
dedupe key, cancelled when the feature is switched off, private by default ("Your daily briefing is
ready"), and it reports `unsupported` in a browser rather than pretending. Alert notifications respect
the switch, the platform permission, the per-kind cooldown (12 h → 7 days) and the hard cap of three,
and are delivered only while the app is open.
C: the Android arm/cancel path is `backgroundTaskBridge` → the existing Kotlin plugin (same
AlarmManager call the reminders already use). No emulator or device exists in this environment, so
arming on hardware is **compile-only** and is labelled as such here and in the app's own capability
screens. There is **no periodic background scan**: `jobs` runs no JavaScript, and this report does not
claim otherwise.

Honest scope on the rest of the brief's Phase 12 list:

- **reboot recovery** — reminders already re-arm through the existing `rearmAll` path (P21); the
  briefing alarm is re-armed on app start and on any settings change, and its row records `unsupported`
  / `failed` honestly in a browser. It is not registered with a boot receiver of its own. **C**
- **timezone / DST** — the next briefing time is computed from local wall-clock `HH:MM` at arm time, so
  a DST shift moves the alarm with the clock only when it is re-armed. No DST-specific test exists. **D**
- **Do Not Disturb and battery optimisation** — delegated to the Android shell; no JS code reads DND
  state or requests an exemption, and this report claims neither. **D**
- **dedupe** — one fixed alarm id plus a dedupe key of `id@atIso`, so re-arming replaces rather than
  stacks. **A**
- **no unrestricted background scanning** — as above: no loop, no periodic worker. **A**

### 13. Conversational proactive Ask AI that retrieves evidence first — **A**

`ask.ts` handles `today`, `waiting-on`, `overdue`, `commitments`, `coming-up`, `project-attention`,
`meeting-followup`, `alerts` and `create-reminder`, wired into `LocalAnswerEngine.ask()` before
retrieval. Answers quote the sentence and its source, distinguish confirmed from suggested, and say
plainly when nothing is outstanding ("I am not going to invent work for you"). "Remind me about the
invoice tomorrow at 10am" asks for clarification rather than guessing, and reports success **only
after** `services.reminders.create()` returns a record. Asserted end-to-end through the real composer
in the browser: six questions plus the reminder request, with the created reminder's `dueAt` checked in
storage.

### 14. Privacy and security integration with the P22 vault — **A**

Ten numbered requirements, each with an assertion in `qa-proactive-privacy.mjs`:

1. a locked vault makes every proactive read return nothing (0 memories, 0 records, 0 detections, 0 alerts, 0 briefing items) **A**
2. nothing decrypts in the background — the platform capability report says `continuousExecution: false`, and no job kind scans the library **A**
3. no plaintext in storage or console: the detection sentence appears in no `proactive.*` value and in no console line **A**
4. no external transmission: scanning, briefing and alerting made **zero** network requests, intercepted at the route layer **A**
5. proactive analysis can be switched off, and the scan then refuses to run **A**
6. sources can be excluded from analysis without deleting the records **A**
7. detections can be deleted, and a **tombstone** stops the next scan resurrecting them **A**
8. deleting a source memory invalidates its detections, alerts and briefing lines through the existing lifecycle hook **A**
9. every alert can show the record it came from, and that record resolves in the library **A**
10. lock-screen detail defaults to `private`, and the private text contains no record content **A**

### 15. Testing — commitment, date, reminder, briefing, alerts, project/people, security, visual — **A**

Three new suites, 170 checks, plus a full 42-suite sweep with **0 failures** and no assertion weakened:
one pre-existing suite assertion was *strengthened* (`qa-proactive` grew from 115 to 117 checks when the
dossier attribution rule was added). Visual QA runs at 360×800 and 1280×900 and asserts viewport fit,
horizontal overflow and sheet geometry; the shots were reviewed and produced two layout fixes (the Scan
button wrapping to a full-width row; the intention label reading "suggested").

### 16. No fabricated events, deadlines, tasks or commitments — **A**

Every rendered item is a substring of a record, a real task/reminder, or a real document date. A
detection without an exact substring is dropped at the source. The empty states are asserted: an empty
briefing reports itself empty and invents no items; the assistant screen shows an empty state rather
than a populated one.

### 17. Approval before any confirmed task or reminder — **A**

`isAutoApprovable` accepts only `explicit-reminder`; everything else waits for the user. `approve()`
refuses `general-intention` and `completed-commitment` with a stated reason, and the screen replaces the
Approve button with an explanation for those classes instead of offering a button that would fail.

### 18. Notifications respect permissions and preferences; dedupe and cooldowns — **A**

Asserted: notifications off by default; nothing sent while the switch is off; nothing sent when the
platform permission is denied; a second delivery inside the cooldown sends nothing and names the quiet
period; three sends are the cap and the fourth is refused with that reason.

### 19. No unrestricted background scanning or continuous monitoring — **A**

There is no scan loop, no WorkManager periodic task and no JS background execution. The only thing that
survives the app closing is one pre-scheduled local alarm at the user's briefing time, whose
notification says only that a briefing is ready. Everything else is computed on screen open.

### 20. No silent conversion of a possible commitment into a confirmed task — **A**

A hedge (`maybe`, `someday`, `if possible`, `no rush`, …) caps the class at `possible-commitment`, which
is not auto-approvable; `general-intention` is never schedulable; and a dismissal survives rescans and
deletions of other data. Asserted: "unapproved detection stays out of tasks/reminders after a rescan".

### 21. Honest reporting of compile-only Android status — **A**

This report marks the Android alarm path **C** and says the APK was **not rebuilt** in this environment
(no Gradle/Android SDK run here), so the previous v2.0 APK hash stands and applies to the previous
build only. Keystore, `BiometricPrompt` and `FLAG_SECURE` remain compile-only, as every earlier report
in this repository states. No device test, no semantic-model claim and no production-readiness claim is
made anywhere in this release.

## What this phase deliberately did not do

- **No model, no embedding change, no provider.** Detection is twenty-five regexes and a candidate
  filter; a reader can predict every output.
- **No automatic messaging or commitments.** There is no code path that sends anything or accepts
  anything on the user's behalf.
- **No relationship or emotion inference.** "with Priya" is a name in a sentence, not a friendship.
- **No background intelligence.** The brief's own rule against unrestricted scanning is implemented as
  an architectural limit, not a setting.
- **No sixth tab.** Home card → assistant screen, as the brief required.
- **No Supabase, no cloud, no external AI.** The Supabase connector was enabled for the session; nothing
  in this phase reads from it, writes to it, or references it in any file.

## Defects found by this phase's own testing (all fixed before this report)

| # | Defect | Cause | Fix |
| --- | --- | --- | --- |
| 1 | "end of month" resolved to the 16th | regex required "this"/"the" | pattern made optional; asserted |
| 2 | "I promised Rahul the revised proposal" undetected | promise word required an action verb | `PROMISE_FIRST_PERSON` branch |
| 3 | "the invoice is due on 20 March" undetected | stated deadline had no class | `STATED_DEADLINE` branch |
| 4 | "I should visit Mumbai someday" fell through | hedged + no first-person-future | falls to `general-intention` |
| 5 | "I sent the contract yesterday" undetected | completion needed an auxiliary | `DONE_FIRST_PERSON` branch |
| 6 | "Waiting on Priya…" shown as *blocked* | waiting-on mapped to blocked | grouped as a follow-up |
| 7 | Priya's dossier listed Rahul's promise | attribution by shared record | attribution by sentence |
| 8 | deleted detection returned on rescan | no tombstone | `proactive.tombstones` |
| 9 | "Kind: Task" on a reminder request | class label ignored | shows "Reminder" |

## Where the code lives

| Path | What it is |
| --- | --- |
| `src/services/proactive/detect.ts` | six-class commitment detection, person naming, dedupe key, schedulability rules |
| `src/services/proactive/when.ts` | phrase inventory and date resolution with certainty, year inference and confirmation flags |
| `src/services/proactive/store.ts` | vault-sealed settings, detections, alert ledger, tombstone ledger, scan record |
| `src/services/proactive/briefing.ts` | Today / Remember / Recently, evidence-carrying items, honest empty briefing |
| `src/services/proactive/alerts.ts` | eight alert kinds, cooldowns, notification cap, private notification text |
| `src/services/proactive/dossier.ts` | subject dossiers with per-sentence attribution and completion *proposals* |
| `src/services/proactive/ask.ts` | nine work-state intents answered from evidence |
| `src/services/proactive/briefingAlarm.ts` | the one pre-scheduled alarm and the delivery guard |
| `src/services/proactive/index.ts` | the facade: load, scan, approve, dismiss, restore, alerts, briefing, dossiers, purge |
| `src/screens/Proactive.tsx` | the assistant screen and its sheets |
| `src/components/home/NeedsAttention.tsx` | the Home slice, which renders nothing when there is nothing to say |
| `qa-proactive.mjs`, `qa-proactive-privacy.mjs`, `qa-shots-proactive.mjs` | 170 checks |
