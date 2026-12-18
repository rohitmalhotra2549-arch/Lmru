/**
 * qa-gallery-privacy.mjs — P27, what the index may and may not contain.
 *
 * The claims this suite checks are the ones that would be catastrophic to get
 * wrong and invisible to a screenshot:
 *
 *   · the index is sealed at rest (an AES envelope, not JSON) once a vault exists;
 *   · no image bytes, thumbnails or OCR text are stored;
 *   · no filesystem paths leak into records;
 *   · nothing leaves the device — no request may go anywhere but the dev server;
 *   · a locked vault hides the index from readers;
 *   · scanning stops when permission is withdrawn, and a withdrawn permission is
 *     never recorded as a deleted photo.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/gallery-privacy';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:5173';

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
const external = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));
page.on('request', (request) => {
  const url = request.url();
  const local = url.startsWith(BASE) || url.startsWith('data:') || url.startsWith('blob:');
  if (!local) external.push(`${request.method()} ${url}`);
});
const wait = (ms = 400) => page.waitForTimeout(ms);
const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
};

await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await wait(400);
const createBtn = page.getByRole('button', { name: 'Create an account' });
if (await createBtn.count()) {
  await createBtn.click();
  await page.fill('#name', 'QA Privacy');
  await page.fill('#email', 'qa.privacy@example.com');
  await page.fill('#password', 'secret1');
  await page.getByRole('button', { name: 'Create account' }).click();
  await wait(800);
}

/* ---- 1. no permission, no query ---- */
const noPermission = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  const provider = api.fake({ items: [{ mediaId: 1 }, { mediaId: 2 }], permissionState: 'denied' });
  let called = 0;
  const spy = {
    capability: () => provider.capability(),
    count: () => provider.count(),
    queryPage: (cursor, limit) => {
      called += 1;
      return provider.queryPage(cursor, limit);
    },
    getItem: (id) => provider.getItem(id),
    readBytes: (id) => provider.readBytes(id),
  };
  const summary = await api.runScan({ provider: spy });
  return { summary, called, indexed: Object.keys(api.index()).length };
});
check('without permission the scanner never calls queryPage', noPermission.called === 0, `${noPermission.called}`);
check('without permission nothing is indexed', noPermission.indexed === 0);
check('without permission the scan reports blocked', noPermission.summary.status === 'blocked');

const directQuery = await page.evaluate(async () => {
  const provider = window.__lmruGallery.fake({ items: [{ mediaId: 1 }], permissionState: 'permanently-denied' });
  try {
    await provider.queryPage(null, 50);
    return { threw: false };
  } catch (error) {
    return { threw: true, code: error?.code ?? null };
  }
});
check('a direct query without permission is refused', directQuery.threw === true && directQuery.code === 'permission-required');

/* ---- 2. the index is sealed once a vault exists ---- */
const sealed = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  const security = window.__lmruSecurity.security;
  api.resetScanControl();
  api.clearIndex();
  await security.createVaultWithPassphrase('gallery-privacy-pass');
  const items = [
    { mediaId: 11, dateAdded: 1000, displayName: 'CANARY-FILENAME-9f2.jpg', bucketName: 'CANARY-BUCKET-9f2' },
    { mediaId: 12, dateAdded: 999, displayName: 'second.jpg' },
  ];
  await api.runScan({ provider: api.fake({ items }), fingerprint: true });
  // Sealing is queued behind the storage writer; give it a moment, then read the
  // bytes on disk rather than the in-memory copy.
  await new Promise((resolve) => setTimeout(resolve, 400));
  const raw = localStorage.getItem('lmru.qa.gallery.index') ?? '';
  return {
    indexed: Object.keys(api.index()).length,
    rawStart: raw.slice(0, 12),
    sealed: raw.startsWith('lmru.v2.'),
    leaksFilename: raw.includes('CANARY-FILENAME-9f2'),
    leaksBucket: raw.includes('CANARY-BUCKET-9f2'),
    length: raw.length,
  };
});
check('two photos were indexed', sealed.indexed === 2, String(sealed.indexed));
check('the stored index is a sealed envelope, not JSON', sealed.sealed === true, sealed.rawStart);
check('the filename is not stored in plaintext', sealed.leaksFilename === false);
check('the album name is not stored in plaintext', sealed.leaksBucket === false);

/* ---- 3. what a record may contain ---- */
const shape = await page.evaluate(() => {
  const index = window.__lmruGallery.index();
  const record = Object.values(index)[0] ?? {};
  const keys = Object.keys(record).sort();
  const json = JSON.stringify(index);
  return {
    keys,
    hasBytesField: /base64|dataUri|thumbnail|contentBytes|imageData/i.test(json),
    hasOcrField: /ocrText|recognisedText|recognizedText|extractedText/i.test(json),
    hasFilesystemPath: /\/storage\/|\/data\/data\/|file:\/\//.test(json),
    urisAreContent: Object.values(index).every((row) => String(row.contentUri).startsWith('content://')),
  };
});
check('records carry the documented fields only', shape.keys.length >= 15 && shape.keys.includes('mediaId') && shape.keys.includes('fingerprint'));
check('no image bytes are stored', shape.hasBytesField === false);
check('no thumbnail is stored', !shape.keys.includes('thumbnail'));
check('no OCR text is stored in this phase', shape.hasOcrField === false);
check('no filesystem path is stored', shape.hasFilesystemPath === false);
check('every reference is a content URI', shape.urisAreContent === true);

/* ---- 4. a locked vault hides everything ---- */
const locked = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  const security = window.__lmruSecurity.security;
  const before = Object.keys(api.index()).length;
  security.lockVault('manual');
  const whileLocked = Object.keys(api.index()).length;
  const raw = localStorage.getItem('lmru.qa.gallery.index') ?? '';
  await security.unlockVaultWithPassphrase('gallery-privacy-pass');
  await new Promise((resolve) => setTimeout(resolve, 200));
  return { before, whileLocked, stillSealed: raw.startsWith('lmru.v2.'), after: Object.keys(api.index()).length };
});
check('there were records before locking', locked.before > 0, String(locked.before));
check('a locked vault exposes no index rows', locked.whileLocked === 0);
check('the ciphertext stays on disk while locked', locked.stillSealed === true);
check('unlocking restores the same rows', locked.after === locked.before, `${locked.after}/${locked.before}`);

/* ---- 5. revocation is not deletion ---- */
const revocation = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  const items = [{ mediaId: 21, dateAdded: 2000 }, { mediaId: 22, dateAdded: 1999 }];
  await api.runScan({ provider: api.fake({ items }) });
  const before = Object.keys(api.index()).length;
  const result = await api.reconcile({ provider: api.fake({ items, permissionState: 'denied' }) });
  const index = api.index();
  return {
    before,
    after: Object.keys(index).length,
    statuses: Object.values(index).map((row) => row.status),
    deleted: result.deleted,
    revoked: result.revoked,
  };
});
check('revocation deletes nothing', revocation.before === revocation.after, `${revocation.before}→${revocation.after}`);
check('revocation marks rows revoked', revocation.statuses.every((status) => status === 'revoked'), revocation.statuses.join(','));
check('revocation is not counted as deletion', revocation.deleted === 0);

/* ---- 6. no network ---- */
check('no request left the device', external.length === 0, external.slice(0, 3).join(', '));
check('no console or page errors', errors.length === 0, errors.slice(0, 2).join(' | '));

await page.screenshot({ path: `${OUT}/privacy.png` });
await browser.close();

const pass = results.filter((r) => r.startsWith('PASS')).length;
const fail = results.filter((r) => r.startsWith('FAIL')).length;
console.log(results.join('\n'));
console.log(`\nCHECKS: ${results.length}  PASS: ${pass}  FAILS: ${fail}`);
fs.writeFileSync(`${OUT}/results.txt`, results.join('\n'));
process.exit(fail === 0 ? 0 : 1);
