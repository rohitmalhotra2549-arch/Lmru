/**
 * qa-gallery-scanner.mjs — P27, scan lifecycle.
 *
 * What this suite is really testing is honesty under interruption. A scan that is
 * paused, cancelled, revoked or vault-locked must stop at a page boundary, keep
 * what it finished, and say which of those things happened — never "complete".
 */

import { chromium } from 'playwright';
import { openGalleryCoreHarness } from './qa-gallery-harness.mjs';
import fs from 'node:fs';

const OUT = '/home/user/qa/gallery-scanner';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));
const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
};

// A fresh browser context is the isolated storage boundary; no destructive
// localStorage clearing/reload is needed before the scanner tests.
await openGalleryCoreHarness(page);

/* ---- 1. empty gallery ---- */
const empty = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  api.saveScanState({ status: 'idle', cursor: null });
  const provider = api.fake({ items: [] });
  const summary = await api.runScan({ provider });
  return { summary, index: Object.keys(api.index()).length, state: api.scanState() };
});
check('empty gallery: the scan completes', empty.summary.status === 'complete', empty.summary.status);
check('empty gallery: nothing is indexed', empty.index === 0);
check('empty gallery: the state says complete, not partial', empty.state.status === 'complete');

/* ---- 2. initial scan ---- */
const initial = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  api.saveScanState({ status: 'idle', cursor: null });
  const items = Array.from({ length: 120 }, (_, i) => ({ mediaId: 1000 + i, dateAdded: 1_700_000_000 + i }));
  const summary = await api.runScan({ provider: api.fake({ items }), pageSize: 50 });
  const index = api.index();
  const records = Object.values(index);
  return {
    summary,
    count: Object.keys(index).length,
    allIndexed: records.every((r) => r.status === 'indexed'),
    everyHasUri: records.every((r) => String(r.contentUri).startsWith('content://')),
    state: api.scanState(),
  };
});
check('initial scan: completes', initial.summary.status === 'complete', initial.summary.status);
check('initial scan: 120 items discovered', initial.summary.itemsDiscovered === 120, String(initial.summary.itemsDiscovered));
check('initial scan: 120 rows in the index', initial.count === 120, String(initial.count));
check('initial scan: every row is readable', initial.allIndexed);
check('initial scan: every row keeps its content URI', initial.everyHasUri);
check('initial scan: the state records the last scan time', Boolean(initial.state.lastScanAt));

/* ---- 3. partial scan, then resume ---- */
const partial = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  api.saveScanState({ status: 'idle', cursor: null });
  const items = Array.from({ length: 120 }, (_, i) => ({ mediaId: 2000 + i, dateAdded: 1_700_000_000 + i }));
  const provider = api.fake({ items });
  const first = await api.runScan({ provider, pageSize: 50, maxItems: 50 });
  const afterFirst = { count: Object.keys(api.index()).length, state: api.scanState() };
  const second = await api.runScan({ provider, pageSize: 50 });
  const afterSecond = { count: Object.keys(api.index()).length, state: api.scanState() };
  return { first, afterFirst, second, afterSecond };
});
check('a bounded scan reports partial, not complete', partial.first.status === 'partial', partial.first.status);
check('a bounded scan says why it stopped', /limit/i.test(partial.first.blockedReason ?? ''), String(partial.first.blockedReason));
check('a bounded scan keeps what it read', partial.afterFirst.count === 50, String(partial.afterFirst.count));
check('a bounded scan stores a cursor to resume from', Boolean(partial.afterFirst.state.cursor));
check('resuming finishes the rest', partial.second.status === 'complete', partial.second.status);
check('resuming does not re-read the first page', partial.second.itemsDiscovered === 70, String(partial.second.itemsDiscovered));
check('after resume every photo is indexed once', partial.afterSecond.count === 120, String(partial.afterSecond.count));

/* ---- 4. pause ---- */
const paused = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  api.pauseScan();
  const items = Array.from({ length: 10 }, (_, i) => ({ mediaId: 3000 + i }));
  const blocked = await api.runScan({ provider: api.fake({ items }) });
  const countWhilePaused = Object.keys(api.index()).length;
  api.resumeScan();
  const after = await api.runScan({ provider: api.fake({ items }) });
  return { blocked, countWhilePaused, after, control: api.scanControl() };
});
check('a paused app refuses to scan', paused.blocked.status === 'paused', paused.blocked.status);
check('the refusal explains it is paused', /paused/i.test(paused.blocked.blockedReason ?? ''), String(paused.blocked.blockedReason));
check('nothing was indexed while paused', paused.countWhilePaused === 0);
check('resuming allows the scan again', paused.after.status === 'complete', paused.after.status);

/* ---- 5. cancel mid-scan ---- */
const cancelled = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  const items = Array.from({ length: 200 }, (_, i) => ({ mediaId: 4000 + i, dateAdded: 1_700_000_000 + i }));
  const base = api.fake({ items });
  const queriedCursors = [];
  const provider = {
    ...base,
    async queryPage(cursor, limit) {
      queriedCursors.push(cursor);
      return base.queryPage(cursor, limit);
    },
  };
  const summary = await api.runScan({
    provider,
    pageSize: 50,
    onProgress: () => {
      if (Object.keys(api.index()).length >= 50) api.cancelScan();
    },
  });
  const countAtCancel = Object.keys(api.index()).length;
  const stateAtCancel = api.scanState();
  const resumed = await api.runScan({ provider, pageSize: 50 });
  return {
    summary,
    countAtCancel,
    stateAtCancel,
    resumed,
    finalCount: Object.keys(api.index()).length,
    finalState: api.scanState(),
    queriedCursors,
  };
});
check('a cancelled scan reports cancelled', cancelled.summary.status === 'cancelled', cancelled.summary.status);
check('a cancelled scan stopped at a committed page boundary', cancelled.countAtCancel === 50, String(cancelled.countAtCancel));
check('a cancelled scan keeps its cursor', Boolean(cancelled.stateAtCancel.cursor));
check('restarting after cancel resumes from the saved cursor', cancelled.queriedCursors[1] === cancelled.stateAtCancel.cursor, `${cancelled.queriedCursors[1]} vs ${cancelled.stateAtCancel.cursor}`);
check('the resumed scan discovers only the remaining 150 items', cancelled.resumed.itemsDiscovered === 150, String(cancelled.resumed.itemsDiscovered));
check('the resumed scan does not re-index the committed first page', cancelled.resumed.itemsSkipped === 0, String(cancelled.resumed.itemsSkipped));
check('the resumed scan completes and indexes every item once', cancelled.resumed.status === 'complete' && cancelled.finalCount === 200, `${cancelled.resumed.status}, ${cancelled.finalCount}`);
check('page count remains cumulative across cancellation', cancelled.finalState.pagesProcessed === 4, String(cancelled.finalState.pagesProcessed));

/* ---- 6. permission withdrawn mid-scan ---- */
const revoked = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  const items = Array.from({ length: 200 }, (_, i) => ({ mediaId: 5000 + i, dateAdded: 1_700_000_000 + i }));
  const provider = api.fake({ items, revokeAfterPages: 1 });
  const summary = await api.runScan({ provider, pageSize: 50 });
  return { summary, count: Object.keys(api.index()).length };
});
check('losing permission mid-scan stops the scan', revoked.summary.status === 'partial', revoked.summary.status);
check('the stop reason names the withdrawal', /withdrawn/i.test(revoked.summary.blockedReason ?? ''), String(revoked.summary.blockedReason));
check('the error carries permission-required', revoked.summary.errors.some((e) => e.code === 'permission-required'));
check('what was read before the withdrawal is kept', revoked.count === 50, String(revoked.count));

/* ---- 7. a provider that fails ---- */
const failed = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  const summary = await api.runScan({ provider: api.fake({ items: [{ mediaId: 6001 }], failFirstQuery: true }) });
  return { summary, count: Object.keys(api.index()).length };
});
check('a provider failure does not crash the scan', failed.summary.status === 'partial', failed.summary.status);
check('a provider failure is reported, not hidden', failed.summary.errors.length === 1);
check('a failed scan indexes nothing', failed.count === 0);

/* ---- 8. permission denied before the scan starts ---- */
const denied = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  api.resetScanControl();
  api.clearIndex();
  const summary = await api.runScan({ provider: api.fake({ items: [{ mediaId: 7001 }], permissionState: 'denied' }) });
  return { summary, count: Object.keys(api.index()).length };
});
check('no permission: the scan is blocked', denied.summary.status === 'blocked', denied.summary.status);
check('no permission: nothing is queried or indexed', denied.count === 0);
check('no permission: the reason says access was not granted', /not been granted/i.test(denied.summary.blockedReason ?? ''), String(denied.summary.blockedReason));

/* ---- 9. vault locked ---- */
const vault = await page.evaluate(async () => {
  const api = window.__lmruGallery;
  const security = window.__lmruSecurity.security;
  api.resetScanControl();
  api.clearIndex();
  const items = Array.from({ length: 20 }, (_, i) => ({ mediaId: 8000 + i }));
  await api.runScan({ provider: api.fake({ items }) });
  const beforeLock = Object.keys(api.index()).length;
  await security.createVaultWithPassphrase('gallery-test-pass');
  security.lockVault('manual');
  const locked = api.vaultLocked();
  const indexWhileLocked = Object.keys(api.index()).length;
  const blocked = await api.runScan({ provider: api.fake({ items }) });
  security.unlockVaultWithPassphrase?.('gallery-test-pass');
  const afterUnlock = Object.keys(api.index()).length;
  return { beforeLock, locked, indexWhileLocked, blocked, afterUnlock };
});
check('the vault can be locked', vault.locked === true);
check('a locked vault hides the gallery index', vault.indexWhileLocked === 0, String(vault.indexWhileLocked));
check('a locked vault blocks the scan', vault.blocked.status === 'blocked', vault.blocked.status);
check('the block reason names the vault', /vault is locked/i.test(vault.blocked.blockedReason ?? ''), String(vault.blocked.blockedReason));

await page.screenshot({ path: `${OUT}/scanner.png` });
check('no console or page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
await browser.close();

const pass = results.filter((r) => r.startsWith('PASS')).length;
const fail = results.filter((r) => r.startsWith('FAIL')).length;
console.log(results.join('\n'));
console.log(`\nCHECKS: ${results.length}  PASS: ${pass}  FAILS: ${fail}`);
fs.writeFileSync(`${OUT}/results.txt`, results.join('\n'));
process.exit(fail === 0 ? 0 : 1);
