# Implementation report — Memory Intelligence Engine (v1.0)

**Scope.** Turn the memories already stored on the device into structured,
searchable, connected knowledge: a ten-stage local pipeline, an entity table the
user can correct, a scored relationship layer, a knowledge graph, a modular search
index, and a personal-facts layer that only the user can confirm.

**Constraints honoured.** No Supabase, no API key, no simulated LLM, no fabricated
summaries/entities/facts/edges, no invented metrics, no background scanning, and no
redesign of existing screens. Existing repositories and services are reused —
derived data lives in its own keys, **never** as a parallel copy of the user's
memories.

```
npx tsc -p tsconfig.app.json --noEmit     ✅ clean
npm run build                             ✅ 665.81 kB JS (189.92 kB gzip)
                                             121.82 kB CSS (20.28 kB gzip)
qa-intelligence.mjs                       ✅ 97/97   (0 console errors)
regression: qa-home 46 · qa-refine 68 · qa-functional 18 · qa-memories 91
            qa-ask 69 · qa-timeline 77 · qa-reminders 94 · qa-tasks 64
            qa-voice 82 · qa-sources 108 · qa-flow / qa-empty 0 errors
```

---

## 1. The pipeline (10 named stages)

`src/services/intelligence/processor.ts` — `LocalMemoryProcessor`. Synchronous,
deterministic, local. One memory in, one stored record out.

| # | Stage | What actually happens | File |
| --- | --- | --- | --- |
| 1 | **Received** | A memory id arrives from the lifecycle hook, the dashboard, the queue, or `reconcile()` | `processor.ts` |
| 2 | **Content extraction** | Decides what text LMRU genuinely has: notes/text = all of it; link = typed text + address, page never fetched; imported file = body only if it was a text file that was really read; photo = no OCR; voice = only an existing transcript; anything else → no text | `text.ts` |
| 3 | **Normalisation** | Whitespace/control characters only, capped at 20 000 chars. The original memory is never modified | `text.ts` |
| 4 | **Metadata** | Character/word count, library category, the dates the app itself stores | `metadata.ts` |
| 5 | **Entities** | Cue-driven rules (see §2) with the exact phrase that justified each mention | `entities.ts` |
| 6 | **Dates & events** | Day-month, month-day, ISO and unambiguous numeric dates; relative phrases are deliberately **not** resolved | `dates.ts` |
| 7 | **Category** | Memory category, corrected by entity evidence (people → `people`, place → `travel`) | `processor.ts` |
| 8 | **Relationships** | Delegated to `LocalRelationshipEngine` | `relationships.ts` |
| 9 | **Indexing** | The index is derived on demand from these records — nothing extra is stored | `searchIndex.ts` |
| 10 | **Result / error** | `status`, `attempts`, `error`, and honest `notes` | `processor.ts` |

**Status semantics** (this is what the UI badge means):

| Status | Meaning |
| --- | --- |
| `done` | Everything this build can read *was* read (notes, events, text files, real transcripts) |
| `partial` | The record's own text was read, but part of the content genuinely could not be (PDF body, photo pixels, recording, web page) — the note says which |
| `unsupported` | Nothing readable at all (empty title **and** body). Entities/dates are empty, confidence 0 |
| `failed` | The run threw; `attempts` incremented, message kept, retry available from the queue |

Duplicate processing is impossible: `processAll()` skips a memory whose text
fingerprint and pipeline version already match, and `reconcile()` is the only thing
that deletes orphans.

**Confidence** is a stored number derived from the content kind and what was found
(note 90, event 88, document-text 86, audio-transcript 82, link 68,
document-binary 55, photo 48, audio 45; +2 per named entity, max 6; +3 with dates;
−20 when nothing was extracted; capped at 45 for content whose body was never
parsed; 0 when unreadable). It is **not** a model probability and the UI never
presents it as one.

---

## 2. Entity extraction — what the rules really do

`src/services/intelligence/entities.ts` (490 lines). Nine types: person,
organisation, brand, place, product, project, event, date, topic.

| Type | Rule | Example |
| --- | --- | --- |
| Organisation | Capitalised phrase + legal suffix (Ltd, Pvt, Bank, University…) | "HDFC Bank" |
| Brand | Literal mention from a closed lexicon (Google, Zomato, IRCTC…) | "Zomato" |
| Project / Product | Camel-case name, with a project cue nearby ("app", "project", "dashboard") → project, else product; quoted names → project | "TrainConnect" |
| Person | After a cue (`with`, `met`, `told`, `asked`, `email`, `spoke to`…), coordinated names supported ("Rahul **and** Priya"), trailing verbs rejected ("Rahul Discussed" → "Rahul"), possessive forms ("Rahul's") | "Rahul", "Priya" |
| Place | Known city/region lexicon, or a capitalised phrase followed by a place cue (road, hospital, airport…) | "Ludhiana" |
| Event | Event noun (`call`, `meeting`, `demo`, `review`…) **plus** real context (a date or a named project) | "TrainConnect call" |
| Date | From stage 6 | "12 December" |
| Topic | A word repeated twice or more, function words and verbs excluded, capped at 3 | "timetable" |

The user's own example works exactly as specified:

```
"Discussed the TrainConnect app with Rahul on 12 December"
  → project TrainConnect · person Rahul · date 12 December
  → event "TrainConnect call" (from the title's event noun + the date)
```

And LMRU does **not** add what the sentence does not say: no relationship between
Rahul and the project beyond "both appear in this memory", no invented
organisation, no guessed place.

Entity identity is a deterministic id (`ent_person_rahul`), which is why two
memories mentioning Rahul share one node. Rename keeps the old spelling as an
alias (and merges automatically if the new name already exists); merge folds one
entity's memories into another and re-points every mention; delete removes the
entity from every record and from the graph.

---

## 3. Relationships — type, evidence, method, confidence

`src/services/intelligence/relationships.ts`.

| Signal | Type | Method | Score |
| --- | --- | --- | --- |
| Same person | `shared-person` | `extracted` | 78 + 4 per shared name (≤94) |
| Same project/product | `shared-project` | `extracted` | 76 + 4 (≤94) |
| Same place | `shared-place` | `extracted` | 62 + 4 (≤82) |
| Same event | `shared-event` | `extracted` | 58 + 4 (≤80) |
| Same organisation/brand | `shared-organisation` | `extracted` | 58 + 4 (≤78) |
| Same date | `same-date` | `inferred` | 52 + 5 (≤68) |
| Shared tag | `shared-tag` | `inferred` | 38 + 5 (≤58) |
| Shared topic | `shared-topic` | `inferred` | 34 + 6 (≤58) |
| Similar wording (Jaccard ≥ 0.32) | `similar-text` | `inferred` | 30 + 45 × similarity (≤62) |

Every row stores the sentences that justify it ("Both mention Rahul"), so a weak
signal can never read as a fact: anything `inferred` is labelled **Suggested**,
anything with a shared name is labelled **Matched**, and the graph states the
evidence before it states the score. Confirm → `user-confirmed` (survives every
rebuild). Reject → `user-rejected` (stored, so the same pair is never offered
again; verified in QA after a full rebuild).

The `same-source` type exists in the model but is **not** emitted yet: origin lives
in the sources repository rather than on the memory, and wiring it would have meant
touching that store during this phase (listed under §7).

---

## 4. Screens

### `intelligence` route — `src/screens/Intelligence.tsx` (827 lines)

Reachable from **Home → Quick actions → Intelligence**, **Profile →
Intelligence**, **Settings → Connections → Memory intelligence**, and the header
button on the graph. Five tabs, all reading stored records:

| Tab | Contents |
| --- | --- |
| **Overview** | Six live counters (indexed / completed / pending / failed / people / projects), *Process memories*, keyword search over the index with per-hit reasons, suggested connections with evidence, upcoming dates, entity-type counts, recently indexed |
| **Entities** | Type filter chips, every entity with mention count, aliases and *Edited by you*, rename / merge / delete |
| **Links** | Every scored relationship with type, score, both titles and its evidence; confirm and "Not related" |
| **Facts** | Rule-based candidates awaiting review, confirmed facts, add-your-own |
| **Queue** | Pending and failed work with the reason, attempt count, per-item retry and *Retry all* |

### `graph` route — `src/screens/KnowledgeGraph.tsx` (521 lines)

Deterministic radial layout (no physics, same data always looks the same), real
SVG, drag to pan, wheel/pinch or +/− to zoom, a fit/reset control, per-type filter
chips, 18 px invisible hit-strokes so a 1 px line is tappable on a phone, a node
panel (a memory's entities and connections, or an entity's memories), an edge
panel that answers **"why are these two connected"**, and per-connection removal.
With no processed memories the screen shows an empty state and draws **zero**
nodes.

### Existing screens — additive only

| Screen | Change |
| --- | --- |
| `MemoryDetail` | New "What LMRU read" block: status badge, content kind, entity chips (tap → search that name), dates found with a **Remind me** bridge into the existing reminder flow, the honest note, and a rule-based disclaimer |
| Home | One extra quick action ("Intelligence — what LMRU understood"); nothing else moved |
| Profile / Settings | One entry each, next to Sources & connections |
| Ask AI | `LocalSearchService` re-ranks results using detected entities (a query naming a person/project lifts the memories where that entity was found). Retrieval, answers and the "no model" labelling were not changed |

### Components — `src/components/intelligence.tsx` (352 lines)

`ENTITY_META`/`EntityTypeBadge`/`EntityChip`, `STATUS_META`/`StatusBadge`,
`METHOD_META`/`MethodBadge`, `ConfidenceBar`, `EvidenceList`, `RuleBasedNote`,
`EntityRow`, `RelationshipRow`, `FactCard`, `IndexedMemoryRow`.

---

## 5. Services and storage

All ten contracts live in `src/services/interfaces.ts` and are registered in
`ServiceRegistry` (`src/services/index.ts`):

| Interface | Implementation | File |
| --- | --- | --- |
| `ContentExtractionService` | `LocalContentExtractionService` | `intelligence/metadata.ts` |
| `MetadataExtractionService` | `LocalMetadataExtractionService` | `intelligence/metadata.ts` |
| `EntityExtractionService` | `LocalEntityExtractionService` (+ rename/merge/remove) | `intelligence/entities.ts` |
| `MemoryProcessor` | `LocalMemoryProcessor` (the 10 stages) | `intelligence/processor.ts` |
| `RelationshipEngine` | `LocalRelationshipEngine` | `intelligence/relationships.ts` |
| `KnowledgeGraphService` | `LocalKnowledgeGraphService` | `intelligence/graph.ts` |
| `MemoryIndexService` | `LocalMemoryIndexService` | `intelligence/searchIndex.ts` |
| `PersonalFactsService` | `LocalPersonalFactsService` | `intelligence/facts.ts` |
| `ProcessingQueueService` | `LocalProcessingQueueService` | `intelligence/queue.ts` |
| `IntelligenceAnalyticsService` | `LocalIntelligenceAnalyticsService` | `intelligence/analytics.ts` |

Plus `LocalIntelligenceEngine` (`intelligence/engine.ts`) — the facade the app calls:
memory saved → process + rebuild relationships; memory deleted → forget record,
relations and facts; *Process memories* → reconcile + processAll + rebuild + facts.

**Storage — derived data only, no parallel copy of the user's memories:**

```
lmru.local.intelligence.records        per-memory pipeline record
lmru.local.intelligence.entities       entity table
lmru.local.intelligence.relationships  scored pairs
lmru.local.intelligence.facts          personal facts
lmru.local.intelligence.meta           pipeline version, last run
```

Memories stay in `lmru.local.memories`, untouched. A record stores counts,
entities, dates and notes — **not** a second copy of the text, which is why
"originals preserved" is structural rather than a promise.

**Integration points**

| Surface | How it is wired |
| --- | --- |
| Memories add / edit / delete | `setMemoryLifecycleHooks()` in `LocalMemoryService` → engine (no circular import, no-op if nothing is registered) |
| Sources import, Voice, Quick Capture, Home note | All create memories through the same service → indexed automatically |
| Memory detail | Reads the record (and produces it on first view if the memory predates v1.0) |
| Ask AI | Entity-aware re-ranking in `LocalSearchService` |
| Reminders | "Remind me" on any extracted date opens the existing add-reminder flow |
| Delete cleanup | Record removed, memory pruned from entities, entities with no memories dropped (unless user-created), relationships and dependent facts dropped — verified by QA |

**Search index** — `LocalMemoryIndexService` is a literal inverted index over
title (×3), content, URL, location, file name (×2), tags (×2), entity names (×2),
date labels and category. Field filters: category, tag, entity, person, project,
date range, source (resolved by the caller to memory ids). Every hit carries the
reasons it matched. It is explicitly **not** semantic: no embeddings, no vectors,
no model — the UI labels it "keyword, not semantic". Replacing it with Postgres
FTS/pgvector means implementing one interface.

**Personal facts** — rules may only *propose*:

| Rule | Candidate |
| --- | --- |
| Project/product named in 2+ memories | "Working on TrainConnect" |
| A sentence where the user states a preference (`I prefer / like / never / usually…`) | that sentence, verbatim |
| A recurring date phrase (birthday, anniversary) | an important-date candidate |
| A topic repeated 3+ times | "comes up in N memories" |

Every candidate carries its supporting memory ids, a confidence, a recorded date
and a review date; `confirm` is the only path to `confirmed` and it flips `origin`
to `user`. Rejections persist. A fact whose only support is a deleted memory is
dropped.

---

## 6. What genuinely works (verified in a real browser)

- Adding a memory indexes it immediately; editing re-indexes it (fingerprint
  change, no second record); deleting removes the record, its relationships, its
  dependent facts and its graph node.
- "Discussed the TrainConnect app with Rahul on 12 December" → project, person,
  date and event, with evidence for each; no fabricated organisation or place.
- Coordinated names ("with Rahul and Priya"), trailing verbs, possessives and
  stop-word topics are handled correctly (all four are QA assertions).
- A binary file is `partial` with a note that no parser exists; a photo is
  `partial` with a note that there is no OCR; an empty record is `unsupported`
  with zero confidence; unparsed content is capped at 45 %.
- Running the pipeline twice changes nothing (records, attempts and entity counts
  are compared in QA).
- Two memories sharing a person/project are connected with evidence; a rejected
  connection stays rejected across a full rebuild; a confirmed one survives and is
  not re-labelled.
- The graph renders real nodes and edges, filters by type, zooms, explains an edge
  and opens the original memory; with no records it draws nothing.
- Keyword search finds memories by entity name, returns nothing for a word nobody
  saved, and follows an edit.
- The facts layer proposes "Working on TrainConnect" only after the project
  appears twice, and never marks its own suggestions confirmed.
- Empty states on every tab and on the graph; 0 px horizontal overflow at 360 px;
  no console errors in any run.

---

## 7. What is rule-based (and is labelled as such)

Everything in this phase. Regexes, lexicons and thresholds — no model, no
embeddings, no network:

- entity detection (cue words, suffixes, lexicons, camel-case, quoted names);
- date extraction (explicit formats only; relative dates are not resolved and
  ambiguous `05/06/2025` is skipped);
- event naming (event noun + date/project context);
- relationship scoring (the table in §3) and the Jaccard text similarity;
- fact candidates (repetition thresholds, preference phrases);
- the index (literal word matching).

The dashboard states this in words ("Rule-based v1 — deterministic patterns… no AI
model, no embeddings, no cloud calls"), every connection carries its method badge,
and `method` is a stored field on every record so a future AI path can be
distinguished without a data migration.

---

## 8. What needs a real AI model (not built, not faked)

| Capability | Why the rules cannot do it | What "done" would require |
| --- | --- | --- |
| **Summaries** | Writing a faithful summary is generation. `summary` is hard-`null` and the UI says nothing generated it | A summarisation model (on-device or user-configured provider) |
| **Semantic search** | "car insurance" should find "policy renewed for the Swift" — needs embeddings | An embedding model + vector index behind `MemoryIndexService` |
| **Coreference** | "He wants the timetable view" → *he* = Rahul; rules cannot resolve pronouns | A language model with context |
| **Relationship extraction between entities** | "Rahul manages Priya" is a fact about people; LMRU only records co-occurrence | Extraction model + schema for relations |
| **Better entity typing** | "Apple" (brand vs fruit), "Bath" (city vs noun) need context | NER model |
| **Preference understanding** | Rules catch "I prefer…", not "mornings are better for me" | Instruction-tuned model |
| **Date grounding** | "next Friday", "the 3rd" need a reference resolution step *and* a policy decision | Model + explicit UX for confirming |
| **Embedding-based graph edges** | Similar wording is bag-of-words only | Embeddings + threshold tuning, still user-confirmable |
| **Automatic summaries in the graph** | — | Same model |

Until then the honest position is the current one: no summary, no semantic claim,
no invented edges.

---

## 9. What needs native Android (not possible in this build)

| Capability | Why | Native contract |
| --- | --- | --- |
| **OCR for photos** | Browser has no text-recognition API | ML Kit Text Recognition → write `text`/`transcript` onto the memory, then the same pipeline reads it |
| **On-device transcription** | No speech-to-text in the browser build | Android SpeechRecognizer / on-device model → `memory.transcript` |
| **PDF/DOCX text extraction** | No parser is bundled | PdfRenderer / a native parser at import time |
| **Contacts / calendar / SMS enrichment** | No permissions exist in a browser | `src/services/sources/native.ts` contracts, unchanged from v0.9 |
| **Background processing** | The pipeline runs only while the app is open | WorkManager job calling the same `LocalMemoryProcessor` |
| **On-device model** | A real AI path with no cloud | NNAPI/MediaPipe/GGUF runtime behind the same interfaces |
| **Reliable long-term storage** | localStorage is per-browser and ~5 MB | Room/SQLite behind the repositories (the interfaces already exist) |

When OCR or transcription arrives, nothing in the intelligence layer changes: the
text lands on the memory, the fingerprint differs, and the pipeline processes it —
`contentKind` flips from `photo`/`audio` to a readable kind, and the note is gone.

---

## 10. Errors and incomplete work (stated plainly)

**Bugs found and fixed during this phase**

1. **Person names swallowed the next verb** — "with Rahul Discussed…" produced a
   person called "Rahul Discussed", which also split one real person into two
   entities and hid the shared-person relationship. Fixed with a verb-tail list
   and a proper name walker; coordinated names now work.
2. **Cue matching was case-sensitive** — "Met Priya…" at the start of a sentence
   found nothing because the cue list was lowercase only.
3. **Function words became topics** ("with", and later "discussed", "owns").
   Filtered.
4. **Topics were noisy** — any title word counted, so the graph filled with
   "policy", "photo", "follow". Now a topic must be repeated at least twice, and
   it takes its spelling from the title.
5. **`partial` was returned for fully-read notes** because an informational note
   (a year had to be assumed) downgraded the status. Status now describes
   *coverage*, not mood.
6. **Unparsed content could score 86 %** — a photo with a title got 48 and a
   binary file 55, both reading as more certain than they are. Unparsed kinds are
   capped at 45, unreadable records at 0.
7. **Every edge was a 1 px line** — untappable on a phone, and Playwright proved
   it ("edge intercepts pointer events"). Added 18 px invisible hit strokes.
8. **Dashboard tabs highlighted nothing** — the app's tab class is `.src-tab.on`,
   not `.active`. Fixed.
9. **The date row in memory detail collapsed** — long context text made a two-line
   row with a floating button. Now truncated with a single-line context.
10. **Merging picked the wrong entity in the test** because the merge sheet is
    sorted by mention count; the QA now selects by name — and the incident is why
    the sheet shows names and memory counts on every candidate.
11. **A stale index survived a delete outside the app** — `refreshAll()` now
    reconciles first, so a full pass is self-healing.

**Regression found in the existing suites**

`qa-tasks` failed 3 checks, all clock-dependent: the suite created a task due at
19:00 *today* and ran after that hour, so the task was overdue instead of due
today. The suite now uses a time later the same day and asserts whichever section
is truly correct. Not caused by v1.0 code — the task components were untouched —
but fixed rather than left red.

**Incomplete / deliberately out of scope**

- `same-source` relationships are defined but never emitted (§3).
- The graph layout is a fixed radial ring: readable for tens of nodes, not for
  hundreds. A force layout or clustering is a later job.
- No pagination: the entity list renders everything (fine at local scale, wrong at
  10 000 memories).
- The index is rebuilt in memory on each search; there is no persisted index and
  no incremental update. Correct, just not optimised.
- `similar-text` uses Jaccard over words ≥ 4 characters with a 0.32 threshold; it
  will miss paraphrase entirely (that is the embedding gap in §8).
- Relative dates remain unsupported by decision, not by omission.
- No bulk operations (merge all duplicates, re-process selected).
- Bundle grew to 665.81 kB with no code-splitting; the intelligence screens are
  now the largest single-phase addition and the obvious lazy-load target.
- The Ask integration only re-ranks existing results; Ask does not yet *answer*
  from entities or facts ("who is Rahul to me?").

---

## 11. Verification detail

| Suite | Result |
| --- | --- |
| `qa-intelligence.mjs` | **97/97**, 0 console errors — the ten required cases plus entity management, facts, privacy and 360 px layout |
| `qa-home.mjs` | 46/46 (one check updated from "seven quick actions" to eight, for the new entry) |
| `qa-tasks.mjs` | 64/64 (clock-dependent checks made time-independent) |
| `qa-refine / qa-functional / qa-memories / qa-ask / qa-timeline / qa-reminders / qa-voice / qa-sources` | 68 / 18 / 91 / 69 / 77 / 94 / 82 / 108, all green, 0 console errors |
| `qa-flow / qa-empty` | 0 console errors |

The ten required cases map to the suite as:

1. add & edit a memory → indexed, re-indexed on edit, no duplicate record (§1);
2. notes and supported/unsupported documents → `done` / `partial` + honest notes,
   `unsupported` + 0 confidence for an empty record;
3. entity extraction → person, project, date, event, with no invented entities,
   plus rename / merge / delete;
4. duplicate prevention → second run changes no record, no attempt, no entity;
5. relationship creation and rejection → created with evidence, rejected state
   survives a rebuild;
6. graph navigation → nodes, edges, filters, zoom, node panel, edge explanation,
   open the original memory;
7. index updates → finds by entity, empty for an unknown word, follows an edit;
8. delete and dependent cleanup → record, relationships, facts, entities and graph
   node all gone;
9. empty states → zeros and honest copy on every tab and on the graph;
10. mobile responsiveness → 0 px overflow at 360 px on both new screens, graph fits
    the phone column.

Screenshots: `node qa-shots-intelligence.mjs` → **19 files** in
`/home/user/qa/intelligence-review/` (empty dashboard / entities / queue / graph,
filled dashboard, index search, entities, connections, facts, queue, graph, entity
panel, memory panel, why-connected, memory detail, 360 px, desktop).
`node qa-intelligence.mjs` also writes 10 in-run screenshots to
`/home/user/qa/intelligence/`.
