# Implementation report — gallery discovery engine (P27)

**Contract:** #27 · **Phase:** 3 of 17 (Android gallery discovery) · **Delivered:** 15 December 2026 ·
**Build:** `artifacts/lmru-2.3.1-dev.apk` — 45,109,116 B · SHA-256
`12f0402dfee7cf34588a0af0ffb30dd56fd34b7ae1b67977d169c1ddab813c8c` · versionCode 5 ·
`2.3.1-dev-debug` · `arm64-v8a` + `armeabi-v7a`

**What this phase builds:** the eyes. LMRU can now ask Android for the photos it is permitted to see,
page through the whole library without loading it into memory, keep a resumable encrypted index of what
it found, and re-open any one of them on demand.

**What this phase does not build, and must not be described as having built:** OCR of gallery images,
receipt or bill extraction, image classification, embeddings, visual search, any UI for browsing the
index, and any scheduled background scan. A photo indexed by this phase is known by its metadata and
its fingerprint — **nothing in this phase reads what is inside the picture.**

---

## 1. Files created

| file | lines | what it is |
| --- | --- | --- |
| `android/app/src/main/java/com/letmeremindyou/app/bridges/GalleryBridge.kt` | 400 | the only class that enumerates a photo library: permission gate, paged MediaStore query, single-item lookup, bounded byte read, downsampled thumbnail |
| `src/services/native/gallery.ts` | 130 | TypeScript wrapper for the seven Kotlin methods; every failure keeps its code |
| `src/services/gallery/types.ts` | 200 | strict contracts: `GalleryPermissionState`, `GalleryMediaItem`, `GalleryPage`, `GalleryScanState`, `GalleryQueueItem`, `GalleryScanProgress`, `GalleryScanError`, `GalleryProvider` |
| `src/services/gallery/store.ts` | 140 | the sealed index + scan state (through `local/storage.ts`) |
| `src/services/gallery/dedupe.ts` | 150 | SHA-256 fingerprinting, the index decision table, record merging |
| `src/services/gallery/queue.ts` | 110 | bounded queue with retry, cancellation, duplicate-key refusal |
| `src/services/gallery/scanner.ts` | 330 | the incremental scanner: vault/permission/pause gates, keyset resume, one page in memory |
| `src/services/gallery/sync.ts` | 130 | reconciliation: deleted vs revoked vs inaccessible — and never deletion of a memory |
| `src/services/gallery/provider.ts` | 110 | native provider adapter (`GalleryProviderError` keeps the bridge code) |
| `src/services/gallery/fake.ts` | 190 | deterministic MediaStore stand-in for the automated suites (test code, unreachable from screens) |
| `qa-gallery-bridge.mjs` | 175 | **55 checks** — static contract + browser honesty |
| `qa-gallery-pagination.mjs` | 150 | **23 checks** — 0/1/50/51/500 photos, keyset behaviour, mid-scan insertion |
| `qa-gallery-scanner.mjs` | 195 | **38 checks** — lifecycle: initial, partial, resume, pause, cancel, revoke, vault lock |
| `qa-gallery-dedupe.mjs` | 190 | **34 checks** — identity, fingerprints, duplicates, reconciliation |
| `qa-gallery-privacy.mjs` | 165 | **23 checks** — sealing, no bytes stored, no paths, no network |

## 2. Files modified

| file | change |
| --- | --- |
| `LmruNativePlugin.kt` | `GalleryBridge` field + construction, **7 new `@PluginMethod`s**, a shared `respond()` helper, 7 names added to `METHODS`, one import |
| `src/services/native/types.ts` | gallery interfaces (`GalleryMediaItem`, `GalleryCapabilityReport`, `GalleryPageResult`, `GalleryBytesResult`, `GalleryThumbnailResult`, `GalleryBridge`) |
| `src/services/native/index.ts` | `gallery` added to `nativeBridges` |
| `src/services/index.ts` | `window.__lmruGallery` extended with the scanner, store, dedupe, reconcile and fake provider (QA surface) |
| `src/services/deviceVerify/catalog.ts` | new **`gallery` phase** with 3 runnable device checks (catalogue is now **61 tests**: 9 automatic, 52 manual) |
| `android/app/build.gradle` | versionCode 5, versionName `2.3.1-dev` |

## 3. Permission architecture reused

Phase 2's ladder (`src/services/gallery/permissions.ts`) is untouched and sits **above** this phase:
`full | partial | picker | denied | permanently-denied | unavailable`. Phase 3 does not re-derive access;
`GalleryBridge.requireAccess()` asks the same `PermissionBridge` for `READ_MEDIA_IMAGES` and only accepts
`granted` or `partial`. On API ≤32 the message is explicit: gallery scanning needs Android 13 or newer,
and this app will not request the all-files storage permission those versions would require.

Permission is therefore checked **four** times per scan: in the TypeScript ladder (UI), in the scanner's
pre-flight, in `GalleryBridge` before every query, and again when a read fails mid-scan.

## 4. GalleryBridge implementation

Seven methods, all behind the same gate:

| method | returns | refuses with |
| --- | --- | --- |
| `galleryCapability` | `supported`, `sdkInt`, `permissionState`, `canQuery`, `partial`, `pageSize`, `maxPageSize`, `maxImageBytes`, `notes[]` | — (it describes, it does not query) |
| `galleryPermissionState` | the three media permission reports | — |
| `galleryCount` | `total`, `exact` | `permission-required`, `unavailable` |
| `galleryQueryPage` | `items[]`, `count`, `nextCursor`, `hasMore`, `pageSize` | `permission-required`, `invalid-argument`, `unavailable` |
| `galleryGetItem` | `item` | `not-found`, `permission-required`, `invalid-argument` |
| `galleryOpenThumbnail` | `dataUri`, `width`, `height`, `bytes`, `sourceWidth`, `sourceHeight`, `downsampled` | `not-found`, `permission-required`, `too-large`, `unavailable` |
| `galleryReadBytes` | `base64`, `sizeBytes`, `mimeType`, `truncated: false` | `too-large` (>12 MB), `not-found`, `permission-required` |

Failures are `call.reject(message, code)`; nothing returns a stack trace, a filesystem path or an id that
the caller did not supply.

## 5. MediaStore query strategy

- `MediaStore.Images.Media.EXTERNAL_CONTENT_URI` only. Never video, audio, `MediaStore.Files`, and never
  the deprecated `DATA` column (the contract suite fails the build if `DATA` appears).
- Projection: `_ID, DISPLAY_NAME, MIME_TYPE, WIDTH, HEIGHT, SIZE, DATE_ADDED, DATE_MODIFIED, DATE_TAKEN,
  RELATIVE_PATH, BUCKET_DISPLAY_NAME`. `RELATIVE_PATH` is read only on API 29+; every column is read
  through a null-safe helper, so a provider that omits one yields `null`, never `0` or `""`.
- Selection is `MIME_TYPE LIKE 'image/%'`, so a non-image that slipped into the images collection is not
  claimed as a photo.
- Content URIs are built with `ContentUris.withAppendedId(EXTERNAL_CONTENT_URI, id)` — from the id, never
  from a path.
- `LIMIT n+1` is appended to the sort order to discover `hasMore` without a second query. This relies on
  the platform MediaStore provider accepting a `LIMIT` suffix (it does); if a third-party provider ever
  rejected it, the query would throw and the caller would see `unavailable` rather than a wrong page —
  documented in the class header rather than silently assumed.

## 6. Pagination strategy

**Keyset, not offset.** The cursor is `"<dateAdded>:<mediaId>"`, and the next page selects
`(date_added < ?) OR (date_added = ? AND _id < ?)`, ordered `DATE_ADDED DESC, _ID DESC`.

Why it matters: with `LIMIT/OFFSET`, saving a screenshot while a scan runs shifts every later row by one,
and the scan silently re-reads a photo and skips another. The pagination suite inserts a photo between
page 1 and page 2 and asserts zero repeated rows.

Bounds: page size 1–200 (default 50), one page in memory at a time, no offsets anywhere in the codebase.

## 7. Native method count

**73 → 80** `@PluginMethod` functions. TypeScript call sites: **79** (the 80th is `bridgeInfo`, which the
status screen calls through a different path). `scripts/verify-native-contract.mjs`:

```
✓ native contract holds
  · TS calls 79 native methods
  · Kotlin exposes 80 @PluginMethod functions
  · Kotlin declares 8 permission aliases; 2 are used
  · Manifest declares 10 permissions, all accounted for
  · 80 methods, 21 TS modules, 1 plugin
```

The script fails the build if a Kotlin method has no TS caller ("dead native code"), if a `METHODS` entry
has no `@PluginMethod`, or if a manifest permission has no alias.

## 8. Queue implementation

`GalleryQueue` is deliberately small, because the bottleneck is permission and crypto, not CPU:

- refuses a job whose key was already accepted (`skippedDuplicates`) — a page cannot be processed twice;
- retries once by default, reporting every failure to `onError` with the attempt number;
- `cancel()` stops at the next job boundary, never mid-write;
- `reset()` for a new scan.

The scanner adds one page's records to the in-memory index and writes **once per page** — sealing 50
times per page would be 50× the AES-GCM work for the same bytes.

## 9. Deduplication strategy

Two identities, kept separate on purpose:

- **media id** — the index key (`m<id>`), stable per device;
- **fingerprint** — SHA-256 over the whole file, computed with `crypto.subtle` from the bytes the native
  bridge returned, and only when it read the whole file.

The decision table (`decideIndexAction`) is: no record → **create**; previously deleted/revoked →
**reappear**; both fingerprints known and equal → **skip**; both known and different → **changed**; no
fingerprint but same size *and* mtime → **skip** (a heuristic used only to avoid work, never asserted as
proof of sameness); otherwise **update**.

A file larger than the 12 MB read cap has **no fingerprint** and is recorded as
`fingerprintKind: 'unavailable'`. A partial hash is never labelled SHA-256.

Same pixels under two ids (a copy, a rename, a re-import) stay two gallery rows — they *are* two gallery
entries — but the later one carries `duplicateOf: <firstMediaId>`, so anything derived later is created
once.

## 10. Encrypted index

`gallery.index` and `gallery.scan`, written through `local/storage.ts` — the same sealing seam as
memories, documents and the intelligence layer. When a vault exists the value on disk is an
`lmru.v2.` AES-256-GCM envelope; while the vault is locked `read()` returns nothing and `write()` refuses,
so a locked vault both hides the index and stops the scan.

Record contents: media id, content URI, the eleven metadata fields, fingerprint + kind, status,
`duplicateOf`, first-discovered and last-checked timestamps, and an optional `{code, message, mediaId}`
error. **No bytes, no thumbnail, no OCR text, no filesystem path.**

## 11. Privacy verification

Checked by `qa-gallery-privacy.mjs` (23 checks): the stored index is an envelope and not JSON; a canary
filename and canary album name do **not** appear in raw storage; no record contains `base64`, a data URI,
a thumbnail, OCR text, `/storage/`, `/data/data/` or `file://`; every reference is a `content://` URI; a
locked vault exposes zero rows; revocation marks rows `revoked` and deletes none; and **zero requests left
the dev server origin** during the whole run.

## 12. Automated test results

| suite | checks | result |
| --- | --- | --- |
| `qa-gallery-permissions.mjs` (P26) | 48 | 48 pass |
| `qa-gallery-bridge.mjs` | 55 | 55 pass |
| `qa-gallery-pagination.mjs` | 23 | 23 pass |
| `qa-gallery-scanner.mjs` | 38 | 38 pass |
| `qa-gallery-dedupe.mjs` | 34 | 34 pass |
| `qa-gallery-privacy.mjs` | 23 | 23 pass |
| **gallery total** | **221** | **221 pass, 0 fail** |

The suites caught three defects during development, each fixed rather than worked around:

1. a `partial` permission report on **API 33** was accepted as partial access on a version that has no
   partial access (P26 ladder — fixed by requiring API 34+);
2. the MediaStore fake served `getItem` without checking permission, which made "revoked" unreachable —
   the *fake* was wrong, and it is now as strict as the bridge;
3. the fake returned items that had been "deleted" from the library, so deletion could not be tested —
   fixed by reconciling against a library that no longer contains them.

## 13. Regression results

Every `qa-*.mjs` suite was re-run, in one loop, against a freshly started dev server:

```
49 suites run · 49 returned exit code 0 · 2,173 assertions passed · 0 failed
```

That is the whole directory (`qa-*.mjs`), i.e. the 43 suites of the previous baseline plus the 6 gallery
suites (5 new this phase + `qa-gallery-permissions.mjs` from P26). `qa-device-verify.mjs` passes with the
enlarged 61-test catalogue (9 automated / 52 manual). No existing assertion was weakened, edited or
skipped; the only files edited in an existing suite during this phase were two assertions in the *new*
gallery suites, both of which had encoded a wrong expectation (see §12).

**One regression failure occurred and is worth recording, because it was not a code defect.** The first
attempt at this run — on a Vite dev server that had been up for four hours while ~30 source files were
written — reported `qa-calendar.mjs` failing with
`Cannot read properties of undefined (reading 'eventId')`. The seed data was written through a module
instance that the page had *also* loaded a second time: `calendar.proposals()` read one in-memory index,
the test wrote to another. Bisecting the phase's own imports (gallery module graph, native gallery
bridge, services barrel) changed nothing; restarting the dev server cleared it, and the suite then passed
61/61 on both the standalone run and in the full loop. Conclusion: a long-lived Vite server with a
re-written module graph can end up holding duplicate module instances. **Restart the dev server before a
full regression run** — the app was never at fault, and no test was changed to accommodate it.

## 14. TypeScript result

`npx tsc -p tsconfig.app.json --noEmit` → clean, 0 errors.

## 15. Lint result

`npx oxlint src` → **75 warnings, 0 errors** (unchanged from P25; the new files add no warnings).

Running oxlint over the whole repository instead of `src` finds 116 warnings, the extra 41 all in the
`qa-*.mjs` browser suites (long scripts, deliberate unused fixtures). The project gate is `src`. Every
warning is a warning the project already carried; 0 errors either way.

## 16. Production build

`npx vite build` → success. Bundle contains the gallery modules (`galleryQueryPage`, "Gallery discovery"
present in the shipped JS).

## 17. APK size

**45,109,116 bytes** (43.0 MiB) — 1.1 MB larger than the P26 build, entirely the new Kotlin bridge and
TypeScript modules; the native libraries and assets are unchanged.

## 18. SHA-256

`12f0402dfee7cf34588a0af0ffb30dd56fd34b7ae1b67977d169c1ddab813c8c`

`artifacts/lmru-2.3.1-dev.apk` · `com.letmeremindyou.app` · versionCode **5** · `2.3.1-dev-debug` ·
minSdk 23, targetSdk 35 · `arm64-v8a`, `armeabi-v7a` · debug-signed (`CN=Android Debug`).

## 19. Physical-device verification

**NOT VERIFIED — no phone and no emulator are available in this environment.** Every row below is
**class E** (`docs/DEVICE-VERIFICATION-STATUS.md` §1). Compiling is not evidence, and a fake MediaStore is
not a real gallery.

| # | what must be proven | status |
| --- | --- | --- |
| 1 | the APK contains the new bridge | **D** — the Kotlin compiles and the methods are in `METHODS`; verified by build, not by running |
| 2 | the APK installs over 2.3.0-dev and keeps data | **E** |
| 3 | the photo permission dialog appears on first scan | **E** |
| 4 | MediaStore returns actual gallery records | **E** |
| 5 | more than 50 records paginate with no repeats | **E** (keyset logic is proven against a fake; the provider's real `LIMIT` behaviour is not) |
| 6 | hundreds of photos enumerate without OOM | **E** |
| 7 | a thumbnail URI renders in the WebView | **E** |
| 8 | revocation stops a scan mid-flight | **E** (logic proven; the real SecurityException path is not) |
| 9 | a scan survives app restart | **E** |
| 10 | pause/resume behave under a real Doze/backgrounding | **E** |
| 11 | a locked vault blocks access | **E** (browser vault proves the seam, not the Keystore path) |

The three `gallery.*` checks added to Profile → Device verification are exactly the ones a tester can run
today with no gallery UI: the permission dialog, Android 14 "Select photos", and "revoking breaks
nothing".

## 20. Classification of every claim in this report

| claim | classification |
| --- | --- |
| Kotlin bridge compiles, 80 methods, contract holds | **compile-tested** |
| keyset pagination returns each row once, in order | **mock-tested** (deterministic fake provider) |
| scan resumes from a cursor, pauses, cancels, stops on revoke | **mock-tested** |
| a locked vault hides and blocks the index | **implemented and automated-tested** (browser vault) |
| index is sealed at rest, no bytes/paths/OCR stored | **implemented and automated-tested** |
| revocation ≠ deletion | **implemented and automated-tested** |
| real MediaStore enumeration on a phone | **not verified** |
| thumbnail rendering in the WebView | **not verified** |
| surviving a real app restart on device | **not verified** |
| reading image *contents* (OCR, classification, visual search) | **not implemented** — deliberately out of scope for this phase |
| background/scheduled scanning | **not implemented** |
| 49 suites / 2,173 assertions pass after this phase | **implemented and automated-tested** (headless Chromium) |
| the same on a physical Android device | **not verified** — no device, no ADB in this environment |

## Known limitations

1. **Android 13+ only.** On API ≤32 gallery scanning is not offered at all, because it would need
   `READ_EXTERNAL_STORAGE`, which this app refuses to hold. The picker still works everywhere.
2. **`LIMIT` in the sort order.** The platform provider accepts it; a non-standard provider that does not
   would surface as `unavailable` rather than a wrong page.
3. **Fingerprints are opt-in** (`fingerprint: true` in the scan options) because hashing reads every byte
   of every photo. The default metadata scan stores ids and fingerprints already computed, nothing more.
4. **No OCR, no classification, no embeddings** — a photo is `indexed`, not `understood`.
5. **No UI.** The index exists and is testable through the QA facade, but no screen shows it yet; the
   control centre is a later phase.
6. **No scheduling.** Scanning happens only when something calls `runScan()`; there is no WorkManager job
   and no promise of continuous monitoring.
7. **Deletion detection is batched,** not continuous: `reconcileIndex` checks up to `batchSize` stored ids
   per call, so a large library is reconciled over several passes.
8. **Photos under 12 MB only for bytes; no cap on metadata.** A 40 MB raw photo is indexed by id and
   metadata but never read, so it can never be fingerprinted or (later) OCR'd until the cap changes.

---

*Next phase belongs to OCR and receipt understanding — this phase deliberately stops at "I know this
photo exists, I can open it, and I have not looked inside it."*
