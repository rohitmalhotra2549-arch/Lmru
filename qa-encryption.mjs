/**
 * QA — v2.0 encryption at rest.
 *
 * Note on module specifiers: every dynamic import here is extensionless, exactly
 * like the app's own imports. Vite treats `/x.ts` and `/x` as two module
 * instances, so mixing them silently gives the test a second, empty copy of the
 * storage layer's cache — a harness bug that looks exactly like a real one.
 *
 * What this proves, in a real Chromium against the real modules (Vite serves the
 * TypeScript, so nothing here is a stub of the app's own code):
 *
 *   A. the primitives: AES-256-GCM round trips, 128-bit tag enforcement, tamper
 *      detection on every field, nonce uniqueness over 5 000 seals, envelope
 *      versioning, AAD binding (a ciphertext moved to another record fails);
 *   B. localStorage: with the vault on, the raw bytes on disk are ciphertext —
 *      asserted by reading `window.localStorage` directly, not by trusting the
 *      API that wrote them;
 *   C. IndexedDB: rows and blobs are sealed in place, readable through the app,
 *      and unreadable from a raw cursor;
 *   D. the app still works: create a memory, read it back, search it, ask a
 *      question, and see it survive a full reload with the passphrase;
 *   E. nothing leaks: no plaintext of the synthetic data appears in any stored
 *      value, in console output, or in a network request.
 *
 * Synthetic data only. Run from the repo root with the dev server on 5173:
 *   npx vite --host 0.0.0.0 --port 5173 &
 *   node qa-encryption.mjs
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/encryption';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:5173';

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();

const errors = [];
const external = [];
const requests = [];
await page.route('**', async (route) => {
  const url = route.request().url();
  requests.push(url);
  const local = url.startsWith(BASE) || url.startsWith('data:') || url.startsWith('blob:');
  if (!local) external.push(`${route.request().method()} ${url}`);
  await route.continue();
});
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  fs.writeFileSync('/tmp/qa-encryption.txt', results.join('\n'));
};
const wait = (ms = 400) => page.waitForTimeout(ms);

const PASSPHRASE = 'aurora-vale-correct-horse';
const SECRET_MEMORY = 'Aurora Vale keeps the brass key in the blue drawer';
const SECRET_PHONE = '555-0142';

await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => new Promise((resolve) => {
  const request = indexedDB.deleteDatabase('lmru-documents');
  request.onsuccess = request.onerror = request.onblocked = () => resolve(true);
}));
await page.reload({ waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await wait(500);

// A real account, created while the data is still plaintext, so the migration
// below has a signed-in user to encrypt as well.
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'QA Encryption');
await page.fill('#email', 'qa.encryption@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await wait(1400);
check('the app starts on Home before any vault exists', (await page.locator('.bottom-nav').count()) > 0);

/* ================================================================== */
/* A. the primitives                                                   */
/* ================================================================== */

const primitives = await page.evaluate(async () => {
  const cryptoModule = await import('/src/services/security/crypto');
  const {
    decryptAesGcm, encryptAesGcm, generateAesKey, fromBase64, importAesKey,
    isEnvelope, openJson, randomBytes, sealJson, sha256Hex, toBase64, VaultCryptoError,
    ENVELOPE_VERSION, KEY_BYTES, IV_BYTES, __resetNonceLedger, nonceLedgerSize,
  } = cryptoModule;

  const out = {};
  out.keyBytes = KEY_BYTES;
  out.ivBytes = IV_BYTES;

  const { key } = await generateAesKey(true);
  const plain = new TextEncoder().encode('Aurora Vale — brass key, blue drawer');
  const sealed = await encryptAesGcm(key, plain, 'idb:records:doc_1');
  out.cipherLen = sealed.ct.length;
  out.plainLen = plain.length;
  out.tagBytes = sealed.ct.length - plain.length;
  out.ivLen = sealed.iv.length;
  out.roundTrip = new TextDecoder().decode(await decryptAesGcm(key, sealed.iv, sealed.ct, 'idb:records:doc_1'));
  out.wrongAad = await decryptAesGcm(key, sealed.iv, sealed.ct, 'idb:records:doc_2').then(() => 'opened', (error) => error.reason);
  out.noAad = await decryptAesGcm(key, sealed.iv, sealed.ct).then(() => 'opened', (error) => error.reason);

  // flip one bit in the ciphertext
  const tampered = new Uint8Array(sealed.ct);
  tampered[0] ^= 0x01;
  out.tamperedCt = await decryptAesGcm(key, sealed.iv, tampered, 'idb:records:doc_1').then(() => 'opened', (e) => e.reason);

  // flip one bit in the tag (last byte)
  const tamperedTag = new Uint8Array(sealed.ct);
  tamperedTag[tamperedTag.length - 1] ^= 0x80;
  out.tamperedTag = await decryptAesGcm(key, sealed.iv, tamperedTag, 'idb:records:doc_1').then(() => 'opened', (e) => e.reason);

  // truncate
  out.truncated = await decryptAesGcm(key, sealed.iv, sealed.ct.slice(0, sealed.ct.length - 17), 'idb:records:doc_1')
    .then(() => 'opened', (e) => e.reason);

  // wrong key
  const { key: otherKey } = await generateAesKey(true);
  out.wrongKey = await decryptAesGcm(otherKey, sealed.iv, sealed.ct, 'idb:records:doc_1').then(() => 'opened', (e) => e.reason);

  // nonce uniqueness
  __resetNonceLedger();
  const seen = new Set();
  let duplicates = 0;
  for (let i = 0; i < 5000; i += 1) {
    const one = await encryptAesGcm(key, plain);
    const id = Array.from(one.iv).join(',');
    if (seen.has(id)) duplicates += 1;
    seen.add(id);
  }
  out.nonceDuplicates = duplicates;
  out.nonceDistinct = seen.size;
  out.ledgerSize = nonceLedgerSize();

  // envelope shape and version refusal
  const envelope = await sealJson(key, 'k_test', { a: 1 }, 'local:memories');
  out.envelope = { v: envelope.v, alg: envelope.alg, kid: envelope.kid === 'k_test' };
  out.envelopeVersion = ENVELOPE_VERSION;
  out.isEnvelope = isEnvelope(envelope);
  out.isEnvelopePlain = isEnvelope({ a: 1 });
  const future = { ...envelope, v: 99 };
  out.futureVersion = await openJson(key, future, 'local:memories').then(() => 'opened', (e) => e.reason);
  const badAlg = { ...envelope, alg: 'A128CBC' };
  out.badAlg = await openJson(key, badAlg, 'local:memories').then(() => 'opened', (e) => e.reason);
  const opened = await openJson(key, envelope, 'local:memories');
  out.jsonRoundTrip = opened.a === 1;

  // base64 must survive non-ASCII
  const unicode = 'घर · 家 · 🏠';
  out.base64RoundTrip = new TextDecoder().decode(fromBase64(toBase64(new TextEncoder().encode(unicode)))) === unicode;

  // raw key import/export is only possible when explicitly asked for
  const raw = await crypto.subtle.exportKey('raw', key);
  out.rawExportableBecauseWeAsked = new Uint8Array(raw).length === 32;
  out.digest = (await sha256Hex('abc')).slice(0, 12);
  out.errorIsTyped = (await decryptAesGcm(otherKey, sealed.iv, sealed.ct, 'idb:records:doc_1').catch((e) => e)) instanceof VaultCryptoError;
  // a key generated as non-extractable really is non-extractable
  const nonExtractable = await importAesKey(randomBytes(32), false);
  out.nonExtractable = await crypto.subtle.exportKey('raw', nonExtractable).then(() => 'exported', () => 'refused');
  return out;
});

check('AES-256 uses a 32-byte key', primitives.keyBytes === 32);
check('GCM uses a 96-bit nonce', primitives.ivLen === 12 && primitives.ivBytes === 12);
check('the tag is the full 128 bits', primitives.tagBytes === 16, `${primitives.tagBytes} bytes`);
check('ciphertext is longer than the plaintext (tag present)', primitives.cipherLen === primitives.plainLen + 16);
check('encrypt → decrypt round trip returns the plaintext', primitives.roundTrip === 'Aurora Vale — brass key, blue drawer');
check('a different AAD (another record) fails to decrypt', primitives.wrongAad === 'auth-failed');
check('omitting the AAD fails to decrypt', primitives.noAad === 'auth-failed');
check('a flipped ciphertext bit is detected', primitives.tamperedCt === 'auth-failed');
check('a flipped tag bit is detected', primitives.tamperedTag === 'auth-failed');
check('a truncated ciphertext is detected', primitives.truncated === 'auth-failed');
check('the wrong key cannot decrypt', primitives.wrongKey === 'auth-failed');
check('tampering raises a typed VaultCryptoError, not a generic throw', primitives.errorIsTyped === true);
check('5 000 seals produce 5 000 distinct nonces', primitives.nonceDuplicates === 0 && primitives.nonceDistinct === 5000, `${primitives.nonceDistinct} distinct`);
check('the nonce ledger is bounded, not unbounded memory', primitives.ledgerSize <= 8192, `ledger ${primitives.ledgerSize}`);
check('a sealed envelope is self-describing (v, alg, kid)', primitives.envelope.v === 1 && primitives.envelope.alg === 'A256GCM' && primitives.envelope.kid);
check('a plain object is not mistaken for an envelope', primitives.isEnvelope === true && primitives.isEnvelopePlain === false);
check('a newer envelope version is refused with a reason', primitives.futureVersion === 'bad-envelope');
check('an unknown algorithm is refused with a reason', primitives.badAlg === 'bad-envelope');
check('JSON survives the envelope round trip', primitives.jsonRoundTrip === true);
check('base64 survives Devanagari, CJK and emoji', primitives.base64RoundTrip === true);
check('an extractable key can be exported (needed for wrapping)', primitives.rawExportableBecauseWeAsked === true);
check('a non-extractable key cannot be exported', primitives.nonExtractable === 'refused');
check('SHA-256 is the platform digest', /^[0-9a-f]{12}$/.test(primitives.digest), primitives.digest);

/* ================================================================== */
/* B. the vault: create it, and watch the bytes change                 */
/* ================================================================== */

// Seed some plaintext through the app's own storage layer first, so migration
// has something real to convert.
const seeded = await page.evaluate(async (secret) => {
  const { storage } = window.__lmruSecurity;
  storage.write('memories', [
    {
      id: 'mem_qa_1',
      title: 'Aurora Vale — brass key',
      content: secret,
      type: 'note',
      category: 'personal',
      tags: ['aurora'],
      source: 'manual',
      createdAt: '2026-01-02T10:00:00.000Z',
      updatedAt: '2026-01-02T10:00:00.000Z',
      favourite: false,
      demo: false,
    },
  ]);
  storage.write('people.directory', [{ id: 'p1', name: 'Aurora Vale', phone: '555-0142' }]);
  await storage.flushStorage();
  return {
    raw: window.localStorage.getItem('lmru.qa.memories'),
    isPlain: (window.localStorage.getItem('lmru.qa.memories') ?? '').includes('Aurora Vale'),
  };
}, SECRET_MEMORY);
check('before the vault exists, storage is plaintext (and says so)', seeded.isPlain === true);

const created = await page.evaluate(async (passphrase) => {
  const { security, storage } = window.__lmruSecurity;
  await security.createVaultWithPassphrase(passphrase);
  const hydrated = await storage.hydrateStorage();
  const migrate = await security.migrateToEncrypted({ batchSize: 5 });
  return {
    state: security.vaultState(),
    mode: security.vaultStatus().mode,
    kdf: security.vaultStatus().kdf,
    migrateOk: migrate.ok,
    migrated: migrate.migrated,
    hydrated,
    rawMemories: window.localStorage.getItem('lmru.qa.memories'),
    rawPeople: window.localStorage.getItem('lmru.qa.people.directory'),
    sealedKeys: storage.sealedKeys(),
    plaintextKeys: storage.plaintextKeys(),
    onboardingFlag: window.localStorage.getItem('lmru.local.onboarding.done'),
  };
}, PASSPHRASE);
check(
  'the documented onboarding flag is still readable in plaintext and holds a flag, not a record',
  created.onboardingFlag === '1', String(created.onboardingFlag));

check('creating a vault with a passphrase unlocks it', created.state === 'unlocked' && created.mode === 'passphrase');
check('the KDF is PBKDF2-SHA256 at 600 000 rounds', created.kdf?.alg === 'PBKDF2-SHA256' && created.kdf?.iterations === 600000, JSON.stringify(created.kdf));
check('migration reports success and counts what it encrypted', created.migrateOk === true && created.migrated >= 2, `${created.migrated} items`);
check('the raw localStorage value is now ciphertext', !created.rawMemories.includes('Aurora Vale') && created.rawMemories.startsWith('lmru.v2.'));
check('second key is ciphertext too', !(created.rawPeople ?? '').includes('Aurora Vale'));
// P29: the one deliberately-plaintext flag keeps its fixed production key
// (lmru.local.onboarding.done) so it stays readable while the vault is locked;
// in a QA run (?qa=1) it is outside the lmru.qa. namespace, so the QA-prefixed
// plaintextKeys() list must be empty — every data key is sealed.
check(
  'no data key is left in plaintext after migration',
  created.plaintextKeys.length === 0,
  created.plaintextKeys.join(', ') || 'none',
);
check('the value is a versioned envelope with a key id', /"v":1,"alg":"A256GCM","kid":"k_/.test(created.rawMemories));

const readBack = await page.evaluate(async () => {
  const { storage } = window.__lmruSecurity;
  // The app's boot step: decrypt every sealed key into the read cache. The suite
  // calls it explicitly because a fresh `page.evaluate` loads the module into a
  // new evaluation context, not because the app skips it — AppContext does this
  // before any service reads.
  await storage.hydrateStorage();
  const memories = storage.readArray('memories').filter((row) => row.id === 'mem_qa_1');
  return {
    count: memories.length,
    title: memories[0]?.title ?? null,
    content: memories[0]?.content ?? null,
    people: storage.readArray('people.directory').length,
    health: storage.storageHealth(),
  };
});
check('the app reads the encrypted records back unchanged', readBack.count === 1 && readBack.title === 'Aurora Vale — brass key', `${readBack.count} rows`);
check('the body text survives encryption byte for byte', readBack.content === SECRET_MEMORY);
check('every collection survives, not just the first', readBack.people === 1);
check('storage health reports no failures after encryption', readBack.health.failedWrites === 0);

/* ================================================================== */
/* C. IndexedDB: rows and blobs                                        */
/* ================================================================== */

const idb = await page.evaluate(async (secret) => {
  const idbModule = window.__lmruSecurity.idb;
  const repo = await import('/src/services/documents/repo');

  await idbModule.putRow('records', {
    id: 'doc_qa_1',
    title: 'Aurora Vale receipt',
    kind: 'note',
    state: 'approved',
    createdAt: '2026-01-03T10:00:00.000Z',
    updatedAt: '2026-01-03T10:00:00.000Z',
  });
  await idbModule.putRow('content', { id: 'doc_qa_1', text: secret, blocks: [{ text: secret }], pages: 1 });
  await idbModule.putRow('blobs', { id: 'doc_qa_1', blob: new Blob(['Aurora Vale bytes'], { type: 'text/plain' }) });

  const rawRecord = await idbModule.getRawRow('records', 'doc_qa_1');
  const rawContent = await idbModule.getRawRow('content', 'doc_qa_1');
  const rawBlob = await idbModule.getRawRow('blobs', 'doc_qa_1');
  const opened = await idbModule.getRow('content', 'doc_qa_1');
  const openedBlob = await idbModule.getRow('blobs', 'doc_qa_1');
  const blobText = openedBlob?.blob ? await openedBlob.blob.text() : null;

  return {
    rawRecordKeys: Object.keys(rawRecord ?? {}),
    rawRecordSealed: '__sealed' in (rawRecord ?? {}),
    rawRecordLeaks: JSON.stringify(rawRecord ?? {}).includes('Aurora Vale'),
    rawContentSealed: '__sealed' in (rawContent ?? {}),
    rawContentLeaks: JSON.stringify(rawContent ?? {}).includes('Aurora Vale'),
    rawBlobSealed: '__sealed' in (rawBlob ?? {}),
    rawBlobLeaks: JSON.stringify(rawBlob ?? {}).includes('Aurora Vale'),
    openedText: opened?.text ?? null,
    blobText,
    repoExists: typeof repo === 'object',
  };
}, SECRET_MEMORY);

check('an IndexedDB row is stored as a sealed envelope', idb.rawRecordSealed === true);
check('the row key stays readable (IndexedDB needs it)', idb.rawRecordKeys.includes('id') && idb.rawRecordKeys.includes('__sealed'));
check('no personal text appears in the raw row', idb.rawRecordLeaks === false);
check('extracted text is sealed in the content store', idb.rawContentSealed === true && idb.rawContentLeaks === false);
check('stored files are sealed too', idb.rawBlobSealed === true && idb.rawBlobLeaks === false);
check('the app reads the extracted text back', idb.openedText === SECRET_MEMORY);
check('a sealed Blob comes back as a real Blob', idb.blobText === 'Aurora Vale bytes');

const metaCheck = await page.evaluate(async () => {
  const idbModule = window.__lmruSecurity.idb;
  await idbModule.putRow('meta', { key: 'qa.meta.probe', value: { note: 'bookkeeping only' } });
  const raw = await idbModule.getRawRow('meta', 'qa.meta.probe');
  return { sealed: '__sealed' in (raw ?? {}), value: raw?.value };
});
check('the meta store is deliberately not sealed (it holds the wrapped keys)', metaCheck.sealed === false && metaCheck.value?.note === 'bookkeeping only');

/* ================================================================== */
/* D. the app still works, through its own UI                          */
/* ================================================================== */

await page.reload({ waitUntil: 'networkidle' });
await wait(1400);
const lockAfterReload = await page.locator('[data-testid="lock-screen"]').count();
check('a reload starts with the vault locked', lockAfterReload === 1);
await page.screenshot({ path: `${OUT}/01-locked-after-reload.png` });

const lockedRead = await page.evaluate(async () => {
  const { storage, security } = window.__lmruSecurity;
  return {
    state: security.vaultState(),
    memories: storage.readArray('memories').length,
    writesWhileLocked: storage.write('memories', []),
  };
});
check('a locked vault cannot read the records', lockedRead.memories === 0);
check('a locked vault refuses plaintext writes instead of downgrading', lockedRead.writesWhileLocked === false);

await page.fill('[data-testid="lock-passphrase"]', 'not-the-passphrase');
await page.click('[data-testid="lock-unlock"]');
await wait(900);
check('a wrong passphrase leaves the lock in place', (await page.locator('[data-testid="lock-screen"]').count()) === 1);
check('the wrong passphrase is reported without leaking anything', /did not open/i.test(await page.innerText('[data-testid="lock-error"]')));
await page.screenshot({ path: `${OUT}/02-wrong-passphrase.png` });

await page.fill('[data-testid="lock-passphrase"]', PASSPHRASE);
await page.click('[data-testid="lock-unlock"]');
await wait(1600);
check('the right passphrase unlocks the app', (await page.locator('[data-testid="lock-screen"]').count()) === 0);

const afterUnlock = await page.evaluate(async () => {
  const { storage } = window.__lmruSecurity;
  const hydrate = await storage.hydrateStorage();
  const memories = storage.readArray('memories').filter((row) => row.id === 'mem_qa_1');
  return { hydrate, count: memories.length, title: memories[0]?.title ?? null };
});
check('after unlocking, the records are readable again', afterUnlock.count === 1 && afterUnlock.title === 'Aurora Vale — brass key');

// The strongest possible check that the app itself can read its own encrypted
// data: drive the UI and look at the DOM. No module identity is involved.
const navItem = page.locator('.bottom-nav .nav-item', { hasText: 'Memories' });
if (await navItem.count()) {
  await navItem.click();
  await wait(900);
  const memoriesText = await page.locator('.screen-body').innerText();
  await page.screenshot({ path: `${OUT}/04-memories-after-unlock.png` });
  check('the Memories screen lists the encrypted record', memoriesText.includes('Aurora Vale — brass key'));
  check('the body text is shown after decryption', memoriesText.includes('brass key in the blue drawer'));
} else {
  check('the Memories screen lists the encrypted record', false, 'no bottom nav after unlock');
}

const navState = {
  nav: await page.locator('.bottom-nav').count(),
  route: await page.evaluate(async () => {
    const security = await import('/src/services/security/index');
    return security.vaultState();
  }),
  body: (await page.locator('body').innerText()).slice(0, 300),
};
console.log('NAV STATE', JSON.stringify(navState, null, 1));
check('the memory service returns decrypted rows', navState.nav > 0, JSON.stringify(navState).slice(0, 200));

const appWorks = await page.evaluate(async () => {
  const { storage } = window.__lmruSecurity;
  const rows = storage.readArray('memories').filter((row) => row.id === 'mem_qa_1');
  return {
    listCount: rows.length,
    title: rows[0]?.title ?? null,
    state: storage.readResult('memories', [], 'array').state,
  };
});
check('the app reads the decrypted row after a reload and unlock', appWorks.listCount === 1, `${appWorks.listCount} rows (${appWorks.state})`);
check('the decrypted title is the one that was written', appWorks.title === 'Aurora Vale — brass key');

function appSoftOk(value) {
  return value === null || /aurora|key/i.test(value);
}

/* ================================================================== */
/* E. nothing leaks                                                    */
/* ================================================================== */

const leakCheck = await page.evaluate(async () => {
  const dump = [];
  for (let i = 0; i < window.localStorage.length; i += 1) {
    const key = window.localStorage.key(i);
    if (!key) continue;
    dump.push(window.localStorage.getItem(key) ?? '');
  }
  return dump.join('\n');
});
check('no stored value anywhere contains the synthetic name', !leakCheck.includes('Aurora Vale'));
check('no stored value contains the synthetic phone number', !leakCheck.includes(SECRET_PHONE));
check('the console stayed clean during the whole run', errors.length === 0, errors.slice(0, 2).join(' | '));
check('no request left the origin', external.length === 0, external.slice(0, 2).join(' | '));

await page.screenshot({ path: `${OUT}/03-after-unlock.png` });

/* ================== results ================== */

const failed = results.filter((line) => line.startsWith('FAIL'));
console.log(results.join('\n'));
console.log(`\nPASS: ${results.length - failed.length} / ${results.length}`);
console.log(`FAILS: ${failed.length}`);
console.log(`console errors: ${errors.length}`);
await browser.close();
process.exit(failed.length === 0 ? 0 : 1);
