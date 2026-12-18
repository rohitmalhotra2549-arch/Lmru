# Contacts and Calendar — permissions, data flow and limits (v1.9)

Two read-only sources, one rule: **LMRU copies what you choose, never changes what
your phone holds, and never turns a guess into a memory.**

Everything below describes code that exists in this build. Nothing below was tested
on a physical Android device — see §7.

---

## 1. What is read, and what is asked for

| Source | Permission | Provider | Write access |
| --- | --- | --- | --- |
| Contacts | `READ_CONTACTS` | `ContactsContract` (`content://com.android.contacts`) | **None.** The manifest requests no `WRITE_CONTACTS`; the Kotlin bridge has no insert/update/delete call. |
| Calendar | `READ_CALENDAR` | `CalendarContract` (`content://com.android.calendar`) | **None.** The manifest requests no `WRITE_CALENDAR`; the bridge only lists calendars, lists occurrences in a window, and reads an event's reminder offsets. |

The permission is requested **once per feature, from a tap on that feature's screen**,
never during onboarding and never in a batch:

```
Sources → "Open contacts" → [Allow contacts access] → Android dialog
Sources → "Open calendar" → [Allow calendar access] → Android dialog
```

In a browser both are `unsupported`. The app says so, with a reason, instead of
showing an empty list — an empty list would mean "your phone has no contacts", which
is a different and false statement.

## 2. Contacts — what is imported

- **Only what you tick.** The import screen reads one page (≤ 80 rows) for preview
  and imports only the selected contacts.
- **"Import all" needs a second confirmation.** The method itself refuses without
  `confirmAll: true`, so no screen can call it silently. It is capped at **2,000**
  contacts and reads in pages of 100, reporting progress.
- **Duplicates are detected by identity, not by name.** Same provider id → update in
  place. Same normalised name *and* an overlapping number or email → treated as one
  person and updated. A name alone is never enough: two different people can be
  called Rahul.
- **Fields kept:** display name, every phone number with its label, every email with
  its label, the provider's own "last updated" value, and when you imported it.
  Missing fields stay missing — the UI says "no number" rather than inventing one.
- **Nothing is logged.** No name, number or address is written to the console, to
  `localStorage`, or to an analytics call (there is no analytics). Imported data lives
  only in the `contacts` / `contactLinks` stores of the `lmru-documents` database.
- **Revocation and denial** are read from the OS each time: `granted`, `denied`,
  `permanently-denied` (Android's "don't ask again") or `prompt`. When access is
  revoked, new reads fail with a readable reason; already-imported copies stay until
  you delete them, and the screen says where the delete button is.
- **Excluding a contact** keeps the row but deletes its links and stops it being used
  in any answer, immediately.
- **Deleting imported contacts** removes LMRU's copies and their links. Memories stay.
  The address book is untouched.

## 3. Contacts → memory links

A link is what makes "what did I discuss with Rahul Sharma?" answerable. The rules are
deliberately strict, and they live in `src/services/people/link.ts`:

| Evidence | Strength | Effect |
| --- | --- | --- |
| Full name present as whole words (≥ 2 tokens) | strong | Auto-confirmed **only if** it is the single best match and it leads the runner-up by ≥ 20 points |
| Phone number present in the memory text (last 10 digits compared) | strong | Same rule |
| Email address present | strong | Same rule |
| Every name token present, but not adjacent | medium | Always a **proposal** |
| First name only | medium | Always a **proposal**, with the first name quoted so the user can see why |
| Nothing of the above | — | No link at all |

- A rejected link is never proposed again; a confirmed link survives re-linking.
- Links are pruned when their memory is deleted, so no citation can dangle.
- Only **confirmed** links are used by Ask AI. A proposal is a question, not a fact.
- Ambiguous questions are refused: if two imported contacts match the name in a
  question, the answer asks which person was meant instead of merging them.

## 4. Calendar — what is read

- **Opt-in per calendar.** `refreshCalendars` records what the device offers and marks
  every calendar `selected: false`. Only calendars you switch on are read.
- **Windowed, not exhaustive.** A sync reads occurrences from **30 days back to 120
  days ahead** (both adjustable inside the app, clamped to ±365). The read is capped at
  800 occurrences and a capped read is reported as `truncated` — never presented as
  complete.
- **Fields:** calendar id/name/account/colour/time zone/read-only flag/visibility,
  and per occurrence: title, description, start/end (ISO + local), all-day flag,
  location, recurrence rule, Android `STATUS_*`, time zone, and reminder offsets where
  the provider exposes them (not every provider does — the UI does not assume it).
- **Missing descriptions, cancelled and tentative events** are shown for what they
  are: an empty description is empty; `STATUS_CANCELED` entries are listed as
  "cancelled in calendar" and are never offered as memories; tentative entries are
  labelled "tentative".
- **Recurrence:** each occurrence is stored separately (`eventId@startMs`), because a
  user asks about a time, not a rule. The rule itself is kept and displayed.
- **Time zones:** times are displayed in the zone the app is running in, labelled with
  its name and offset. The event's own zone is kept in the record. A device time-zone
  change does not rewrite stored events; the next sync re-reads the window.
- **Duplicates:** the same title and start appearing in two different calendars is
  reported as a duplicate, and the copies are kept separately — merging them would
  mean deciding which calendar is authoritative, which the app cannot know.
- **Deselecting a calendar forgets its mirrored occurrences**; the calendar itself is
  unchanged. "Forget the calendar mirror" clears all of it and keeps memories that
  were approved earlier, along with their provenance.

## 5. Calendar → memory

An occurrence becomes a **proposal**, never a memory:

- Classification is textual and explainable (`src/services/calendar/classify.ts`):
  `meeting`, `appointment`, `deadline`, `birthday`, `important-date`,
  `project-event`, or `event`. Only the first six are offered; a plain "Busy" block is
  not.
- The proposal shows the exact wording the memory would have, plus why it was offered.
- Approving creates one memory with `sourceId: 'calendar'`, `sourceLabel: <calendar
  name>`, the event's date, and a body that states the entry **was scheduled** and that
  LMRU does not know whether it happened.
- Approving twice returns the same memory; it cannot create a second one.
- Rejecting marks the occurrence dismissed and it is not offered again.
- **Scheduled ≠ completed.** No code path in this build marks an event "completed" or
  "attended". Only the user can say a meeting happened, by writing it down.

## 6. Ask AI

`LocalAnswerEngine` receives the calendar and contact services and:

- resolves the time window from the question (`src/services/calendar/range.ts`):
  today, tonight, tomorrow, the day after tomorrow, yesterday, "in N days", this/next
  week, this weekend (asked, because "weekend" is ambiguous), this/next month, a month
  name with an optional year, an ISO date;
- falls back to "the next two weeks" when no date is named, and says so;
- matches on the words actually in the question (title, description, location,
  calendar name, and any contact named in full), and returns the window label with
  the answer;
- cites every occurrence as a `calendar` source carrying the calendar name, the start
  and end, the zone, the `STATUS_*` value and a `scheduled` marker;
- answers a question about a person only from **confirmed** contact links, and asks for
  clarification when two people share the name;
- never invents an event: an empty window is reported as "Nothing in your selected
  calendars for <window>", and an unconnected calendar as "No calendar is connected to
  LMRU yet", which are different sentences on purpose.

## 7. What is *not* verified

- No physical Android device or emulator has run this build. `ContactsBridge.kt`,
  `CalendarBridge.kt`, the permission dialogs, revocation behaviour, and the
  provider's field availability are **compile-only**.
- Which fields a given provider exposes (description, reminders, colours, account
  labels) differs by device and account type; the code tolerates their absence but
  nobody has confirmed that on hardware.
- Contacts on SIM cards, corporate directories, or work profiles may be invisible to
  `ContactsContract` on some devices.
- The QA suite (`qa-contacts.mjs`, `qa-calendar.mjs`) proves the screens' honesty and
  the matching/classification/window logic with synthetic rows. It cannot prove a
  native read.
