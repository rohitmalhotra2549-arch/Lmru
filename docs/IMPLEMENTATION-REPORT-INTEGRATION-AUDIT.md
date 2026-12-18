# Implementation report — v1.3 Integration Audit, Data Safety & Scale

**Date:** 12 December 2026
**Scope:** a full-system integration audit of the app as one product, plus the fixes it exposed.
**Explicitly not done:** no Supabase connection, no external AI provider, no cross-device sync, no
native Android work, no invented records, no "adaptive learning" language. Nothing about the five
primary tabs changed.

---

## 1. What this phase was for

v0.9–v1.2 built the features one layer at a time. Each layer had its own test suite, and every suite
passed — but no suite asked the only question that matters to a user: *does the whole thing hold
together when one action crosses four of those layers?* v1.3 is that question, asked 82 times, plus
the fixes for everything it broke.

The audit follows five real workflows end to end, then attacks the product at its edges: no network,
a full disk, a corrupt backup, 1,000 memories, a 360 px screen and a desktop.

---

## 2. Defects found and fixed

Every item below was reproduced in the audit before it was touched.

| # | Defect | Why it mattered | Fix |
| --- | --- | --- | --- |
| 1 | **Ask AI classified "invoice" as an audio question** (substring match on the category short label "Voice") | A question about a receipt silently filtered every memory except voice notes, then answered "nothing found" | Category hints are now whole-word matches, and a named person/project in the question wins over any category word (`questionUnderstanding.ts`) |
| 2 | **The derived layer was never rebuilt when the app opened** | The engine documented "app opens → reconcile" but nothing called it. Records that arrived any other way — a restored backup, a cleared index, a pipeline version bump — were invisible to Ask, search and the graph | `AppContext` boot now runs `intelligenceEngine.reconcile()` in the background |
| 3 | **A 1,000-memory library froze the tab** | Relationship building compared every pair with every other pair, and the processor re-wrote the whole derived table once per memory | Both are now index-driven: candidate pairs come from a person/project/place/date/tag/text index with a hard cap, and a full pass writes once. `processAll` on 1,000 memories: **minutes → 52 ms**; relationship rebuild: **→ 289 ms** |
| 4 | **The same file imported from two sources became two memories** | The source duplicate index is per-source, and the picker offers Photos, Documents and Downloads as separate entries | File identity (original name + byte size) is now checked across the whole library; the second source records provenance on the existing memory and the import is reported as a skipped duplicate |
| 5 | **Duplicate capture only worked in the quick sheet** | The full "Add memory" screen saved a second copy of the same note | It now uses the same `findDuplicate` gate and opens the existing record instead |
| 6 | **The capture button sat on top of the bulk action bar** | Delete in selection mode was physically unclickable in the right-hand corner | The floating capture buttons step aside while rows are selected |
| 7 | **A graph that silently dropped nodes looked complete** | The graph caps nodes for performance | It now states how many were shown of how many exist (`data-testid="graph-truncated"`) |
| 8 | **Lazy-loaded screens failed while offline** | Code splitting meant an unvisited screen's chunk was never fetched, so going offline then opening it produced a blank app | Split chunks are warmed during idle time after first paint — no service worker, no extra first-load cost |
| 9 | **A storage write that fails could be swallowed** | Silent data loss | Writes report failures, the UI shows a storage banner with export advice, and a refused save does not half-write a record |

---

## 3. New capabilities delivered in v1.3

- **Bulk selection in Memories** — select mode, per-row checkboxes, select-all, star/unstar/delete.
  Destructive delete sits behind a confirmation that says derived entities, links and facts go with it
  and recommends an export first. `data-testid="bulk-select-toggle" | "bulk-select-all" |
  "bulk-delete" | "bulk-delete-confirm"`.
- **Windowing** — 60 rows per layout with "Show 60 more of N remaining"; a 1,000-memory library mounts
  60 cards and reports the rest.
- **Unified search** — one query across memories, reminders, tasks, people, projects, events and
  imported documents, grouped by record type, each hit stating *why* it matched.
- **Backup and restore** — real JSON export of every owned key, validation of a chosen file (broken
  and foreign files are refused with a reason), merge and replace imports, storage health, reset, and
  derived-data rebuild.
- **Storage health** — write-failure events surfaced in the UI, owned-key inventory and approximate
  byte counts, so "out of space" is an explained state rather than a mystery.
- **Connectivity banner** — plain-language offline state that says what still works and that nothing
  is being synced.
- **Code splitting** — the five tabs stay eager, sixteen screens are lazy chunks warmed at idle.
- **Provenance on records** — an imported record carries its source id and label, so search, the
  detail screen and the graph can say where it came from.

---

## 4. The integration suite (`qa-integration.mjs`)

One Playwright run, **82 checks, 0 console errors, ~95 s**, screenshots to `qa/integration/`.

| Workflow | What is proved |
| --- | --- |
| **A · capture → pipeline → Ask → Timeline** | One capture creates exactly one non-demo memory; the pipeline processes it; Ask retrieves it and cites the record; Timeline places it on the day it was saved |
| **B · voice reminder → Home → complete** | The dictated reminder is saved once with the spoken time; Home, Reminders and the detail screen agree; completing stores one terminal status and Home stops listing it as due |
| **C · edit propagation** | An edit reaches the record, refreshes `updatedAt`, changes what Ask answers, and is findable in unified search by the new wording only |
| **D · deletion and refused writes** | Deleting through the UI removes the record and its derived data and stops Ask citing it; a `QuotaExceededError` surfaces an explanation and leaves no half-written record |
| **E · source import** | A picked file becomes one memory with provenance, is searchable, and neither a repeat pick nor the same file from another source duplicates it |
| **7 · integrity** | Duplicate capture is refused and opens the existing record; bulk delete demands confirmation, cancel keeps everything, leaving selection mode restores the list; backup export is a real file, a broken backup is refused with a reason, a good one restores, merging the same device adds nothing |
| **P · persistence & offline** | Memories and conversations survive a reload; the app says it is offline in plain words without promising a sync; Ask still answers offline; capture still saves offline; navigation still works offline |
| **3 · scale** | At 100 and 1,000 memories: Home opens, the library mounts 60 cards with show-more, unified search answers in ~1.2 s wall / 6–48 ms engine time, Ask answers with evidence and citations; the graph caps at 188 nodes and says so |
| **6 · viewports** | No horizontal overflow at 360 px or 1440 px; the bottom bar is still exactly the five primary tabs |

---

## 5. Remaining known limitations (unchanged unless stated)

1. **No backend, no sync.** Every record lives in this browser's local storage. Export is the only
   backup, and it is manual.
2. **Offline is per-session.** Split screens are warmed after the app has been opened once online. A
   cold offline start with no cached assets cannot load the app — there is no service worker in this
   build.
3. **Ask is still literal keyword matching with deterministic ranking.** No embeddings, no vector
   search, no model. It says so on screen.
4. **Personal facts (`facts: []`) remain unimplemented as a surface.** Facts are derived but never
   shown; this is a documented gap, not a hidden one.
5. **Topic extraction is imperfect.** "TrainConnect call" can still be read as an event rather than a
   project-plus-call; the extractor is rule-based and conservative by design.
6. **Relationship rebuild keeps the strongest capped set.** `similar-text` and `same-date` rows can be
   displaced when the table is capped; confirmed and rejected pairs are preserved.
7. **Cross-source file identity is name + size.** Two genuinely different files with the same name and
   byte size would be treated as one. That is a deliberate trade (content hashing every picked file
   was out of scope) and is stated in the code.
8. **Storage quota is the ceiling.** A large library plus attachments can exhaust it; the app now says
   so instead of failing silently, but it cannot make space appear.

---

## 6. Verification

| Suite | Result |
| --- | --- |
| **qa-integration (new)** | **82/82, 0 console errors** |
| qa-answer-engine · qa-ai-provider | 57/57 · 54/54 |
| qa-timeline | 77/77 |
| qa-memories · qa-reminders · qa-tasks · qa-voice | FAILS 0, 0 console errors each |
| qa-ask · qa-intelligence · qa-sources · qa-home | FAILS 0, 0 console errors |
| qa-functional · qa-flow · qa-empty · qa-refine | pass, 0 console errors |

`npx tsc -p tsconfig.app.json --noEmit` clean. Production build: **588.5 kB JS (main), 133.4 kB CSS,
16 lazy screen chunks**.

---

## 7. What was deliberately not done

- Supabase was not connected, and no table, policy or client is referenced.
- No AI provider, key, request or simulated response was added.
- No sync badge, queue or "will sync later" wording exists anywhere.
- No working feature was removed to make a test simpler; where a test and the product disagreed, the
  product was fixed and the test was re-pointed at the real control.
- Feedback still means deterministic ranking changes backed by explicit user feedback — never
  "adaptive learning".
