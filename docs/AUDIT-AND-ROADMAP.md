# Let Me Remind You (LMRU) — Application Audit & Feature-Completion Roadmap

**Build audited:** local demo build v0.1.0 · `src/` = 30 TS/TSX files, ~3,210 lines
**Date:** 11 December 2026
**Phase:** frontend-complete-first. Supabase, AI retrieval and native Android integrations are **out of scope** for this phase and are deliberately not configured.

---

## 0. Executive summary

The app now runs end-to-end as a **complete, self-contained frontend experience** backed by a local
service layer. Every navigable screen renders, every listed workflow completes, and all demo content
is labelled as demo.

| Area | State |
| --- | --- |
| App shell, navigation, routing | ✅ Working |
| Entry flow (splash → onboarding → auth) | ✅ Working |
| Memory CRUD + detail + search + favorites + pins | ✅ Working |
| Reminder CRUD + complete + snooze + recurrence roll-forward | ✅ Working |
| Search & Ask (local engine) | ✅ Working, clearly labelled demo |
| Notifications inbox | ✅ Working (in-app only, no push) |
| Profile / Settings / data reset | ✅ Working |
| Provider abstraction (Supabase-ready seams) | ✅ In place — no screens import a provider |
| Automated QA | ✅ 16/16 functional checks pass, 0 console errors |
| Missing screens / unfinished workflows | ⚠️ 17 screens & 11 workflows identified in §4–§5 |
| Supabase / AI / native | ⏸ Deferred by instruction |

**Verdict:** the *spine* of the product is complete and demoable. What remains is **depth**: richer
capture, an editing surface for reminders, organisational tools (tags/collections), permission and
integration priming screens, accessibility hardening, PWA capability, and the tests/docs that make
the seam to Supabase cheap to cross later.

### How to run / verify

```bash
cd let-me-remind-you
npm install
npm run dev            # http://localhost:5173
npm run build          # type-checked production build (passes)
node qa-functional.mjs # 16 functional assertions against the running dev server
node qa-flow.mjs       # screenshot walkthrough -> /home/user/qa/shots
```

---

## 1. Architecture audit

### Layering (as built)

```
src/types/index.ts          provider-agnostic domain types
src/services/interfaces.ts  AuthService, MemoryService, ReminderService,
                            SearchService, NotificationService, IntegrationService
src/services/index.ts       ServiceRegistry — the single swap point
src/services/local/*        localStorage-backed implementations (current phase)
src/store/AppContext.tsx    session, data cache, navigation, toasts
src/screens/*               route-level composition only
src/components/*            ui.tsx (primitives), cards.tsx (domain cards), chrome.tsx (shell)
```

### Rules verified against the code

| Rule | Status | Evidence |
| --- | --- | --- |
| Screens never touch `localStorage` directly | ✅ | only `storage.ts` and `Settings` preference key read/write storage; all domain data goes through services |
| Screens never import a concrete provider | ✅ | screens import `{ services }` from `src/services` only |
| Domain types contain no Supabase/DB shapes | ✅ | `types/index.ts` is pure domain modelling |
| Swapping providers requires zero screen changes | ✅ | registry binds `new Local*Service()`; replace those six lines later |
| UI is mobile-first, centred phone frame on desktop | ✅ | `.app` max-width 430px; `@media (min-width: 768px)` frame fix verified |
| Demo data is visually flagged | ✅ | `isDemo` on every seeded record → `DemoBadge`; auth, Ask and integrations show explicit notices |

### Deliberate architectural decisions to keep

1. **No React Router.** State-based routing in `AppContext` keeps the shell dependency-free. It is
   the right call for a shell that must later become an Android WebView / Capacitor app, but it means
   browser back/forward and deep links are not supported yet (see gap N-3).
2. **History stack in a ref, mutated outside the state updater.** React may invoke updaters twice
   (StrictMode) — pushing inside the updater produced duplicate history entries and a "Back does
   nothing" bug, now fixed.
3. **Demo seeding is first-run only** and namespaced under `lmru.local.`. Clearing local data must
   also clear the onboarding flag (implemented in Settings → Clear all local data).
4. **Integration honesty is a service, not a string.** `IntegrationService` returns
   `connected: false` for every capability with a phase note, so Settings can never claim a
   connection the app does not have.

### Known architectural debt

| ID | Debt | Impact |
| --- | --- | --- |
| A-1 | One `AppContext` holds session + data + navigation + toasts | grows unwieldy past ~15 screens; split into `SessionContext`, `DataContext`, `NavContext` |
| A-2 | No storage schema version | changing `Memory`/`Reminder` shape will silently break existing local data; add `lmru.local.schemaVersion` + migration |
| A-3 | Local accounts share one data store | signing in with a different email shows the same memories; acceptable in demo, must be scoped per `user.id` before any multi-user demo |
| A-4 | No error boundary | a thrown render error blanks the app; add `<ErrorBoundary>` around `Router` |
| A-5 | No async loading states/skeletons | services resolve instantly today; Supabase latency will expose empty flashes |
| A-6 | `Memory.reminderId` field is vestigial | reminders link *to* memories (`Reminder.memoryId`), so the field is unused; remove or use consistently |

---

## 2. Screen inventory

Route names match `Route` in `src/store/AppContext.tsx`.

| # | Screen | Route | State | What works today | Notable gaps |
| --- | --- | --- | --- | --- | --- |
| 1 | Splash | `splash` | ✅ Complete | branding, demo disclosure, used as loading state | no timed transition/animation budget |
| 2 | Onboarding | `onboarding` | 🟡 Good | 4 slides, dots, skip, persisted flag | no Back/swipe, no illustration art, no re-entry |
| 3 | Auth | `auth` | 🟡 Good | sign-in/sign-up toggle, validation, local session | no forgot-password, no show/hide password, no confirm field, no legal links |
| 4 | Home | `home` | ✅ Complete (v0.2) | assistant greeting + live clock, Ask hero, daily briefing, memory overview, recently remembered with 8 filters, upcoming & important with inline completion, 5 quick actions, skeletons, empty states | no pull-to-refresh, no insights/streaks, no swipe gestures |
| 5 | Memories | `memories` | ✅ Complete | search, 7 filters, empty states | no sort control, no tag browser, no bulk actions, chips overflow hint only |
| 6 | Memory detail | `memory-detail` | ✅ Complete | edit sheet, pin, favorite, delete confirm, linked reminders, tag navigation | no share/export/copy, no attachments viewer, no history |
| 7 | Add memory | `add-memory` | 🟡 Good | 5 types, title/content/tags/location, validation | no photo/voice/link capture, no draft autosave, no reminder-on-save |
| 8 | Reminders | `reminders` | ✅ Complete | upcoming/completed tabs, complete, snooze, delete confirm | no per-reminder edit, no snooze choices, no grouping, no filters |
| 9 | Add reminder | `add-reminder` | 🟡 Good | title, details, datetime, 5 frequencies, memory link | no validation of past dates, no repeat-end, no notification preview |
| 10 | Ask AI | `ask` | ✅ Complete (v0.5 assistant) | ask-first screen, keyword search fallback, honest “not AI retrieval” notice, suggestions, recent questions | no result highlighting, no streaming/typing effect (deliberately no fake AI) |
| 10b | Timeline | `timeline` | ✅ Complete (new) | day-grouped history, Upcoming section, Overdue/Completed state chips, filters, tap-through | no month picker, no bulk actions |
| 11 | Notifications | `notifications` | 🟡 Good | list, unread styling, mark one/all read | no generated events, no clear-all, no filters, no deep-link into target |
| 12 | Profile | `profile` | ✅ Complete | avatar initials, stats, shortcuts, sign out, demo disclosure | no edit profile, no avatar, no account deletion |
| 13 | Settings | `settings` | 🟡 Good | notification/privacy prefs, integration status, clear data | toggles are cosmetic; no data export/import, no about/legal, no appearance |

Legend: ✅ complete for this phase · 🟡 functional but shallow · 🔴 missing (see §4).

---

## 3. Verified working workflows (QA evidence)

`qa-functional.mjs` — all pass, 0 console errors:

1. onboarding flag respected → Auth shown
2. sign-up lands on Home with the user's name
3. new memory persists and appears in Recents
4. keyword search filters memories
5. tag chip in detail navigates to Memories pre-filtered by that tag
6. "Remind me about this memory" prefills the reminder's linked memory
7. reminder is created and stored with its `memoryId`
8. user-created records are `isDemo: false`
9. Back from a detail screen returns to a tab screen (nav visible)
10. completing a recurring reminder moves the occurrence to Completed
11. the recurrence rolls forward to a new active occurrence
12. Profile → Favorites opens Memories filtered to favorites
13. tapping a notification marks it read (badge decrements)
14. session + data survive a reload
15. sign out returns to Auth
16. all keys are namespaced under `lmru.local.`

Additional flows verified visually (`qa-flow.mjs`, 19 screenshots): splash-free boot, all four
onboarding slides, auth, home, memories, detail, edit sheet, delete confirmation, reminders, add
reminder, profile, settings, Ask answer, notifications, add memory, 360px narrow viewport and
1280px desktop frame.

### Bugs found and fixed during this audit

| Bug | Cause | Fix |
| --- | --- | --- |
| Back occasionally did nothing | history push inside a state updater ran twice under StrictMode | moved to `routeRef`, dedupe on pop |
| Reminder delete button overlapped the DEMO badge | absolutely positioned overlay | `onDelete` prop rendered inside the card's action row |
| Linked-reminder banner never appeared | resolved via unused `Memory.reminderId` | resolve `reminders.filter(r => r.memoryId === memory.id)` |
| Deleting a memory orphaned its reminders | no unlink step | `ReminderService.unlinkMemory()` called on delete |
| "Remind me" ignored the memory | navigation without prefill | `addReminderFor(memoryId)` seeds the form |
| Profile → Favorites opened Settings | copy-paste route target | `openMemories({ filter: 'favorites' })` |
| Recurring reminders never recurred | `complete()` only set status | next-occurrence roll-forward in `LocalReminderService` |
| Desktop frame scrolled the page, nav detached | no fixed height above 768px | `height: calc(100dvh - 48px)` + internal scroll |
| Toasts covered page titles | top-anchored snackbar | bottom-anchored above the nav |
| Greeting/profile showed lowercase `demo` | raw email local-part used as name | title-cased derivation |

---

## 4. Missing screens (to build)

Ordered by user value. Each entry: purpose · why it matters · rough effort.

| ID | Screen | Purpose | Notes / acceptance | Effort |
| --- | --- | --- | --- | --- |
| N-1 | **Reminder detail / edit** | edit title, time, repeat, memory link; shows status history | reachable from card tap (which today only toggles complete via the checkbox); save + delete inside | S |
| N-2 | **Forgot password** | request + confirm reset | must be honest: in demo mode it explains no reset email can be sent and offers local password reset | S |
| N-3 | **Collections / tags browser** | browse by tag, rename/merge tags, collections | tag chips already navigate; needs a destination screen with counts | M |
| N-4 | **Capture sheet for photo / voice / link** | real capture affordances | requires honest permission-priming states; camera/mic unavailable in this phase → "not connected yet" screen instead of fake success | M (blocked by native) |
| N-5 | **Permission priming** (`/permissions`) | explain notifications, camera, mic, contacts before native phase | three cards with status from `IntegrationService`, no fake grants | S |
| N-6 | **Calendar / agenda view** | month grid + day agenda for reminders | high perceived value for a reminder app | M |
| N-7 | **Notification detail / deep link** | open the memory or reminder a notification refers to | tapping a notification currently only marks read | S |
| N-8 | **Data export / import** | JSON export of memories/reminders, import with merge | essential for a local-first app, and a good honesty story ("your data is yours") | M |
| N-9 | **About / legal / privacy** | version, demo disclosure, privacy policy placeholder, licences | required before any store listing | S |
| N-10 | **Help & FAQ** | how Ask works, what is demo, what will be cloud | reduces misreading of demo features | S |
| N-11 | **Insights / stats** | memories per week, completion rate, top tags | delight + retention; reads only local data | M |
| N-12 | **Trash / undo delete** | soft delete with restore | today deletion is immediate and confirmed only by sheet | S |
| N-13 | **Edit profile** | name, avatar initials colour, email | Profile currently read-only | S |
| N-14 | **Delete account** | wipe account + data | required for store compliance; local implementation = clear store | S |
| N-15 | **Onboarding re-entry** | view onboarding again from Settings | complements existing `lmru.local.onboarding.done` flag | XS |
| N-16 | **First-run empty state tour** | a genuine "no demo data" start | demo data currently seeds automatically; add "start clean" on onboarding | S |
| N-17 | **Offline / sync status plate** | "Local only · not synced" global indicator | honest, sets expectations before Supabase | XS |

---

## 5. Unfinished workflows & incomplete interactions

### 5.1 Workflows that dead-end

| ID | Workflow | Today | Needs |
| --- | --- | --- | --- |
| W-1 | **Create memory → set reminder in one pass** | two separate forms | optional inline reminder block in Add Memory, or "Save & remind" action |
| W-2 | **Reminder fires** | nothing happens at due time (honest, no push) | in-app "due now" surfacing: an overdue/due banner and a notification generated by a local ticker while the app is open |
| W-3 | **Complete → undo** | checkbox toggles reopen (works) but there is no undo toast action | toast with an Undo action |
| W-4 | **Delete → recover** | confirm sheet only | soft delete + Undo (ties to N-12) |
| W-5 | **Ask → act** | answer cites sources but offers no action | "Create reminder from this answer", "Open memory" |
| W-6 | **Search → refine** | filters reset per visit | persist last query per session; show recent searches |
| W-7 | **Notification → target** | marks read only | navigate to the referenced memory/reminder (N-7) |
| W-8 | **Onboarding → data choice** | always seeds demo data | choose "explore with demo data" vs "start empty" (N-16) |
| W-9 | **Sign out → sign back in** | data persists, but all accounts share it (A-3) | scope data by `user.id` |
| W-10 | **Settings toggles → effect** | stored, no behaviour change | either wire behaviour (in-app notification filtering, digest preview) or label the toggle as "coming with push" |
| W-11 | **Tag management** | can filter by tag, cannot rename/delete | tag browser with rename/merge (N-3) |

### 5.2 Screen-level interaction gaps (by screen)

**Home** — no overdue block; "Due today" hides completed-today items; no pull-to-refresh; greeting
has no date; the quick-search card duplicates the Ask button.

**Memories** — chips scroll horizontally with no affordance beyond a clipped chip; no sort (newest /
oldest / A–Z / pinned); no multi-select; search box does not debounce or search-as-you-type; clearing
the search does not restore the previous filter scroll position.

**Memory detail** — content is plain text (no line breaks preserved in edit → they are, via
`white-space: pre-wrap`); no copy-to-clipboard; no share; favorites/pin state changes do not animate;
"View all" for linked reminders jumps to the Reminders tab without filtering to that memory.

**Add memory** — no unsaved-changes guard; type picker changes do not change the form fields (photo
type still asks for text); no character count; tags are a comma string rather than chips; no
duplicate detection.

**Reminders** — cards are not tappable except the checkbox/delete; no snooze options (only 1 hour); no
"completed at" timestamp; completed items cannot be cleared in bulk; no overdue grouping or sorting;
"snoozed" status has no distinct visual treatment.

**Add reminder** — accepts past dates; no quick presets (in 1 hour, tonight, tomorrow 9am); no
repeat-end date or "every N weeks"; the memory `<select>` will not scale past a few dozen memories
(needs a searchable picker).

**Search & Ask** — no recent searches; no result highlighting; Ask gives one canned sentence plus
sources (correctly labelled, but the phrasing reads like an answer engine — consider explicitly
saying "closest match" *in the UI chrome* too); no loading skeleton.

**Notifications** — seeded only; no event generation from user actions; no clear all; no filter by
type; unread dot is not announced to screen readers.

**Profile / Settings** — no edit profile; App Lock toggle is honest but inert; no appearance setting
(theme/accent); no default reminder lead time; no timezone/format; no data export; clear-data sheet
does not say how many records will be deleted.

---

## 6. UI / UX gaps

| ID | Gap | Detail |
| --- | --- | --- |
| U-1 | **No skeletons** | list screens flash empty before data resolves (invisible locally, visible with Supabase) |
| U-2 | **No motion system** | only screen-in, sheet-up, toast-in; no list stagger, no card press feedback on iOS, no `prefers-reduced-motion` guard |
| U-3 | **Empty states are generic** | 6 screens share one illustration-less component; First-run, no-results, and error states should differ |
| U-4 | **No illustrations / iconography system** | all iconography is Lucide line icons; no brand illustrations for onboarding/empty states |
| U-5 | **Type scale is informal** | sizes are set per-component (22/24/26px headings); needs a documented scale + tokens |
| U-6 | **Contrast risks** | `--text-faint #5d6785` on `--surface #11172a` ≈ 3.3:1 — below 4.5:1 for body text; used for 12px meta text |
| U-7 | **Tap targets** | delete icon buttons are 34px; iOS/Android guidance is 44px |
| U-8 | **No desktop-specific layout** | the phone frame is correct for this product, but >1024px users get a lot of empty space; consider a two-pane memories/reminder layout later |
| U-9 | **Chips overflow with no fade** | horizontal scrollers should fade at the edges |
| U-10 | **Score: no dark/light theme** | intentional (premium dark), but needs an appearance setting for "follow system" honesty |

### Accessibility checklist (not yet done)

- Focus trap + initial focus + Esc-to-close for `Sheet`; return focus to trigger on close.
- `aria-live="polite"` region for toasts.
- Announce unread counts (`aria-label="Notifications, 2 unread"`).
- Keyboard operable memory cards (currently `article` with `onClick`, no `tabIndex`/`role`/`onKeyDown`).
- Visible focus rings on chips, cards, list items (currently only inputs have focus styling).
- Respect `prefers-reduced-motion`.
- Audit all 11px–12px text for contrast and minimum size.
- Screen-reader labels for `rc-check` state (`aria-checked` / `role="checkbox"`).

---

## 7. Platform & engineering gaps

| ID | Gap | Why it matters now |
| --- | --- | --- |
| P-1 | **No `manifest.webmanifest` / icons / theme-color** | without it the app cannot be installed as a PWA; highest-value item for an Android-targeted reminder app |
| P-2 | **No service worker / offline shell** | a local-first app that needs the network to load is a contradiction |
| P-3 | **No error boundary** | one bad render blanks the screen |
| P-4 | **No tests in CI** | `qa-functional.mjs` exists but is not wired to `npm test`; no unit tests for services |
| P-5 | **No seeded unit tests for date logic** | recurrence and due-label formatting are exactly where bugs hide |
| P-6 | **No schema versioning / migration** | see A-2 |
| P-7 | **No lint pass in build** | `oxlint` is configured but not run in `npm run build` |
| P-8 | **No i18n scaffolding** | English-only strings inline in components; localisation later means touching every screen |
| P-9 | **No analytics/telemetry (good)** | keep it that way until a consent story exists — document it as a decision |
| P-10 | **No README / contributor docs** | architecture is only documented in file headers |

---

## 8. Honesty & demo-labelling audit (passing, keep enforcing)

| Claim | How the app stays honest |
| --- | --- |
| Auth | Auth screen states no server account is created; any email+password works; Google sign-in explicitly marked not connected |
| Demo memories | every seeded record has `isDemo: true` → visible `DEMO` badge in cards, detail, and the Profile count line |
| AI | Ask screen notice: not connected to an AI service, local keyword matching only; every `AIAnswer` carries `isDemo: true` and renders a "LOCAL DEMO" badge |
| Reminders | Add Reminder notice: stored on this device only, nothing scheduled on the phone; Reminders list footer repeats it |
| Notifications | "In-app inbox only — no push notifications are delivered in this build" |
| Permissions & background scanning | Settings → Connections shows `Not connected` for native, with "No device permissions have been requested" |
| Cloud sync | `Not connected` with phase note; Profile card: "Everything in this build is stored on this device only" |
| Export/share | not offered — avoids implying cloud sharing |

**Rule for future work:** no screen may claim a capability before `IntegrationService` reports
`connected: true` for its `IntegrationKind`. New features must add their status there first.

---

## 9. Feature-completion roadmap

Phase gates are ordered by dependency, not by calendar. Effort: XS < 1h · S ≈ 2–4h · M ≈ 0.5–1 day ·
L ≈ 2–3 days.

### F0 — Foundation hardening (must precede new features)
- **F0.1** Error boundary + friendly crash screen (S)
- **F0.2** Storage schema version + migration hook in `storage.ts` (S)
- **F0.3** Scope local data per `user.id` (A-3) (M)
- **F0.4** Split `AppContext` into session/data/nav contexts, keep the same public `useApp()` shape (M)
- **F0.5** Focus trap, Esc, restore-focus in `Sheet`; `aria-live` toasts (S)
- **F0.6** Colour contrast + tap-target pass (U-6, U-7) (S)
- **F0.7** Wire `npm test` → service unit tests (dates, recurrence, search, storage) and eslint/oxlint in build (M)
- **F0.8** Remove or adopt vestigial `Memory.reminderId` (XS)
- **Acceptance:** build + tests + lint green; no screen imports `localStorage`; keyboard-only pass on the 5 main screens.

### F1 — Capture depth (the core loop)
- **F1.1** Add Memory: unsaved-changes guard, character counts, tag chips instead of comma string (S)
- **F1.2** "Save & remind" inline reminder block in Add Memory (W-1) (M)
- **F1.3** Quick presets in Add Reminder (in 1h / tonight / tomorrow 9am) + reject past dates (S)
- **F1.4** Memory detail: copy, share via `navigator.share` when available (honest fallback), formatted content (S)
- **F1.5** Searchable memory picker replacing `<select>` in Add Reminder (S)
- **F1.6** Photo/voice/link capture *shells* with explicit "not connected in this build" states and a clear path to the native phase (M)
- **Acceptance:** a user can capture any type, attach a reminder, and share/copy it — with no fabricated capability.

### F2 — Reminder engine (in-app, honest)
- **F2.1** Local ticker: every 30s compute due/overdue; surface a "Due now" banner on Home and generate notification items (W-2) (M)
- **F2.2** Reminder detail/edit screen N-1 + snooze options (10m/1h/tonight/tomorrow) (M)
- **F2.3** Grouping & sorting: Overdue / Today / Tomorrow / Later; completed with timestamps and bulk clear (S)
- **F2.4** Distinct visual treatment for `snoozed` and `paused` (XS)
- **F2.5** Calendar/agenda screen N-6 (M)
- **Acceptance:** with the app open, a due reminder visibly surfaces itself and can be snoozed, completed or edited; recurrence roll-forward already verified.

### F3 — Organise & retrieve
- **F3.1** Tag browser + rename/merge N-3 (M)
- **F3.2** Sort control and multi-select on Memories (M)
- **F3.3** Recent searches + debounced live search + result highlighting (S)
- **F3.4** Ask → actions (create reminder from answer, open source) (S)
- **F3.5** Collections (user-defined groups of memories) (L)
- **Acceptance:** any memory is reachable in ≤ 3 taps from Home without typing.

### F4 — Trust, data & settings
- **F4.1** Data export/import N-8 (M)
- **F4.2** Trash + undo N-12 and undoable completion toasts (W-3) (S)
- **F4.3** About / privacy / help N-9, N-10 (S)
- **F4.4** Edit profile + delete account N-13, N-14 (S)
- **F4.5** Make Settings toggles either functional or labelled as "with push" (W-10) (S)
- **F4.6** Offline / local-only status plate N-17 (XS)
- **Acceptance:** a user can leave with their data and understand exactly what is and is not connected.

### F5 — PWA & platform readiness
- **F5.1** `manifest.webmanifest`, icons, `theme-color`, install prompt copy (S)
- **F5.2** Service worker offline shell for the SPA (M)
- **F5.3** Safe-area, viewport, standalone-mode polish; 360px and tablet passes (S)
- **F5.4** Permission priming screens N-5 driven by `IntegrationService` (S)
- **Acceptance:** installable, launches offline, and every native claim still reads "not connected".

### F6 — Polish & performance
- **F6.1** Skeletons for list screens (U-1) (S)
- **F6.2** Motion pass with `prefers-reduced-motion` (U-2) (S)
- **F6.3** Empty-state illustrations + copy variants (U-3, U-4) (M)
- **F6.4** Documented type scale + spacing tokens (U-5) (S)
- **F6.5** Chip fade affordances, press states, haptic-ready hooks (U-9) (XS)
- **Acceptance:** visual QA sheet with every screen in empty / populated / error states.

### F7 — Insights (optional, delight)
- **F7.1** Stats: capture cadence, completion rate, top tags N-11 (M)
- **F7.2** Weekly recap card on Home (S)

### F8 — Frontend freeze
- **F8.1** Full regression run of `qa-functional.mjs` + screenshot walkthrough; store outputs as the visual baseline (S)
- **F8.2** Architecture doc + service contract doc + README (S)
- **F8.3** Freeze: no new screens; only defects. Then, and only then, begin the Supabase phase.

### ⏸ Deferred — Supabase & AI phase (explicitly not started)
Not to be begun until F8 is signed off. Prep already in place: `AuthService`, `MemoryService`,
`ReminderService`, `NotificationService`, `SearchService` interfaces and the `ServiceRegistry` swap
point. During that phase the work is: Supabase clients + RLS policies, row↔domain mappers, optimistic
updates, sync conflict rules, AI retrieval implementation behind `SearchService.askAI`, native
notification scheduling, and flipping each `IntegrationStatus.connected` to `true` **only when it
genuinely is**.

---

## 10. Definition of Done — "complete frontend experience"

A build is frontend-complete when all of the following hold:

1. Every route in `Route` renders a designed screen with populated, empty **and** error states.
2. Every interactive element does something observable; nothing is a decorative button.
3. Every workflow in §5.1 either completes or states clearly why it cannot yet.
4. No screen claims a capability that `IntegrationService` reports as disconnected.
5. Keyboard-only and screen-reader passes on Home, Memories, Detail, Reminders, Add flows.
6. Installable PWA that opens offline.
7. `npm run build`, `npm test`, `npm run lint` all green; `qa-functional.mjs` fully passing.
8. Architecture + service-contract docs exist, so the Supabase swap is a services-layer change only.

---

## 11. Backlog at a glance

| Priority | Items |
| --- | --- |
| **P0 (do next)** | F0.1–F0.7, F1.1–F1.3, F2.1, F2.2, W-2, N-1 |
| **P1** | F1.4–F1.6, F2.3–F2.5, F3.1–F3.4, F4.1–F4.6 |
| **P2** | F5.*, F6.*, N-11, F7.* |
| **Blocked** | N-4 (camera/mic), N-5 permission grants, real push — all gated on the native phase |
| **Deferred by instruction** | Supabase auth/database, AI retrieval, RLS, test accounts |

---

## 12. Home screen — implementation report (v0.2)

Rebuilt as the assistant's front door. `src/screens/Home.tsx` composes `src/components/home/*`
(presentational) over pure derivations in `src/components/home/homeUtils.ts`; all data still arrives
through the service layer.

### Verified working interactions (39 automated checks, 0 console errors)

| Interaction | Detail |
| --- | --- |
| Personal greeting | profile first name, time-of-day phrase (morning/afternoon/evening/still up/good night) |
| Current date & time | locale date line + live clock that refreshes every 30 s |
| Assistant message | one sentence derived from real state: overdue → due today → nearest important date → saved this week → quiet |
| Ask input | multiline composer, exact placeholder “Ask me anything. I'll help you remember...”, Enter to send, Shift+Enter for a newline, auto-grow |
| Send button | transitions to the Ask screen and answers immediately |
| Suggestion chips | four example questions; tapping sends them |
| Recent questions | persisted in `lmru.local.search.recentQuestions`, shown on Home, tap to re-ask, Clear |
| Microphone button | honest sheet: voice input not connected, no permission requested, nothing recorded; offers “Type instead” |
| Answer honesty | answer card carries a LOCAL DEMO badge and cites the actual local record it matched |
| History questions | “what did I search for…” is answered from the real recent-question list, and states that full search history is not stored |
| Memory overview | memories, documents, photos, important dates, sample count and connected sources (`0/5`) — every number derived from local records |
| Overview drill-down | tiles open Memories pre-filtered (documents / important / photos) or the sources sheet |
| Daily briefing | overdue, tasks today, next reminder, nearest important date, saved this week — each row navigates |
| Briefing empty state | calm copy plus “Save something to remember” |
| Recently remembered | title, category badge, relative date, source (“Added by you” / “Sample data”), description, opens detail |
| Category filters | All, Notes, Photos, Voice, Links, Events, Documents, Important — with per-filter empty state |
| Pending tasks | tick complete inline; repeating reminders roll forward to the next occurrence |
| Upcoming reminders / deadlines / warranties | grouped lists with day chips, urgent styling and detail navigation |
| Quick actions | Add memory (nav), Add reminder (nav), Save a note (functional sheet → real memory), Search (nav), Connect a source (honest status sheet) |
| Loading states | shimmer skeleton while booting; skeleton rows inside the sources sheet while statuses load |
| Responsive | verified at 360 px, 430 px and 1280 px with no horizontal overflow |
| Motion | staggered section reveal; honours `prefers-reduced-motion` |
| Sheet behaviour | Esc closes, toasts move to the top while a sheet is open so nothing is covered |

### Data-model additions (still provider-agnostic)

`Memory` gained optional `documentName`, `documentUrl`, `importantDate`, `importantDateLabel`;
`CreateMemoryInput` mirrors them; `SearchService` gained `listRecentQuestions` / `recordQuestion` /
`clearRecentQuestions`. Two new **demo-labelled** seed memories (a warranty and an electricity bill)
give the important-date sections honest content. `AddMemory` and `MemoryDetail` now capture and show
these fields.

### Still placeholder / not connected (stated in the UI)

| Item | What the UI says |
| --- | --- |
| Microphone capture | “Voice input isn’t connected in this build… nothing is being recorded.” |
| AI retrieval | “Matched from your saved memories on this device — not AI retrieval yet.” + LOCAL DEMO badge |
| Google / cloud / native sources | every row is `Not connected` in the sources sheet; no scanning or history is claimed |
| Documents | stored as a reference (name/URL) only — no upload |
| Photos | no camera; photo memories are text records |
| Push | in-app only, unchanged |

### Known follow-ups from this build

- Reminder detail/edit screen (roadmap N-1) — Home rows currently open the Reminders tab.
- Pull-to-refresh and swipe gestures on Home.
- Insights/streaks (F7) and a proper tag browser (N-3) would deepen the overview row.

---

## Appendix A — File map

| Path | Responsibility |
| --- | --- |
| `src/types/index.ts` | domain types (`Memory`, `Reminder`, `User`, `NotificationItem`, `AIAnswer`, `IntegrationStatus`) |
| `src/services/interfaces.ts` | the six service contracts (UI's only dependency) |
| `src/services/index.ts` | `ServiceRegistry` — provider swap point |
| `src/services/local/storage.ts` | `lmru.local.` prefixed read/write/uid/nowISO |
| `src/services/local/seed.ts` | demo memories/reminders/notifications, all `isDemo: true` |
| `src/services/local/Local*.ts` | local implementations incl. recurrence roll-forward and honest integration report |
| `src/store/AppContext.tsx` | routes, tab, session, data cache, toasts, filter/reminder seeds |
| `src/components/ui.tsx` | Button, badges, EmptyState, Sheet, Toasts, DemoNotice, Toggle, date helpers |
| `src/components/cards.tsx` | `MemoryCard`, `ReminderCard` (+ optional delete action) |
| `src/components/chrome.tsx` | `Header`, `BottomNav`, `LogoMark` |
| `src/screens/*` | 13 screens, composition only (`Home.tsx` is the v0.2 assistant home) |
| `src/components/home/*` | Home features: AskCard, OverviewCards, DailyBriefing, RecentlyRemembered, UpcomingImportant, QuickActions + pure `homeUtils` derivations |
| `src/lib/timeline.ts` | Timeline derivation: event dates vs added dates, filtering, grouping, calendar helpers, real relationship detection |
| `src/lib/events.tsx` | life-event taxonomy + category → event-type mapping |
| `src/components/timeline.tsx` | Timeline pieces: event card, day separator, group heading, upcoming card, week strip, month calendar, day navigator |
| `src/index.css` | design system: tokens, shell, cards, nav, sheets, forms, toasts |
| `qa-flow.mjs` / `qa-functional.mjs` / `qa-home.mjs` / `qa-empty.mjs` | screenshot walkthrough, 16 functional + 39 Home assertions, empty-state capture |

## Appendix B — Design tokens (current)

```
--bg-deep #070b16   --bg #0a0f1e   --surface #11172a   --surface-2 #161d33   --surface-3 #1c2440
--border #232c49    --text #e9edf7  --text-muted #8f99b5   --text-faint #5d6785
--blue #4f7cff      --violet #8b5cf6   --gradient linear-gradient(135deg,#4f7cff,#8b5cf6)
--success #34d399   --warning #fbbf24  --danger #f87171
radius 16 / 10 · shell max-width 430px · font Inter/system stack
```


---

## 13. Navigation, demo-data & status refinement (v0.3)

Design language unchanged (dark navy/charcoal, blue-violet accents, same cards, same animations).

### Navigation
- Bottom bar is now **Home · Memories · Ask AI · Timeline · Profile**.
- The central plus was replaced by a floating capture button anchored above the bar, so it does not
  consume a destination slot (verified: 5 nav items + 1 FAB).
- **Reminders left the primary bar** and is reachable from Home (briefing rows, “Upcoming & important”
  header), Home Quick Actions (“Reminders”), Profile → Reminders, Timeline rows and assistant flows.
  Because it is no longer a tab it gained a back affordance.
- New **Timeline** destination: day-grouped history with an Upcoming section, state chips
  (Overdue / Completed / Snoozed / Upcoming), All/Memories/Reminders filters and tap-through.
- Shell fix: `.app` is now viewport-tall (`height: 100dvh`) so the nav and floating button stay pinned
  while screens scroll internally; `.screen` gains `overflow-x: hidden` to stop horizontal jiggle.

### Demo data is opt-in
- Memory/reminder/notification services no longer auto-seed. A new account starts empty.
- New `DemoDataService` (`isLoaded` / `load` / `clear`) plus a Settings → **Sample data** panel and a
  Home empty-state button (“Explore with DEMO sample data”).
- `NotificationItem.isDemo` was added so seeded notifications are labelled like everything else.
- “Remove DEMO data” deletes only demo rows.

### Dates & statuses
- `formatDueLabel` and the new `reminderStatusLabel` are clock-accurate: a passed time reads
  `Overdue · <time>` even on the same day; completed items read `Completed · <date>`.
- `Reminder.completedAt` recorded on completion; used by the Completed tab and Timeline.
- Home: `overdueReminders` / `pendingTasks` compare timestamps, so today's passed items are overdue —
  and task rows now print “Overdue” instead of “Today”.
- Reminders screen groups into **Overdue / Today / Later**, with an “Open” tab total.
- One status label per reminder card (the duplicate OVERDUE chip was removed).

### Identity
- Auth no longer invents a name from the email address. Without a stored profile name the greeting is
  neutral (“Good evening”) and Profile/P header avatars fall back to the email initial.

### Ask AI wording
- Home hero subtitle: “Local keyword demo — not AI retrieval yet.”
- Ask AI screen notice: “No AI service or retrieval engine is connected… nothing is searched
  elsewhere… every answer is labelled local demo output.”
- Removed all copy implying it searches everything saved.

### Everything is functional
- Reminder cards are now tappable → an actions sheet (complete/reopen, +1 hour, tomorrow 9am,
  open linked memory, delete).
- All nav items, Home tiles, briefing rows, quick actions, Timeline rows and Profile shortcuts are
  wired (verified by the 56-check `qa-refine.mjs` suite).

### Verification
`npm run build` ✅ · `qa-refine.mjs` 56/56 ✅ · `qa-home.mjs` ✅ · `qa-functional.mjs` ✅ ·
`qa-flow.mjs` 0 console errors ✅


---

## 14. Memories library (v0.4)

The library was rebuilt around an explicit category model, with the design
language unchanged.

### Data model
- `Memory.category` (12 shelves), `Memory.isImportant` (the star), `memoryDate`
  (vs `createdAt` = date added), `url`, `transcript`, `fileName/fileType/fileSize`.
- `categoryOf()` / `sourceOf()` derive these for older records on read, so no
  migration step is needed.
- `src/lib/categories.tsx` is the single source of truth for category labels,
  icons, accents, copy and empty states.
- `src/lib/memoryUtils.ts` holds the pure search/filter/sort/group/relationship
  helpers — testable, provider-free, reusable when Supabase lands.

### Screens
- **Memories**: hero (“My Memories”, “Everything worth remembering.”, count +
  important count, Add memory), prominent search with clear + honest local-search
  note, recent searches, 12 category shelves with live counts, recently added
  row, results toolbar (sort · layout · filters), active filter pills, and grid /
  list / timeline rendering with distinct empty states (empty library vs no
  matches).
- **Category view** (new route `memory-category`): own header, search, sort,
  important filter, layout toggle, empty state. Google Activity shows
  “Connection not configured.” and never fabricates history.
- **Memory detail**: photo hero, category/source/important chips, description,
  transcript block, live link, fact list (memory date, date added, last edited,
  file reference, important date, location), tag navigation, connected memories
  (linked reminders + shared-tag/same-link relations only), edit sheet (title,
  description, category, tag add/remove, memory date, important), remind-me,
  delete with confirmation.
- **Add memory**: chooser (7 types) then a composer that adapts per type,
  including real file and image pickers. Images are downscaled to ≤900px JPEG
  data URIs before storage; documents store name/type/size only. Voice notes are
  an explicitly labelled transcript placeholder.

### Search
`matchesQuery` does case-insensitive partial matching across title, description,
tags, category label, saved link, file name, transcript, location and date label.
Library queries match every word; `LocalSearchService.searchMemories` matches any
significant word for natural-language questions so Ask keeps working. Recent
searches are stored (`search.recentSearches`, last 8) and clearable.

### Filters / sorting / layouts
Category (multi), source (multi), date range, important only, attachments only.
Sort: recently added, oldest, important first, A–Z, memory date. Layout: grid,
list, timeline (Today → Older). Layout choice persists via
`lmru.local.memories.layout`.

### Demo data
`seed.ts` now covers 11 shelves (16 records, one deliberately absent from Google)
with realistic fields. Everything remains opt-in and flagged `isDemo`.

### Verification
`npm run build` ✅ · `qa-memories.mjs` 90/90 ✅ · `qa-refine.mjs` 56/56 ✅ ·
`qa-home.mjs` ✅ · `qa-functional.mjs` ✅ · `qa-flow.mjs` 0 console errors ✅
Screenshots: `/home/user/qa/memories/01…18.png`.


---

## 15. Ask AI assistant (v0.5)

### Service architecture
A five-layer pipeline under `src/services/local/assistant/` — `understand`,
`retrieve`, `context`, `answer`, `citations` — composed by
`LocalAssistantService`, exposed through `AssistantService` in the registry.
`LocalConversationService` stores chats separately from memories. Swapping in a
real provider means implementing the same interface server-side; no screen
changes, and no keys in the bundle.

### Screen
Hero (avatar, “Ask Me Anything”, “Your personal memory assistant.”, clear / new /
history actions), persistent honesty strip, internally scrolling chat, suggestion
chips, and a composer with attach + mic placeholders that stays above the
keyboard. The capture FAB is hidden on this screen and toasts lift above the
composer so neither can cover the send button.

### Retrieval
Weighted matching over title, description, tags, category, date label, link, file
name, transcript and location; date-window questions answered by period; a record
must carry a real signal (word, named category or window) to be cited — intent
bonuses alone can no longer promote an unrelated memory. Top 4 citations each
carry the match reason, a qualitative strength, the relevant date (important date
when present) and open the original record.

### Conversations
New / history / continue / rename / delete / clear, all persisted locally
(`lmru.local.conversations`, active id `lmru.local.ask.activeConversation`),
restored after refresh, and independent of memory records.

### Context
The previous answer's cited ids become the follow-up retrieval pool, the bubble
is tagged FOLLOW-UP, and without a prior result the assistant searches normally
rather than pretending to remember.

### Honesty
Local-demo badge on every reply, no answer without a citation, the exact
“I couldn’t find this information in your saved memories yet.” sentence for
misses, an explicit refusal for Google Activity, and a clear statement that
device search history is not stored. Empty libraries get
“Your memories are waiting to be discovered.”

### Verification
`npm run build` ✅ · `qa-ask.mjs` 68/68 ✅ · `qa-home.mjs` ✅ ·
`qa-refine.mjs` ✅ · `qa-functional.mjs` ✅ · `qa-flow.mjs` 0 errors ✅ ·
`qa-memories.mjs` ✅
Screenshots: `/home/user/qa/ask/01…14.png`.

---

## 16. Timeline & life events (v0.6)

### Derived, not duplicated
`src/lib/timeline.ts` turns the memories and reminders already in `AppContext`
into `TimelineEvent`s (`memory:<id>` / `reminder:<id>`). No timeline table, no
copied records: deleting on the timeline deletes the original, and a future
Supabase migration only swaps the service layer. `eventAt` and `addedAt` are
separate fields; the event date comes from `memoryDate` → `importantDate` →
reminder due/completed date → **unknown**, and the added date never stands in for
it.

### Life-event taxonomy
`src/lib/events.tsx` defines ten presentation types (Personal, Work & projects,
Purchases, Travel & bookings, Documents, Important dates, Appointments, Tasks &
reminders, Saved notes, Other activities), each with an icon, accent and tint,
plus the category → type mapping (including the appointment-label regex) and the
filter list. Nothing is written back to the record.

### Screen
Header “Your Timeline” with search and calendar actions; hero subtitle “Every
moment, in its place.”, the real current date and a record count; Day · Week ·
Month segmented control with a sort toggle; type chips; range chips (Any time /
Today / This week / This month / This year / Custom from–to); an interactive
month calendar (per-date count badges, dots, today highlight, month navigation,
“Jump to today”, tap-to-filter with a clearable chip); a seven-day week strip with
its own ‹ › navigation; a day navigator; a strictly-future **Upcoming** block; and
the grouped vertical timeline with a gradient rail, typed nodes, day separators
carrying record counts, and cards showing type chip, event date, status flags,
source and “Added …”.

### Grouping, views and honesty
Today · Yesterday · Earlier this week · Earlier this month · Previous months ·
Previous years · Date unknown. Upcoming is decided by the clock, never by status,
so a past record cannot surface there. The month view keeps future records in
Upcoming; the day and week views (which cover specific dates) show a future record
in its own day under an “Upcoming days” heading. Records with no event date are
labelled “No event date” and grouped under “Date unknown” with an explanation.

### Details, edits and relationships
The event sheet lists event date, added date, category, source, tags, description,
saved link and attached reference. Related records are derived only from stored
relationships (reminder↔memory link, same saved link, same attached document, same
event date, shared tag) with the reason printed under each; if none overlap, the
section is absent. Actions: open the original memory / manage the reminder, add a
reminder, star/unstar, complete a reminder, **edit the event date** (writes to
`memoryDate` / `dueAt`, clearing = unknown) and **delete** with confirmation.

### Empty states & limitations
“Your story starts here.” with an explanation and add-memory/add-reminder
shortcuts (controls hidden until there is data); “No events match” + clear
filters; “Nothing saved on this day/week”. Footer: “Built from records stored on
this device. Nothing is imported, scanned or filled in for you.” Still placeholder:
no device scanning, no dedicated reminder-edit screen (the sheet edits the due
date), recurring reminders show their next occurrence only, photos/documents are
references, no drag-to-reschedule or infinite scroll.

### Sheet positioning fix (found during this phase)
`Sheet` is now portalled into the app shell. The `.screen` element carries an
entrance animation whose `transform` made it the containing block for the
absolutely positioned backdrop, so a sheet opened after scrolling sat inside the
scrolled content instead of covering the column. Every screen benefits.

### Verification
`npm run build` ✅ (424.62 kB JS / 124.08 kB gzip, 76.74 kB CSS) ·
`qa-timeline.mjs` 77/77 ✅ · `qa-ask.mjs` 68/68 ✅ · `qa-memories.mjs` 90/90 ✅ ·
`qa-home.mjs` 44/44 ✅ · `qa-refine.mjs` 58/58 ✅ · `qa-functional.mjs` 16/16 ✅ ·
`qa-flow.mjs` / `qa-empty.mjs` 0 console errors ✅
Screenshots: `/home/user/qa/timeline/*.png`, `/home/user/qa/timeline-review/*.png`.

## 17. Smart reminders & tasks (v0.7)

**Goal.** Make LMRU actually nudge: a reminders screen worth opening, real tasks
with deadlines and progress, smart capture from a sentence, and Home rows that
read the same records instead of copies — all local, no Supabase.

### What shipped

| Area | Delivered |
| --- | --- |
| Reminders screen | “Never Miss What Matters” hero, today's date, open/overdue/today counts, Overdue · Today · Tomorrow · Upcoming · Completed sections with counts, search, six filters, sort toggle |
| Reminder CRUD | create / edit / delete, title, description, date+time, repeat (Never/Daily/Weekly/Monthly/Yearly/Custom N days), priority, category (9), notes, optional memory link |
| Validation | required title, invalid/impossible date, missing time, past date-time **for new reminders**, custom repeat outside 1–365 days — inline errors, no silent saves |
| Detail route | `reminder-detail`: date, time, repeat, done-before, category, status, created, notes, memory link, Mark complete / Snooze / Edit / Delete |
| Snooze | 10m / 30m / 1h / Tomorrow 9am / custom; measured from *now*; past times refused in UI and service |
| Recurrence | single record rolls forward to the next **future** occurrence, `completedCount` + `lastCompletedAt`; no duplicate rows |
| Tasks | separate store and screen: deadline optional, Pending / In progress / Completed, Start / Pause, complete / reopen, edit, delete, progress bar, filters, search, sort |
| Overdue rules | clock-based on both sides; a past open reminder or task is labelled Overdue and removed from Upcoming |
| Smart add | local grammar parser (`src/lib/smartReminder.ts`): relative dates, explicit dates, 12/24h times, repeat phrases, category guesses, confirmation card, and clarification questions (`needs_date`, `needs_time`, `needs_meridiem`) with Save disabled until resolved |
| Notifications | `NotificationService` capability/request/show, foreground 20s watcher, in-app inbox fallback, honest foreground-only copy, native Android requirements listed as a placeholder |
| Home sync | `buildBriefing(memories, reminders, tasks, now)` + four derived sections (Tasks due, Reminders due, Upcoming reminders, Deadlines/Warranties), inline task completion from Home |
| Persistence | `lmru.local.reminders` / `lmru.local.tasks` / `lmru.local.notifications`, normalised on read, unique ids, Supabase-swappable behind `ServiceRegistry` |

### Bugs found and fixed during the phase

1. **Task cards lost their checkbox ring.** `.rc-check` styling was scoped to
   `.reminder-card`, so task cards rendered a bare tick. Task cards now share the
   control (scoped `.task-card .rc-check`), and the done state is the only state
   that renders a tick.
2. **Snooze was measured from a future due time.** `snooze(10)` on a reminder due
   tomorrow added ten minutes to *tomorrow*, 34 hours away. Now always
   `now + N minutes`.
3. **Recurring completion inserted a second record.** `complete()` marked the old
   row completed and inserted a new one, growing the collection every cycle. Now
   the same row rolls forward and the completion counter is incremented.
4. **Overdue reminders could not be edited.** The editor refused any past
   date-time; editing a reminder that had already passed was impossible. The past
   check now applies to new reminders only, with an inline warning when editing.
5. **Redundant task chips.** Completed and overdue task cards printed “Completed”
   (or “Pending” + “Overdue”) twice. Status chips are suppressed where the state
   already says it.
6. **Category chips used emoji.** They now use the category accent dot, matching
   the rest of the design system; `.rm-cat .rm-dot` sizing added.
7. **Detail actions stacked full width.** `.btn` is `width: 100%`, so the four
   detail actions became a vertical wall. `.rm-detail-actions .btn` now flexes two
   per row.

### Verification

```
npx tsc -p tsconfig.app.json --noEmit   ✅
npm run build                           ✅ 482.33 kB JS / 92.21 kB CSS (813ms)
qa-reminders.mjs    94/94 ✅   qa-tasks.mjs     64/64 ✅
qa-home.mjs         45/45 ✅   qa-refine.mjs    68/68 ✅
qa-functional.mjs   18/18 ✅   qa-memories.mjs  90/90 ✅
qa-ask.mjs          68/68 ✅   qa-timeline.mjs  77/77 ✅
console errors: 0 (every suite)
```

`qa-home.mjs`, `qa-refine.mjs` and `qa-functional.mjs` were updated for the new
reality rather than the UI being reverted: six quick actions, the “Never Miss
What Matters” header, `.rm-section[data-section=…]` grouping, `.rm-toolbar` chip
filters, the detail route instead of an actions sheet, and the single-record
recurrence rule.

### Remaining limitations

No background/push delivery (native Android placeholder only), no sound or
vibration, no snooze action from a notification, English-only local parser, custom
repeat is day-based, no bulk actions or drag-to-reschedule, and timezone handling
is the browser's. Reminder completion keeps a counter rather than an itemised
history.

---

## 18. Voice assistant & Quick Capture (v0.8)

**Goal.** A voice front door that is honest about what the browser can do: speak
one sentence, see what was understood, confirm it, and get a real record — plus a
capture surface fast enough to use a dozen times a day. Local only, Supabase not
connected, no fake transcription.

### What shipped

| Area | Delivered |
| --- | --- |
| Voice screen | `voice` route with orb, animated waveform, state chip, live interim text, editable transcript, "Interpret again", confirmation card, saved/results/empty cards, compact stage so the card sits near the fold |
| Speech-to-text | `LocalVoiceService` over `SpeechRecognition`/`webkitSpeechRecognition`, `continuous: false`, interim results where supported, one session per tap, stop/cancel/abort |
| Capability probe | `SpeechCapability` reports recognition, interim, synthesis, recording, permission query, secure context, language, `canTranscribe`, plus `limitations[]` and `nativeRequirements[]` |
| Permission | requested only inside the orb's tap handler (a real `getUserMedia` probe in the same gesture), denied / no-mic / busy / network / `no-speech` all mapped to their own copy, **Type instead** always offered |
| Command parser | `src/lib/voiceCommand.ts`: reminder / task / search / ask / note / memory / unknown, title = strip preamble → clause after "to" → strip date phrases, `dueAt` only from a real phrase, `needs_date` / `needs_time` / `needs_meridiem` / `unparseable` instead of guesses |
| Confirmation | every draft editable (title, date, time, priority, category, repeat); Save disabled on empty title, missing meridiem, missing `dueAt`, or a past time; "nothing is stored yet" copy; the consumed words are echoed back |
| Quick Capture | six tiles (quick note, voice note, text memory, reminder, task, link) from the floating nav button and four screens, plus a link to the full seven-option memory chooser; reminder defaults to the next full hour; URL validation |
| Ask voice | `VoiceInputSheet` places an editable transcript into the composer instead of auto-sending; `.ask-voice-bar` keeps the draft visible; no claim of a conversational voice model |
| TTS | `speak()` → `{spoken, reason}`, `SpeakButton` with idle→speaking→stop, disabled with the reason where synthesis is missing, preference at `lmru.local.voice.tts` |
| Privacy | user-initiated only, visible recording indicator + timer, unconditional Cancel, no audio keys in storage at all, no continuous listening |
| Native prep | `src/services/voice/native.ts`: recorder bridge, speech bridge, session event union, 7-point Android requirement list — contract only, registered behind `VoiceService` |
| Data | same local stores as the forms, `refresh()` after every save, no duplicates after reload |

### Bugs found and fixed during the phase

1. Duplicate "Listening…" pill — the live region now carries only the interim text.
2. The typing block was tappable while listening; hidden during a session.
3. The permission chip stayed on "Ask on tap" after a successful start (`permissions.query`
   keeps returning `prompt` in headless even after a granted `getUserMedia`); `onStart`
   now flips the capability to `granted`.
4. The generous hero stage pushed the confirmation card below the fold; `compactStage`
   collapses review/saved/results/empty to a small waveform + "Speak again".
5. Voice cards printed raw enum text (`medium priority`, `followups`, `once`); now
   `priorityMeta` / `categoryMeta` / `repeatLabel`.
6. Quick Capture reminder defaults were in the past, so the first save always failed;
   `nextHour()` now defaults and resets.
7. Colon-splitting dropped the second half of a sentence ("Idea for the weekend: build a
   shelf"); note/memory drafts keep the whole sentence with `: ` → ` — `.
8. The floating button stopped reaching photos/documents once it opened Quick Capture;
   fixed with an explicit "Add a memory — photos, documents, dates, voice" link.
9. Two listening-state assertions raced React's re-render in the QA script; fixed in the
   test (manual session + `waitFor`), **not** by weakening the UI.

### Verification

```
npx tsc -p tsconfig.app.json --noEmit   ✅
npm run build                           ✅ 524.70 kB JS / 104.36 kB CSS
qa-voice.mjs        82/82 ✅   qa-reminders.mjs  95/95 ✅
qa-tasks.mjs        65/65 ✅   qa-refine.mjs     68/68 ✅
qa-home.mjs         45/45 ✅   qa-functional.mjs 18/18 ✅
qa-memories.mjs     91/91 ✅   qa-ask.mjs        69/69 ✅
qa-timeline.mjs     77/77 ✅   qa-flow / qa-empty 0 errors ✅
console errors: 0 (every suite)
```

Suites were updated for the new reality rather than the UI being reverted: the
floating button opens Quick Capture (tests walk through `.qc-more` to reach the
old chooser), Home has seven quick actions, the Ask mic opens a real speech sheet,
and the memory voice composer says "saves the transcript only".

Report: [`IMPLEMENTATION-REPORT-VOICE.md`](IMPLEMENTATION-REPORT-VOICE.md).

### Remaining limitations

Accuracy is the browser engine's (Chrome/Edge stream audio to the vendor's online
speech service), no on-device or custom model, no continuous/hands-free listening,
no audio files stored (transcript only), English-only parser and only the phrasings
in the report plus close variants, no realtime conversational voice, Firefox has no
recognition at all, permissions cannot be revoked in-app, Android is a contract and
not a build, and storage is local-only with no sync or export. The bundle is now
524.70 kB with no code-splitting — the voice screen is the obvious lazy-load target.

---

## 19. Sources & Connections Centre (v0.9)

**Goal.** Give the user one honest place to understand, connect, manage, pause and
disconnect the sources LMRU could learn from — with no fake accounts, no fake
permissions, no fabricated counts and no simulated OAuth. Local only, Supabase not
connected.

### What shipped

| Area | Delivered |
| --- | --- |
| Centre screen | `sources` route: honest hero, three live counters, **Sources · Activity · Privacy** tabs, four groups, 17 source cards, global-pause banner |
| Source cards | Icon, name, one-line "what LMRU would read", real status badge (Not connected / Connected / Permission required / Paused / Unavailable / Coming soon), last-import date and item count **only when real**, contextual actions |
| Permission workflow | `PermissionManager` + `describePermissionOutcome()` (granted / partial / denied / permanently-denied / prompt / unsupported), explain-why sheet → request-on-tap → outcome sheet with the Android settings path and a working file-picker fallback |
| Phone sources | Photos, videos, audio (`READ_MEDIA_*`), contacts (`READ_CONTACTS`), calendar (`READ_CALENDAR`) — named, explained, reported as *Native Android integration required* on the web; Android 14 partial access modelled as "Selected files only" |
| Documents | System picker, per-file choice, no storage permission, folder picking documented as native-only (SAF) |
| Online sources | Google account / Gmail / Drive / Photos: "Connect when integration is available"; Search Activity: "Automatic sync not available" + the two supported alternatives, one of which is a real file import |
| Imports | Real `File` → real `Memory` with true name/type/size, plain text actually read, origin stored (source, import date, `externalId`), duplicate index by name+size |
| Management | `source-detail` route: status, connect path, first/last dates, what it reads, permissions, imported items (open / exclude), import more, pause, resume, disconnect, delete imported |
| Activity log | connected · permission · import started/completed/failed · paused · resumed · disconnected · memory deleted — real events only, timestamps, meaningful messages, 200-event cap |
| Privacy | what LMRU can access, what was imported, pause all future imports, JSON export (real download), delete imported, delete everything behind a typed `DELETE` |
| Durability rules | Disconnect keeps previously imported memories; deleting a memory never deletes the original file; both stated before the action |
| Architecture | `SourceRegistry`, `PermissionManager`, `SourceConnectionManager`, `ImportManager`, `ImportHistoryService`, `SourceDataRepository`, `PrivacyControlService` behind `ServiceRegistry`; Kotlin contract in `sources/native.ts` |

### Bugs found and fixed during the phase

1. **Dedupe keyed on `lastModified`** — some platforms hand the same file a new
   timestamp per pick, so re-imports created duplicates. Now `source | name | size`.
2. **Prose accepted as a URL** — Chromium percent-encodes spaces in a host, so
   "not a url at all" became a memory. `normaliseUrl()` now validates whitespace,
   scheme and hostname shape.
3. **No import path once connected** — the picker unmounted when the card flipped
   to Pause/Manage; importing continues on the source screen and is QA-covered.
4. **"Connected" was never logged** — the first successful import now writes a real
   `connected` event.
5. **Home's tile counted integration statuses** (`0/5`, hard-coded) instead of real
   sources; it now derives from the connection manager (`0/17`, rising with imports).
6. **The placeholder "Connected sources" sheet** was replaced by the centre;
   `qa-home` was updated to the new path rather than the UI being reverted.
7. **Badge/title collision at 430 px** — card headers now stack name → status →
   summary consistently.

### Verification

```
npx tsc -p tsconfig.app.json --noEmit   ✅
npm run build                           ✅ 588.45 kB JS (167.44 kB gzip) / 114.22 kB CSS
qa-sources.mjs     108/108 ✅   qa-home.mjs         45/45 ✅
qa-refine.mjs       68/68 ✅   qa-functional.mjs    18/18 ✅
qa-memories.mjs     91/91 ✅   qa-ask.mjs           69/69 ✅
qa-timeline.mjs     77/77 ✅   qa-reminders.mjs     94/94 ✅
qa-tasks.mjs        64/64 ✅   qa-voice.mjs         82/82 ✅
qa-flow / qa-empty  0 errors ✅
console errors: 0 (every suite)
```

Screenshots: `node qa-shots-sources.mjs` → 19 files in `/home/user/qa/sources-review/`
(fresh state, groups, permission flow, connected card, selected-scope, activity,
management, confirmations, 360 px, desktop, Home tile).

Report: [`IMPLEMENTATION-REPORT-SOURCES.md`](IMPLEMENTATION-REPORT-SOURCES.md).

### Remaining limitations

No Android permission can be requested in a browser, so phone sources stay
"Permission required" until the Kotlin build; no OAuth or Google integration of any
kind; no folder picking and no background scanning; imports are references, not
copies, and nothing re-syncs automatically; activity is local and capped at 200
events; the bundle is now 588 kB with no code-splitting (the sources screens are
the next lazy-load target).

---

## 20. Memory Intelligence Engine (v1.0)

**Goal.** Turn the memories already on the device into structured, searchable,
connected knowledge — locally, honestly, and without pretending a model exists.
No Supabase, no API keys, no simulated LLM, no fabricated entities/facts/edges, no
redesign of any existing screen.

### What shipped

| Area | Delivered |
| --- | --- |
| Pipeline | `LocalMemoryProcessor` — the ten named stages (received → content extraction → normalisation → metadata → entities → dates/events → category → relationships → indexing → result/error), synchronous and local |
| Content honesty | Notes/text read fully; links = typed text + address only (page never fetched); imported files = body only when it was a real text file; photos = no OCR; voice = only an existing transcript; statuses `done` / `partial` / `unsupported` / `failed` with per-record notes |
| Structured record | `MemoryIntelligence`: status, content kind, char/word counts, entities with evidence, dates, category, confidence, method, version, notes, attempts, fingerprint — **no second copy of the text** |
| Entities | Nine types (person, organisation, brand, place, product, project, event, date, topic) from cue-driven rules; deterministic ids; rename (with alias + automatic merge on clash), merge, delete |
| Relationships | Nine scored signals (shared person/project/place/event/organisation, same date, shared tag, shared topic, similar wording) with evidence, score, and method `extracted` / `inferred` / `user-confirmed` / `user-rejected`; rejections persist across rebuilds |
| Knowledge graph | `graph` route: deterministic radial SVG layout, pan, wheel/pinch zoom, per-type filters, tappable 18 px edge hit-areas, node panel, "why connected" panel with evidence, open the original memory, remove a connection, meaningful empty state |
| Index | `LocalMemoryIndexService` — literal inverted index with field weights (title ×3, tags/entity names ×2) and filters for category, tag, entity, person, project, date range, source; every hit carries its reasons; swappable behind one interface |
| Personal facts | Rule-based candidates only (project named twice, stated preference, recurring date, topic ×3), each with supporting memories, confidence, recorded date and review date; confirm / reject / edit / delete / add-your-own; nothing self-confirms |
| Analytics | Counters computed from stored records (indexed, completed, pending, failed, people, projects, places, events, topics, dates, upcoming, suggested/confirmed connections, fact counts, last run) |
| Queue | Derived from records — never-processed, text changed, failed — with per-item retry and retry-all |
| Integration | Memory lifecycle hooks (add/edit/delete), Sources imports, Voice/Quick Capture, memory detail panel with a "Remind me" bridge, Ask entity-aware re-ranking, Profile/Settings/Home entries; delete cleans record, entity mentions, relationships, facts and graph node |
| Architecture | `ContentExtractionService`, `MetadataExtractionService`, `EntityExtractionService`, `MemoryProcessor`, `RelationshipEngine`, `KnowledgeGraphService`, `MemoryIndexService`, `PersonalFactsService`, `ProcessingQueueService`, `IntelligenceAnalyticsService` + `LocalIntelligenceEngine`, all behind `ServiceRegistry`; derived data in five `lmru.local.intelligence.*` keys |

### Bugs found and fixed

1. Person cue swallowed the following verb ("Rahul Discussed") and split one
   person into two entities — replaced with a name walker + verb-tail list.
2. Cue matching was case-sensitive, so "Met Priya…" at a sentence start found
   nobody.
3. Function words and verbs became topics ("with", "owns"); topics now need a
   repeat and take their spelling from the title.
4. `partial` was returned for fully-read notes because an informational note
   downgraded it; status now describes coverage.
5. Unparsed content scored too high (photo 48, binary 55); now capped at 45, and 0
   when nothing is readable.
6. Graph edges were 1 px and untappable; added invisible 18 px hit strokes.
7. Dashboard tabs highlighted nothing (`.src-tab.on`, not `.active`).
8. The date row in memory detail collapsed with long context text.
9. A delete performed outside the app left a stale record — `refreshAll()` now
   reconciles first.

### Verification

```
npx tsc -p tsconfig.app.json --noEmit   ✅
npm run build                           ✅ 665.81 kB JS (189.92 kB gzip) / 121.82 kB CSS
qa-intelligence.mjs 97/97 ✅   qa-home.mjs       46/46 ✅
qa-refine.mjs       68/68 ✅   qa-functional.mjs 18/18 ✅
qa-memories.mjs     91/91 ✅   qa-ask.mjs        69/69 ✅
qa-timeline.mjs     77/77 ✅   qa-reminders.mjs  94/94 ✅
qa-tasks.mjs        64/64 ✅   qa-voice.mjs      82/82 ✅
qa-sources.mjs     108/108 ✅  qa-flow / qa-empty 0 errors ✅
console errors: 0 (every suite)
```

`qa-tasks` needed a clock fix (a task due at 19:00 "today" was overdue when the
suite ran later that evening); it now uses a time later the same day and asserts
whichever section is truly correct.

Screenshots: `node qa-shots-intelligence.mjs` → 19 files in
`/home/user/qa/intelligence-review/`. Report:
[`IMPLEMENTATION-REPORT-INTELLIGENCE.md`](IMPLEMENTATION-REPORT-INTELLIGENCE.md).

### Remaining limitations

Rule-based only: no summaries (hard `null`), no semantic search, no coreference,
no entity-to-entity facts. OCR, transcription and PDF parsing need the native
build. `same-source` relationships are modelled but not yet emitted. The graph
layout is a fixed ring (fine for tens of nodes), the index is rebuilt per search,
and the entity list is unpaginated — all correct at local scale, none optimised.
Bundle is 665.81 kB with no code-splitting; the intelligence screens are the next
lazy-load target.

---

## 21. Personal Answer Engine (v1.1) — Ask AI, upgraded

**Goal.** Turn Ask AI from a keyword responder into an assistant that understands the
*shape* of a question, retrieves real evidence from memories, facts, dates,
relationships, reminders and tasks, writes an answer from those records alone, and
shows exactly which record supports each claim. No new project, no redesign of other
screens, no LLM.

### 21.1 Architecture — seven services, five layers

```
question
  1  QuestionUnderstandingService   kind, tokens, time window, categories, reference, mode
  2  ContextResolverService         subject, or an explicit request to clarify
  3  ConversationContextService     what the last answered turn established
  4  EvidenceRetrievalService       memories · facts · relationships · reminders · tasks · dates
  5  AnswerComposer                 sentences, in the selected mode
  6  AnswerCitationService          evidence cards
  7  AnswerFeedbackService          feedback + single-record corrections
```

All seven are declared in `src/services/interfaces.ts` and implemented under
`src/services/assistant/`. `LocalAnswerEngine` wires them behind the existing
`AssistantService`, so `Ask.tsx` still calls `services.assistant.ask()`.

The v1.0 reply shape was preserved (`intent`, `status`, `followUp`, `contextIds`,
`isLocal`) and extended (`mode`, `kind`, `evidence`, `clarification`, `usedContext`),
so the previous 69-check Ask suite stayed green through the swap.

### 21.2 Retrieval, ranking and honesty rules

- Warm index: `MemoryIndexService.ensure()` compares a record signature; `upsert` and
  `remove` patch incrementally. A question never triggers a rebuild.
- Additive scoring with a stated reason per contribution; **relevance floor** at 25 %
  of the top score so a shared category or a shared week is not mistaken for evidence.
- Limits per mode: quick 3 / detailed 6 / explore 8 memories, explore 10 links.
- A category word is a **filter**, not a subject, unless the question asks for a shelf.
- Person candidates must be named after a person cue in the record — a person-shaped
  extraction that is not a name can never appear as a clarification choice.
- Conflicts: same date label + different dates, or same phrase + different ISO dates →
  both records kept, both flagged, explained in the answer.

### 21.3 Answer modes

| Mode | Output |
| --- | --- |
| Quick | one paragraph: strongest record + verbatim excerpt, what else exists, facts, conflicts |
| Detailed | bullet per record with date, category, capture source and match reason; then dates, facts, links, conflicts |
| Explore | connections: people, projects, places, dates, linked records |

The mode is selectable, sticky, and stamped on every answer ("Quick mode" …).
A question that asks for connections temporarily switches to Explore.

### 21.4 UI changes (Ask screen only)

- mode selector under the honesty strip, with a one-line hint for the active mode;
- answer badges: local demo · mode · follow-up · status (partial / needs clarification);
- conflict block listing both records with their own values;
- clarification buttons that re-ask with the chosen subject;
- evidence cards: title, match reason, verbatim excerpt, category, date/due/deadline,
  capture source, qualitative strength, `Disagrees` / `Confirmed by you` /
  `Unconfirmed fact` / `Linked record` badges, plus Correct / Dismiss / Remove link;
- feedback row with persisted verdicts;
- dynamic ✨ suggestion chips (static capability chips kept);
- `Clear context` with a visible divider;
- honesty strip rewritten: "No AI service is connected. A local, rule-based retrieval
  engine reads the memories saved on this device — no language model, no cloud,
  nothing sent anywhere."

### 21.5 Verification

| Suite | Result |
| --- | --- |
| qa-answer-engine (new; the 12 mandated scenarios) | **57/57** |
| qa-ask · qa-home · qa-refine · qa-functional | 69 · 46 · 68 · 18 |
| qa-memories · qa-timeline · qa-reminders · qa-tasks | 91 · 77 · 95 · 65 |
| qa-voice · qa-sources · qa-intelligence | 83 · 109 · 98 |
| qa-flow · qa-empty | pass, 0 errors |

Every suite ran with **0 console errors**. The new suite additionally checks that each
quoted excerpt is a verbatim substring of the memory it cites, that a deleted record
disappears, and that an edited record is re-read.

Bundle: **702.89 kB JS (200.91 kB gzip) · 126.97 kB CSS (21.10 kB gzip)** — up
37 kB from v1.0, entirely the new engine and its UI.

Report: [`IMPLEMENTATION-REPORT-ANSWER-ENGINE.md`](IMPLEMENTATION-REPORT-ANSWER-ENGINE.md).
Screenshots: `/home/user/qa/answer-engine/` (15 files). Feature reference:
[`ASK-AI.md`](ASK-AI.md).

### 21.6 Known gaps carried forward

Lexical matching only (no embeddings); template composition rather than free-form
synthesis; the v1.0 extractor still emits occasional non-name "person" rows (filtered
from clarification choices, visible on Intelligence); one-turn context; no
summarisation of unextracted documents; category+word questions can lead with the
wrong shelf member. The next honest step for this feature is a real extraction/OCR
pass and, behind these same interfaces, a model for synthesis — not more templates.

## 22. AI Provider Architecture & LLM Integration Readiness (v1.2)

**Goal:** make LMRU genuinely ready for a language model without shipping one, and without pretending it
has one. Architecture, local implementations and testing only.

### 22.1 What was built

| Layer | File | What it does today |
| --- | --- | --- |
| Provider host | `services/ai/providers.ts` | timeout (8 s, `AbortController`), bounded retry with backoff, cancellation, typed errors; unconfigured chat/embedding/summarization/entity/intent adapters that throw `unavailable` |
| Registry | `services/ai/registry.ts` | `register` / `unregister` / `list` / `active`; the eight-row capability truth table computed from adapter + consent + local availability |
| Local adapters | `services/ai/localAdapters.ts` | rule-based intent, rule-based entity extraction, extractive summarizer (quotes only), a composer adapter that refuses free-form generation |
| Privacy | `services/ai/privacy.ts` | `lmru.local.ai.privacy`; eight facts; `canUseExternal()` always false without a registered remote provider |
| Usage | `services/ai/usage.ts` | `lmru.local.ai.usage`; requests, engine split, latency, errors/timeouts/fallbacks; tokens & cost only when reported |
| Grounding | `services/ai/grounding.ts` | claim extraction from `[memory:<id>]` markers; validation that the claim's own words appear in the cited record; rejection list |
| Embeddings | `services/ai/embeddings.ts` | sentence chunker with overlap + FNV-1a fingerprints, real cosine similarity, persistent index with model/version, `available() === false`, no fabricated vectors |
| Summaries | `services/ai/summaries.ts` | summarisation pipeline + citation validation of the summary itself |
| Orchestrator | `services/ai/orchestrator.ts` | intent → retrieval → evidence → generation → citation → final, with per-stage trace, grounded prompt builder, visible fallbacks |
| Screen | `screens/AiProviders.tsx` | provider status, adapters, eight capabilities with off switches, privacy facts, semantic-search status, runnable extractive summary, usage counters, grounding contract |

`services.assistant` is now `OrchestratedAssistant` wrapping the v1.1 `LocalAnswerEngine`; every existing
call site and screen is unchanged. Ask answers gained a footer naming the engine and stage count.

### 22.2 Honest capability state at v1.2

Works locally: NLU, entity extraction, relationship understanding, conversation context, extractive
summarization. Awaiting a provider: semantic search, complex QA, recommendations. None claims a provider.

### 22.3 Verification

| Suite | Result |
| --- | --- |
| **qa-ai-provider (new)** | **54/54** |
| qa-answer-engine · qa-ask | 57 · 69 |
| qa-home · qa-memories · qa-timeline · qa-refine | 46 · pass · 77 · pass |
| qa-reminders · qa-tasks · qa-voice | 94 · 64 · 82 |
| qa-sources · qa-intelligence · qa-functional | 108 · 97 · pass |
| qa-flow · qa-empty | pass, 0 errors |

Network log (installed before first navigation, spanning the stub-provider tests too): **0 external
requests**, no personal data in any request. Memories byte-identical before/after.

Bundle: **743.13 kB JS (212.27 kB gzip) · 129.85 kB CSS (21.73 kB gzip)** — +40 kB JS from v1.1, all
architecture and one screen. The dev-only inspection hook is absent from the production bundle.

### 22.4 Known gaps carried forward

No model-written sentence, no embeddings, no hybrid ranking, no vector dedupe. Extractive summaries cannot
connect two records. Per-stage timings for the local engine are reported as one block. Cancellation is
plumbed but unused because nothing is slow enough to cancel. Rate limiting, cost estimation and secure key
storage remain interface-level. The AI screen is reached from Settings rather than a sixth tab.

The next honest step is a single real provider behind `ChatCompletionProvider` + `EmbeddingProvider`, with
the grounding contract already in place to reject anything unverifiable.

---

## 23. Integration Audit, Data Safety & Scale (v1.3)

**Goal:** stop building layers and prove the whole product works as one thing — then fix what that
proof exposes. No new integrations, no provider, no sync.

### 23.1 What was built

| Area | File | What it does now |
| --- | --- | --- |
| Storage integrity | `services/local/storage.ts` | write-failure events, `storageHealth()`, `ownedKeys()`, `approxBytes()`; a failed write announces itself instead of vanishing |
| Backup / restore | `services/data/backup.ts` | real JSON export of every owned key, validation with reasons, merge and replace import, health report, reset, derived rebuild |
| Unified search | `services/search/global.ts` | one grouped query across memories, reminders, tasks, people, projects, events and documents, each hit carrying its match reason |
| Bulk operations | `screens/Memories.tsx` | selection mode, select-all, star/unstar/delete, confirmation sheet that names what the delete also removes |
| Windowing | `screens/Memories.tsx` | 60 rows per layout with an explicit "show more" and a "showing all N" note |
| Offline honesty | `components/connectivity.tsx` | plain-language offline banner: what still works, and that nothing is being synced |
| Code splitting | `App.tsx`, `lib/prefetch.ts` | five tabs eager, sixteen screens lazy, all warmed during idle so offline navigation still works |
| Duplicate gate | `components/quickCapture.tsx`, `screens/AddMemory.tsx`, `services/sources/imports.ts` | no duplicate note, no duplicate file — including the same file handed over from two sources |
| Graph honesty | `services/intelligence/graph.ts`, `screens/KnowledgeGraph.tsx` | node caps plus a visible "showing X of Y" notice |
| Scale | `services/intelligence/relationships.ts`, `processor.ts` | index-driven candidate pairs and single-write passes |

### 23.2 Defects fixed

Ask classified "invoice" as an audio question (substring match on "voice") and answered "nothing
found"; the derived layer was never reconciled on app open, so restored or re-indexed records were
invisible; a 1,000-memory library froze the tab (O(n²) pairs plus a full table write per memory);
the same file from two sources became two memories; the full capture screen had no duplicate gate;
the capture button covered the bulk delete button; lazy screens failed offline.

Measured after the fix, on 1,000 memories: `processAll` **52 ms**, relationship rebuild **289 ms**,
Home boot **~870 ms**, library mount **60 cards**, unified search **48 ms** engine time, Ask **~400 ms**
with citations.

### 23.3 Verification

| Suite | Result |
| --- | --- |
| **qa-integration (new, 5 workflows + integrity + offline + scale + viewports)** | **82/82, 0 console errors** |
| qa-answer-engine · qa-ai-provider · qa-timeline | 57 · 54 · 77 |
| qa-memories · qa-reminders · qa-tasks · qa-voice · qa-ask · qa-intelligence · qa-sources | FAILS 0 |
| qa-home · qa-functional · qa-flow · qa-empty · qa-refine | pass |

Screenshots: `qa/integration/01-empty-search.png` … `08-desktop.png`, plus a real `backup.json`.

Bundle: **588.5 kB JS (main) · 133.4 kB CSS**, sixteen lazy screen chunks warmed after first paint.

### 23.4 Known gaps carried forward

No backend and no sync — local storage plus a manual export is the whole durability story. Offline
works per-session because chunks are cached by the browser, not by a service worker. Ask remains
literal matching with deterministic ranking. `facts: []` is still an unimplemented surface. Topic and
entity extraction stays conservative and occasionally wrong on compound phrasing. Cross-source file
identity is name + size, not a content hash. Storage quota remains the hard ceiling.

The next honest step is still one real provider behind the existing interfaces — and, before that, a
service worker so a cold start works offline.

## 24. v1.4 — Native Android foundation

### 24.1 What the phase delivered

| Item | Where | Note |
| --- | --- | --- |
| Capacitor 7 Android project | `android/` | AGP 8.7.2 · Gradle 8.11.1 · Kotlin 2.0.21 · compile/target 35 · minSdk 23 · appId `com.letmeremindyou.app` |
| The plugin | `…/app/LmruNativePlugin.kt` + `MainActivity.java` | 35 `@PluginMethod`s, registered at runtime before the WebView loads |
| Bridges | `…/app/bridges/` (11 files) | device info, permissions, media, documents/SAF, notifications, background, audio capture, speech, secure storage, `UriSupport`, `Results`, `IsoTime` |
| Receivers | `…/app/receivers/` | `AlarmReceiver` fires a scheduled task and posts its notification; `BootReceiver` re-arms after reboot |
| TS seam | `src/services/native/` (13 modules) | `bridge.ts` is the only file that touches `Capacitor.Plugins.LmruNative`; no bridge → `unavailable` with a reason, before any validator |
| Capability screen | `src/screens/NativeStatus.tsx` (route `native`) | 19 rows, browser twins, live verdict, Re-check |
| Contract verifier | `scripts/verify-native-contract.mjs` | 34 TS calls · 35 Kotlin methods · 9 manifest permissions |
| Native QA | `qa-native.mjs` | 40 checks over the real TS seam in a browser |

### 24.2 Verification levels

| Level | Verdict |
| --- | --- |
| Source written | done |
| Standalone `kotlinc` | 29 classes, 0 errors |
| Full Gradle build | **BUILD SUCCESSFUL in 1m 21s** |
| APK generated | **yes** — 4,578,796 B, inspected with `aapt2` / `unzip` / `dexdump` |
| Physical device | **never** — no device or emulator available; the plugin has never executed |

### 24.3 The defect that mattered

Eight Gradle runs died with "daemon disappeared". It was **not** the JVM heap: `dmesg` reported
`global_oom, task_memcg=/user` — a container-wide OOM — because `/tmp` in this environment is tmpfs and
the 592 MB Android SDK plus the 212 MB JDK were resident in RAM on a 1,982 MB box with no swap. Moving
both toolchains to ext4 `/var/tmp` freed 553 MB and the next build passed with the original
`-Xmx896m`. aapt2 also rejected a `--` token inside an XML comment in
`ic_launcher_background.xml`; that file was rewritten.

### 24.4 Verification

| Suite | Result |
| --- | --- |
| **qa-native (new)** | **40/40, 0 console errors, 0 external requests** |
| qa-integration · qa-reminders · qa-tasks · qa-sources | 82 · 94 · 64 · 108 |
| qa-intelligence · qa-voice · qa-timeline | 97 · 82 · 77 |
| qa-answer-engine · qa-ai-provider | 57 · 54 |
| qa-memories · qa-ask · qa-home · qa-functional · qa-empty · qa-refine · qa-flow | all green |

`tsc --noEmit` clean · `oxlint src` 63 warnings / 0 errors · `vite build` ✓ · `cap sync android` ✓.

### 24.5 Known gaps carried forward

The APK has never been installed or launched. Permission grants and denials, the SAF picker, alarm
delivery, `BootReceiver` re-arming, Do-not-disturb, foreground-service survival under OEM battery
managers, TTS engine presence and keystore behaviour are all unobserved. `assets/capacitor.plugins.json`
is `[]` inside the APK by design (runtime registration). Only `assembleDebug` has run — no release
build, no signing, no R8 rules. Contacts and calendar stay declared-but-unsupported.

The next honest step is **one device and one install**, with a written record of what happened — not
more native surface area.

## 25. v1.5 — Release preparation and hardening

### 25.1 What the phase delivered

| Area | Where | Note |
| --- | --- | --- |
| Schema versioning + migrations | `services/data/schema.ts` | schema v2, idempotent chain, pre-upgrade snapshot, corrupt-key detection |
| Integrity + safe repair | `services/data/integrity.ts` | duplicate ids/records, unreadable dates, dangling links, stale index, quota, refused writes |
| Undoable deletion | `services/data/deletions.ts` | recovery point before every delete, toast Undo, restore after reload |
| Transactional storage | `services/local/storage.ts` | `writeMany()` with rollback, quarantine, `readResult()`, quota estimate |
| Backup hardening | `services/data/backup.ts` | all-or-nothing merge/replace, stricter validation, snapshot before replace |
| Data & recovery screen | `screens/DataHealth.tsx` | schema, integrity, storage, quarantine, deletions, tools |
| Back navigation | `lib/back.ts` + `store/AppContext.tsx` | one decision rule, Capacitor `App` listener, `popstate` sentinel |
| URL safety | `lib/urls.ts` | only `http(s)` becomes an anchor |
| Release config | `android/app/build.gradle`, manifest, `res/xml`, `styles.xml` | versionCode 2 / 1.5.0, R8 + shrink + keep rules, signing gate, cleartext refused, adjustResize, bars, cutout |
| Release QA | `qa-release.mjs` | 65 checks over migration, corruption, undo, back, privacy, a11y, viewports |

### 25.2 Defects found and fixed

Fifteen, listed with severity in `docs/RELEASE-READINESS.md` §2. The three that
mattered most: a corrupt key was read as empty and then overwritten (silent data
loss); replace-import could leave a device half-restored; and deletes were
irreversible while the reminder path could throw behind a success toast. Two
further defects were introduced during this phase and caught by the new suite
before it finished (a `<main>` landmark broke the scroll chain; the toast fix
initially removed tap-to-dismiss).

### 25.3 Verification

| Gate | Result |
| --- | --- |
| `tsc -p tsconfig.app.json --noEmit` | clean |
| `oxlint src` | 64 warnings, 0 errors |
| `verify-native-contract.mjs` | ✓ 34 TS / 35 Kotlin / 9 permissions |
| `vite build` | ✓ main 613 kB / 186 kB gzip |
| `cap sync android` | ✓ |
| `assembleDebug` | **BUILD SUCCESSFUL in 1m 48s** |
| `assembleRelease` (R8) | **BUILD SUCCESSFUL in 1m 9s** |
| qa-release (new) | **65/65** |
| 16 pre-existing assertion suites + screenshot tour | all green, 0 console errors |

Performance (production build, Chromium, 390×844): FCP 144 ms, DCL 96 ms, boot
with 300 memories 101 ms, library first paint 13 ms, heap 10 MB, 0 external
requests. No optimisation was justified by the measurements.

### 25.4 Known gaps carried forward

No device run, no signing key, no AAB, no store assets or Data Safety form.
Contacts/calendar stay declared-but-unsupported and should be removed or
implemented before a store submission. The 613 kB main chunk is the one
performance risk; deferring the intelligence engine behind first paint is the
recorded mitigation, not a change made blind.

The next honest step is unchanged from v1.4 and now more specific: **one device,
one install of the release APK, and the checklist in
`docs/ANDROID-TESTING-CHECKLIST.md` worked through in order.**

---

## 26. v1.6 — Universal Document & Media Understanding Engine

### 26.1 What was built

A document pipeline beside the existing layers, not a replacement for any of
them: `src/services/documents/` contains content detection (`detect.ts`), a
dependency-free ZIP reader (`zip.ts`), real PDF/DOCX/text parsers
(`extract/*.ts`), media metadata readers (`extract/media.ts`), capability gating
(`capabilities.ts`), field extraction with evidence offsets (`fields.ts`),
rule-based classification (`classify.ts`), a sequential queue (`queue.ts`), local
storage (`store.ts`), the review→approval workflow (`process.ts`, `index.ts`) and
the Ask AI bridge (`askBridge.ts`). Two screens (Documents, Document review) and
one Settings entry point were added; `SourceKind` gained `document`; Ask AI's
evidence set gained `EvidenceDocumentRef`.

No existing module was rebuilt: memories are still created through
`MemoryService.create`, duplicates still go through `findDuplicate`, citations
still go through `buildCitations`, storage still goes through the v1.5
primitives, and the entity rules are reused rather than re-written.

### 26.2 Verification

| Gate | Result |
| --- | --- |
| `tsc -p tsconfig.app.json --noEmit` | clean |
| `oxlint src` | 66 warnings, 0 errors |
| `verify-native-contract.mjs` | ✓ 35 Kotlin methods / 9 permissions / 1 plugin (unchanged) |
| `vite build` | ✓ main 673.91 kB / 206.22 kB gzip |
| qa-documents (new) | **57 / 57**, 0 console errors, 0 external requests |
| qa-release | **65 / 65** |
| qa-intelligence | **97 / 97** |
| qa-answer-engine | **57 / 57** |
| qa-home | pass |

Measured extraction (Chromium): 120-page 564 KB PDF → 79 ms; 6.96 MB text → 47 ms;
DOCX with a table → 56 ms; 2-page PDF with one scanned page → 14 ms. Whole import
of ~7.5 MB including hashing and storage → 2.1 s, storing 1.2 MB.

### 26.3 Gaps this phase makes explicit

- **Byte-level SAF reads.** `documents.pick()` returns metadata and decoded text,
  not bytes; the byte pipeline therefore runs on files from the WebView's file
  chooser. Adding `readDocumentBytes(uri)` to `LmruNativePlugin` is the next native
  task and unblocks folder imports.
- **OCR and file transcription** remain unavailable and are reported per file.
- **Large-text storage.** Extracted text lives in localStorage under a 200k-character
  per-document cap; moving it to IndexedDB is the obvious v1.7 change.
- **No device run.** All numbers above are Chromium; the APK still carries v1.5
  assets until the next Gradle build.
