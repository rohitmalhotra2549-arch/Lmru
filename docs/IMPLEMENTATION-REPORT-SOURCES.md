# Implementation report — Sources & Connections Centre (v0.9)

**Scope.** One honest place to see, connect, manage, pause and disconnect every
information source LMRU knows about — and to control what was imported from each.
Built on the existing local services and design system; **Supabase was not
connected**, no credentials are ever requested, and nothing claims an Android or
Google capability that this build does not have.

```
npx tsc -p tsconfig.app.json --noEmit     ✅ clean
npm run build                             ✅ 588.45 kB JS (167.44 kB gzip)
                                             114.22 kB CSS (19.11 kB gzip)
qa-sources.mjs                            ✅ 108/108  (0 console errors)
qa-home / qa-refine / qa-functional       ✅ 45 / 68 / 18
qa-memories / qa-ask / qa-timeline        ✅ 91 / 69 / 77
qa-reminders / qa-tasks / qa-voice        ✅ 94 / 64 / 82
qa-flow / qa-empty                        ✅ 0 errors
```

---

## 1. Screens and components created

### Screens

| Route | File | What it does |
| --- | --- | --- |
| `sources` | `src/screens/Sources.tsx` (389) | The centre: honest hero, three live counters, **Sources · Activity · Privacy** tabs, four source groups (17 cards), global-pause banner, confirmation sheets |
| `source-detail` | `src/screens/SourceDetail.tsx` (374) | One source, managed: status, how LMRU reaches it, first-connected and last-import dates, what it reads, permissions, imported items, import / pause / resume / disconnect / delete |

Entry points: **Profile → Sources & connections**, **Settings → Connections → Sources &
connections**, **Home quick action "Sources"**, and the **Home "Connected sources"
tile** (which now counts the real registry instead of a hard-coded `0/5`).

### Components — `src/components/sources.tsx` (966 lines)

`SourceCard`, `StatusBadge`, `SOURCE_ICONS`, `ImportFilesButton`,
`PermissionSheet` (why → request → outcome), `ExplainerSheet` (why a source cannot
connect + what works instead), `LinkSheet`, `ImportedItemsList`,
`ActivityList` + `ACTIVITY_META`, `DangerConfirmSheet` (typed confirmation),
`PrivacyPanel`, `sourceKindLabel`, `groupIcon`.

### Services — all behind the existing registry (`src/services/index.ts`)

| Interface | Local implementation | Storage key |
| --- | --- | --- |
| `SourceRegistry` | `sources/registry.ts` (272) — 17 definitions, 4 groups, zero behaviour | — |
| `PermissionManager` | `sources/permissions.ts` (175) — web answers `unsupported`, plus the pure `describePermissionOutcome()` state machine | — |
| `SourceConnectionManager` | `sources/connections.ts` (354) — derives every status from evidence | `sources.flags`, `sources.pausedAll` |
| `ImportManager` | `sources/imports.ts` (342) — real file/link imports, dedupe index | — |
| `SourceDataRepository` | `sources/data.ts` (109) — origin of every imported record | `sources.items` |
| `ImportHistoryService` | `sources/data.ts` — activity log, capped at 200 real events | `sources.history` |
| `PrivacyControlService` | `sources/privacy.ts` (146) — summary, export, delete imported, wipe | — |
| Native contract | `sources/native.ts` (94) — Android permission/SAF/MediaStore/contacts/calendar bridges + OAuth requirement notes | — |

Every imported memory is associated with its **origin** (`sourceId`), its
**import date** (`importedAt`) and a stable **`externalId`** in
`sources.items` — the record itself stays a normal `Memory`, so Memories, Ask,
Timeline, Reminders and Voice needed no changes.

---

## 2. What genuinely works in this environment (browser)

| Works | Evidence |
| --- | --- |
| **Navigation** from Profile, Settings, Home quick action and the Home tile | `qa-sources` §1, §13 |
| **Honest first-run state** — 17 sources, 0 connected, no sync dates, no import counts | §2 |
| **Real file imports** through the platform picker (documents, downloads, notes, media, manual imports) | §4 — a real `File` becomes one memory with its true name, type and size; plain-text files are actually read |
| **Duplicate prevention** — name + size index; re-importing reports "the duplicate was skipped" | §5 |
| **Pause / resume** a source, **pause everything** from Privacy, and imports genuinely refused with a logged reason | §5, §12 |
| **Disconnect** — stops future imports, keeps everything already imported | §8 |
| **Source management** — view imported items, open them, remove one to exclude it, delete all from that source (with confirmation) | §8, §12 |
| **Activity log** — connected, permission, import started/completed/failed, paused, resumed, disconnected, memory deleted, each with a timestamp and a real message | §11 |
| **Privacy controls** — what LMRU can access, what is imported, pause-all, **export** (real JSON download), delete imported, delete-everything requiring the word `DELETE` | §12 |
| **Partial access is represented**, not faked: sources filled through the picker read "Selected files only" | §9 |
| **Link source** — a pasted address becomes a link memory; invalid addresses are rejected; duplicates skipped | §10 |
| **Persistence** — everything survives a reload, with no duplicates | §7 |
| **Layouts** — 360 px with no horizontal overflow, desktop phone-column | §14 |
| **Home integration** — the tile counts real connected sources | §13 |

The permission state machine itself is unit-tested separately (23 pure-logic
checks via esbuild + node): granted / partial / denied / permanently-denied /
prompt / unsupported each produce distinct copy, the Android settings path, and
the correct "native required" and "picker fallback" flags.

---

## 3. What needs native Android development

Every card that says *Native Android integration required* maps to a contract
that already exists in `src/services/sources/native.ts`:

- **Photos & Screenshots / Videos / Audio** — `READ_MEDIA_IMAGES` / `READ_MEDIA_VIDEO` /
  `READ_MEDIA_AUDIO`, runtime request from a tap, **Android 14 partial media access**
  (`READ_MEDIA_VISUAL_USER_SELECTED`) handled as `partial` + "Selected files only",
  "Don't allow" mapped to `permanently-denied` with a deep link to app settings.
- **Contacts** — `READ_CONTACTS` via `ContactsContract`, read-only, per-source pause.
- **Calendar & Events** — `READ_CALENDAR` via `CalendarContract`.
- **Documents & folders** — Storage Access Framework (`ACTION_OPEN_DOCUMENT` /
  `ACTION_OPEN_DOCUMENT_TREE`) with `takePersistableUriPermission`, released on
  disconnect. **No `MANAGE_EXTERNAL_STORAGE`, no device-wide scanning**, folder
  picking documented as native-only.
- **MediaStore dedupe** — the native import must key on the MediaStore id; the
  web build already proves the model with its `externalId` index.
- A `PermissionManager` / `SourceConnectionManager` implementation registered in
  `ServiceRegistry` — no screen changes required.

Wired into the app: `PermissionManager.status()/request()` answer
`unsupported` on the web, `SourceConnectionManager.connect()` records that in the
activity log, and the UI shows the outcome instead of a fake grant.

---

## 4. What needs future official API / OAuth integrations

| Source | Card says | Requirement recorded in code |
| --- | --- | --- |
| Google Account | "Connect when integration is available" | OAuth 2.0 + PKCE, verified consent screen, server-side token exchange |
| Gmail | "Connect when integration is available" | Gmail API `gmail.readonly`, Google verification for restricted scopes |
| Google Drive | "Connect when integration is available" | Drive API `drive.readonly` / `drive.file` |
| Google Photos | "Connect when integration is available" | Photos Library API `photoslibrary.readonly`, app verification |
| Google Search Activity | "Automatic sync not available" | No public API exists for a user's search history — the supported path is a user-exported file |
| Future integrations | "Coming soon" | Nothing implemented; the card exists for roadmap honesty |

None of these accepts a password, an API key or a token, and no OAuth flow is
simulated. The Search Activity explainer offers what does work today: save a
result link, or import a file you exported yourself (a real file picker bound to
the manual-import source).

---

## 5. Errors, gaps and incomplete work

Bugs found and fixed during this phase:

1. **Dedupe key included `lastModified`.** Some platforms hand the same file a new
   modification time on every pick, so "import the same PDF twice" created two
   memories. The index is now `source | name | size`, and the skip is reported.
2. **Browser URL parsing accepted prose.** Chromium percent-encodes spaces in a
   host, so `"not a url at all"` was stored as `https://not%20a%20url%20at%20all/`.
   `normaliseUrl()` now rejects whitespace, non-http(s) schemes and hosts that are
   not real hostname shapes (proven by 5 unit checks).
3. **A connected card had no import path.** After the first import the card
   switched to Pause/Manage and the picker unmounted. Imports continue from the
   source screen (Manage), which the suite now exercises end to end.
4. **Untested-by-accident events.** Two activity messages ("duplicate skipped",
   "permission request") did not contain the words a user would scan for; the copy
   was rewritten to name the nudge ("permission request for READ_MEDIA_IMAGES…",
   "the duplicate was skipped").
5. **"Connected" was never logged.** A source becoming connected through its first
   real import is now an explicit activity event.
6. **Home tile counted integration statuses, not sources** (a hard-coded `0/5`).
   It now derives from the connection manager (`0/17`, and rises as sources
   connect).
7. **The old "Connected sources" bottom sheet** listed five placeholder rows. It
   was replaced by the centre; `qa-home` was updated to walk the new path rather
   than the UI being reverted.
8. **Badge/title collision** at 430 px pushed names onto two lines; the card header
   now stacks name → status → summary consistently on every card.

Known limitations, stated in the app:

- **No Android permission can be requested in a browser.** Every native card
  stays "Permission required" and the request returns *Native Android integration
  required* — deliberately, permanently, until the Android build exists.
- **No Google/online integration, no OAuth, no credential entry** — those cards
  never leave "Coming soon".
- **No folder picking** (`webkitdirectory` is not offered; picking individual files
  works) and **no background scanning** of any kind.
- **Files are references, not copies.** Only name, type, size and (for plain text)
  the text are stored; deleting a memory never deletes the original file, and the
  UI says so before every destructive action.
- **No automatic re-sync**: Android-style incremental sync needs the native build;
  the web build imports only when the user picks something.
- **Activity is capped at 200 events** and is local-only; there is no server audit
  trail.
- **Bundle** is now 588.45 kB (167 kB gzip) with no code-splitting — the Sources
  screens are the obvious next lazy-load target.

---

## 6. Honesty rules this phase enforces

- A source is `Connected` **only** when records actually imported from it exist
  (or, for Reminders, when real reminder records exist).
- No sync date or import count is rendered without a real import behind it.
- No permission is ever requested outside a tap, and no grant is ever simulated.
- Google cards never claim an account, a scan or a password.
- The activity log contains only events the app wrote; a fresh account shows an
  explicit empty state.
- Deleting anything asks first, says what will happen to the originals, and the
  full wipe requires typing `DELETE`.
