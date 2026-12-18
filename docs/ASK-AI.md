# Ask AI — Personal Memory Assistant (v1.1)

The assistant screen: a conversational interface over a **local, rule-based
answer engine**. There is no language model, no API key, and no network call
anywhere in this path. Every sentence the assistant writes is built from a field
of a record on this device, and every factual claim is attached to the record
that supports it.

The engine is deliberately split into layers so a real model can replace one of
them later without touching the screen:

```
question
   │
   ├─ 1  QuestionUnderstandingService   what is being asked
   ├─ 2  ContextResolverService         what it is about (or: ask which)
   ├─ 3  ConversationContextService     what this conversation already knows
   ├─ 4  EvidenceRetrievalService       which local records may support an answer
   ├─ 5  AnswerComposer                 the sentences, in the chosen mode
   ├─ 6  AnswerCitationService          the evidence cards
   └─ 7  AnswerFeedbackService          feedback + single-record corrections
```

Files: `src/services/assistant/` — `questionUnderstanding.ts`,
`contextResolver.ts`, `conversationContext.ts`, `evidence.ts`, `composer.ts`,
`citations.ts`, `feedback.ts`, `suggestions.ts`, `guards.ts`, `localRecords.ts`,
`LocalAnswerEngine.ts`. Interfaces live in `src/services/interfaces.ts`.

---

## 1. Screen anatomy

```
┌ Ask AI ────────────────────────────── [back] ┐   app header
│  ◉  Ask Me Anything        [clear][new][history] │   hero
│     Your personal memory assistant.              │
│  ⓘ No AI service is connected. A local, rule-based│  honesty strip
│     retrieval engine reads the memories…          │
│  ANSWER MODE  [Quick] [Detailed] [Explore]        │  mode selector
├──────────────────────────────────────────────────┤
│  chat area (scrolls internally)                  │
│    user bubble → assistant bubble                │
│      badges: local demo · mode · follow-up · status
│      answer text                                 │
│      conflict note (when two records disagree)   │
│      clarification buttons (when it must ask)    │
│      evidence cards (title · reason · excerpt ·  │
│        category · date · capture · match label)  │
│      feedback row: helpful / not helpful / report │
├──────────────────────────────────────────────────┤
│  suggestion chips (static + from your records)    │
│  clear-context · read-aloud · composer            │
└──────────────────────────────────────────────────┘
```

---

## 2. Question understanding (layer 1, rule-based)

`understandQuestion(question, mode)` returns an inspectable structure:
`kind`, significant `tokens`, `timeWindow`, `categoryHints`, `reference`,
`isFollowUp`, `wantsDate`, `wantsPerson`, `wantsReason`, `wantsInstructions`,
`asksForConnections`, `mode`.

Kinds: `who · what · when · where · why · how · project · person · date ·
category · reminder · task · count · list · general`.

Two rules matter for honesty:

- **"why"** is only answered when a record contains an explicit reason
  (`because`, `reason`, `so that`, `explain to me`…). Otherwise the answer is
  *partial* and says the reason was never written down.
- **"how"** is only answered when a record carries instructions (`step`,
  `first`, `then`, `remember to`, `procedure`…). Otherwise it says so.

Category words ("warranty", "bill", "flight") are treated as **filters**, not as
the subject, unless the question is actually asking for a shelf. "When does my
warranty expire" must not be answered with every purchase in the library.

---

## 3. Context resolution (layer 2) — and when it refuses

Resolution order:

1. a full entity name that appears in the question (longest name wins);
2. a first name shared by several records → **ask**;
3. a back-reference ("it", "this project", "that person") → only from the
   previous *answer* in this conversation;
4. a category, when the question asks for one;
5. a capitalised word the entity table does not know → a plain text subject;
6. nothing.

Never a guess:

- if the same first name belongs to two records ("Rahul Menon" and
  "Rahul Sharma"), the assistant answers with a **clarification**, two buttons,
  and zero evidence cards;
- if "that person" could mean either of the two people the previous answer
  cited, it asks the same way;
- a person is only offered as a candidate when a record actually names them
  after a person cue ("with Rahul Menon"), so a person-shaped extraction that
  is not a name can never be offered;
- "it" resolves only from the previous answer's subject, never from older
  conversations.

---

## 4. Evidence retrieval (layer 4)

Reads, without rebuilding anything per question:

- the warm in-memory index (`MemoryIndexService.ensure()` — a signature
  comparison, not a rebuild) over titles, full text, tags, entity names, date
  labels and file names;
- structured intelligence records (entities, extracted dates);
- confirmed and suggested personal facts;
- relationships, minus any the user rejected (`user-rejected`), keeping
  `user-confirmed` or `score ≥ 50`;
- reminders and tasks (only for task/reminder questions);
- source metadata (category, how it was captured, date).

Ranking is additive and explains itself: index match reasons, +6 for a resolved
entity, +2.5 inside a requested time window, +1.5 for carrying a date, +0.6–2
for a category shelf. Deduplication is by memory id, and a **relevance floor**
(25 % of the top score) drops records that only share a category or a week — they
are not evidence for this question.

Limits: quick 3 memories / detailed 6 / explore 8 (explore also keeps up to 10
relationships).

Conflicts: two records with the same date label and different dates, or the same
extracted phrase with two ISO dates, are reported — **both**, never merged.

---

## 5. Answer composition (layer 5) — three modes

| Mode | What it does |
| --- | --- |
| **Quick** | one short paragraph: the strongest record (with a verbatim excerpt), what else exists, facts, conflicts |
| **Detailed** | every matching record as a bullet with date, category, capture source and match reason, then dates, facts, links, conflicts |
| **Explore** | the connections around the subject: people, projects, places, dates, linked records |

The selected mode is visible in the selector and on every answer bubble
("Quick mode" / "Detailed mode" / "Explore mode"). A question that asks for
connections ("show everything connected to…") switches to Explore for that
turn, and the badge shows it.

Honest phrasing, verbatim:

- nothing in the library: **"I couldn't find this information in your saved
  memories yet."** (+ a hint, and "your library is empty" when it is)
- something exists but does not answer the question: **"I couldn't find enough
  information in your saved memories to answer that confidently."** — the answer
  then says what *is* known and what is missing
- a file whose text could not be read: "Its text could not be read on this
  device, so I can't quote what is inside it — only that it is saved."
- a follow-up: "Carrying on from your last question: …"

Confirmed facts are quoted as confirmed; rule-based suggestions are labelled
"unconfirmed suggestion … still a rule-based guess". A weak similarity is never
promoted to a fact.

---

## 6. Evidence cards (layer 6)

Every answered/partial answer lists its sources. Each card shows:

- the record's own title;
- the reason it was selected — "Appears in the title: “warranty”",
  "Text contains…", "Tagged…", "Filed under…", "Mentions…", "Saved inside the
  period you asked about", "Carries a date";
- a **verbatim excerpt** of the matching part of the record (never rewritten);
- category, date (or due date / deadline), how it was captured;
- a qualitative match label (Strong / Good / Related — no fake percentage);
- badges: `Confirmed by you`, `Unconfirmed fact`, `Linked record`, `Disagrees`.

Tapping a card opens the original memory; reminders and tasks open their own
screens. Facts can be **corrected** or **dismissed** from the card, and a
relationship can be **removed** — each edits only the record the user pointed at.

---

## 7. Conversation context (layer 3)

Conversations are stored locally (`lmru.local.conversations`) with new, rename,
delete, history, continue and clear. The next question may use **only** what the
previous answered turn established: its subject, the entities its records
mention, and the memory ids it cited.

"Clear context" starts a fresh context inside the same conversation: earlier
turns stay on screen behind a divider, and are no longer handed to the engine —
so a follow-up after clearing cannot borrow an old subject.

---

## 8. Suggested questions

Two groups:

- capability questions (the fixed list, e.g. "What did I save last week?") — they
  describe what the screen can do, not what is stored;
- **record questions** (the ones marked with ✨), generated at runtime from
  records that exist: the person mentioned in the most memories, the busiest
  project, the next saved date, an open task or reminder, the fullest category.
  Each carries the reason it was suggested as a tooltip.

With no records, no record questions are generated — nothing is invented.

---

## 9. Feedback and corrections

`lmru.local.ask.feedback` stores: `helpful`, `not-helpful`, `wrong-evidence`
(with the record id), `wrong-fact`, `irrelevant-relationship`. The verdict is
shown on the answer and restored after a reload.

Corrections are scoped:

| Action | What changes |
| --- | --- |
| correct a fact | that fact's statement, status → confirmed |
| dismiss a fact | that fact's status → rejected (never used again) |
| remove a link | that relationship's method → `user-rejected` (evidence filter drops it) |

Memories are never edited by feedback.

---

## 10. Honesty rules kept in this build

- No LLM, no API key, no external call, no simulated model.
- The honesty strip states what the engine is: local, rule-based, nothing sent
  anywhere.
- Answers never claim semantic understanding, AI summaries, or knowledge of data
  that was never imported (Google activity and search history get an explicit
  refusal, not an empty answer).
- No hardcoded answers for test questions: the QA suite creates its fixtures
  through the app's own save flow.

---

## 11. Known limitations

- Matching is lexical + structured, not semantic: synonyms ("fridge" vs
  "refrigerator") only work when the records share words or tags.
- The rule-based extractor occasionally produces a person-shaped entity that is
  not a name; those are filtered out of clarification choices but may still
  appear on the Intelligence screen.
- A pronoun only resolves inside one conversation and only from the last
  answered turn.
- "why"/"how" answers are limited to what is written in the record.
- Conflicting records are shown side by side; the app never decides which is
  true.
- Answers are composed from templates over real fields — fluent, but not
  paraphrased; a real model would be needed for free-form synthesis.
