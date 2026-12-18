# Documents & media — what the engine actually does (v1.8)

> **v1.8 update.** [§19](#19-what-a-person-can-do)–[§31](#31-limitations-stated-plainly)
> cover the new audio side: import, recording, the on-device Vosk engine, the model
> install sheet, the transcript review screen, the voice memory engine, Ask AI over
> speech, the v2 database, privacy and what has actually been executed. Nothing in
> §1–§18 changes; the audio work adds stores to the same database and nothing to the
> document pipeline.
>
> **v1.7 update.** Sections 1–12 describe the v1.6 engine and are still accurate
> about extraction, fields, classification and the review flow. Three things they
> list as missing now exist — **real native byte reading**, **on-device OCR** and
> **IndexedDB storage** — and are documented in [§13](#13-v17-native-byte-reading),
> [§14](#14-v17-on-device-text-recognition-ml-kit) and [§15](#15-v17-indexeddb-storage-and-migration).
> Where §11 or §12 contradicts a later section, the later section is correct.

This is the report the briefs ask for: supported formats, the extraction
implementations that exist in the code, what is wired to Android and what is not,
what was measured, what was tested, and what is still missing.

The one rule behind every line below: **nothing is claimed unless the code does
it.** Where a capability is absent, the screen says so instead of showing an
empty result that could be mistaken for a read document.

---

## 1. Supported formats

Detection is by **content first** — the first kilobyte of the file is sniffed for
real signatures — then MIME, then extension, then name. A file whose bytes
disagree with its name is reported (`mismatch`), and the reason is shown.

| Format | Detected by | Text extracted | Files |
| --- | --- | --- | --- |
| PDF | `%PDF-` in the first 1 kB | **Yes** — selectable text, page numbers, scanned-page detection | `extract/pdf.ts` |
| DOCX | ZIP container + `[Content_Types].xml` / `word/` | **Yes** — paragraphs, headings, table rows with cells | `extract/docx.ts`, `zip.ts` |
| TXT | UTF-8 decode of the bytes | **Yes** | `extract/text.ts` |
| MD / Markdown | UTF-8 decode + heading scan | **Yes**, headings kept as blocks | `extract/text.ts` |
| JPG / JPEG / PNG / WebP / GIF | File signature | **No** — OCR available only when a native recogniser exists (it does not in this build) | `extract/media.ts`, `capabilities.ts` |
| Scans (image-only PDF) | Page draws an image XObject, yields no text | **No** — reported as "no selectable text; text recognition is not available in this build" | `extract/pdf.ts` |
| Audio (WAV, MP3, M4A, OGG, FLAC) | Container headers | **No** — duration and size only; transcription is reported unavailable | `extract/media.ts` |
| Video (MP4, MOV, WebM/MKV) | `ftyp` brand, Matroska header | **No** — duration, dimensions, first-frame thumbnail where the decoder allows | `extract/media.ts` |
| ZIP | `PK\x03\x04` without Word parts | **No** — "this is an archive, not a document" | `detect.ts` |
| RTF / PostScript | `{\rtf`, `%!PS` | **No** — explains the conversion needed | `detect.ts` |
| Empty file | 0 bytes | **No** — "this file has no content at all" | `detect.ts` |
| Unrecognised | No signature match | **No** — names the extension that was suggested | `detect.ts` |

Receipts, invoices, bills, warranties, tickets and bookings are **not separate
formats** — they are recognised *types* of the formats above, decided by
rule-based classification (§4).

---

## 2. Extraction implementations (all local, no dependencies)

### 2.1 PDF — `src/services/documents/extract/pdf.ts`

A hand-written parser, no third-party library:

- scans the file linearly for `N 0 obj … endobj`, building an object table;
- decodes `stream` payloads with the platform's `DecompressionStream('deflate')`
  (FlateDecode); uncompressed streams are read directly. Other filters
  (ASCIIHex, ASCII85, LZW, RunLength) are **not** decoded — when a file uses one,
  the record carries an explicit note naming the filter instead of emitting
  mojibake as if it were the text;
- walks page objects for `/Contents`, then interprets the content stream operators
  `Tj`, `TJ`, `'`, `"` to collect text, honouring `Td/TD/Tm/T*` for line breaks
  (measured: line breaks survive — see QA);
- resolves fonts through `/ToUnicode` CMaps (`bfchar` and `bfrange`), which is
  what makes non-ASCII text come out correctly; a font without a usable CMap is
  counted and the page is flagged **low confidence** rather than silently
  mis-rendered;
- refuses `/Encrypt` documents with a plain explanation;
- marks a page **scanned** when it draws an `/Subtype /Image` XObject and yields
  no text;
- caps at 400 pages / 60,000 characters per page while parsing.

Page numbers are kept: text is emitted as `[page N]` markers, and every block
carries its page so citations can say "page 3".

### 2.2 DOCX — `extract/docx.ts` + `zip.ts`

- `zip.ts` is a dependency-free ZIP reader: it finds the End-of-Central-Directory
  record, reads the central directory, and inflates entries with
  `DecompressionStream('deflate-raw')`. Stored (method 0) and deflate (method 8)
  are supported; ZIP64 and encrypted archives are refused with a readable reason.
- `docx.ts` parses `word/document.xml` with `DOMParser` and produces blocks:
  headings (`w:pStyle` = `Heading*`), paragraphs, table rows (cells preserved
  separately from the flattened text), tabs and line breaks.

### 2.3 Text and Markdown — `extract/text.ts`

UTF-8 with `fatal: true`; a non-UTF-8 file is decoded as Windows-1252 **and the
fallback is reported**, so a mangled accent is explained rather than hidden. An
empty file is a distinct outcome from an unreadable one.

### 2.4 Images, audio, video — `extract/media.ts`

- images: `createImageBitmap` (fallback `<img>`) for real dimensions; the preview
  URL is handed back so the original can be shown;
- audio: `<audio>` `loadedmetadata` with an 8-second timeout for duration;
- video: duration + dimensions, plus a 640 px JPEG thumbnail drawn from a frame
  near the start, when the browser can decode the file. If it cannot, the
  thumbnail is `null` — not a placeholder image.

### 2.5 What is deliberately *not* implemented

| Feature | Why it is not claimed | What it needs |
| --- | --- | --- |
| OCR for pictures and scanned PDFs | No recogniser is bundled or bridged | Android ML Kit `TextRecognition` + a `recognizeText` plugin method |
| Transcription of audio/video files | The device recogniser listens to the microphone, not to a byte array | A file-capable recogniser (SpeechRecognizer with an audio source, or a bundled model) |
| Video frame analysis / scene detection | Not implemented at all | Real frame pipeline; the `Extraction` interface leaves room for it |
| `.doc`, `.xls`, `.ppt` (legacy binary) | OLE compound files are a different parser | A dedicated OLE reader |
| Password-protected PDFs | Refused with an explanation | Decryption (out of scope by design) |

The capability sheet in the app (`Settings → Documents & files → What this build
can read`) is generated from `capabilities.ts`, which checks the runtime and the
native method list — so this table and the app cannot drift apart silently.

---

## 3. Smart extraction — fields with confidence *and* evidence

`src/services/documents/fields.ts` finds:

| Field | How | Confidence |
| --- | --- | --- |
| amount | labelled totals (`grand total`, `amount payable`, `bill amount`) then any currency figure | 86 / 52 |
| invoice number | `invoice no`, `inv…` shapes | 84 / 52 |
| order ID | `order #`, numeric order shapes | 86 / 78 |
| booking reference | `booking/confirmation/pnr/reference` | 86 / 82 |
| warranty expiry | warranty/guarantee + until/till/expires + date | 82 |
| dates | the app's existing date rules **plus** numeric `dd/mm/yyyy` | 64–70 |
| phone / email | shape patterns; a phone-shaped number on an invoice line is rejected | 74 / 90 |
| address | street/area suffix lexicon | 66 |
| instructions / tasks | "please / must / remember to", `todo:` lines | 58 / 70 |
| people, organisations, places | the existing v1.0 entity rules, reused rather than re-implemented | as the entity engine |

Every field stores `{ value, normalised, confidence, evidence: { text, start, end,
page, blockIndex } }` — the **verbatim** characters and where they sit. The review
screen shows the quote next to the value, and Ask AI quotes the same offset.

Nothing high-impact is created automatically: dates become *suggested* reminders
that the user must tick, and only future dates are offered.

---

## 4. Classification

`src/services/documents/classify.ts` implements the fourteen requested types with
cue-word rules and a field-hint nudge. A verdict needs **two independent signals**:
one weak word scores below the threshold and the document stays `other` with low
confidence. Confidence is a statement about the evidence (`38 + 12 × cues`), not a
probability, and a close runner-up reduces it. The user can change the type; the
record stores `categoryOrigin: 'rule' | 'user'`.

Sensitive-content guard: `isSensitiveText()` covers passwords, PINs, OTPs,
Aadhaar/PAN, account and card numbers, salary/payslip, prescription and diagnosis.
Rows, notifications and list previews go through `safePreview()`, which returns
`"Hidden — this document looks sensitive"` for those documents instead of an
excerpt. Document text is never put into a notification.

---

## 5. Memory creation workflow

Importing is **not** saving. The flow is:

1. files chosen → hashed (SHA-256 where available, FNV-1a fallback, `hashStrength`
   records which) → duplicate check by hash and by `sourceId|name|size`;
2. extraction → classification → fields, with per-file timing;
3. **review screen**: original metadata, extracted text with page markers, suggested
   title and type (both editable), fields with confidence and verbatim evidence,
   suggested reminders (unticked), and explicit controls;
4. **Approve** → one memory, carrying the extracted text, the file reference
   (name/type/size, which is what the import layer's twin detection matches on),
   the accepted fields, and any ticked reminder/important date;
5. the document keeps `memoryId`, so Ask AI can link the answer to both the memory
   and the file.

Duplicate protection is two-layered: the content hash (one document record per
byte-identical file) and the memory service's existing `findDuplicate` — so
approving twice returns the existing memory (`duplicate: true`) instead of making
a second one. QA verifies both paths.

---

## 6. Ask AI over document text

`src/services/documents/askBridge.ts` searches **extracted text**, not titles:

- tokens from the existing question-understanding step are matched inside each
  document's text, with occurrence counts as the reason;
- the question's *intent* is mapped to a field (`amount`, `invoice-number`,
  `order-id`, `booking-ref`, `warranty-expiry`, `date`, `phone`, `email`,
  `address`) and a matching field outranks word matches;
- the document's own type adds weight (a bill question favours bills);
- the excerpt is chosen from the field's evidence offsets, else the matched block,
  else the opening block — always verbatim, always with `page` or `blockIndex`;
- excluded documents and documents without text are never searched.

The answer gets a sentence composed from the match, e.g.

> Amount found in “Electricity bill — 05 Jan 2027”: ₹1,240.50 — quoted from page 1.

and a citation card of kind `document` showing the file name, the type, the page
and the excerpt; tapping it opens the review screen for that file. When records
and documents both say nothing, the answer says so; when documents exist but none
could be read, the answer adds why (`documentSearchNotice`).

---

## 7. Privacy, local-only

- All parsing is in-page. **No document byte, text, or excerpt leaves the device**;
  QA asserts **0 external network requests** across the suite.
- No new permission: the file chooser is a plain `<input type="file">`, which on
  Android is served by the WebView's own picker (no `READ_EXTERNAL_STORAGE`, no
  `MANAGE_EXTERNAL_STORAGE`; the manifest still declares only the v1.4/v1.5 set).
- Originals are **not copied** into the app: only a reference (name, size, type,
  hash) and the extracted text are stored, under `lmru.local.documents.*`.
- The error log stores a code and a document id — never content (asserted in QA).
- User controls, all implemented: pause, cancel, delete extracted text, delete the
  memory (independently), remove the document, exclude a file from search, clear
  the log, and the existing export/backup covers `lmru.local.*`.

**Honest limit:** localStorage is not encrypted. Extracted text — which can contain
amounts and addresses — sits in plain browser storage exactly as memories already
do. That is unchanged from v1.5 and is not improved by this phase.

---

## 8. Reliability

- **Sequential queue** (`queue.ts`): one file at a time, bytes dropped before the
  next; progress, pause, resume, cancel, per-file status and attempts.
- **Background behaviour, stated honestly:** the queue pauses on
  `visibilitychange` when the app is hidden and resumes on return. It is **not** an
  Android background job — no `scheduleBackgroundTask` is used for documents, and
  the UI says "pauses while the app is in the background. It is not an Android
  background job."
- **Large-file safeguards:** > 120 MB refused with a reason (and logged);
  > 25 MB processed with a note; stored text capped at **200,000 characters** per
  document with the truncation stated, so one file cannot evict the user's memories.
- **Memory efficiency:** streaming decompression, per-page caps, sequential reads.
- **Idempotency:** content hash + identity; a finished document is not re-read, a
  removed one reprocesses cleanly.
- **Unreadable files** (moved, revoked permission) land in `failed` with "The file
  could not be read. It may have been moved, or access may have been revoked." and
  a `read-failed` log entry.

---

## 9. Measured performance

Measured in Chromium (headless, 430×932) on this machine, `durationMs` recorded per
document by the pipeline itself (extraction only, excluding hashing and storage):

| File | Size | Extraction | Result |
| --- | --- | --- | --- |
| Synthetic 120-page PDF | 564 KB | **79 ms** | 120 pages, 200,000 chars stored, 2,451 blocks |
| 6.96 MB text file | 6.96 MB | **47 ms** | truncated to 200,000 chars, 3,449 blocks |
| Small PDF (2 pages, one scanned) | 1 KB | **14 ms** | page 1 read, page 2 flagged scanned |
| DOCX with table | 1.8 KB | **56 ms** | heading, paragraph, two table rows |
| WAV (0.25 s) | 4 KB | **17 ms** | duration 0.25 s |
| PNG 1×1 | 70 B | **16 ms** | dimensions 1×1, OCR unavailable |
| Markdown | 138 B | **9 ms** | 3 blocks |

Whole-import wall clock for the 564 KB PDF + 6.96 MB text together: **2.1 s**,
which is dominated by SHA-256 over ~7.5 MB and the JSON write of 1.2 MB into
localStorage — not by parsing. Documents storage after both: **1.2 MB**.

---

## 10. Test results (executed, not asserted)

`qa-documents.mjs` — **57 / 57 passed, 0 console errors, 0 external requests.**

Fixtures are synthetic and are built by the test itself: a hand-built two-page PDF
(page 1 text, page 2 image-only), a hand-built DOCX (heading, paragraph, table), a
Markdown note, a receipt text file, a 1×1 PNG, a 0.25 s WAV, plain text pretending
to be a PDF, an empty file, and a 1.28 MB text file.

Covered:

1. empty state and the capability sheet;
2. all nine fixtures imported and classified;
3. PDF text, page markers, amount survival, scanned-page flag, bill classification;
4. DOCX text, heading block, table row with cells, warranty classification;
5. Markdown headings; plain text; receipt type;
6. image dimensions + "text recognition not included in this build";
7. audio duration + "cannot transcribe";
8. a PDF-named text file detected by content with the mismatch explained;
9. empty file reported as having no content;
10. 1.28 MB file truncated with a note and still searchable;
11. duplicate import adds nothing (9 → 9);
12. review screen: text, field with confidence, verbatim evidence, suggested dates;
13. **no reminder exists before approval**;
14. approval marks reviewed, links a memory, creates exactly one, keeps the file reference;
15. Ask AI: amount found, answer text says "quoted from page 1", citation card with
    page and exact excerpt; a question with no evidence invents nothing;
16. excluding a document removes it from quotations;
17. deleting extracted text keeps the memory and flips the screen to
    "Content extraction unavailable";
18. an unreadable file fails honestly and logs a code with no content;
19. cancelling the queue leaves no bogus records;
20. a second document approves independently; removing a document keeps its memory;
    re-importing processes it again;
21. no horizontal overflow at 430 px.

Regression suites re-run in this phase: **qa-release 65/65**, **qa-intelligence
97/97**, **qa-answer-engine 57/57**, **qa-home** pass — all with 0 console errors.

Gates: `tsc` clean · `oxlint src` 0 errors (66 warnings, pre-existing categories) ·
native contract ✓ (35 Kotlin methods, 9 permissions, 1 plugin) · `vite build` ✓
673.91 kB / 206.22 kB gzip.

---

## 11. What is wired to Android, and what still needs work

| Concern | State |
| --- | --- |
| No new native code | ✅ v1.6 adds none; `LmruNativePlugin.kt` is untouched (still 35 methods) |
| No new permission | ✅ manifest unchanged, 9 permissions, all pre-existing |
| File selection | Uses the WebView's file chooser (`<input type="file" multiple>`), which requires no storage permission |
| **Reading bytes through the SAF bridge** | ✅ Implemented in v1.7 — see §13. (This row described v1.6.) `documents.pick({ readText: true })` returns metadata + decoded text for text files, but there is **no `readDocumentBytes(uri)`**. Until that exists, byte-level parsing (PDF/DOCX/images/media) can only run on files the chooser hands over. This is the single largest native gap for v1.7. |
| OCR | ✅ Implemented in v1.7 with ML Kit, on device — see §14. |
| File transcription | ❌ Needs a file-capable recogniser |
| Background processing | ❌ Not implemented; deliberately not claimed |
| Device testing | ❌ **Still true in v1.7.** The APK has not been run on a phone. Every measurement above is Chromium. Android WebView behaviour (file chooser, `createImageBitmap`, media decoding on a real device) is untested. |

The shipped APK in `android/app/build/outputs/apk/` still contains the **v1.5**
web assets; `npx cap sync android` has been run, so the next
`./gradlew assembleDebug` picks up v1.6 (recipe in `docs/RELEASE-READINESS.md`
§7.3 — one worker, no daemon, `-Xmx1150m`, `-XX:MaxMetaspaceSize=640m`).

---

## 12. Known limitations

1. **No OCR, no transcription, no video understanding.** Reported per file, with the
   dependency that would add it.
2. **No device verification.** Nothing in this phase ran on Android hardware.
3. **PDF parser is a pragmatic subset:** no RunLength/LZW, no object streams
   (`/ObjStm`), no cross-reference reconstruction for damaged files, no encryption.
   Linearised and ordinary PDFs from common writers work; exotic ones may yield
   partial text, which is reported as low confidence or "no selectable text".
4. **Text is capped at 200,000 characters per document** — a 400-page report is
   searchable for its first ~200k characters only, and says so.
5. **localStorage is not encrypted**, and ~1.2 MB of extracted text from two large
   files is a real share of a typical 5 MB quota. There is no per-document size
   indicator and no quota warning yet; adding one (and moving text to IndexedDB,
   which has a far larger budget) is a sensible v1.7 addition.
6. **Numeric dates are ambiguous** (`05/01/2027` is January in India, May in the
   US). They are offered at 64–70% confidence, below labelled dates, and the user
   sees the verbatim string before approving.
7. **The answer composer is still rule-based**: for a question like "How much was
   the electricity bill?" the leading sentence comes from the existing composer and
   can read oddly ("I didn't find step-by-step instructions…"); the document
   sentence that follows carries the real answer and the citation. Improving the
   composer's intent mapping is a v1.7 follow-up, not something this phase changed.
8. **Original files are not copied or opened in-app** beyond the review screen's
   reference, because no byte source is persisted by design.

---

## 13. v1.7 — native byte reading

**What exists.** `DocumentBytesBridge.kt` (Kotlin) and
`src/services/native/documentBytes.ts` (TypeScript), exposed as three plugin
methods:

| Method | Input | Output |
| --- | --- | --- |
| `documentInfo` | `{ uri }` | display name, MIME type, size (`-1` when the provider hides it), `readable` |
| `readDocumentBytes` | `{ uri, maxBytes }` | `{ base64, sizeBytes, displayName, mimeType }` — one message, for files ≤ 3 MB |
| `readDocumentChunk` | `{ uri, offset, length }` | the same shape plus `offset` and `eof` — 1 MB slices |

**How a file reaches the parser.**

1. `documentAccessBridge.pick({ readText: false })` opens
   `ACTION_OPEN_DOCUMENT`; the returned URI's read grant is persisted.
2. `documentBytesBridge.read(uri)` calls `documentInfo` first, then chooses a
   transport: one message for ≤ 3 MB, 1 MB chunks above that (a 64 MB cap, refused
   with the real size rather than truncated).
3. The bytes are reassembled into a `Uint8Array` and handed to the same
   `understandFile(bytes)` path the browser uses. **The parser receives bytes,
   never a filename, a URI, or metadata.**

**What it refuses.** Any scheme other than `content`; anything the picker did not
return; directories (there is no tree walking); files over the cap. Failures are
typed and phrased for a person: *access withdrawn*, *file not found*,
*reference not valid*, *provider read failed*.

**Permissions.** None new. The SAF grant *is* the permission; `READ_EXTERNAL_STORAGE`
and `MANAGE_EXTERNAL_STORAGE` remain absent from the manifest (the contract check
enforces this).

**Verification.** Kotlin compiles and the methods are present in the built APK
(`classes5.dex`), and the native contract check counts 41 methods across 1 plugin.
**Not executed**: no emulator or device was available, so no byte was actually read
through this bridge in this phase. That is reported as unverified, not as working.

---

## 14. v1.7 — on-device text recognition (ML Kit)

**Engine.** `com.google.mlkit:text-recognition:16.0.1`, Latin model, **bundled in
the APK** — the model assets (`assets/mlkit-google-ocr-models/…`) and the native
pipelines (`lib/*/libmlkit_google_ocr_pipeline.so`) are visible inside
`app-debug.apk`. Nothing is downloaded at runtime, nothing is uploaded, no key or
account is involved.

**Supported inputs.** JPEG, PNG, WebP, bitmap screenshots, photographs of
documents, and **scanned PDF pages** (pages with no text layer).

**What it does.**

- `ocrCapability()` — probes the recogniser once and reports `available`,
  `engine`, `bundled`, `onDeviceOnly`, `languages`, `pdfPages`, `notes`. In a
  browser it returns `available: false` with a reason; a build without the
  dependency does the same.
- `recognizeTextImage(base64, mimeType)` — decodes with sampling so a 50 MP photo
  cannot exhaust the heap (longest side ≤ 2400 px), runs ML Kit, returns
  `{ text, blocks[], width, height, confidence, engine, durationMs }`. Each block
  is a recognised **line** with its bounding box.
- `ocrPdfPages(base64, pages)` — writes the PDF to a cache file, opens it with
  `PdfRenderer`, **renders only the requested pages** at 2× scale, recognises each,
  recycles every bitmap, and deletes the temporary file in a `finally` block.
  Returned page numbers are the caller's, so **original pagination survives**:
  page 7 stays page 7. Failed pages are named individually; a page that could not
  be rendered does not sink the others.

**Confidence.** ML Kit's Latin model does not report per-block confidence. The
native payload therefore says `confidence: null`, the UI prints "confidence not
reported", and Ask AI does not claim a score it does not have. Where a confidence
does exist (a future model), the same fields carry it through to the citation.

**Where it plugs in.** `understand.ts`:

- **images** → recognised text becomes the document's text, with
  `source: 'ocr'`, and the picture itself is still described by its own metadata;
- **PDFs** → only pages whose text layer is shorter than 8 non-space characters are
  sent for recognition, at most 40 per call. A recognised page replaces that page's
  text, is marked `source: 'ocr'`, and the note in the review sheet says the words
  are recognised, not exact;
- **everything else** → untouched.

**Review.** The review screen shows a "Read with text recognition" card listing the
pages, the engine and the confidence, warns that recognised text can differ from
the original, and offers *Correct the recognised text*. A correction replaces the
text that is saved in the memory.

**Verification.** Compiled, present in the APK, exercised in the browser only for
its **unavailable** path (which the QA suite checks). **No recognition has been run
on a device**, so accuracy claims are deliberately absent.

---

## 15. v1.7 — IndexedDB storage and migration

**Database.** `lmru-documents`, version 1, five object stores:

| Store | Key | Holds |
| --- | --- | --- |
| `records` | `id` | the document record, *without* its text |
| `content` | `id` | extracted text, blocks, preview, page text |
| `blobs` | `id` | a kept original, only when the user enables it |
| `thumbs` | `id` | thumbnails, as data URLs |
| `meta` | `key` | migration state and similar |

**Reads stay synchronous.** `repo.ts` keeps an in-memory cache that is filled at
startup, so `list()`, `get()` and Ask AI's search did not have to become async.
Writes go cache-first, then to IndexedDB, and fall back to a localStorage write
(with `lastWriteError` set) only if IndexedDB is unusable.

**Migration from v1.6.** `lmru.local.documents.records` is copied in batches of
ten. Each batch is written, then **verified** (row counts plus every record's text
length), then the in-memory cache is re-read from what was actually stored, and
only then are the localStorage rows replaced with metadata-only copies
(`storage: 'indexeddb'`). A failure at any step sets `status: 'failed'` with a
reason, **leaves every original row untouched**, and surfaces a retry button on the
Documents screen; `retryMigration()` re-runs the whole thing. Progress is recorded
in `lmru.local.documents.migration`.

**What is stored, and what is not.**

- always: metadata, extracted text, page-level text with its source, OCR output,
  processing state, content hash, extraction notes;
- only if **Keep original copies** is on (default **off**) and the file is under
  12 MB: the original bytes;
- never: a second copy of the text in localStorage (the migrated rows are
  metadata-only, and the QA suite asserts that no large blob remains there).

**Quota and corruption.** `navigator.storage.estimate()` feeds the storage line on
the Documents screen; a `QuotaExceededError` becomes a plain-English message; a
database that fails to open is reported and the app continues from localStorage
rather than showing an empty library.

**Export/import.** *Export document memories* writes JSON with every record and its
text — no original bytes — and the v1.5 backup bundle still carries documents.

---

## 16. v1.7 — Ask AI with page-level provenance

Every document answer keeps the v1.6 guarantees (file name, page, verbatim
excerpt, character offsets, link to the document) and adds two:

- `ocrPage` — true when the quoted words came from a recognised page;
- `ocrConfidence` — the page's mean confidence, when the engine reports one.

The composed sentence says the text was recognised and, below 70%, that the
confidence is low and the original should be checked. The source card carries a
"recognised text · 52%" badge. Text-layer pages are quoted with no such caveat.
An unreadable scan produces "no readable text" instead of an invented answer.

---

## 17. v1.7 — measured results

| Gate | Result |
| --- | --- |
| `tsc -p tsconfig.app.json --noEmit` | clean |
| `oxlint src` | 65 warnings, 0 errors |
| `verify-native-contract.mjs` | ✓ 41 methods, 15 TS modules, 1 plugin, 9 permissions |
| `vite build` | `index-DPG21s4U.js` 697.24 kB (213.47 kB gzip) |
| `:app:compileDebugKotlin` | BUILD SUCCESSFUL |
| `assembleDebug` | BUILD SUCCESSFUL — `app-debug.apk` 48,030,330 B |
| `qa-documents.mjs` | **82/82** (25 new v1.7 checks) |
| `qa-release` / `qa-intelligence` / `qa-answer-engine` / `qa-integration` / `qa-home` | 65/65 · 97/97 · 57/57 · 82/82 · pass |
| On a device | **not run** — no emulator or device was available |

**The APK is 48 MB** against 4.6 MB in v1.5. Almost all of that is the bundled OCR
model and its four native pipelines, which is the price of recognition working
offline with no Play Services download.

---

## 18. v1.7 — remaining limitations

1. **No device run.** SAF byte reading, chunked transport, `PdfRenderer` page
   rendering and ML Kit recognition are compiled and packaged but **unexecuted**.
   The next step is a phone with a real bill, a scan and a screenshot.
2. **Latin script only** — the bundled model. Devanagari, Arabic, CJK and others
   would need a different ML Kit artifact.
3. **No per-block OCR confidence** from the Latin model, so recognition is flagged
   as recognition rather than scored.
4. **40 pages per OCR call**; a 300-page scan will recognise the first 40 blank
   pages and report the rest as unread.
5. **Originals are not kept by default**, so re-reading a document requires
   choosing the file again — the retry path says exactly that.
6. **IndexedDB is not encrypted**, and neither is localStorage. A backup bundle
   and the document export are plain JSON.
7. **PDF parser subset** unchanged from v1.6 (no `/ObjStm`, no LZW, no encryption).
8. **The answer composer is still rule-based**, so the leading sentence of an
   answer can read oddly; the document sentence carries the citation.

---

# Audio intelligence, on-device transcription & the voice memory engine (v1.8)

This document describes what the audio feature actually does, what it refuses to do,
and what has and has not been executed. It is written against the code in this
repository, not against an intention.

The one rule behind every design decision here: **a transcript is evidence, not
decoration.** If the app cannot read the audio, it says so. If it can read it but
has no speech model, it says that too, and it never writes a word nobody said.

---

## 19. What a person can do

1. **Import audio** from Android's system picker (SAF) or a browser file input:
   WAV, MP3, M4A/AAC, OGG/Opus, FLAC, 3GP, AMR and any other `audio/*` type the
   platform hands over.
2. **Record** a new memo: tap Record → speak → Pause / Resume / Stop & keep, or
   Cancel. A visible panel shows the elapsed time and a live level meter.
3. **Transcribe on the device** with Vosk, in English or Hindi, using a model the
   user installs deliberately from inside the app.
4. **Review** the transcript: timestamped parts, search inside it, play from a
   timestamp, correct a part, delete a part, retry failed parts, reprocess, exclude
   the recording from answers, or delete it.
5. **Turn speech into memories** by approving individual proposals. Nothing is
   written to the memory engine until approval, and every approved memory carries
   the recording, the timestamp range and the exact words.
6. **Ask questions about speech** in Ask AI: *what did we decide*, *what did Rahul
   say*, *when is the deadline*, *find the part where we discussed the budget*.
   Answers quote the part and jump back to that second of the recording.

---

## 20. Engine: what was chosen, and why

| Engine | Used for | Offline? | Notes |
| --- | --- | --- | --- |
| **Vosk** (`com.alphacephei:vosk-android:0.3.75`) | Transcribing imported files and recordings | **Yes** — the recogniser never touches the network | Model-based, word timings, no per-word confidence |
| **Android `SpeechRecognizer`** | Short spoken *commands* only (existing v0.8 behaviour) | **Not assumed** — it may be a network recogniser | Never used to transcribe a file |
| **Browser `SpeechRecognition`** | The same short command input in a browser | No | Browser feature, not part of transcription |
| Labelled **test engine** | `qa-audio.mjs` only, in a development build | n/a | Every string it produces says "TEST DOUBLE — no speech model was used" |

Why Vosk: it is the only option considered that runs a real acoustic model in the
app, works with no network, is published on Maven Central, and has small models for
both languages this phase offers. ML Kit's speech models were rejected because the
on-device model is not generally available for arbitrary audio files and its
language coverage/latency could not be verified here. `SpeechRecognizer` was
rejected as the file engine because Android does not guarantee it is offline.

### Decoding

Audio containers are converted to **16 kHz mono 16-bit PCM** before recognition:

- **Android:** `AudioDecodeBridge.kt` uses `MediaExtractor` + `MediaCodec`, streaming
  to a cache file with a resampler that carries state across buffers. Never loads a
  whole file into memory.
- **Browser:** a WAV is decoded from its own bytes (`src/services/audio/wav.ts`),
  sample by sample, honouring 8/16/24/32-bit integer and 32-bit float formats and
  down-mixing to mono. Any other container is stored and described but not decoded.

### Languages

- Offered: **en-US** (`vosk-model-small-en-us-0.15`, ~42 MB) and **hi**
  (`vosk-model-small-hi-0.22`, ~45 MB).
- A language appears in the app only if a model for it is bundled in the build's
  model list. A language is *reported as installed* only when its files exist in
  `filesDir/vosk` and the recogniser could be created.
- Recognition accuracy in **either** language has **not been measured on a device**.
  Nothing in the UI claims a quality level.

### Model installation (consent, never silent)

No model ships inside the APK and nothing is downloaded in the background. The
audio screen shows each model's language, size and source URL. A download starts
only after the user taps Install on that sheet. The archive is verified (a real
`am/` directory must appear), moved into place, and deleted; on any failure the
partial unpack is rolled back and nothing is left behind.

---

## 21. Supported formats

| Container | Imported | Described | Decoded on Android | Decoded in browser |
| --- | --- | --- | --- | --- |
| WAV (PCM 8/16/24/32-bit, float32) | yes | yes | yes | **yes** |
| MP3 | yes | yes | yes (platform codec) | no |
| M4A / AAC / MP4 audio | yes | yes | yes | no |
| OGG / Opus | yes | yes | yes | no |
| FLAC | yes | yes | yes | no |
| 3GP / AMR | yes | yes | yes | no |
| Anything else claiming to be audio | yes | yes, with the reason | depends on the platform codec | no |

Refusals, each with a sentence:

- **Not audio at all** (a PDF or text file dropped on the audio screen): refused
  before import, naming the type. A signature check runs first — a file called
  `.wav` that starts with `%PDF` is a PDF, not a recording.
- **Empty file**: refused, "there is no audio to read".
- **Over 512 MB**: refused before a byte is read, with the real size quoted.
- **Corrupt WAV**: imported as a reference with the parser's reason; never marked
  transcribed.

Duplicates are refused by **SHA-256 of the bytes**, so renaming a file and dropping
it again does not create a second recording.

---

## 22. Live recording

- Started only by a tap on **Record**; the panel is visible the whole time.
- States: recording → paused → recording → stopped, or cancelled (the file is
  deleted with `discard()`, never left on disk).
- Duration excludes paused time. The level meter reads `maxAmplitude` on Android and
  an `AnalyserNode` RMS in a browser; no audio is retained for the meter.
- **Permission:** requested when Record is tapped, never at launch. A refused or
  revoked microphone stops the take and shows the reason; no record is created.
- **Not possible without a device test:** interruption handling (a phone call),
  activity termination during a take, and the exact size/storage pre-checks are
  implemented but unexecuted — see §12.

---

## 23. Long recordings

The pipeline plans fixed **30-second chunks** before the first word is recognised,
and stores that plan with the job. A resumed job does exactly the work it did
before, at the same byte offsets, so a part can never land on the wrong timestamp.

- **Order:** segments are written in plan order and re-sorted by index on read.
- **Coverage:** part *n* starts exactly where part *n−1* ended. The QA suite asserts
  contiguity for a 190-second file (seven parts, no gap, no duplicate).
- **Progress:** persisted after every part (`audioJobs` store), and on the record
  itself, so a reload shows where the job stopped.
- **Restart recovery:** a job found in `running` at startup is marked `paused` with
  a sentence explaining why; the review screen offers Resume.
- **Cancel:** marks the job `cancelled` in storage, keeps the parts already
  recognised, and releases the in-memory job — a cancelled recording can be
  reprocessed immediately.
- **Retry:** re-runs only the parts that failed.
- **Memory:** bounded by the chunk size (30 s of 16 kHz mono ≈ 0.9 MB), never by the
  length of the recording; work runs off the UI thread via a native worker executor
  on Android and `await`-separated chunks in a browser.

---

## 24. Transcript review

`TranscriptDetail` distinguishes three kinds of text, and never merges them:

1. **Recognised text** — as the engine produced it. No confidence figure is shown
   unless the engine reports one (Vosk does not: the app says "no confidence
   reported" rather than inventing 98 %).
2. **Your correction** — stored beside the original (`correctedText` next to
   `text`), marked in the UI and in every citation, preferred by search.
3. **AI proposals** — extracted candidates with the exact quote they came from, and
   a review flag when a name, date or commitment is ambiguous.

Nothing becomes a memory before **Approve**. Approval is one memory per selected
proposal (or one covering the whole recording, if that mode is chosen), each with
`Source`, `Timestamps`, `Exact words` and `Extraction` lines in the memory body.
Approving the same proposal twice creates nothing: a duplicate check runs per
memory.

---

## 25. The voice memory engine

Extraction is rule-based and local (`src/services/audio/extract.ts` → proposals):

- people, meetings, projects, decisions, commitments, tasks, reminders, dates,
  phone numbers, and notable statements;
- each proposal records the segment ids, the timestamp range, the exact quote, the
  rule that fired and a confidence only where a rule genuinely scored the match;
- ambiguous names, relative dates ("next Friday" with no anchor) and soft
  commitments are flagged `needsReview` and shown with the reason;
- a proposal is never turned into a confirmed fact automatically, and the review
  screen never pre-selects a flagged item.

---

## 26. Ask AI over speech

Ask AI searches **approved, non-excluded transcripts** only. A match becomes:

- its own sentence, quoting the part with `m:ss–m:ss`;
- a statement that the words were recognised from speech, and that no confidence
  was reported when the engine reported none;
- a citation of kind `transcript` that reopens the recording at that timestamp.

Rules kept from earlier phases:

- document and memory citations keep their existing order and semantics; a
  transcript never displaces them;
- if only a recording can answer, that sentence *is* the answer — but it is always
  attributed to speech;
- if recordings exist but none is transcribed, the answer says so and is marked
  `partial` rather than implying the library is empty;
- nothing is claimed to have been said without a segment behind it.

---

## 27. Storage

One database, `lmru-documents`, **version 2**:

| Store | Holds |
| --- | --- |
| `audio` | one record per recording: name, MIME, size, duration, source, hash, status, progress, flags |
| `audioJobs` | the chunk plan, cursor, counters, status, engine, language |
| `transcripts` | per-recording transcript: progress, engine, language metadata, character count |
| `segments` | one row per part: index, start/end, text, correction, status, words, error |
| `audioBlobs` | the original audio, **only** when "keep original audio" is on |
| `records`, `content`, `blobs`, `thumbs`, `meta` | the untouched v1.7 document stores |

- Migration from v1 → v2 only *adds* stores; existing document rows are not
  rewritten. The QA suite opens the database and asserts version 2 plus all ten
  stores.
- **Nothing is deleted before its replacement is verified**; a delete marks rows
  and then removes them, and deleting a recording removes its transcript, its
  parts, its kept bytes and (on request) the memories it created.
- **Quota:** a `QuotaExceededError` during import is reported as a failure with the
  storage message, and the in-memory record is dropped so the library cannot show a
  recording that would vanish on restart.
- **No IndexedDB at all:** the library works for the session, and
  `services.audio.storage()` reports `strategy: 'memory'` with the reason. The UI
  says the session is not saved.
- No audio bytes and no transcript text are ever written to `localStorage`.

---

## 28. Privacy and permissions

- Microphone permission is requested on Record, never at launch, and never twice.
- No silent or background recording: the panel is the only thing that opens the
  microphone, and closing it stops the take.
- No upload: there is no network code in the audio path, no API key, no cloud
  provider. The QA suite asserts that no request leaves the page.
- Transcription, decoding and extraction all run locally. Model downloads are the
  only network access in this feature, and they happen only after explicit consent.
- Retention: keep or drop the original per recording, delete the transcript only,
  exclude from answers, or delete the recording entirely.
- **Transcript text never appears in a notification.** Reminders created from speech
  carry the reminder's own text; previews are built from that, and the transcript
  stays in the app.

---

## 29. Native surface (compile-verified)

| Kotlin method | Purpose |
| --- | --- |
| `audioDecodeCapability` | which MIME types the platform can decode here |
| `audioFileInfo` | duration, sample rate, channels, decodability for a URI/path |
| `decodeAudioToPcm` | container → 16 kHz mono PCM cache file |
| `transcriptionCapability` | engine, models, installed languages, what it can report |
| `installTranscriptionModel` | consent-based download + verified unpack |
| `transcribePcmChunk` | one chunk → text + word timings |
| `pauseAudioRecording` / `resumeAudioRecording` / `audioRecordingStatus` | recording control and truthful status |

`scripts/verify-native-contract.mjs` reports **49 TS calls, 50 Kotlin
`@PluginMethod`s, 7 permission aliases (2 used), 9 manifest permissions, 16 TS
native modules, 1 plugin.**

---

## 30. What has actually been executed

**Executed here (browser, real Chromium, synthetic audio):** everything in §3, §5,
§6, §7, §8, §9, §10 except the Android-only paths — see the exact list and counts in
`docs/RELEASE-READINESS.md` §7 and `qa-audio.mjs` (51 checks).

**Compiled only:** all Kotlin (`:app:compileDebugKotlin`, `:app:assembleDebug`),
including Vosk integration and the decode/resample code.

**Not executed at all (no device, no emulator in this environment):**

- real speech recognised by Vosk in either language, and its accuracy;
- model download and unpack over a real network;
- `MediaExtractor`/`MediaCodec` decoding of MP3/M4A/OGG/FLAC/3GP;
- microphone capture, pause/resume during a take, interruption by a phone call,
  recovery after the activity is killed;
- notification behaviour derived from a speech-created reminder;
- storage-quota behaviour on a full device.

Each of these appears in `docs/ANDROID-TESTING-CHECKLIST.md` with the exact steps and
the expected result.

---

## 31. Limitations, stated plainly

1. Vosk word confidence is used as an *average* of the words in a part, or not
   reported at all; the UI never prints a percentage the engine did not give.
2. One model is loaded at a time. A Hindi recording transcribed with the English
   model is bad output, not translation — the transcript says which model was
   loaded.
3. In a browser, only WAV can be decoded; every other container is imported,
   described and left untranscribed, with the reason on the row.
4. Speaker separation ("who said this") is not implemented. Names in the text come
   from the words themselves.
5. Very long files are capped at 3 hours of decoding in one call
   (`MAX_DECODE_SECONDS`), and imports are capped at 512 MB.
6. Diarisation, punctuation restoration and language *detection* are future work;
   the app currently records the model it used rather than detecting a language.
