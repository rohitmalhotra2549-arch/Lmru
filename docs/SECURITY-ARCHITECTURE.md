# Security architecture — Let Me Remind You (v2.0)

This document describes the security model as it is **implemented in this
repository at this commit**. It is written to be checkable: every claim below
names the module that enforces it, and the ones that have not been run on a
device are marked *compiled-only* rather than described as working.

The single sentence version: **records are encrypted on the device with
AES-256-GCM under a key that never leaves the crypto engine, the app can be
locked in a way that removes the key from the process, and nothing is ever sent
anywhere.**

---

## 1. What v1.9 actually was

The v2.0 audit started by checking the premise "there is a SecureStorage
interface, so storage is secure". It was not:

| Claim | Reality in v1.9 |
| --- | --- |
| "Secure storage" | `src/services/native/secureStorage.ts` + `SecureStorageBridge.kt` stored **small strings in Android SharedPreferences, unencrypted** (a preference file, not a keystore-backed store). It never wrapped a data key and no personal record went through it. |
| "Data is private" | Every record — memories, document text, OCR output, transcripts, contacts, calendar imports — sat in `localStorage` and IndexedDB as **plaintext JSON**. |
| "The app is protected" | There was no lock of any kind. Anyone holding the unlocked phone saw everything. |
| "Backup" | There was none. The only way out was the v1.7 JSON export: plaintext, by design. |

That is why v2.0 introduces a real vault rather than a nicer name for the old
one, and why the old bridge is **not** reused for data encryption.

---

## 2. Components

| Layer | Module | Responsibility |
| --- | --- | --- |
| Primitives | `src/services/security/crypto.ts` | AES-256-GCM seal/open, HKDF, PBKDF2, base64, envelopes, typed errors |
| Key management | `src/services/security/keyring.ts` | data-key (DDK) generation, wrapping, rotation, ledger |
| Vault state | `src/services/security/vault.ts` | locked/unlocked/off state, boot, unlock, sealing API, key rotation orchestration |
| Sealed storage | `src/services/local/storage.ts` | `localStorage` write-behind sealing, hydrate, quarantine |
| Sealed database | `src/services/documents/idb.ts` | IndexedDB row/blob sealing for 17 stores |
| Migration | `src/services/security/migrate.ts` | plaintext → ciphertext, verified per unit, resumable |
| Backup | `src/services/security/backup.ts` | password-encrypted, chunked, versioned file |
| Restore | `src/services/security/restore.ts` | staged restore, merge, rollback, journal |
| Deletion | `src/services/security/deletion.ts` | category and full deletion, audit, export |
| App lock | `src/services/security/applock.ts` | lock decisions, inactivity/background, sensitive-action gate |
| Native bridge | `src/services/native/vault.ts`, `bridges/VaultKeyBridge.kt` | Android Keystore, BiometricPrompt, FLAG_SECURE |
| UI | `src/screens/Security.tsx`, `src/components/lock.tsx` | status, controls, lock screen |

---

## 3. The trust boundary

```
        ┌──────────────────────────── the trusted core ────────────────────────────┐
        │                                                                          │
  UI ───┤→ services → vault.ts → keyring.ts → crypto.ts (Web Crypto / Keystore)     │
        │                     │                                                    │
        │                     └→ sealed envelope ──→ storage.ts / idb.ts ──→ disk  │
        └──────────────────────────────────────────────────────────────────────────┘
                                     ▲
                          the only plaintext that ever
                          reaches disk is: key names, record
                          ids, counts, byte sizes, envelope
                          headers, and the two retained flags
```

Nothing above `vault.ts` sees key bytes. `activeKey()` returns a `CryptoKey` that
is **non-extractable** — `crypto.subtle.exportKey('raw', …)` throws — so a script
that has already achieved XSS can use the key while unlocked but cannot exfiltrate
it. The raw DDK bytes exist in `rawCache` only for the duration of an operation
that must re-wrap them (rotation, passphrase change), and are zeroed afterwards.

---

## 4. Threat model

**In scope — mitigated, and tested in a browser:**

| Threat | Mitigation |
| --- | --- |
| Someone picks up the unlocked phone and opens the app | App lock: locked state means no key in the process; reads return empty |
| Another app / backup mechanism copies the data files | Records are ciphertext; the key is wrapped by the Keystore (Android) or by the passphrase (browser) |
| A backup file is intercepted or emailed | Backups are AES-256-GCM with a PBKDF2-derived key from a user password; the header leaks only counts and dates |
| A record is modified on disk | AES-GCM authentication fails per record; the record is reported, never silently re-created |
| An attacker edits `localStorage` to skip the lock screen | The lock is a key state, not a flag — planted values are ignored (tested) |
| A second install tries to read the first one's files | AAD binds each ciphertext to its record id and the key id is checked; wrong key → typed failure |

**Out of scope — stated on the Security screen as well:**

* A rooted device, a compromised OS, or malware running with the app's
  privileges. Encryption at rest does not defend against a process that can read
  memory while the app is unlocked.
* An unlocked phone handed to someone while the app is open and unlocked.
* Screenshot capture unless `FLAG_SECURE` is enabled (opt-in, Android only), and
  even then the recents thumbnail is only blocked on Android versions where the
  flag is honoured.
* Forensic recovery of flash storage on a worn device. LMRU cannot promise that a
  deleted ciphertext is physically gone.
* Anything an attacker who knows the passphrase can do.

---

## 5. What is encrypted, and what is not

Encrypted (AES-256-GCM, per record): memories, document text and OCR blocks,
transcripts and segments, contacts, contact links, calendar imports and events,
tasks, reminders and their schedule, notifications, Ask AI conversations, the
knowledge graph and search records, saved settings that hold personal data,
corrections and provenance, audio blobs, thumbnails and originals the user chose
to keep.

Deliberately plaintext, because the database needs them to find a record at all:

* the **key names** (`lmru.local.memories`) and the IndexedDB store names;
* the **record ids** inside each sealed row (`{ id, __sealed }`);
* **counts and byte sizes** used by the storage screen;
* **envelope headers**: `{ v, alg, kid, iv, ct }` — the key id is needed to pick
  the right key after a rotation; the IV is not secret;
* the **keyring record** in `meta` (a wrapped key, useless alone) and the
  migration / rotation / restore **ledgers** (ids, counts, timestamps);
* **two retained flags**: `lmru.local.onboarding.done` (a boolean) and
  `lmru.security.prefs` (the security toggles). Both are needed while the vault is
  locked, and both are named with their reason in `src/services/security/deletion.ts`.

There is **no transparent encryption in IndexedDB**. The repository layer seals
each row before `put` and opens it after `get`; a plaintext row can therefore
exist only if some code path bypasses `src/services/documents/idb.ts`. The test
suite reads raw cursors to prove that it does not.

---

## 6. The lock

The lock removes `keyCache`/`rawCache` entries and sets the vault state to
`locked`. It is not a visual overlay: while locked, `readResult()` returns
`state: 'locked'` and `write()` returns `false` (a locked process must not write
plaintext into an encrypted install). The lock screen is simply what renders when
the state is locked.

Triggers: manual ("Lock now"), background (`visibilitychange`/`pagehide`),
inactivity (a 5-second tick against `lockAfterMs`), and a sensitive action that
asks for a fresh confirmation. On Android the unlock is a `BiometricPrompt` run in
front of an **auth-bound Keystore key**: the `Cipher` handed to
`CryptoObject` is the same one that unwraps the DDK, so "biometric accepted" and
"the key was unwrapped" are the same event and cannot be separated.

Browser: unlock is the vault passphrase, re-derived with PBKDF2 and checked by
attempting to unwrap the DDK — there is no stored hash to compare against, so a
wrong passphrase fails the AES-GCM tag rather than a string comparison.

---

## 7. Hardening in place

| Item | Status |
| --- | --- |
| Console leaks of plaintext or keys | No key material is ever logged; `crypto.ts` never returns raw bytes to callers that log. QA asserts zero console errors and no synthetic name in stored values. |
| Accidental network traffic | The app makes no requests; the suites fail if any request leaves the origin. |
| Android backup | `android:allowBackup="false"`, `dataExtractionRules`/`fullBackupContent` restrict what a backup can carry. |
| Cleartext traffic | `usesCleartextTraffic="false"`. |
| Recent-app preview / screenshots | `FLAG_SECURE`, **opt-in** from the Security screen, owned and applied by `MainActivity`; the button reports whether the flag was actually applied. Browser build: unavailable, and said so. |
| Clipboard | The app does not write records to the clipboard; copy buttons copy what the user selected. |
| WebView storage | Android WebView storage is per-app; combined with `allowBackup="false"` it is not extractable by other apps without root. |
| Key invalidation | A Keystore key invalidated by a biometric enrolment change surfaces as `invalidated` on the Security screen. The app does **not** silently create a new vault and does **not** show an empty vault. Recovery is the encrypted backup. |
| Nonce reuse | 96-bit random nonce per seal, 5 000-seal uniqueness test in `qa-encryption.mjs`. |
| Database tampering | Per-record GCM tags; a modified record is reported as unreadable and quarantined rather than overwritten. |

---

## 8. What has actually been run

Executed, in Chromium, against the real modules (numbers from the last run in
this repository):

| Suite | Result |
| --- | --- |
| `qa-encryption.mjs` | 60/60 |
| `qa-key-management.mjs` | 36/36 |
| `qa-biometric.mjs` | 34/34 |
| `qa-backup.mjs` | 39/39 |
| `qa-restore.mjs` | 46/46 |
| `qa-data-deletion.mjs` | 43/43 |
| `qa-security-migration.mjs` | 34/34 |

**Compiled only, not run on hardware** — there is no Android device or emulator in
this environment:

* Android Keystore key generation, wrapping and unwrapping;
* `BiometricPrompt` including cancel, lockout and device-credential fallback;
* auth-bound key invalidation on biometric enrolment;
* `FLAG_SECURE` and the recents-preview block.

These four appear on the Security screen with the status
`implemented — not verified on a device`, and `qa-biometric.mjs` tests the
*refusal* path (no keystore → honest refusal, no fake prompt). No document in this
repository claims they were tested on hardware.

---

## 9. Known limits, written down

1. A password vault is only as strong as the passphrase. PBKDF2-SHA256 at
   600 000 rounds slows a guesser down; it does not make a weak passphrase strong.
2. Argon2id was **not** used. It would need a new dependency in the key path and
   the project does not add npm dependencies for v2.0; a hand-rolled
   implementation of a memory-hard KDF would be worse than a well-configured
   PBKDF2. This is a deliberate trade-off, not an oversight.
3. `localStorage` is synchronous and shared with the same origin. A same-origin
   XSS while the vault is unlocked can use the key (it cannot read it).
4. IndexedDB has no per-record access control; the sealing is in the repository
   layer, and a future code path that writes directly to a store would bypass it.
   The QA suites read raw cursors specifically to catch that.
5. Time-based auto-lock depends on the tab being alive; a process kill is handled
   by starting locked, which is stricter.
6. Backup passwords cannot be reset. There is no recovery key and no escrow; that
   is stated at the point of creation, in the backup screen and in
   `docs/BACKUP-AND-RESTORE.md`.
