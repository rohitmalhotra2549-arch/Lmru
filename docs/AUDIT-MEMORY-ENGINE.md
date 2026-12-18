# Audit — the existing intelligence stack, before Prompt 23

**Scope**: prompts 11–22 as they actually exist in this tree. No code was changed to
produce this document. Every claim below was read out of the source, and the file
and line numbers are given so it can be checked.

The purpose is to find out what is already true, so that Prompt 23 does not build a
second copy of something that exists — and so it does not claim something that does
not.

---

## 1. Summary verdict

| Area | State | Reuse for Prompt 23? |
| --- | --- | --- |
| Ask pipeline (5 layers) | **works**, 1,709 checks green | yes, extend in place |
| Keyword search / index | **works** (deterministic, incremental) | yes, one input to hybrid |
| Entity extraction | **works**, 9 types, aliases stored | yes; add *alias suggestion*, not auto-merge |
| Relationships | **works**, incl. user-confirmed / user-rejected persistence | yes |
| Facts | **works**, suggested → confirmed | yes |
| Citations | **works**, memory / document page / audio timestamp / calendar | yes |
| Documents, OCR, audio | **works** (v1.6–v1.8) | yes, new sources for reasoning |
| Contacts, calendar | **works** (v1.9) | yes |
| Vault / sealing / rotation / lock | **works** (v2.0) | yes — the hard constraint |
| Capability registry, usage, privacy | **works** | yes, add rows |
| **Semantic search** | **does not work.** No vector exists anywhere | build the model |
| **Amount extraction** | **absent.** Nothing reads "₹1,20,000" | build it |
| **Multi-memory reasoning** | **absent.** No arithmetic over records | build it |
| **Conversation memory** | single-turn, pronouns only | upgrade |
| **User corrections** | answer-level feedback only | build correction records |
| **Per-person / per-project summaries** | **absent** | build it |
| **Embedding lifecycle** | not wired to save/delete/rotate | fix |

---

## 2. What already works

### 2.1 The Ask pipeline (prompt 12) — `src/services/assistant/`

Seven layers, each a pure-ish function, in this order:

| Layer | File | Lines | What is real about it |
| --- | --- | --- | --- |
| guards | `guards.ts` | 43 | refuses questions about data never captured (health, contacts the app cannot see) *before* any retrieval |
| understanding | `questionUnderstanding.ts` | 279 | rule classifier → 15 `QuestionKind`s, time windows, back-reference detection |
| context | `contextResolver.ts` + `conversationContext.ts` | 374 + 133 | resolves the named entity or the pronoun back-reference; asks a clarification when two subjects fit |
| evidence | `evidence.ts` | 684 | gathers memories, transcripts, document passages, facts, relationships, reminders, tasks, dates, conflicts, calendar occurrences, contacts |
| composition | `composer.ts` | 734 | writes the sentence **from fields of stored records**; three modes (quick/detailed/explore); two distinct "I don't know" lines |
| citations | `citations.ts` | 319 | builds `ChatSource[]` with support level (`fact-confirmed` / `fact-suggested` / relationship method) |
| feedback | `feedback.ts` | 91 | five feedback kinds, stored locally |

The honest-absence design is already the house style and must be preserved:
`NO_RESULTS_LINE` ≠ `NO_ANSWER_LINE`, and both are literal constants.

### 2.2 Search and index — `src/services/intelligence/searchIndex.ts`

`LocalMemoryIndexService` builds a weighted term index (title ×3, content ×1, file
name ×2, dates, tags), incrementally (`upsert`, `remove`, `ensure`), with
`vocabulary()` for suggestions. This is the keyword half of Prompt 23's hybrid rank
and it is already incremental and already tested (`qa-intelligence` 97/97).

### 2.3 Knowledge graph — `intelligence/entities.ts`, `relationships.ts`, `facts.ts`

* `detectEntities()` recognises person, organisation, brand, place, product, project,
  event, date, topic (`EntityType`, `types/index.ts:708`).
* `Entity.aliases: string[]` **exists** and is maintained by `rename()` (line 440)
  and `merge()` (line 473), and by the processor when a mention differs in spelling.
* `relationshipId(a, b, type)` is order-independent, `rebuild()` only compares pairs
  that share a hard signal (person/project/place/event/organisation/date/topic), and
  **user-rejected rows survive a rebuild** (`relationships.ts:130–146`), including
  when the underlying signal disappears. This is the "rejected relationships must not
  silently reappear" requirement — already satisfied.
* `LocalPersonalFactsService` keeps `suggested` vs `confirmed` separately and never
  upgrades itself.

### 2.4 Sources that must feed reasoning

* Documents: `documents/repo.ts` — `listRecords()`, `getContent()`, blocks with
  `page` and `blockIndex` (this is why citations can name a page).
* Audio: transcripts + `segments` with timestamps (`EvidenceTranscriptRef`).
* Contacts: `contactLinks` store, `window.__lmruPeople`.
* Calendar: `listEvents()` / `listCalendars()` are **synchronous** (a v2.0 note worth
  repeating, because `.catch()` on them breaks).

### 2.5 AI provider architecture (prompt 13) — `src/services/ai/`

* `AiProviderRegistry` with five provider kinds (chat, embeddings, summarization,
  entity, intent), `register`/`unregister`/`pick`, and an `Unconfigured*` placeholder
  for each so the stack can never be empty (§ `registry.ts:52`).
* `LocalAiCapabilitiesService` computes each capability's status from the registered
  adapter + consent + local availability → `local | provider | unavailable | disabled`.
  This is exactly Prompt 23 Phase 10's capability registry, already built.
* `LocalAiUsageService` records requests, latency, errors, fallbacks — with tokens and
  cost **absent** when a provider does not report them (`usage.ts:6–11`).
* `LocalAiPrivacyService` stores consent, `disabledCapabilities`, `externalProcessing`.
* `EvidenceGroundedOrchestrator` + `grounding.ts` exist for a future model: validate
  every claim against the evidence, `buildGroundedPrompt` for the remote path.

**Nothing in this tree is configured to make a network request.** `active()` returns
`null` today by construction.

---

## 3. What is incomplete, and precisely how

### G1 — Semantic search does not exist, and cannot run (critical for Phase 3)

`ai/embeddings.ts` is careful and correct about what it *does* have:

* `chunkText()` — deterministic sentence-boundary chunker with overlap ✔
* `chunkFingerprint()` — stable hash for skipping unchanged text ✔
* `cosineSimilarity()` — the real maths ✔
* `LocalVectorIndexService` — persistent index with `add`/`remove`/`search`/`size` ✔

But:

1. **No provider produces a vector.** `LocalEmbeddingService.available()` is false;
   `embed()` throws `unavailableError`. There is no model, local or remote.
2. **`search()` is a stub that returns `[]`** (line ~258). It never embeds the query
   and never calls `this.index.search()`. Even if a provider were registered, semantic
   search would still return nothing. This is dead code masquerading as a feature.
3. `HYBRID_PLAN` documents the intended weights with `enabled: false`.
4. No record is ever sent to `indexMemory()` — no call site exists anywhere.

### G2 — Nothing can read an amount (blocks the headline Phase 4 question)

"₹1,200", "Rs 45,000", "1.2L", "$99", "INR 12,50,000" — no extractor exists in
`intelligence/` or anywhere else. `EvidenceDocumentRef.fieldValue` exists in the type
(`types/index.ts:1200`) but nothing populates it with money. Therefore
*"How much did I spend on my last two projects?"* is currently unanswerable, and any
answer would have to be invented — which is exactly what the app refuses to do.

### G3 — No arithmetic or comparison over records (Phase 4)

`composer.ts` writes prose from single fields. There is no aggregation (sum, count by
project, min/max date), no comparison between two records, no conflict resolution
beyond rendering `EvidenceConflict`, and no "which records were used to compute this"
contract. `composeAnswer` also has no arithmetic-shaped output.

### G4 — Conversation memory is one turn deep (Phase 5)

`buildConversationState()` walks back to the newest *answered* assistant message and
keeps: `priorSubject`, `priorEntities`, `priorMemoryIds`, `priorQuestion`,
`priorKind`. Consequences:

* only the immediately preceding answer can be pointed back at — "it" two turns ago
  resolves to nothing;
* there is no topic stack, so switching subject and returning is impossible;
* nothing is cached outside the chat history, so there is nothing to clear on lock —
  but also no way to hold a resolved subject through turns that cite nothing;
* no notion of "active project" separate from "active person".

### G5 — No correction records (Phase 8)

`AnswerFeedbackKind` covers `helpful | not-helpful | wrong-evidence |
irrelevant-relationship | wrong-fact`, stored per message. What does not exist:
correcting an extracted **amount**, assigning a memory to a **project**, correcting an
event **date**, marking a memory **important** from an answer, or replaying a
correction into ranking. `rename`/`merge`/`reject` on entities and relationships do
persist a *decision*, but nothing boosts those records in future retrieval.

### G6 — No person/project/topic summaries and no invalidation (Phase 9)

`LocalSummarizationService.summarize()` summarizes a *set* of memories with
per-citation validation (`validateSummary` drops any citation whose excerpt is not
literally in its record — good). There is no summariser for an entity, no "last
updated" per summary, no invalidation when a source is deleted, and no
"summaries are weaker than sources" flag in the type.

### G7 — Embedding lifecycle is unwired (Phase 3 items 7–10, Phase 11 item 8)

`intelligence/engine.ts:53 onMemoryRemoved()` calls `processor.forget()`,
`relationships.forget()`, `facts.forgetMemory()` — and **not** `index.remove()`.
`onMemorySaved()` does not index text either. So any future vector would survive its
memory's deletion and never be refreshed on edit. This is a correctness *and* a
privacy defect waiting for the first vector to be written.

### G8 — Alias understanding is stored but never suggested (Phase 2B)

Aliases exist as data, but no code proposes a link between "Rahul", "Rahul Sharma"
and "Rahul bhai". Today they are three entities. The requirement is *suggestions with
evidence and a review step*, never an automatic merge — that is missing.

### G9 — Cross-source connections are pairwise by shared entity, not explained (Phase 2C)

`relationships.rebuild()` scores pairs sharing a hard signal and stores `evidence`
lines, which is most of the requirement. What is missing: a *narrative* connection
across three or more records that share a project ("this receipt, this appointment and
this document are about TrainConnect") and a way to reject that whole explanation.

### G10 — No "why was this retrieved" in the UI (Phase 12)

`EvidenceMemoryRef.reason` exists and `relationships` carry evidence, but Ask renders
sources as cards without the retrieval explanation. `docs/` and `qa-ask` assert the
current rendering, so this is an *addition*, not a fix.

---

## 4. What can be reused as-is (do not rebuild)

| Prompt 23 requirement | Existing implementation to reuse |
| --- | --- |
| Provider registry & capability truth table | `ai/registry.ts` (`LocalAiCapabilitiesService`) |
| Embedding *interfaces* | `interfaces.ts` — `EmbeddingProvider`, `EmbeddingService`, `VectorIndexService` |
| Chunking + fingerprints + cosine | `ai/embeddings.ts` |
| Vector persistence + model bookkeeping | `LocalVectorIndexService`, `MODEL_KEY` |
| Keyword index | `intelligence/searchIndex.ts` |
| Entity store, aliases, merge/rename | `intelligence/entities.ts`, `store.ts` |
| Relationship scoring + reject persistence | `intelligence/relationships.ts` |
| Facts (suggested/confirmed) | `intelligence/facts.ts` |
| Citation building | `assistant/citations.ts` |
| Evidence gathering | `assistant/evidence.ts` (extend its `EvidenceDeps`) |
| Usage & privacy records | `ai/usage.ts`, `ai/privacy.ts` |
| Sealed storage for any new key | `local/storage.ts` — **everything written through `write()` is sealed by the vault automatically** |
| Backup / deletion / rotation coverage | `security/backup.ts` `CATEGORIES.intelligence` already covers `intelligence.`, `embeddings`, `vectors` prefixes |

Critical consequence of the last point: **a semantic index stored under an
`embeddings.*` key is encrypted at rest, included in encrypted backup, and removed by
"delete everything" with no new security code.** Prompt 23 Phase 3's privacy
requirement and Phase 11 items 6–9 are therefore mostly a matter of *using the existing
key name prefix* and not bypassing `storage.ts`.

---

## 5. Security and data-integrity risks found

| # | Risk | Why it matters | Handling in this phase |
| --- | --- | --- | --- |
| R1 | Vectors under `ai.vectors` are sealed today only because they are written through `storage.write`; a new module writing `localStorage` directly would store **plaintext personal embeddings** | Prompt 3 privacy requirement | all new writes go through `storage.write` under `embeddings.*`; a test asserts raw localStorage contains no vector numbers |
| R2 | `onMemoryRemoved` leaves derived rows behind (G7) | deleted content would remain retrievable from an index | wire removal into save/delete/rotate |
| R3 | Derived caches (resolved subjects, query vectors, model weights) live in module scope and survive a lock | Phase 11 items 4–5 | every new cache exposes `clear()`; the vault lock calls them |
| R4 | Key rotation re-seals records; a *derived* index that stores a key id or plaintext would go stale | Phase 11 item 7 | derived data is rebuilt after rotation, never trusted across it |
| R5 | A semantic layer that silently degrades to keyword matching would be labelled "semantic" | honesty | capability registry already distinguishes `local` from `unavailable`; the semantic index reports its model id and coverage |
| R6 | Sums computed over records from different currencies/projects would be a **fabricated fact** | Phase 4 rules | the reasoner must refuse to total mixed currencies or ambiguous projects, and say why |
| R7 | An embedding provider that sends text off-device by default | Phase 10 default privacy | the local model is on-device; the remote path stays behind `canUseExternal()` + consent |

---

## 6. Decisions taken because of this audit

1. **Do not create a second search stack.** Add a semantic provider *behind* the
   existing `EmbeddingProvider` interface, so `LocalAiCapabilitiesService` flips
   `semantic-search` from `unavailable` to `local` on its own.
2. **Do not create a second question classifier.** Reasoning runs *after* existing
   understanding, on the `UnderstoodQuestion` it produces.
3. **Do not create a second citation builder.** Reasoning answers reuse
   `buildCitations()` by shaping their evidence into `AnswerEvidence`.
4. **Do not touch `security/`.** All new state goes through `storage.write` under
   covered prefixes; the only security-side change is calling clear/rebuild hooks.
5. **The model must be real or absent.** A local embedding model is built (see the
   implementation report for what it is and what it is not); if it cannot run, the
   capability must report `unavailable` and keyword search must keep working.

---

## 7. Files this phase will touch

**New** (planned): `src/services/memory/{normalize,amounts,semantic,hybrid,reasoning,corrections,summaries,thread,index}.ts`,
`src/screens/MemoryEngine.tsx` (diagnostics/coverage, not a new tab),
new QA suites `qa-semantic.mjs`, `qa-reasoning.mjs`, `qa-memory-engine.mjs`.

**Modified** (planned): `ai/embeddings.ts` (real `search()`, provider wiring),
`ai/index.ts`, `ai/registry.ts` (capability rows), `assistant/LocalAnswerEngine.ts`
(reasoning + thread), `assistant/composer.ts` (reasoning rendering), `assistant/evidence.ts`
(extend deps), `intelligence/engine.ts` (embedding lifecycle), `security/vault.ts`
(clear derived caches on lock — one call, no architecture change), `Ask.tsx`, and the docs.
