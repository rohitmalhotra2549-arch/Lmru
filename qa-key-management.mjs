/**
 * QA — v2.0 key management.
 *
 * Everything here runs against the real keyring in a real browser. The rule the
 * suite enforces is simple: a key may only exist inside the crypto engine, and
 * the only thing on disk may be a *wrapped* copy that is useless without the
 * passphrase or the device keystore.
 *
 *   A. passphrase vault: key id shape, non-extractable key, wrapped key on disk,
 *      nothing readable in localStorage;
 *   B. change passphrase: wrong current passphrase refuses, right one re-wraps
 *      and the existing ciphertext still opens;
 *   C. rotation: a new data key, old records still readable, new writes use the
 *      new key, the rotation ledger tracks progress;
 *   D. failure paths: unknown key id, damaged keyring record, no keystore in a
 *      browser (refusal, not a fake success);
 *   E. no key material anywhere: passphrase not stored, raw key not exportable,
 *      no key bytes in any localStorage value, nothing logged.
 *
 * Android Keystore / BiometricPrompt rows are compile-only and are printed as
 * such; this file cannot and does not claim to have tested them.
 *
 * Run from the repo root with the dev server on 5173.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/key-management';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:5173';

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();

const errors = [];
const external = [];
await page.route('**', async (route) => {
  const url = route.request().url();
  if (!(url.startsWith(BASE) || url.startsWith('data:') || url.startsWith('blob:'))) external.push(url);
  await route.continue();
});
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  fs.writeFileSync('/tmp/qa-key-management.txt', results.join('\n'));
};
const wait = (ms = 400) => page.waitForTimeout(ms);

const PASS1 = 'aurora-vale-correct-horse';
const PASS2 = 'aurora-vale-second-lantern';

async function fresh() {
  await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.clear());
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.deleteDatabase('lmru-documents');
        request.onsuccess = request.onerror = request.onblocked = () => resolve(true);
      }),
  );
  await page.reload({ waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
  await page.reload({ waitUntil: 'networkidle' });
  await wait(500);
}

await fresh();

/* ------------------------------------------------------------------ */
/* 0. A browser has no keystore — and says so                          */
/* ------------------------------------------------------------------ */

// Checked before any vault exists, so "refused" cannot be confused with
// "refused because a vault is already there".
const noKeystore = await page.evaluate(async () => {
  const { security } = window.__lmruSecurity;
  const raw = await security.nativeCapability();
  const capability = raw?.data ?? raw;
  let create = null;
  try {
    await security.createVaultOnDevice(true);
    create = { ok: true };
  } catch (error) {
    create = { ok: false, message: String(error?.message ?? error).slice(0, 90) };
  }
  let biometricUnlock = null;
  try {
    biometricUnlock = await security.unlockVaultWithBiometric();
  } catch (error) {
    biometricUnlock = { ok: false, code: 'threw', message: String(error?.message ?? error).slice(0, 90) };
  }
  return { capability, create, biometricUnlock };
});
check('the browser reports no keystore instead of pretending', noKeystore.capability?.available === false, JSON.stringify(noKeystore.capability).slice(0, 90));
check('creating a device-bound vault without a keystore is refused', noKeystore.create?.ok === false && /key store|keystore|android/i.test(noKeystore.create?.message ?? ''), noKeystore.create?.message);
check('biometric unlock without a keystore returns an honest refusal', noKeystore.biometricUnlock?.ok === false, noKeystore.biometricUnlock?.code ?? '');
await fresh();

check(
  'the refusal names the real reason (Android app), not a vague failure',
  noKeystore.biometricUnlock?.ok === false && /android|key store|keystore/i.test(noKeystore.biometricUnlock?.message ?? ''),
  String(noKeystore.biometricUnlock?.message).slice(0, 70),
);

/* ------------------------------------------------------------------ */
/* A. Creating a passphrase vault                                      */
/* ------------------------------------------------------------------ */

const created = await page.evaluate(async (passphrase) => {
  const { security, storage } = window.__lmruSecurity;
  await security.createVaultWithPassphrase(passphrase);
  storage.write('memories', [
    {
      id: 'mem_km_1',
      title: 'Aurora Vale — greenhouse code',
      content: 'Aurora Vale wrote the greenhouse code on the back of a seed packet',
      type: 'note',
      category: 'personal',
      tags: [],
      source: 'manual',
      createdAt: '2026-02-01T00:00:00.000Z',
      updatedAt: '2026-02-01T00:00:00.000Z',
      isPinned: false,
      demo: false,
    },
  ]);
  await storage.flushStorage();

  const info = security.keyringInfo();
  const record = security.keyringRecord();
  const active = security.activeKey();

  // Can the raw key be exported out of the browser's crypto engine?
  let extractable = null;
  try {
    await crypto.subtle.exportKey('raw', active.key);
    extractable = true;
  } catch {
    extractable = false;
  }

  // The keyring record is a `meta` row in IndexedDB (meta is deliberately the
  // one unsealed store: it has to be readable before the key exists).
  const keyringRow = await window.__lmruSecurity.idb.getRawRow('meta', 'vault.keyring');
  const storedRecord = keyringRow?.value ?? null;
  const sealedKey = storedRecord?.active?.sealed ?? null;
  const rawEntries = Object.keys(window.localStorage)
    .map((key) => [key, window.localStorage.getItem(key) ?? ''])
    .filter(([key]) => key.startsWith('lmru.'));

  return {
    state: security.keyringState(),
    vault: security.vaultState(),
    kid: active.kid,
    info,
    recordKids: record ? [record.active.kid, ...record.retired.map((entry) => entry.kid)] : [],
    keyCount: record ? record.retired.length + 1 : 0,
    extractable,
    storedRecordMode: storedRecord?.mode ?? null,
    storedSealedPrefix: typeof sealedKey === 'string' ? sealedKey.slice(0, 3) : null,
    storedSealedLength: typeof sealedKey === 'string' ? sealedKey.length : 0,
    storedModeIsPassphrase: storedRecord?.mode === 'passphrase',
    // A wrapped key is expected; a *readable* key or the passphrase is not.
    rawContainsPassphrase: rawEntries.some(([, value]) => value.includes(passphrase)),
    rawContainsKeyMaterial: rawEntries.some(([, value]) => /"k"\s*:\s*"[A-Za-z0-9+/=]{20,}"/.test(value)),
  };
}, PASS1);

check('a passphrase vault reaches the unlocked state', created.state === 'unlocked' && created.vault === 'unlocked', `${created.state}/${created.vault}`);
check('the key id is a generated identifier, not a user string', /^k_[A-Za-z0-9_-]{8,}$/.test(created.kid), created.kid);
check('the data key is non-extractable (Web Crypto refuses to hand it out)', created.extractable === false);
check('the keyring record holds a wrapped key for the active id', created.recordKids.includes(created.kid), created.recordKids.join(','));
check('the keyring mode is passphrase, not keystore', created.info.mode === 'passphrase', created.info.mode);
check('the stored keyring record wraps the data key (nothing usable on its own)', created.storedModeIsPassphrase === true && created.storedSealedPrefix === 'p1.' && created.storedSealedLength > 40, `${created.storedSealedPrefix}… ${created.storedSealedLength} chars`);
check('the passphrase itself is nowhere in localStorage', created.rawContainsPassphrase === false);
check('no raw key material is stored in any localStorage value', created.rawContainsKeyMaterial === false);

/* ------------------------------------------------------------------ */
/* B. Changing the passphrase                                          */
/* ------------------------------------------------------------------ */

const wrongChange = await page.evaluate(async () => {
  const { security } = window.__lmruSecurity;
  try {
    await security.changePassphrase('not-the-current-passphrase', 'aurora-vale-third-key');
    return { threw: false };
  } catch (error) {
    return { threw: true, code: error?.code ?? null, message: String(error?.message ?? error) };
  }
});
check('changing the passphrase with the wrong current one is refused', wrongChange.threw === true, wrongChange.message?.slice(0, 60));

const stillReadable = await page.evaluate(() => window.__lmruSecurity.storage.readArray('memories').length);
check('a refused passphrase change leaves the vault working', stillReadable === 1, `${stillReadable} rows`);

const changed = await page.evaluate(async (passphrase) => {
  const { security } = window.__lmruSecurity;
  await security.changePassphrase('aurora-vale-correct-horse', passphrase);
  return { state: security.keyringState(), kid: security.activeKey().kid };
}, PASS2);
check('a passphrase change keeps the vault unlocked', changed.state === 'unlocked', changed.state);

// The real proof: reload, the OLD passphrase must fail and the NEW one must work.
await page.reload({ waitUntil: 'networkidle' });
await wait(1200);
const oldPassphrase = await page.evaluate(async () => {
  const { security } = window.__lmruSecurity;
  try {
    await security.unlockVaultWithPassphrase('aurora-vale-correct-horse');
    return { unlocked: true };
  } catch (error) {
    return { unlocked: false, message: String(error?.message ?? error).slice(0, 80) };
  }
});
check('after a passphrase change the old passphrase no longer unlocks', oldPassphrase.unlocked === false, oldPassphrase.message);
const newPassphrase = await page.evaluate(async (passphrase) => {
  const { security, storage } = window.__lmruSecurity;
  await security.unlockVaultWithPassphrase(passphrase);
  await storage.hydrateStorage();
  return { state: security.keyringState(), rows: storage.readArray('memories').length };
}, PASS2);
check('the new passphrase unlocks and the old ciphertext still opens', newPassphrase.state === 'unlocked' && newPassphrase.rows === 1, `${newPassphrase.rows} rows`);

/* ------------------------------------------------------------------ */
/* C. Rotating the data key                                            */
/* ------------------------------------------------------------------ */

const rotation = await page.evaluate(async () => {
  const { security, storage } = window.__lmruSecurity;
  const beforeKid = security.activeKey().kid;

  const report = await security.rotateKey();
  const afterKid = security.activeKey().kid;
  const info = security.keyringInfo();
  const record = security.keyringRecord();

  await storage.hydrateStorage();
  const rowsAfter = storage.readArray('memories').length;

  // Every envelope on disk must now name the new key.
  const envelopes = Object.keys(window.localStorage)
    .filter((key) => key.startsWith('lmru.'))
    .map((key) => [key, window.localStorage.getItem(key) ?? ''])
    .filter(([, value]) => value.startsWith('lmru.v2.'))
    .map(([key, value]) => ({ key, kid: JSON.parse(value.slice('lmru.v2.'.length)).kid }));

  // A record written after rotation must open, and must name the new key.
  storage.write('memories', [
    { id: 'mem_km_2', title: 'Aurora Vale — after rotation', content: 'written under the new key', type: 'note', category: 'personal', tags: [], source: 'manual', createdAt: '2026-02-02T00:00:00.000Z', updatedAt: '2026-02-02T00:00:00.000Z', isPinned: false, demo: false },
  ]);
  await storage.flushStorage();
  await storage.hydrateStorage();

  const rawMemories = window.localStorage.getItem('lmru.qa.memories') ?? '';
  const memoriesKid = rawMemories.startsWith('lmru.v2.') ? JSON.parse(rawMemories.slice(8)).kid : null;

  return {
    beforeKid,
    afterKid,
    report,
    rotations: info.rotations,
    retired: info.retired,
    keyCount: record ? record.retired.length + 1 : 0,
    rowsAfter,
    staleEnvelopes: envelopes.filter((entry) => entry.kid !== afterKid).map((entry) => entry.key),
    envelopeCount: envelopes.length,
    memoriesKid,
    rows: storage.readArray('memories').length,
  };
});

check('rotation generates a new data key generation', rotation.afterKid !== rotation.beforeKid, `${rotation.beforeKid} → ${rotation.afterKid}`);
check('rotation reports what it re-encrypted', rotation.report.ok === true && rotation.report.resealed >= 1, `${rotation.report.resealed} resealed, ${rotation.report.failed} failed`);
check('every stored record now names the new key id', rotation.envelopeCount > 0 && rotation.staleEnvelopes.length === 0, rotation.staleEnvelopes.join(',') || `${rotation.envelopeCount} envelopes`);
check('older keys are dropped once everything is re-encrypted', rotation.keyCount === 1 && rotation.retired === 0, `${rotation.keyCount} key(s), ${rotation.retired} retired`);
check('the rotation count is recorded', rotation.rotations === 1, String(rotation.rotations));
check('existing data is still readable after rotation', rotation.rowsAfter === 1, `${rotation.rowsAfter} rows`);
check('a write after rotation is sealed under the new key', rotation.memoriesKid === rotation.afterKid, String(rotation.memoriesKid));

// The whole point of rotation is that a reload with the same passphrase still works.
await page.reload({ waitUntil: 'networkidle' });
await wait(1200);
const afterRotationReload = await page.evaluate(async (passphrase) => {
  const { security, storage } = window.__lmruSecurity;
  const boot = await security.bootVault();
  if (boot.state === 'locked') await security.unlockVaultWithPassphrase(passphrase);
  await storage.hydrateStorage();
  return { boot: boot.state, state: security.vaultState(), rows: storage.readArray('memories').length };
}, PASS2);
check('the rotated vault unlocks with the same passphrase after a reload', afterRotationReload.state === 'unlocked', `${afterRotationReload.boot} → ${afterRotationReload.state}`);
check('data survives the rotation across a reload', afterRotationReload.rows === 1, `${afterRotationReload.rows} rows`);

// A record left under a dropped key must fail loudly rather than read as empty.
const orphan = await page.evaluate(async () => {
  const { security } = window.__lmruSecurity;
  const stale = { v: 1, alg: 'A256GCM', kid: 'k_retired0000', iv: 'AAAAAAAAAAAAAAAA', ct: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
  try {
    await security.openSealed('local', 'memories', stale);
    return { threw: false };
  } catch (error) {
    return { threw: true, code: error?.code ?? null };
  }
});
check('a record under a key that no longer exists is refused', orphan.threw === true, String(orphan.code));

/* ------------------------------------------------------------------ */
/* D. Failure paths                                                    */
/* ------------------------------------------------------------------ */

const unknownKid = await page.evaluate(async () => {
  const { security } = window.__lmruSecurity;
  const envelope = { v: 1, alg: 'A256GCM', kid: 'k_doesnotexist', iv: 'AAAAAAAAAAAAAAAA', ct: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
  try {
    await security.openSealed('local', 'memories', envelope);
    return { threw: false };
  } catch (error) {
    return { threw: true, code: error?.code ?? null, message: String(error?.message ?? error).slice(0, 70) };
  }
});
check(
  'a record sealed under an unknown key id is refused, not guessed at',
  unknownKid.threw === true && (unknownKid.code === 'missing-key' || /no longer on this device/i.test(unknownKid.message ?? '')),
  `${unknownKid.code ?? 'no code'} ${unknownKid.message}`,
);

// A damaged keyring record must be reported, never silently replaced with a new
// key (which would look like "your data is gone").
const damaged = await page.evaluate(async () => {
  const { security, idb } = window.__lmruSecurity;
  const original = await idb.getRawRow('meta', 'vault.keyring');
  await idb.putRawRow('meta', {
    key: 'vault.keyring',
    value: { format: 2, mode: 'passphrase', authBound: false, active: { kid: 'k_broken', sealed: 'p1.bm90LWEta2V5', createdAt: '2026-01-01T00:00:00.000Z' }, retired: [], createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', rotations: 0 },
  });
  security.__resetKeyring();
  let boot = null;
  try {
    boot = await security.bootVault();
  } catch (error) {
    boot = { state: 'threw', problem: String(error?.message ?? error).slice(0, 80) };
  }
  const state = security.vaultState();
  const createdNew = security.keyringRecord() !== null && security.keyringRecord().active.kid !== 'k_broken';
  // put the real record back so the rest of the run stays honest
  if (original) await idb.putRow('meta', original);
  security.__resetKeyring();
  const restored = await idb.getRawRow('meta', 'vault.keyring');
  return {
    originalPresent: Boolean(original?.value?.active?.sealed),
    boot,
    state,
    createdNew,
    restoredKid: restored?.value?.active?.kid ?? null,
  };
});
check('a damaged keyring record is reported rather than replaced', damaged.boot?.state !== 'unlocked' || damaged.state === 'locked', JSON.stringify(damaged.boot).slice(0, 100));
check('booting a damaged keyring does not invent a new key', damaged.createdNew === false || damaged.state !== 'unlocked', `${damaged.state}`);
check('the real keyring record was restored after the damaged-boot test', damaged.originalPresent === true && /^k_/.test(damaged.restoredKid ?? ''), String(damaged.restoredKid));

/* ------------------------------------------------------------------ */
/* E. Nothing leaks                                                    */
/* ------------------------------------------------------------------ */

const sweep = await page.evaluate(async (passphrase) => {
  const values = Object.keys(window.localStorage).map((key) => [key, window.localStorage.getItem(key) ?? '']);
  return {
    keyCount: values.length,
    passphraseFound: values.filter(([, value]) => value.includes(passphrase)).map(([key]) => key),
    jsonKeyFound: values.filter(([, value]) => /"dk"\s*:/.test(value)).map(([key]) => key),
    keysNamed: values.map(([key]) => key).sort(),
  };
}, PASS2);
check('the passphrase appears in zero stored values', sweep.passphraseFound.length === 0, sweep.passphraseFound.join(','));
check('no plaintext data key is stored under any name', sweep.jsonKeyFound.length === 0, sweep.jsonKeyFound.join(','));
const keyringRowAfter = await page.evaluate(() => window.__lmruSecurity.idb.getRawRow('meta', 'vault.keyring'));
check(
  'the keyring lives in the meta store, where its wrapped key can be found',
  Boolean(keyringRowAfter?.value?.active?.sealed),
  keyringRowAfter?.value?.active?.kid ?? 'missing',
);

// Restore the passphrase that is now in use, unlock, and take a picture of the
// security screen so the run leaves visual evidence of the key state.
await page.reload({ waitUntil: 'networkidle' });
await wait(1200);
await page.evaluate(async (passphrase) => window.__lmruSecurity.security.unlockVaultWithPassphrase(passphrase).catch(() => undefined), PASS2);
await wait(800);
const lockScreen = await page.locator('[data-testid="lock-passphrase"]').count();
if (lockScreen > 0) await page.screenshot({ path: `${OUT}/01-locked.png` });
await page.evaluate(() => window.__lmruSecurity.security.lockVault('manual'));
await wait(400);
await page.screenshot({ path: `${OUT}/02-lock-screen.png` });

check('no console errors during the key-management run', errors.length === 0, errors.slice(0, 2).join(' | '));
check('no network request left the app origin', external.length === 0, external.slice(0, 2).join(' | '));

console.log(results.join('\n'));
console.log(`\nPASS: ${results.filter((line) => line.startsWith('PASS')).length} / ${results.length}`);
console.log(`FAILS: ${results.filter((line) => line.startsWith('FAIL')).length}`);
console.log(`console errors: ${errors.length}`);
console.log('Android Keystore / BiometricPrompt: COMPILED ONLY — not exercised by this suite.');
console.log(`screenshots: ${OUT}`);

await browser.close();
process.exit(results.some((line) => line.startsWith('FAIL')) ? 1 : 0);
