# Reminders, notifications and background work (v1.9)

What actually makes a reminder arrive, what does not, and why.

---

## 1. Two mechanisms, never mixed

| Mechanism | Used for | Guarantee |
| --- | --- | --- |
| `AlarmManager.setAndAllowWhileIdle(...)` (inexact) | delivering a reminder while the app is closed | "sometime around then" — Android may deliver minutes late, and Doze can push it further |
| `WorkManager` (unique work, exponential backoff, battery-aware) | deferrable maintenance: re-arming alarms, a missed-reminder summary, alarm-ledger integrity | "eventually, when it is cheap" — no time guarantee at all |

WorkManager is **never** used for a reminder's moment. It cannot promise a time, and
using it for one would be the classic way an app ends up delivering at 3 a.m.

## 2. The three WorkManager jobs

| Job | What it does | Constraints |
| --- | --- | --- |
| `lmru-schedule-rearm` | calls the same `rescheduleAll()` the boot receiver uses | battery-not-low, 1-minute delay |
| `lmru-missed-reminders` | posts **one** quiet summary notification (id 42001) listing how many reminders came due while the app was shut; each reminder is marked in a ledger so it is never counted twice | battery-not-low, 15-minute delay |
| `lmru-integrity-check` | drops unparseable or duplicate alarm entries from the stored ledger; reports what it dropped | battery-not-low, 2-hour delay |

- **Unique names** (`lmru-<kind>`, `ExistingWorkPolicy.KEEP`): enqueuing twice does
  not run twice.
- **Idempotent**: every job can run any number of times with the same result.
- **Retry with backoff**: `BackoffPolicy.EXPONENTIAL`, 30 s, up to 3 attempts, then a
  recorded failure.
- **No polling**: jobs are enqueued on real events (boot, app start, an import, a
  reminder change). There is no periodic worker and no timer.
- **No hidden scanning**: a `Worker` runs Kotlin only — it cannot run the web app, so it
  never touches documents, audio or answers.
- **Status is persisted** (WorkManager state + the worker's own `lastStatus`,
  `lastDetail`, `lastRunIso`) and mirrored into the `jobs` store so `NativeStatus` can
  show the truth.

## 3. Reminder scheduling, end to end

```
reminder created/edited/snoozed/completed/deleted
        │
        ▼
ScheduledReminderService (src/services/reminders/index.ts)
        │  writes the record first (the record is the truth)
        ▼
scheduler.syncReminders(reminders)          (src/services/reminders/scheduler.ts)
        │  one alarm per active reminder, keyed `rem_<id>`
        │  dedupeKey = `<id>@<dueAtIso>`  → an edit replaces, never duplicates
        ▼
backgroundTaskBridge.schedule → AlarmManager (inexact)
        │
        ▼
reminderSchedule store (IndexedDB): state = scheduled | overdue | cancelled | failed | unsupported
```

- **Notification text is generic by default**: title "Reminder", body naming only the
  time. The reminder's own title never appears on a lock screen unless the user opens
  the app. (Phone numbers and message contents are never posted.)
- **Channels**: `lmru.reminders` (default importance, with **Snooze** and **Done**
  actions) and `lmru.maintenance` (low importance, quiet summaries).
- **Actions** are handled by `NotificationActionReceiver`: Snooze → `alarms.snooze(id,
  10)`; Done → `alarms.cancel(id)`. Both clear the notification and record the press in
  a small ledger (last 50, alarm ids only — no titles), which the app drains on the
  next open and applies to the reminder list.
- **Deep links**: every reminder notification carries `route = reminder:<id>`; a tap
  cold-starts the app on that reminder, and the route is consumed exactly once.
- **Overdue reminders are not armed.** A due time in the past is shown in the app as
  overdue and recorded as `overdue`; it is never fired retroactively.
- **Snooze** moves the existing alarm later (same key, new due time) rather than adding
  a second one.

## 4. Reboot, time change and update

`BootReceiver` handles `BOOT_COMPLETED`, `MY_PACKAGE_REPLACED`, `TIME_SET` and
`TIMEZONE_CHANGED`:

1. calls `rescheduleAll()` immediately — only alarms still **ahead of now** are
   restored; past ones are reported as overdue and left for the app to show;
2. enqueues the unique `lmru-schedule-rearm` WorkManager job as a belt-and-braces
   re-arm one minute later;
3. never starts the app, never posts a notification by itself, never scans anything.

**Honest limitation:** after the user force-stops the app, Android blocks its receivers
until the app is launched again. No alarm, no job and no notification will arrive in
that state. The app states this on `NativeStatus` rather than implying otherwise.

## 5. What is deliberately not claimed

- **No exact alarms.** `SCHEDULE_EXACT_ALARM` is not requested and
  `setExactAndAllowWhileIdle` is not used. The consequence — a reminder may arrive a
  few minutes late — is written on the capability screen.
- **No foreground service.** Nothing here needs one; adding one would show a permanent
  notification to do work that fits in an alarm.
- **No continuous background scanning.** Contacts and calendars are read when the user
  asks, in a bounded window. There is no background sync loop.
- **No device testing.** WorkManager, AlarmManager delivery, Doze behaviour, reboot
  recovery and notification actions are all **compile-only** in this build. They have
  not been run on a physical device or emulator.

## 6. Where this lives

| Path | Role |
| --- | --- |
| `android/.../bridges/BackgroundTaskBridge.kt` | store/schedule/cancel/rearm/snooze alarms, fired-ledger dedupe |
| `android/.../bridges/NotificationBridge.kt` | two channels, actions, pending route, maintenance note |
| `android/.../receivers/AlarmReceiver.kt` | fires an alarm once per occurrence |
| `android/.../receivers/NotificationActionReceiver.kt` | Snooze / Done |
| `android/.../receivers/BootReceiver.kt` | boot / update / time-change recovery |
| `android/.../work/LmruWorker.kt` | the three jobs |
| `android/.../work/WorkBridge.kt` | enqueue/cancel/status, constraints, backoff |
| `src/services/reminders/scheduler.ts` | the app side of all of the above |
| `src/services/jobs/index.ts` | job ledger, enqueue/cancel, open-app maintenance |
