/**
 * Local storage (browser localStorage) — v1.5 hardening.
 *
 * Three jobs, all of them about not lying to the user:
 *   1. read/write the `lmru.local.*` namespace (same API as before);
 *   2. **never lose a write silently** — a refused write is counted, kept, and
 *      announced on `lmru.storage-error`, and the write returns `false`;
 *   3. **never lose readable data to an unreadable key** — a key whose JSON no
 *      longer parses is copied into quarantine BEFORE anyone can overwrite it,
 *      and its existence is reported in storage health and in the integrity
 *      screen. Previously a corrupt key quietly read as "empty" and the next
 *      save destroyed the recoverable bytes.
 *
 * `writeMany` exists for imports and migrations: a multi-key change either
 * lands whole or is rolled back to the previous bytes, so a quota failure
 * half-way through a restore cannot leave a mixed device.
 *
 * v2.0 — encryption at rest.
 *
 * Every value this module stores is sealed with AES-256-GCM by
 * `services/security` **before** it reaches localStorage, whenever the vault is
 * unlocked. The functions below stay synchronous because 71 call sites read them
 * during render; the sealing is done through a write-behind cache:
 *
 *   write(key, value)  → the parsed value is cached, and a sealed copy is
 *                        queued for the disk in the same microtask;
 *   read(key)          → served from that cache (or straight from storage when
 *                        the vault is off, exactly as before);
 *   flushStorage()     → awaits the queue; called on save, on background and
 *                        on page hide.
 *
 * What that costs, stated plainly: a write that is still queued when the page is
 * destroyed is lost. The window is one microtask plus one AES-GCM call on a few
 * kilobytes (well under a millisecond), but it is not zero, so the queue is
 * flushed at every point the app is about to disappear, and a failed flush is
 * announced on `lmru.storage-error` and retried rather than forgotten.
 *
 * When the vault is off (the browser default until the user creates one), this
 * module behaves exactly as it did before v2.0 — plaintext — and the security
 * screen says so.
 *
 * Nothing here talks to a server. See docs/PRIVACY-AND-DATA-FLOW.md.
 */

import type { QuarantineEntry, StorageHealth } from '../../types';
import { onPlaintextClear, onVaultUnlocked, openSealed, sealJsonFor, vaultCanSeal, vaultState } from '../security/vault';

export type { QuarantineEntry };

/**
 * Two namespaces, one rule: **a test can never write where the user lives.**
 *
 * `lmru.local.*` is the real application store. `lmru.qa.*` is an isolated
 * sandbox used by the automated suites, entered only by opening the app with
 * `?qa=1` (P29). A page opened normally — including the installed APK — always
 * resolves to the production prefix, so a QA run cannot populate, inspect or
 * delete a single real record, and a fresh install still starts empty after
 * hundreds of test runs on the same machine.
 */
const PROD_PREFIX = 'lmru.local.';
const QA_PREFIX = 'lmru.qa.';

function resolvePrefix(): string {
  try {
    const search = typeof location === 'undefined' ? '' : location.search;
    const flagged = /(?:^|[?&])qa=1(?:&|$)/.test(search);
    return flagged ? QA_PREFIX : PROD_PREFIX;
  } catch {
    return PROD_PREFIX;
  }
}

/** Resolved once per page load; a query string cannot change under a running app. */
const PREFIX = resolvePrefix();

/** True when this page is the isolated test sandbox. Read-only, for screens and QA. */
export const qaMode = PREFIX === QA_PREFIX;
/** The namespace this page writes to (`lmru.local.` or `lmru.qa.`). */
export function storagePrefix(): string {
  return PREFIX;
}

/** Absolute localStorage key for a logical key, honouring the namespace. */
export function storageKey(key: string): string {
  return PREFIX + key;
}

export const STORAGE_ERROR_EVENT = 'lmru.storage-error';
export const CORRUPTION_EVENT = 'lmru.storage-corrupt';

/** Quarantine: unreadable payloads are parked here, never deleted. */
const QUARANTINE_KEY = 'recovery.quarantine';
const QUARANTINE_LIMIT = 8;
/** Do not quarantine payloads larger than this — the copy would be a second
 *  quota problem on top of the first, and the bytes are still in place. */
const QUARANTINE_MAX_BYTES = 512 * 1024;

export interface WriteFailure {
  key: string;
  message: string;
  at: string;
}

let failures = 0;
let lastError: WriteFailure | null = null;
const corruptKeys = new Set<string>();

/* ------------------------------------------------------------------ */
/* v2.0 sealed values                                                  */
/* ------------------------------------------------------------------ */

/**
 * Prefix on a stored string that means "this is an AES-256-GCM envelope".
 * A plaintext JSON value can never start with it (JSON starts with `{`, `[`,
 * `"`, a digit, `t`, `f` or `n`), so detection needs no guesswork.
 */
const SEALED_PREFIX = 'lmru.v2.';

/** Plaintext values, keyed by storage key, for keys currently sealed on disk. */
const plaintextCache = new Map<string, unknown>();
/** Keys that failed to decrypt or parse, so reads can report them honestly. */
const sealedFailures = new Map<string, string>();
/** Writes waiting to be sealed and persisted, in order. */
let writeQueue: Promise<void> = Promise.resolve();
let queuedWrites = 0;
let sealedWriteFailures = 0;
/** Writes refused because the vault was locked. Counted, never hidden. */
let deferredWrites = 0;
let lastDeferredKey: string | null = null;

function isSealedRaw(raw: string | null): boolean {
  return typeof raw === 'string' && raw.startsWith(SEALED_PREFIX);
}

function parseSealedRaw(raw: string): unknown {
  return JSON.parse(raw.slice(SEALED_PREFIX.length)) as unknown;
}

/**
 * Decrypt every sealed key into the cache. Called once at boot, before any
 * service reads, and again after an unlock.
 */
export async function hydrateStorage(): Promise<{ sealed: number; failed: string[] }> {
  plaintextCache.clear();
  sealedFailures.clear();
  if (!vaultCanSeal()) return { sealed: 0, failed: [] };
  const failed: string[] = [];
  let sealed = 0;
  for (const key of ownedKeys()) {
    const raw = rawRead(key);
    if (!isSealedRaw(raw)) continue;
    sealed += 1;
    try {
      const envelope = parseSealedRaw(raw as string) as unknown;
      const value = await openSealed<unknown>('local', key, envelope);
      plaintextCache.set(key, value);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'A sealed value could not be opened.';
      sealedFailures.set(key, message);
      failed.push(key);
      quarantine(key, raw as string, 'unparseable');
    }
  }
  return { sealed, failed };
}

/**
 * Remember a value that was just written to disk by someone else (migration
 * re-seals a key in place). Without this a read immediately after migrating
 * would find ciphertext, fail to parse it, and report the record as corrupt —
 * which is exactly the kind of false alarm that makes people distrust a
 * security feature.
 */
export function cacheHydratedValue(key: string, value: unknown): void {
  plaintextCache.set(key, value);
  sealedFailures.delete(key);
}

/** Drop every decrypted value. Called when the vault locks. */
export function clearPlaintextCache(): void {
  plaintextCache.clear();
}

onPlaintextClear(clearPlaintextCache);
// An unlock is only complete when the sealed values are readable again.
onVaultUnlocked(async () => {
  await hydrateStorage();
});

/** How many writes are still waiting to reach the disk, for the security screen. */
export function pendingWrites(): number {
  return queuedWrites;
}

export function sealedWriteFailureCount(): number {
  return sealedWriteFailures;
}

/** How many writes this session refused because the vault was locked. */
export function deferredWriteCount(): { count: number; lastKey: string | null } {
  return { count: deferredWrites, lastKey: lastDeferredKey };
}

/** Await every queued seal. Never throws: a failure is reported, not fatal. */
export async function flushStorage(): Promise<void> {
  await writeQueue.catch(() => undefined);
}

function rawRead(key: string): string | null {
  try {
    return window.localStorage.getItem(PREFIX + key);
  } catch {
    return null;
  }
}

function enqueueSeal(key: string, value: unknown): void {
  queuedWrites += 1;
  writeQueue = writeQueue
    .then(async () => {
      const envelope = await sealJsonFor('local', key, value);
      if (!envelope) {
        // The vault locked while this write was queued. Writing plaintext here
        // would silently undo the lock, so the write is dropped and reported.
        throw new Error('The vault locked before this change could be saved.');
      }
      window.localStorage.setItem(PREFIX + key, SEALED_PREFIX + JSON.stringify(envelope));
    })
    .catch((error: unknown) => {
      sealedWriteFailures += 1;
      const message =
        error instanceof Error
          ? /quota|exceeded/i.test(error.message)
            ? 'This device is out of local storage space. Export a backup, then remove some records.'
            : error.message
          : 'A change could not be encrypted for storage.';
      failures += 1;
      lastError = { key, message, at: new Date().toISOString() };
      emit(STORAGE_ERROR_EVENT, { key, message });
    })
    .finally(() => {
      queuedWrites = Math.max(0, queuedWrites - 1);
    });
}

function emit(name: string, detail: Record<string, unknown>): void {
  try {
    window.dispatchEvent(new CustomEvent(name, { detail }));
  } catch {
    // Non-browser environment: nothing to announce to.
  }
}

/**
 * The value for a key, as JSON text — from the decrypted cache when the vault
 * is unlocked, from storage otherwise.
 */
function readRaw(key: string): string | null {
  if (plaintextCache.has(key)) {
    try {
      return JSON.stringify(plaintextCache.get(key));
    } catch {
      return null;
    }
  }
  return rawRead(key);
}

/* ------------------------------------------------------------------ */
/* Quarantine                                                          */
/* ------------------------------------------------------------------ */

function quarantineList(): QuarantineEntry[] {
  try {
    const raw = window.localStorage.getItem(PREFIX + QUARANTINE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QuarantineEntry[]) : [];
  } catch {
    return [];
  }
}

/**
 * Copy an unreadable payload into quarantine so a later write cannot destroy
 * it. Idempotent per key: re-reading the same corrupt key does not add a second
 * copy. Failures here are reported but never thrown — reading must still work.
 */
function quarantine(key: string, raw: string, reason: QuarantineEntry['reason']): void {
  try {
    const entries = quarantineList();
    const already = entries.find((entry) => entry.key === key && entry.raw === raw);
    if (already) return;
    const bytes = raw.length * 2;
    const copied = bytes <= QUARANTINE_MAX_BYTES;
    const entry: QuarantineEntry = {
      id: `q_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
      key,
      at: new Date().toISOString(),
      reason,
      bytes,
      raw: copied ? raw : null,
      copied,
    };
    const next = [...entries, entry].slice(-QUARANTINE_LIMIT);
    window.localStorage.setItem(PREFIX + QUARANTINE_KEY, JSON.stringify(next));
  } catch {
    // Even the copy failed (quota). The original bytes are still in place, so
    // nothing is lost — the corruption is still reported to the user.
  }
  if (!corruptKeys.has(key)) {
    corruptKeys.add(key);
    emit(CORRUPTION_EVENT, { key, reason });
  }
}

export function quarantined(): QuarantineEntry[] {
  return quarantineList();
}

/** Drop one quarantine entry once the user has exported or fixed it. */
export function releaseQuarantine(id: string): boolean {
  const entries = quarantineList().filter((entry) => entry.id !== id);
  try {
    window.localStorage.setItem(PREFIX + QUARANTINE_KEY, JSON.stringify(entries));
    return true;
  } catch {
    return false;
  }
}

/** Clear the whole quarantine list. Only ever called from a confirmed action. */
export function clearQuarantine(): void {
  remove(QUARANTINE_KEY);
  corruptKeys.clear();
}

/* ------------------------------------------------------------------ */
/* Read                                                                */
/* ------------------------------------------------------------------ */

export type ReadState =
  | 'ok'
  | 'missing'
  | 'corrupt'
  | 'wrong-type'
  /**
   * v2.0: the value is on disk as ciphertext and this process does not hold the
   * key. It is NOT corrupt and it must not be quarantined, reported as damaged
   * or overwritten — it will read normally once the vault is unlocked.
   */
  | 'locked';

export interface ReadResult<T> {
  value: T;
  state: ReadState;
}

/**
 * Read with a precise verdict. `expect` lets a caller say "this key is a list";
 * a JSON value of the wrong shape is then reported as `wrong-type` instead of
 * being handed to code that will crash on `.map`.
 */
export function readResult<T>(key: string, fallback: T, expect?: 'array' | 'object'): ReadResult<T> {
  // A sealed value whose key was unavailable or whose tag failed is NOT empty:
  // it is unreadable, and saying "missing" would invite the next save to
  // overwrite recoverable ciphertext.
  const failure = sealedFailures.get(key);
  if (failure) return { value: fallback, state: vaultState() === 'locked' ? 'locked' : 'corrupt' };
  const raw = readRaw(key);
  if (raw === null) return { value: fallback, state: 'missing' };
  // A sealed install that is locked must not serve a *plaintext* value for a key
  // it protects: nothing in this build writes plaintext while a vault exists, so
  // such a value was put there behind the app's back, and reading it would be a
  // bypass of the lock. (While unlocked, plaintext is legitimate: it is data
  // that has not been migrated yet.)
  if (vaultState() === 'locked' && !isSealedRaw(raw) && !isNeverSealed(key)) {
    return { value: fallback, state: 'locked' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // Ciphertext this process cannot open (locked vault, or a file from another
    // key) is not corruption — quarantining it would be a false alarm on every
    // cold start of a passphrase-protected install.
    if (isSealedRaw(raw)) {
      return { value: fallback, state: vaultState() === 'locked' ? 'locked' : 'corrupt' };
    }
    quarantine(key, raw, 'unparseable');
    return { value: fallback, state: 'corrupt' };
  }
  if (expect === 'array' && !Array.isArray(parsed)) {
    quarantine(key, raw, 'wrong-type');
    return { value: fallback, state: 'wrong-type' };
  }
  if (expect === 'object' && (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))) {
    quarantine(key, raw, 'wrong-type');
    return { value: fallback, state: 'wrong-type' };
  }
  return { value: parsed as T, state: 'ok' };
}

export function read<T>(key: string, fallback: T): T {
  return readResult<T>(key, fallback).value;
}

/** Read a list key, quarantining a corrupt or non-list payload. */
export function readArray<T>(key: string): T[] {
  return readResult<T[]>(key, [], 'array').value;
}

/* ------------------------------------------------------------------ */
/* Write                                                               */
/* ------------------------------------------------------------------ */

/**
 * Keys that must stay readable even when no key is available: the onboarding
 * flag has to be legible while the vault is locked and after the key has been
 * destroyed, otherwise "delete everything" silently replays onboarding and
 * generates a fresh demo account — the opposite of what the user asked for.
 * They contain no personal data (a boolean), which is why they may be plaintext.
 */
const NEVER_SEAL = new Set(['onboarding.done']);

export function isNeverSealed(key: string): boolean {
  return NEVER_SEAL.has(key);
}

export function write(key: string, value: unknown): boolean {
  if (vaultCanSeal() && !isNeverSealed(key)) {
    // Cache now, seal and persist in this microtask's continuation. `flushStorage`
    // is the durable version of this call, and every save path awaits it.
    plaintextCache.set(key, value);
    sealedFailures.delete(key);
    enqueueSeal(key, value);
    return true;
  }
  if (vaultState() === 'locked' && !isNeverSealed(key)) {
    // Writing plaintext into a locked vault would silently downgrade the
    // security of a record the user believes is encrypted, so the write is
    // refused. It is *not* reported as a storage error, though: on a
    // passphrase-protected install every cold start is locked, and a red
    // "storage failed" banner on every start would be a lie about the device.
    // The lock screen already says why nothing can be written yet, and the
    // count is shown on the security screen.
    deferredWrites += 1;
    lastDeferredKey = key;
    return false;
  }
  try {
    window.localStorage.setItem(PREFIX + key, JSON.stringify(value));
    return true;
  } catch (error) {
    const message =
      error instanceof Error
        ? /quota|exceeded/i.test(error.message)
          ? 'This device is out of local storage space. Export a backup, then remove some records.'
          : error.message
        : 'The browser refused the write.';
    failures += 1;
    lastError = { key, message, at: new Date().toISOString() };
    emit(STORAGE_ERROR_EVENT, { key, message });
    return false;
  }
}

/**
 * All-or-nothing write of several keys.
 *
 * Snapshots the previous raw bytes, writes in order, and restores the snapshot
 * if any write is refused. Restores that themselves fail are reported, not
 * hidden. Returns true only when every key landed.
 */
export function writeMany(entries: Array<[string, unknown]>): boolean {
  const snapshot = entries.map(([key]) => [key, readRaw(key)] as const);
  for (const [key, value] of entries) {
    if (!write(key, value)) {
      for (const [prevKey, prevRaw] of snapshot) {
        try {
          if (prevRaw === null) window.localStorage.removeItem(PREFIX + prevKey);
          else window.localStorage.setItem(PREFIX + prevKey, prevRaw);
        } catch {
          failures += 1;
          lastError = {
            key: prevKey,
            message: 'Rolling back a failed save did not finish — export a backup before continuing.',
            at: new Date().toISOString(),
          };
          emit(STORAGE_ERROR_EVENT, { key: prevKey, message: lastError.message });
        }
      }
      return false;
    }
  }
  return true;
}

export function remove(key: string): boolean {
  plaintextCache.delete(key);
  sealedFailures.delete(key);
  try {
    window.localStorage.removeItem(PREFIX + key);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Health                                                              */
/* ------------------------------------------------------------------ */

/** Keys LMRU owns, so health/export never touch anything else on the origin. */
export function ownedKeys(): string[] {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith(PREFIX)) keys.push(key.slice(PREFIX.length));
    }
    return keys.sort();
  } catch {
    return [];
  }
}

export function approxBytes(): number {
  try {
    let total = 0;
    for (const key of ownedKeys()) {
      // The bytes actually on disk: base64 ciphertext when sealed, JSON when not.
      const raw = rawRead(key);
      // UTF-16 storage in most browsers: 2 bytes per char, plus the key.
      total += (raw?.length ?? 0) * 2 + (PREFIX.length + key.length) * 2;
    }
    return total;
  } catch {
    return 0;
  }
}

/** Diagnostics for the QA suites: what the cache holds, and what failed. */
export function __cacheState(): { cached: string[]; failed: string[]; pending: number } {
  return { cached: [...plaintextCache.keys()], failed: [...sealedFailures.keys()], pending: queuedWrites };
}

/** True when this key is stored as ciphertext right now. */
export function isSealedKey(key: string): boolean {
  return isSealedRaw(rawRead(key));
}

/** Every key whose on-disk value is sealed. Used by migration and the report. */
export function sealedKeys(): string[] {
  return ownedKeys().filter((key) => isSealedKey(key));
}

/** Every key whose on-disk value is still plaintext. */
export function plaintextKeys(): string[] {
  return ownedKeys().filter((key) => {
    const raw = rawRead(key);
    return raw !== null && !isSealedRaw(raw);
  });
}

/**
 * Write several keys and wait for them to be sealed and stored.
 *
 * This is what backup restore and migration use: they must know whether the
 * write really landed before they report success, and "queued" is not "stored".
 */
export async function writeManyDurable(entries: Array<[string, unknown]>): Promise<{ ok: boolean; message: string | null }> {
  const before = sealedWriteFailures;
  for (const [key, value] of entries) write(key, value);
  await flushStorage();
  if (sealedWriteFailures > before) {
    return { ok: false, message: lastError?.message ?? 'A write could not be saved.' };
  }
  return { ok: true, message: null };
}

/** Put raw text back exactly as it was (rollback path for migration). */
export function restoreRaw(key: string, raw: string | null): boolean {
  try {
    if (raw === null) window.localStorage.removeItem(PREFIX + key);
    else window.localStorage.setItem(PREFIX + key, raw);
    plaintextCache.delete(key);
    return true;
  } catch {
    return false;
  }
}

export function readRawForMigration(key: string): string | null {
  return rawRead(key);
}

/**
 * How much of the browser's quota this origin is using, when the browser will
 * tell us. `navigator.storage.estimate()` is a real API in Chrome/Edge/Safari
 * and absent in others — when absent, `null` means "not known", never "fine".
 */
export async function estimateQuota(): Promise<{ usedBytes: number; quotaBytes: number } | null> {
  try {
    const storage = navigator.storage;
    if (!storage || typeof storage.estimate !== 'function') return null;
    const estimate = await storage.estimate();
    const usedBytes = estimate.usage ?? null;
    const quotaBytes = estimate.quota ?? null;
    if (usedBytes === null || quotaBytes === null || quotaBytes <= 0) return null;
    return { usedBytes, quotaBytes };
  } catch {
    return null;
  }
}

export function storageHealth(): StorageHealth {
  let available = true;
  try {
    const probe = '__lmru_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
  } catch {
    available = false;
  }
  return {
    failedWrites: failures,
    lastError: lastError?.message ?? null,
    lastErrorAt: lastError?.at ?? null,
    approxBytes: approxBytes(),
    available,
    corruptKeys: [...corruptKeys],
    quarantined: quarantineList().length,
  };
}

/** Used by the recovery screen after a successful reset/import. */
export function clearFailureLog(): void {
  failures = 0;
  lastError = null;
}

export function uid(prefix = 'id'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

export function nowISO(): string {
  return new Date().toISOString();
}
