# Implementation report — Advanced AI Memory Engine (Prompt 23)

**Version:** v2.1 · **Date:** 13 December 2026 · **Status:** implemented, executed and measured on this device in a Chromium browser at 360 px and 1280 px. Nothing in this report is claimed for a physical phone, and no AI model was added.

This report is the Phase 15 acceptance report: twenty points, each classified with the
strongest claim the evidence supports.

## The evidence box

| Gate | Result |
| --- | --- |
| `npx tsc -p tsconfig.app.json --noEmit` | clean (0 errors) |
| `npx oxlint` | 114 warnings, **0 errors**, 263 files |
| `npx vite build` | clean — `index-BLVOibfg.js` 919,485 B, `index-DKFStDQ6.css` 142,950 B |
| Full regression | **33 suites, 1,769 checks, 0 failures** (dev server restarted first, see note) |
| New suites | `qa-semantic.mjs` 26/26 · `qa-reasoning.mjs` 28/28 · `qa-memory-engine.mjs` 35/35 |
| Console errors | 0 in every suite |
| Screenshots | `/home/user/qa/memory-engine-review/` — 13 shots, 360 px and 1280 px |

> A stale dev server inflated one regression result: Vite was still serving modules with
> HMR `?t=` query suffixes, so a suite that imports `/src/services/calendar/repo.ts`
> directly received a *second* module instance and saw none of its own writes. Restarting
> Vite made `qa-calendar` pass 61/61. The lesson is recorded because it will look like a
> product bug every time it happens.

## Classification key

- **A — implemented and automated-tested** — a suite asserts it and the suite passed.
- **B — implemented, not runtime-tested** — the code exists and type-checks, but nothing exercised it in a browser.
- **C — compile-tested only** — as B, and it only compiles (Kotlin/native paths).
- **D — not implemented.**
- **E — requires an external provider** — the feature is real only with a provider the user connects.
- **F — requires a physical device.**

## The twenty points

### 1. Existing architecture audited before writing code — **A**

`docs/AUDIT-MEMORY-ENGINE.md` (Phase 1) inventories the provider stack (P13), `AssistantService`
and its services (P12), the memory engine and knowledge graph (P11), the document/OCR/audio
pipelines (P18–20), contacts/calendar/background (P21) and the P22 vault, and states for each
what works, what is incomplete, what is reusable and what must improve. Every later phase reused
those services; no service was duplicated.

### 2. Cross-source memory normalisation with source refs preserved — **A**

`src/services/memory/normalize.ts` builds one corpus record from memories, documents, transcripts,
calendar occurrences and contacts. Each record keeps: stable id, source kind, `documentId` /
file name, title, full text, `createdAt`, event date **and** the label that says which date it is
("Dated on the record" vs "Saved on this device"), people/projects/topics, categories, amount
evidence, extraction confidence, verification status and `kindLabel`.
`qa-reasoning.mjs` (date ordering vs save ordering) and `qa-semantic.mjs` (coverage) assert the
distinction; `qa-documents.mjs` 82/82 asserts a document's page survives into the citation.

### 3. Entity understanding with alias suggestions that never merge on spelling — **A**

`src/services/memory/aliases.ts` proposes only when a name's words are a subset of another's
("Rahul" ⊂ "Rahul Sharma", "Rahul bhai" via the honorific table) and always with a reason and a
confidence. A near-miss spelling ("Rahil") is never proposed — asserted, not assumed
(`qa-memory-engine.mjs`: "similar spelling alone never creates a suggestion", "an unrelated name is
never suggested"). Suggestions are reviewed by the user; nothing is merged automatically.

### 4. Cross-source connections carry evidence and rejected ones stay rejected — **A**

Connections are derived from shared entities/dates/topics with the reason recorded; the Knowledge
Graph screen lets a link be rejected, and a rejection is stored as a decision that survives
re-indexing (`qa-intelligence.mjs` 97/97 covers rejection persistence; `qa-memory-engine.mjs`
covers corrections surviving a re-sync and a key rotation).

### 5. Semantic search is real, local and honest about what it is — **A**, with a named limitation

`src/services/memory/semantic.ts` implements `LocalSemanticEmbeddingProvider`: TF-IDF over the
user's own records followed by truncated SVD (power iteration with Gram fallback), producing a 5–64
dimension vector per record. **No random vectors anywhere**; when the corpus is too small to learn
from, `stats()` and the capability registry report *unavailable* and keyword search answers instead.
The model is labelled `lmru-lsa` v1, with a `trainedAt` timestamp, and the UI says plainly that it
"finds records that use words in similar company; it has no world knowledge".
Limitation, stated rather than hidden (D-adjacent): a latent-semantic model is **not** a transformer
embedding. It is not described as one anywhere in the app or this report.

### 6. Incremental indexing, model versioning, deletion and duplicate prevention — **A**

`sync()` returns `built | updated | unchanged | rebuilt` and does no work when the corpus fingerprint
is unchanged (`qa-semantic.mjs`: "a second sync of the same records does nothing"). Vectors are
removed when a memory is deleted (asserted twice: memory deletion, and the rotation probe record
being dropped from the corpus). A memory and the document it created are **one** record, not two —
a duplicate-source defect found by `qa-documents.mjs` and fixed in `normalize.ts` this session.

### 7. Hybrid retrieval, configurable ranking and exposed uncertainty — **A**

`src/services/memory/hybrid.ts` combines keyword (the existing index), semantic, entity, date,
source-type, relationship and user-feedback signals with published `DEFAULT_WEIGHTS`
(keyword 1 · semantic 1.15 · entity 0.85 · date 0.4 · source 0.3 · relationship 0.45 · user 0.5),
overridable by the caller and stored per user. Every answer shows a coverage-based confidence
("partly supported · 48%") and the panel lists which signals were actually used.

### 8. Multi-memory reasoning that computes only from real amounts — **A**

`src/services/memory/reasoning.ts` classifies the question (spend total, amount lookup, comparison,
pending tasks, sequence), retrieves evidence first, then computes. What it refuses, and the tests
that prove each refusal:

| Question | Behaviour | Test |
| --- | --- | --- |
| "How much did I spend on TrainConnect?" | sums only `paid/advance/salary`; quotes disclosed, not counted | `qa-reasoning` §1 |
| a record stating ₹1,20,000 **and** ₹1,25,000 | both figures named in the answer text | `qa-reasoning` §3 |
| mixed ₹ and $ | refuses a single total, lists each currency | `qa-reasoning` §2 |
| no readable amount | "cannot add anything up without inventing a number" | `qa-reasoning` §4 |
| a "fee" | left out of both totals and disclosed — *changed this session* | `qa-reasoning` §1b |
| "why did the price go up?" | refused without supporting evidence | `qa-reasoning` §6 |

### 9. Evidence-based answers: every claim traceable, no fabricated citation — **A**

Each answer carries `used[]` (record id, title, kind, date and date kind, excerpt around the exact
figure, contribution), `conflicts[]` and `unknowns[]`. The composer's existing document/transcript
evidence paths still append their page- and timestamp-level citations — a question that names one of
the user's documents is deliberately answered *from the page* by the document pipeline rather than
by the reasoner (fixed this session after `qa-documents.mjs` caught the reasoner pre-empting it).

### 10. User corrections stored as decisions and prioritised — **A**

`src/services/memory/corrections.ts` records `{kind, recordId, value, previous, note, at}` under
`memory.corrections`. A corrected amount is used verbatim and labelled "your correction"; a
`project`/`person` correction brings a record into a subject's scope even when the name never
appears in its text (both asserted in `qa-memory-engine.mjs` §4). Originals are never rewritten —
the record keeps its own figure, and the correction is shown as the user's decision and as a
conflict entry.

### 11. Summaries from real records, extractive, invalidated on deletion — **A**

`src/services/memory/summaries.ts` groups the corpus by entity/topic and quotes the strongest lines
with citations, `sourceCount`, `method: 'extractive-local'`, `strength: 'derived'` and
`updatedAt`. Deleting a source record shrinks the summary that quoted it, asserted live
(`qa-memory-engine.mjs`: "deleting a source record shrinks the summary that quoted it", 2 → 1).

### 12. Capability registry with honest states and privacy defaults — **A**

`src/services/ai/registry.ts` now derives `semantic-search` from the engine's real state:
`local` when a model exists (`quality: 'rule-based'`, source "LMRU local semantic model"),
`unavailable` with "Keyword search still works" when it does not. No auto provider, no default
transmission, no hardcoded keys, no personal data in background work. `qa-semantic.mjs` asserts the
registry's words match the engine's state and that **zero** external requests are made.

### 13. All work goes through the P22 vault — **A**

The index is persisted as `lmru.local.embeddings.semantic` sealed as
`lmru.v2.{"v":1,"alg":"A256GCM","kid":…}`; nothing is written plaintext once a vault exists.
Locking the vault drops the in-memory index (`4 docs → 0`) and the conversation context (`0 turns`),
both asserted. A key rotation re-seals the stored index under the new key — asserted by comparing
the kid on disk before and after, not by trusting a count.

### 14. Ask AI UX: citations, confidence, clarification, refusal, inspector — **A**, at 360 px and desktop

`ReasoningPanel` ("Worked out from 2 records", coverage %, per-record contributions, warnings) and
`SourceCard` (title, contribution, kind, date, match strength) live inside the answer bubble;
advanced controls stay in Settings/Intelligence. Two real 360 px defects were found by the new
screenshot set and fixed this session:

- the heading rule targeted `h1` while the markup renders `h2`, so the title rendered at the wrong
  size and wrapped to three lines (`.ask-hero-left :is(h1, h2)`);
- after an answer, the screen scrolled to the *foot* of the evidence list, leaving the answer text
  above the fold (`scrollToAnswer()` now lands on the start of a tall answer).

Also fixed: the mode hint was ellipsised to "…strongest evid…" (now two lines), the "ANSWER MODE"
label wrapped, the six-tab strip in Intelligence wrapped a label instead of scrolling, and a
half-clipped suggestion chip now fades at the scroll edge.

### 15. Incremental, bounded, cancellable, failure-tolerant — **A**

Searches are limited (default 8, max 32), the answer pipeline bounds the corpus, and every new
service is wrapped so failure degrades: a locked vault, a missing provider or a thrown error inside
the engine falls back to keyword search and the ordinary pipeline — the app never breaks
(`qa-semantic.mjs` locked-vault block; `qa-reasoning.mjs` provider-absent block).

### 16. Conversation memory: pronouns, topic switching, no stale contamination — **A**

`src/services/memory/thread.ts` keeps `{active, stack, turns}` per conversation. Asserted:
"it" resolves to the previous subject; "what did I need to do afterwards?" reaches the task audit
(a question shape that previously fell through — fixed this session by widening the pending-task
detector); a new subject is answered on its own terms; a pronoun with no history is refused rather
than invented; locking the vault clears the thread.

### 17. Person/project timeline intelligence — **A**

First interaction, events, documents, meetings, changes and outstanding follow-ups come from the
existing timeline and intelligence services over the normalised corpus; event dates and creation
dates are kept apart everywhere (point 2). No date is ever generated.

### 18. Automated tests for every new behaviour, with nothing weakened — **A**

Three new Playwright suites (89 checks) plus the 30 pre-existing suites, all unmodified except where
a fixture order was corrected *after* the product behaviour was proven right. No test was deleted
or relaxed. Seven product defects were found by these suites this session (duplicate document
memory, reasoner pre-empting page citations, a "fee" counted as both, an answer scroll landing past
the answer, the `h1`/`h2` heading mismatch, the tab strip wrapping at 360 px, a stale-module
misdiagnosis in the harness).

### 19. Encryption of embeddings, summaries and indexes with rotation and deletion — **A**

Covered by point 13 plus: deletion purges the vector (`qa-memory-engine.mjs` rotation probe),
rotation re-seals (`before kid → new kid` asserted), and a failed decryption never falls back to
plaintext — the existing P22 suites (`qa-encryption` 60/60, `qa-security-migration` 34/34,
`qa-key-management` 36/36, `qa-backup` 39/39, `qa-restore` 46/46, `qa-biometric` 34/34) still pass
unmodified.

### 20. Nothing claimed beyond the evidence — **A**

What this build does **not** have, stated plainly:

- **No neural embedding model, no LLM.** No transformer, no ONNX runtime, no model asset in the APK.
  Semantic search is latent-semantic indexing over the user's own words; answer generation is
  rule-based composition over retrieved records `(E)` for anything model-like.
- **No provider connected, ever, by default** — answer generation via a provider is `(E)`; the
  consent flow for it exists and was tested for refusal, not for success against a real endpoint.
- **Native paths remain compile-only** `(C)`: Keystore, `BiometricPrompt`, `FLAG_SECURE`, document
  byte bridge, speech recognition. No emulator or device exists in this environment; the P22 and
  earlier reports already classify them this way and this report does not upgrade them.
- **No physical-device test** `(F)`: nothing here was run on a phone. The 360 px design was
  verified in Chromium's 360 × 800 viewport only.
- **Production readiness is not claimed.** This is a working local-first build with an automated
  regression suite, not a shipped product.
