# Export and deletion — Let Me Remind You (v2.0)

"Delete my data" is a promise that is easy to break quietly: one key nobody
remembered, one cached thumbnail, one derived index, and the sentence on the
screen becomes false. This document lists what is deleted, in what order, what is
deliberately kept, and how the app proves afterwards that it worked.

---

## 1. The two ways out

### Export (readable, on purpose)

* **What**: the selected categories (or all twelve) as a plain JSON file —
  `lmru-export-<scope>-<timestamp>.json`.
* **Format**: `{ app, kind: "plain-export", exportedAt, warning, categories,
  counts, local: {...}, idb: {...} }`. The `warning` field is inside the file:
  *"This file is NOT encrypted. Anyone who opens it can read everything in it."*
* **Why it is not encrypted**: it is the escape hatch when the encryption itself
  is the problem (a forgotten passphrase, a device that will not boot the vault).
  The warning is shown before the button becomes active, and it travels inside the
  file so it is still there months later.
* **What it is not**: not a backup. Use the encrypted backup
  (`docs/BACKUP-AND-RESTORE.md`) when portability with protection is what is
  wanted.

### Encrypted backup

See `docs/BACKUP-AND-RESTORE.md`. It is the option the Security screen offers
first, because it is the one that survives a lost device without handing the data
to whoever finds it.

---

## 2. Deleting one category

`deleteCategory(scope)` — from Data & Privacy, one row per category:

1. **cancel scheduled work first** (`reminders`, `memories`): alarms, background
   jobs and their ledger rows, so nothing fires for a record that is about to
   disappear;
2. delete the category's `localStorage` keys and IndexedDB stores, including the
   **derived** stores that belong to it;
3. cancel any queued write for those keys, flush, and re-read the storage to
   confirm the keys are gone;
4. report, per step, how many things were removed and anything that survived.

`clearConversations()` is the same operation specialised to Ask AI history: the
conversation list, the question/answer buffers, the recent-question list and the
in-memory conversation cache, without touching memories that were discussed.

Everything not selected is left alone — including the encryption key.

---

## 3. Deleting everything

`deleteAllPersonalData({ confirm, destroyKeys })`. Without `confirm: true` the
call returns immediately with *"Deletion needs an explicit confirmation."*; the UI
requires the word `DELETE` to be typed for the full wipe.

Order:

| # | Step | What goes |
| --- | --- | --- |
| 1 | scheduled work | alarms, notifications, background jobs and the job ledger |
| 2 | derived data | search index, knowledge graph, AI summaries, conversation buffers |
| 3 | staging | any restore staging area and journal |
| 4 | saved records | every `lmru.local.*` key except the retained ones |
| 5 | database | rows and blobs in all sixteen personal stores, and the database file itself |
| 6 | quarantine | the recovery copies and the failure log |
| 7 | verification | a re-read of every key and store |
| 8 | keys (optional) | only if step 7 found nothing, and only if asked |

**The key is destroyed last, and only after verification.** If a store could not be
cleared, `destroyKeys` is ignored and the result says so: *"Deletion did not finish
… Nothing was destroyed that could still be needed."* Destroying the key first
would be the easy way to make a half-finished deletion look complete.

Verification is not a formality — it is `auditDeletion()`, the same function the
Security screen calls. It counts every store, every key, the staging area and the
security keys, and returns `clean: true` only when all of them are empty.

---

## 4. What deliberately stays, and why

| Key | Contents | Why it stays |
| --- | --- | --- |
| `lmru.security.prefs` | the security toggles: app lock on/off, timeout, background lock, screenshot blocking, last backup/restore timestamps | it holds no personal data, and it has to be readable **while the vault is locked** — otherwise the app cannot know it should be locked |
| `lmru.local.onboarding.done` | `1` | a single flag; without it the app replays onboarding and generates a **new demo account**, which is not what "delete my data" meant |

Both are listed in `RETAINED_SETTINGS` in `src/services/security/deletion.ts`,
each with its reason in the source. Machine data that also survives: the empty
IndexedDB database shell and the sealed migration ledger (counts and ids of
deletions, no content).

Note on the onboarding flag: it is the one `lmru.local.*` key that is **never
encrypted**, precisely so that it can still be read after the key has been
destroyed. When the key is destroyed, the two retained settings are read first and
written back as plaintext — a lost flag would make the app look re-initialised on
next start.

---

## 5. Destroying the encryption key

`destroyKeys: true` (a separate switch, off by default) additionally:

1. destroys the keyring record and zeroes the in-memory key material;
2. deletes both Android Keystore aliases (`lmru.vault.kek.v1`,
   `lmru.vault.kek.auth.v1`);
3. drops the IndexedDB database;
4. writes the retained settings back as plaintext;
5. turns the app lock off and clears the backup/restore timestamps.

After that, any ciphertext that somehow survived is worthless: the QA suite keeps
a copy of a sealed record from before the deletion and proves it can no longer be
opened. The app reports `keyringState: absent` and does not create a new vault
silently.

---

## 6. Progress, cancellation, failures

* Deletion reports per-step counts as it runs; the UI shows them in the result
  panel rather than a single "done".
* A record the device refuses to delete (a locked file, a full quota during the
  rewrite) appears in `remaining[]` and the result is `ok: false` with the reason.
  Nothing is retried in a loop and nothing is hidden.
* The operation is idempotent: running it again on an already-empty install is a
  no-op that still reports a clean audit.

---

## 7. How the claim is verified

`qa-data-deletion.mjs` (43 checks) runs against the real modules and then checks
the result **independently of the code that did the deleting**:

* raw `localStorage` is enumerated and every value searched for the synthetic
  name and phone number;
* every IndexedDB store is read with a plain cursor and searched;
* `auditDeletion()` must report `totalPersonalRecords: 0`;
* the two retained settings must still be present, in the documented form, with
  the documented reasons;
* after destroying keys, a saved ciphertext must fail to open, and a reload must
  show no vault and no data;
* an export taken before the deletion must contain the data (proving the export
  is real and the deletion is not a UI trick);
* one category deleted at a time must leave the others untouched.

Those checks are run in a browser. The Keystore alias deletion and the Android
file removals are **compiled only** — there is no device in this environment, and
this document does not claim otherwise.
