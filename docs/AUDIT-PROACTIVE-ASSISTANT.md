# Audit — Proactive personal assistant (Prompt 24, Phase 1)

**Date:** 13 December 2026 · **Build audited:** v2.1 (Prompts 1–23) · **Method:** read the source,
then verify the runtime behaviour in the browser through `window.__lmru*` handles and the suites
already in the repo. Nothing below is assumed from the fact that a file compiles.

The question this audit answers is not "does the app have a feature called X" but **"what can a
proactive assistant reuse without duplicating it, and where would it currently lie?"**

---

## 1. Memory engine and knowledge graph — reuse as-is

`src/services/memory/` (normalize, semantic, hybrid, reasoning, corrections, summaries, aliases,
thread) already produces a single corpus record per source with: stable id, kind, `memoryId`,
`documentId`, title, text, event date **and** the kind of date it is, people/projects/topics,
categories, amounts, confidence, verification status.

- `buildCorpus()` is pure with respect to storage — it takes memories/documents/transcripts/events
  and returns records. **This is the correct input for commitment detection**: no new scanning code,
  no second normaliser, and the duplicate document→memory record problem is already fixed.
- `src/services/intelligence/` holds entities, facts, relationships, dates, the search index and the
  processing queue. Entities carry `memoryIds` and `aliases`, which is what "person involved" and
  "related project" must resolve to.
- **Gap:** nothing in the corpus knows about *obligation*. Text is indexed and searched; whether a
  sentence promises something is not extracted anywhere.

## 2. AssistantService and its seven services — extend, do not replace

`LocalAssistantService` composes an answer pipeline in `assistant/LocalAnswerEngine.ts`:
honesty guard → question understanding → multi-memory reasoning (v2.1) → conversation state →
entities → retrieval → composition → citations → document/transcript evidence. It is deterministic
and every stage is inspectable.

- The pipeline has clean extension points already used by v2.1's `tryReasoning()`: a branch that
  runs before retrieval and returns an `AssistantReply` with `evidence`.
- **Gap:** no intent covers "what should I do today", "what am I waiting for", "what's overdue",
  "what did I commit to this week". These are not memory questions; they are questions about work
  state.

## 3. LSA semantic retrieval and keyword search — reuse

`memory/semantic.ts` (TF-IDF → truncated SVD, coverage-scaled cosine, incremental `sync()`),
`memory/hybrid.ts` (configurable weights across 7 signals) and the existing keyword index
(`services/search`) are all available and tested (26/26, 57/57). Not needed for detection
(commitments are pattern-based), but needed for the *evidence excerpt* around a detection and for
project/person dossiers.

## 4. Conversation context — reuse

`assistant/conversationContext.ts` + `memory/thread.ts` track the active subject, pronoun
resolution and topic switching, cleared on vault lock. A proactive answer ("what am I waiting for
from *him*?") rides on this rather than inventing a second context store.

## 5. Document and OCR extraction — reuse, one gap

`services/documents` extracts text (PDF/DOCX/TXT/images with OCR), keeps blocks per page, a
`fields[]` array of typed values (`date`, `amount`, `reference`…) and per-page confidence.
`fieldAmounts()` already feeds the corpus.

- **Gap:** `fields[]` is generic; there is no notion of *invoice due date* vs *document date* vs
  *warranty expiry*. "Document has an expiry approaching" cannot be answered today without a
  keyword guess, and a keyword guess is exactly what must not be shipped.

## 6. Audio transcription with timestamps — reuse

`services/audio` produces segments with `startMs`/`endMs` and confidence; the corpus stores a
transcript with timed segments and the answer engine cites a timestamp. A commitment spoken in a
recording can therefore cite the second, not the whole file.

## 7. Contacts and calendar — reuse, opt-in

`people/` (link, repo, text) and `calendar/` (calendars, events, proposals, `answerQuestion`,
`upcoming()`, `eventsBetween()`) are real. Calendar reads are opt-in per calendar, mirrored into
IndexedDB, and `upcoming()` already returns what the briefing needs.

- **Gap:** nothing joins a calendar event to a commitment in a note, and no reminder has ever been
  derived from an event.

## 8. Existing reminders και tasks — real, but single-purpose

- `Reminder`: `{id, memoryId?, title, dueAt, frequency, status, priority, category, notes,
  completedAt, snoozed…}` with snooze/complete/reschedule/delete and `unlinkMemory`. Categories:
  personal, work, bills, health, travel, shopping, followups, dates, other.
- `Task`: `{id, title, description?, deadline?, priority, category, status: pending|in_progress|
  completed, timestamps}`.

**Gaps, in order of importance:**

1. A `Task` has **no link back to the memory it came from** — the prompt's "evidence source" for a
   task does not exist today.
2. There is **no proposal state**. Either a record exists or it does not; "suggested but not
   approved" cannot be represented.
3. **No duplicate prevention** for "the same obligation in three notes" — three reminders would be
   created.
4. `Reminder.memoryId` links a reminder to *a* memory, but nothing records *which sentence* in it
   was the reason.

## 9. Android notifications and alarms — real, compile-only for delivery

`reminders/scheduler.ts` arms inexact `AlarmManager` alarms through the native bridge, mirrors what
it scheduled into IndexedDB (`reminderSchedule`), re-arms after reboot, and reports
`scheduled/failed/unsupported` honestly. `LocalNotificationService` fires a real browser
notification when the app is open and permission is granted, and states in `capability()` that
nothing fires when the app is closed.

- **Gap:** notification content is not privacy-gated. A reminder title goes on the lock screen
  verbatim.

## 10. WorkManager and background processing — correctly narrow

`services/jobs` enqueues `schedule-rearm`, `missed-reminders` and `integrity-check`. It deliberately
does **not** run JS. So a proactive scan cannot happen in the background: it must be a
foreground/idle pass over already-unlocked data, and the briefing notification must be a *scheduled
local notification*, not a background computation.

- **Constraint taken as a design rule:** no background scanning of decrypted records. Ever.

## 11. IndexedDB and the encrypted repository — reuse, no bypass

`storage.write()` seals automatically when a vault is unlocked, refuses to write plaintext when
locked, and queues seals. Every new key under `lmru.local.*` inherits vault protection, backup and
deletion. `deleteCategory`/`purge` in `security/deletion.ts` already enumerate owned keys by prefix.

## 12. Biometric and vault lock — reuse

Lock removes the key, clears caches and clears conversation context. New services must clear their
in-memory caches on the same event (an audit of `security/vault.ts` subscribers is done in §11 of
the implementation report).

## 13. Home, Timeline, Ask AI and Profile — reuse the parts that exist

Home already has a `DailyBriefing` component fed by `buildBriefing()` in
`components/home/homeUtils.ts`: today's reminders, tasks due today, overdue tasks, upcoming
reminders, recent memories, "needs attention" from important/dated memories. It is evidence-based
and has an honest empty state.

- **Gap:** it knows nothing about commitments, documents' expiry dates, calendar events or
  suggestions awaiting approval. It is a summary of *records*, not of *obligations*.

---

## What must be built (and where it goes)

| Need | Where | Why not new |
| --- | --- | --- |
| Obligation detection with evidence | `services/proactive/detect.ts` | corpus records + existing entity/date extraction; nothing else extracts obligations |
| Relative date resolution | `services/proactive/when.ts` | `intelligence/dates.ts` deliberately refuses relative phrases; keep that, add a resolver that *anchors on the record's own timestamp* and returns "uncertain" instead of a guess |
| Detection persistence, approval state | `services/proactive/store.ts` | sealed by the vault automatically (`proactive.*` keys) |
| Daily briefing | `services/proactive/briefing.ts` + extend `DailyBriefing` component | reuses `buildBriefing()`, calendar `upcoming()`, reminders, tasks, detections, document fields |
| Alerts with dedupe and cooldown | `services/proactive/alerts.ts` | reuses notification service + in-app inbox |
| Project and person dossiers | `services/proactive/dossier.ts` | reuses corpus, entities, links, tasks, commitments |
| Ask AI intents about work state | `services/proactive/ask.ts` → one branch in `LocalAnswerEngine` | same pattern as `tryReasoning()` |
| Task ↔ evidence link, proposal state | optional fields on `Task`; proposals live in the detection store | no destructive migration, old records keep working |
| Document expiry/validity fields | `services/proactive/docDates.ts` over `document.fields` + text | no new OCR pipeline |

## Risks recorded before coding

1. **Fabrication risk is the dominant one.** A detector that guesses turns a memory app into a
   nuisance. Rule adopted: no detection without an exact excerpt from the record, and a sentence
   that is only *possibly* a commitment is stored as `possible`, never as a task.
2. **Double counting.** `possible` detections must never become reminders automatically, and the
   same obligation in three notes must collapse when the evidence supports it (same person + same
   action + same window), not on title similarity alone.
3. **Date drift.** "Tomorrow" means tomorrow *relative to when the note was written*, not when it is
   read. A note with no timestamp yields an **uncertain** date, shown for confirmation.
4. **Lock-screen leakage.** Notification bodies must be generic unless the user opts in.
5. **Stale alerts.** Deleting a memory must invalidate its detections and alerts, or the app nags
   about a record that no longer exists.
6. **Compile-only honesty.** Reboot recovery, alarm delivery and WorkManager remain **unverified on
   a device** — no emulator or phone exists here. This will be stated, not implied.

---

## Status after implementation (v2.2)

What the audit called missing, and what now exists. Nothing in this table is aspirational: each row
names the file that holds the fix and the suite that asserts it.

| Gap identified in this audit | Status in v2.2 | Where |
| --- | --- | --- |
| No link from a task back to the sentence that created it | closed — `memoryId`, `sourceLabel`, `evidenceExcerpt`, `detectionId` on `Task` (optional, no migration) | `types/index.ts`, `proactive/index.ts` `approve()` |
| No "proposal" state between a note and a task | closed — `suggested → approved \| dismissed`, stored separately from tasks | `proactive/detect.ts`, `proactive/store.ts` |
| No duplicate prevention across related documents | closed — dedupe on person + action + resolved day, plus `detectionId` / `memoryId` checks at approval | `proactive/detect.ts` `dedupeKey`, `proactive/index.ts` |
| `Reminder.memoryId` carried no sentence | closed — approved reminders carry the record and their evidence | `proactive/index.ts`, `Proactive.tsx` "Open source" |
| `document.fields[]` too generic for deadlines and expiry | closed — `documentDates()` reads labelled lines, marks validity/booking/appointment as non-deadlines | `proactive/docDates.ts` |
| Notifications were not privacy-gated | closed — proactive detail defaults to `private`; reminder notifications were already generic (asserted by `qa-reminders`) | `proactive/alerts.ts`, `proactive/store.ts` |
| `jobs` runs no JavaScript, so background scanning is impossible | **kept as a limit** — one pre-scheduled local alarm only, stated on screen and in the report | `proactive/briefingAlarm.ts` |
| Ask AI had no work-state intent | closed — nine proactive intents answered from evidence before retrieval | `proactive/ask.ts`, `assistant/LocalAnswerEngine.ts` |
