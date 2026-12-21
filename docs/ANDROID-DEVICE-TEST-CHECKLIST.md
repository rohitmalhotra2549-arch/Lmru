# LMRU Phone-Wide Search — Android Physical-Device Checklist

**Status at audit:** All G1–G12 are **NOT RUN**. The workspace had no `adb` executable/device; `adb devices -l` returned `command not found`. Android Gradle compilation was blocked before app Kotlin compilation because the installed Java 21 toolchain lacked `javac`. No claim of physical Android readiness is made here.

## Test discipline and evidence labels

Record each result separately as one of:

- **Automated source/contract** — static checks, not Android runtime.
- **Browser/fake** — JS logic with fake MediaStore/provider/file input; no phone files or Android permission dialogs.
- **Web build** — TypeScript + Vite only.
- **Android compilation** — Gradle/Kotlin compile; still not device execution.
- **Physical Android** — actual handset/emulator, installed build and OS dialogs/data. Only this can mark G1–G12 PASS.

Do not use genuine personal files that should not be exposed in a screenshot. Use a small test set the tester owns or has permission to use. Do not run destructive vault/data deletion tests on a user's only data. Never paste proxy tokens, passphrases, private file contents, or full SAF URIs into bug reports.

### Environment record (fill before testing)

| Field | Value |
|---|---|
| Date/time and tester | |
| Device model / manufacturer | |
| Android version / API | |
| LMRU versionName/versionCode / commit | |
| Install source (APK/build) and SHA-256 | |
| Vault mode (off / Keystore / app-lock) — no passphrase | |
| Permission state before test | |
| Network state (Wi-Fi/unmetered/offline) | |
| Test dataset description/count (no personal names) | |

> Do not mix results from different APK revisions. Use one identified APK for G1–G12. Until a successful Gradle APK is built from the audited revision, record the tested APK hash/revision and note any source mismatch.

## G1 — Gallery permission request and state

**Purpose:** establish that the app asks only on user action and reports the OS result honestly.

1. Install/open the identified build and navigate Profile → Phone gallery.
2. Before tapping an access action, confirm Android Settings has no newly granted photo permission and LMRU has not opened a dialog automatically.
3. Tap the gallery access/request button; capture whether OS dialog appears and its exact options (redact account/device identifiers).
4. Choose deny once. Return to LMRU; verify it says scanning is blocked and does not show `0 photos` as if the library were read.
5. Tap request again and allow; record the Android permission status and LMRU's reported scope.

**Pass:** prompted only from tap; denied state remains blocked; granted state agrees with Android Settings.
**Result:** NOT RUN — fill: ______  **Evidence ID:** ______

## G2 — Selected-photo / partial access

**Applies to:** Android 14/API 34+ (and later versions with selected-photo behavior).

1. Reset LMRU's photo permission in Android Settings.
2. Request access and choose “Select photos”/partial access.
3. Select a known small set (at least 2 images) from the system dialog.
4. Scan from Gallery and compare count/metadata to the selected set only.
5. Return to Android Settings, change the selected set (remove one/add another), reopen LMRU and rescan.
6. Confirm no unselected image appears and previous results reflect changed access without claiming full-gallery coverage.

**Pass:** UI reports partial/selected scope, queries only selected items, and refresh honors changes.
**Result:** NOT RUN — fill: ______  **Evidence ID:** ______

## G3 — Full-gallery access where supported

**Applies to:** API 33+ with full `READ_MEDIA_IMAGES` granted. API ≤32 is intentionally picker-only in this build and must not be counted as a failure of a full-grant flow that is not offered.

1. Prepare a controlled library with known images/screenshots and varied dates/folders.
2. Grant full photo access on a supported OS and open Gallery.
3. Compare LMRU's reported MediaStore count to Android's visible library or a trusted test inventory; record partial-access/hidden-folder differences.
4. Start a bounded scan and verify it does not prompt for unrelated contacts/audio/calendar permissions.

**Pass:** permission scope matches OS; scan is gated until access exists; result copy does not imply unsupported access.
**Result:** NOT RUN — fill: ______  **Evidence ID:** ______

## G4 — MediaStore pagination and scanner checkpoint

1. Use a controlled image library large enough for at least three pages (>400 items if page cap remains 200; Gallery UI currently caps one tap at 500).
2. Start scan, record page/item counters, total MediaStore count, and final status.
3. Ensure no repeated/omitted items across page boundaries; test same `DATE_ADDED` for several items if possible.
4. Start another scan. Confirm duplicate rows are not added; metadata-only path should use stable ID and size/mtime heuristics.
5. Start a scan and tap Pause; close/reopen LMRU; resume. Verify last committed cursor is honored and no records disappear.
6. Start another scan and tap Cancel. Current code has a known mismatch: after cancellation it stores `cancelled`, but resume code only resumes `partial`/`paused`; verify the new run restarts and record as **known defect** until Prompt 32 fix lands. Do not call it a pass for resume.
7. Repeat after the checkpoint fix; only then require cancel → restart from committed cursor.

**Pass after fix:** paging count, no duplicates, pause/cancel checkpoint recovery, clear final/partial status.
**Result:** NOT RUN — fill: ______  **Evidence ID:** ______

## G5 — Photo metadata and thumbnail access

1. Use images with known dimensions, MIME type, file sizes, added/modified/taken dates and two different folders/buckets.
2. Scan and inspect LMRU's Gallery index details; compare each available field to Android/source metadata. Record `null` where the source omits a field; do not substitute zero or guessed dates.
3. Request/open a thumbnail and verify correct image and reasonable downsampled size.
4. Open full image only through original authorized URI/MediaStore item; confirm index does not contain base64 bytes or copied originals.
5. If testing `readBytes`, use a small test image and confirm >12 MB behavior is refused as designed. Avoid logging the actual image payload.

**Pass:** all fields match source or are honestly absent; original opens while permission remains; no full media copied to index.
**Result:** NOT RUN — fill: ______  **Evidence ID:** ______

## G6 — Permission revocation and source loss

1. Scan a controlled set and verify metadata is present.
2. Revoke full or selected photo permission in Android Settings; for partial access, remove one test photo from selected set.
3. Reopen LMRU and refresh/reconcile. Search/browse must not open unauthorized items or continue claiming full coverage.
4. Confirm old index rows are marked inaccessible/revoked/limited as appropriate; do not delete original photos or their LMRU records automatically.
5. Regrant access and verify previously selected/currently accessible items can be reconciled safely.
6. For SAF, revoke/remove a selected document grant or move/remove the source. Verify typed missing/revoked state; no false empty file and no data loss.

**Pass:** permissions are rechecked, access errors are explicit, index state changes without destructive source actions.
**Result:** NOT RUN — fill: ______  **Evidence ID:** ______

## G7 — App restart and scan checkpoint recovery

1. Begin a multi-page scan, pause after at least one committed page, swipe LMRU away from Recents, and reopen.
2. Confirm checkpoint and encrypted metadata remain; resume from last committed cursor, not from a fake “complete” state.
3. Reboot the device while a scan is paused (not while a page write is in progress if avoidable); reopen and inspect state.
4. Repeat while vault is locked (if enabled): index must not be readable/writable; unlock should resume only after user action.
5. Force-stop is distinct from normal process death and may prevent background work; record exact behavior and do not promise restart execution while force-stopped.

**Pass:** durable state recovers truthfully; no silent truncation or false completion.
**Result:** NOT RUN — fill: ______  **Evidence ID:** ______

## G8 — Android document system picker / SAF folder picker

1. From Documents, tap import and select one test PDF, one DOCX, one TXT/Markdown, and multiple files if supported.
2. Verify `ACTION_OPEN_DOCUMENT` returns real names/MIME/size/URI and read-only persistable grant status.
3. Tap folder picker only if exposed in the tested UI/build. Confirm selected folder grant persists after restart. Current audit found no production UI callsite and no child enumeration; expected current result is **grant only, no searchable folder contents**.
4. Test a provider that denies persistable access if available (cloud/third-party Documents provider); LMRU should report the limitation.
5. Confirm no broad storage permission is requested and no path traversal occurs.

**Pass for existing file picker:** selected file is readable with explicit source grant. Folder search is not passable until traversal is implemented and authorized.
**Result:** NOT RUN — fill: ______  **Evidence ID:** ______

## G9 — DocumentBytesBridge, parsers and result references

1. Import an unencrypted selectable-text PDF under 64 MB; confirm extracted text and page references.
2. Import a DOCX with known paragraph text, a TXT and a Markdown file with headings; compare extracted text/title.
3. Import an empty, malformed, password-protected PDF and a file larger than configured cap; expect an honest failure/unsupported notice, not successful empty text.
4. Test a provider URI that becomes unreadable between metadata and byte read. Verify typed failure and no partial parse as a valid result.
5. Confirm indexed result opens the original authorized SAF item, and app does not move/delete it.

**Pass:** supported extracts match known corpus; unsupported conditions are explicit; source remains unchanged.
**Result:** NOT RUN — fill: ______  **Evidence ID:** ______

## G10 — OCR on actual photos and scanned PDFs

1. Use a controlled photo of a printed bill with clear Latin text; import it through the current Documents flow.
2. Compare OCR text, block positions/confidence if available, and recognizable key phrases. Record language and lighting/rotation.
3. Import a scanned PDF with at least two pages; verify per-page OCR/page numbers, and test selective page reprocessing.
4. Include a Hindi/Devanagari sample to verify current script limitations; do not infer support from Latin-model capability.
5. Confirm airplane mode/offline use still recognizes text (bundled on-device model) and no network requests/media uploads occur.
6. Do **not** expect the current Gallery scan to OCR photos; this feature is not wired into that path yet.

**Pass:** local OCR works offline on supported inputs and limitations/errors are visible.
**Result:** NOT RUN — fill: ______  **Evidence ID:** ______

## G11 — Encrypted index and persistence

1. On Android, enable/inspect the vault status. Do not record keys, passphrases or biometric data.
2. Index test photo metadata and import a test document with recognizable sentinel text (e.g. a generated, non-personal random phrase).
3. Lock LMRU (if app lock enabled), restart app, and verify locked screens do not expose OCR/extracted content or decrypted search results.
4. Use a forensic-safe test build/device inspection only: verify IDB sealed row payloads for protected stores contain envelopes/ciphertext and only opaque keyPath IDs remain outside; do not extract real user data.
5. Unlock; verify index/search content returns and result source refs still work. Rotate keys only on a disposable test profile and verify records remain readable.
6. Browser-only vault-off behavior is not evidence of Android encryption; browser vault must be explicitly enabled.

**Pass:** protected rows remain unreadable while locked and correctly restore after unlock; original files remain unchanged.
**Result:** NOT RUN — fill: ______  **Evidence ID:** ______

## G12 — Search result accuracy (current baseline and future acceptance)

### Current baseline (existing build)

1. Save a controlled test photo to the gallery and scan it.
2. Search Memories/Global Search and Ask AI for its unique filename. Current expected behavior: gallery-only item is **not** a unified search hit; app must not invent a photo result. Record this as a product gap, not an Android runtime failure.
3. Import the same style of test document into Documents; ask a question grounded in its extracted text. Confirm Ask AI surfaces only imported searchable document evidence and appropriate citations.
4. Search a query outside authorized/available content. Confirm response distinguishes “not indexed/no permission” from “no matches.”

### Future acceptance after unified search ships

Use a pre-labeled local dataset containing at least 20 photos (including black-shirt/red-shirt controls and date variation), 10 screenshots (one bill plus visually similar controls), 10 PDFs/docs (certificate, resume, unrelated files), duplicates, one revoked source, and selected-folder examples.

- Exact date windows: ≥95% of eligible photo/document items included, zero out-of-scope date results in the labeled set.
- Filename/OCR exact phrase: ≥90% top-3 recall on supported text, with OCR source/confidence shown.
- Visual-tag category: measure top-5 recall and false positives against labeled clothing/object items; do not ship a “black shirt” claim without published internal threshold and device performance test.
- Partial permissions: zero unselected results.
- Source revocation: zero attempts to open inaccessible items without reporting the grant issue.
- Ambiguous query: targeted clarification rather than confident fabricated result.
- Claude disabled/offline: local search still returns the same candidates; no media network transfer.

**Current status:** NOT RUN. Unified gallery search and visual tagging do not exist yet.
**Result:** ______  **Evidence ID:** ______

## User/device handoff steps

Arena cannot run these physical cases in the current environment. Once a build from the intended revision is available:

1. Install one identified APK on a test Android phone. Record version, commit and SHA-256.
2. Open Profile → **Device verification** to collect the app's own capability/permission report; this is diagnostic evidence, not a substitute for each test above.
3. Start with G1–G6 and G8–G10; attach screenshots of LMRU's result plus the related Android Settings permission screen where relevant. Blur personal files and account identifiers.
4. Send the Environment record and the G-number results with codes/messages only. Do not share proxy access codes, vault secrets, full URIs, real document text or private photos.
5. Keep each failed/untested case marked **NOT RUN** or **BLOCKED**; do not convert build success into device pass.
