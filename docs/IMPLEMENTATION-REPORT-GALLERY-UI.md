# Implementation report — phone gallery in the app (P28)

**Contract:** #28 · **Phase:** 4 of 17 · **Delivered:** 15 December 2026 ·
**Build:** `artifacts/lmru-2.4.0-dev.apk` — **45,121,574 B** · SHA-256
`92c4f664eb4b22b71ae4e6a2e42d3af248f1ba79c8c699823ee102af313cc26f` · versionCode **6** ·
`2.4.0-dev-debug` · `arm64-v8a` + `armeabi-v7a` · debug-signed.

**What this phase delivers:** the gallery engine from #27 is now reachable from the app a person actually
uses. There is a phone-gallery screen with the access ladder, MediaStore's own count, a discovery run you
start yourself, pause, resume and cancel, and a separate ledger for the photos you pick. The **Add a
memory** chooser and the **Ask AI paperclip** both lead there.

**What it does not deliver, and must not be described as delivering:** reading inside a photograph. No
OCR, no classification, no embeddings, no visual search, no receipt extraction. A photo in this build is
**listed**, not understood. Nothing is scheduled, nothing runs with the app closed, nothing is uploaded,
and no external AI provider is connected.

---

## 1. Phase 1 — audit, before touching anything

| # | What was inspected | Finding that shaped the work |
| --- | --- | --- |
| 1 | `android/.../bridges/GalleryBridge.kt` | Complete since #27: `contentUriFor()`, keyset pagination on `(DATE_ADDED, _ID)`, `MAX_IMAGE_BYTES = 12 MB`, downsampled thumbnails, no `DATA` column. **Nothing needed to change.** |
| 2 | The seven `@PluginMethod`s (`galleryCapability`, `galleryPermissionState`, `galleryCount`, `galleryQueryPage`, `galleryGetItem`, `galleryOpenThumbnail`, `galleryReadBytes`) | All registered; the contract script counts 80 methods. **No new native method was added by this phase.** |
| 3 | `src/services/gallery/*` (types, permissions, provider, queue, scanner, store, dedupe, sync, fake) | The scanner already gates on vault → pause → permission → cancel, and returns `partial` rather than pretending. The store already seals through `local/storage.ts`. |
| 4 | **Why the UI could not reach any of it** | There was **no screen, no route and no entry point**. `nativeBridges.media.pick()` existed but had **zero call sites** outside `services/native/`; `galleryBridge` was reachable only from the `window.__lmruGallery` QA facade. |
| 5 | Reuse vs. rebuild | Reuse. `services/gallery/ui.ts` only *reads* existing modules — the permission ladder, the bridge, the scanner. No second gallery engine, no second plugin, no new Kotlin. |

Two audit facts deserve naming:

* **The paperclip was not broken** — it opened a real "Attach to a memory" sheet with photo / document /
  note rows. It simply had **no path to the phone gallery**, and its photo row fell back to a plain
  `<input type="file">`. This phase adds the gallery row instead of replacing what worked.
* **`Browse library` was already correct.** It navigates to `memories` — LMRU's own library. It is
  untouched, and a check in the new suite asserts it still lands there and not on the gallery.

## 2. Phase 2 — the entry points

| Entry | Where it lives | What it does |
| --- | --- | --- |
| **Import from phone** (`data-testid="choice-phone-gallery"`) | Add a memory → first row, above the seven capture types | Opens the gallery screen |
| **Import from phone** (`data-testid="attach-phone-gallery"`) | Ask AI → paperclip → sheet | Opens the gallery screen; the three existing rows stay |
| **Phone gallery** (`data-testid="profile-phone-gallery"`) | Profile → list | Opens the gallery screen |
| **Import from phone** (`data-testid="gal-import-cta"`) | The gallery screen's footer | Opens Android's picker directly |
| **Choose photos** (`gal-pick`) | Gallery → Gallery access card | Android's photo picker, multi-select |
| **Allow gallery access** | Gallery → Gallery access card | The `READ_MEDIA_IMAGES` request: one tap, never on mount |
| **Android settings** (`gal-settings`) | Gallery → Gallery access card | `openAppSettings`, so a `permanently-denied` user has a way out |

`Browse library` (Ask empty state) is unchanged and still opens `memories`.

## 3. Phase 3 — the Gallery screen

`src/screens/Gallery.tsx` (529 lines), `src/services/gallery/ui.ts` (196 lines, the controller) and
`src/services/gallery/imports.ts` (141 lines, the picked-photo ledger).

The rule the screen is built around: **never show a number the phone did not give.**

| Requirement | How it is met |
| --- | --- |
| Total discoverable photos and screenshots | `galleryCount` via `nativeBridges.gallery.count()`. When the provider refuses, the tile shows **`—`** and the reason is printed under it. The label reads "photos LMRU can see (screenshots included)" — MediaStore gives no separate screenshot total, so none is invented. |
| Scan progress | `items processed`, `pages read`, `already known`, fed by the scanner's own `onProgress`. |
| Pause / resume / cancel | `pauseScan()` / `resumeScan()` / `cancelScan()` — the #27 control surface, not a reimplementation. |
| Last scan status | `SCAN_STATUS_COPY[status]`: seven statuses, one sentence each, including `partial` = "Stopped early. Run again to continue from where it stopped." |
| Permission status | `ACCESS_LABEL[access.level]` + the ladder's own `reason` + the capability line (`Android 34 · can query the gallery · selected photos only`). |
| What is being processed | A "What is not happening" card: no upload, no copy, no reading inside the image, nothing while the app is closed. |
| No invented counts or fake items | The suite greps the rendered screen for `sample photo`, `demo photo`, `img_0001`, `example.jpg`, `placeholder`, and asserts the counters start at `0`/`—` on a fresh install. |

A run is bounded at **500 items** and the screen says so; the cursor survives, so the next run continues.
The bound is deliberate — an unbounded first scan of a 40,000-photo library looks like a hang.

## 4. Phase 4 — secure integration

| Requirement | How it is met |
| --- | --- |
| Existing encrypted store | The index (`gallery.index`) and the new ledger (`gallery.imports`) are written through `services/local/storage.ts`, the app's single sealing seam: with a vault they are AES-256-GCM envelopes, and while the vault is locked reads return empty and writes are refused. |
| No copying of gallery images | The ledger stores URI, name, MIME type, size, timestamp and `bytesStored: false`. **No base64, no thumbnail, no file path** — the suite scans every `gallery`-prefixed stored value for `data:image`, `/storage/` and `file://`. |
| No upload, no external AI | No new network path exists; the suite fails if any request leaves `127.0.0.1`. |
| Selected-photo vs full access | `READ_MEDIA_VISUAL_USER_SELECTED` on API 34+ is `partial` and is **never** rendered as full; below API 33 the app offers the picker only, because it refuses to declare `READ_EXTERNAL_STORAGE`. |
| Denial, revocation, empty gallery, interrupted scan | Denial → reason + Settings. Revocation → ladder re-read on mount and on "Check again"; a scan stops `blocked` with a reason. Empty gallery → `0`, not an error. Interrupted → cursor kept, status `partial`/`cancelled`, never `complete`. |
| Screens and five-tab navigation intact | One route added (`gallery`), not a tab. The suite asserts five `.nav-item`s and that none is named "gallery". |

**One behaviour change outside the gallery, deliberate:** `navigate()` now also sets the active tab when
the destination *is* a tab, so "Browse library" no longer opens Memories while the nav keeps highlighting
Ask. No route, screen or tab was added or removed. Four existing suites encoded the old chooser/attach
counts (7 and 3); they were updated to the new intended counts (8 and 4) in the same change, with a comment
saying why — no assertion was weakened or deleted.

## 5. Files changed

**New**

| file | lines | what it is |
| --- | --- | --- |
| `src/screens/Gallery.tsx` | 529 | The gallery screen |
| `src/services/gallery/ui.ts` | 196 | The screen's controller: one readout, one gate, the scan/pick actions |
| `src/services/gallery/imports.ts` | 141 | Picked-photo ledger (sealed, metadata only, deduped, capped at 500) |
| `qa-gallery-ui.mjs` | 339 | 54 browser checks |
| `docs/IMPLEMENTATION-REPORT-GALLERY-UI.md` | — | This report |

**Modified**

| file | change |
| --- | --- |
| `src/App.tsx` | `gallery` route + lazy chunk |
| `src/store/AppContext.tsx` | `Route` + `openGallery()`; `navigate()` syncs the tab when the target is a tab |
| `src/lib/prefetch.ts` | warms the new chunk like the others |
| `src/screens/AddMemory.tsx` | "Import from phone" row at the top of the chooser |
| `src/screens/Ask.tsx` | "Import from phone" row in the paperclip sheet |
| `src/screens/Profile.tsx` | "Phone gallery" row |
| `src/index.css` | `.gal-*` layout (≈180 lines) |
| `src/services/index.ts` | QA facade: `__lmruGallery.imports.*`, `__lmruGallery.ui.*` |
| `android/app/build.gradle` | versionCode 5 → 6, versionName `2.3.1-dev` → `2.4.0-dev` |
| `qa-memories.mjs`, `qa-home.mjs`, `qa-refine.mjs`, `qa-ask.mjs` | chooser 7 → 8, attach sheet 3 → 4, each with a comment |
| `README.md`, `CHANGELOG.md`, `docs/INSTALL-AND-FIRST-RUN.md`, `docs/DEVICE-TEST-CHECKLIST.md` | this phase |

## 6. Native bridge integration status

| item | status |
| --- | --- |
| Kotlin methods | **80** `@PluginMethod` — unchanged; this phase needed no new native code |
| Gallery methods reachable from the UI | **all 7**: `galleryCapability` + `galleryCount` + `galleryPermissionState` directly, `galleryQueryPage`/`galleryGetItem`/`galleryReadBytes` through the scanner's provider, `galleryOpenThumbnail` through the same provider (not yet shown on screen — see §16) |
| `verify-native-contract.mjs` | ✓ 80 methods · 8 permission aliases (2 used) · 10 manifest permissions · 21 TS modules |
| New permissions declared | **none** |
| Compile-tested vs device-tested | **compile-tested only** — see §14 |

## 7. Permission flow results

**Automated (browser, `qa-gallery-ui.mjs`):** the ladder renders "Not available here" in a browser with a
reason sentence; `Start discovery` is disabled and the disabled control explains itself; `Cancel` exists;
"Android settings" fails gracefully rather than throwing; the picker works end to end.

**Pure ladder (browser, `qa-gallery-permissions.mjs`, 48 checks, unchanged from #26):** every combination
of `READ_MEDIA_IMAGES` / `READ_MEDIA_VISUAL_USER_SELECTED` maps to the right level; API ≤32 never becomes
`full`; `partial` is never presented as `full`; permanent denial is only fixable through Settings.

**On a phone: not run.** The three real dialogs (whole gallery, Android 14 "Select photos", denial) are
device facts and are listed as unverified in §14/§15.

## 8. Test counts

| suite | checks | result |
| --- | --- | --- |
| `qa-gallery-ui.mjs` (new) | 54 | **54 pass** |
| `qa-gallery-bridge.mjs` | 55 | 55 pass |
| `qa-gallery-pagination.mjs` | 23 | 23 pass |
| `qa-gallery-scanner.mjs` | 38 | 38 pass |
| `qa-gallery-dedupe.mjs` | 34 | 34 pass |
| `qa-gallery-privacy.mjs` | 23 | 23 pass |
| `qa-gallery-permissions.mjs` | 48 | 48 pass |
| **whole harness, one run, fresh dev server** | **50 suites · 2,292 assertions** | **0 failures, every suite exit code 0** |

The four count assertions this phase legitimately invalidated were fixed *and re-run individually* before
that final full run, so 2,292 comes from the fixed tree, not the pre-fix one. After the final wording change
on the count tile, `qa-gallery-ui.mjs` was re-run on its own: 54/54.

## 9. What the new suite actually proves

1. Profile → Phone gallery opens the screen.
2. The access level is named, has a reason, and a browser reports "Not available here".
3. The photo count is `—`, not `0` and not an invented number, and the reason is printed.
4. Index / picked / processed counters are `0` on a fresh install.
5. Status reads "No scan has run yet"; last run reads "never"; the resume position is described.
6. `Start discovery` is disabled and explains itself; `Cancel` exists.
7. The four "not happening" statements are on the screen, word for word.
8. The run bound is stated and described as resumable.
9. **The picker, end to end:** Playwright answers the real file dialog, the ledger records exactly one row,
   `bytesStored === false`, no `data:image` and no filesystem path in any stored value, name/type/time present.
10. Picking the same file twice does not duplicate the row.
11. Clearing the ledger empties it and the screen says the photos are untouched.
12. `Browse library` still opens the internal library **and** the nav now highlights Memories.
13. The paperclip sheet has 4 rows, one of which reaches the gallery.
14. The Add-memory chooser shows "Import from phone" by name and reaches the gallery.
15. No placeholder/demo photo text on the screen.
16. Five tabs, none named "gallery".
17. No external network request; no console or page error.

## 10. Gallery UI screenshots

Browser screenshots (430 × 932 at 2×) in `/home/user/qa/gallery-ui/`:

| file | shows |
| --- | --- |
| `01-gallery-screen.png` | The screen: access card, honest `—` count, index counters |
| `02-after-pick.png` | After a real pick: the ledger row with name, type, size |
| `03-browse-library-internal.png` | `Browse library` landing on Memories, not the gallery |
| `04-paperclip-sheet.png` | The attach sheet with the new row |
| `05-from-paperclip.png` | The gallery, reached from the paperclip |
| `06-add-memory-chooser.png` | The chooser with "Import from phone" first |

**Browser screenshots, not device screenshots** — no Android device was available (§14).

## 11. TypeScript, lint, build

- `npx tsc -p tsconfig.app.json --noEmit` → clean.
- `npx oxlint src` → 75 warnings, 0 errors (unchanged; the new files add none).
- `npx vite build` → success; the gallery ships as its own chunk (`Gallery-*.js`, 16.5 kB / 5.2 kB gzip) and
  the built APK's `assets/public/assets/Gallery-*.js` contains the screen's own strings.
- `node scripts/verify-native-contract.mjs` → ✓.

## 12. APK build

`vite build` → `cap sync android` → `./gradlew assembleDebug` (offline caches, JDK 21, local SDK).

Two build-environment facts worth recording, both environmental rather than product:

1. The first attempt stalled for ~25 minutes inside `mergeExtGlobalSynthetics` / `compileDebugJavaWithJavac`.
   Cause: this box has **2 GB of RAM** and I passed `--max-workers=2`, overriding the project's tuned
   `org.gradle.workers.max=1`; the JVM swapped continuously (57 MB free, load average 17).
2. With `--no-daemon --max-workers=1` and `-Xmx768m` the same build finished in **2 m 51 s** — *"BUILD
   SUCCESSFUL, 116 actionable tasks: 29 executed, 87 up-to-date"*. One earlier attempt with `--offline` failed
   only because `com.android.tools.lint:lint-gradle:31.7.2` was not in the cache; without `--offline` it
   resolved and the build passed.

## 13. Fresh APK — path, size, SHA-256

| | |
| --- | --- |
| path | `artifacts/lmru-2.4.0-dev.apk` |
| size | **45,121,574 B** (43.0 MB) |
| SHA-256 | `92c4f664eb4b22b71ae4e6a2e42d3af248f1ba79c8c699823ee102af313cc26f` |
| versionCode / versionName | `6` / `2.4.0-dev-debug` |
| ABIs | `arm64-v8a`, `armeabi-v7a` |
| signing | debug key (sideload only) |
| minSdk / targetSdk | 23 / 35 |
| contains P28 | yes — `assets/public/assets/Gallery-DL03T89n.js` present, "Phone gallery" and five "Import from phone" strings inside |

The previous artefact (`lmru-2.3.1-dev.apk`, 45,109,116 B) was removed from `artifacts/` in the same step,
so exactly one APK ships.

## 14. Physical-device verification: **NOT PERFORMED**

There is **no Android device and no ADB** in this environment. Every device claim in this report is
therefore untested on hardware. The seven steps the prompt asks for are listed as **open**, each with what
the tester must do and what a pass looks like:

| # | Step | Status | What to do / what passing looks like |
| --- | --- | --- | --- |
| 1 | Open Import from phone | **not run** | Install the APK → Add a memory → first row → the gallery screen appears |
| 2 | Grant selected-photo access | **not run** | Android 14+: "Allow gallery access" → *Select photos*; the level must read **"Selected photos"**, not "Whole gallery" |
| 3 | Select photos, verify import | **not run** | "Choose photos" → pick 2 → both appear under "Photos you chose" with name and size; the counter reads 2 |
| 4 | Broader gallery access | **not run** | "Allow gallery access" → *Allow all*; level reads "Whole gallery" and the count becomes a number |
| 5 | Run gallery discovery | **not run** | "Start discovery" → items processed climbs; Pause stops it; Resume continues; Cancel stops it; status is `partial` unless the library finished |
| 6 | Revoke permission, verify safe behaviour | **not run** | Settings → Photos → deny → back → "Check again": level changes, a scan is blocked with a reason, **nothing indexed is deleted and no photo is deleted** |
| 7 | Restart the app, verify scan state | **not run** | Kill and reopen: index count, cursor ("a saved position") and last-run time must survive; status must not reset to "complete" |

`docs/DEVICE-TEST-CHECKLIST.md` carries the same seven steps in tester's language.

## 15. Classification of every claim in this report

| claim | classification |
| --- | --- |
| The gallery screen exists and is reachable from three entry points | **implemented and automated-tested** (browser) |
| `Browse library` still opens the internal library | **implemented and automated-tested** |
| The picker opens and records picks without storing bytes | **mock-tested end to end** — Playwright answers the browser file dialog; the Android picker is the same `pick()` call |
| The screen never invents a count | **implemented and automated-tested** |
| Pause / resume / cancel are wired to the scanner | **implemented and automated-tested** (browser: disabled with reason; the control path is #27's code) |
| Kotlin bridge, 7 gallery methods, 80 total, contract holds | **compile-tested** |
| Index + ledger sealed by the existing vault | **implemented and automated-tested** (browser vault; `qa-gallery-privacy` + the ledger checks) |
| A real MediaStore scan on a phone | **not verified** |
| Android permission dialogs (full / partial / denied) | **not verified** |
| Surviving a real app restart on device | **not verified** |
| Reading inside a photograph (OCR, classification, visual search) | **not implemented** — out of scope for this phase |
| Background or scheduled scanning | **not implemented** |
| Thumbnails rendered from MediaStore in the WebView | **not verified** — the bridge method exists, the UI does not use it yet |

## 16. Remaining limitations

1. **No device test.** Everything above is compile-tested or browser-tested; the seven device steps are open.
2. **Picked photos are not memories yet.** A pick records the file's identity; it does not create a memory,
   because that would need the image bytes — exactly the "read the photo" step this phase does not take.
   The OCR phase is where a pick becomes content.
3. **The count is all images.** MediaStore gives no screenshot total, so the tile says "screenshots
   included" rather than inventing a split.
4. **500 items per run.** A first scan of a huge library needs several runs and reports `partial`.
5. **No thumbnails on screen**, although `galleryOpenThumbnail` exists: a grid means decoding on scroll,
   which belongs with the visual phase.
6. **No exclusions UI.** `store.removeRecord` exists and reconciliation uses it, but a user cannot yet say
   "never index this folder".
7. **Fingerprints stay opt-in and off by default**, so `N of M entries carry a full SHA-256` usually reads
   `0 of M` until a scan asks for them.
8. **Browser-tested, not device-tested, for the "revoke" path**: the suite proves the ladder re-reads and a
   scan is blocked with a reason, but a real revocation can only be performed by Android.
