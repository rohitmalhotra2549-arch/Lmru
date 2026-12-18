# Encryption and key management — Let Me Remind You (v2.0)

Everything in this file is what the code does, with the constants it uses. If a
number appears here it can be found in the source by name.

---

## 1. Primitives (`src/services/security/crypto.ts`)

| Parameter | Value | Where |
| --- | --- | --- |
| Algorithm | AES-256-GCM | `crypto.ts`, `ALG = 'AES-GCM'` |
| Key size | 32 bytes (256 bits) | `KEY_BYTES` |
| Nonce | 96 bits (12 bytes), **random per seal**, never reused | `IV_BYTES`, `randomBytes` |
| Tag | 128 bits (16 bytes), appended to ciphertext | `TAG_BITS = 128` |
| Envelope | `{ v: 1, alg: 'A256GCM', kid, iv, ct }`, base64 fields | `SealedEnvelope` |
| AAD | `local:<key>` / `idb:<store>:<id>` / `backup:<headerHash>|<chunk>` / `wrap:<kid>` | `aadFor()` |
| Stored form | `lmru.v2.` + JSON of the envelope (localStorage) or `{ id, __sealed }` (IndexedDB) | `storage.ts`, `idb.ts` |

AAD is what stops a ciphertext being moved from one record to another: the same
bytes moved to a different key id fail their tag and are reported, not decrypted.

Version handling: an envelope with `v > 1` is rejected as `bad-envelope` rather
than guessed at, so a future format can be introduced without a silent
misinterpretation by an old build.

### Why not Argon2id

The requirement allows Argon2id **or** a well-configured PBKDF2. Argon2id would
mean adding a dependency to the key-derivation path, and this project's v2.0 rules
do not add npm dependencies. A hand-written Argon2id would be a security
regression dressed as a feature. The chosen parameters — PBKDF2-SHA256, 600 000
iterations, random 16-byte salt per vault and per backup — are the OWASP
recommendation for PBKDF2-HMAC-SHA256 at the time of writing.

---

## 2. The two keys

```
 passphrase ──PBKDF2-SHA256(600k, salt)──▶ KEK  ──AES-GCM wrap──▶ sealed DDK (on disk)
                                                                        │
 Android Keystore (alias lmru.vault.kek.v1) ────AES-GCM wrap───────────▶┤
                                                                        ▼
                                              DDK (32 bytes) ── used to seal every record
```

* **KEK** — the key that wraps the data key. In the browser it is derived from the
  passphrase and exists only for the duration of an unlock. On Android it is an
  AES-256 key inside the Keystore, generated with
  `setUserAuthenticationRequired(true)` for the auth-bound alias, zero validity
  duration, and `setInvalidatedByBiometricEnrollment(true)`.
* **DDK** — the data encryption key, 32 random bytes from `crypto.getRandomValues`.
  It never leaves the crypto engine: `activeKey()` hands out a `CryptoKey`
  imported with `extractable: false`. The raw bytes are kept in `rawCache` only
  while an operation that must re-wrap them is running (rotation, passphrase
  change) and are zeroed afterwards.

Aliases on Android (`bridges/VaultKeyBridge.kt`):

| Alias | Purpose | Authentication |
| --- | --- | --- |
| `lmru.vault.kek.v1` | silent unlock of a vault without app lock | none (`setUserAuthenticationRequired(false)`) |
| `lmru.vault.kek.auth.v1` | unlock behind the app lock | `setUserAuthenticationRequired(true)`, `setUserAuthenticationParameters(0, AUTH_BIOMETRIC_STRONG \| DEVICE_CREDENTIAL)` |

A device-protected key is kept separate from backup material: backups never
contain a wrapped key, and `allowBackup="false"` keeps the Keystore-protected
files out of Android's own backup.

---

## 3. Key ids, versions and rotation

Every envelope names the key that sealed it (`kid`, e.g. `k_2026-12-13_qQky8jUM`).
The keyring record holds the active key plus up to three retired generations, so a
record sealed before a rotation stays readable.

Rotation is a three-step operation, in this order, and the order is the whole
point:

1. `startRotation()` — generate a new DDK, wrap it, make it active, keep the old
   one wrapped. Existing records still name the old key and still open.
2. `resealForRotation()` — walk every sealed record, decrypt it with whichever key
   it names, seal it with the active key, **decrypt the new envelope and compare**
   with the value, and only then store it. A record that fails keeps its old
   ciphertext and is reported.
3. `finishRotation()` — only if step 2 reported zero failures: drop the retired
   keys from the keyring and from memory, increment `rotations`.

If step 2 fails, the old key is still in the keyring, so nothing becomes
unreadable and the user can retry. `rotateKey()` in `vault.ts` is the
orchestration, and the Security screen exposes it as
*Rotate encryption key* — only while unlocked.

---

## 4. Missing, invalidated and changed keys

| Situation | What happens |
| --- | --- |
| Keystore key invalidated (biometric enrolment changed) | `bootVault()` reports `invalidated`; the Security screen shows it with the recovery instruction; the app does not create a new vault and does not show an empty one |
| Alias deleted by the OS or the user | `keyringState()` → `needs-key`; same handling |
| Damaged keyring record | Reported as `locked`/`needs-key` with the problem text; the record is **not** replaced with a new key (a new key would make every existing record unreadable while looking like "your data vanished") |
| Wrong passphrase | The AES-GCM tag on the wrapped DDK fails → `That passphrase did not open the vault.` No comparison against a stored hash exists to bypass |
| Envelope names an unknown `kid` | `This record was encrypted with a key that is no longer on this device.` — a typed `missing-key` error, never an empty result |
| Rotated away and finished | Every record should have been re-sealed; a straggler fails with the same `missing-key` message rather than reading as empty |

---

## 5. Browser vs Android

| | Browser (PWA / dev server) | Android shell |
| --- | --- | --- |
| Key protection | passphrase → PBKDF2 → KEK in JS memory | AES-256 key in the Android Keystore |
| Hardware backing | none, and the app says so | reported from `KeyInfo.isInsideSecureHardware`, never assumed |
| Unlock | passphrase | `BiometricPrompt` in front of the auth-bound key, or device credential |
| Silent unlock | no (the passphrase is not stored anywhere) | yes, with the non-auth-bound alias when app lock is off |
| Enrolment change | n/a | invalidates the key; surfaced, not hidden |

The Security screen prints the two rows separately. In a browser it reads *"No. A
browser has no hardware key store, and LMRU will not pretend otherwise."*

---

## 6. What the QA proves

`qa-key-management.mjs` (36 checks) — a passphrase vault, a non-extractable key,
the stored keyring holding only a wrapped key, a passphrase change that re-wraps
without touching ciphertext, an old passphrase that no longer unlocks, a rotation
that re-seals every record and drops the old key, an unknown `kid` refused, a
damaged keyring not replaced, and a sweep of every stored value for the passphrase
or raw key bytes.

`qa-encryption.mjs` (60 checks) — the primitives (tag failures, AAD binding,
5 000 distinct nonces, envelope versioning), sealing of `localStorage` and
IndexedDB, and locked/unlocked behaviour.

Not run on hardware: Keystore generation, wrapping, biometric gating,
invalidation. There is no device or emulator in this environment, so those are
marked *compiled only* everywhere they appear.
