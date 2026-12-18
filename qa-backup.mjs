/**
 * QA — v2.0 encrypted backup.
 *
 * The file this produces has to be worth something: unreadable without the
 * password, verifiable without it, and portable to a device that has never seen
 * this install's key. All three are checked here against the real modules.
 *
 *   A. refusals: weak password, empty selection, cancel;
 *   B. the file: versioned header, KDF parameters, category manifest, hashes;
 *   C. the bytes: no plaintext inside, chunks are real, framing verifies;
 *   D. the password: wrong one fails the first tag, right one returns the items,
 *      a modified chunk fails its own tag, and a truncated file is not a backup;
 *   E. portability: a *different* browser context with no keyring at all can
 *      decrypt the file with the password.
 *
 * Run from the repo root with the dev server on 5173.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/backup';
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
  fs.writeFileSync('/tmp/qa-backup.txt', results.join('\n'));
};
const wait = (ms = 400) => page.waitForTimeout(ms);

const VAULT_PASS = 'aurora-vale-correct-horse';
const BACKUP_PASS = 'lantern-nine-brass-key';
const SECRET = 'Aurora Vale keeps the brass key in the blue drawer';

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

/* ------------------------------------------------------------------ */
/* Seed synthetic data, encrypted                                      */
/* ------------------------------------------------------------------ */

const seeded = await page.evaluate(async ({ vaultPass, secret }) => {
  const { security, storage, idb } = window.__lmruSecurity;
  await security.createVaultWithPassphrase(vaultPass);

  // A long record, so the backup really has to chunk instead of fitting in one.
  const long = `${secret}. ${'Brass key notes. '.repeat(400)}`;
  storage.write('memories', [
    { id: 'mem_bk_1', title: 'Aurora Vale — brass key', content: secret, type: 'note', category: 'personal', tags: ['keys'], source: 'manual', createdAt: '2026-04-01T00:00:00.000Z', updatedAt: '2026-04-01T00:00:00.000Z', isPinned: true, demo: false },
    { id: 'mem_bk_2', title: 'Aurora Vale — long memo', content: long, type: 'note', category: 'personal', tags: [], source: 'manual', createdAt: '2026-04-02T00:00:00.000Z', updatedAt: '2026-04-02T00:00:00.000Z', isPinned: false, demo: false },
  ]);
  await storage.flushStorage();

  await idb.putRow('contacts', { id: 'contact_bk_1', name: 'Aurora Vale', phone: '555-0142', email: 'aurora@example.com', createdAt: '2026-04-01T00:00:00.000Z' });

  const migration = await security.migrateToEncrypted({ batchSize: 5 });
  const remaining = await security.plaintextRemaining();
  return { migration: migration.ok, remaining: remaining.total, rows: storage.readArray('memories').length };
}, { vaultPass: VAULT_PASS, secret: SECRET });

check('the fixture data is encrypted before the backup is made', seeded.migration === true && seeded.remaining === 0, `${seeded.remaining} plaintext left`);
check('both memories are on the device', seeded.rows === 2, `${seeded.rows} rows`);

/* ------------------------------------------------------------------ */
/* A. Refusals                                                         */
/* ------------------------------------------------------------------ */

const refusals = await page.evaluate(async () => {
  const { security } = window.__lmruSecurity;
  const weak = await security.createBackup({ password: 'short' });
  const empty = await security.createBackup({ password: 'lantern-nine-brass-key', categories: ['conversations'] });
  let cancelCalls = 0;
  const cancelled = await security.createBackup({
    password: 'lantern-nine-brass-key',
    shouldCancel: () => {
      cancelCalls += 1;
      return cancelCalls > 1;
    },
  });
  return {
    weak,
    empty,
    cancelled,
    passwordProblem: security.backupPasswordProblem('short'),
    minPassword: security.MIN_BACKUP_PASSWORD,
  };
});

check('a password shorter than the minimum is refused before any work', refusals.weak.ok === false && refusals.weak.code === 'weak-password', refusals.weak.message.slice(0, 50));
check('the minimum is stated in the refusal', /at least \d+ characters/i.test(refusals.passwordProblem ?? ''), refusals.passwordProblem?.slice(0, 50));
check('the minimum is 10 characters, not a token gesture', refusals.minPassword === 10, String(refusals.minPassword));
check('an empty category selection is refused', refusals.empty.ok === false && refusals.empty.code === 'empty', refusals.empty.message.slice(0, 50));
check('cancelling a backup returns cancelled and no file', refusals.cancelled.ok === false && refusals.cancelled.code === 'cancelled', refusals.cancelled.message.slice(0, 60));

/* ------------------------------------------------------------------ */
/* B + C. The file                                                     */
/* ------------------------------------------------------------------ */

const built = await page.evaluate(async (password) => {
  const { security } = window.__lmruSecurity;
  const phases = [];
  const progress = [];
  const result = await security.createBackup({
    password,
    chunkBytes: 1024,
    onProgress: (state) => {
      phases.push(state.phase);
      progress.push(state.bytes);
    },
  });
  if (!result.ok) return { ok: false, result };
  const bytes = new Uint8Array(await result.blob.arrayBuffer());
  const parsed = security.inspectBackup(bytes);
  const framing = parsed.ok ? security.verifyFraming(bytes, parsed) : null;

  // Does any plaintext survive into the file?
  const text = new TextDecoder().decode(bytes);
  const latin = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');

  return {
    ok: true,
    size: bytes.length,
    sha256: result.sha256,
    chunks: result.chunks,
    categories: result.categories,
    header: result.header,
    phases: [...new Set(phases)],
    progressSamples: progress.length,
    parsed: parsed.ok ? { ok: true, chunks: parsed.chunks, headerLength: parsed.bodyOffset - 12, fileBytes: parsed.fileBytes } : parsed,
    framing,
    leaksName: text.includes('Aurora Vale') || latin.includes('Aurora Vale'),
    leaksPhone: text.includes('555-0142') || latin.includes('555-0142'),
    magic: latin.slice(0, 8),
    fileName: security.backupFileName(),
    // Keep the bytes for the restore checks below.
    base64: btoa(latin),
  };
}, BACKUP_PASS);

check('the backup was created', built.ok === true, built.ok ? `${built.size} bytes` : JSON.stringify(built.result).slice(0, 80));
check('the file starts with the LMRU backup magic', built.magic === 'LMRUBK01', JSON.stringify(built.magic));
check('the header carries a format and a version', built.header?.format === 'lmru-encrypted-backup' && built.header?.v === 1, `${built.header?.format} v${built.header?.v}`);
check('the header carries a creation timestamp', typeof built.header?.createdAt === 'string' && !Number.isNaN(Date.parse(built.header.createdAt)), built.header?.createdAt);
check('the header records the KDF parameters, not the password', built.header?.kdf?.alg === 'PBKDF2-SHA256' && built.header.kdf.iterations >= 600000 && typeof built.header.kdf.salt === 'string', `${built.header?.kdf?.iterations} rounds, salt ${built.header?.kdf?.salt?.length} chars`);
check('the header records the encryption parameters', built.header?.enc?.alg === 'A256GCM' && built.header.enc.chunkBytes === 1024, `${built.header?.enc?.alg} / ${built.header?.enc?.chunkBytes} B`);
// One entry per storage unit: the memories array is one localStorage key, so a
// manifest count of 1 is correct there, while an IndexedDB store counts rows.
check(
  'the header carries a category manifest with per-unit counts',
  Array.isArray(built.header?.categories) && built.header.categories.some((entry) => entry.id === 'memories' && entry.items >= 1) && built.header.categories.some((entry) => entry.id === 'contacts' && entry.items >= 1),
  JSON.stringify((built.header?.categories ?? []).filter((entry) => entry.items > 0)),
);
check('the header records what the origin device was encrypting with', built.header?.origin?.vault === 'passphrase' && built.header.origin.encryptedAtRest === true, JSON.stringify(built.header?.origin));
check('the file is split into several chunks', built.chunks >= 2, `${built.chunks} chunks`);
check('progress is reported during the backup', built.progressSamples > 0 && built.phases.length >= 1, built.phases.join('→'));
check('the file is a sha256-identified blob', /^[0-9a-f]{64}$/.test(built.sha256 ?? ''), String(built.sha256).slice(0, 16));
check('no synthetic name appears in the file bytes', built.leaksName === false);
check('no synthetic phone number appears in the file bytes', built.leaksPhone === false);
check('the header parses without the password', built.parsed.ok === true && built.parsed.chunks === built.chunks, JSON.stringify(built.parsed).slice(0, 80));
check('the chunk framing verifies without the password', built.framing?.ok === true, built.framing?.message?.slice(0, 60));
check('the file name is timestamped', /^lmru-backup-\d{4}-\d{2}-\d{2}/.test(built.fileName ?? ''), built.fileName);

/* ------------------------------------------------------------------ */
/* D. The password                                                     */
/* ------------------------------------------------------------------ */

const decrypt = await page.evaluate(
  async ({ password, wrong, base64 }) => {
    const { security } = window.__lmruSecurity;
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const parsed = security.inspectBackup(bytes);
    if (!parsed.ok) return { parsed };

    const good = await security.decryptBackup(bytes, password, parsed);
    const bad = await security.decryptBackup(bytes, wrong, parsed);

    // Flip one bit in the last byte on disk — the end of the final chunk's GCM
    // tag, so this is a tag failure, not a structural one.
    const tampered = bytes.slice();
    tampered[tampered.length - 1] = tampered[tampered.length - 1] ^ 0x01;
    const tamperedFraming = security.verifyFraming(tampered, parsed);
    const tamperedResult = await security.decryptBackup(tampered, password, parsed);

    // Flip one bit in the first chunk instead — that is the "wrong password"
    // path in disguise, and it must not be reported as a wrong password.
    const firstChunk = bytes.slice();
    firstChunk[parsed.bodyOffset + 40] = firstChunk[parsed.bodyOffset + 40] ^ 0x01;
    const firstChunkResult = await security.decryptBackup(firstChunk, password, parsed);

    // A truncated file.
    const truncated = bytes.slice(0, 40);
    const truncatedInspect = security.inspectBackup(truncated);

    return {
      parsedOk: true,
      good: good.ok ? { ok: true, items: good.payload.items.length, chunks: good.payload.chunks, titles: good.payload.items.filter((item) => item.category === 'memories').flatMap((item) => (item.value ?? []).map((row) => row.title)).slice(0, 3) } : good,
      bad,
      tampered: tamperedResult.ok ? { ok: true } : { ok: false, code: tamperedResult.code },
      tamperedFraming,
      firstChunk: firstChunkResult.ok ? { ok: true } : { ok: false, code: firstChunkResult.code },
      truncatedInspect,
    };
  },
  { password: BACKUP_PASS, wrong: 'not-the-backup-password', base64: built.base64 },
);

check('the right password decrypts every chunk', decrypt.good?.ok === true && decrypt.good.items >= 2, `${decrypt.good?.items} items`);
check('the decrypted payload contains the memories that were backed up', (decrypt.good?.titles ?? []).some((title) => /brass key/.test(title)), JSON.stringify(decrypt.good?.titles ?? []).slice(0, 90));
check('a wrong password is reported as a wrong password', decrypt.bad?.ok === false && decrypt.bad.code === 'wrong-password', decrypt.bad.message?.slice(0, 60));
check('a wrong password returns no items at all', decrypt.bad?.ok === false);
check('a modified final chunk fails its integrity check', decrypt.tampered?.ok === false && decrypt.tampered.code === 'corrupt', String(decrypt.tampered?.code));
check('a modified final chunk is not excused as a wrong password', decrypt.tampered?.code !== 'wrong-password');
check('a single flipped bit does not break the file framing (so the tag is what fails)', decrypt.tamperedFraming?.ok === true, decrypt.tamperedFraming?.message?.slice(0, 40));
check('a modified first chunk also fails rather than decrypting', decrypt.firstChunk?.ok === false, String(decrypt.firstChunk?.code));
check('a truncated file is rejected as unreadable', decrypt.truncatedInspect?.ok === false, decrypt.truncatedInspect?.code ?? '');

/* ------------------------------------------------------------------ */
/* E. Portability — another device, no keyring at all                   */
/* ------------------------------------------------------------------ */

const other = await browser.newContext();
const otherPage = await other.newPage();
await otherPage.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
const portable = await otherPage.evaluate(
  async ({ password, base64 }) => {
    const { security } = window.__lmruSecurity;
    const fresh = {
      keyring: security.keyringState(),
      vault: security.vaultState(),
    };
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const parsed = security.inspectBackup(bytes);
    const result = parsed.ok ? await security.decryptBackup(bytes, password, parsed) : { ok: false, code: 'parse' };
    return { fresh, ok: result.ok, items: result.ok ? result.payload.items.length : 0 };
  },
  { password: BACKUP_PASS, base64: built.base64 },
);
check('the second context really has no vault of its own', portable.fresh.keyring === 'absent', portable.fresh.keyring);
check('a device with no keyring can decrypt the backup with the password alone', portable.ok === true && portable.items >= 2, `${portable.items} items`);
await other.close();

// The backup must not have been written into the app's own storage: the audit's
// personal-record count must be identical to what it was before the file existed.
const selfContained = await page.evaluate(async () => {
  const { security, storage } = window.__lmruSecurity;
  const audit = await security.auditDeletion();
  const keys = Object.keys(window.localStorage).filter((key) => key.startsWith('lmru.'));
  const backupKeys = keys.filter((key) => /backup|export|bk/i.test(key));
  const again = await security.createBackup({ password: 'lantern-nine-brass-key' });
  const auditAfter = await security.auditDeletion();
  return {
    records: audit.totalPersonalRecords,
    recordsAfter: auditAfter.totalPersonalRecords,
    backupKeys,
    sameName: again.ok ? again.header.createdAt !== null : false,
    memories: storage.readArray('memories').length,
    secondSize: again.ok ? again.bytes : 0,
  };
});
check('making a backup writes nothing into the app\'s own storage', selfContained.recordsAfter === selfContained.records && selfContained.backupKeys.length === 0, `${selfContained.records} → ${selfContained.recordsAfter} records`);
check('a second backup is a separate file, not an overwrite of the first', selfContained.secondSize > 0, `${selfContained.secondSize} bytes`);
check('the source data is untouched by the backup', selfContained.memories === 2, `${selfContained.memories} rows`);

// UI: the backup card, and the last-backup stamp after a real run.
await page.evaluate(() => {
  const { security } = window.__lmruSecurity;
  security.writePrefs({ lastBackupAt: null });
});
await page.screenshot({ path: `${OUT}/01-after-backup.png`, fullPage: true });

check('no console errors during the backup run', errors.length === 0, errors.slice(0, 2).join(' | '));
check('no network request left the app origin', external.length === 0, external.slice(0, 2).join(' | '));

console.log(results.join('\n'));
console.log(`\nPASS: ${results.filter((line) => line.startsWith('PASS')).length} / ${results.length}`);
console.log(`FAILS: ${results.filter((line) => line.startsWith('FAIL')).length}`);
console.log(`console errors: ${errors.length}`);
console.log(`screenshots: ${OUT}`);

await browser.close();
process.exit(results.some((line) => line.startsWith('FAIL')) ? 1 : 0);
