/**
 * qa-gallery-dedupe.mjs — P27, identity, fingerprints and reconciliation.
 *
 * The rules under test:
 *   · the same photo seen twice is one record, not two;
 *   · the same pixels under two MediaStore ids stay two gallery rows but only
 *     one of them is the primary (the other carries `duplicateOf`);
 *   · a changed file is reported as changed, not silently overwritten as if
 *     nothing happened;
 *   · a photo that cannot be read is *not* marked deleted;
 *   · an oversized file has no fingerprint, and the record says so rather than
 *     shipping a partial hash labelled SHA-256.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/gallery-dedupe';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:5173';

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));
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
  await page.fill('#name', 'QA Dedupe');
  await page.fill('#email', 'qa.dedupe@example.com');
  await page.fill('#password', 'secret1');
  await page.getByRole('button', { name: 'Create account' }).click();
  await wait(800);
}

/* ---- 1. the decision function, directly ---- */
const decisions = await page.evaluate(() => {
  const decide = window.__lmruGallery.decide;
  const base = {
    mediaId: 1,
    contentUri: 'content://media/external/images/media/1',
    displayName: 'a.jpg',
    mimeType: 'image/jpeg',
    width: 100,
    height: 100,
    sizeBytes: 1000,
    dateAdded: 10,
    dateModified: 10,
    dateTaken: null,
    relativePath: 'DCIM/Camera/',
    bucketName: 'Camera',
  };
  const record = (over) => ({
    ...base,
    fingerprint: null,
    fingerprintKind: 'unavailable',
    status: 'indexed',
    duplicateOf: null,
    firstDiscoveredAt: '2026-01-01T00:00:00.000Z',
    lastCheckedAt: '2026-01-01T00:00:00.000Z',
    error: null,
    ...over,
  });
  return {
    create: decide(undefined, base, null).action,
    skipSamePrint: decide(record({ fingerprint: 'abc' }), base, 'abc').action,
    changedPrint: decide(record({ fingerprint: 'abc' }), base, 'def').action,
    skipSameMeta: decide(record({}), base, null).action,
    updateMeta: decide(record({}), { ...base, sizeBytes: 2000 }, null).action,
    reappear: decide(record({ status: 'deleted' }), base, null).action,
    reappearRevoked: decide(record({ status: 'revoked' }), base, null).action,
    changedFlag: decide(record({ fingerprint: 'abc' }), base, 'def').contentChanged,
  };
});
check('unknown photo is created', decisions.create === 'create');
check('same fingerprint is skipped', decisions.skipSamePrint === 'skip');
check('a different fingerprint is a change', decisions.changedPrint === 'changed');
check('the change is flagged as content, not metadata', decisions.changedFlag === true);
check('same size and mtime without a fingerprint is skipped', decisions.skipSameMeta === 'skip');
check('different metadata updates', decisions.updateMeta === 'update');
check('a deleted photo that reappears is restored', decisions.reappear === 'reappear');
check('a revoked photo that reappears is restored', decisions.reappearRevoked === 'reappear');

/* ---- 2. scanning the same library twice ---- */
const twice = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  const items = Array.from({ length: 40 }, (_, i) => ({ mediaId: 100 + i, dateAdded: 1_700_000_000 + i }));
  const provider = api.fake({ items });
  const first = await api.runScan({ provider });
  const afterFirst = Object.keys(api.index()).length;
  const second = await api.runScan({ provider });
  const afterSecond = Object.keys(api.index()).length;
  return { first, afterFirst, second, afterSecond };
});
check('first scan indexes 40 photos', twice.afterFirst === 40, String(twice.afterFirst));
check('second scan finds them all unchanged', twice.second.itemsSkipped === 40, String(twice.second.itemsSkipped));
check('second scan adds nothing', twice.second.itemsDiscovered === 0, String(twice.second.itemsDiscovered));
check('the index does not grow', twice.afterSecond === 40, String(twice.afterSecond));

/* ---- 3. fingerprints ---- */
const fingerprints = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  const items = [
    { mediaId: 201, dateAdded: 300, content: 'same-bytes', displayName: 'IMG_1.jpg' },
    { mediaId: 202, dateAdded: 299, content: 'same-bytes', displayName: 'renamed-copy.jpg' },
    { mediaId: 203, dateAdded: 298, content: 'different-bytes', displayName: 'IMG_1.jpg' },
    { mediaId: 204, dateAdded: 297, content: 'tiny', displayName: 'small.jpg' },
  ];
  const summary = await api.runScan({ provider: api.fake({ items, oversizedIds: [204] }), fingerprint: true });
  const index = api.index();
  return {
    summary,
    primary: index.m201 ?? null,
    copy: index.m202 ?? null,
    different: index.m203 ?? null,
    oversized: index.m204 ?? null,
    sha: await api.fingerprint(new TextEncoder().encode('same-bytes')),
    shaAgain: await api.fingerprint(new TextEncoder().encode('same-bytes')),
  };
});
check('SHA-256 is stable for the same bytes', fingerprints.sha === fingerprints.shaAgain && /^[0-9a-f]{64}$/.test(fingerprints.sha));
check('a fingerprinted record says its fingerprint is a full SHA-256', fingerprints.primary?.fingerprintKind === 'sha256-full');
check('the fingerprint matches the file bytes', fingerprints.primary?.fingerprint === fingerprints.sha);
check('a renamed copy of the same bytes points at the original', fingerprints.copy?.duplicateOf === 201, String(fingerprints.copy?.duplicateOf));
check('the copy is still its own gallery row', fingerprints.copy?.mediaId === 202);
check('different bytes under the same filename are not merged', fingerprints.different?.duplicateOf === null);
check('changed bytes keep a new fingerprint', fingerprints.different?.fingerprint !== fingerprints.primary?.fingerprint);

/* ---- 4. an oversized file is not fingerprinted, and says so ---- */
const oversized = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  await api.runScan({ provider: api.fake({ items: [{ mediaId: 301 }], oversizedIds: [301] }), fingerprint: true });
  const record = api.index().m301;
  return { fingerprint: record ? record.fingerprint : 'no-record', kind: record?.fingerprintKind, status: record?.status };
});
check('an unreadable-because-large photo still gets indexed by id', oversized.status === 'indexed');
check('it carries no fingerprint', oversized.fingerprint === null);
check('and it is labelled unavailable, not partial', oversized.kind === 'unavailable', String(oversized.kind));

/* ---- 5. reconciliation: deleted, inaccessible, revoked ---- */
const reconciled = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  const items = [
    { mediaId: 401, dateAdded: 400 },
    { mediaId: 402, dateAdded: 399 },
    { mediaId: 403, dateAdded: 398 },
  ];
  await api.runScan({ provider: api.fake({ items }) });
  const before = Object.keys(api.index()).length;

  // 401 is gone, 402 throws a non-permission error, 403 is fine
  // 401 really is gone from the library; 402 is present but unreadable.
  const result = await api.reconcile({
    provider: api.fake({ items: items.filter((item) => item.mediaId !== 401), missingIds: [402] }),
    batchSize: 10,
  });
  const index = api.index();
  return {
    before,
    result,
    after: Object.keys(index).length,
    gone: index.m401?.status,
    unreadable: index.m402?.status,
    fine: index.m403?.status,
  };
});
check('reconcile reports how much it checked', reconciled.result.checked === 3, String(reconciled.result.checked));
check('a photo the provider no longer has is marked deleted', reconciled.gone === 'deleted', String(reconciled.gone));
check('a photo that cannot be read is marked inaccessible, not deleted', reconciled.unreadable === 'inaccessible', String(reconciled.unreadable));
check('a readable photo stays indexed', reconciled.fine === 'indexed');
check('reconciling deletes no index rows', reconciled.before === reconciled.after, `${reconciled.before}→${reconciled.after}`);

const revokedReconcile = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  const items = [{ mediaId: 501, dateAdded: 500 }];
  await api.runScan({ provider: api.fake({ items }) });
  const result = await api.reconcile({ provider: api.fake({ items, permissionState: 'denied' }) });
  const record = api.index().m501;
  return { result, status: record?.status, errorCode: record?.error?.code ?? null };
});
check('revocation is recorded as revoked, not deleted', revokedReconcile.status === 'revoked', String(revokedReconcile.status));
check('the revoked row keeps the reason code', revokedReconcile.errorCode === 'permission-required');
check('nothing was removed from the index by revocation', revokedReconcile.result.deleted === 0);

/* ---- 6. removing an index row leaves the photo alone ---- */
const removal = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  const items = [{ mediaId: 601, dateAdded: 600, content: 'keep-me' }];
  const provider = api.fake({ items });
  await api.runScan({ provider });
  const existed = Boolean(api.index().m601);
  api.removeRecord(601);
  const stillInGallery = await provider.getItem(601);
  return { existed, afterRemoval: Object.keys(api.index()).length, photoStillThere: stillInGallery?.mediaId === 601 };
});
check('an index row existed before removal', removal.existed === true);
check('removing the row removes it from the index', removal.afterRemoval === 0);
check('the photo itself is untouched in the gallery', removal.photoStillThere === true);

await page.screenshot({ path: `${OUT}/dedupe.png` });
check('no console or page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
await browser.close();

const pass = results.filter((r) => r.startsWith('PASS')).length;
const fail = results.filter((r) => r.startsWith('FAIL')).length;
console.log(results.join('\n'));
console.log(`\nCHECKS: ${results.length}  PASS: ${pass}  FAILS: ${fail}`);
fs.writeFileSync(`${OUT}/results.txt`, results.join('\n'));
process.exit(fail === 0 ? 0 : 1);
