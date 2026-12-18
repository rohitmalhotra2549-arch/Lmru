/**
 * The device verification catalogue (Prompt 25, Phase 4).
 *
 * One list, three kinds of entry:
 *
 *   • `auto`  — a read-only probe the app can run itself. It answers from the
 *               real bridge on this device, so a browser answering "unsupported"
 *               is a result, not a failure.
 *   • `manual` — something only a person can judge (does the notification appear?
 *               did the fingerprint dialog cancel cleanly?). The app never marks
 *               these; the user does, and the report says who reported them.
 *   • `guarded` — a manual test that changes or removes data. It carries
 *               `destructive: true` and the UI requires an explicit confirmation
 *               before it can be recorded, and warns that the backup comes first.
 *
 * Nothing here is derived from "a native method exists". The steps say what to do
 * and what should happen; the status is whatever actually happened.
 */

export type VerifyStatus = 'not-run' | 'passed' | 'failed' | 'blocked' | 'unsupported';

export type VerifyMode = 'auto' | 'manual';

export type VerifyPhase =
  | 'vault'
  | 'documents'
  | 'audio'
  | 'people'
  | 'reminders'
  | 'lifecycle'
  | 'privacy'
  | 'gallery'
  | 'product';

export interface VerifyTest {
  id: string;
  phase: VerifyPhase;
  name: string;
  /** What the test proves, in one sentence a non-engineer can read. */
  description: string;
  /** The Android permission involved, when there is one. */
  permission: string | null;
  mode: VerifyMode;
  /** True when the test could modify or delete data. */
  destructive: boolean;
  /** For manual tests: the exact taps, using the app's own labels. */
  steps?: string[];
  /** For manual tests: what the user should see when it works. */
  expected?: string;
  /** For auto tests: the probe id the runner knows. */
  probe?: string;
}

export const PHASE_LABEL: Record<VerifyPhase, string> = {
  vault: 'Vault & encryption',
  documents: 'Documents & OCR',
  audio: 'Audio & speech',
  people: 'Contacts & calendar',
  reminders: 'Reminders & notifications',
  lifecycle: 'Background & lifecycle',
  privacy: 'Security & privacy',
  gallery: 'Gallery discovery',
  product: 'Product smoke test',
};

export const STATUS_LABEL: Record<VerifyStatus, string> = {
  'not-run': 'Not run',
  passed: 'Passed',
  failed: 'Failed',
  blocked: 'Blocked',
  unsupported: 'Unsupported',
};

/** The canary-free, redacted shape every export is built from. */
export const TESTS: VerifyTest[] = [
  /* ---------------- vault ---------------- */
  {
    id: 'env.identity',
    phase: 'vault',
    name: 'This build knows what it is running on',
    description: 'Reads the device model, Android version and app version from the native bridge.',
    permission: null,
    mode: 'auto',
    destructive: false,
    probe: 'env.identity',
  },
  {
    id: 'vault.keystore',
    phase: 'vault',
    name: 'Android Keystore holds the vault key',
    description: 'Asks the native secure store whether its key is Keystore-backed and hardware-protected.',
    permission: null,
    mode: 'auto',
    destructive: false,
    probe: 'vault.keystore',
  },
  {
    id: 'vault.create',
    phase: 'vault',
    name: 'Create a test vault',
    description: 'Creating a vault seals the store; done once, on a device with no vault yet.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: [
      'Open Profile → Security.',
      'Tap “Set up vault” and choose a passphrase you do not use anywhere else.',
      'Confirm, then reopen Profile → Security.',
    ],
    expected: 'The screen says the vault is active, and the app keeps working.',
  },
  {
    id: 'vault.lock-blocks',
    phase: 'vault',
    name: 'A locked vault hides the records',
    description: 'With the vault locked, the library must read as empty — no memories, no briefing, no suggestions.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: [
      'With at least one test memory saved, tap “Lock” on Profile → Security.',
      'Open Memories, then Ask AI, then Assistant.',
      'Do not unlock yet.',
    ],
    expected:
      'Memories is empty, Ask AI cannot answer about a record, and the Assistant shows an empty briefing. Nothing shows a record while locked.',
  },
  {
    id: 'vault.unlock-read',
    phase: 'vault',
    name: 'Unlocking restores the same records',
    description: 'The records are byte-identical after a lock and unlock cycle.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Unlock with the correct passphrase.', 'Open the test memory you created before locking.'],
    expected: 'The memory opens with the same text it had before the lock. Nothing was lost or re-written.',
  },
  {
    id: 'vault.wrong-passphrase',
    phase: 'vault',
    name: 'A wrong passphrase is refused',
    description: 'A wrong passphrase must fail cleanly, without wiping or corrupting anything.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Lock the vault.', 'Type a deliberately wrong passphrase and confirm.'],
    expected: 'An error appears, the app stays locked, and unlocking afterwards with the right passphrase still works.',
  },
  {
    id: 'vault.biometric-available',
    phase: 'vault',
    name: 'Biometric unlock is available',
    description: 'Asks the system whether this phone has enrolled biometrics the app can use.',
    permission: null,
    mode: 'auto',
    destructive: false,
    probe: 'vault.biometric',
  },
  {
    id: 'vault.biometric-success',
    phase: 'vault',
    name: 'Biometric unlock succeeds',
    description: 'A real fingerprint or face unlock opens the vault.',
    permission: 'USE_BIOMETRIC',
    mode: 'manual',
    destructive: false,
    steps: ['Lock the vault.', 'Tap “Unlock with biometrics” and use your enrolled finger or face.'],
    expected: 'The vault opens and the records are readable.',
  },
  {
    id: 'vault.biometric-cancel',
    phase: 'vault',
    name: 'Biometric cancel leaves the vault locked',
    description: 'Dismissing the system dialog must not open the vault or crash the app.',
    permission: 'USE_BIOMETRIC',
    mode: 'manual',
    destructive: false,
    steps: ['Lock the vault.', 'Tap “Unlock with biometrics”, then dismiss the dialog without scanning.'],
    expected: 'The app returns to the locked state with no crash and no unlocked records.',
  },
  {
    id: 'vault.biometric-fail',
    phase: 'vault',
    name: 'A failed biometric scan is handled',
    description: 'Several unrecognised scans must be refused, and the passphrase must still work.',
    permission: 'USE_BIOMETRIC',
    mode: 'manual',
    destructive: false,
    steps: ['Lock the vault.', 'Tap biometric unlock and present a finger that is not enrolled (or cover the sensor).'],
    expected: 'The system reports a failure, the app stays locked, and the passphrase path still opens it.',
  },
  {
    id: 'vault.rotate',
    phase: 'vault',
    name: 'Key rotation keeps every record readable',
    description: 'Rotating the vault key re-seals the store; all records must survive it.',
    permission: null,
    mode: 'manual',
    destructive: true,
    steps: [
      'Take a backup first: Profile → Security → Export backup (see the warning in the guide).',
      'Profile → Security → Rotate key, and confirm.',
      'Reopen several memories, a document and the Assistant briefing.',
    ],
    expected: 'Everything opens exactly as before, and the security screen shows the rotation time.',
  },
  {
    id: 'vault.restart-locked',
    phase: 'vault',
    name: 'A restart does not unlock the vault',
    description: 'After killing and reopening the app, the vault must still be locked.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Lock the vault.', 'Swipe the app out of Recents and reopen it.'],
    expected: 'The lock screen appears; nothing is readable until you authenticate.',
  },
  {
    id: 'vault.backup-restore',
    phase: 'vault',
    name: 'Encrypted backup and restore with test data',
    description: 'Export an encrypted backup of disposable test records and restore it.',
    permission: null,
    mode: 'manual',
    destructive: true,
    steps: [
      'Create two throwaway memories with obvious test text (for example “TEST backup one”).',
      'Profile → Security → Export backup, set a backup password, save the file.',
      'Restore from that file and confirm the preview before applying.',
    ],
    expected: 'The test records come back with the same text, and records that were not in the file are untouched.',
  },

  /* ---------------- documents & OCR ---------------- */
  {
    id: 'docs.picker',
    phase: 'documents',
    name: 'The Android file picker opens',
    description: 'The picker is the Storage Access Framework; no storage permission is asked for.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Open Documents → Import.', 'Choose “Files” and pick a PDF you own.'],
    expected: 'The system picker opens, the file appears in the list with its real name, and no storage permission dialog appears.',
  },
  {
    id: 'docs.bytes',
    phase: 'documents',
    name: 'Real bytes are read from the picked file',
    description: 'The content URI is readable and the imported text matches the file.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Import a short TXT file whose text you typed yourself.'],
    expected: 'The review screen shows that exact text — not a placeholder, not an OCR guess.',
  },
  {
    id: 'docs.pdf-text',
    phase: 'documents',
    name: 'PDF with selectable text',
    description: 'Text is extracted from the PDF layer, with page numbers.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Import a PDF you created with selectable text (2–3 pages).', 'Open the extracted review.'],
    expected: 'The text matches the PDF, and each page reference points at the page it came from.',
  },
  {
    id: 'docs.pdf-scanned',
    phase: 'documents',
    name: 'Scanned PDF goes through OCR',
    description: 'A PDF with no text layer is rendered and OCR’d by the on-device model.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Import a scanned PDF (a photo saved as PDF).'],
    expected: 'Text is extracted from the image, and the review screen says OCR produced it rather than claiming a text layer.',
  },
  {
    id: 'docs.images',
    phase: 'documents',
    name: 'JPG and PNG text recognition',
    description: 'On-device text recognition reads a photo of text.',
    permission: 'READ_MEDIA_IMAGES',
    mode: 'manual',
    destructive: false,
    steps: ['Import a JPG of a printed page, then a PNG of the same page.'],
    expected: 'Both produce readable text; a blurry or rotated page may produce less, and the app says so.',
  },
  {
    id: 'docs.docx-txt',
    phase: 'documents',
    name: 'DOCX and TXT import',
    description: 'Office and plain-text formats are read without a converter service.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Import a .docx you wrote and a .txt file.'],
    expected: 'Both import with their text; the DOCX keeps its paragraph order.',
  },
  {
    id: 'docs.large',
    phase: 'documents',
    name: 'A large document within the limit',
    description: 'Chunked reading handles a file big enough to need it.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Import a PDF or text file of roughly 5–10 MB.'],
    expected: 'Import completes or refuses with a stated size limit — it never hangs silently.',
  },
  {
    id: 'docs.unsupported',
    phase: 'documents',
    name: 'An unsupported file is refused clearly',
    description: 'The app must say what it cannot read instead of importing nothing.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Try to import a file type the app does not support (for example a .zip).'],
    expected: 'A clear “cannot read this file type” message, and no empty record is created.',
  },
  {
    id: 'docs.encrypted-pdf',
    phase: 'documents',
    name: 'A password-protected PDF is refused',
    description: 'An encrypted PDF must fail honestly rather than produce gibberish.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Import a PDF that opens with a password.'],
    expected: 'The app says the PDF is encrypted and does not create a record.',
  },
  {
    id: 'docs.cancel-import',
    phase: 'documents',
    name: 'Cancelling the picker changes nothing',
    description: 'Backing out of the picker must not leave a half-created record.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Start an import and press Back in the picker.'],
    expected: 'You return to the previous screen with no new record and no error banner.',
  },
  {
    id: 'docs.restart-midway',
    phase: 'documents',
    name: 'Restart during processing recovers',
    description: 'Killing the app mid-import must not leave a broken record behind.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Start importing a large file and swipe the app away while it works.', 'Reopen the app.'],
    expected: 'The import is either finished or absent — never a record stuck at “processing”.',
  },
  {
    id: 'docs.ask-retrieval',
    phase: 'documents',
    name: 'An approved document is searchable',
    description: 'After approval, Ask AI finds the document’s own sentence.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Approve an imported document.', 'Ask AI a question whose answer is a sentence inside it.'],
    expected: 'The answer quotes that sentence and cites the document and page.',
  },
  {
    id: 'docs.delete-cascade',
    phase: 'documents',
    name: 'Deleting a source cleans its indexes',
    description: 'Deleting a document must remove the memory, the index entry and any suggestion built from it.',
    permission: null,
    mode: 'manual',
    destructive: true,
    steps: ['Delete the test document you imported.', 'Ask the same question again, then open Assistant.'],
    expected: 'The question no longer finds it, its suggestion is gone, and nothing references the deleted file.',
  },

  /* ---------------- audio & speech ---------------- */
  {
    id: 'audio.permission',
    phase: 'audio',
    name: 'Microphone permission is asked at the right moment',
    description: 'The prompt appears when recording starts — never during onboarding.',
    permission: 'RECORD_AUDIO',
    mode: 'manual',
    destructive: false,
    steps: ['Open Voice and tap record.'],
    expected: 'Android asks for microphone access at that moment. Denying it leaves the app usable.',
  },
  {
    id: 'audio.capability',
    phase: 'audio',
    name: 'The audio bridge reports its real limits',
    description: 'Asks the native capture bridge for its sample rate, format and support state.',
    permission: null,
    mode: 'auto',
    destructive: false,
    probe: 'audio.capability',
  },
  {
    id: 'audio.record',
    phase: 'audio',
    name: 'Record, stop and play back',
    description: 'A real recording is captured and stored on the device.',
    permission: 'RECORD_AUDIO',
    mode: 'manual',
    destructive: false,
    steps: ['Record five seconds of yourself counting to five.', 'Stop, then play it back.'],
    expected: 'The recording plays back, the duration is right, and nothing is uploaded.',
  },
  {
    id: 'audio.cancel',
    phase: 'audio',
    name: 'Cancelling a recording leaves nothing',
    description: 'A cancelled recording must not appear in the library.',
    permission: 'RECORD_AUDIO',
    mode: 'manual',
    destructive: false,
    steps: ['Start a recording, then use Cancel.'],
    expected: 'No audio entry is created and no file is left behind.',
  },
  {
    id: 'audio.transcribe',
    phase: 'audio',
    name: 'Real transcription of a short recording',
    description: 'The offline engine produces text, or says exactly why it cannot.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Open the recording of “one, two, three, four, five”.', 'Tap Transcribe.'],
    expected: 'The transcript reads roughly “one two three four five”. If the engine or its model is missing, the screen says exactly that — it never invents text.',
  },
  {
    id: 'audio.transcribe-long',
    phase: 'audio',
    name: 'A long recording keeps its timestamps',
    description: 'Long audio is chunked; each transcript line keeps its offset.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Record (or import) two minutes of speech with a clear pause.', 'Transcribe, then check the timestamps.'],
    expected: 'Each line’s timestamp matches roughly where it was said, and the app does not claim a single-pass result when it chunked.',
  },
  {
    id: 'audio.ask-retrieval',
    phase: 'audio',
    name: 'Ask AI finds a transcript',
    description: 'An approved transcript is searchable like any other record.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Save the transcript as a memory.', 'Say: “Ask AI: what did I say about the five numbers?”'],
    expected: 'The answer quotes the transcript line and cites the recording.',
  },

  /* ---------------- contacts & calendar ---------------- */
  {
    id: 'people.permission',
    phase: 'people',
    name: 'Contacts permission is asked only when importing',
    description: 'Opening Contacts does not prompt; choosing to import does.',
    permission: 'READ_CONTACTS',
    mode: 'manual',
    destructive: false,
    steps: ['Open Profile → Contacts (real device: Sources → Contacts).'],
    expected: 'No permission dialog appears until you tap an import action. Denying it leaves the screen usable with a stated reason.',
  },
  {
    id: 'people.one-contact',
    phase: 'people',
    name: 'Import one chosen contact',
    description: 'A single contact can be selected; the app never reads the whole address book.',
    permission: 'READ_CONTACTS',
    mode: 'manual',
    destructive: false,
    steps: ['Create a contact called “Test Person LMRU” on the phone.', 'Import it explicitly.'],
    expected: 'Only that contact appears, with its source labelled as Contacts and its phone number stored locally.',
  },
  {
    id: 'people.duplicate',
    phase: 'people',
    name: 'Importing the same contact twice does not duplicate it',
    description: 'A second import updates rather than creating a twin.',
    permission: 'READ_CONTACTS',
    mode: 'manual',
    destructive: false,
    steps: ['Import “Test Person LMRU” a second time.'],
    expected: 'The list still shows one entry, with the import time updated.',
  },
  {
    id: 'people.calendar',
    phase: 'people',
    name: 'Import one calendar event with the right date and zone',
    description: 'The event’s date and time zone survive the import.',
    permission: 'READ_CALENDAR',
    mode: 'manual',
    destructive: false,
    steps: ['Create an event “Test Event LMRU” tomorrow at 10:00.', 'Import it.'],
    expected: 'The event shows tomorrow’s date, 10:00, and the phone’s time zone.',
  },
  {
    id: 'people.revocation',
    phase: 'people',
    name: 'Revoking permission is handled',
    description: 'Taking the permission away in Android Settings must leave the app coherent.',
    permission: 'READ_CONTACTS',
    mode: 'manual',
    destructive: false,
    steps: ['Settings → Apps → Let Me Remind You → Permissions → Contacts: Deny.', 'Return to the app and try importing again.'],
    expected: 'The app asks again or explains the denial — it does not crash and does not show half-imported data.',
  },

  /* ---------------- reminders & notifications ---------------- */
  {
    id: 'reminders.permission',
    phase: 'reminders',
    name: 'Notification permission state is honest',
    description: 'The app asks for notifications only when you switch them on, and reports the answer.',
    permission: 'POST_NOTIFICATIONS',
    mode: 'auto',
    destructive: false,
    probe: 'reminders.permission',
  },
  {
    id: 'reminders.basic',
    phase: 'reminders',
    name: 'Test A — a reminder fires with the app closed',
    description: 'A disposable reminder three minutes out must arrive while the app is closed.',
    permission: 'POST_NOTIFICATIONS',
    mode: 'manual',
    destructive: false,
    steps: [
      'Create a reminder “TEST reminder A” three minutes from now.',
      'Grant the notification permission if asked.',
      'Swipe LMRU out of Recents and lock the phone.',
    ],
    expected: 'At the set time a notification appears with no private content on the lock screen. Tapping it opens that reminder.',
  },
  {
    id: 'reminders.terminated',
    phase: 'reminders',
    name: 'Test B — delivery after force-stop',
    description: 'Delivery must survive the app being removed from Recents.',
    permission: 'POST_NOTIFICATIONS',
    mode: 'manual',
    destructive: false,
    steps: ['Create “TEST reminder B” a few minutes out.', 'Remove the app from Recents and wait.'],
    expected: 'The notification arrives once — not twice.',
  },
  {
    id: 'reminders.reboot',
    phase: 'reminders',
    name: 'Test C — a reminder survives a reboot',
    description: 'The boot receiver re-arms reminders that were scheduled before the restart.',
    permission: 'RECEIVE_BOOT_COMPLETED',
    mode: 'manual',
    destructive: false,
    steps: ['Create “TEST reminder C” about twenty minutes out.', 'Restart the phone and wait for it to finish booting.'],
    expected: 'The reminder still fires after boot, exactly once, and the Reminders screen shows no duplicate.',
  },
  {
    id: 'reminders.actions',
    phase: 'reminders',
    name: 'Test D — complete, snooze, dismiss, reschedule, delete',
    description: 'Each action must persist in storage, not only on screen.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: [
      'Create five disposable reminders and use one action on each: Complete, Snooze, Dismiss, Reschedule, Delete.',
      'Force-close the app and reopen it.',
    ],
    expected: 'Completed and deleted are gone; snoozed and rescheduled show the new time; dismissed stays out of the list. Nothing reverts.',
  },
  {
    id: 'reminders.proactive',
    phase: 'reminders',
    name: 'Test E — a note becomes a reminder only after approval',
    description: 'The Prompt 24 workflow, end to end, on the device.',
    permission: 'POST_NOTIFICATIONS',
    mode: 'manual',
    destructive: false,
    steps: [
      'Save a memory whose text is exactly: “I will send the test proposal to Rahul by Friday.”',
      'Open Assistant and scan.',
      'Check the suggestion: the quote, the person “Rahul”, and the date for Friday.',
      'Tap Approve as reminder, then open the created reminder.',
    ],
    expected:
      'The suggestion quotes the sentence, names Rahul, resolves Friday to the coming Friday, and creates nothing until you approve. The reminder opens the original note from its source link, and its notification fires at the set time.',
  },

  /* ---------------- lifecycle ---------------- */
  {
    id: 'lifecycle.background',
    phase: 'lifecycle',
    name: 'Background and foreground keep state',
    description: 'Going to Home and coming back must not lose an open screen or half-typed text.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Start typing in Ask AI, press Home, then reopen the app.'],
    expected: 'The question is still there and the screen is where you left it.',
  },
  {
    id: 'lifecycle.reboot',
    phase: 'lifecycle',
    name: 'After a reboot the app opens normally',
    description: 'No crash loop, no lost records, no duplicate alarms.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Restart the phone.', 'Open the app and check Home, Reminders and Assistant.'],
    expected: 'The app opens to Home, records are intact, and each reminder exists once.',
  },
  {
    id: 'lifecycle.battery',
    phase: 'lifecycle',
    name: 'Battery optimisation is explained, not bypassed',
    description: 'The app must not ask for an exemption automatically.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Profile → Native status → read the battery note.', 'Optionally open Android Settings and check the app’s battery setting yourself.'],
    expected: 'The app explains that some phones delay alarms and offers the system settings link. It never requests an exemption on its own.',
  },
  {
    id: 'lifecycle.workmanager',
    phase: 'lifecycle',
    name: 'Deferrable jobs do not duplicate',
    description: 'WorkManager jobs are unique per kind and retry rather than pile up.',
    permission: null,
    mode: 'auto',
    destructive: false,
    probe: 'lifecycle.work',
  },
  {
    id: 'lifecycle.low-memory',
    phase: 'lifecycle',
    name: 'Low memory does not corrupt records',
    description: 'After the OS kills the process, the library must be intact.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Open several screens, then use “Developer options → Don’t keep activities” or leave the app idle until Android kills it.', 'Reopen and check Home and a memory.'],
    expected: 'Everything reopens with the same content; nothing is half-saved.',
  },

  /* ---------------- privacy & security ---------------- */
  {
    id: 'privacy.network',
    phase: 'privacy',
    name: 'No unexpected network calls',
    description: 'The production build has no server address at all; the WebView loads local assets.',
    permission: null,
    mode: 'auto',
    destructive: false,
    probe: 'privacy.network',
  },
  {
    id: 'privacy.flag-secure',
    phase: 'privacy',
    name: 'Screen capture is blocked',
    description: 'FLAG_SECURE must stop screenshots and recent-task previews on this phone.',
    permission: null,
    mode: 'auto',
    destructive: false,
    probe: 'privacy.flagSecure',
  },
  {
    id: 'privacy.flag-secure-proof',
    phase: 'privacy',
    name: 'A screenshot attempt actually fails',
    description: 'The runtime proof: press the screenshot shortcut and confirm the OS refuses.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['On a screen with records visible, press Power + Volume Down (or the screenshot tile).', 'Then open Recents.'],
    expected: 'Android reports that the screenshot could not be taken (or saves a black frame), and Recents shows no preview of the app’s content.',
  },
  {
    id: 'privacy.notification-content',
    phase: 'privacy',
    name: 'Lock-screen notifications are private',
    description: 'Default notification text must not reveal a reminder’s content.',
    permission: 'POST_NOTIFICATIONS',
    mode: 'manual',
    destructive: false,
    steps: ['With a reminder pending, lock the phone and wait for it.'],
    expected: 'The notification says only that a reminder or briefing is ready. No task text, no names, no amounts.',
  },
  {
    id: 'privacy.logs',
    phase: 'privacy',
    name: 'No record text in the log',
    description: 'The app must not print record content; this check inspects what it can see from inside.',
    permission: null,
    mode: 'auto',
    destructive: false,
    probe: 'privacy.logs',
  },

  /* ---------------- product smoke ---------------- */
  /* ---- gallery discovery (P27) ---- */
  {
    id: 'gallery.permission-dialog',
    phase: 'gallery',
    name: 'Android shows the photo permission dialog',
    description:
      'The system dialog appears when LMRU asks, and the app keeps working whatever you choose.',
    permission: 'READ_MEDIA_IMAGES',
    mode: 'manual',
    destructive: false,
    steps: [
      'Open Android Settings → Apps → Let Me Remind You → Photos and videos.',
      'Choose “Allow all”.',
      'Reopen LMRU and open Memories.',
    ],
    expected:
      'No crash, and every record you had is still there. The permission screen inside LMRU should say “Whole gallery”.',
  },
  {
    id: 'gallery.partial-select',
    phase: 'gallery',
    name: 'Android 14 “Select photos” is understood',
    description:
      'The subset grant is reported as partial access — not as a refusal, and not as full access.',
    permission: 'READ_MEDIA_VISUAL_USER_SELECTED',
    mode: 'manual',
    destructive: false,
    steps: [
      'On Android 14 or newer, open Android Settings → Apps → Let Me Remind You → Photos and videos.',
      'Choose “Select photos” and tick two photos.',
      'Reopen LMRU and read the gallery access line.',
    ],
    expected:
      'It says selected photos, not “whole gallery” and not “blocked”. On Android 13 or older this row should read unsupported.',
  },
  {
    id: 'gallery.revoke-safe',
    phase: 'gallery',
    name: 'Revoking gallery access breaks nothing',
    description: 'Withdrawal is not treated as deletion: the app keeps working and no record is lost.',
    permission: 'READ_MEDIA_IMAGES',
    mode: 'manual',
    destructive: false,
    steps: [
      'Set Photos and videos to “Don’t allow” in Android Settings.',
      'Reopen LMRU, open Memories and Reminders, then reopen the gallery access screen.',
    ],
    expected:
      'The app opens normally, nothing is missing, and the gallery screen says access was refused — it does not claim photos were deleted.',
  },
  {
    id: 'product.tabs',
    phase: 'product',
    name: 'All five tabs and the assistant open',
    description: 'Home, Memories, Ask AI, Timeline, Profile, plus the Assistant screen.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Tap each tab, then Profile → Assistant, then Home → Needs attention → See all.'],
    expected: 'Every screen renders, scrolls and returns without a blank view or a crash.',
  },
  {
    id: 'product.keyboard',
    phase: 'product',
    name: 'The keyboard does not cover the composer',
    description: 'adjustResize plus safe-area insets keep the input above the keyboard.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Open Ask AI and tap the input.', 'Type two lines and send.'],
    expected: 'The composer moves above the keyboard, the send button stays reachable, and the answer is visible after sending.',
  },
  {
    id: 'product.rotation',
    phase: 'product',
    name: 'Rotation and long text',
    description: 'Rotating the phone and long records do not break the layout.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Open a long memory.', 'Rotate to landscape and back.'],
    expected: 'Text wraps, nothing is clipped, and the bottom navigation stays usable.',
  },
  {
    id: 'product.persistence',
    phase: 'product',
    name: 'Records survive a full restart',
    description: 'Everything you created is still there after a cold start.',
    permission: null,
    mode: 'manual',
    destructive: false,
    steps: ['Create one memory, one reminder and one task.', 'Force-close and reopen the app.'],
    expected: 'All three are present with the same content and times.',
  },
];

export const TOTAL_TESTS = TESTS.length;
export const AUTO_TESTS = TESTS.filter((test) => test.mode === 'auto');
export const DESTRUCTIVE_TESTS = TESTS.filter((test) => test.destructive);
