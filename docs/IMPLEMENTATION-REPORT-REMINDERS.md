# Implementation report — Smart Reminders & Task Management (v0.7)

Date: 11 December 2026
Scope: the reminders/tasks phase of LMRU, built on the existing app at
`/home/user/let-me-remind-you` (no rebrand, no navigation redesign, no Supabase).

**Status: complete and verified.** `npm run build` ✅ · `tsc --noEmit` ✅ ·
343 automated checks green · 0 console errors.

---

## 1. Requirement → delivered

| # | Requirement | Status | Where |
| --- | --- | --- | --- |
| 1 | Reminders screen: “Never Miss What Matters”, subtitle, today's date, add, search/filter, five sections with counts | ✅ | `src/screens/Reminders.tsx`, `src/lib/reminders.ts` |
| 2 | Create reminder: title, description, date, time, repeat (Never/Daily/Weekly/Monthly/Yearly/Custom), priority, 9 categories, notes; save/edit/delete; required-field and invalid date/time validation | ✅ | `src/screens/AddReminder.tsx` |
| 3 | Tasks: create, description, deadline, priority, category, complete, reopen, edit, delete; Pending / In progress / Completed / Overdue; completion progress | ✅ | `src/screens/Tasks.tsx`, `src/components/tasks.tsx`, `src/lib/tasks.ts` |
| 4 | Smart organisation by real dates: today's priorities, upcoming deadlines, overdue, completed, repeating; completed ≠ pending; past incomplete = overdue | ✅ | `reminderSections`, `taskSections`, `taskState`, `isOverdue` |
| 5 | Reminder details: full field set + Edit / Mark complete / Snooze (10m, 30m, 1h, Tomorrow, custom) / Delete | ✅ | `src/screens/ReminderDetail.tsx`, `SnoozeSheet`, `DeleteReminderSheet` |
| 6 | Daily briefing integration: tasks due today, next reminder, overdue tasks, important deadlines; consistent; no duplicate records | ✅ | `homeUtils.buildBriefing(memories, reminders, tasks, now)`, `DailyBriefing.tsx`, `UpcomingImportant.tsx` |
| 7 | Smart reminder creation from a sentence, confirmation before saving, clarification instead of guessing, modular parser | ✅ | `src/lib/smartReminder.ts`, `src/components/smartAdd.tsx` |
| 8 | Notification architecture: service interface, real browser notifications when available+granted, labelled Android placeholder, no false claims | ✅ | `LocalNotificationService.ts`, `NotificationPanel` |
| 9 | Search & filters across titles, descriptions, tasks, categories; six filters; sort by date and priority | ✅ | `matchesQuery` / `matchesTaskQuery`, `REMINDER_FILTERS`, `TASK_FILTERS` |
| 10 | Local persistence, existing service architecture, survives refresh, separate from memories, CRUD, unique ids, no duplicates, Supabase-ready | ✅ | `LocalReminderService`, `LocalTaskService`, `ServiceRegistry` |
| 11 | Design quality: LMRU identity (dark navy, charcoal cards, purple/blue accents, elegant date indicators, priority colour, completion animation, empty states, responsive) | ✅ | reminders/tasks CSS block in `src/index.css` |
| 12 | Testing of all twelve scenarios | ✅ | `qa-reminders.mjs` 94/94, `qa-tasks.mjs` 64/64 |

## 2. Working interactions (all exercised by the automated suites)

**Reminders**
- Add reminder from the hero button or the header `+`; the editor validates before saving.
- Edit an existing reminder, including one whose time has already passed (warning, not a block).
- Mark complete from the card checkbox or the detail screen; reopen the same way.
- Snooze 10 minutes / 30 minutes / 1 hour / Tomorrow 9am / a custom future time.
- Delete with a confirmation sheet; the record disappears from every view at once.
- Search by title, description, notes and category; six filters; sort by date or priority.
- Repeating reminder completion rolls the same record forward to its next future occurrence.
- Smart add: interpret → editable confirmation card → save; ambiguous times raise a question
  (“Did you mean 10 AM or 10 PM?”) and Save stays disabled until answered.
- Notification panel: capability read-out, permission request, “Send a test”, expandable native
  requirements.

**Tasks**
- Add task with or without a deadline; past deadline is allowed and immediately reads Overdue.
- Start / Pause (Pending ↔ In progress), complete and reopen.
- Edit every field, delete with confirmation.
- Progress bar (“x of y done · n%”) and open/today/overdue counts update live.
- Search, six filters, deadline/priority sort, five sections plus empty states.

**Home**
- Briefing rows for overdue tasks, overdue reminders, tasks due today, reminders today, next reminder.
- Inline task completion from “Tasks due” writes the task record itself.
- Quick Actions: six actions including Reminders and Tasks.

## 3. Notification capabilities — what is actually true

| Capability | Implemented? | Notes |
| --- | --- | --- |
| In-app notification inbox | ✅ | Every message is stored in `lmru.local.notifications`, read state, mark-all-read |
| Browser `Notification` while the tab is open | ✅ | Only if `Notification` exists **and** permission is `granted`; returns `{ shown, reason }` and falls back to the inbox with a printed reason |
| Permission request flow | ✅ | `capability()` / `requestPermission()`; panel shows off / on / blocked / unsupported |
| Foreground due-check | ✅ | 20-second watcher in `AppContext`; fires once per occurrence (`notifiedAt`) |
| Push / service worker / background scheduling | ❌ **Not implemented** | Stated in the UI: “They can only fire while this app is open. Nothing is scheduled in the background yet.” |
| Native Android alarms | ❌ **Placeholder only** | Labelled “Background notifications need the native Android build”, with the requirement list |
| Delivery when the app is closed | ❌ **Never claimed** | “This build has no service worker, no OS alarm and no Android project — closing the app means nothing fires.” |

## 4. Local persistence status

```
lmru.local.reminders      Reminder[]   { id, title, description?, dueAt, frequency, repeatEveryDays?,
                                        status, completedAt?, completedCount?, lastCompletedAt?,
                                        priority, category, notes?, memoryId?, createdAt, updatedAt?,
                                        notifiedAt?, isDemo }
lmru.local.tasks          Task[]       { id, title, description?, deadline?, priority, category,
                                        status, completedAt?, createdAt, updatedAt, isDemo }
lmru.local.notifications  notification inbox
```

- **Survives refresh**: verified by `qa-reminders.mjs` and `qa-tasks.mjs` (records, ids and
  completion state all reload).
- **Separate from memories**: separate keys, separate services; tests assert memories and reminders
  are untouched when tasks change and vice versa.
- **Unique ids**: `rem_…`, `task_…`, generated once; uniqueness re-asserted after reload.
- **No duplicates**: derived views never write; repeating reminders roll in place (1 record before
  and after completion).
- **Backwards compatible**: new fields are optional and normalised on read, so records written by the
  previous phase still load with sensible defaults.
- **Supabase-ready**: screens import only `services` from `src/services`; swapping to Supabase means
  implementing `ReminderService`, `TaskService`, `NotificationService` and registering them — no
  screen, component or style changes. (Supabase was deliberately **not** connected in this phase.)

## 5. Native Android requirements (for the future build)

Documented in the UI and in `LocalNotificationService.NATIVE_REQUIREMENTS`:

1. A real Android project (this repo is a Vite web app).
2. `AlarmManager` (exact alarms, `SCHEDULE_EXACT_ALARM`) or `WorkManager` for recurring delivery.
3. A `NotificationChannel` with the user's chosen importance, plus `POST_NOTIFICATIONS`
   runtime permission (Android 13+).
4. Boot receiver handling to reschedule after restart.
5. Battery-optimisation exemption guidance, since Doze defers inexact alarms.
6. A `NotificationService` implementation registered in `ServiceRegistry` so the UI code stays
   unchanged (or `expo-notifications` with a scheduled trigger if the app is rebuilt with Expo).

## 6. Validation rules (date/time)

| Case | Behaviour |
| --- | --- |
| Empty title | Rejected inline: “Give the reminder a title.” |
| Missing / invalid date or time | Rejected inline |
| Impossible date (e.g. 2026-13-45) | Rejected inline |
| Past date-time, **new reminder** | Rejected: “That date and time has already passed. Choose a future time.” |
| Past date-time, **editing** | Allowed (so overdue reminders stay editable) with an inline warning |
| Custom repeat outside 1–365 days | Rejected inline |
| Snooze into the past | Blocked in the sheet and in the service |
| Task deadline in the past | Allowed — the task is immediately Overdue |
| Task with no deadline | Allowed and stored as “no deadline”, never treated as overdue |

## 7. Test results

| Suite | Checks | Result |
| --- | --- | --- |
| `qa-reminders.mjs` (new) | 94 | ✅ 94/94 |
| `qa-tasks.mjs` (new) | 64 | ✅ 64/64 |
| `qa-home.mjs` (updated) | 45 | ✅ 45/45 |
| `qa-refine.mjs` (updated) | 68 | ✅ 68/68 |
| `qa-functional.mjs` (updated) | 18 | ✅ 18/18 |
| `qa-memories.mjs` | 90 | ✅ 90/90 |
| `qa-ask.mjs` | 68 | ✅ 68/68 |
| `qa-timeline.mjs` | 77 | ✅ 77/77 |
| `qa-flow.mjs` / `qa-empty.mjs` (screenshots) | — | 0 errors |

Console/page errors: **0** in every suite.
Screenshots: `/home/user/qa/reminders-review/*.png` (13 hand-picked states),
`/home/user/qa/reminders/*.png`, `/home/user/qa/tasks/*.png`.

Production build:

```
dist/index.html                   0.46 kB │ gzip:  0.30 kB
dist/assets/index-*.css          92.21 kB │ gzip: 15.67 kB
dist/assets/index-*.js          482.33 kB │ gzip: 138.67 kB
✓ built in 813ms
```

## 8. Defects found during this phase and fixed

1. Task-card checkbox lost its ring (`.rc-check` was scoped to reminder cards).
2. Snooze was measured from a future due time instead of from now.
3. Recurring completion inserted a second record instead of rolling the existing one forward.
4. Overdue reminders could not be edited (past-time validation applied to edits).
5. Duplicate “Completed” / “Pending + Overdue” chips on task cards.
6. Category chips rendered emoji instead of the design-system accent dot.
7. Detail actions stacked full-width because `.btn` is 100% wide.
8. Snooze defaulted its custom picker to the reminder's old (possibly past) time.
9. Home `Pending tasks` heading and `.task-check` selectors were stale — QA updated to the new
   “Tasks due / Reminders due / Upcoming reminders” rows rather than reverting the UI.

## 9. Remaining limitations

- No background/push delivery, sound, vibration or notification actions (native Android work).
- Local English grammar parser only; it asks when unsure, and is swappable behind one function.
- Custom repeat is “every N days”, not “every 2nd Tuesday”.
- Recurring reminders keep a completion counter and last-completion date, not an itemised history.
- No bulk actions, drag-to-reschedule or month calendar for reminders yet.
- Timezones follow the browser; a reminder keeps its instant, not its wall-clock time, if the device
  zone changes.
- Demo sample data (opt-in only) still exists for exploring the app; it is always labelled DEMO and
  never mixed with real records.

## 10. Files touched in this phase

```
src/types/index.ts                      priorities, categories, tasks, notification, completion fields
src/services/local/LocalReminderService.ts    CRUD, snooze, roll-forward completion
src/services/local/LocalTaskService.ts        new — task CRUD, reopen, demo removal
src/services/local/LocalNotificationService.ts new — capability, permission, show, inbox
src/services/local/seed.ts                    priorities/categories + seed tasks
src/services/*                                ReminderService / TaskService / NotificationService
src/lib/reminders.ts, src/lib/tasks.ts, src/lib/smartReminder.ts   new logic layers
src/components/reminders.tsx, smartAdd.tsx, tasks.tsx             new UI components
src/screens/Reminders.tsx (rebuilt), ReminderDetail.tsx, AddReminder.tsx, Tasks.tsx   screens
src/components/home/{homeUtils.ts,DailyBriefing.tsx,UpcomingImportant.tsx,QuickActions.tsx}
src/screens/{Home,Profile}.tsx, src/store/AppContext.tsx, src/App.tsx
src/index.css                           reminders/tasks/design block (~1000 lines, appended)
docs/REMINDERS.md                       new
docs/AUDIT-AND-ROADMAP.md               §17
README.md                               Reminders & Tasks, status rules, suites
qa-reminders.mjs, qa-tasks.mjs, qa-shots-reminders.mjs   new
qa-home.mjs, qa-refine.mjs, qa-functional.mjs, qa-flow.mjs   updated expectations
```
