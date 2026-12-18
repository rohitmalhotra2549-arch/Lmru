# Backup and restore — Let Me Remind You (v2.0)

A backup that only its own device can read is not a backup. This document
describes the file format, what is inside it, what it deliberately does not
contain, and what restore promises — including the parts that are uncomfortable
(there is no password recovery).

---

## 1. The one file

* **Name**: `lmru-backup-YYYY-MM-DDTHH-MM-SS.lmrub`
* **Magic**: the first 8 bytes are `LMRUBK01`
* **Version**: `v: 1` in the header; a newer version is refused with *"made by a
  newer version of LMRU — update the app"* rather than misread
* **Encryption**: AES-256-GCM per chunk, 12-byte random IV per chunk, 128-bit tag
* **Key**: PBKDF2-SHA256, 600 000 iterations, 16-byte random salt, parameters
  stored in the header
* **Password**: never stored, never sent anywhere, not recoverable

### Layout

```
"LMRUBK01"                8 bytes
uint32 headerLength       4 bytes, big-endian
header                    UTF-8 JSON (see below)
chunk 0 … chunk n         [uint32 length][12-byte IV][ciphertext + 16-byte tag]
```

The header, in the clear (it has to be readable before the password is known):

```json
{
  "format": "lmru-encrypted-backup",
  "v": 1,
  "createdAt": "2026-12-13T10:39:21.267Z",
  "appVersion": "2.0.0",
  "schemaVersion": 4,
  "kdf": { "alg": "PBKDF2-SHA256", "iterations": 600000, "salt": "…" },
  "enc": { "alg": "A256GCM", "chunkBytes": 65536, "chunks": 3 },
  "categories": [{ "id": "memories", "label": "Memories", "items": 1 }, …],
  "origin": { "vault": "passphrase", "encryptedAtRest": true },
  "headerHash": "…"
}
```

What the header *does* leak: how many categories there are, roughly how many
records each holds, when the file was made, and the schema version. What it does
not leak: any record, any name, any date inside the data, any key.

AAD per chunk is `lmru.bk.v1|<headerHash>|<index>`, so a chunk cannot be moved to
another file or another position, and the header cannot be swapped between files.

---

## 2. Categories

Twelve selectable categories, each with the stores it owns:

| id | Label | What it carries |
| --- | --- | --- |
| `memories` | Memories | every saved record, with source and provenance |
| `tasks` | Tasks | tasks and their completion state |
| `reminders` | Reminders | reminders, schedules, the maintenance ledger |
| `notifications` | Notifications | the in-app inbox |
| `conversations` | Ask AI conversations | questions and locally generated answers |
| `intelligence` | Knowledge graph | derived entities, links, search records |
| `documents` | Documents and text | records, extracted text, OCR blocks, thumbs |
| `audio` | Voice memos | audio metadata, transcripts, segments, kept originals |
| `contacts` | Contacts | contact rows and their links |
| `calendar` | Calendars | calendars, events, sync state |
| `sources` | Sources | imported references and the activity log |
| `settings` | Settings and corrections | preferences, corrections, provenance |

`items` in the manifest counts **storage units** — one per `localStorage` key and
one per IndexedDB row — which is what the restore has to write. The number of
individual memories is visible after the restore, and in the Data & Privacy
footprint screen before it.

---

## 3. Making a backup

Flow in the UI (Security → *Create encrypted backup*):

1. choose categories (all by default);
2. choose a password twice, with `backupPasswordProblem()` refusing anything under
   10 characters and telling the user the password cannot be reset;
3. progress is reported per phase (`collect`, `encrypt`, `finish`) and the job can
   be cancelled; cancelling writes **nothing** — the file is assembled in memory
   as a `Blob` and only offered for download at the end;
4. the file is offered through a normal download; the app never writes a backup
   into its own storage (the QA suite checks the record count is unchanged).

Memory is bounded by chunking: items are serialised one at a time into
`chunkBytes`-sized payloads (default 64 KiB, clamped to 1 KiB…4 MiB), so a large
document does not have to be held twice. A single item larger than `chunkBytes` is
still written whole (a chunk is never split mid-record).

**Overwriting**: the app does not choose a path — it hands the browser a file. If
the user saves over an older file, that is the operating system's file dialog, not
a silent overwrite by LMRU. Two backups taken in the same second differ only in
content; nothing is ever replaced in place by the app.

---

## 4. Restoring

### Reading the file without the password

`previewRestore()` shows the categories, record counts, creation date, byte size,
chunk count, the KDF summary, and whether this installation already holds data.
It cannot show record contents, because they are encrypted.

### Two modes

| Mode | Meaning | Safety |
| --- | --- | --- |
| `empty` | restore into an installation that should hold only this backup | requires `confirmEmpty`; the confirm step spells out that current records are replaced |
| `merge` | add the backup's records to what is here | duplicates are detected, newer local records win, conflicts are reported |

Merge rules, applying to both `localStorage` collections and IndexedDB rows:

* same id, incoming **older or equal** → skipped, reported as `local-newer`;
* same id, incoming newer → replaced, counted as imported;
* no id collision but identical fingerprint (title + text, case- and
  space-insensitive) → skipped, reported as `duplicate`;
* unknown source → reported as `unsupported`, never guessed at.

Nothing is "resolved automatically" in the sense of dropping data without saying
so: every skipped record appears in the conflict list the UI shows.

### Transaction-safe restore

```
inspect → framing check → decrypt (every chunk authenticates) → stage (sealed rows in meta)
      → verify (read the staged rows back, count them) → commit (durable writes)
      → rebuild (search index, knowledge graph, document index) → done
```

* pre-images of every local key are sealed and written to the staging area **before**
  the first live write;
* a journal row (`vault.restore.journal`) is written at each phase, so a process
  killed mid-commit is discoverable at the next boot (`interruptedRestore()`);
* any failure during commit triggers an automatic rollback: pre-images restored,
  rows it created deleted. The result message says the data was put back;
* if the automatic rollback cannot complete, the journal stays and the UI offers
  *Roll back* again.

Restoring preserves ids, relationships (`documentId`, links), tags, timestamps and
provenance, then rebuilds derived data *from the restored records* — the knowledge
graph and search index are never imported from a file, they are regenerated.

---

## 5. Cross-device restore, and why it works

The backup contains **no key material at all** — not the DDK, not a Keystore-wrapped
copy, not the passphrase. It is encrypted with a key derived from the password the
user typed. That is what makes it restorable on a phone that has never seen this
installation: the second device creates its own vault with its own key, decrypts
the file with the backup password, and re-seals every record with *its* key.

`qa-restore.mjs` proves exactly this: it builds a backup, wipes the whole
installation (localStorage, IndexedDB, keyring), creates a new vault with a
different passphrase, restores, and checks that the memories, ids, tags, document
text and the memory→document link all came back — and that the restored rows are
sealed under the **new** key id.

---

## 6. What restore refuses

| Input | Result |
| --- | --- |
| wrong password | `wrong-password`, nothing written |
| a modified byte | `corrupt` — "That password did not decrypt this backup, or the file is damaged in its first block…"; restore reports which chunk failed |
| truncated file | refused at inspect: the file ends before its last chunk |
| a plain JSON export | refused: "That looks like a plain JSON export, not an encrypted LMRU backup" |
| a file from a newer version | refused with the version numbers |
| no confirmation for `empty` mode | refused before anything is written |
| locked vault | refused: a restore has to write ciphertext, which needs the key |

---

## 7. Limits, stated plainly

1. **There is no password recovery.** No recovery key, no escrow, no support
   bypass. Losing the password loses the file. This is written into the password
   dialog, not into a footer.
2. A backup is a snapshot. Restoring it later does not merge changes made
   afterwards on the device unless the user chooses merge mode.
3. Restore cannot verify that the *device* has space for the whole file before
   staging; it checks as it goes and rolls back if a write is refused.
4. Selecting no category, or a category that is empty, produces an `empty` refusal
   rather than a zero-record file that would restore "successfully" and change
   nothing.
5. The 512 MiB file cap is a sanity limit, not a promise that a file near it will
   comfortably restore on a low-memory phone.

---

## 8. Tests

`qa-backup.mjs` (39 checks): refusals (weak password, empty selection, cancel),
header contents, chunking, framing verification without the password, no plaintext
bytes in the file, right/wrong password, a flipped bit in the last chunk, a
flipped bit in the first chunk, truncation, and decryption from a **second browser
context with no keyring at all**.

`qa-restore.mjs` (46 checks): cross-device restore, id/relationship/tag
preservation, re-sealing under the new key, duplicate merge, newer-local-record
protection, wrong password, tampered file, cancelled restore, refused write during
commit with automatic rollback, and a journal left by a killed process being
discovered and rolled back.
