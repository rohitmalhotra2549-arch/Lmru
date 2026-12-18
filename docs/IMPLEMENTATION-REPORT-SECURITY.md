# Implementation report — v2.0 secure local memory

**Encryption, key management, app lock, encrypted backup and restore, export and
deletion — for Let Me Remind You.**

Date: 13 December 2026 · Phase: v2.0 · Environment: Linux sandbox, no Android
device or emulator · Synthetic personal data only ("Aurora Vale").

This report is the phase's primary document. It is written in sixteen sections, in
the order the work was done. Every number in §13 and §14 was produced by a command
in this session; nothing is estimated.

---

## 1. Audit findings (before any code was written)

The phase began by checking the premise that the app already had secure storage. It
did not.

| # | Finding | Severity | Evidence |
| --- | --- | --- | --- |
| A1 | Every personal record sat in `localStorage` as **plaintext JSON**: memories, document text, OCR blocks, transcripts, contacts, calendar imports, tasks, reminders, conversations, the knowledge graph | critical | `src/services/local/storage.ts` v1.9 read/wrote `JSON.stringify` directly |
| A2 | IndexedDB (`lmru-documents`, 17 stores) held rows and blobs **unsealed**, including kept audio originals and document text | critical | `src/services/documents/idb.ts` v1.9 |
| A3 | The "secure storage" seam (`native/secureStorage.ts` + `SecureStorageBridge.kt`) stored small strings in Android **SharedPreferences unencrypted**; it never wrapped a data key and no personal record used it | high (false comfort) | bridge implementation; no call sites passing data keys |
| A4 | There was no app lock of any kind, no inactivity lock, no background lock | high | no module existed |
| A5 | No encrypted backup existed. The only export was plaintext JSON by design | high | `exportData` in v1.5 |
| A6 | Notification previews carried reminder titles (personal data) with no setting to reduce them | medium | notification builder |
| A7 | 71 storage write sites across 24 modules; a per-call-site field encryption approach would have missed some | medium | grep count during the audit |
| A8 | `android:allowBackup="false"` and `usesCleartextTraffic="false"` were already correct | — | manifest |
| A9 | No `FLAG_SECURE`; recent-apps previews could show the library | medium | `MainActivity` |
| A10 | The app made zero network requests (verified by interception in earlier phases) — the local-first claim was true | — | `qa-native`, `qa-release` |

Consequence: the plan was **not** "add encryption to a few fields" but "introduce a
real key, seal both stores at their write boundary, and migrate". Nothing was
deleted or migrated before the inventory was taken.

---

## 2. Storage inventory: what is where, and what remains readable

| Store | Contents | v1.9 | v2.0 |
| --- | --- | --- | --- |
| `localStorage` `lmru.local.*` (24 modules) | memories, tasks, reminders, notifications, conversations, derived intelligence, sources, settings, auth records, recovery copies | plaintext JSON | sealed envelope `lmru.v2.{v,alg,kid,iv,ct}` |
| IndexedDB `lmru-documents` (17 stores) | documents, extracted text, OCR blocks, thumbs, audio, transcripts, segments, contacts, calendars, events, schedule, jobs | plaintext rows/blobs | `{ id, __sealed }` per row; `meta` deliberately unsealed |
| IndexedDB `meta` | keyring, migration/rotation/restore ledgers | n/a | unsealed on purpose — it must be readable before a key exists |
| Android Keystore | aliases `lmru.vault.kek.v1`, `lmru.vault.kek.auth.v1` | unused | generate/wrap/unwrap, auth-bound for the lock |
| `lmru.security.prefs`, `lmru.local.onboarding.done` | security toggles, one boolean | plaintext | plaintext **by design**, with reasons in source |

**Minimum plaintext metadata** (documented on the Security screen and in
`docs/PRIVACY-AND-DATA-FLOW.md` §1b): key names, record ids, counts, byte sizes,
envelope headers (`v`, `alg`, `kid`, `iv`), the wrapped key in the keyring, the
ledgers, and the two retained flags. Without these the database cannot locate a
record or know which key to use after a rotation.

---

## 3. Cryptographic design

* **AES-256-GCM**, 96-bit random nonce per seal, 128-bit tag, AAD binding
  (`local:<key>`, `idb:<store>:<id>`, `backup:<hash>|<chunk>`, `wrap:<kid>`).
* **Envelope versioning**: `{ v: 1, alg: 'A256GCM', kid, iv, ct }`; a newer `v` is
  refused as `bad-envelope` instead of being misread.
* **Typed failure modes**: `auth-failed` (tag), `bad-envelope` (structure/version),
  `missing-key` (key id not on this device), `unsupported` (no Web Crypto).
* **Key derivation**: PBKDF2-SHA256, 600 000 iterations, 16-byte random salt per
  vault and per backup. Argon2id was rejected deliberately — see §16.
* No invented crypto, no custom cipher modes, no hand-rolled KDF. Every primitive
  is `crypto.subtle`.

Verified by `qa-encryption.mjs` §A: round trip, wrong AAD, missing AAD, flipped
ciphertext bit, flipped tag bit, truncation, wrong key, 5 000 seals → 5 000 distinct
nonces, envelope version refusal, non-extractable key refuses export.

---

## 4. Key management

Two keys:

```
passphrase ─PBKDF2-SHA256(600k)─▶ KEK ─wrap─▶ sealed DDK (on disk)
Android Keystore (auth-bound alias)  ─wrap─▶ sealed DDK
                                             │
                                    DDK (32 B, non-extractable CryptoKey) ─▶ seals every record
```

* The **DDK is imported non-extractable**. This was a defect found during the
  phase: every import used `importAesKey(raw, true)`, so `crypto.subtle.exportKey`
  succeeded. Now `false` everywhere, and the QA asserts the refusal.
* **Key ids** (`k_YYYY-MM-DD_xxxxxxxx`) are stored in every envelope; the keyring
  keeps up to three retired generations.
* **Rotation** is a three-step operation with a verified middle step: generate →
  `resealForRotation()` (decrypt with the record's key, seal with the active key,
  decrypt again and compare, then store) → `finishRotation()` only if zero
  failures. Before this phase, `startRotation()`/`finishRotation()` existed with
  **no re-encryption pass at all**, so finishing a rotation would have orphaned
  every existing record. That was defect #2 of the three found by tests.
* **Missing/invalidated keys** are reported (`invalidated`, `needs-key`), never
  replaced by a new key, and never rendered as an empty vault.
* Android: `setUserAuthenticationRequired(true)`, zero validity duration,
  `setInvalidatedByBiometricEnrollment(true)` on the auth alias;
  `isInsideSecureHardware` is a *reading* from `KeyInfo`, never an assertion.

---

## 5. Encrypted repository layer and migration

**Sealing at the write boundary, not at call sites.** `storage.ts` keeps a plaintext
cache for the current session and seals in the same microtask; `flushStorage()` and
`writeManyDurable()` are the durable forms. `idb.ts` seals rows and blobs before
`put` and opens them after `get`.

Behaviour that had to be added during the phase, because the tests found the
consequences:

| Behaviour | Why |
| --- | --- |
| A locked vault refuses writes (`write()` → `false`) | writing plaintext into an encrypted install is a silent downgrade |
| A locked vault refuses **plaintext reads** for owned keys | a planted plaintext value was being served while locked — a real bypass, found by `qa-biometric` and fixed |
| Unopenable sealed values report `state: 'locked'`, not `corrupt` | a passphrase install was quarantining its own database on every cold start |
| `onboarding.done` is never sealed | a sealed flag became unreadable after key destruction, so "delete everything + destroy keys" would have replayed onboarding and created a new demo account |
| Boot stops at the lock screen; `resumeAfterUnlock()` loads the session afterwards | a locked boot was reading everything, caching emptiness, and showing a *wiped* app |
| `installAutoLock()` after a lock-screen unlock | the listeners were only installed on the boot path, so an unlocked session had no timers |
| `documents/repo.ts` init skips while locked | its ledger write was refused and surfaced a false "storage failed" banner on every cold start |

**Migration** (`migrate.ts`): inventory first; per unit read → seal → decrypt again
and compare → store; a ledger row after each batch; resume from the ledger; and the
ledger is cross-checked against the disk so plaintext that reappears under an
already-migrated key is encrypted again (another test-driven fix). Failures are
reported per key with a reason and nothing is deleted.

---

## 6. App lock and biometrics

The lock is a **key state**, not an overlay: `keyCache`/`rawCache` are cleared, the
vault reports `locked`, reads return nothing and writes are refused. The lock
screen is just what renders.

* Triggers: manual, `visibilitychange`/`pagehide` (background), inactivity (a 5 s
  tick against `lockAfterMs`), and a fresh confirmation before export/restore/
  delete.
* Android unlock is a `BiometricPrompt` behind an auth-bound Keystore key — the
  `Cipher` handed to `CryptoObject` is the one that unwraps the DDK, so "prompt
  accepted" and "key unwrapped" are the same event.
* Browser unlock re-derives the KEK and attempts the unwrap; a wrong passphrase
  fails the GCM tag, so there is no stored hash to compare against.
* No PIN in `localStorage`, no bypass flag, no "remember me". `qa-biometric.mjs`
  plants `applock.unlocked=1`, `vault.unlocked=true`, a session blob and a plaintext
  record, then reloads: the vault stays locked, reads stay empty, writes stay
  refused.
* **Compiled only**: Keystore generation/wrapping, `BiometricPrompt` (cancel,
  failure, lockout, device credential), enrolment invalidation, `FLAG_SECURE`. The
  refusal path with no keystore is tested and reports `unsupported` with the reason
  ("The device key store needs the Android app.").

---

## 7. Encrypted backup

Format `LMRUBK01` + `uint32` header length + JSON header + AES-256-GCM chunks
(64 KiB default, 1 KiB…4 MiB clamped), each chunk bound to
`lmru.bk.v1|<headerHash>|<index>`.

Header: `format`, `v`, `createdAt`, `appVersion`, `schemaVersion`, `kdf`
(PBKDF2/SHA-256, 600 000, salt), `enc` (A256GCM, chunkBytes, chunks), a category
manifest with per-unit counts, `origin`, `headerHash`.

**Defect #1 of the three:** items were written as `{s,c,v}` but read back as
`{source,category,value}`, so `decryptBackup` returned items with **no category and
no value** — a backup that authenticated, restored "successfully", and produced
nothing. Fixed by expanding the compact form and rejecting items that lack either
field; the payload's `h` is now also checked against the header hash.

Other properties, all tested: weak password refused before any work; empty selection
refused; cancel writes nothing; the file is a download and never enters app storage;
12 categories selectable; cross-device decryption needs only the password (a second
browser context with `keyringState: 'absent'` decrypts it).

---

## 8. Restore

`inspect → framing → decrypt → stage → verify → commit → rebuild → done`, with a
journal at each phase, pre-images sealed before the first live write, and automatic
rollback on any failure.

* Modes: `empty` (requires `confirmEmpty`) and `merge` (duplicate detection,
  `local-newer` wins, conflicts reported).
* Preserves ids, relationships, tags, timestamps, provenance; rebuilds search,
  knowledge graph and document index from the restored records.
* Cross-device restore is the headline test: build a backup, wipe the whole install
  (localStorage, IndexedDB, keyring), create a **new** vault with a **different**
  passphrase, restore, and assert the records, their ids, tags, the
  memory→document link and the document text came back — sealed under the **new**
  key id.
* Interruption: a cancelled restore changes nothing and leaves no journal; a
  refused write during commit rolls back and the pre-restore data is intact; a
  journal left by a killed process is discovered at boot and rolled back.

---

## 9. Export and deletion

* **Export**: plaintext JSON per category, by design, with the warning inside the
  file (`"This file is NOT encrypted…"`) and the encryption-free promise stated in
  the UI before the button enables.
* **Deletion**: scheduled work cancelled first, derived data, staging, records,
  database, quarantine, then an **independent audit**; keys destroyed **last** and
  only if the audit is clean. One category at a time leaves others untouched.
* Nothing survives that contains a record: the QA enumerates raw `localStorage`
  and reads every IndexedDB store with a plain cursor, and additionally proves a
  pre-deletion ciphertext can no longer be opened after key destruction.
* Two retained settings, with reasons in source and in `docs/DATA-DELETION.md`.

---

## 10. Security & Privacy screen

`src/screens/Security.tsx` (route `security`, reached via Profile → Settings →
Security & privacy). It shows: a verdict banner whose tone is honest (`warn` when
there is no backup or the lock is off), algorithm and tag sizes, the list of
protected record types, key protection mode, **hardware-backed as a reading**,
key generation id, rotation count, remaining plaintext, the rotation control, lock
status and timeout, biometric availability with the real reason, last backup,
backup/restore/export/delete actions, storage usage per category, migration status,
an audit line, and the limitations written out.

Screenshot evidence from this phase: `/home/user/qa/security/01-security-no-vault.png`,
`02-security-encrypted.png`, `03-after-rotation.png` (the last one shows "5 records
re-encrypted under key k_…").

Honesty rule applied: the four Android-only rows read
`implemented — not verified on a device`, and the browser build says *"No. A browser
has no hardware key store, and LMRU will not pretend otherwise."*

---

## 11. Hardening, with the evidence for each item

| Item | Measure | Evidence |
| --- | --- | --- |
| Console leaks | no key or plaintext is logged; suites fail on console errors | 30 suites, `console errors: 0` |
| Accidental network | every suite intercepts all requests and fails off-origin | 0 external requests everywhere |
| Notification previews | reminder titles only, with the existing setting to suppress | unchanged behaviour, re-tested |
| Clipboard | no record is written to the clipboard implicitly | unchanged |
| Recent-apps preview / screenshots | `FLAG_SECURE`, opt-in, applied by `MainActivity`, reports whether it took | compiled only |
| WebView storage | per-app; `allowBackup="false"` keeps it out of system backups | manifest |
| Cleartext | `usesCleartextTraffic="false"`, network-security-config | manifest |
| Debug logging | no `console.log` of record data in shipped paths | oxlint + suites |
| File URIs | SAF grants only; no `file://` reads | unchanged from v1.7 |
| Auth bypass | lock = key state; planted flags ignored | `qa-biometric` §C |
| Key invalidation | surfaced as `invalidated`, never as an empty vault | code + `qa-key-management` |
| DB tampering | per-record GCM tags; modified record reported, not recreated | `qa-encryption` §A |
| Nonce reuse | 96-bit random, 5 000-seal uniqueness test | `qa-encryption` §A |
| Version downgrade | newer envelope/backup version refused | `qa-encryption`, `qa-backup` |

---

## 12. Defects found by the tests, and fixed

| # | Defect | Found by | Fix |
| --- | --- | --- | --- |
| 1 | Backup payload written as `{s,c,v}`, read back as `{source,category,value}` → restored records had no category or value | `qa-backup` | expand compact items on read; reject incomplete items; verify payload `h` |
| 2 | Rotation had no re-encryption pass; `finishRotation()` would orphan every record | `qa-key-management` | `resealForRotation()` + `rotateKey()` orchestration + UI control |
| 3 | Data key imported extractable (`exportKey('raw')` succeeded) | `qa-key-management` | non-extractable everywhere; raw bytes zeroed after use |
| 4 | Locked vault served a **plaintext** value planted in `localStorage` | `qa-biometric` | locked process refuses unsealed reads for owned keys |
| 5 | Passphrase installs quarantined their own database on every cold start (`corrupt` for sealed values) | `qa-encryption` | new `state: 'locked'`; no false quarantine |
| 6 | Locked boot read every collection, cached emptiness, and showed a wiped app | `qa-encryption` | boot stops at the lock screen; `resumeAfterUnlock()` |
| 7 | After unlocking from the lock screen, the session/collections were never loaded | `qa-encryption` | `resumeAfterUnlock()` in `lock.tsx` |
| 8 | Auto-lock listeners installed only on the boot path → no timers after a lock-screen unlock | `qa-biometric` | `installAutoLock()` in `resumeAfterUnlock()` |
| 9 | Documents ledger write while locked produced a false "storage failed" banner on every cold start | manual run + `qa-encryption` | write deferred, not reported as an error; documents init skips while locked |
| 10 | `onboarding.done` was sealed, then unreadable after key destruction → onboarding replay | `qa-data-deletion` | never sealed; rewritten as plaintext before keys are destroyed |
| 11 | Migration trusted its ledger over the disk, skipping a key whose plaintext had reappeared | `qa-security-migration` | ledger AND disk must both say "sealed" |
| 12 | Migration counted the intentionally-plaintext flag as "unencrypted records" forever | `qa-security-migration` | `intentionallyPlaintext` in the inventory; excluded from the count |

Two suite-level corrections were also needed (not product defects): `qa-sources`
expected four source groups where the screen has five since v1.7, and `qa-voice`
expected labels/classes that were renamed in v1.8/v1.9 and did not press send after
putting a transcript into the composer. Both now pass.

---

## 13. Test ledger — executed, in Chromium, against the real modules

| Suite | Result | Notes |
| --- | --- | --- |
| **qa-encryption** | **60 / 60** | primitives, sealing of both stores, lock, leak scan |
| **qa-key-management** | **36 / 36** | keyring, passphrase change, rotation, damaged keyring |
| **qa-biometric** | **34 / 34** | capability honesty, lock state, no bypass, timers, UI |
| **qa-backup** | **39 / 39** | refusals, header, chunking, tamper, cross-context decrypt |
| **qa-restore** | **46 / 46** | cross-device, merge, conflicts, rollback, killed-process journal |
| **qa-data-deletion** | **43 / 43** | per-category, full, key destruction, export, raw sweep |
| **qa-security-migration** | **34 / 34** | inventory, resume, bad record, quota, locked refusal |
| qa-ai-provider | 54 / 54 | |
| qa-answer-engine | 57 / 57 | |
| qa-ask | 69 / 69 | |
| qa-audio | 51 / 51 | |
| qa-background | 41 / 41 | |
| qa-calendar | 61 / 61 | re-run after a stale-HMR failure (see §15) |
| qa-contacts | 52 / 52 | |
| qa-documents | 82 / 82 | |
| qa-functional | 18 / 18 | |
| qa-home | 46 / 46 | |
| qa-integration | 82 / 82 | |
| qa-intelligence | 97 / 97 | |
| qa-memories | 91 / 91 | |
| qa-native | 40 / 40 | |
| qa-refine | 68 / 68 | |
| qa-release | 65 / 65 | assertion updated for v2.0 (see §12) |
| qa-reminders | 112 / 112 | |
| qa-sources | 108 / 108 | group assertion updated (see §12) |
| qa-tasks | 64 / 64 | |
| qa-timeline | 77 / 77 | |
| qa-voice | 82 / 82 | stale labels fixed (see §12) |
| qa-empty, qa-flow (+ 4 screenshot tours) | no assertions | 0 console errors |

**Totals: 28 assertion suites, 1,709 passing checks, 0 failures, 0 console errors,
0 external requests.** Every suite was executed in this session; nothing in this
table is "assumed".

---

## 14. Build and packaging (executed)

| Gate | Result |
| --- | --- |
| `tsc -p tsconfig.app.json --noEmit` | clean |
| `npx oxlint` | **0 errors**, 106 warnings, 249 files (warnings pre-existing style/`exhaustive-deps` notes) |
| `npx vite build` | clean; 3 inherited `INEFFECTIVE_DYNAMIC_IMPORT` warnings (`audio/repo.ts`, `reminders/scheduler.ts`, `security/migrate.ts`) + a chunk-size note |
| Main JS bundle | `index-BMPY4wAR.js` **876,550 B** |
| CSS bundle | `index-DGItSaG4.css` **139,324 B** |
| Security screen chunk | `Security-BaDhSQJk.js` 29,297 B |
| `npx cap sync android` | completed (web assets copied, 1 plugin) |
| `./gradlew :app:assembleDebug` | **BUILD SUCCESSFUL** |
| Native contract (`scripts/verify-native-contract.mjs`) | holds: **72** TS calls, **73** Kotlin `@PluginMethod`s, 7 permission aliases (2 used), 9 manifest permissions, 20 TS modules, 1 plugin |
| Debug APK | `android/app/build/outputs/apk/debug/app-debug.apk` — **96,422,689 B**, **620 entries** |
| APK SHA-256 | `f548091410ef84d94ba87cd90bc911a40c8ef66c2d8c234564aef5450b5e97ed` |

---

## 15. What is compiled only, and two environment traps worth recording

**Compiled only, never executed on hardware** (no device, no emulator):

* Android Keystore key generation, wrapping, unwrapping, alias deletion;
* `BiometricPrompt`: cancel, failure, lockout, device-credential fallback;
* auth-bound key invalidation after a biometric enrolment change;
* `FLAG_SECURE` and the recents-preview block;
* Android system-backup exclusion (declared, not observed).

These rows are labelled `implemented — not verified on a device` everywhere they
appear, including §11 of this report. `docs/ANDROID-TESTING-CHECKLIST.md` now ends
with a 37-step v2.0 section written specifically to test them.

Two traps cost real time and are recorded so later phases do not repeat them:

1. **Stale Vite HMR module identity.** After many source edits, Vite serves
   invalidated modules with `?t=` timestamps, so a suite that imports
   `/src/services/x/repo.ts` while the app imports `./repo` gets a **second module
   instance**. `qa-calendar` failed this way (events written to one instance,
   proposals read from another) and passed immediately after a dev-server restart.
   Fix for suites: read the app's own instances — `window.__lmruSecurity` is
   exposed in dev for exactly this — and restart the dev server before a full run.
2. **The dev server watching `android/`.** `cap sync` copies `dist/` into
   `android/app/src/main/assets/public` and Gradle writes into `android/app/build`;
   both are inside the watched tree, which put the dev server into a reload loop
   mid-test. Fixed in `vite.config.ts` (`server.watch.ignored`) — a real
   improvement for every future run. Separately, the Gradle daemon holding ~820 MB
   made page loads 10–20 s until it was stopped (`./gradlew --stop`).

---

## 16. Remaining risks, and what should happen next

1. **The entire Android key story is unexecuted.** This is the largest risk in the
   phase: the browser path is tested, the Keystore path is reviewed code. It must be
   run on a device (§15 list) before any release claim.
2. **No independent security review.** The design is documented
   (`docs/SECURITY-ARCHITECTURE.md`) so that it can be reviewed; it has not been.
3. **A passphrase vault is only as strong as the passphrase**, and there is no
   recovery. This is deliberate, is stated at creation, and should also be in the
   store listing.
4. **PBKDF2, not Argon2id.** A memory-hard KDF would need a dependency in the key
   path; a hand-written one would be worse than a well-configured PBKDF2-HMAC-SHA256
   at 600 000 iterations. If a vetted dependency is ever allowed, this is the single
   highest-value upgrade.
5. **Sealing depends on the repository layer.** A future code path that writes to
   IndexedDB or `localStorage` directly would bypass it. The suites read raw cursors
   to catch this, and any new store must be added to `SEALED_STORES`.
6. **Same-origin XSS while unlocked** can use the key (not read it). This is stated
   on the screen and in the docs.
7. **No protection against a rooted device, an OS compromise, or an unlocked phone
   in someone's hand.** Not promised anywhere.
8. **Multi-user accounts remain single-profile.** Accounts are local labels; the
   vault is per installation. Adding real user separation would need a per-user key
   schedule and is out of scope for v2.0.
9. **Next phase candidates**: device run of §15, notification-preview control, a
   "change passphrase" UI (the service exists and is tested; only the screen is
   missing), and an integrity self-check surfaced on the Security screen.

---

## Appendix — files added or materially changed in this phase

**New**: `src/services/security/{crypto,keyring,vault,migrate,usage,backup,restore,deletion,applock,index}.ts`,
`src/services/native/vault.ts`, `src/screens/Security.tsx`, `src/components/lock.tsx`,
`android/.../bridges/VaultKeyBridge.kt`, `qa-{encryption,key-management,biometric,backup,restore,data-deletion,security-migration}.mjs`,
`docs/{SECURITY-ARCHITECTURE,ENCRYPTION-AND-KEY-MANAGEMENT,BACKUP-AND-RESTORE,DATA-DELETION,IMPLEMENTATION-REPORT-SECURITY}.md`.

**Changed**: `src/services/local/storage.ts` (sealing, locked reads/writes, never-seal
list, diagnostics), `src/services/documents/idb.ts` (row/blob sealing),
`src/services/documents/repo.ts` (locked guard), `src/store/AppContext.tsx`
(vault-first boot, `resumeAfterUnlock`, auto-lock), `src/App.tsx` (route, lock
overlay), `src/screens/Settings.tsx` (Security & privacy row), `src/services/index.ts`
(deletion/restore hooks, dev QA handle), `android/.../LmruNativePlugin.kt` (+8
methods), `android/.../MainActivity.java` (FLAG_SECURE), `android/variables.gradle` +
`android/app/build.gradle` (`androidx.biometric:1.1.0`), manifest (backup/cleartext),
`vite.config.ts` (watcher), `README.md`, `CHANGELOG.md`,
`docs/{PRIVACY-AND-DATA-FLOW,RELEASE-READINESS,ANDROID-TESTING-CHECKLIST}.md`,
`src/index.css` (`sec-*`, `lock-*`, `sec-rotate`).
