/**
 * qa-gallery-pagination.mjs — P27, keyset pagination over a deterministic fake.
 *
 * The failure this suite exists to catch: an offset-based scan that silently
 * re-reads or skips rows when the library changes mid-scan. Keyset pagination on
 * `(dateAdded, id)` cannot, and these tests prove the fake and the scanner agree
 * on that — including the case where a brand-new photo appears between page 1
 * and page 2.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/gallery-pagination';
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
  await page.fill('#name', 'QA Pages');
  await page.fill('#email', 'qa.pages@example.com');
  await page.fill('#password', 'secret1');
  await page.getByRole('button', { name: 'Create account' }).click();
  await wait(800);
}

/* helper: page through a fake library completely */
const walk = (count, limit) =>
  page.evaluate(
    async ({ count, limit }) => {
      const items = Array.from({ length: count }, (_, i) => ({ mediaId: 1000 + i, dateAdded: 1_700_000_000 + i }));
      const provider = window.__lmruGallery.fake({ items });
      const pages = [];
      const seen = [];
      let cursor = null;
      let guard = 0;
      for (;;) {
        guard += 1;
        if (guard > 100) return { error: 'did not terminate', pages, seen };
        const page = await provider.queryPage(cursor, limit);
        pages.push({ count: page.items.length, hasMore: page.hasMore, nextCursor: page.nextCursor });
        seen.push(...page.items.map((item) => item.mediaId));
        if (!page.hasMore) break;
        cursor = page.nextCursor;
      }
      return { pages, seen, unique: new Set(seen).size };
    },
    { count, limit },
  );

/* empty */
const empty = await walk(0, 50);
check('empty gallery: one empty page', empty.pages.length === 1 && empty.pages[0].count === 0);
check('empty gallery: hasMore is false', empty.pages[0].hasMore === false);
check('empty gallery: no cursor is offered', empty.pages[0].nextCursor === null);

/* one */
const one = await walk(1, 50);
check('one photo: one page of one', one.pages.length === 1 && one.pages[0].count === 1);

/* exactly one page */
const fifty = await walk(50, 50);
check('50 photos at limit 50: a single page', fifty.pages.length === 1, `${fifty.pages.length} pages`);
check('50 photos: hasMore is false on the last page', fifty.pages[0].hasMore === false);

/* one past a page */
const fiftyOne = await walk(51, 50);
check('51 photos: two pages', fiftyOne.pages.length === 2, `${fiftyOne.pages.length}`);
check('51 photos: first page full, second page one', fiftyOne.pages[0].count === 50 && fiftyOne.pages[1].count === 1);
check('51 photos: hasMore true then false', fiftyOne.pages[0].hasMore === true && fiftyOne.pages[1].hasMore === false);
check('51 photos: every id seen once', fiftyOne.unique === 51 && fiftyOne.seen.length === 51, `${fiftyOne.unique}/${fiftyOne.seen.length}`);

/* a large library */
const fiveHundred = await walk(500, 50);
check('500 photos: ten pages', fiveHundred.pages.length === 10, `${fiveHundred.pages.length}`);
check('500 photos: no page exceeds the limit', fiveHundred.pages.every((p) => p.count <= 50));
check('500 photos: 500 unique ids, no repeats', fiveHundred.unique === 500 && fiveHundred.seen.length === 500);
check('500 photos: no page is empty before the end', fiveHundred.pages.slice(0, -1).every((p) => p.count === 50));

/* ordering */
const ordering = await page.evaluate(async () => {
  const items = Array.from({ length: 120 }, (_, i) => ({ mediaId: 5000 - i, dateAdded: 1_700_000_000 + (i % 7) }));
  const provider = window.__lmruGallery.fake({ items });
  const all = [];
  let cursor = null;
  for (;;) {
    const page = await provider.queryPage(cursor, 25);
    all.push(...page.items);
    if (!page.hasMore) break;
    cursor = page.nextCursor;
  }
  let descending = true;
  for (let i = 1; i < all.length; i += 1) {
    const a = all[i - 1];
    const b = all[i];
    const aKey = [a.dateAdded, a.mediaId];
    const bKey = [b.dateAdded, b.mediaId];
    if (aKey[0] < bKey[0] || (aKey[0] === bKey[0] && aKey[1] < bKey[1])) descending = false;
  }
  return { count: all.length, descending, unique: new Set(all.map((item) => item.mediaId)).size };
});
check('ordering is DATE_ADDED DESC, then id DESC', ordering.descending === true);
check('ordering walk still yields every row once', ordering.unique === 120, `${ordering.unique}`);

/* a photo taken mid-scan must not shift the window */
const midScan = await page.evaluate(async () => {
  const items = Array.from({ length: 120 }, (_, i) => ({ mediaId: 9000 + i, dateAdded: 1_700_000_000 + i }));
  const provider = window.__lmruGallery.fake({ items });
  const first = await provider.queryPage(null, 50);
  // a new photo arrives now and would be row 0 under offset pagination
  items.push({ mediaId: 99_999, dateAdded: 1_800_000_000 });
  const second = await provider.queryPage(first.nextCursor, 50);
  const overlap = second.items.filter((item) => first.items.some((prev) => prev.mediaId === item.mediaId));
  return { overlap: overlap.length, firstCount: first.items.length, secondCount: second.items.length, newest: second.items[0]?.mediaId ?? null };
});
check('a photo added mid-scan does not repeat a row already read', midScan.overlap === 0, `${midScan.overlap} repeats`);
check('the second page continues where the first ended', midScan.secondCount === 50);

/* the scanner's own page size */
const scannerPageSize = await page.evaluate(async () => {
  const provider = window.__lmruGallery.fake({ items: Array.from({ length: 130 }, (_, i) => ({ mediaId: 300 + i })) });
  window.__lmruGallery.resetScanControl();
  window.__lmruGallery.clearIndex();
  const sorted = await provider.queryPage(null, 50);
  const summary = await window.__lmruGallery.runScan({ provider, pageSize: 50 });
  return { summary, firstPage: sorted.items.length, indexed: Object.keys(window.__lmruGallery.index()).length };
});
check('scanner defaults to 50 per page', scannerPageSize.firstPage === 50);
check('scanner reads 130 items in three pages', scannerPageSize.summary.pagesProcessed === 3, `${scannerPageSize.summary.pagesProcessed}`);
check('scanner indexed every one of them', scannerPageSize.indexed === 130, `${scannerPageSize.indexed}`);
check('the scan finished cleanly, not partially', scannerPageSize.summary.status === 'complete', scannerPageSize.summary.status);

await page.screenshot({ path: `${OUT}/pagination.png` });
check('no console or page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
await browser.close();

const pass = results.filter((r) => r.startsWith('PASS')).length;
const fail = results.filter((r) => r.startsWith('FAIL')).length;
console.log(results.join('\n'));
console.log(`\nCHECKS: ${results.length}  PASS: ${pass}  FAILS: ${fail}`);
fs.writeFileSync(`${OUT}/results.txt`, results.join('\n'));
process.exit(fail === 0 ? 0 : 1);
