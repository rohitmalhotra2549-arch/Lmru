# Demo-data audit — inventory, provenance and removal record

**Version:** v2.5.0-dev · **Prompt:** 29 — *Complete demo data removal & real-data cleanup*
**Date:** 2026-12-11 · **Scope:** the whole front end, the local service layer, stored records, the
derived engines and the QA fixtures.

This document is Phase 1: it lists **every** place sample data could enter the app, what was in it,
where it was stored, how a record is classified as demo or genuine, and what was done with it. It was
written before the destructive step, and the deletion is recorded against it in
`docs/IMPLEMENTATION-REPORT-DEMO-REMOVAL.md`.

---

## 1. The rule used to classify a record

There is one rule, in one file (`src/services/data/provenance.ts`), and every screen, the cleanup and
the QA suites use it. No screen and no test decides for itself what counts as demo.

| verdict | when | what happens |
| --- | --- | --- |
| **demo** | `isDemo === true`, **or** the row id starts with `demo_` | deleted by the cleanup |
| **ambiguous** | `isDemo` exists but is not a boolean (`"yes"`, `1`, `null`) | **kept**, reported for manual review |
| **user** | everything else — including rows with no `isDemo` field at all | never touched |

Two consequences are deliberate:

1. **A missing flag is not evidence of demo data.** Rows written by older builds have no `isDemo`
   field; treating "no flag" as "fake" would delete real records. They are `user`.
2. **A broken flag is not evidence either.** A non-boolean value is a data problem, not a demo marker;
   the row is preserved and listed in `preservedAmbiguous` so a human can look at it.

The cleanup only ever **rewrites the four record arrays it owns** (`memories`, `reminders`, `tasks`,
`notifications`) through the storage layer. It never calls `localStorage.clear()`, never deletes the
IndexedDB database, never destroys a vault key and never touches the encrypted vault.

---

## 2. Inventory of demo-data sources

### 2.1 The sample library (the main source, now deleted)

| # | Source | Location | Content | Stored in | Verdict |
| --- | --- | --- | --- | --- | --- |
| 1 | Sample library | `src/services/local/seed.ts` (473 lines) | **28 records: 16 memories, 5 reminders, 4 tasks, 3 notifications** | `memories`, `reminders`, `tasks`, `notifications` — *the same keys as real records*, distinguished only by `isDemo: true` | **deleted** |
| 2 | Demo loader service | `src/services/local/LocalDemoDataService.ts` (53 lines) | `load()`, `clear()`, `isLoaded()` over #1 | — | **deleted** |
| 3 | Service interface | `DemoDataService` in `src/services/interfaces.ts` | contract for #2 | — | **deleted** |
| 4 | Service registry | `demo: new LocalDemoDataService()` in `src/services/index.ts` | the wiring that made #2 reachable from any screen | — | **deleted** |

What the 16 sample memories contained (this is what the phone screenshots showed, and what a new
tester read as their own life): *Refrigerator warranty*, *Electricity bill — payment details*,
*Laptop purchase receipt*, *Train ticket PNR*, *Voice note: call from the plumber*, *Balcony
renovation clip*, *Screenshot: plant watering schedule*, plus travel/dates/medical items. The 5
reminders carried invented due dates ("car insurance renewal"), the 4 tasks invented deadlines and
priorities, and the 3 notifications invented "your warranty expires soon" style events.

Because those rows lived in the real keys, **every derived surface inherited them**:

| derived surface | how it inherited demo data | after P29 |
| --- | --- | --- |
| Home counts (`computeOverview`) | counted all rows in `memories` | counts only real rows; `demoMemories` stays as a 0-byte safety net |
| Timeline events | built from memories/reminders | no fabricated events, because there is no fabricated source |
| Ask AI answers | keyword retrieval over the memory corpus | cannot cite a record that was deleted |
| Intelligence entities/projects/graph | pipeline over memory text | recomputed from surviving rows only |
| Notifications screen | read the seeded notifications | empty state |
| Search history / recent questions | written when a tester asked about a sample record | ordinary user history, kept |
| Gallery counts | never seeded — MediaStore was always real | unchanged (0 until a scan runs) |

### 2.2 Entry points that put sample data on screen (now removed)

| # | Location | What it did | Action |
| --- | --- | --- | --- |
| 5 | `src/screens/Home.tsx` — "Explore with DEMO sample data" button, `loadSampleData()`, `sampleBusy` | one tap loaded all 28 records | removed; the empty block is now a single honest `DemoNotice` |
| 6 | `src/screens/Memories.tsx` — `loadDemo()`, `demoBusy`, second empty-state button | one tap loaded the same records | removed; only "Add your first memory" remains |
| 7 | `src/screens/Settings.tsx` — "Sample data" section with Load/Clear buttons, `demoLoaded`/`demoBusy`/`isLoaded` effect | the removal path, and the only place a tester could undo it | replaced by a static section that states no sample library exists and that provable demo rows are removed automatically |

### 2.3 Things that look like demo data but are not data

These were examined and **kept**, because they are honesty labels or test fixtures, not records:

| # | Location | What it is | Why it stays |
| --- | --- | --- | --- |
| 8 | `src/services/local/LocalSearchService.ts` — `isDemo: true` on every result | a label meaning "this is local keyword matching, not AI retrieval" | it is a *claim*, not a record; deleting it would make the app claim more than it does |
| 9 | `src/services/local/LocalAuthService.ts` — `isDemoMode(): true` | a label meaning "accounts are local to this device, there is no server" | same; it is the truthful description of a device-only account |
| 10 | `src/services/gallery/fake.ts` — deterministic MediaStore stand-in | a **test** provider, exported only as `window.__lmruGallery.fake` | no screen imports it; the app can never reach it. It is how the scanner is tested without a phone, and it writes nothing to the record stores |
| 11 | `src/services/local/LocalIntegrationService.ts` | renders *"Not connected"* for every external source, with the reason | already truthful: nothing is connected in this build, and the UI says so |
| 12 | `DemoNotice` / `badge-demo` / `isDemo` fields in `src/types/index.ts` | the vocabulary that lets the app say "this part is not real yet" | removing the vocabulary would remove the app's ability to be honest about its own limits |
| 13 | `lmru.local.onboarding.done` | a device flag, no personal data | it is not a record and is deliberately readable while locked |

### 2.4 Places where seeding could have happened and does not

| # | Location | Finding |
| --- | --- | --- |
| 14 | `src/screens/Onboarding.tsx` | creates no records; it writes a flag and, at most, a `DemoNotice` explaining that AI retrieval is not connected |
| 15 | Startup / boot path (`src/store/AppContext.tsx`) | created no sample records before P29 either — the seed was opt-in. P29 adds the *removal* step here (see §4) |
| 16 | Onboarding defaults in `LocalTaskService`, `LocalReminderService` | defaults only apply to a record the user creates; no phantom rows |
| 17 | IndexedDB (`documents/idb.ts`) | never seeded; rows exist only after a real import or OCR run |
| 18 | Encrypted vault (`security/vault.ts`) | never seeded; it seals what is already there |

---

## 3. Storage locations touched by the removal

| storage | key | what a demo row looked like | removal |
| --- | --- | --- | --- |
| `localStorage`, namespace `lmru.local.` | `memories` | object with `isDemo: true` (or id `demo_…`) | filtered, then written back |
| | `reminders` | same | filtered, then written back |
| | `tasks` | same | filtered, then written back |
| | `notifications` | same | filtered, then written back |
| | `data.hygiene` | *written by the cleanup itself* | holds `firstPurgeAt`, `lastPurgeAt`, cumulative `removedTotal`, per-store totals, `preservedAmbiguous`, and the last 10 runs |
| IndexedDB (encrypted) | `records`, `content`, `contacts`, `calendarEvents` | never seeded | not touched by the cleanup |
| the vault | key material | — | **never** destroyed by the cleanup |

If a store ends up empty the cleanup calls `remove(key)` rather than writing `[]`, so a clean install
holds no record key at all.

---

## 4. When the removal runs

`runBootCleanup()` runs twice on the boot path, both times **after** the vault has opened
(`hydrateStorage()` → `services.data.migrate()`) and **before** the first collection is read
(`refresh()`):

1. on a cold start, for an unlocked device;
2. on `resumeAfterUnlock()`, so an app that sat locked for days cannot show a sample record the moment
   the vault opens.

It is idempotent (a second run finds nothing and removes nothing), it swallows its own errors so a
cleanup failure can never stop the app opening, and it records what it did instead of doing it
silently.

---

## 5. QA fixtures: isolation instead of shared storage (Phase 4)

Before P29 every suite wrote straight into `lmru.local.*` — the same keys a real install uses on the
same browser profile. That means a test could populate what looked like the user's own library.

P29 splits the namespace in `src/services/local/storage.ts`:

| mode | when | prefix |
| --- | --- | --- |
| production | the normal URL | `lmru.local.` |
| QA | the URL carries `?qa=1` | `lmru.qa.` |

The prefix is resolved once per page load, exported as `storagePrefix()`, and every read/write in the
app goes through it — including the ones that used to hard-code the prefix as a string literal
(`Memories`, `Settings`, `Voice`, `assistant/evidence`, `deviceVerify/runner`, `documents/repo`,
`security/deletion`, `security/migrate`, `proactive/briefingAlarm`). All 50 suites now open
`?qa=1`, and one check in the new suite proves that a run leaves `lmru.local.*` empty (only the
onboarding flag is written, and only because the suite sets it deliberately).

The single exception is `lmru.local.onboarding.done`, which is read by a master-detail guard that must
work before any namespace logic matters; it holds no personal data and it is the flag the deletion path
deliberately retains.

---

## 6. What is left, and what a reviewer should look at

Nothing in §2.1 or §2.2 exists any more. What remains is listed in §2.3 and is either a label or a test
fixture. Two items are recorded here for manual review rather than action:

1. **`RETAINED_SETTINGS` in `security/deletion.ts`** mixed prefixed and unprefixed key literals
   (`lmru.security.prefs` vs `lmru.local.onboarding.done`), which meant the retention comparison only
   ever matched the second one. P29 made the comparison namespace-agnostic (`retainedBareKey()`) so a
   QA run retains the same flag a production run does; the list itself was not extended, because that
   would change what survives *"delete my data"*, which is a product decision and not part of this
   task.
2. **`window.__lmruGallery.fake`** is reachable from the browser console on any page. It is a read-only
   MediaStore stand-in that writes nothing, and the suites need it; if the app is ever shipped to
   people outside the team, that handle should be compiled out of production builds.

Neither of these shows synthetic data to a user. Nothing else was found.
