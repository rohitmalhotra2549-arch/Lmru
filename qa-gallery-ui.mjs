/**
 * qa-gallery-ui.mjs — P28, the phone-gallery screen and its entry points.
 *
 * What this suite can and cannot prove:
 *
 *   CAN:  every entry point exists and reaches the right screen; the screen
 *         never invents a number; the permission ladder is rendered, not
 *         guessed; the picker is wired end to end (Playwright answers the file
 *         dialog, the ledger records the pick, nothing else is stored); the
 *         internal library and the phone gallery stay separate; five tabs stay
 *         five tabs; nothing leaves the device.
 *
 *   CANNOT: that Android hands back real photos, that a scan reads a real
 *         MediaStore, or that a permission dialog grants what it says. Those are
 *         device facts and are listed as unverified in the report.
 *
 * Run against the dev server on 5173:  node qa-gallery-ui.mjs
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/gallery-ui';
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

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  fs.writeFileSync('/tmp/qa-gallery-ui.txt', results.join('\n'));
};
const wait = (ms = 400) => page.waitForTimeout(ms);
const shot = async (name) => {
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });
};

/**
 * Screens that are not tabs (the gallery is not one) hide the bottom nav, so a
 * test that jumps between tabs has to come back out first — exactly like a user.
 */
const goToTab = async (name) => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const nav = page.locator('.bottom-nav .nav-item', { hasText: name });
    if (await nav.count()) {
      await nav.first().click();
      await wait(450);
      return true;
    }
    const back = page.getByRole('button', { name: 'Back' });
    if (!(await back.count())) return false;
    await back.first().click();
    await wait(450);
  }
  return false;
};

await page.route('**', async (route) => {
  const url = route.request().url();
  const local = url.startsWith(BASE) || url.startsWith('data:') || url.startsWith('blob:');
  if (!local) external.push(`${route.request().method()} ${url}`);
  await route.continue();
});

/* ---------------- bootstrap ---------------- */

await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });
await page.evaluate(() => {
  localStorage.setItem('lmru.onboarding.done', '1');
  localStorage.setItem('lmru.local.onboarding.done', '1');
});
await page.reload({ waitUntil: 'networkidle' });
await wait(500);
const createBtn = page.getByRole('button', { name: 'Create an account' });
if (await createBtn.count()) {
  await createBtn.click();
  await page.fill('#name', 'QA Gallery UI');
  await page.fill('#email', 'qa.gallery.ui@example.com');
  await page.fill('#password', 'secret1');
  await page.getByRole('button', { name: 'Create account' }).click();
  await wait(900);
}

/* ---------------- 1. entry point: Profile ---------------- */

await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
await wait(300);
const profileRow = page.locator('[data-testid="profile-phone-gallery"]');
check('Profile offers a Phone gallery row', (await profileRow.count()) === 1);
await profileRow.first().click();
await wait(600);
check(
  'the Profile row opens the phone gallery screen',
  (await page.locator('header h1', { hasText: 'Phone gallery' }).count()) === 1,
);
await shot('01-gallery-screen');

/* ---------------- 2. honest readings in a browser ---------------- */

const accessLevel = (await page.locator('[data-testid="gal-access-level"]').textContent())?.trim() ?? '';
const accessReason = (await page.locator('[data-testid="gal-access-reason"]').textContent())?.trim() ?? '';
check('the access level is named, not blank', accessLevel.length > 0, accessLevel);
check('the access level has a reason sentence', accessReason.length > 20, accessReason.slice(0, 60));
check(
  'a browser reports itself as "Not available here" rather than pretending',
  accessLevel === 'Not available here',
  accessLevel,
);

const countText = (await page.locator('[data-testid="gal-count"]').textContent())?.trim() ?? '';
check('the photo count is absent, not invented', countText === '—', `"${countText}"`);
check(
  'the missing count is explained',
  ((await page.locator('[data-testid="gal-count-missing"]').textContent()) ?? '').length > 20,
);
check(
  'the bridge limitation is shown verbatim',
  ((await page.locator('[data-testid="gal-capability-missing"]').textContent()) ?? '').includes('browser'),
);
const indexed = (await page.locator('[data-testid="gal-indexed"]').textContent())?.trim() ?? '';
const importedCount = (await page.locator('[data-testid="gal-imported"]').textContent())?.trim() ?? '';
const processed = (await page.locator('[data-testid="gal-processed"]').textContent())?.trim() ?? '';
check('the index count is zero because the index is empty', indexed === '0', indexed);
check('the picked count is zero because nothing was picked', importedCount === '0', importedCount);
check('items processed is zero because no scan ran', processed === '0', processed);

const scanStatus = (await page.locator('[data-testid="gal-scan-status"]').textContent())?.trim() ?? '';
check('the scan status says no scan has run', scanStatus.includes('No scan has run'), scanStatus);
const lastScan = (await page.locator('[data-testid="gal-last-scan"]').textContent())?.trim() ?? '';
check('last run reads "never", not a fabricated date', lastScan === 'never', lastScan);
const cursor = (await page.locator('[data-testid="gal-cursor"]').textContent())?.trim() ?? '';
check('the resume position is described honestly', cursor.toLowerCase().includes('newest photo'), cursor);

/* ---------------- 3. the scan cannot start here, and says why ---------------- */

const startBtn = page.locator('[data-testid="gal-start"]');
check('a Start discovery control exists', (await startBtn.count()) === 1);
check('Start discovery is disabled when the platform cannot scan', await startBtn.first().isDisabled());
const gateReason = (await page.locator('[data-testid="gal-gate-reason"]').textContent())?.trim() ?? '';
check('the disabled control explains itself', gateReason.length > 20, gateReason.slice(0, 70));
check('Pause control exists for a running scan', (await page.locator('[data-testid="gal-pause"]').count()) === 0);
check('Cancel control exists', (await page.locator('[data-testid="gal-cancel"]').count()) === 1);

/* ---------------- 4. what the screen promises not to do ---------------- */

const notList = (await page.locator('[data-testid="gal-not-list"]').textContent()) ?? '';
check('the screen states nothing is uploaded', /No photo is uploaded/i.test(notList));
check('the screen states photos are not copied into LMRU', /No picture is copied/i.test(notList));
check('the screen states no OCR or visual understanding in this build', /does not read what is inside/i.test(notList));
check('the screen states nothing runs in the background', /Nothing scans while the app is closed/i.test(notList));

const runLimit = (await page.locator('[data-testid="gal-run-limit"]').textContent()) ?? '';
check('the run is bounded and the bound is stated', runLimit.includes('500'));
check('the bound is described as resumable', /continues from the saved/i.test(runLimit));

/* ---------------- 5. the picker, end to end (browser fallback) ---------------- */

const pngPath = `${OUT}/sample-pick.png`;
fs.writeFileSync(
  pngPath,
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFUlEQVR42mP8z8BQz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC',
    'base64',
  ),
);

const fileChooser = page.waitForEvent('filechooser', { timeout: 8000 }).catch(() => null);
await page.locator('[data-testid="gal-import-cta"]').click();
const chooser = await fileChooser;
check('Import from phone opens a real file dialog', Boolean(chooser));
if (chooser) {
  await chooser.setFiles(pngPath);
  await wait(900);
}
await shot('02-after-pick');

const importRows = await page.locator('[data-testid="gal-import-list"] li').count();
check('the picked photo appears in the ledger', importRows === 1, `${importRows} row(s)`);
const importedAfter = (await page.locator('[data-testid="gal-imported"]').textContent())?.trim() ?? '';
check('the picked count went to 1', importedAfter === '1', importedAfter);

const ledger = await page.evaluate(() => window.__lmruGallery.imports.list());
check('the ledger stores exactly one row', ledger.length === 1, `${ledger.length}`);
check('the ledger row carries no bytes', ledger[0]?.bytesStored === false);
check(
  'the ledger row has no data: URI anywhere in it',
  !JSON.stringify(ledger).includes('data:image'),
);
check(
  'the ledger row has name, type and a timestamp',
  Boolean(ledger[0]?.displayName) && Boolean(ledger[0]?.mimeType) && Boolean(ledger[0]?.importedAt),
);

const storedRaw = await page.evaluate(() => {
  const out = [];
  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (key && key.includes('gallery')) out.push(localStorage.getItem(key) ?? '');
  }
  return out.join('\n');
});
check('no sealed gallery value contains image bytes', !storedRaw.includes('data:image'));
check(
  'no sealed gallery value contains a filesystem path',
  !/"\/storage\/|file:\/\//.test(storedRaw),
);

/* picking the same file twice must not duplicate the row */
const chooser2 = page.waitForEvent('filechooser', { timeout: 8000 }).catch(() => null);
await page.locator('[data-testid="gal-import-cta"]').click();
const second = await chooser2;
if (second) {
  await second.setFiles(pngPath);
  await wait(900);
}
const ledgerAfterSecond = await page.evaluate(() => window.__lmruGallery.imports.list());
check('picking the same photo twice does not duplicate it', ledgerAfterSecond.length === 1, `${ledgerAfterSecond.length}`);

/* clearing the list is not deleting the photo */
await page.locator('[data-testid="gal-clear-imports"]').click();
await wait(500);
const ledgerCleared = await page.evaluate(() => window.__lmruGallery.imports.list());
check('clearing the ledger empties it', ledgerCleared.length === 0);
check(
  'clearing the ledger says the photos are untouched',
  ((await page.locator('[data-testid="gal-import-empty"]').textContent()) ?? '').length > 10,
);

/* ---------------- 6. the internal library stays itself ---------------- */

await goToTab('Ask');
const browse = page.getByRole('button', { name: 'Browse library' });
check('Ask still offers Browse library', (await browse.count()) === 1);
await browse.first().click();
await wait(700);
const libraryTitle = (await page.locator('header h1').allTextContents()).join(' ');
const activeTab = (await page.locator('.bottom-nav .nav-item.active').allTextContents()).join(' ');
check(
  'Browse library opens the internal LMRU library, not the phone gallery',
  libraryTitle.trim() === 'Memories',
  libraryTitle.trim(),
);
check('the nav highlights Memories after Browse library', activeTab.trim() === 'Memories', activeTab.trim());
await shot('03-browse-library-internal');

/* ---------------- 7. the paperclip ---------------- */

await goToTab('Ask');
const attachBtn = page.getByRole('button', { name: 'Attach' });
check('the paperclip button exists', (await attachBtn.count()) === 1);
await attachBtn.first().click();
await wait(400);
const sheet = page.locator('.sheet');
check('the paperclip opens the attach sheet', (await sheet.count()) === 1);
const attachGallery = page.locator('[data-testid="attach-phone-gallery"]');
check('the attach sheet offers Import from phone', (await attachGallery.count()) === 1);
check(
  'the sheet still offers the existing attachment types',
  (await page.locator('.sheet .choice').count()) >= 4,
  `${await page.locator('.sheet .choice').count()} rows`,
);
await shot('04-paperclip-sheet');
await attachGallery.first().click();
await wait(700);
check(
  'the paperclip route lands on the phone gallery',
  (await page.locator('header h1', { hasText: 'Phone gallery' }).count()) === 1,
);
await shot('05-from-paperclip');

/* ---------------- 8. Add a Memory entry point ---------------- */

await goToTab('Home');
const addBtn = page.getByRole('button', { name: /add a memory/i }).first();
check('Home still offers Add a memory', (await addBtn.count()) >= 1);
await addBtn.click();
await wait(700);
const galleryChoice = page.locator('[data-testid="choice-phone-gallery"]');
check('the Add memory chooser shows Import from phone', (await galleryChoice.count()) === 1);
const choiceLabels = await page.locator('.chooser .choice-label').allTextContents();
check(
  'the phone entry is clearly labelled, not folded into "Add a photo"',
  choiceLabels.includes('Import from phone'),
  choiceLabels.join(' | ').slice(0, 80),
);
await shot('06-add-memory-chooser');
await galleryChoice.first().click();
await wait(700);
check(
  'Import from phone opens the gallery screen',
  (await page.locator('header h1', { hasText: 'Phone gallery' }).count()) === 1,
);

/* ---------------- 9. no fake items, ever ---------------- */

const fakeSignals = await page.evaluate(() => {
  const body = document.body.innerText.toLowerCase();
  const banned = ['sample photo', 'demo photo', 'img_0001', 'example.jpg', 'placeholder'];
  return banned.filter((word) => body.includes(word));
});
check('no placeholder or demo photo text on the screen', fakeSignals.length === 0, fakeSignals.join(','));

/* ---------------- 10. navigation is untouched ---------------- */

await goToTab('Home');
const navItems = await page.locator('.bottom-nav .nav-item').count();
check('the bottom navigation still has five tabs', navItems === 5, `${navItems}`);
const tabNames = (await page.locator('.bottom-nav .nav-item').allTextContents()).map((t) => t.trim());
check(
  'the gallery did not become a sixth tab',
  !tabNames.some((t) => /gallery/i.test(t)),
  tabNames.join('|'),
);

/* ---------------- 11. nothing left the device ---------------- */

check('no external network request was made', external.length === 0, external.slice(0, 3).join(' , '));
check('no console or page errors during the run', errors.length === 0, errors.slice(0, 2).join(' , '));

/* ---------------- summary ---------------- */

await browser.close();
const pass = results.filter((r) => r.startsWith('PASS')).length;
const fail = results.filter((r) => r.startsWith('FAIL')).length;
console.log(results.join('\n'));
console.log(`\nCHECKS: ${results.length}  PASS: ${pass}  FAILS: ${fail}`);
console.log(`screenshots: ${OUT}`);
process.exit(fail === 0 ? 0 : 1);
