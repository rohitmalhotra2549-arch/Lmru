# Phase 1 audit — gallery discovery & visual memory (P26)

**Contract:** #26 · **Audited:** 15 December 2026 · **Code state:** v2.2 + P25 + P26 phases 1–2 (APK `artifacts/lmru-2.3.0-dev.apk`, 45,108,204 B,
SHA-256 `bcf79167…2fe7bd2`, versionCode 4) ·
**Phase:** 1 of 17 (audit) + 2 of 17 (access ladder). Gallery scanning does not exist yet — see §7 for the order.

This document answers one question before anything is built: *what does this codebase already do, what
does it only claim, and what genuinely does not exist?* Every claim below has a `file:line` behind it.

---

## 0. Summary in six lines

1. **Media access today is picker-only.** `MediaBridge.kt` opens the Android photo picker and returns the
   items the user tapped — at most 10 per round. There is **no MediaStore query, no gallery enumeration,
   no background media discovery** anywhere in the app.
2. **OCR is real, bundled, on-device, and already used by the document pipeline** — ML Kit Latin model in
   the APK, `OcrBridge.recognizeImage` / `recognizePdfPages`, caps of 12 MB and 40 pages. Nothing is
   uploaded. It does **not** return a confidence score, so any stored confidence must be `null`.
3. **There is no visual understanding of any kind.** No image embeddings, no scene/object classifier, no
   vision model, no `transformers.js`. The only "semantic" machinery is LSA over *text*.
4. **Storage is already sealed by the vault.** `local/storage.ts:46` and `documents/idb.ts:47` encrypt
   through `security/vault.ts`; a gallery index can reuse that seam instead of inventing a second one.
5. **The Ask pipeline is real** (`assistant/LocalAnswerEngine.ts`, 5 services, citations, evidence) and
   already folds `documents/repo.searchableRecords()` into its corpus at line 476. The "Local keyword
   demo" sentence on the Home card is **a different, legacy path** (`local/LocalSearchService.ts:5`,
   hard-coded `isDemo: true`), not the Ask screen.
6. **The demo data the phone screenshots showed is opt-in sample data** loaded from
   `local/seed.ts` (28 records: 16 memories including refrigerator warranty, electricity bill, laptop receipt, train PNR,
   voice note, balcony clip, plant screenshot…). It is flagged `isDemo`, but it lives in the **same
   storage key as real records** and is counted on Home. That fails P26's Phase 12 rule 3.

---

## 1. Method

Read in full or in relevant part (line counts from `wc -l`):

| area | files |
| --- | --- |
| Native bridge | `LmruNativePlugin.kt` (1,201 lines, 73 `@PluginMethod`s), all 20 files in `bridges/` (4,367 lines), `receivers/` (226), `work/` (362) |
| Permissions | `PermissionBridge.kt` (spec table), `AndroidManifest.xml`, `src/services/native/permissions.ts`, `types.ts` |
| Media | `MediaBridge.kt` (83 lines), `src/services/native/media.ts`, `UriSupport.kt`, `DocumentBytesBridge.kt` |
| OCR | `OcrBridge.kt` (317 lines), `src/services/native/ocr.ts` |
| Documents | `documents/{understand,classify,fields,process,queue,repo,store,idb,detect,hash,zip}.ts` (~3,000 lines), `extract/{pdf,docx,text,media}.ts` |
| Memory & retrieval | `memory/{semantic,hybrid,amounts,reasoning}.ts`, `intelligence/*` (11 files, 2,400 lines), `assistant/*` (11 files), `search/global.ts` |
| Storage & security | `security/{vault,crypto,keyring,migrate,backup}.ts`, `local/storage.ts`, `data/*` |
| Product surfaces | `screens/{Home,Ask,Memories,Settings,Onboarding,DeviceVerify}.tsx`, `components/home/AskCard.tsx`, `local/LocalSearchService.ts`, `local/LocalDemoDataService.ts`, `local/seed.ts` |
| Verification | `docs/DEVICE-VERIFICATION-STATUS.md` (A=0, B=0, C=10, D=8, E=40), `src/services/deviceVerify/catalog.ts` (58 tests) |

Greps used for negative evidence (i.e. *proving absence*): `MediaStore`, `ContentResolver.query`,
`gallery`, `thumbnail`, `EXIF/ExifInterface`, `READ_MEDIA_VISUAL_USER_SELECTED`, `ACTION_PICK_IMAGES`,
`embedding`, `clip`, `tflite`, `vision`.

---

## 2. Capability matrix

Verdict key — **REAL**: implemented and exercised by the app · **PICKER**: only what the user hands over ·
**COMPILE**: code exists, never executed on hardware · **MISSING**: does not exist.

| # | Capability P26 needs | What exists today | Evidence | Verdict |
| --- | --- | --- | --- | --- |
| 1 | Capacitor config | 1 plugin (`@capacitor/app`), production config, no `server.url` | `capacitor.config.json`; verified inside APK | REAL |
| 2 | Manifest / SDK | 9 declared permissions, minSdk 23, target/compile 35, 3 receivers `exported=false`, `allowBackup=false` | `AndroidManifest.xml`, `aapt2 dump badging` | REAL |
| 3 | Media access | photo picker (13+) / `ACTION_GET_CONTENT` (≤12), max 10 items, persisted read grants | `MediaBridge.kt:33-56`, `MAX_PICKS = 10` at `:81` | PICKER |
| 4 | Gallery enumeration | nothing — no `MediaStore.Images` query exists | grep: `ContentResolver.query` appears only inside `UriSupport.metadata` for a single URI | **MISSING** |
| 5 | EXIF / capture date | `UriSupport.metadata` reads size, mime, name, and a date where the provider exposes it | `UriSupport.kt` | PICKER-only |
| 6 | Permission ladder | `state()` read-only + request on explicit tap; `unsupported` below minSdk; permanent-denial flag | `PermissionBridge.kt:36-100`, `native/permissions.ts:27-40` | REAL (7 aliases) |
| 7 | Partial photo access (API 34) | constant only — `PERMISSION_MIN_SDK.READ_MEDIA_VISUAL_USER_SELECTED = 34`; **not** in the Kotlin spec table | `permissions.ts:36` vs `PermissionBridge.kt:36-44` | **MISSING** |
| 8 | ML Kit OCR | bundled Latin model, on-device, image + PDF-pages, caps 12 MB/40 pages, blocks with bounding boxes | `OcrBridge.kt:52,77,116`, `native/ocr.ts` | REAL (verified D only) |
| 9 | OCR confidence | ML Kit `Text` gives none; nothing invents one | `OcrBridge.kt:273` `blocksJson()` | correct by omission |
| 10 | PDF rendering for OCR | `PdfRenderer`, exactly the requested pages | `OcrBridge.kt:116` | REAL |
| 11 | Document understanding | `understandFile()` → `Extraction` (blocks, pages, ocr summary), `classifyDocument()` (categories + sensitive cues), `fields.ts` (dates, amounts, refs) | `documents/understand.ts:162`, `classify.ts:172`, `fields.ts` | REAL |
| 12 | Document dedupe | SHA-256 content hash, `findByHash`, `upsertDocument` | `documents/store.ts:91,107`; `documents/hash.ts` | REAL |
| 13 | Encrypted storage | sealed JSON via vault for both `local/storage.ts` and `documents/idb.ts`; per-kind AAD | `local/storage.ts:46`, `documents/idb.ts:47`, `security/vault.ts:207` | REAL |
| 14 | Vault gating | `vaultState()/vaultStatus()`, `bootVault()`, `onVaultChange()`, lock clears keys | `security/vault.ts:227,231,328,211` | REAL |
| 15 | Memory engine | memories + derived `intelligence/*` (entities, dates, facts, relationships, searchIndex) | `intelligence/store.ts`, `processor.ts` | REAL |
| 16 | LSA semantic search | `LocalSemanticModel` — TF-IDF-ish LSA over text, cosine, fingerprint | `memory/semantic.ts:489,741,188,455` | REAL (text only) |
| 17 | Answer pipeline | QuestionUnderstanding → ContextResolver → Evidence → Composer → Citations; documents already in corpus | `assistant/*.ts`, `LocalAnswerEngine.ts:49,476` | REAL |
| 18 | Unified search | literal match across memories/people/projects/documents/events/reminders/tasks | `search/global.ts` | REAL |
| 19 | Background work | 3 unique one-shot WorkManager jobs, boot receiver for 4 actions, inexact alarms | `work/LmruWorker.kt`, `WorkBridge.kt`, `receivers/` | REAL (D only) |
| 20 | Image display in WebView | `Memory.imageUrl` is a data URI today; no content-URI path used | `types/index.ts:61` | **MISSING** for gallery |
| 21 | Visual classification / embeddings | none | grep `embedding`, `tflite`, `vision`: no app-level model (only bundled ML Kit OCR assets) | **MISSING** |
| 22 | Device verification | 58-test catalogue + runner + report screen | `deviceVerify/catalog.ts`, `screens/DeviceVerify.tsx` | REAL |

---

## 3. Findings

### 3.1 Media access is a picker, and that is deliberate

`MediaBridge.kt` is 83 lines and its doc comment states the design: *"Nothing here lists a gallery, opens a
MediaStore cursor over the whole device or reads a thumbnail the user did not choose."* On API 33+ it uses
`MediaStore.ACTION_PICK_IMAGES` (system picker, no permission); below that `ACTION_GET_CONTENT` with
`CATEGORY_OPENABLE`. Grants are persisted (`UriSupport.persistRead`), so a picked URI survives a restart.

**Consequence for P26:** Phase 3 ("query permitted media using Android MediaStore") is genuinely new
native code. `READ_MEDIA_IMAGES` is already in the manifest and already in the permission table
(`PermissionBridge.kt:36` alias `mediaImages`), but **nothing ever queries** with it. The permission
exists and is unused — which means a reviewer can currently see a permission the app has never needed.
P26 is what finally justifies it, and it must be requested *before* the first query, not at launch.

### 3.2 The permission layer is the right shape, with two holes

Good: `state()` never prompts; unknown permissions and below-minSdk both report `unsupported` (not
`granted`, not `denied`); permanent denial is distinguished; TS has `FEATURE_PERMISSIONS` so a feature can
only ask for its own permissions.

Holes for P26:
- **Partial access is represented but unimplemented.** `PERMISSION_MIN_SDK`
  (`native/permissions.ts:36`) knows `READ_MEDIA_VISUAL_USER_SELECTED` (API 34) but
  `PermissionBridge.kt:36-44` has no spec for it, so `state('READ_MEDIA_VISUAL_USER_SELECTED')` returns
  `unsupported` on a phone that actually has it. P26 needs a real ladder:
  `full | partial | denied | permanently-denied | unavailable`.
- **No settings-return detection.** There is no lifecycle hook that re-reads permission state when the
  user comes back from Android Settings, so "granted while the app was backgrounded" is unobserved today.

### 3.3 OCR is real — and the honest limits are already written down

`OcrBridge` bundles the Latin ML Kit model inside the APK (11 MB per ABI — the single largest library in
the build), renders PDF pages with `PdfRenderer`, downsamples with `sampleSize(width, height, max)`, and
returns blocks with bounding boxes. It refuses >12 MB and >40 pages with a reason instead of failing deep
inside. `ocr.ts` reports `bundled: true`, `onDeviceOnly: true`, and in a browser `available: false` with a
reason — no pretence.

**Two consequences P26 must respect:**
- **ML Kit does not return per-word confidence.** `blocksJson()` carries text, box and language only. The
  prompt requires "null or an explicitly labelled unavailable value" — the datamodel must have a
  `confidence: number | null` field that stays `null`, never a fabricated number.
- **Latin script only.** A Devanagari or Arabic receipt produces garbage or nothing; that must be surfaced
  as "unsupported script" rather than as empty text meaning "no text in this image".

### 3.4 The document pipeline is the closest thing to what Phase 4/5 wants

`understandFile()` already produces `Extraction { blocks, pages, ocr }`, `classifyDocument()` already maps
text → category with a sensitivity flag, and `fields.ts` already pulls dates, amounts and reference
numbers. `store.ts` dedupes by **content hash**, not filename.

**Reuse rather than duplicate:** a gallery image that survives OCR should be handed to the *same*
`classifyDocument()` and `fields.ts` functions, with `source: 'gallery'` carried alongside. What must not
happen is a second, parallel field extractor with different rules — two extractors would eventually
disagree about the same bill.

What is genuinely new for images: pixel-level capture date and screenshot detection (metadata, not text),
and a category set that includes *receipt*, *ticket*, *id-document* and *screenshot* as first-class values.

### 3.5 Storage is already sealed — the gallery index can reuse it

`local/storage.ts:46` imports `sealJsonFor`, `openSealed`, `vaultCanSeal`, `vaultState` and seals every
value on write. `documents/idb.ts:47` does the same for the IndexedDB document store. `vault.ts:207`
derives an AAD per record kind (`aadFor('memory', id)`), so a sealed gallery row cannot be moved to another
kind.

**Decision:** the gallery index is a **derived store** keyed by media id, written through
`local/storage.ts` (so it is sealed, and so it is wiped with the vault) — modelled on
`intelligence/store.ts`, which is explicitly *not* a second memory store and can be rebuilt. The original
JPEG **never leaves the gallery**; only a content URI, a fingerprint, OCR text, and extracted fields are
stored.

### 3.6 Retrieval is real, and already reaches documents

`LocalAnswerEngine.ts:476` builds the corpus with
`syncMemoryCorpus({ memories, documents: searchableRecords() })` — so any text that arrives in
`searchableRecords()` becomes answerable, with citations. That is the seam for gallery OCR text.

`memory/semantic.ts` is a local LSA model over *text* (`buildModel`, `foldIn`, `cosine`, 789 lines). It is
not an image model and must never be described as one.

### 3.7 Background work exists but no media job does

Three unique WorkManager jobs exist (`work/LmruWorker.kt`, 362 lines across `work/`), all one-shot, none
periodic; `BootReceiver` handles 4 actions including `TIMEZONE_CHANGED`. Adding a gallery scan means a new
unique-work name with explicit constraints (battery-not-low, vault unlocked prerequisite, permission
still granted), not a periodic poll. **Android gives no media-change broadcast that is reliable for this**;
`ContentObserver` on `MediaStore` works while the process lives, and nothing beyond that can be promised.

### 3.8 Device verification will need gallery rows

The harness has 58 tests in 8 phases. P26 adds a `gallery` phase; the tests must be the honest ones:
permission dialog, partial access, OCR actually running on the device, an answer citing a real photo, and
"nothing was uploaded".

### 3.9 Phase 12 pre-audit: the three things the phone screenshots showed

**(a) Sample data.** `local/seed.ts` holds 28 records (16 memories, 5 reminders, 4 tasks, 3 notifications) — among them *"Refrigerator warranty"*,
*"Electricity bill — payment details"*, *"Laptop purchase receipt"*, *"Train ticket PNR"*,
*"Voice note: call from the plumber"*, *"Balcony renovation clip"*, *"Screenshot: plant watering
schedule"*. That is exactly what the screenshots showed. It is loaded **only** by an explicit tap
(`Home.tsx:296`, `Memories.tsx:237`, `Settings.tsx:100-124`) — it is not seeded at onboarding. But:
- it is written into the **same** `memories` / `reminders` / `tasks` / `notifications` keys as real
  records, distinguished only by `isDemo`;
- Home's counts include it, so "12 memories" reads as the user's library;
- nothing stops a tester from adding real records next to it.

Phase 12 requires: demo out of the production path, into an explicitly labelled developer/test mode, with
counts excluded and a safe removal path that cannot touch real records.

**(b) The "Local keyword demo — not AI retrieval yet" line.** It comes from
`components/home/AskCard.tsx:55` and `:90`, which call `services.search` →
`local/LocalSearchService.ts`, whose header says *"ALWAYS returns `isDemo: true`"*. The real pipeline is
`services.assistant.ask()` and is used by `screens/Ask.tsx:223`. So the Home card is a legacy stub that
was never rewired — **the fix is to route the Home card to the real assistant**, not to delete the label.

**(c) "Voice input isn't connected in this build."** The exact string in the tree is
`Auth.tsx:120` **"Google sign-in is not connected in this build."** and
`Onboarding.tsx:43` **"AI retrieval is not connected in this build…"**. The voice copy on the phone
therefore comes from a surface that is *stale relative to the code* — either an older APK or a
capability probe returning `available: false`. `AudioCaptureBridge`/`SpeechBridge` exist, and the
Voice screen's permission flow (`RECORD_AUDIO` via `permissionBridge`) is wired; what is not bundled is
the **Vosk speech model** (audit A7), so transcription on a device today can only report "model not
installed". Phase 12's voice requirement is therefore partly a *copy* fix (say the true reason) and partly
a *capability* gap (model not shipped) — and it must not be papered over with a fake "connected" state.

---

## 4. Gap analysis against the 17 phases

| phase | verdict before P26 | what is missing |
| --- | --- | --- |
| 1 audit | this document | — |
| 2 permission architecture | infra exists, ladder incomplete | partial-access spec, settings-return re-check, per-version copy, "continue without gallery" path |
| 3 discovery engine | absent | MediaStore paging, stable ids/URIs, metadata, queue, incremental cursor, dedupe by fingerprint, deletion detection |
| 4 image understanding | OCR only | metadata capture, screenshot detection, category set, confidence=null discipline, no visual description |
| 5 document/receipt intelligence | strong for uploaded files | mapping OCR blocks of a *photo* into the same extractors + review-state for ambiguous fields |
| 6 general photo memory | absent | a provider-independent visual interface + honest "unavailable" state; metadata/OCR search must work regardless |
| 7 encrypted indexing | seam exists | gallery record shape, sealed store, vault-lock gating, buffer clearing |
| 8 memory engine integration | real engine | gallery→memory mapping without duplicates; evidence-only relationships |
| 9 Ask integration | real pipeline | gallery text into `searchableRecords`, citations that open the original photo, OCR-only disclosure |
| 10 new-photo discovery | work infra exists | gallery job + triggers (launch/resume/manual), constraints, honest scheduling copy |
| 11 control centre | absent | screen + real counts + pause/revoke/delete |
| 12 demo/Ask/voice | partly wrong | demo isolation + migration, Home card → real assistant, voice copy + capability truth |
| 13 privacy/control | strong elsewhere | gallery-specific explanation, revoke semantics, "delete index ≠ delete photo" |
| 14 visual design | design system exists | Home discovery card + management screen at 360 px |
| 15 testing | 43 suites | new gallery/permission/OCR/memory/ask/privacy/UI suites |
| 16 device verification | harness exists | gallery phase tests + fresh APK + checklist |
| 17 acceptance report | — | written after 16 |

---

## 5. Architecture decisions taken now (so implementation cannot drift)

**D1 — Discovery source is `MediaStore.Images` through `ContentResolver.query`, paged.**
Columns: `_ID`, `DISPLAY_NAME`, `MIME_TYPE`, `WIDTH`, `HEIGHT`, `SIZE`, `DATE_ADDED`, `DATE_MODIFIED`,
`DATE_TAKEN` (nullable), `RELATIVE_PATH` / `BUCKET_DISPLAY_NAME`, `DATA` never read. Selection is
`MIME_TYPE IN ('image/*')`-style; ordering by `DATE_ADDED DESC, _ID DESC`; page size 50; one page in
memory at a time. **No `MANAGE_EXTERNAL_STORAGE`, ever.**

**D2 — Permission ladder is explicit and version-aware.**
`full` (READ_MEDIA_IMAGES granted, API 33+) · `partial` (API 34+, "Select photos") · `picker` (no grant,
or Android ≤32) · `denied` · `permanently-denied` · `unavailable` (browser/iOS). The UI offers **Option A
(selected photos, always available via the system picker)** and **Option B (whole gallery, API 33+ only)**
and explains each.

**Correction made while implementing D2:** an earlier draft of this audit described a `legacy` branch for
Android 12 and below that reads media with the storage permission "the OS grants". That is not true of
this codebase — reading other apps' photos on API ≤32 requires `READ_EXTERNAL_STORAGE`, which the manifest
deliberately omits and `scripts/verify-native-contract.mjs` fails the build if it appears. So on API ≤32
the honest answer is **picker only**, and the ladder returns `picker` with that explanation instead of
offering a request that could never succeed.

**D3 — A fingerprint, not a filename.** SHA-256 over the decoded bytes (bounded sample for huge files), so
a renamed or re-saved image is still recognised. Filenames are display data only.

**D4 — The index is a derived, sealed store; originals never move.**
`gallery.index` keyed by `mediaId`, written through `local/storage.ts` (vault-sealed). Deleting an index
entry deletes nothing in the gallery; uninstalling LMRU deletes nothing in the gallery. This is stated in
the UI, not just the docs.

**D5 — No image content in the index.** Thumbnails for display are produced on demand from the content URI
via Capacitor's content-URI bridge (`convertFileSrc` → `/_capacitor_content_/`), and OCR works on a
downscaled bitmap in native code that is recycled immediately. No permanent copies, no base64 in storage.

**D6 — OCR text is evidence, and it is labelled as OCR text.**
Every extracted string keeps its block box, page/image index, and `confidence: null`. Answers that rest on
it say "from the text recognised in this photo", and an image whose OCR produced nothing is indexed as
*no text*, not as *empty document*.

**D7 — Classification is rule-based and admits ignorance.**
Category comes from OCR text cues + provider signals (path/album name for screenshots, aspect ratio, EXIF
presence) via the existing `classifyDocument()` extended with image categories. No match ⇒ `unknown`.
There is **no model that can say "this is a photo of a blue car"**, and the UI must not imply one.

**D8 — Visual search is an interface with an honest null implementation.**
`VisualProvider { available: false, reason }` today. Metadata + OCR search works regardless. No model is
downloaded automatically; any future model requires an explicit user action and is out of scope for P26.

**D9 — Retrieval integration is one function.** Gallery rows with text expose
`searchableGalleryRecords()` with the same shape `searchableRecords()` already returns, so
`syncMemoryCorpus` gets them without a second search engine.

**D10 — Scanning requires: permission granted, vault unlocked, not paused by the user, and battery not
low.** It runs in bounded batches, resumable from the last completed media id, and stops on permission
revocation, vault lock, app backgrounding (unless a WorkManager job holds the foreground constraint), or
user pause. No claim of "continuous scanning".

**D11 — Demo data moves behind a developer flag** and out of every production count, with a removal path
that only touches `isDemo` records after confirmation.

**D12 — Nothing about a gallery item is logged.** No text, no names, no paths in console output; the QA
canaries from P25 are extended to gallery records.

---

## 6. What only a phone can prove (again)

Nothing in this audit was produced on hardware. Consistent with `docs/DEVICE-VERIFICATION-STATUS.md`
(A=0, B=0), the following remain **E** until a human runs them: the media permission dialog and its three
failure modes, partial-access behaviour on API 34, a real MediaStore page over hundreds of images, ML Kit
OCR on a real photograph, an answer that cites a real photo, thumbnail rendering from a content URI,
survival across app restart mid-scan, and revocation while a scan runs.

---

## 7. Implementation plan (next phases)

Order is deliberate: the honest foundation first, the model-shaped features last.

| step | files | gate |
| --- | --- | --- |
| **2 Permission architecture** ✅ done | `services/gallery/permissions.ts` (pure ladder + bridge reads), `PermissionBridge.kt` (+`READ_MEDIA_VISUAL_USER_SELECTED` spec, `partial` state for API 34), manifest (+1 permission), plugin alias, `qa-gallery-permissions.mjs` (48 checks) | tsc clean, **48/48** |
| **3 Discovery** ✅ done | `bridges/GalleryBridge.kt` + 7 plugin methods (73 → 80), `services/gallery/{types,store,dedupe,queue,scanner,sync,provider,fake}.ts`, `qa-gallery-*.mjs` ×5 | contract ✓, **173 checks pass** (see `docs/IMPLEMENTATION-REPORT-GALLERY.md`) |
| **4 Understanding** | `services/gallery/{classify,understand}.ts` reusing `documents/classify.ts` + `fields.ts` | OCR wiring tests double-gated on `ocr.capability()` |
| **5 Receipt/document fields** | `services/gallery/extract.ts` → existing `fields.ts`; review states | ambiguity tests, "never infer an amount" tests |
| **6 Visual provider** | `services/gallery/visual.ts` (null provider + interface) | test that asserts `available:false` and no fabricated description |
| **7 Encrypted index** | `services/gallery/store.ts` (sealed), vault-lock gating | canary test: no plaintext OCR in storage dump |
| **8 Memory integration** | `services/gallery/memory.ts` → existing memory service, dedupe by fingerprint | duplicate-prevention tests |
| **9 Ask** | `services/gallery/search.ts` → `searchableGalleryRecords()`; `LocalAnswerEngine` corpus hook | citation tests: answer names the photo |
| **10 Scheduling** | `work/GalleryWorker` or reuse `LmruWorker` + unique work name | constraints tests; copy stating when the next scan is |
| **11 Control centre** | `screens/GalleryIntelligence.tsx` + route + Profile row + Home card | UI suite at 360×800 |
| **12 Demo/Ask/voice fixes** | `LocalDemoDataService`, `Home.tsx`, `AskCard.tsx`, `Onboarding.tsx`, `Voice` copy | demo isolation tests; Ask card must return real evidence |
| **13 Privacy surfaces** | `screens/GalleryPrivacy` section | copy tests: revoke ≠ delete photos |
| **14 Design** | `.gi-*` CSS | screenshots 360 and desktop |
| **15 Tests** | `qa-gallery-*.mjs` (≥6 suites) | all 43 existing suites still green |
| **16 APK + device** | rebuild, hash, checklist | APK built; device rows marked E |
| **17 Report** | `docs/IMPLEMENTATION-REPORT-GALLERY.md` | 17-point acceptance |

---

## 8. What this audit forbids

- `MANAGE_EXTERNAL_STORAGE`, `READ_MEDIA_VISUAL_USER_SELECTED` **without** also offering the picker,
  `QUERY_ALL_PACKAGES`, or any permission not used by a shipped feature.
- Reading `MediaStore` before a runtime grant, or reading it after the user pauses or revokes.
- Copying gallery files into LMRU storage, or deleting them when an index entry is deleted.
- Inventing OCR confidence, classification confidence, visual descriptions, or "indexed" counts.
- Sending any image, thumbnail or extracted text off the device — no exception, no "opt-in upload".
- Presenting sample fixtures as the user's memories, or counting them on Home.
- Claiming continuous background scanning: Android cannot support that claim and the copy must not make it.

---

*Next document in this phase: implementation begins with Step 2 (permission ladder), because every later
step depends on knowing whether the app may look at the gallery at all.*
