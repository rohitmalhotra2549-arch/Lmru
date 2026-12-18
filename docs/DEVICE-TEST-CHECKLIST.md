# LMRU on your phone — the checklist

**For:** you, on the phone. **Takes:** about 45 minutes if you do everything; 10 minutes if you only do
the starred (★) tests. **No terminal. No developer settings** except the one place it says so.

The same 58 checks exist inside the app (plus the seven gallery steps in Part 8) at **Profile → Device verification**, with a **Run** button for
the 9 automatic ones and Passed / Failed / Blocked / Unsupported buttons for the rest. You can use this
document as the script and the app as the recorder.

**How to report:** for each test, tell me one of **Passed**, **Failed**, **Blocked** (something outside
the app stopped it — no permission, DND on, no second phone) or **Unsupported** (the phone cannot do it
at all). Add one line of what you saw. If it failed, a photo of the screen is worth more than a
description.

**Before you start:** install the APK from `docs/INSTALL-AND-FIRST-RUN.md`, create the account, and set
up the vault. From here on, use only the sample text in this checklist — never your real records — for
anything marked destructive.

---

## Part 0 — one minute of setup

1. Open **Profile → Device verification**.
2. Tap **Run 9 automatic checks**. You should see 9 rows fill in within a few seconds.
3. Tap **Copy report** and paste it to me once, right now. That single message tells me what phone,
   which Android, and whether the app is even running natively.

> **If every automatic row says “Unsupported” and the banner says “Browser”,** the APK did not install
> natively — you are looking at the web preview. Reinstall from the APK.

---

## Part 1 — the vault (★ do these five)

**★ T1 — Create a test vault**
Open Profile → Security. Tap **Set up vault**, enter a passphrase you do not use elsewhere, confirm.
**Should happen:** the screen says the vault is active and the app keeps working.
Report: Passed / Failed (+ screen photo).

**★ T2 — A locked vault hides everything**
Save one memory first with exactly this text: `TEST vault canary`. Then Profile → Security → **Lock**.
Now open **Memories**, then **Ask AI** (ask “what did I save about the vault?”), then **Assistant**.
**Should happen:** Memories is empty; Ask AI cannot answer; the Assistant shows an empty briefing.
Nothing shows the canary while locked.
Report: what Memories showed, and what Ask AI said.

**T3 — Unlock restores the same record**
Unlock with your passphrase and open the `TEST vault canary` memory.
**Should happen:** the same text you typed, unchanged.

**T4 — A wrong passphrase is refused**
Lock, then type a deliberately wrong passphrase.
**Should happen:** an error, the app stays locked, and the correct passphrase still works afterwards.
⚠️ Do not retry this more than about five times in a row.

**T5 — App restart while locked**
Lock the vault, swipe LMRU out of Recents, reopen it.
**Should happen:** the lock screen appears before anything is readable.

**T6 — Biometrics (only if your phone has a fingerprint or face unlock enrolled)**
On the lock screen tap **Unlock with biometrics** and:
- (a) scan correctly → the vault opens. **Report: biometric success.**
- (b) reopen it and dismiss the dialog without scanning → still locked, no crash. **Report: cancel.**
- (c) reopen it and present a finger that is not enrolled (or cover the sensor) → a failure, still
  locked, and the passphrase still works. **Report: failure.**

**T7 — ⚠️ Rotate the key (changes data — back up first)**
Profile → Security → **Export backup** and save the file off the phone. Only then: **Rotate key**.
**Should happen:** every record still opens; nothing is lost.
Report: Passed only if you took the backup *and* the records opened.

---

## Part 2 — reminders and notifications (★ the most important part)

These are the tests that browsers cannot do at all.

**★ T8 — Test A: a notification with the app closed**
1. Tap **+ → Reminder**, title `TEST reminder A`, set it **3 minutes** from now, save.
2. If Android asks for notification permission, allow it.
3. Swipe LMRU out of Recents. Lock the phone if you like.
4. Wait.
**Should happen:** at about the set time a notification appears. On the lock screen it must say only
that a reminder is ready — **no title, no text**. Tapping it opens that reminder.
Report: (i) did it arrive, (ii) how late (0–1 min / 2–5 min / never), (iii) what the lock screen said,
(iv) did tapping it open the right reminder.

**★ T9 — Test B: after force-stop**
Create `TEST reminder B` a few minutes out, remove the app from Recents, wait.
**Should happen:** it arrives **once** — not twice.

**★ T10 — Test C: after a reboot**
Create `TEST reminder C` about 20 minutes out, then **restart the phone**. Wait for it to boot fully
and for the reminder time to pass.
**Should happen:** it still arrives, once, and Reminders lists it once (no duplicate).
Report: arrived / did not arrive / arrived twice.

**T11 — Test D: the five actions**
Create five disposable reminders and use one action on each: **Complete**, **Snooze**(10 min),
**Dismiss**, **Reschedule**(to tomorrow), **Delete**. Then force-close and reopen the app.
**Should happen:** completed and deleted are gone; snoozed and rescheduled show the new time; dismissed
stays out of the list.

**★ T12 — Test E: the proactive path, end to end**
1. Save a note whose text is exactly: `I will send the test proposal to Rahul by Friday.`
2. Profile → **Assistant**. Tap **Scan**.
3. Look at the suggestion.
**Should happen:** the suggestion quotes that sentence word for word, names **Rahul**, and says the date
is the coming **Friday**. Nothing has been created yet.
4. Tap **Approve as reminder**, then open the reminder it made, then tap **Open source**.
**Should happen:** the reminder exists, and Open source shows the original note.

Report: (a) exact quote shown, (b) whose name it attributed, (c) which date, (d) did it create anything
before you approved, (e) does the source link open the note.

---

## Part 3 — documents and OCR (★ T13)

**★ T13 — Import a PDF you own**
Open **Documents → Import → Files** and pick a PDF with selectable text.
**Should happen:** no storage-permission dialog appears (the picker is Android's own), the text appears
in the review screen, and each page reference matches the PDF.

**T14 — A scanned PDF**
Import a photo saved as PDF.
**Should happen:** text is recognised, and the review screen says OCR produced it.

**T15 — JPG and PNG**
Import a photo of printed text, then a PNG.
**Should happen:** both produce readable text. Blurry photos produce less — that is normal, not a bug.

**T16 — DOCX and TXT**
Import a `.docx` you wrote and a `.txt`.
**Should happen:** both import with their text.

**T17 — Something that should fail, twice**
(a) Try a `.zip`. (b) Try a password-protected PDF.
**Should happen:** both are refused with a clear sentence, and no empty record is created.
Report: the exact words the app used.

**T18 — Cancel and restart**
(a) Start an import and press Back in the picker. (b) Start importing a large file and swipe the app
away mid-way, then reopen it.
**Should happen:** (a) no new record, no error banner. (b) the import is either finished or absent —
never stuck at “processing”.

**T19 — Ask about the document, then delete it**
Approve the imported document, ask Ask AI something whose answer is inside it, then delete the document
and ask again.
**Should happen:** first time it quotes the sentence and cites the document; after deleting, it no
longer finds it.
⚠️ Deleting is permanent for that record.

---

## Part 4 — voice (★ T20)

**★ T20 — Record and transcribe**
Open **Voice**, tap record, say “one, two, three, four, five”, stop, then tap **Transcribe**.
**Should happen:** one of two things, both acceptable:
- the transcript reads roughly “one two three four five”, or
- the screen says the speech model is not installed and how to install it.

**A fabricated transcript is a failure. “Model not installed” is a pass with a limitation.**
Report which of the three you saw.

**T21 — Cancel a recording**
Start a recording and tap Cancel.
**Should happen:** no audio entry is created.

**T22 — A long recording (optional)**
Record two minutes with a clear pause, transcribe, check the timestamps.
**Should happen:** each line's time is roughly where you said it.

---

## Part 5 — contacts and calendar (★ T23)

**★ T23 — Import exactly one contact**
Create a contact on the phone called `Test Person LMRU`, then import it in LMRU.
**Should happen:** Android asks for permission **at that moment** (not at app start), and only that one
contact appears, labelled with its source.

**T24 — Import it twice**
Import the same contact again.
**Should happen:** still one entry, with the import time updated.

**T25 — One calendar event**
Create an event `Test Event LMRU` tomorrow at 10:00 and import it.
**Should happen:** tomorrow, 10:00, and your phone's time zone.

**T26 — Take the permission away**
Android Settings → Apps → Let Me Remind You → Permissions → Contacts → **Deny**. Return to the app and
try importing again.
**Should happen:** the app explains or re-asks; it does not crash.

---

## Part 6 — privacy (★ T27, T28)

**★ T27 — Try to take a screenshot**
On a screen showing a record, press **Power + Volume Down** (or the screenshot tile). Then open Recents.
**Should happen:** Android refuses the screenshot (or saves a black frame), and Recents shows no preview
of the app's content.
Report: refused / black image / **it captured the content** (that last one is a real security finding).

**★ T28 — Lock-screen privacy**
With a reminder pending, lock the phone and wait.
**Should happen:** the notification reveals nothing — no title, no names, no amounts.

**T29 — Nothing goes out**
Turn off Wi-Fi and mobile data, and use the app: save a note, scan the Assistant, ask a question, open a
document.
**Should happen:** everything works offline. If anything says “no connection”, that is a finding.

---

## Part 7 — the smoke test (★ T30)

**★ T30 — Walk the whole app**
In one pass, with the phone in your hand:

1. **Home** — greeting, briefing, Needs attention. Scroll to the bottom.
2. **Memories** — open one, scroll long text, edit it, save.
3. **Ask AI** — type a two-line question and send it. Watch the keyboard: it must not cover the box.
4. **Timeline** — scroll, open an entry.
5. **Profile** — every row opens without a blank screen.
6. **Assistant** — briefing, suggestions, needs attention.
7. **Reminders**, **Tasks**, **Documents**, **Audio**, **Contacts**, **Calendar**, **Search**.
8. Rotate to landscape and back once, anywhere.
9. Force-close the app and reopen it: your memory, reminder and task are still there.

**Should happen:** no blank screens, no crashes, no lost records, nothing clipped.

---

## Part 8 — the phone gallery (★ G1–G7, new in v2.4.0-dev)

These seven are the ones that cannot be tested without your phone. Nothing here reads what is inside a
photo: the app lists what it is allowed to see and keeps an index of that. Use your own phone, but if you
would rather not expose real photos, make a folder of three or four test screenshots first.

**★ G1 — Get to the screen**
Add a memory → the first row is **Import from phone**. (Also: Ask AI → paperclip → Import from phone, and
Profile → Phone gallery.)
**Should happen:** a screen titled **Phone gallery** opens, showing "Gallery access", "What is there" and
"Discovery".
Report: Passed / Failed.

**★ G2 — Allow selected photos only**
Tap **Allow gallery access** → in Android's dialog choose **Select photos** (Android 14+; on Android 13
there is no such option — note that instead). Tick two photos → Allow.
**Should happen:** "Right now" reads **Selected photos** — *not* "Whole gallery". The count may read `—`.
Report: Passed / Failed + the wording you saw.

**★ G3 — Pick photos and check the import**
Tap **Choose photos**, pick two photos.
**Should happen:** both appear under **Photos you chose** with a name and a size, the "chosen by you"
counter reads 2, and a toast says "Added 2 photos".
Report: Passed / Failed.

**G4 — Broader access**
Tap **Allow gallery access** again → **Allow all**.
**Should happen:** "Right now" reads **Whole gallery** and "photos LMRU can see" becomes a real number
(screenshots are included in that number).
Report: Passed / Failed.

**★ G5 — Run a discovery scan, and stop it**
Tap **Start discovery**. While it runs, tap **Pause**, then **Resume**, then **Cancel**.
**Should happen:** "items processed" climbs while it runs; Pause holds it; Resume continues; Cancel stops
it. Status never says "Finished — the whole library was read" unless it actually finished (a stopped run
says "Stopped early").
Report: Passed / Failed + the status words you saw.

**★ G6 — Revoke access and check nothing is destroyed**
Android Settings → Apps → LMRU → Photos & videos → **Don't allow**. Return to the app and tap
**Check again**.
**Should happen:** "Right now" changes, and "Start discovery" becomes disabled **with a reason sentence**
on screen. Your **indexed count does not drop to 0**, and — most important — **none of your photos are
deleted**. Re-grant access afterwards.
Report: Passed / Failed + whether the count survived.

**★ G7 — Restart and check the state survives**
Close LMRU completely (swipe it away from recents) and open it again → Phone gallery.
**Should happen:** the index count, "Resumes from: a saved position" and the last-run time ("20 min ago")
are still there. It must not claim a finished scan it never finished.
Report: Passed / Failed.

---

## What to send me

One message per part is ideal, or a single message with:

1. The **Device verification report** (Profile → Device verification → Copy report).
2. Which tests passed / failed / blocked, in a list.
3. For failures: one line of what you saw, plus a photo if it is visual.
4. The phone's **battery setting** for LMRU (Unrestricted / Optimised), because it changes how reminders
   behave.

Never send: your passphrase, your backup password, or the contents of a real memory. Nothing in the app
needs them, and I will never ask.
