/**
 * Sources & Connections — screenshot walkthrough.
 *
 * Everything captured here is produced by real interaction: the permission
 * outcome is what the browser actually returned, the imported records are real
 * File objects fed through the system picker, and the activity log only contains
 * events the app wrote. No state is faked for a nicer picture.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/sources-review';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 430, height: 932 },
  deviceScaleFactor: 2,
  acceptDownloads: true,
});
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const shot = async (name, full = false) => {
  await page.waitForTimeout(320);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
};

/* ---------- account ---------- */
await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(400);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Nisha Verma');
await page.fill('#email', 'nisha@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(900);

const openSources = async () => {
  await page.locator('.nav-item', { hasText: 'Profile' }).click();
  await page.waitForTimeout(320);
  await page.locator('.list-item', { hasText: 'Sources & connections' }).click();
  await page.waitForTimeout(650);
};

/* ---------- fresh, honest state ---------- */
await openSources();
await shot('01-sources-fresh');

await page.locator('.src-group[data-group="phone"]').scrollIntoViewIfNeeded();
await shot('02-phone-content');

await page.locator('.src-group[data-group="online"]').scrollIntoViewIfNeeded();
await shot('03-online-accounts');

/* ---------- Google Search Activity explainer ---------- */
await page.locator('.src-card[data-source="google-search"]').getByRole('button', { name: /Why not/i }).click();
await page.waitForTimeout(500);
await shot('04-google-search-explainer');
await page.locator('.sheet').getByRole('button', { name: 'Close' }).first().click();
await page.waitForTimeout(300);

/* ---------- permission flow ---------- */
await page.locator('.src-card[data-source="photos"]').getByRole('button', { name: /^Connect$/ }).click();
await page.waitForTimeout(500);
await shot('05-permission-why');
await page.getByRole('button', { name: /Request access/i }).click();
await page.waitForTimeout(700);
await shot('06-permission-native-required', true);
await page.locator('.sheet').getByRole('button', { name: 'Close' }).first().click();
await page.waitForTimeout(350);

/* ---------- a real import ---------- */
await page.setInputFiles('[data-testid="import-documents"]', {
  name: 'lease-agreement.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('Lease agreement for 12 Baker Street. Rent 24000 per month, renewed each March.'),
});
await page.waitForTimeout(1000);
await page.locator('.src-card[data-source="documents"]').scrollIntoViewIfNeeded();
await shot('07-source-connected');

await page.setInputFiles('[data-testid="import-photos"]', {
  name: 'boarding-pass.png',
  mimeType: 'image/png',
  buffer: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
});
await page.waitForTimeout(900);
await page.locator('.src-group[data-group="phone"]').scrollIntoViewIfNeeded();
await shot('08-photos-selected-scope');

/* ---------- link source ---------- */
await page.locator('.src-card[data-source="web-links"]').getByRole('button', { name: /Add a link/i }).click();
await page.waitForTimeout(500);
await page.fill('#src-link-url', 'https://example.com/rental-guide');
await shot('09-link-sheet');
await page.getByRole('button', { name: /Save link/i }).click();
await page.waitForTimeout(900);

/* ---------- activity ---------- */
await page.locator('.src-tab[data-tab="activity"]').click();
await page.waitForTimeout(450);
await shot('10-activity-log', true);

/* ---------- source management ---------- */
await page.locator('.src-tab[data-tab="sources"]').click();
await page.waitForTimeout(300);
await page.locator('.src-card[data-source="documents"]').getByRole('button', { name: /Manage/i }).click();
await page.waitForTimeout(650);
await shot('11-source-detail', true);

await page.getByRole('button', { name: /Delete imported memories/i }).click();
await page.waitForTimeout(450);
await shot('12-delete-confirm');
await page.locator('.sheet').getByRole('button', { name: 'Cancel' }).click();
await page.waitForTimeout(300);
await page.locator('.app-header .icon-btn').first().click();
await page.waitForTimeout(450);

/* ---------- paused state ---------- */
await page.locator('.src-card[data-source="documents"]').getByRole('button', { name: /^Pause$/ }).click();
await page.waitForTimeout(650);
await shot('13-paused');

/* ---------- privacy ---------- */
await page.locator('.src-tab[data-tab="privacy"]').click();
await page.waitForTimeout(500);
await shot('14-privacy', true);
await page.getByRole('button', { name: /Pause all future imports/i }).click();
await page.waitForTimeout(600);
await page.locator('.src-tab[data-tab="sources"]').click();
await page.waitForTimeout(450);
await shot('15-paused-all-banner');
await page.locator('[data-banner="paused-all"]').getByRole('button', { name: /Resume/i }).click();
await page.waitForTimeout(500);

/* ---------- wipe confirmation ---------- */
await page.locator('.src-tab[data-tab="privacy"]').click();
await page.waitForTimeout(350);
await page.getByRole('button', { name: /Delete everything/i }).click();
await page.waitForTimeout(400);
await page.fill('#src-confirm-word', 'DELETE');
await shot('16-wipe-confirm');
await page.locator('.sheet').getByRole('button', { name: 'Cancel' }).click();
await page.waitForTimeout(300);

/* ---------- breakpoints ---------- */
await page.setViewportSize({ width: 360, height: 780 });
await page.waitForTimeout(500);
await page.locator('.src-tab[data-tab="sources"]').click();
await page.waitForTimeout(400);
await shot('17-narrow-360');

await page.setViewportSize({ width: 1280, height: 900 });
await page.waitForTimeout(500);
await shot('18-desktop');

/* ---------- Home tile ---------- */
await page.locator('.app-header .icon-btn').first().click();
await page.waitForTimeout(400);
await page.locator('.nav-item', { hasText: 'Home' }).click();
await page.waitForTimeout(700);
await page.locator('.ov-grid-2').scrollIntoViewIfNeeded();
await shot('19-home-tile');

console.log('shots:', fs.readdirSync(OUT).length);
console.log('errors:', errors.length ? errors : 'none');
await browser.close();
