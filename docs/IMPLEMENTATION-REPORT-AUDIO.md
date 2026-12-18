# Implementation report — Prompt 20: Audio Intelligence, On-Device Speech Transcription & Voice Memory Engine (v1.8)

Date: 13 December 2026 · Repository: `let-me-remind-you` · Build: debug APK, `app-debug.apk`

Everything below was executed in this workspace unless it is explicitly marked
**compiled only** or **not device-tested**. No transcript in this report was
produced by speech recognition: where transcription is discussed as tested, it was
produced by a labelled test engine that says so on every surface.

---

## 1. Files created and modified

**Created — web (11)**

| File | Role |
| --- | --- |
| `src/services/audio/types.ts` | audio record, transcript, segment, job, proposal, capability types |
| `src/services/audio/wav.ts` | RIFF parse, PCM convert/resample to 16 kHz, level buckets |
| `src/services/audio/repo.ts` | IndexedDB-backed repository (`audio`, `transcripts`, `segments`, `audioJobs`, `audioBlobs`), stats/quota, `saveAudioChecked`, `forgetAudio`, memory fallback |
| `src/services/audio/engine.ts` | one engine interface: `native` (Vosk) / `test-double` / null with a reason |
| `src/services/audio/pipeline.ts` | chunk plan, per-part recognition, progress, pause/resume/cancel/retry, restart recovery, `formatClock` |
| `src/services/audio/extract.ts` | rule-based proposals (people, meetings, projects, decisions, commitments, tasks, reminders, dates, phones) with quotes and review flags |
| `src/services/audio/askBridge.ts` | `searchTranscripts`, `composeTranscriptAnswer`, `transcriptSearchNotice` |
| `src/services/audio/index.ts` | `LocalAudioService` — import, record, transcribe, edit, approve, exclude, delete, export |
| `src/services/native/transcription.ts` | decode + transcription bridges with validation and honest browser reports |
| `src/screens/AudioLibrary.tsx` | import / record / engine card / model sheet / per-recording rows |
| `src/screens/TranscriptDetail.tsx` | player, progress, searchable parts, correction, deletion, proposals, approval |

**Created — other (4):** `src/audio.css`, `qa-audio.mjs`, `docs/IMPLEMENTATION-REPORT-AUDIO.md` (this file), QA artifacts in `/home/user/qa/audio/` (`results.txt`, 4 screenshots, export sample).

**Created — Kotlin (2):** `bridges/AudioDecodeBridge.kt` (MediaExtractor + MediaCodec → 16 kHz mono PCM), `bridges/TranscriptionBridge.kt` (Vosk model/recogniser, consent-only install).

**Modified — web (13):** `src/services/index.ts` (audio service in the registry, DEV handles), `src/services/interfaces.ts` (`ServiceRegistry.audio`), `src/services/native/types.ts`, `src/services/native/audio.ts` (pause/resume/level/status), `src/types/index.ts` (`SourceKind: 'transcript'`, `ChatSource` audio fields, `EvidenceTranscriptRef`, `AnswerEvidence.transcripts`), `src/services/assistant/{evidence,citations,LocalAnswerEngine}.ts`, `src/services/ai/{index,orchestrator}.ts` (empty-evidence literals), `src/store/AppContext.tsx` (routes, `openAudio`, `openTranscript`, `transcriptSeekMs`, `selectedAudioId`), `src/App.tsx` (two routes), `src/screens/Ask.tsx` (transcript citation opens the recording; mic fills the composer), `src/components/ask.tsx` (transcript citation card), `src/screens/Settings.tsx` (Audio & transcripts entry), `src/screens/NativeStatus.tsx` (8 live audio rows), `src/documents.css` untouched — audio reuses it via `@import`.

**Modified — native/build (4):** `LmruNativePlugin.kt` (`audioWorker`, 9 methods), `AudioCaptureBridge.kt` (pause/resume/status), `android/app/build.gradle` + `android/variables.gradle` (Vosk 0.3.75).

**Modified — docs (6):** `README.md`, `CHANGELOG.md`, `docs/DOCUMENTS-AND-MEDIA.md` (§19–§31), `docs/PRIVACY-AND-DATA-FLOW.md` (§12), `docs/RELEASE-READINESS.md` (§12), `docs/ANDROID-TESTING-CHECKLIST.md` (v1.8, 26 steps).

**Not touched:** the document pipeline, OCR, memories, reminders, tasks, timeline, knowledge graph, sources. No second plugin, no second database, no second memory engine, no new npm dependency.

---

## 2. Engine selected

**Vosk** — `com.alphacephei:vosk-android:0.3.75` (Maven Central), driven through
`transcribePcmChunk`.

- **Why:** a real acoustic model inside the app, no network at recognition time,
  word-level timings, small models for both offered languages.
- **Rejected:** *ML Kit speech* (its on-device model is not available for arbitrary
  audio files, and coverage/latency could not be verified here); *Android
  `SpeechRecognizer`* (Android does not guarantee it is offline — it remains the
  short spoken-command input only, exactly as in earlier phases).
- **Confidence:** Vosk returns per-word `conf`; the app stores the mean per part as
  `confidence`, or `null`. It never prints a percentage the engine did not give.
- **QA engine:** a labelled test double, registered only through a DEV handle, whose
  label reads "TEST DOUBLE — no speech model was used" on rows, transcripts,
  memories and citations.

---

## 3. Supported formats

| Container | Imported | Decoded on Android | Decoded in browser |
| --- | --- | --- | --- |
| WAV (PCM 8/16/24/32, float32) | ✓ | ✓ | ✓ (own parser) |
| MP3 | ✓ | ✓ | — |
| M4A / AAC / MP4 audio | ✓ | ✓ | — |
| OGG / Opus | ✓ | ✓ | — |
| FLAC | ✓ | ✓ | — |
| 3GP / AMR | ✓ | ✓ | — |
| other `audio/*` | ✓ | platform-dependent | — |

Refused with a sentence: not-audio (a PDF or `.txt`, named), empty file, over 512 MB,
and anything whose bytes fail the signature check. Duplicates refused by SHA-256.

---

## 4. Supported languages

- **English (en-US)** — `vosk-model-small-en-us-0.15`, ~42 MB.
- **Hindi (hi)** — `vosk-model-small-hi-0.22`, ~45 MB.
- A language is offered only when a model for it exists in the build's list, and is
  reported *installed* only after its files are present and a recogniser was created.
- **Accuracy in either language has not been measured** — no device was available.
  Nothing in the UI claims a quality level, and Hindi is never described as better or
  worse than English.
- One model loads at a time; the transcript records which model was used rather than
  claiming to have detected a language.

---

## 5. Offline capability and model requirements

| Path | Network |
| --- | --- |
| Import, record, decode, transcribe, extract, approve, search, export | **none** |
| Model download | one HTTPS GET, from the URL shown on the sheet, **only after an explicit tap** |

- Models are **not** inside the APK. The sheet shows language, size and source URL
  before anything is fetched. Nothing downloads in the background or at launch.
- Install verifies the unpack (an `am/` directory must exist), deletes the archive,
  and rolls back on failure, leaving no half-installed model.
- Android decoding uses platform codecs (`MediaExtractor`/`MediaCodec`); no network,
  no cloud.

---

## 6. Recording implementation

- Android: `AudioCaptureBridge` → `MediaRecorder` writing AAC/MP4 into the app's own
  cache; browser: `MediaRecorder` producing a blob.
- States: start → pause → resume → stop & keep, or cancel (`discard()` deletes the
  file). Elapsed time excludes paused time; level from `maxAmplitude` (Android) or an
  `AnalyserNode` RMS (browser).
- Started **only** by a tap on Record; the panel is visible whenever the microphone
  is open; leaving the screen stops the take. No foreground service, no background
  recording, no silent capture.
- Permission is requested on that tap, never at launch; a refusal produces a toast
  with the reason and **no** record (asserted in `qa-audio.mjs`).

---

## 7. Long-recording behaviour

- A fixed **30-second** chunk plan is created once and stored with the job, so a
  resumed job reproduces the same byte offsets — a part can never land on the wrong
  timestamp.
- Ordering and coverage asserted on a 190 s file: **7 parts, contiguous, ordered,
  unique ids, unique starts**.
- Progress saved after every part; restart recovery marks an interrupted job
  `paused` with a sentence explaining why and offers Resume.
- Pause holds the job still (verified: count frozen at 1 across two reads), resume
  completes it (4/4 parts, one deliberately failed by a synthetic fault).
- Cancel persists `cancelled` in the job store (verified by reading IndexedDB),
  keeps the parts already recognised (3 of 4), and releases the in-memory job so a
  reprocess can start immediately.
- Retry re-runs only failed parts (1 failed → 0, 4 recognised).
- Memory bounded by chunk size (~0.9 MB per 30 s), not by recording length; work runs
  on a dedicated native executor on Android and in awaited chunks in a browser.

---

## 8. IndexedDB changes and migration results

- `lmru-documents` **v1 → v2**: five stores added (`audio`, `transcripts`, `segments`,
  `audioJobs`, `audioBlobs`) and no existing store rewritten.
- Verified by opening the database from the page: **v2** with ten stores —
  `audio, audioBlobs, audioJobs, blobs, content, meta, records, segments, thumbs,
  transcripts` — i.e. the document stores are intact beside the audio ones.
- Every write is transactional; a `QuotaExceededError` during import produces a
  failure message naming storage and the in-memory record is dropped so the library
  cannot show a phantom row (verified: library count unchanged 8 → 8).
- With IndexedDB blocked, the app reports `strategy: 'memory'` with the reason, keeps
  working for the session (1 import, reported as 1), and does not crash (0 page errors).
- Nothing is deleted before its replacement is written; deleting a recording removes
  its transcript, parts, kept bytes and, on request, its memories (verified: parts 0,
  memories 2 → 0 only when asked).
- No audio bytes and no transcript text reach `localStorage`; the JSON export
  contains text and provenance but no audio data (verified).

---

## 9. Ask AI results

- Approved, non-excluded transcripts are searched; each match yields a sentence that
  quotes the part with `m:ss–m:ss`, states the words were recognised from speech and
  that the engine reported no confidence, and creates a `transcript` citation.
- **Rendered end to end in the UI:** asking *"what did we agree about the dispatch
  sheet"* returned a transcript citation card naming the recording with "· at 0:00",
  the answer text said the words were recognised from speech, and clicking the
  citation opened the recording's review screen with its parts.
- A recording that answers alone becomes the answer — never a fabricated one.
- Exclusion removes a recording from search (0 matches while excluded) without
  deleting it.
- Document and memory citations keep their existing order and semantics; the whole
  existing answer-engine suite still passes (57/57) and integration (82/82).

---

## 10. Privacy and permission changes

- `RECORD_AUDIO` is requested on the Record tap only; no new manifest permission was
  added (9 permissions remain).
- No silent/background recording; the panel is the only microphone trigger.
- No upload: the audio path contains no network code; the whole audio suite made
  **zero** requests outside the local dev server.
- Model download is the only network access, gated by an explicit consent sheet.
- Retention: keep/drop original per recording, delete transcript only, exclude from
  answers, delete recording (+ optionally its memories).
- **Transcript text never appears in a notification preview** — a reminder created
  from a proposal carries the reminder's own title.
- `NativeStatus` now states microphone permission, recording, decoding, engine,
  offline model, languages, storage (with quota) and background processing, using
  only the truthful labels. No row says "available and tested" in a browser.

---

## 11. Exact test results

| Gate | Result |
| --- | --- |
| `npx tsc -p tsconfig.app.json --noEmit` | clean (no output) |
| `npx oxlint` | 97 warnings, 0 errors (207 files) |
| `npx vite build` | ✓ 2.03 s — `index-BTL6vXwT.js` 750,499 B (227,408 B gzip), CSS 135,115 B (22,704 B gzip) |
| `npx cap sync android` | ✓ assets copied, 1 plugin |
| `./gradlew :app:compileDebugKotlin` | BUILD SUCCESSFUL (Vosk linked) |
| `./gradlew :app:assembleDebug` | BUILD SUCCESSFUL in 55 s |
| `node scripts/verify-native-contract.mjs` | ✓ 49 TS calls / 50 Kotlin methods / 7 aliases (2 used) / 9 permissions / 16 modules / 1 plugin |
| `node qa-audio.mjs` | **51 / 51 PASS, 0 console errors** |
| `node qa-documents.mjs` | 82 / 82 |
| `node qa-release.mjs` | 65 / 65 |
| `node qa-intelligence.mjs` | 97 / 97 |
| `node qa-answer-engine.mjs` | 57 / 57 |
| `node qa-integration.mjs` | 82 / 82 |
| `node qa-native.mjs` | 40 / 40 |
| `node qa-home.mjs` | 0 failures |

`qa-audio.mjs` uses only synthetic audio generated by the script (WAV written sample
by sample; broken MP3/M4A/OGG/FLAC/3GP containers; an empty file; a corrupt WAV), a
real Chromium, and real IndexedDB. Full output: `/home/user/qa/audio/results.txt`,
screenshots in the same folder.

---

## 12. APK

- `:app:assembleDebug` → **BUILD SUCCESSFUL in 55 s** (86 tasks, 28 executed).
- Path `android/app/build/outputs/apk/debug/app-debug.apk`
- Size **91,972,247 B (87.7 MiB)** — v1.7 was 48,030,330 B; the difference is the
  Vosk runtime for four ABIs (`libvosk.so` 10.0 MB arm64, 9.0 MB armeabi-v7a, plus
  x86 variants and `libjnidispatch.so`), 597 entries in total.
- SHA-256 `0ba3a3130d89627fb087df837d52ad4d2fa41d1ebbb2145faa9d8ea7437ca655`
- `stripDebugDebugSymbols` reported `libvosk.so` and `libjnidispatch.so` as
  unstrippable, packaged as-is. Per-ABI splits are next work, not silently done.

---

## 13. Implemented but not device-tested

No emulator and no physical device were available. These are **compiled, wired and
packaged**, and are labelled "not device-tested" inside the app where they can be
observed:

1. Vosk recognition of a real recording, in English and in Hindi, and its accuracy.
2. Model download, unpack, verification, rollback and deletion of the archive.
3. `MediaExtractor`/`MediaCodec` decoding of MP3, M4A/AAC, OGG/Opus, FLAC, 3GP, AMR.
4. Microphone capture: start, pause, resume, stop, cancel, level meter, duration.
5. Interruption by an incoming call, and recovery after the activity is killed.
6. Storage-quota behaviour on a genuinely full device.
7. Notification behaviour of a reminder created from a speech proposal.
8. Background-thread behaviour of the `audioWorker` executor under load.

`docs/ANDROID-TESTING-CHECKLIST.md` lists 26 numbered steps with expected results for
each of these.

---

## 14. Limitations and next work

1. **Accuracy is unknown.** Vosk small models are fast, not precise; there is no
   measurement to quote and none is claimed.
2. **One language at a time.** No code-switching, no language detection; the
   transcript names the model used.
3. **No speaker separation.** "Who said this" comes from the words, not from diarisation.
4. **Browser decoding is WAV-only**, stated on every row that cannot be decoded.
5. **Proposals are rule-based.** Ambiguous names, relative dates and soft commitments
   are flagged, but recall depends on the rules; the gap is visible rather than hidden.
6. **APK is large** because of four ABIs of Vosk; ABI splits or a Play Feature Delivery
   module are the obvious next step.
7. **Next work, in order:** device-test the eight items in §13; measure accuracy on a
   handful of real recordings in both languages; then per-ABI packaging, diarisation,
   and punctuation restoration — each only after the previous one is measured.
