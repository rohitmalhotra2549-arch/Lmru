# Let Me Remind You (LMRU)

A premium, mobile-first memory companion: capture anything, attach reminders, and find it again later.

**Current phase: v2.6.0-dev — Proactive Personal AI Assistant plus optional, consent-gated Claude answers grounded in retrieved records.**
Your Life. Remembered. — and now also *noticed*. LMRU reads the notes you already saved, finds the
sentences that read like commitments, works out dates, and offers each as a **suggestion**: approve it
and it becomes a task or reminder with its original evidence; ignore it and nothing happens. Local
retrieval remains in control. If you explicitly enable Claude, only the excerpts allowed by the
privacy settings may go to the configured proxy; the browser never calls Anthropic directly, and no
API key is bundled in the app. The offline/local engine remains available when the provider is absent,
consent is off, evidence is withheld, or the backend cannot be reached.

## Proactive assistant at a glance (v2.2)

| You wrote | What the app does |
| --- | --- |
| "Remind me to send the audit report tomorrow at 9am." | one suggestion: *you asked to be reminded* → approve → a reminder at 09:00 with the sentence as evidence |
| "I promised Rahul the revised proposal before Friday." | *reads as a promise*, person **Rahul**, "before Friday" resolved against the note's own date — a suggestion, not a task |
| "I should visit Mumbai someday." | labelled **an intention**: kept in the briefing as `noted`, and `approve` refuses to schedule it |
| "I sent the contract yesterday." | labelled **already done**; it can never become a task |
| "the invoice for the Sharma project is due on 20 March" | a dated deadline suggestion, with the year flagged as inferred |
| two notes about the same promise | one detection, deduped on person + action + resolved day |
| "What am I waiting for from Priya?" | quotes the sentence that says so, or says nothing is outstanding |
| "Did I finish everything from yesterday's meeting?" | lists what may still be open, with evidence, and never claims you forgot it |

**What it will not do:** create a task or reminder without your approval; treat a hedge as a
commitment; invent a date, a person, a deadline or an event; send a message on your behalf; infer how
anyone feels about you; claim it succeeded before the record exists; or show a populated briefing it
cannot source.

## On your phone, and how it is verified (v2.2 / P25)

The current build is **`artifacts/lmru-2.6.0-dev.apk`** — 45,127,156 bytes, SHA-256
`7f74759a24e247b808ccaef966d4e0ac8c58220d882f9eb19990fff9bca8fdae`, `com.letmeremindyou.app`, versionCode 8 / `2.6.0-dev-debug`, debug-signed, minSdk 23,
targetSdk 35, **arm64-v8a + armeabi-v7a** (phones only — the x86/x86_64 copies of the OCR and speech
libraries that made the first build 86 MB are not in it). Production Capacitor config inside the APK
(no `server.url`, cleartext blocked, WebView debugging off).

**This build has no demo data (v2.5.0-dev).** The 28-record sample library is gone — no demo button on
Home, no sample loader on Memories, no "load sample data" in Settings — and a fresh install opens
genuinely empty. A boot cleanup removes any provable demo rows an older build left behind (`isDemo:
true` or a `demo_…` id) without touching a row it cannot classify; ambiguous rows are preserved and
reported. Every count, card, timeline event and Ask answer comes from records the user actually wrote,
or it is an honest empty state. QA suites now seed an isolated `lmru.qa.*` namespace only (`?qa=1`);
the production keys of a normal run are never written by a test. **Removing demo data does not make
the app production-ready.** AI retrieval remains local keyword matching; Claude is an optional,
consent-gated writer for retrieved evidence when a backend is configured. Online sources are still
"not connected", and the gallery still lists photos without understanding them. Details: [`docs/IMPLEMENTATION-REPORT-DEMO-REMOVAL.md`](docs/IMPLEMENTATION-REPORT-DEMO-REMOVAL.md)
and [`docs/DEMO-DATA-AUDIT.md`](docs/DEMO-DATA-AUDIT.md).

**The phone gallery is now in the app (v2.4.0-dev).** Add a memory → **Import from phone**, or the Ask AI
paperclip, or Profile → **Phone gallery**. That screen shows the access ladder in plain words (whole
gallery / selected photos / picker only), MediaStore's own photo count — rendered as `—` when the phone
will not give one, never as a guess — a discovery run you start, pause, resume or cancel, and a list of
the photos you picked. `Browse library` still opens LMRU's own memory library and is not the phone.
**What it still cannot do:** read what is inside a photograph. No OCR, no classification, no visual
search, no background scanning, no upload.

**The app now tests itself on the phone it is running on.** Profile → **Device verification** holds 58
tests in 8 phases (vault, documents, audio, people, reminders, lifecycle, privacy, product): 9 that the
phone can answer automatically, 49 that need a person, and 3+ that destroy data and are gated behind a
backup confirmation. Unrun tests read "Not run" — nothing is passed by default, a manual verdict cannot be
recorded by the app itself, and a browser run labels itself *"not device evidence"*.

The exported report contains the device, the app version, the vault state and each test's status. It
contains **no** record text, no contact details, no transcripts, no passphrases or keys — verified by
planted canaries in `qa-device-verify.mjs` (49 checks, 49 pass).

**Honest status: nothing here has run on a physical phone.** Class A = 0, emulator (B) = 0, browser (C) =
10, compile/static (D) = 8, still needs the phone (E) = 40. The 43 MB APK builds, packages and inspects
correctly; whether a notification fires after a reboot is a question only your phone can answer.

Start here: [`docs/INSTALL-AND-FIRST-RUN.md`](docs/INSTALL-AND-FIRST-RUN.md) (installing, first run,
diagnostics, safe uninstall) · [`docs/DEVICE-TEST-CHECKLIST.md`](docs/DEVICE-TEST-CHECKLIST.md) (the 30
groups, starred priorities, sample data) · [`docs/DEVICE-VERIFICATION-STATUS.md`](docs/DEVICE-VERIFICATION-STATUS.md)
(A–F classification of all 58) · [`docs/ANDROID-BUILD-AUDIT.md`](docs/ANDROID-BUILD-AUDIT.md) (the native
contract, the manifest, the seven findings) ·
[`docs/IMPLEMENTATION-REPORT-ANDROID-DEVICE.md`](docs/IMPLEMENTATION-REPORT-ANDROID-DEVICE.md) (the 15
acceptance points and the caveats).

## Memory engine at a glance (v2.1)

| Question | What the app does |
| --- | --- |
| "How much did I spend on TrainConnect?" | adds only payments, quotes the records used, discloses the quotation it did not count |
| two figures in one record | names both in the answer, keeps the disagreement |
| ₹ and $ in the same answer | refuses a single total, lists each currency |
| a "fee" | counts it in neither total and explains why |
| "what did I need to do afterwards?" | resolves "afterwards" to the meeting, then audits the tasks that came after it |
| "it" with no history | refuses instead of inventing a subject |
| a question naming your document | answers from the page, with the page number |

Start here: [`docs/IMPLEMENTATION-REPORT-MEMORY-ENGINE.md`](docs/IMPLEMENTATION-REPORT-MEMORY-ENGINE.md)
(the Phase 15 twenty-point acceptance report) and
[`docs/AUDIT-MEMORY-ENGINE.md`](docs/AUDIT-MEMORY-ENGINE.md) (the Phase 1 audit it was built on).

## Security at a glance (v2.0)

| | Browser | Android |
| --- | --- | --- |
| Records on disk | AES-256-GCM ciphertext | AES-256-GCM ciphertext |
| Data key | derived-wrapped, non-extractable `CryptoKey` | wrapped by an Android Keystore key |
| Unlock | vault passphrase (PBKDF2-SHA256, 600 000 rounds) | `BiometricPrompt` behind an auth-bound key, or the passphrase |
| Lock | removes the key from the process | same, plus `FLAG_SECURE` (opt-in) |
| Backup | encrypted `.lmrub` file, restores anywhere with the password | same file, same guarantee |
| Delete everything | verified by reading raw storage, key destroyed last | same, plus Keystore aliases |

Start here: [`docs/SECURITY-ARCHITECTURE.md`](docs/SECURITY-ARCHITECTURE.md),
[`docs/ENCRYPTION-AND-KEY-MANAGEMENT.md`](docs/ENCRYPTION-AND-KEY-MANAGEMENT.md),
[`docs/BACKUP-AND-RESTORE.md`](docs/BACKUP-AND-RESTORE.md),
[`docs/DATA-DELETION.md`](docs/DATA-DELETION.md).
The phase report — audit findings, the twelve defects the tests caught, the full test ledger and
what is still compiled-only — is
[`docs/IMPLEMENTATION-REPORT-SECURITY.md`](docs/IMPLEMENTATION-REPORT-SECURITY.md).


## Run

```bash
npm install
npm run dev      # http://localhost:5173
npm run build    # type-check + production build
```

## Home screen (v0.2)

The Home screen is the product's front door and is built to feel like a personal assistant:

- **Greeting** — profile name, live date and clock (refreshes every 30s), and one calm assistant line
  derived from actual data (overdue → due today → needs attention → quiet).
- **Ask me anything** — multiline composer with the exact placeholder
  “Ask me anything. I'll help you remember...”, send + mic buttons, four example questions, and
  recent questions persisted locally with a Clear action. Sending transitions into the Ask screen
  already answering.
- **Daily briefing** — overdue, tasks today, next reminder, the nearest important date and what was
  saved this week; a helpful empty state when there is nothing.
- **My memory** — memories, documents, photos, important dates and connected sources, all counted
  from real local records (sources honestly reads `0/5`).
- **Recently remembered** — cards with category, date, source and description, plus eight category
  filters and a working empty state.
- **Upcoming & important** — tasks due today (tick them off inline), overdue tasks and reminders,
  upcoming reminders, deadlines and expiring warranties — all read from the same records the
  Reminders and Tasks screens use.
- **Quick actions** — add memory, add reminder, save a note (functional sheet that writes a real
  memory), reminders list, tasks list, connect a source (honest status sheet).

## Navigation (v0.3)

Primary destinations: **Home · Memories · Ask AI · Timeline · Profile**, plus a floating capture
button that sits above the bar and never takes a destination slot — it opens **Quick Capture**
(and a microphone chip beside it opens the voice assistant). **Sources** is reachable from Profile,
Settings and Home; it is a full-screen route, not a tab.

Reminders is intentionally **not** a tab — it is reachable from Home (briefing rows, the “Upcoming &
important” section header), Home's Quick Actions (“Reminders”), Profile → Reminders, Timeline rows
and the assistant flows. It has a back affordance everywhere.

## Ask AI

A conversational assistant over a **deterministic local retrieval pipeline**:
query understanding → field-weighted retrieval → conversation context → answer
generation → citations. Answers cite the exact memories they came from (with
the reason each matched), follow-ups reuse the previous result, and when nothing
matches it says “I couldn’t find this information in your saved memories yet.”
Conversations are persisted separately from memories with new / history /
rename / delete / clear.

No model, no API key, no network call — and the screen says so. See
[`docs/ASK-AI.md`](docs/ASK-AI.md).

## Timeline

Every saved note, purchase, booking, document, appointment and reminder, arranged
as a visual history. Event cards are **derived** from existing records (nothing is
duplicated), carry their own event date *and* the date they were added, and are
grouped into Today · Yesterday · Earlier this week · Earlier this month ·
Previous months · Previous years — with a clearly labelled “Date unknown” group
for records that have no event date rather than an invented one.

Three views (Day / Week / Month with an interactive calendar that badges dates
holding records), search over titles, descriptions, categories and tags, twelve
type filters, five date ranges plus a custom range, newest/oldest sorting, a
strictly-future Upcoming section, related records derived only from real stored
links (same reminder link, link, document, date or tag), and an event sheet that
opens the original memory or reminder, edits its date, completes or deletes it.

Docs: [`docs/TIMELINE.md`](docs/TIMELINE.md).

## Smart Reminders & Tasks

Reminders and tasks are two separate local collections. Reminders answer “when should I be nudged?”,
tasks answer “what do I still have to do?” — neither is a memory, and neither is copied anywhere.

**Reminders** — header “Never Miss What Matters”, today's date and an open/overdue/today count,
Overdue · Today · Tomorrow · Upcoming · Completed sections with counts, search across titles,
descriptions, notes and categories, six filters (All / Today / Upcoming / Overdue / Completed / High
priority) and date/priority sorting. Create and edit with title, description, date, time, repeat
(Never / Daily / Weekly / Monthly / Yearly / Custom-every-N-days), priority, category, notes and an
optional memory link — with real validation (a new reminder may not be in the past). A detail screen
shows date, time, repeat, category, status, created date and completion, with Mark complete / Reopen,
Snooze (10m · 30m · 1h · Tomorrow 9am · custom), Edit and Delete.

**Tasks** — hero, live progress bar, search, six filters, deadline/priority sort, and
Overdue · Due today · Upcoming deadlines · No deadline · Completed sections. Deadline is optional
(“no deadline” is a real state), status is explicit (Pending / In progress / Completed, with
Start / Pause), and past-due open tasks always read Overdue.

**Smart add** — a deterministic local parser turns “Remind me tomorrow at 10 AM to call the
electrician” into an editable draft with date, time, repeat and category, shows exactly what it
understood before saving, and asks (“Did you mean 10 AM or 10 PM?”) instead of guessing. It is
replaceable behind one function when a real model arrives.

**Recurring reminders never duplicate.** Completing one advances the same record to its next
occurrence and increments a completion counter; each collection is written once, not once per view.

**Notifications are honest.** Browser notifications fire only if the browser supports them and
permission is granted, and only while the app is open (foreground watcher). Background delivery is
labelled as a native-Android placeholder with the exact requirements; closing the app means nothing
fires.

Docs: [`docs/REMINDERS.md`](docs/REMINDERS.md).

## Sources & connections

A Sources & Connections Centre that is honest about what a browser can do. Seventeen sources in
four groups — **Phone content** (photos, videos, audio, documents, downloads), **Personal
information** (notes, contacts, calendar, reminders), **Online accounts** (Google account, Search
Activity, Gmail, Drive, Photos) and **Other sources** (shared links, manual imports, future
integrations).

- **Every card shows its real status**: Not connected, Connected, Permission required, Paused,
  Unavailable or Coming soon — derived from evidence (records that actually exist, permissions that
  actually resolved), never from a button tap. A last-import date and an item count appear only when
  a real import happened.
- **Works today**: importing files through the system picker (documents, downloads, notes, media,
  manual imports) with real duplicate prevention, saving a link, pausing/resuming imports, viewing
  and excluding imported items, disconnecting (which keeps what was already imported), deleting
  imported memories with confirmation, a real activity log, pause-all, JSON export, and a
  typed-`DELETE` full wipe.
- **Android permissions are named, explained and never faked.** Photos, videos, audio, contacts and
  calendar show *Permission required* → *Native Android integration required* with the exact
  permission (`READ_MEDIA_IMAGES`…), Android 14 partial media access, and the settings path. The
  Kotlin contracts for permissions, the Storage Access Framework and MediaStore live in
  `src/services/sources/native.ts`.
- **No Google account, no OAuth, no password field.** Gmail/Drive/Photos say “Connect when
  integration is available”; Google Search Activity says “Automatic sync not available” and offers
  the two things that do work — save a result link, or import a file you exported yourself.
- **Origin is tracked for every imported record** (source, import date, stable external id), so a
  source can be reviewed, paused or deleted from without touching the original files.

Docs: [`docs/IMPLEMENTATION-REPORT-SOURCES.md`](docs/IMPLEMENTATION-REPORT-SOURCES.md).

## Voice assistant & Quick Capture

**Voice assistant** (`voice` route, reachable from the mic chip in the bar, the floating button,
Home's Quick Actions and the capture buttons on Tasks/Reminders/Ask) is a real speech flow, not a
mock: tap the orb → the browser's own `SpeechRecognition` transcribes one utterance → the text
appears live and stays **editable** → a local grammar turns it into a structured draft → you confirm
→ a normal reminder / task / memory / note is written through the same local services as the forms.

- **Honest capability reporting.** The screen probes `SpeechRecognition`, interim results, the
  microphone permission, secure-context status and `speechSynthesis` at runtime and prints what it
  finds. Where recognition is missing (Firefox, plain HTTP) the screen switches to typing and says
  why. **There is no fake transcription anywhere.**
- **Permission only on a tap.** Nothing touches the microphone on load or on navigation; the browser
  dialog is triggered from the orb's own click handler. Denied, no-mic, busy-mic, network and
  `no-speech` failures each get their own message and a **Type instead** escape.
- **Nothing is saved without confirmation.** The card reads “Check this before I save it. Nothing is
  stored yet.” Title, date, time, priority, category and repeat are all editable, and Save stays
  disabled when a date, time or AM/PM is genuinely missing — the parser asks rather than inventing.
  Editing the transcript and pressing **Interpret again** re-runs the parser on your wording.
- **No audio is stored.** There is no audio key in storage at all; a voice note keeps the transcript.
- **Privacy.** One utterance per tap, a visible recording indicator with an elapsed timer, a Cancel
  that discards everything, and no background, continuous or secret listening — the app says so.
- **TTS** uses the platform synthesiser where it exists, with a stop control, and says “Replies
  silent” until you press Speak. It is not a realtime conversational voice model and never claims to be.

**Quick Capture** is the fast path: quick note, voice note, text memory, reminder, task and saved
link, one screen, no wizard — plus a link to the full seven-option memory chooser. Reminder defaults
to the next full hour, links are validated, and every tile writes through the existing services so
Home, Lists and Timeline update immediately.

Docs: [`docs/IMPLEMENTATION-REPORT-VOICE.md`](docs/IMPLEMENTATION-REPORT-VOICE.md).

## Memory intelligence (v1.0)

A local, rule-based intelligence layer over the memories already on the device: a
ten-stage pipeline, an entity table you can correct, scored relationships with
evidence, a knowledge graph, a modular keyword index, and a personal-facts layer
that only you can confirm. **No model, no API key, no embeddings, no cloud call —
and the screen says so.**

- **Pipeline** — received → content extraction → normalisation → metadata →
  entities → dates & events → category → relationships → indexing → result.
  Content honesty is the core rule: notes are read in full; a link gives you its
  address and the text you typed (the page is never fetched); an imported file
  gives you its body only when it really was a text file; a photo has no OCR and a
  recording has no transcription, so those records say *partial* and explain why.
  A record with nothing readable is *unsupported* with confidence 0.
- **What it finds** — "Discussed the TrainConnect app with Rahul on 12 December"
  becomes project **TrainConnect**, person **Rahul**, date **12 December** and the
  event **TrainConnect call**, each with the phrase that justified it. Nothing is
  invented: no assumed relationships, no guessed organisations.
- **You stay in charge** — every entity can be renamed (the old spelling becomes an
  alias), merged into a duplicate, or deleted from every memory. Connections show
  *why* they exist; **Confirm** and **Not related** are stored, and a rejected pair
  is never suggested again.
- **Knowledge graph** (`graph` route) — real memories and real entities only, drag
  to pan, wheel/pinch to zoom, filter by entity type, tap a node for its
  connections, tap a line to read the evidence, remove a wrong connection, and an
  empty state that explains what would appear.
- **Facts** — the pipeline may only *propose* (a project named twice, a stated
  preference, a recurring date, a topic that keeps returning). Confirmation is
  yours alone; each fact keeps its supporting memories, a confidence and a review
  date.
- **Search** — a literal keyword index with field weights and filters (category,
  tag, entity, person, project, date, source), labelled "keyword, not semantic",
  and swappable behind `MemoryIndexService` when a real vector search arrives.

Docs: [`docs/IMPLEMENTATION-REPORT-INTELLIGENCE.md`](docs/IMPLEMENTATION-REPORT-INTELLIGENCE.md).

## Ask AI — Personal Answer Engine (v1.1)

Ask AI is an evidence-grounded assistant over the records on this device. Local
retrieval selects evidence before answer composition. The local rule-based engine is
always available; when a proxy is configured and the person explicitly enables Claude,
the model can write from only the permitted retrieved excerpts. The remote reply must
pass citation/quote validation or the app shows the local answer instead. **No key is
stored in the app, and the browser never calls Anthropic directly.**

- **Three modes, always visible** — *Quick* (one short answer, strongest record),
  *Detailed* (every match, dated and grouped), *Explore* (the people, projects,
  places and dates around the subject). The mode is stamped on each answer.
- **Evidence, not vibes** — every factual answer cites the record it came from: its
  title, a verbatim excerpt, its date, category, how it was captured, and why it
  matched ("Appears in the title: “warranty”"). Tapping a card opens that memory.
- **Never a guess** — a shared first name ("Rahul") or an ambiguous "that person"
  produces a question with two options and no evidence, not a best-effort answer.
  Pronouns resolve only from the previous answered turn.
- **Conflicts stay visible** — two records that state different dates for the same
  thing are both shown, on amber cards, with the disagreement explained. The
  assistant never silently picks one.
- **Honest about gaps** — nothing found: *"I couldn't find this information in your
  saved memories yet."* Something but not enough: *"I couldn't find enough
  information in your saved memories to answer that confidently."* A document whose
  text could not be read says so instead of summarising it. "Why" and "how" are only
  answered when a record actually states a reason or the steps.
- **Warm index** — the keyword index is kept in memory and patched on create, edit
  and delete (signature comparison), so a question never triggers a rebuild.
- **Suggestions from your own records** — the ✨ chips are generated at runtime from
  the busiest person, project, next saved date, open task/reminder and fullest
  category; with an empty library none are invented.
- **Feedback and corrections** — helpful / not helpful / report evidence are stored
  locally per answer; a fact can be corrected or dismissed and a wrong relationship
  removed, each touching only that one record. Memories are never edited by feedback.
- **Clear context** — start a fresh context inside the same conversation; earlier
  turns stay visible behind a divider and are no longer used in answers.

Docs: [`docs/ASK-AI.md`](docs/ASK-AI.md) ·
[`docs/IMPLEMENTATION-REPORT-ANSWER-ENGINE.md`](docs/IMPLEMENTATION-REPORT-ANSWER-ENGINE.md).

## AI providers & privacy (v1.2 → v2.6)

Settings → **AI providers & privacy** is the single place that answers four questions honestly: is a provider
connected, which capabilities actually work, what could be sent, and what this device has done. Claude is
optional; without a configured backend or explicit consent, Ask stays local.

- **Honest provider states** — the screen distinguishes not configured, verification failure, verified with
  consent off, text sending restricted, connected and temporarily unavailable. No Anthropic key is requested
  or stored in the app; the proxy alone holds the backend secret.
- **Capabilities are computed, not claimed** — eight rows (understanding, entity extraction, relationship
  understanding, conversation context, summarization, semantic search, complex QA, recommendations) each
  read *works locally*, *needs a provider* or *turned off*, with a one-sentence reason and an off switch.
  With no provider: five work locally, three need one, none can claim one.
- **Orchestrated answers** — every Ask answer now runs *intent → retrieval → evidence → generation →
  citation → final*. A footer under each answer names the engine and the stages: *"LMRU local rule
  engine · 6/6 stages · no AI provider used."*
- **Evidence contract, enforced** — a future model answer must cite a memory id and quote it verbatim;
  claims whose quote is not in the cited record are rejected, never softened. The local answer is then
  shown instead, **with a sentence saying so**. Fallbacks are never silent.
- **Semantic search: not available** — chunking, cosine similarity and a persistent vector index are
  implemented and tested, and stay empty. No embeddings are fabricated; keyword search is what runs.
- **Summaries you can actually get** — extractive only: your own sentences, quoted and attributed, so a
  summary cannot invent anything.
- **Honest usage counters** — requests, engine split, latency, errors/timeouts/fallbacks. Tokens and cost
  read **"not known"** until a provider reports them; nothing is estimated.
- **Privacy you can read** — provider connected, where processing happens, what could be sent, memory text
  / documents / conversation history, and external processing (off by default). The consent switch governs
  whether relevant retrieved text may leave the device; text permissions gate which excerpts are sent.

Docs: [`docs/AI-PROVIDERS.md`](docs/AI-PROVIDERS.md) ·
[`docs/ANTHROPIC-INTEGRATION-AUDIT.md`](docs/ANTHROPIC-INTEGRATION-AUDIT.md) ·
[`docs/IMPLEMENTATION-REPORT-ANTHROPIC.md`](docs/IMPLEMENTATION-REPORT-ANTHROPIC.md) ·
[`docs/HANDOVER-ANTHROPIC.md`](docs/HANDOVER-ANTHROPIC.md).

## Contacts, calendar & Android background intelligence (v1.9)

Three things that were previously "planned" are now real code with honest limits:
your phone's **contacts**, your **calendars**, and **background work** that can
survive a reboot.

- **Contacts, read-only, by selection.** `READ_CONTACTS` is requested from a tap on
  the contacts screen, after a plain explanation. Nothing is imported by opening the
  screen or granting the permission; "Import all" needs a second confirmation and is
  capped at 2,000. Names, every number and every address are stored, with the
  provider's own update time, and the app has no write permission at all.
- **Links with evidence, not vibes.** A memory is linked to a contact by a full name,
  a phone number or an email address. A first-name-only mention is always a
  *proposal* with the name quoted, never an automatic match, and two contacts sharing
  a first name make the question ambiguous rather than merged. Only confirmed links
  are used in answers.
- **Calendar, opt-in per calendar.** Every calendar starts switched off; a sync reads
  a bounded window (−30 to +120 days, ≤ 800 occurrences) from the calendars you chose,
  keeps all-day flags, recurrence, time zone, location, status and reminder offsets
  where the provider exposes them, and reports a truncated read as truncated.
- **Scheduled is not completed.** Calendar entries become *proposals*; approving one
  writes a memory that says the entry **was scheduled** and that LMRU did not attend
  it. Approving twice cannot create a second memory. Cancelled entries are never
  offered.
- **Ask AI understands your week.** "What meetings do I have tomorrow?", "next
  appointment", "appointments for December", "anything this weekend?" — answered with
  times in your phone's zone, the calendar name on every citation, and a `scheduled`
  marker. "This weekend" is clarified instead of guessed, and an unconnected calendar
  is a different sentence from an empty one.
- **Reminders now reach you when the app is closed.** Inexact `AlarmManager` alarms
  (never exact), two notification channels, Snooze/Done actions handled while the app
  is shut, deep links straight to the reminder, cancellation when a reminder is
  completed, and re-arming after a reboot, a package update or a time-zone change.
  Missed occurrences are reported as overdue — never re-fired.
- **WorkManager does the boring parts only.** Three unique, idempotent, battery-aware
  jobs (`schedule-rearm`, `missed-reminders`, `integrity-check`) with exponential
  backoff, persisted status and no polling. WorkManager is never used for a reminder's
  moment, because it cannot promise one.
- **Status you can check.** Profile → Settings → **Native capabilities** now has a
  *Contacts, calendar & background, right now* section computed from the platform:
  available/not-device-tested, permission required, disabled by you, unsupported,
  or failed — and it states the exact-alarm and force-stop limitations.

Docs: [`docs/CONTACTS-AND-CALENDAR.md`](docs/CONTACTS-AND-CALENDAR.md) ·
[`docs/REMINDERS-AND-BACKGROUND.md`](docs/REMINDERS-AND-BACKGROUND.md).

## Audio intelligence: recordings you can search (v1.8)

Record or import audio and the app transcribes it **on the device**, then answers
questions about what was said — with the timestamp to prove it.

- **Import or record.** WAV, MP3, M4A/AAC, OGG/Opus, FLAC, 3GP and other `audio/*`
  types from Android's system picker or a file input. Recording is a tap: a visible
  panel with elapsed time and a level meter, pause/resume, stop & keep, or cancel.
  The microphone is never open without that panel, and nothing records in the
  background.
- **A real on-device engine.** Vosk (`vosk-android` 0.3.75) with small models for
  **English** and **Hindi**. Models are not in the APK and are **never downloaded
  silently**: the sheet shows each language, its size and its source URL, and a
  download starts only when you tap Install. Recognition touches no network.
- **Long recordings are handled honestly.** The 30-second chunk plan is stored with
  the job, so parts keep their order and timestamps with no gaps and no duplicates;
  progress survives a reload; an interrupted job comes back **paused** with a
  sentence saying why; pause, resume, cancel and retry-all-failed behave as named.
- **A review screen, not a magic transcript.** Timestamped parts, search inside the
  transcript, play from a timestamp, edit a part (the original stays beside your
  correction), delete a part, retry failed parts, reprocess, exclude, delete.
  Nothing has a confidence percentage unless the engine reported one — Vosk does
  not, so the app says "no confidence reported".
- **Speak → memories, but only when you approve.** Proposals for people, meetings,
  decisions, commitments, tasks, reminders, dates and phone numbers carry the exact
  quote and the timestamp range; ambiguous names and dates are flagged for review
  and never pre-selected. Approving creates one memory per proposal with
  `Source`, `Timestamps`, `Exact words` and `Extraction`. Approving twice creates
  nothing.
- **Ask AI over speech:** *what did we decide*, *what did Rahul say*, *when is the
  deadline*, *find the part where we discussed the budget*. The answer quotes the
  part with `m:ss–m:ss`, says the words were recognised from speech, and the
  citation jumps back into the recording at that second. Document and memory
  citations keep working exactly as before. If recordings exist but none is
  transcribed, the answer says so and is marked partial.
- **Voice input in Ask AI** fills the composer with the recognised text so you can
  edit it. It never sends a question for you.
- **Storage you can see:** `lmru-documents` **v2** adds `audio`, `transcripts`,
  `segments`, `audioJobs`, `audioBlobs` beside the document stores. The capabilities
  screen reports strategy, counts and quota; a storage failure during import is
  reported instead of showing a row that would vanish.

*Honest status:* everything above was executed in a browser with synthetic audio
(`qa-audio.mjs`, **51/51**), except the Android-only paths: Vosk recognition, model
download, platform decoding of compressed containers, and microphone capture are
**compiled and packaged but not device-tested** — no emulator or device was
available. The transcription in the QA suite comes from a labelled test engine and
says so everywhere. See
[`docs/DOCUMENTS-AND-MEDIA.md`](docs/DOCUMENTS-AND-MEDIA.md) §19–§31,
[`docs/PRIVACY-AND-DATA-FLOW.md`](docs/PRIVACY-AND-DATA-FLOW.md) §12 and
[`docs/ANDROID-TESTING-CHECKLIST.md`](docs/ANDROID-TESTING-CHECKLIST.md).

## Documents on Android: real bytes, on-device OCR, IndexedDB (v1.7)

The v1.6 engine now works on a phone, end to end.

- **The picker returns bytes, not just a name.** `readDocumentChunk` pulls a
  chosen file across the native bridge in 1 MB slices (one message under 3 MB, a
  64 MB cap above which the read is refused with the real size). Only
  `content://` URIs the picker handed over are accepted — no paths, no directory
  walking, no storage permission.
- **Text recognition runs on the device.** ML Kit's Latin model is bundled in the
  APK: photographs, screenshots, JPG/PNG/WebP, and the pages of a scanned PDF that
  have no text layer. Only those pages are rendered (`PdfRenderer`), their
  **original page numbers are kept**, at most 40 per call. Nothing is uploaded, and
  where the recogniser is missing the app says so rather than inventing a
  transcript. Recognised text is labelled as recognised, can be corrected in the
  review screen, and Ask AI warns — in the answer itself — when it is quoting one.
- **Records live in IndexedDB** (`lmru-documents`, v1: records, content, blobs,
  thumbs, meta). The v1.6 localStorage rows are migrated in batches, **verified**
  before anything is stripped, and left untouched with a one-tap retry if a batch
  fails. Originals are stored only if you switch *Keep original copies* on.
- **You stay in control:** pause processing, re-read a file, exclude it from Ask
  AI, delete just the extracted text, delete the document and its stored bytes, or
  export your document memories as JSON (text only — never the original files).

*Honest status:* the Android paths compile and are packaged in
`app-debug.apk`, but **no emulator or device was available**, so the byte read and
the OCR have not been executed. See
[`docs/DOCUMENTS-AND-MEDIA.md`](docs/DOCUMENTS-AND-MEDIA.md) §13–§18 and
[`docs/RELEASE-READINESS.md`](docs/RELEASE-READINESS.md) §11.

## Documents & media understanding (v1.6)

Open any file and the app tells you what is actually inside it — or says plainly
that it cannot read it. Everything runs on the device: no upload, no AI service,
no OCR that isn't there.

**What is really extracted**

- **PDF** — a hand-written parser (no library) walks the object table, inflates
  content streams with the platform's own zlib, interprets the text operators,
  resolves `ToUnicode` character maps, and keeps **page numbers**. A page that
  draws an image and yields no text is flagged as a scan.
- **DOCX** — a dependency-free ZIP reader plus `DOMParser` over `word/document.xml`:
  headings, paragraphs, and table rows with their cells intact.
- **TXT / Markdown** — UTF-8, with a reported Windows-1252 fallback; headings kept.
- **Pictures, audio, video** — real metadata only (dimensions, duration, a decoded
  video frame). Text recognition and transcription are **not** in this build, and
  each file says so instead of showing an empty document.

**What it understands**

Fourteen document types decided by rules (electricity bill, bank statement,
receipt, invoice, warranty, ID, ticket, hotel booking, medical, contract,
education, work, note, other) — editable, and labelled rule-based. Fields —
amounts, invoice numbers, order IDs, booking references, warranty expiry, dates,
phones, emails, addresses, instructions, tasks, people and organisations — each
with a confidence score and the **verbatim quote** it came from, down to the page.

**Review before saving**

Importing is a proposal. The review screen shows the original, the extracted text,
the suggested title and type, every field with its evidence, and any reminders the
dates suggest — none of which exist until you tick them. Only **Approve** creates a
memory, exactly once: duplicates are blocked by content hash and by the existing
file-identity check.

**Ask AI over document text**

Ask "how much was the electricity bill?" and the answer quotes the number from the
document, names the page, and links the file. Excluded documents are not searched;
deleted text stops being quotable while the memory and the file stay.

**Measured, in Chromium:** a 120-page 564 KB PDF extracts in **79 ms**; a 6.96 MB
text file in **47 ms**; a DOCX with a table in **56 ms**. Stored text is capped at
200,000 characters per document so one file cannot fill the device.

**Honest limits:** no OCR, no file transcription, no video understanding, no
Android device run yet, and no byte-level read through the SAF bridge (the file
chooser hands the bytes over; `documents.pick()` returns text and metadata only).
Full detail: [`docs/DOCUMENTS-AND-MEDIA.md`](docs/DOCUMENTS-AND-MEDIA.md).

## Local data reliability & release hardening (v1.5)

The phase that stopped adding features and asked whether this app can be handed to
a person. What changed, in the order it matters:

**Your data cannot disappear silently any more.**

- **Schema versioning and migrations.** `lmru.local.*` data now carries a version
  stamp. Upgrades are an idempotent, recorded migration chain that only adds or
  repairs — never deletes — and a pre-upgrade copy is kept when it fits.
- **Corrupt data is quarantined, not binned.** If a stored key stops parsing, the
  raw text is copied aside *before* anything can overwrite it, reported in a
  banner, and listed on Settings → Data & recovery. It is included in exports.
- **Imports are transactional.** A backup restore computes every key first and
  writes them all-or-nothing; if the device refuses a write, the previous bytes
  come back and the import reports failure. Replace mode snapshots what it is
  about to overwrite.
- **Undo for deletes.** Deleting a memory, reminder or task writes a recovery
  point first, offers **Undo** in the message, and keeps it on the Data & recovery
  screen so it survives a reload.
- **Integrity checks you can run.** Duplicate ids, exact duplicate records,
  unreadable dates, links to deleted memories, stale index rows, quota pressure and
  refused writes — each explained in plain language with a repair where a safe one
  exists, and no repair offered where it would need a human decision.

**Navigation and accessibility actually work.**

- **Back does the right thing.** Sheet open → it closes. Detail screen → back one
  step. Other tab → Home. Only at the Home root does the app exit. This is true for
  the Android back gesture (via the Capacitor `App` plugin) and the browser's Back
  button.
- **Sheets are real dialogs**: labelled, modal, focus-trapped, Escape-closable, and
  focus returns to whatever opened them.
- A `<main>` landmark, a skip link, one `h1` per screen, a visible keyboard focus
  ring, and every control/input named.

**Security and privacy.**

- Only `http(s)` links become anchors. A `javascript:` or `data:` value stored in a
  record (for example from a restored backup) is shown as text with a reason
  instead of being clickable.
- The production build makes **zero network requests** — asserted by two suites
  that intercept everything and fail on any external URL.
- Local storage is **not encrypted**, and the app says so on screen. Secure
  storage exists in the Kotlin layer and refuses to run in a browser; it has never
  been executed on a device, and nothing claims otherwise.

**Android release configuration.**

- `versionCode 2` / `versionName 1.5.0`, debug builds suffixed `-debug`.
- **Release builds are minified and shrunk for the first time** (R8 + resource
  shrinking) with keep-rules for Capacitor's reflection surface — without them the
  native plugin would be renamed and vanish only in release.
- Signing is read from `android/keystore.properties` (never committed). With no
  keystore present the build produces an **unsigned** APK and says so loudly.
- Cleartext HTTP refused at the manifest and network-security-config level,
  `adjustResize` for the keyboard, dark status/navigation bars, cutout mode, and
  `viewport-fit=cover` so safe-area insets resolve on notched phones.

Both builds were produced and verified in this repository:

| Artifact | Size | State |
| --- | --- | --- |
| `android/app/build/outputs/apk/debug/app-debug.apk` | 4,598,448 B | builds, verified, **never installed** |
| `android/app/build/outputs/apk/release/app-release-unsigned.apk` | 1,439,431 B | builds with R8, **unsigned**, **never installed** |

Docs: [`docs/RELEASE-READINESS.md`](docs/RELEASE-READINESS.md) ·
[`docs/PRIVACY-AND-DATA-FLOW.md`](docs/PRIVACY-AND-DATA-FLOW.md) ·
[`docs/ANDROID-TESTING-CHECKLIST.md`](docs/ANDROID-TESTING-CHECKLIST.md).

## Native Android foundation (v1.4)

There is now a real Android project, and it builds. What that does **and does not** mean is separated
deliberately, because "it has an APK" invites exactly the wrong inference.

**Five levels, stated one by one:**

| Level | Status |
| --- | --- |
| Source written — Kotlin plugin, bridges, receivers, TypeScript seam, capability screen | **done** |
| Standalone Kotlin compile (13 files → 29 classes) | **0 errors** |
| Full Gradle build (`assembleDebug`, AGP 8.7.2 / Gradle 8.11.1 / Kotlin 2.0.21) | **BUILD SUCCESSFUL** |
| APK generated | **yes** — 4.4 MB, `android/app/build/outputs/apk/debug/app-debug.apk` |
| Installed and run on a physical device or emulator | **never — no device was available** |

So: the plugin compiles and is packaged; it has never executed. No permission dialog, file picker,
alarm, notification, speech engine or keystore call has been observed on Android. Every capability in
Settings still reports what *this* runtime can do, and in a browser that is still "native Android
integration required" — which remains true, because the app you are looking at is the web build.

**What exists:**

- **One plugin, `LmruNative`, 35 methods** — device info, permissions + app settings, media and SAF
  document/folder pickers, notifications, background scheduling, audio capture, speech recognition and
  TTS, and secure storage. Registered at runtime in `MainActivity.java` before the WebView loads.
- **Eleven Kotlin bridges** with a shared result envelope, plus `AlarmReceiver` and `BootReceiver`.
- **Thirteen TypeScript modules** in `src/services/native/` behind one seam. With no bridge present
  every call short-circuits to `unavailable`/`unsupported` **with a reason**, before any validator
  runs — a screen can never mistake "no bridge" for "worked".
- **A capability screen** (Settings → Native status, 19 rows) that states the live verdict per
  capability, browser twins beside the native rows, and a Re-check button that re-queries the plugin.
- **A contract verifier** (`node scripts/verify-native-contract.mjs`) that fails if the TS call sites,
  the Kotlin `@PluginMethod` list and the manifest ever disagree.
- **`qa-native.mjs`** — 40 checks that drive the real TypeScript seam inside a browser: refusals carry
  codes, pickers open and a dismissed pick is `cancelled`, no fabricated success anywhere.

**How to build it yourself** (needs JDK 21 + Android SDK 35 + build-tools 34.0.0):

```bash
npm run build && npx cap sync android
cd android && ./gradlew assembleDebug
```

Two honest notes for whoever builds next: `assets/capacitor.plugins.json` is `[]` inside the APK
because the plugin is registered at runtime, not auto-discovered — that is not a missing plugin. And
only `assembleDebug` has ever run: no release build, no signing, no shrinker rules.

Docs: [`docs/IMPLEMENTATION-REPORT-NATIVE-FOUNDATION.md`](docs/IMPLEMENTATION-REPORT-NATIVE-FOUNDATION.md).

## Memories library

The Memories tab is a real personal information library: 12 category shelves
(Photos, Documents, Videos, Audio, Notes, Google Activity, Purchases, Travel,
People, Dates, Work, Other), local keyword search with recent searches, filters
by category/source/date/importance/attachments, five sort orders, grid · list ·
timeline layouts, per-category views with their own search and empty states, a
detail view with edit/star/tags/delete and data-derived "connected memories",
and a seven-option capture chooser (note, text, important date, link, document
picker, image picker, voice transcript).

Docs: [`docs/MEMORIES.md`](docs/MEMORIES.md).

## What works right now

- Voice assistant: real browser speech-to-text, editable transcript, six intents (note, memory,
  reminder, task, search, ask), confirmation card, honest permission/unsupported/denied states
- Quick Capture: six capture tiles + the full memory chooser, from the floating button anywhere
- Sources & connections: 17 sources with real status, working file/link imports, pause/resume/
  disconnect, imported-item management, an activity log, and privacy controls (export, delete,
  pause-all, wipe)
- Memory intelligence: automatic indexing on save, entity extraction with evidence, scored
  connections (confirm/reject), a knowledge graph, a keyword index with reasons, and rule-based
  personal-fact suggestions that only you can confirm

- Splash → onboarding → local demo auth → app shell with bottom navigation
- Memory create / edit / delete, pin, favorite, tags, search, detail view
- Timeline: derived life events, day/week/month views, interactive calendar,
  search + filters + sort, upcoming section, event details with edit/delete
- Reminders: create, edit, complete/reopen, snooze, delete, smart NL add, overdue/today/upcoming
  sections, search + filters + sort, recurrence roll-forward on a single record
- Tasks: create, edit, delete, complete/reopen, Start/Pause status, optional deadline, progress bar,
  filters + search + sort
- Search & Ask (local keyword engine, clearly labelled as demo)
- Unified search from the header: memories, reminders, tasks, people, projects, events and imported
  documents in one grouped list, each hit stating why it matched
- Bulk selection in Memories (select all, star/unstar, delete behind a confirmation that names what
  else goes), and windowed lists — 60 rows at a time with "show more"
- Local backup & restore: real JSON export, validated import in merge or replace mode, storage health,
  reset, and a derived-data rebuild
- Storage-failure reporting and a plain-language offline banner (what still works, and that nothing is
  syncing)
- In-app notification inbox, read state, mark all read
- v1.3 notes on honesty: the offline banner never promises a sync; a graph that is capped says how
  many nodes it is showing; a truncated list says how many records remain; feedback changes ranking
  deterministically and is never described as learning
- Profile, settings, integration status, clear-all-local-data
- 82 automated integration checks across five end-to-end workflows, integrity, offline persistence,
  100/1,000-memory scale, and 360 px/desktop viewports: `node qa-integration.mjs`
  (screenshots in `/home/user/qa/integration/`)
- Android native foundation: a Capacitor 7 project, a 35-method Kotlin plugin (never run on a device),
  and 40 native-boundary checks: `node qa-native.mjs`
- Local data reliability: schema v2 with migrations, transactional writes, corrupt-data quarantine,
  integrity checks with safe repairs, duplicate repair, and undoable deletes
- Back navigation that matches the platform (sheet → history → home → exit), on Android and web
- 65 release-hardening checks (migration, corruption, undo, back, a11y, viewports, URL safety):
  `node qa-release.mjs`
- 18 automated functional checks: `node qa-functional.mjs`
- 45 automated Home-screen checks: `node qa-home.mjs`
- 68 navigation / demo-data / status checks: `node qa-refine.mjs`
- 91 Memories checks (add/edit/delete, search, filter, sort, categories, starring,
  persistence, empty states): `node qa-memories.mjs`
- 69 Ask AI checks (retrieval by every field, no-results, follow-ups, sources,
  conversation CRUD, persistence, composer behaviour): `node qa-ask.mjs`
- 77 Timeline checks (derivation, grouping, three views, calendar, filters,
  search, sort, upcoming separation, unknown dates, details, date editing,
  deletion, refresh persistence): `node qa-timeline.mjs`
- 95 Reminder checks (CRUD, validation, snooze, recurring roll-forward, overdue,
  search/filters/sort, smart add incl. clarification, Home sync, persistence,
  notification honesty, 360px): `node qa-reminders.mjs`
- 65 Task checks (CRUD, complete/reopen, in-progress, deadlines & no-deadline,
  progress, filters/search/sort, Home sync, separation from reminders/memories,
  persistence, 360px): `node qa-tasks.mjs`
- 82 Voice & Quick Capture checks (permission only on tap, one session per tap, transcript
  capture + editing, reminder/task/memory/search/ask parsing, ambiguity refusal, denial,
  unsupported browser, cancel, no audio stored, persistence without duplicates, TTS
  speak/stop, six capture tiles, link validation, 360px): `node qa-voice.mjs`
- 108 Sources & connections checks (honest first-run state, permission flow with no fake grant,
  real file imports, duplicate prevention, pause/resume/disconnect, imported-item management,
  activity log, export download, delete confirmations, typed wipe, 360px/1280px):
  `node qa-sources.mjs`
- Screenshot walkthroughs: `node qa-flow.mjs`, `node qa-shots-voice.mjs` (16 voice shots
  in `/home/user/qa/voice-review/`), `node qa-shots-sources.mjs` (19 shots in
  `/home/user/qa/sources-review/`), the Home shots in `/home/user/qa/home`,
  the timeline shots in `/home/user/qa/timeline` (and `node qa-timeline-shots.mjs`)

## New users vs sample data (v2.5.0-dev)

**There is no sample data any more.** Nothing is seeded, nothing can be loaded, and no code path can
insert a record at start-up: `seed.ts` and `LocalDemoDataService.ts` were deleted, and the demo
buttons on Home, Memories and Settings were removed with them. A new account starts with **zero
records** and honest empty states on every screen (“No memories saved yet”, “Your library is empty”,
“No events discovered yet”, …).

An install upgraded from an older build is cleaned on boot: rows provably written by the removed
sample library (`isDemo: true`, or an id starting `demo_`) are deleted from `memories`, `reminders`,
`tasks` and `notifications`; a row whose flag cannot be read as a boolean is **kept** and listed for
manual review; everything else is user data and never touched. The cleanup records what it did
(`data.hygiene`, shown on Data & recovery), is idempotent, and never clears storage, never deletes
IndexedDB and never destroys a vault key. The same rule lives in one place,
`src/services/data/provenance.ts`. See `docs/DEMO-DATA-AUDIT.md` and
`docs/IMPLEMENTATION-REPORT-DEMO-REMOVAL.md`.

## Reminder status rules

- `Overdue` is decided by the clock, not the calendar — due 7:30 AM means overdue at 7:31 AM.
- Past items are grouped under **Overdue** in Reminders, shown as tasks on Home, and labelled
  `Overdue · <time>`; they are never listed under “Upcoming”.
- Ticking a one-off reminder off stores `completedAt` and shows `Completed · <date>` in the Completed
  section and Timeline; tapping its checkbox again reopens it.
- Repeating reminders roll forward **in place** — one record, next future occurrence, completion
  counter incremented. No duplicate is ever inserted.
- Snoozing is measured from *now* (10 minutes means ten minutes from now), never from a future due
  time, and a snooze into the past is refused.
- Tasks are a separate collection with their own states: a past deadline on an open task reads
  Overdue, a completed task never counts as pending, and “no deadline” is a real, stored state.

## Honesty rules (enforced)

- Every seeded record carries `isDemo: true` and renders a visible **Demo** badge.
- Auth is local only: no server account, no password verification, no Google sign-in.
- Ask is not AI: it is local keyword matching and says so on screen — it never claims to search all
  saved information or to use retrieval. Questions about your own
  history are answered only from the locally stored recent-question list.
- No push notifications, no camera, no background scanning, no cloud sync. The microphone is used
  only inside a tap you make, only for one utterance, and no audio is ever stored.
- Browser notifications are foreground-only and opt-in, and the UI states that closing the app means
  nothing fires. The native Android build has a compiled, packaged plugin (v1.4) that has **never been
  run on a device** — no screen claims an Android capability works, and Settings reports what the
  *current* runtime can actually do.
- Smart add and voice commands are local parsers, not AI, and ask for clarification instead of
  guessing a date/time. Syllables are never invented into a title, date or name.
- Transcription is the browser's own engine (Chrome/Edge stream audio to the vendor's speech
  service — the app says so); in browsers without it, voice falls back to typing and explains why.
- TTS is the device synthesiser with a stop button, not a conversational voice model.
- Settings reads capability state from `IntegrationService`; nothing claims "connected" unless it is.
- A source is **Connected** only when records imported from it really exist. Android permissions are
  requested nowhere (they cannot be, in a browser) and are reported as *Native Android integration
  required*; Google cards never claim an account, a scan or a password, and no OAuth flow is simulated.
- Imported records are references: LMRU stores name, type, size and (for plain text) the text — it
  never copies or uploads the file, and deleting a memory never deletes the original.
- **Data safety (v1.5):** a key that stops parsing is quarantined with a verbatim copy, never
  treated as empty; imports are all-or-nothing; deletes leave a recovery point; and no repair runs
  without either a safe rule or the user asking for it. Local storage is plain text and the app
  says so — it is never described as encrypted.
- **Release status (v1.5):** debug and release APKs build and were inspected, but **no Android app
  has ever been installed or run** in this project. The release APK is unsigned. Nothing is claimed
  as Play-Store ready.

## Architecture

```
src/types        provider-agnostic domain types
src/services     interfaces + registry (the only thing screens import)
  ├ local/       localStorage implementations — now sealing-aware write-behind
  ├ documents/   IndexedDB repository, sealing-aware rows and blobs
  ├ security/    crypto, keyring, vault, migrate, backup, restore, deletion, applock
  └ native/      the native seam: bridge.ts is the only file that touches the plugin
android/         Capacitor 7 project — Kotlin plugin, 11 bridges, 2 receivers
src/store        AppContext: routes, session, data cache, toasts
src/screens      13 route screens, composition only
src/components   UI primitives, domain cards, app chrome
src/index.css    design system (dark navy/charcoal, blue-violet accents)
```

## Docs

- [`docs/REMINDERS.md`](docs/REMINDERS.md) — reminders, tasks, smart parsing, notification capability
  and recurrence rules.
- [`docs/IMPLEMENTATION-REPORT-SOURCES.md`](docs/IMPLEMENTATION-REPORT-SOURCES.md) — sources &
  connections centre: what connects for real in a browser, permission handling, import/dedupe rules,
  privacy controls, the Android contract and the future OAuth list.
- [`docs/IMPLEMENTATION-REPORT-VOICE.md`](docs/IMPLEMENTATION-REPORT-VOICE.md) — voice assistant and
  Quick Capture: browser STT support, permission flow, working commands, TTS status, native Android
  contract and limitations.
- [`docs/IMPLEMENTATION-REPORT-INTEGRATION-AUDIT.md`](docs/IMPLEMENTATION-REPORT-INTEGRATION-AUDIT.md)
  — the v1.3 integration audit: the five workflows it drives, the nine defects it found and fixed, the
  measured scale numbers, and the limitations that remain.
- [`docs/IMPLEMENTATION-REPORT-NATIVE-FOUNDATION.md`](docs/IMPLEMENTATION-REPORT-NATIVE-FOUNDATION.md)
  — the v1.4 native foundation: the five verification levels, the container-OOM that defeated eight
  builds, the 35-method plugin and its contract, the APK's contents, and everything a device run is
  still needed to prove.
- [`docs/DOCUMENTS-AND-MEDIA.md`](docs/DOCUMENTS-AND-MEDIA.md) — the v1.6 report: supported formats,
  the real extraction implementations, what is wired to Android and what is not, measured processing
  time, the 57 executed checks, and every known limitation.
- [`docs/CONTACTS-AND-CALENDAR.md`](docs/CONTACTS-AND-CALENDAR.md) — v1.9: what is read
  and what is never written, the permission flow, the contact-linking rules, calendar
  windowing and opt-in, proposal → memory, Ask AI behaviour, and what is compile-only.
- [`docs/REMINDERS-AND-BACKGROUND.md`](docs/REMINDERS-AND-BACKGROUND.md) — v1.9: inexact
  alarms versus WorkManager, the three jobs, channels and actions, reboot recovery, and
  the limitations that are stated rather than hidden.
- [`docs/IMPLEMENTATION-REPORT-CONTACTS-CALENDAR.md`](docs/IMPLEMENTATION-REPORT-CONTACTS-CALENDAR.md)
  — the v1.9 implementation report: every file touched, the measured contact-linking and
  calendar→memory results, WorkManager and boot recovery, the IndexedDB v3 migration, the
  exact test ledger, the APK's figures, and the one visual defect the passing tests could
  not see.
- [`docs/IMPLEMENTATION-REPORT-MEMORY-ENGINE.md`](docs/IMPLEMENTATION-REPORT-MEMORY-ENGINE.md) — the
  v2.1 Phase 15 acceptance report: the twenty points with their classification, the seven defects the
  new suites caught, measured results (42 suites, 1,983 checks), and what is deliberately *not*
  claimed.
- [`docs/AUDIT-MEMORY-ENGINE.md`](docs/AUDIT-MEMORY-ENGINE.md) — the v2.1 Phase 1 audit: what already
  worked across the AI, memory, document, calendar and vault services, what was reused, what had to
  improve, and the security/data-integrity risks that shaped the design.
- [`docs/IMPLEMENTATION-REPORT-SECURITY.md`](docs/IMPLEMENTATION-REPORT-SECURITY.md) — the v2.0
  implementation report, in sixteen sections: the audit findings that started it, the storage
  inventory and what stays plaintext, the crypto design, key management and rotation, sealing and
  migration, app lock and biometrics, the backup format, restore and rollback, export and deletion,
  the Security & privacy screen, hardening with evidence, the twelve defects the tests caught, the
  1,709-check ledger, the build figures, what is compiled only, and the remaining risks.
- [`docs/SECURITY-ARCHITECTURE.md`](docs/SECURITY-ARCHITECTURE.md) — v2.0: the trust boundary, the
  threat model (in scope and explicitly out), what is encrypted and what must stay readable to find a
  record, the lock, the hardening list, and which parts have been run versus only compiled.
- [`docs/ENCRYPTION-AND-KEY-MANAGEMENT.md`](docs/ENCRYPTION-AND-KEY-MANAGEMENT.md) — v2.0: the exact
  primitives and constants, the KEK/DDK split, Keystore aliases, key ids, rotation in three verified
  steps, and what happens when a key is missing or invalidated.
- [`docs/BACKUP-AND-RESTORE.md`](docs/BACKUP-AND-RESTORE.md) — v2.0: the file layout byte by byte, the
  header's contents and what it leaks, categories, chunking, the staged restore with rollback, merge
  rules, and why a backup restores on a device that never had the key.
- [`docs/DATA-DELETION.md`](docs/DATA-DELETION.md) — v2.0: export versus encrypted backup, deletion
  order, what deliberately survives and why, key destruction last, and how the claim is verified.
- [`docs/RELEASE-READINESS.md`](docs/RELEASE-READINESS.md) — the v1.5 audit and hardening report: the
  fifteen defects found and fixed, the verification ledger, measured performance, build instructions,
  and the three release blockers that remain.
- [`docs/PRIVACY-AND-DATA-FLOW.md`](docs/PRIVACY-AND-DATA-FLOW.md) — every key stored, what leaves
  the device (nothing), permissions and why, link/URL handling, and what is *not* protected.
- [`docs/ANDROID-TESTING-CHECKLIST.md`](docs/ANDROID-TESTING-CHECKLIST.md) — the device tests that
  have never been run, in the order they should be run, including the release-only R8 checks.
- [`docs/AUDIT-AND-ROADMAP.md`](docs/AUDIT-AND-ROADMAP.md) — full application audit, gap analysis and
  feature-completion roadmap (17 missing screens, 11 unfinished workflows, phased plan F0–F8, and the
  deferred Supabase phase).
