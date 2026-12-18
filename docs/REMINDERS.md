# Smart Reminders & Tasks (v0.7)

The reminders phase turns LMRU from a memory vault into something that actively
nudges you. It adds two **separate** collections — reminders (a time to be
nudged) and tasks (a piece of work with a deadline) — plus a local natural
language parser, a notification capability layer, and Home briefing rows that
read those same records.

- Screens: `src/screens/Reminders.tsx`, `ReminderDetail.tsx`, `AddReminder.tsx`, `Tasks.tsx`
- Logic: `src/lib/reminders.ts`, `src/lib/tasks.ts`, `src/lib/smartReminder.ts`
- Services: `src/services/local/LocalReminderService.ts`, `LocalTaskService.ts`, `LocalNotificationService.ts`
- Components: `src/components/reminders.tsx`, `src/components/smartAdd.tsx`, `src/components/tasks.tsx`
- Styles: the “Reminders & tasks (v0.7)” block at the end of `src/index.css`
- Suites: `node qa-reminders.mjs` (94 checks), `node qa-tasks.mjs` (64 checks)

---

## 1. Three separate things

| | Memory | Reminder | Task |
| --- | --- | --- | --- |
| Question it answers | “What should I remember?” | “When should I be nudged?” | “What do I still have to do?” |
| Store | `lmru.local.memories` | `lmru.local.reminders` | `lmru.local.tasks` |
| Core date | `memoryDate` (optional) | `dueAt` (required) | `deadline` (optional) |
| States | starred / important | active · snoozed · completed | pending · in progress · completed |

Nothing is copied between the three. A reminder can be *linked* to a memory
(`memoryId`), and Home and the Timeline **read** reminder and task records rather
than duplicating them, so an edit in one place is instantly visible everywhere.

## 2. Reminders screen

Header **“Never Miss What Matters”**, subtitle “I'll help you stay on top of
things.”, today's date, an open/overdue/today count line, and *Add reminder* /
*Smart add* / search. A switch card below the hero opens Tasks with the live
count (“3 open · 1 overdue”).

Grouping is derived from the clock, never from a stored bucket:

| Section | Rule |
| --- | --- |
| Overdue | `dueAt` before now, not completed |
| Today | later today |
| Tomorrow | tomorrow's calendar day |
| Upcoming | beyond tomorrow |
| Completed | `status === 'completed'` |

Every section shows its count; empty sections say “Nothing here.” so the
structure never jumps around. A reminder can never appear twice: the sections are
computed from one sorted list with mutually exclusive buckets.

**Filters** All · Today · Upcoming · Overdue · Completed · High priority, a
date/priority sort toggle with a printed explanation (“Sorted by priority, then
date”), and search across title, description, notes and category label.

## 3. Creating and editing a reminder

`src/screens/AddReminder.tsx` handles both create and edit:

- Title (required), description, date + time (separate native inputs),
  repeat Never / Daily / Weekly / Monthly / Yearly / Custom (custom asks for
  “every N days”, clamped 1–365), priority Low / Medium / High / Urgent,
  category (Personal, Work, Bills & payments, Health appointments, Travel,
  Shopping, Follow-ups, Important dates, Other), notes, and an optional link to
  an existing memory.
- A live preview line (“Repeats monthly · will fire on …”) and a warning when the
  chosen time is already in the past.
- Validation refuses: no title, no/invalid date, no time, an impossible date, a
  **past date and time for a new reminder**, and a custom repeat outside 1–365
  days. Errors render inline (`role="alert"`), not as a toast, so the field stays
  in view.
- Editing an existing reminder is allowed to keep an already-passed time (that is
  how an overdue reminder gets retitled) — it just shows the “this time is in the
  past” warning instead of blocking the save.

## 4. Reminder details

`ReminderDetail` is a real route (`reminder-detail`), not a sheet: back to the
list, state + priority chips, title, description, then a definition card — Date,
Time, Repeat, Done before (for repeating reminders), Category, Status, Created —
plus notes, a link to the linked memory, and the actions **Mark complete /
Reopen**, **Snooze**, **Edit**, **Delete** (with confirmation). The footer states
plainly: “Stored on this device only. No system alarm is scheduled — see the
notification status on the reminders screen.”

## 5. Snooze

| Option | Effect |
| --- | --- |
| 10 minutes / 30 minutes / 1 hour | `dueAt = now + N` (measured from **now**, not from a future due time) |
| Tomorrow | tomorrow at 09:00 local |
| Custom | any future time; past times are blocked in the sheet *and* in the service |

Snoozing sets `status: 'snoozed'` and clears `notifiedAt`, so the foreground
watcher can fire again for the new time.

## 6. Repeating reminders roll forward — one record, never a copy

Completing a repeating reminder does **not** insert a second record. The same row
advances:

```
status: 'active' · dueAt → next future occurrence
lastCompletedAt = now · completedCount += 1
```

Missed occurrences are caught up in a loop (max 400 steps) so the new due date is
always in the future. The list shows a muted “Done 1× · last Dec 10” chip and the
detail screen shows “Done before 1× · last …”. One-off reminders still move to the
Completed section with `completedAt` and can be reopened by tapping their checkbox.

Verified by `qa-functional.mjs` and `qa-reminders.mjs`: **1 record before, 1 record
after**, same id, `dueAt` strictly in the future.

## 7. Tasks

`Tasks` (route `tasks`, reachable from Home Quick Actions, Profile, the Reminders
switch card and the Tasks quick action) has its own hero (“Small steps, tracked
properly.”), a progress bar (“3 of 6 done · 50%” with an overdue/open breakdown),
search, filters All · Open · Due today · Overdue · Completed · High priority, and a
deadline/priority sort.

Task states are derived (`taskState`): completed · overdue · today · upcoming ·
open, and sections are Overdue · Due today · Upcoming deadlines · No deadline ·
Completed. A task may be created **with** a deadline (date + time, past times
allowed → it is immediately overdue) or **without** one (“This task has no
deadline”), which is a real state, not a missing value. Status is explicit
(Pending / In progress / Completed) with Start / Pause buttons on the card, and
complete / reopen via the card checkbox or the editor's status select. Editing and
deleting (with confirmation) work the same way as reminders.

## 8. Smart add (local natural language)

`src/lib/smartReminder.ts` is a deterministic parser — no model, no network. It is
written behind a single `parseSmartReminder(text, now)` function so an AI
extractor can replace it later without touching the UI.

It extracts the action (“Remind me … to **call the electrician**”), relative dates
(today / tonight / tomorrow / next Monday / in 3 days), explicit dates
(“December 13”, “13/12”, “2026-12-13”), times (“10 AM”, “at 6 PM”, “18:30”),
repeat phrases (“every month”, “every Monday”, “every 2 weeks”) and a category
guess from keywords (bill/rent → Bills & payments, dentist/doctor → Health
appointments, flight/train → Travel, …).

The result is always shown **before** saving, as editable fields plus a
“Will fire on Sat, Dec 12, 10:00 AM” line and notes explaining any interpretation
(“Read “13/12” as day/month.”). When something is ambiguous the parser returns a
question instead of a guess:

| status | Meaning | UI |
| --- | --- | --- |
| `ready` | complete | Save enabled |
| `needs_date` | no date found | asks for a date, Save disabled |
| `needs_time` | no time found | asks for a time, Save disabled |
| `needs_meridiem` | “tomorrow at 10” | “Did you mean 10 AM or 10 PM?” + choice chips, Save disabled |
| `unparseable` | nothing usable | explains and keeps the text |

## 9. Notifications — what is real

`NotificationService` exposes `capability()`, `requestPermission()` and
`show({ title, body })` → `{ shown, reason }`.

- **Real:** if the browser supports `Notification` and permission is granted, a
  system notification is shown; otherwise the same content lands in the in-app
  notification inbox with a printed reason.
- **Foreground only:** a 20-second watcher in `AppContext` notices reminders that
  have come due *while the tab is open* and fires them once per occurrence
  (`notifiedAt`).
- **Not implemented, and said so on screen:** no service worker, no push, no OS
  alarm, no Android project. The panel on the Reminders screen reads “They can
  only fire while this app is open. Nothing is scheduled in the background yet.”
  and expands to the native requirements (Android `AlarmManager` /
  `WorkManager` + `NotificationChannel` + `POST_NOTIFICATIONS`, or
  `expo-notifications` with a scheduled trigger, plus battery-optimisation
  handling). **Closing the app means nothing fires.**

## 10. Search, filters, sorting

| Screen | Search covers | Filters | Sort |
| --- | --- | --- | --- |
| Reminders | title, description, notes, category | All / Today / Upcoming / Overdue / Completed / High priority | date, priority |
| Tasks | title, description, category | All / Open / Due today / Overdue / Completed / High priority | deadline, priority |

Search is instant and local; a query with no hits shows a “No reminders/tasks
match” state with a Clear action instead of an empty list.

## 11. Home briefing integration

`buildBriefing(memories, reminders, tasks, now)` now returns `dueTodayTasks`,
`overdueTasks`, `nextReminder`, and `UpcomingImportant` renders four derived
sections read from the same records: **Tasks due** (tick off inline — writes
`services.tasks.complete`), **Reminders due**, **Upcoming reminders**, and the
existing **Deadlines** / **Warranties expiring**. Because these are views, a
completion on Home changes the Reminders screen, Timeline and Profile counts at
the same time, and there is no second copy to drift.

## 12. Persistence and the Supabase swap

Everything is localStorage behind `ServiceRegistry`; screens never touch storage.

```
lmru.local.reminders     Reminder[]   (normalised on read: priority, category, repeat, notes)
lmru.local.tasks         Task[]
lmru.local.notifications notification inbox
```

Old records still load: new fields are optional in the type and defaulted on read
(`priority: 'medium'`, `category: 'other'`, `frequency: 'once'`). Ids are
generated once (`rem_…`, `task_…`) and never reused; re-reading a collection does
not duplicate rows. A Supabase implementation of the same three interfaces
(`ReminderService`, `TaskService`, `NotificationService`) can be registered in
`src/services/index.ts` with no screen changes.

## 13. Accessibility & responsiveness

Chips are real `<button>`s with `aria-pressed`; checkboxes are buttons with
`aria-label` and `aria-pressed`; sheets are portalled into `.app` (the screen's
entrance transform would otherwise trap them) and close on Escape/backdrop;
sections use `<section>` + headings. Layout is verified at 430 px and 360 px with
zero horizontal overflow, and `prefers-reduced-motion` disables the completion
animations.

## 14. Verification

```
npx tsc -p tsconfig.app.json --noEmit   ✅
npm run build                           ✅
node qa-reminders.mjs                   94/94 ✅
node qa-tasks.mjs                       64/64 ✅
node qa-home.mjs                        45/45 ✅
node qa-refine.mjs                      68/68 ✅
node qa-functional.mjs                  18/18 ✅
node qa-memories.mjs                    90/90 ✅
node qa-ask.mjs                         68/68 ✅
node qa-timeline.mjs                    77/77 ✅
console errors: 0 across every suite
```

Screenshots: `/home/user/qa/reminders-review/*.png` (`node qa-shots-reminders.mjs`),
`/home/user/qa/reminders/*.png`, `/home/user/qa/tasks/*.png`.

## 15. Known limitations

1. **No background delivery.** Foreground only; the native Android build is a
   labelled placeholder.
2. **No sound/vibration, no snooze-from-the-notification.**
3. **Local parser only.** English patterns, a bounded vocabulary, no AI. It asks
   rather than guesses, and it is replaceable behind one function.
4. **Recurrence keeps a counter, not a history list.** `completedCount` +
   `lastCompletedAt`; individual past occurrences are not itemised (the
   notification inbox keeps its own log of what fired).
5. **No drag-to-reschedule, no bulk actions, no month calendar** for reminders.
6. **Custom repeat is day-based** (“every N days”), not “every 2nd Tuesday”.
7. **Timezone** is the browser's; a reminder set in another zone keeps its instant,
   not its wall-clock time.
