# LMRU Unified Local Search — Architecture Proposal (Audit-Only)

**Status:** Proposed design; not implemented.
**Prerequisite:** Complete and pass the reliability/device-readiness work in `docs/PHONE-WIDE-SEARCH-AUDIT.md`.
**Rule:** Local retrieval is authoritative. No new search engine or schema migration is part of this document.

## 1. Product and privacy boundary

LMRU should answer phone-content queries by searching only content the user authorized through Android permissions, the system picker, or a separately authorized integration. Media remains on-device for OCR and visual analysis. Claude may be used only when explicitly enabled for text reasoning over a small, retrieved, permission-filtered text excerpt. **Photo/video bytes, thumbnails, unrestricted phone content, raw file paths, and full indexes must never be sent to Claude.**

Android app-private data belonging to WhatsApp, Chrome, or another application is out of scope for generic indexing. A user may share/export data or use a supported official integration; LMRU cannot bypass app sandboxing.

### Current split to preserve during migration

- Gallery metadata: `src/services/gallery/store.ts` (`gallery.index`, `gallery.scan`) via shared local-storage sealing.
- Imported documents: IDB `records`, `content`, optionally `blobs` and `thumbs`; `src/services/documents/{repo,idb}.ts`.
- Memories/intelligence: shared local storage + local memory/semantic indexes.
- Audio/transcripts and contacts/calendar: their own IDB stores and permissioned adapters.

Keep these current stores as source-of-truth during rollout. The unified index is a derived, rebuildable lookup catalog, not a replacement for the repositories or originals.

## 2. Searchable-content capability matrix

Legend: **Current** = exposed by source code; **Partial** = only for selected/imported items or not connected to unified retrieval; **Future** = requires implementation and device validation; **Not available** = platform boundary without integration.

| Capability/data field | Photos | Videos | Selected documents | User-selected folder files | LMRU records |
|---|---|---|---|---|---|
| Stable app item ID | Current MediaStore ID, local to this device; proposed namespaced stable internal ID | Future | Current document ID for imported record; proposed source ID | Future per child URI/identity | Current memory/document ID |
| Authorized source reference | Current `content://` MediaStore URI, permission-bound | Future MediaStore URI | Current SAF URI, persisted grant attempted | Current selected tree URI only; child references future | Current LMRU record reference |
| Original filename | Current where MediaStore provides it | Future | Current on import | Future | Current when present in memory/document metadata |
| Creation/added date | Current `DATE_TAKEN`, `DATE_ADDED` (distinct meanings) | Future | Current import/save date; filesystem/provider creation date not captured by current `UriSupport` | Future | Current record dates, with domain semantics |
| Modified date | Current MediaStore `DATE_MODIFIED` | Future | Not currently captured in SAF metadata (size/name/MIME only) | Future | Current updated/saved dates |
| MIME type | Current | Future | Current on SAF import | Future | Sometimes |
| Width/height | Current for image media | Future | May be inferred from imported image/parser; not a general file index field today | Future | Not general |
| File size | Current MediaStore size | Future | Current when provider reports it | Future | Optional |
| Folder/bucket | Current `RELATIVE_PATH` and bucket name (metadata, not raw absolute path) | Future | Current UI/import source; provider parent not consistently resolved | Future tree-relative folder labels | Optional category/source |
| Extracted text | Not current in gallery index | Future for video sidecar/captions only, if authorized | Current for supported imported PDF/DOCX/TXT/Markdown | Future after traversal and supported parser | Current memory text/transcripts/imported doc text |
| OCR text/page references | Partial: OCR bridge can process a user-imported image, not gallery scan | Future | Partial/current on Android for scanned PDF pages, with page number; not every parser/page guaranteed | Future after traversal | OCR text only if imported/extracted |
| On-device visual tags | Future; no image caption/object/clothing model found | Future | Optional for imported images only | Future | Not core requirement |
| Original content handling | No bytes in gallery index; thumbnail/read bridge available | Future | Existing import parser reads bytes; original persistence is optional | Future | Existing stored record text |
| App visibility | Gallery screen can enumerate images under permission | No video scan currently | Documents import | Folder selection only, no enumeration | Visible in app |
| Search from Ask/global Search | Not connected | Not connected | Ask can search text-available imported docs; not all source files | Not connected | Yes |

**Date semantics:** “Created on” must not be guessed from `DATE_ADDED`. Preserve source-specific fields and label dates accurately. SAF providers may omit date metadata or return no stable modified/created date.

**Other phone content:** audio is user-importable/transcribable, but no broad audio MediaStore index was found. Contacts/calendar require separate permissions/integrations. Installed app discovery is not implemented; package visibility must be narrowly designed. App-private data remains inaccessible absent that app's supported API/export.

## 3. Logical unified index schema (proposed)

Store one compact source row plus an optional separate searchable-text row. Never store original file bytes in this index. Large OCR/parser payloads stay in the relevant existing content repository where possible; the index can point to record/page/block references.

### `SearchItem` logical record

```ts
interface SearchItem {
  id: string;                    // opaque namespaced ID; e.g. media:<device-local-id>, doc:<record-id>
  schemaVersion: 1;
  sourceType: 'photo' | 'screenshot' | 'video' | 'document' |
              'folder-file' | 'memory' | 'audio' | 'contact' | 'calendar';
  sourceKey: string;             // opaque stable identity in the owning repository
  sourceRef: string | null;      // authorized content URI/reference; encrypted at rest
  originalName: string | null;
  mimeType: string | null;
  createdAt: string | null;      // normalized ISO only when source supplies defensible value
  modifiedAt: string | null;
  addedAt: string | null;
  sizeBytes: number | null;
  width: number | null;
  height: number | null;
  durationMs: number | null;     // video/audio if available
  folderLabel: string | null;    // safe display label/relative path; never absolute filesystem path
  bucketLabel: string | null;
  textRef: string | null;       // reference to encrypted text payload/source repository
  textPreview: string | null;    // short local excerpt, encrypted; only if needed for ranking/snippets
  ocrRef: string | null;         // encrypted OCR/page-block payload reference
  visualTags: string[];          // locally generated, versioned, encrypted, nullable in meaning
  visualModelVersion: string | null;
  fingerprint: string | null;   // optional content hash; no partial hash called complete
  indexedAt: string | null;
  lastCheckedAt: string | null;
  indexStatus: 'indexed' | 'stale' | 'missing' | 'inaccessible' |
               'permission-revoked' | 'unsupported' | 'failed';
  sourceAvailability: 'available' | 'grant-expired' | 'permission-missing' |
                     'not-found' | 'unknown';
  extractionStatus: 'not-requested' | 'pending' | 'complete' | 'partial' | 'failed';
  sourcePermissionScope: 'media-full' | 'media-selected' | 'picker-grant' |
                         'folder-grant' | 'lmru-local' | 'separate-integration';
  sourceUpdatedToken: string | null; // e.g. MediaStore mtime/size token for change detection
  errorCode: string | null;         // sanitized code only; do not persist paths/provider secrets
}
```

### `SearchText` logical record

```ts
interface SearchText {
  itemId: string;
  revision: number;
  extractedText: string;             // encrypted; may be absent
  ocrPages: Array<{
    page: number | null;
    text: string;
    source: 'pdf-text' | 'ocr' | 'transcript' | 'memory';
    confidence: number | null;
    blockRefs?: string[];
  }>;
  normalizedTermsVersion: number;
  tokenizerLanguage: string | null;
}
```

### Identity and source lifecycle

- Use **namespaced IDs** to avoid collisions (`media:<opaque-id>`, `doc:<repository-id>`, etc.). A MediaStore numeric ID may change after move/reimport; keep it as a locator and use existing size/mtime/fingerprint mechanisms cautiously.
- A URI is an access reference, not proof that the original still exists. Before opening a result, revalidate the grant/source and update availability. On `SecurityException`, revoked grant, missing MediaStore row, or provider failure, mark the index row accordingly; do not delete the source item or claim it was deleted unless the source confirms absence.
- A SAF tree's provider-specific child IDs and metadata must be treated as opaque. Never derive or store an absolute filesystem path.
- Keep one row per source instance even if duplicate; optionally link duplicates by fingerprint but do not silently collapse user-visible locations.
- Do not persist thumbnails or entire image/video files in search stores. Request thumbnails on demand from MediaStore or existing repository; keep transient buffers bounded and clear them after display/analysis.

## 4. Storage and migration plan (not implemented)

1. **Prerequisite:** establish real-device access behavior and fix scanner checkpoint inconsistency. Freeze existing source schemas during first index iteration.
2. **Propose IDB v4** stores such as `searchItems` and `searchText` (exact store/key-path choices after size/performance tests). Use the existing `src/services/documents/idb.ts` `putRow/getRow` seal boundary and existing vault key IDs; only opaque key-path IDs and deliberate metadata stay visible. Gallery/local-storage index migration must use existing `sealJsonFor('local', ...)`-style ownership, not a parallel encryption system.
3. **Backfill as a derived copy:** gallery records → photo metadata; document repository records → document metadata/text refs; memories → memory refs; later selected folders/audio/integrations. Make each source adapter idempotent with cursor/checkpoint and source revision. Do not delete or rewrite original repositories.
4. **Validate before switching reads:** compare source counts, IDs, MIME/date fields, permission status, and sampled text/page references; verify encrypted round-trip and reopen after restart. Keep read path behind a feature flag until validation.
5. **Dual-read/rollback window:** query old feature-specific paths plus the new index in a controlled internal test; compare results. On migration failure, continue using old source stores. Retain migration state/checkpoint and report failures, never wipe genuine user data.
6. **Lock/revoke behavior:** no plaintext query cache survives lock; clear in-memory inverted index, OCR snippets, visual tags and previews on lock. Permission revocation changes scope/availability, not source deletion. On unlock/regrant, reconcile only the authorized set and resume safely.
7. **Rebuildability:** because the index is derived, provide a safe rebuild that does not alter original files or user memories. Do not offer destructive “reset” as the first recovery path.

### Encryption and data-flow requirements

- Android: use the existing Keystore-wrapped data key and AES-GCM vault; do not introduce a second key store.
- Browser: preserve the existing distinction—vault-off browser storage is not encrypted; do not label it encrypted. On Android use vault APIs for the new index payload.
- No unencrypted `localStorage`, logs, analytics, crash reports, URLs, provider payloads, or temp files may contain OCR text/visual tags/private file names unless protected by existing explicit storage rules.
- Never send image/video bytes, thumbnails, content URIs, whole index rows, or file paths to Claude. Provider-eligible question text and small, retrieved text excerpts only after consent and capability permission.
- Keep original media in the system library and original SAF documents in their provider. Any import/copy behavior remains an explicit existing document setting/action, not part of search indexing.

## 5. Natural-language local-search design

### Retrieval pipeline

1. Normalize the user's query and conversation context locally; parse date windows, content type, filename clues, visual concepts, OCR phrases, and folder hints into optional filters.
2. Search local source adapters/index first. Respect each source's current permission scope and only return items authorized at query time.
3. Rank with explainable features: exact filename/phrase, date-range match, MIME/type, OCR phrase match, local visual tag similarity, folder label, freshness/source availability. Keep the match reason on every result.
4. Validate top result references before opening. Present original item, source label, date semantics, why it matched, and an open/preview action. Never substitute an LMRU memory for an actual file result without labeling it.
5. Use clarification, not hallucination, when required. Suggested starting policy (tune with measured device corpus): ask when required scope/date is ambiguous, permission is partial and the query implies broader scope, no results clear the minimum score, or top candidate scores are too close. Do not return a confident item based only on generic “important”.
6. Only after retrieval and explicit privacy permission may Claude help interpret a text-only candidate summary or formulate a question. Local index remains source of matching and ranking; Claude cannot invent candidates or access unindexed content.

### Query-category behavior

| Query | Local parse/retrieval plan | Clarification / honesty behavior |
|---|---|---|
| “Show photos from last week.” | Resolve “last week” against user locale/time zone and current date; query authorized photo/video date fields; clarify whether `dateTaken` vs `dateAdded` if result semantics materially differ. | If only selected-photo access is granted, say results cover selected items only. If no permission, ask to grant/pick; do not imply empty library. |
| “Find my black shirt photo.” | Search local on-device clothing/color/scene tags; optionally OCR irrelevant. Compare visual model outputs only after model exists. | Today there are no gallery visual tags: respond that visual search is not available yet instead of looking in memories or making a match. Later ask date/person/event when several candidates tie. |
| “Find my 10th certificate.” | Search filenames + OCR/PDF text for certificate, class/grade, board/school/year; use document identity extractor when locally available. | Ask board/year/school if multiple possible certificates or OCR evidence is weak. Cite which locally read text matched. |
| “Find the screenshot with electricity bill.” | Restrict to screenshots where source metadata/bucket indicates screenshot; local OCR search for bill/utility/provider/amount/date terms. | If screenshot identification is uncertain, label candidates. Ask provider/month only if it narrows results. |
| “Find my resume PDF.” | Filter supported PDF MIME/type; filename and local document text for resume/CV; source permission gate. | Ask if multiple resume versions or return labeled candidates sorted by modified/added date. |
| “Find the certificate I downloaded in December.” | Filter document/PDF candidate; search `addedAt`/provider download folder metadata when available and separately preserve source creation date. | Ask which December/year if not resolvable; do not equate filesystem modified date with download date. If source provides no date, say so. |
| “Find that important document.” | Use preceding turn context if unambiguous; search local importance/filename/OCR/document signals. | Ask “What was it about, or roughly when did you save it?” if no reliable prior context or many candidates. Never invent a candidate. |

## 6. Background discovery design constraints

Background indexing is a later milestone and must be a bounded, user-controlled WorkManager job—not continuous polling.

- Use a unique resumable work name and small batches; persist checkpoint after verified page/chunk writes.
- Use `NetworkType.NOT_REQUIRED` for all local work; photo OCR/visual work must not require a network. The user's Wi-Fi preference can be represented as “unmetered network” only if there is a real network-dependent step; do not make local indexing wait for Wi-Fi unnecessarily. If product explicitly wants Wi-Fi-only scheduling, use `UNMETERED` and explain that it may stall indefinitely when no unmetered network exists.
- Offer optional charging and battery-not-low constraints; keep foreground user-initiated scan usable without these conditions.
- Support pause, resume, cancel, app restart, worker retry/backoff and stale checkpoint recovery. Cancellation must not lose last committed page; no duplicate rows on retry.
- Recheck permissions/grants before each page and item batch. A revoked permission stops affected source; preserve encrypted metadata and mark access revoked rather than deleting it.
- Respect Android execution quotas, Doze/App Standby, OEM restrictions, user force-stop, storage pressure and WorkManager's deferrable timing. Never promise a scan begins at an exact time or completes in seconds.
- Screen and notification should show last scan, current source scope, progress, paused/blocked reason, and per-source freshness.
- Never scan while vault is locked; clear decrypted search caches on lock.

## 7. Current gaps and dependencies

Before building this architecture, resolve the items documented in `PHONE-WIDE-SEARCH-AUDIT.md`: physical bridge proof, scanner cancellation checkpoint bug, no gallery-query integration into Ask/Search, no gallery OCR/visual tags, no video index, SAF folder tree has no traversal/callsite, and WorkManager does not index content. Existing repositories should be adapted, not replaced.
