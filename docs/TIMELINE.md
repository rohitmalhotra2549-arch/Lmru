# Timeline & life events (v0.6)

The Timeline is the chronological history of everything the user has saved. It
is **derived** from the memories and reminders that already exist on the device:
no record is copied, no second store is written, and nothing is invented.

- Screen: `src/screens/Timeline.tsx`
- Derivation layer: `src/lib/timeline.ts`
- Life-event taxonomy: `src/lib/events.tsx`
- Components: `src/components/timeline.tsx`
- Styles: the “Timeline (v4)” block in `src/index.css`
- Suite: `node qa-timeline.mjs` (77 checks)

---

## 1. Why derivation instead of a timeline table

A timeline row is not a new kind of thing — it is a *view* of a memory or a
reminder. Creating timeline records would duplicate personal data, drift out of
sync with edits and deletions, and make a future Supabase migration harder.
Instead:

```
memories ─┐
          ├─→ buildTimelineEvents() ─→ filter → group → render
reminders ┘         (src/lib/timeline.ts)
```

Every event carries `kind`, `sourceId` and a stable `id` of the form
`memory:<id>` / `reminder:<id>`, so a card can always be traced back to exactly
one stored record. Deleting on the Timeline deletes that record — there is no
second copy to go stale.

## 2. Two dates, never confused

| Field | Meaning | When missing |
| --- | --- | --- |
| `eventAt` | when the thing happened or is due | `null` → the “Date unknown” group |
| `addedAt` | when the record was captured | always present (`createdAt`) |

The event date is resolved in this order, using only stored fields:

1. `memory.memoryDate` — “when the thing itself happened” (`memory_date`)
2. `memory.importantDate` — deadlines, renewals, appointments (`important_date`)
3. `reminder.dueAt` (or `completedAt` once completed) (`reminder_due`)
4. otherwise **unknown**

The added date is *never* used as a substitute for the event date. Cards show
both: an event date in the meta row and “Added 8 Dec 2026” in the footer. When a
record has no event date it reads “No event date” and lands in a labelled group
explaining why.

## 3. Life-event taxonomy

`src/lib/events.tsx` defines ten event types, each with an icon, an accent and a
tint: Personal events, Work & projects, Purchases, Travel & bookings, Documents,
Important dates, Appointments, Tasks & reminders, Saved notes, Other activities.

Mapping from the library categories:

| Category | Event type |
| --- | --- |
| `work` | Work & projects |
| `purchases` | Purchases |
| `travel` | Travel & bookings |
| `documents` | Documents |
| `dates` (label matches appointment/visit/check-up/consult/dentist/doctor) | Appointments |
| `dates` (anything else) | Important dates |
| `notes` | Saved notes |
| `people`, `photos`, `videos`, `audio` | Personal events |
| anything else, plus every reminder | Tasks & reminders / Other |

The type is presentation only — it is recomputed from the record each render and
never written back.

## 4. Smart grouping

`groupTimelineEvents()` splits events into an **Upcoming** list and past groups:

- Today
- Yesterday
- Earlier this week (since Monday)
- Earlier this month
- Previous months (earlier this year)
- Previous years
- **Date unknown** — records without an event date, sorted by the date they were
  added, with the hint “These records have no event date saved”.

Inside a group, cards are ordered newest → oldest (or the reverse with
“Oldest first”) and separated by day separators that show the weekday/date and
the number of records on that day.

### Upcoming

`Upcoming` is decided by the clock (`eventAt > now`), never by status alone, so a
past record can never appear there. It shows date, event type and a relative
label (“In 3 days”). The month overview keeps future records in this block; the
day and week views — which cover specific dates — keep a future record in its own
day (under an “Upcoming days” heading) so nothing vanishes.

## 5. Views

| View | Module | Scope of the feed |
| --- | --- | --- |
| **Month** (default) | interactive calendar | full history, grouped |
| **Week** | seven-day strip + ‹ › navigation | only that week |
| **Day** | day navigator (prev / next / Today) | only that day |

The month calendar marks every date that holds records with a count badge and
dots, highlights today, supports month-by-month navigation and a “Jump to today”
action. Selecting a date filters the feed with a clearable “Showing …” chip;
clearing it restores the full timeline. All modules are mobile-first, keyboard
accessible (`aria-label` / `aria-pressed`) and touch-sized.

## 6. Search, filters, sort

- **Search** (header button) matches title, description, category label, source
  and tags, all words must match; the calendar steps aside while searching so
  results are immediately visible.
- **Type filters**: All events · Important · Purchases · Travel · Work ·
  Documents · Reminders · Personal · Dates · Appointments · Notes · Other.
- **Date range**: Any time · Today · This week · This month · This year ·
  Custom (from/to date inputs).
- **Sort**: newest ↔ oldest (button in the header row, state shown next to the
  range chips).

Filters compose: search + type + range are applied together, then grouped.

## 7. Event details, editing, deletion

Tapping a card (or an upcoming item) opens an event sheet with:

- title, event type, DEMO badge where applicable
- event date, added date, category, source, tags
- description, saved link, attached reference
- **Related records** (§8)
- actions: Open memory / Manage reminder, Add reminder (memory events), Star or
  Unstar, Complete (active reminders), **Edit date**, **Delete**

Editing a date writes back to the original record (`memoryDate` for memories,
`dueAt` for reminders) and the timeline regroups immediately. Clearing the field
sets the event date back to unknown rather than guessing one. Deleting asks for
confirmation, removes the original record through the service layer and refreshes
the feed. Every mutation goes through `ServiceRegistry` → toast → `refresh()`.

## 8. Connected life events

The “Related records” section is built from relationships the data really holds —
no semantic guessing:

1. a reminder created for a memory (`reminder.memoryId`) → “Reminder created for
   this memory” / “Memory this reminder belongs to”
2. the same saved link → “Same saved link”
3. the same attached document → “Same attached document”
4. the same event date → “Same date”
5. a shared tag → `Shared tag “warranty”`

Up to four related records are listed with the reason shown under each title, and
each opens its own record. If none of those fields overlap, the section is simply
absent — nothing is fabricated. (The purchase → receipt → warranty → expiry
pattern appears naturally once the user saves those records with a shared tag,
link, document or date; the timeline does not invent the chain.)

## 9. Empty and edge states

| Situation | What the screen shows |
| --- | --- |
| No records at all | “Your story starts here.” + explanation + Add memory / Add reminder. Controls and calendar are hidden. |
| Filters return nothing | “No events match” + Clear filters |
| No records that day | “Nothing saved on this day” + Add memory |
| No records that week | “Nothing saved this week” |
| Record without an event date | “Date unknown” group, “No event date” on the card, added date still shown |

The footer states the honest default: “Built from records stored on this device.
Nothing is imported, scanned or filled in for you.”

## 10. Where the data comes from

Screens never touch storage. The Timeline reads `memories` and `reminders` from
`AppContext` (which reads the service registry) and writes through
`services.memories.update/remove` and `services.reminders.update/complete/remove`.
Local persistence lives in `lmru.local.memories` / `lmru.local.reminders`, so
edits, deletions and added records survive a refresh. When Supabase is connected
the same calls hit the server; the screen and the derivation layer do not change.
No provider imports exist in `src/screens/Timeline.tsx`, `src/lib/timeline.ts` or
`src/components/timeline.tsx`.

## 11. Known limitations (stated, not hidden)

- No automatic import or device-wide scanning; the timeline only shows what was
  saved here.
- Reminders have no dedicated edit screen yet — the Timeline sheet edits the due
  date and can complete/delete, and “Manage reminder” opens the Reminders tab.
- Recurring reminders appear once, on their current due date (the next
  occurrence), not as a series.
- Photos/videos are references (no camera capture yet); documents are stored as
  name/URL, so “open the original” opens a link when one exists.
- No drag-to-reschedule, no pinch-to-zoom calendar, no infinite scroll — the list
  is a plain vertical timeline.

## 12. Verification

```
node qa-timeline.mjs     # 77 checks
node qa-home.mjs         # 44
node qa-refine.mjs       # 58
node qa-functional.mjs   # 16
node qa-memories.mjs     # 90
node qa-ask.mjs          # 68
node qa-flow.mjs         # screenshot walkthrough, 0 console errors
```

`qa-timeline.mjs` covers: empty state, one derived event per stored record, smart
group labels, unknown-date handling, day separators with counts, upcoming
separation (past never upcoming), calendar grid/badges/navigation/today,
date-selection filtering, day/week/month views, week navigation, category and
range filters, custom range, search and no-match state, sort direction, event
details, related records, editing an event date (persisted), clearing a date,
opening the original memory, completing a reminder, deleting with confirmation,
adding a dated memory through the UI, refresh persistence and 360 px overflow.

Screenshots: `/home/user/qa/timeline/*.png` (captured by `qa-timeline.mjs`) and
`/home/user/qa/timeline-review/*.png` (`qa-timeline-shots.mjs`, scrolled views).
