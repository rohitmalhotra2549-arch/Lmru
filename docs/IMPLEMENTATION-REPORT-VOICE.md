# Implementation report — Voice assistant & Quick Capture (v0.8)

**Scope.** Give LMRU a voice front door and a capture surface that is faster than
the forms: speak or type one sentence, see what was understood, confirm, and get a
real reminder / task / memory / note — plus a voice route into Ask AI. Everything
runs locally in the browser on top of the existing services; **Supabase was not
connected** and the branding, navigation and design system are unchanged.

```
npx tsc -p tsconfig.app.json --noEmit     ✅ clean
npm run build                             ✅ 524.70 kB JS (149.2 kB gzip)
                                             104.36 kB CSS (17.7 kB gzip)
qa-voice.mjs                              ✅ 82/82  (0 console errors)
```

---

## 1. What shipped

| Area | Delivered |
| --- | --- |
| Voice screen (`voice`) | Full-page assistant: eyebrow + "Voice assistant" title, honest one-line promise ("I'll show you what I understood first"), capability chip, `MicOrb`, `Waveform`, state chip, editable transcript, interpretation card, confirmation card, saved card, results card, retry/type-again rows |
| Mic button | 168 px orb, idle pulsing halo, listening ripple driven by `data-active`, hover/press states, 44 px+ hit target, `aria-label` + `aria-pressed`; `prefers-reduced-motion` honoured |
| Waveform | 28-bar SVG-free flex bars, three animation phases (idle breath, listening sweep, processing), static when `data-active="false"` so a still screenshot can prove it is not animating |
| States | `idle · requesting · listening · processing · review · saved · results · empty · denied · error`, each with its own short natural sentence and its own actions — no generic "something went wrong" |
| Transcript | Live interim text while listening (`.voice-live-text`), final text in an editable `<textarea>` (`#voice-transcript`), "Interpret again" re-runs the parser on the edited wording, character/keyboard-safe, never auto-submits |
| Speech-to-text | `LocalVoiceService` over `SpeechRecognition` / `webkitSpeechRecognition`, `continuous: false`, `interimResults` when supported, one utterance per tap, hard stop + cancel + abort paths |
| Command understanding | `src/lib/voiceCommand.ts`, 352 lines, pure, zero I/O: 6 real intents + `unknown`, structured draft, explicit clarification instead of invented detail |
| Quick Capture | Global sheet from the floating nav button and from Home/Tasks/Reminders/Ask: quick note, voice note, text memory, reminder, task, save link, plus a link to the full "Add a memory" chooser (photos / documents / dates / voice) |
| Voice chat | Ask AI composer mic opens `VoiceInputSheet`, transcript lands in the composer (editable), then goes to the existing local Ask pipeline; "Speak answer" TTS with a stop button on every answer |
| Privacy | Permission requested only inside a tap handler, native `getUserMedia` probe in the same gesture, visible recording indicator with elapsed timer, unconditional Cancel, nothing written to storage unless the confirmation card is confirmed |
| Native prep | `src/services/voice/native.ts` — recorder bridge, speech bridge, session event union and a 7-point Android requirement list; types only, no runtime code |
| Data integration | Same local stores as the rest of the app (`lmru.local.memories/reminders/tasks/ask`), `refresh()` after every save, no duplicate writes, survives reload |

Files: `src/services/local/LocalVoiceService.ts` (345), `src/services/voice/native.ts`
(68), `src/lib/voiceCommand.ts` (352), `src/components/voice.tsx` (672),
`src/components/quickCapture.tsx` (441), `src/screens/Voice.tsx` (597),
`qa-voice.mjs` (700), `qa-shots-voice.mjs`.

---

## 2. Browser speech-to-text: exactly what is supported

`LocalVoiceService.capability()` probes the real globals at runtime; it never
assumes. The returned `SpeechCapability` is what the UI renders, so the copy can
never drift from reality:

| Field | Meaning |
| --- | --- |
| `speechRecognition` | `SpeechRecognition`/`webkitSpeechRecognition` constructor exists |
| `interimResults` | the engine reports partial results (Chrome/Edge yes, Safari partial) |
| `speechSynthesis` | `speechSynthesis` + `SpeechSynthesisUtterance` present |
| `audioRecording` | `navigator.mediaDevices.getUserMedia` + `MediaRecorder` present |
| `canQueryPermission` | `navigator.permissions.query({name:'microphone'})` works |
| `permission` | `granted` / `denied` / `prompt` / `unknown` |
| `secureContext` | HTTPS or localhost — microphone is refused otherwise |
| `canTranscribe` | recognition **and** permission not denied |
| `limitations[]`, `nativeRequirements[]` | the honest footnotes shown in the capability panel |

Known browser behaviour, stated on screen and in this report:

- **Chrome / Edge (desktop + Android):** real recognition via Google's online
  service. Audio is streamed to the browser vendor's speech service — the app
  says so; it is not on-device.
- **Safari (macOS/iOS):** `webkitSpeechRecognition` exists but often returns
  `service-not-allowed`; the app surfaces that as a permission/engine error, not
  as a failure of the user.
- **Firefox:** no `SpeechRecognition`. The screen switches to **typing mode**
  immediately: "Speech recognition isn't available in this browser… you can type
  the same sentence." Nothing pretends to record.
- **`file://` / plain HTTP:** `secureContext` is false, transcription is disabled
  and the reason is shown.
- **Language:** `language` comes from `document.documentElement.lang` (default
  `en-IN` here); the parser is English-only and says so.

There is **no fake transcription anywhere**. When the engine cannot run, the
session never starts and the UI shows typing instead.

---

## 3. Permission handling

1. Nothing touches the microphone on mount, on navigation, or on page load. The
   capability probe is metadata only — `permissions.query` never prompts.
2. `requestPermission()` is called **only** from the orb's click handler. It
   probes `getUserMedia({audio:true})` first (so the browser dialog appears on a
   real gesture), stops the tracks immediately, then starts recognition.
3. On success the capability flips to `permission: 'granted'` and stays there for
   the session; the chip reads "Microphone ready" instead of "Ask on tap".
4. `NotAllowedError` / `SecurityError` → `denied` state with "Microphone access
   is blocked. Allow it in your browser's site settings…" and a **Type instead**
   button. `NotFoundError` → "No microphone was found." `NotReadableError` →
   "Another app is using the microphone." `NetworkError` → network message.
   Recognition error codes are mapped too: `not-allowed`/`service-not-allowed` →
   not-allowed, `audio-capture` → no-microphone, `network` → network, `aborted`,
   `no-speech` → "I didn't catch that."
5. One session per tap: `start()` refuses a second concurrent session, and the
   handlers are detached on stop so a late `onresult` cannot overwrite a new
   transcript (verified: `window.__voice.starts === 1`).

---

## 4. Voice commands that actually work

`parseVoiceCommand(input, now)` is a deterministic local grammar — no network,
no model, no invented slots. Precedence: **reminder → task → search → ask → note
→ memory → unknown**.

| Say this | Intent | Structured draft |
| --- | --- | --- |
| "Remind me tomorrow at 11 AM to call Rahul" | reminder | title `Call Rahul`, `dueAt` tomorrow 11:00 |
| "Remind me to pay the electricity bill on 5 Jan at 6 pm" | reminder | explicit date + 12h time |
| "Set a reminder at 7:30 pm" | reminder | `status: 'needs_date'` → Save disabled, picker shown |
| "Remind me at 11 to call Rahul" | reminder | `status: 'needs_meridiem'` → AM/PM asked, never guessed |
| "Remind me to call Rahul" | reminder | `status: 'needs_time'` → time asked |
| "Add a task to send the invoice to Priya" | task | title `Send the invoice to Priya` |
| "Add a task pay rent by Friday" | task | title + `dueAt` Friday |
| "Note that the wifi password is on the fridge" | note | full sentence kept as the body |
| "Idea for the weekend: build a shelf" | note | `Idea for the weekend — build a shelf` |
| "Save this memory — dinner at Khyber with mom" | memory | memory draft |
| "Search my memories for passport" | search | query `passport` → real local search screen |
| "What is my passport number?" | ask | routed to Ask AI, never auto-answered |
| "Hello there" | unknown | saves a **note**, labelled "Note (default)" |

Rules enforced by the parser and by the confirmation card:

- Every phrase it consumes is echoed back ("I heard: tomorrow · 11 am") so the
  user can see exactly which words became the date.
- `dueAt` is only produced by a real date/time phrase. `stripDatePhrases()`
  removes the consumed words from the title so "tomorrow at 11" never leaks into
  a reminder title.
- Titles are built as: strip preamble → take the clause after "to" → strip date
  phrases; if that empties the title, the remainder of the sentence is used.
- Ambiguity is surfaced, never resolved by guessing: Save is disabled on an empty
  title, `needs_meridiem`, a reminder without `dueAt`, or a past reminder time.
- Everything is editable before saving: title, date, time, priority, category,
  repeat. The card reads "Check this before I save it. Nothing is stored yet."
- **No audio is persisted** — there is no audio key in storage at all, and the QA
  asserts that (`isDemo === false`, no `audio`/`blob`/`dataUrl` keys).

---

## 5. Quick Capture

Reachable from the floating button in the nav (which now opens Quick Capture
instead of the memory chooser) and from the capture buttons on Home, Tasks,
Reminders and Ask.

- Six tiles: **Write a quick note** (title + body, saved instantly), **Record a
  voice note** (real mic, transcript saved), **Save a text memory**, **Create a
  reminder**, **Create a task**, **Save a link**.
- Link tile validates the URL (scheme added when missing, `javascript:` refused)
  before saving.
- Reminder tile defaults to the **next full hour**, never a past time — reset
  included. The in-sheet form rejects a missing title, a missing date/time and a
  past time inline, so the sheet never closes on a silently dropped capture.
- "Or use the full voice assistant" hands the sentence to the voice screen;
  "Add a memory — photos, documents, dates, voice" opens the original 7-choice
  chooser, so no previous capability was lost.
- Every path ends in `refresh()` + a toast, so Home, Lists, Timeline and the
  notification inbox all show the new record immediately.
- The footer states the rule: "Microphone access is only requested when you tap a
  voice option."

---

## 6. Voice chat with Ask AI — and TTS status

- The composer mic opens `VoiceInputSheet`: orb, live transcript, editable text,
  "Use this" / "Type instead" / Cancel.
- The accepted transcript is **placed in the composer**, not auto-sent — the user
  can fix a misheard word. Sending goes through the unchanged local Ask pipeline
  (keyword matching over local records, which says on screen that it is not AI).
- A pending voice draft is shown as `.ask-voice-bar` above the composer so context
  is not lost if the user navigates.
- **TTS**: `speak()` returns `{spoken, reason}`. Where `speechSynthesis` exists
  the answer can be read aloud with `SpeakButton` (idle → speaking → stop); where
  it does not, the button is disabled with the reason in `title`/`aria-label`
  and no claim is made. There is no "voice mode" toggle pretending a realtime
  conversational model is connected — the screen literally shows **"Replies
  silent"** until you press Speak.
- Voice preference persists at `lmru.local.voice.tts` (`'1' | '0'`).

---

## 7. Native Android preparation (contract only)

`src/services/voice/native.ts` ships the agreement, not an implementation —
nothing in it runs in the web build:

- `NativeAudioRecorderBridge`: `permission()`, `requestPermission()`,
  `startRecording()`, `stopRecording()`, `discardRecording()`, `deleteRecording()`.
- `NativeSpeechBridge`: one-shot `startRecognition(handlers, {language,
  onDeviceOnly})` returning `{stop, cancel}`, `speak()`, `stopSpeaking()`,
  `capability()`.
- `NativeVoiceSessionEvent` union (`permission | listening | partial | final |
  speaking | error`) so the UI never branches on platform.
- `NATIVE_VOICE_REQUIREMENTS` — the 7 things the Android build must provide:
  WebView host or native screens, `RECORD_AUDIO` declared + runtime request from
  a tap, foreground service **only if** continuous listening is ever added (it is
  not), `SpeechRecognizer` with locale selection, `TextToSpeech` with a stop
  control, app-private audio deleted with its memory, and a `VoiceService`
  implementation registered in `ServiceRegistry`.

Because `VoiceService` is already the only interface the screens import, the
native phase is a registry swap — no screen changes. The in-app capability panel
shows these requirements verbatim under "What a native build adds".

---

## 8. Test coverage

`qa-voice.mjs` — 82 checks, real Chromium, mocked speech engine (the container
has the globals but no microphone), one page lifecycle plus a second context with
`SpeechRecognition` deleted:

- entry points: nav mic, Home capture, Tasks/Reminders capture, floating button
- ready state copy, no permission request before a tap, exactly one session per
  tap, capability flips to granted after a successful start
- listening: state chip, animated waveform (`data-active="true"` while running,
  static after), interim transcript, recording indicator, permission chip
- transcript capture, editing, "Interpret again" re-parsing the edited wording
- reminder parse (title `Call Rahul`, 11:00), clarification states, save → toast,
  record present in `lmru.local.reminders` with `isDemo === false` and no audio keys
- task, memory, search-results, no-matching-memory, ambiguous-sentence paths
- denial path (mock `NotAllowedError`) and unsupported-browser path
- cancel saves nothing; reload keeps the saved record exactly once (no duplicates)
- voice-note mode from Quick Capture; all six tiles; link validation
- Ask voice sheet → transcript → answer → Speak → Stop (speech counter goes 1 → 0)
- 360 px viewport: no horizontal overflow, orb and controls reachable

Full regression (unchanged suites, re-run after the capture change):

```
qa-voice.mjs        82/82 ✅   qa-reminders.mjs  95/95 ✅
qa-tasks.mjs        65/65 ✅   qa-refine.mjs     68/68 ✅
qa-home.mjs         45/45 ✅   qa-functional.mjs 18/18 ✅
qa-memories.mjs     91/91 ✅   qa-ask.mjs        69/69 ✅
qa-timeline.mjs     77/77 ✅
qa-flow.mjs  errors 0 ✅        qa-empty.mjs errors 0 ✅
console errors: 0 in every suite
```

Screenshots: `node qa-shots-voice.mjs` → 16 files in `/home/user/qa/voice-review/`
(`01-home-capture` … `15-voice-note-mode`), captured with the same mocked engine
so the listening/denied shots are reproducible.

Suites updated for the new reality rather than the UI being reverted: the floating
button now opens Quick Capture (tests walk through `.qc-more` to reach the old
chooser), Home has **seven** quick actions (Voice assistant added), the Ask mic
opens a real speech sheet instead of a placeholder, and the memory voice composer
now says "saves the transcript only" with a "Speak it instead" link.

---

## 9. Bugs found and fixed during this phase

1. **Duplicate "Listening…" pill.** The state chip and the live region both
   printed the state. The live region now shows only the interim transcript.
2. **Typing block visible while listening.** It let the user tap a textarea that
   the recogniser was about to overwrite. Hidden while a session is live.
3. **Permission chip stuck on "Ask on tap" after a successful start.** Headless
   Chromium keeps returning `prompt` from `permissions.query` even after a granted
   `getUserMedia`. `onStart` now flips the capability to `granted`.
4. **Confirmation card pushed below the fold.** The generous hero stage (orb +
   privacy blurb) ate the viewport. Added `compactStage`: review/saved/results/
   empty collapse to a small waveform + "Speak again".
5. **Raw enum text in the voice cards.** Chips printed `medium priority`,
   `followups`, `once`. Now `priorityMeta().label/color`, `categoryMeta()` and
   `repeatLabel()`.
6. **Quick Capture reminder defaults were in the past** (`yesterday`, `09:00`),
   so the first save was always rejected. `nextHour()` is now the default, reset
   included.
7. **Colon-splitting lost half the sentence.** "Idea for the weekend: build a
   shelf" stored only the title. Note/memory drafts keep the whole sentence and
   render `: ` as ` — `.
8. **The floating capture button no longer reached photos/documents.** Fixed by
   adding the "Add a memory — photos, documents, dates, voice" link inside Quick
   Capture instead of leaving those capture types stranded.
9. **QA timing artefacts.** Two listening-state assertions ran 140 ms after the
   orb click and raced React's re-render. Fixed in the test (hold the session open
   in manual mode, wait for `.voice-live`, then stop) — **production code was not
   weakened to make a test pass**.

---

## 10. Remaining limitations (stated in the app, not hidden)

- **Recognition quality is the browser's**, not ours: Chrome/Edge stream audio to
  the vendor's online service, so accuracy varies with accent and background
  noise, and it needs a network connection. There is no on-device or custom model.
- **No continuous or hands-free listening.** One utterance per tap, by design;
  nothing runs in the background or after the tab is closed.
- **No audio is stored.** Voice notes keep the transcript only. Storing the
  recording (and its playback controls) is a native task.
- **English-only parser**, and only the phrasings in §4 plus close variants. Free
  prose is saved as a note rather than guessed at.
- **No realtime conversational voice** and no natural-sounding neural TTS — it is
  the platform's `speechSynthesis` voice, with start/stop only.
- **Firefox has no speech recognition**; typing mode is the only path there.
- **Permissions cannot be revoked from inside the app** — it explains where the
  browser setting lives instead.
- **Android is a contract, not a build**: no APK, no `RECORD_AUDIO`, no
  `SpeechRecognizer`, no `TextToSpeech` instance yet.
- **Local-only persistence**: clearing site data deletes everything; there is no
  sync or export.
- Bundle grew to 524.70 kB JS (149.2 kB gzip) with no code-splitting yet; the
  voice screen could be lazily loaded in a later pass.

---

## 11. How to try it

```
npm install
npm run dev          # http://localhost:5173  (microphone needs localhost/HTTPS)
```

1. Tap the mic in the bottom bar (or the floating button → a capture tile).
2. Allow the microphone when the browser asks — the prompt appears only after the
   tap. Say "Remind me tomorrow at 11 AM to call Rahul".
3. Check the parsed card, edit the title/date if needed, press **Confirm & save**.
4. Open **Reminders**: the record is there, not duplicated after a reload.
5. In a browser without `SpeechRecognition` (Firefox), the same screen offers
   typing with the same parser — and says why.
