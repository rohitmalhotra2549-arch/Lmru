import { chromium } from 'playwright';
import { seedFixture } from './qa-fixtures.mjs';
import fs from 'node:fs';

const OUT = '/home/user/qa/shots';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const shot = async (name) => {
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log('shot', name);
};
const tab = async (label) => {
  await page.locator('.nav-item', { hasText: label }).click();
  await page.waitForTimeout(250);
};
const back = async () => {
  await page.getByRole('button', { name: 'Back' }).first().click();
  await page.waitForTimeout(250);
};

await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.waitForTimeout(600);

// clear any prior state so we start at onboarding
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(600);
await shot('01-onboarding-1');

for (let i = 0; i < 3; i++) await page.getByRole('button', { name: 'Continue' }).click();
await shot('04-onboarding-4');
await page.getByRole('button', { name: 'Get started' }).click();
await shot('05-auth');

await page.fill('#email', 'demo@lmru.app');
await page.fill('#password', 'demo1234');
await page.getByRole('button', { name: 'Sign in' }).click();
await page.waitForTimeout(900);
// P29: the sample library is gone; the tour uses the suite's own sandbox corpus.
await seedFixture(page);
await shot('06-home');

await tab('Memories');
await shot('07-memories');

await page.locator('.mem-row').first().click();
await shot('08-memory-detail');
await page.getByRole('button', { name: 'Edit' }).first().click();
await shot('09-edit-sheet');
await page.getByRole('button', { name: 'Close' }).click();
await page.getByRole('button', { name: 'Delete memory' }).click();
await shot('10-delete-confirm');
await page.getByRole('button', { name: 'Cancel' }).click();
await back();

await tab('Profile');
await page.locator('.list-item', { hasText: 'Reminders' }).click();
await page.waitForTimeout(300);
await shot('11-reminders');
await page.locator('.rm-hero-actions').getByRole('button', { name: /Add reminder/ }).click();
await shot('12-add-reminder');
await page.fill('#rem-title', 'QA reminder');
const soon = new Date(Date.now() + 86_400_000);
const qaPad = (n) => String(n).padStart(2, '0');
await page.fill('#rem-date', `${soon.getFullYear()}-${qaPad(soon.getMonth() + 1)}-${qaPad(soon.getDate())}`);
await page.fill('#rem-time', '09:00');
await page.getByRole('button', { name: 'Set reminder' }).click();
await page.waitForTimeout(800);
await shot('13-reminders-after-add');
await page.locator('.rm-switch').click();
await page.waitForTimeout(500);
await shot('13b-tasks');
await back();

await back();
await tab('Profile');
await shot('14-profile');
await page.locator('.list-item', { hasText: 'Settings' }).click();
await shot('15-settings');
await back();

await tab('Home');
await page.fill('.ask-input', 'When is the dentist appointment?');
await page.locator('.ask-send').click();
await page.waitForTimeout(900);
await shot('16-ask-answer');
await back();

// Notifications has its own header icon; the first icon is Search.
await page.locator('.home-head-actions .icon-btn[aria-label*="Notification"]').first().click();
await page.waitForTimeout(350);
await shot('17-notifications');
await back();

await page.locator('.nav-fab-float').click();
await page.waitForTimeout(400);
await shot('18-quick-capture');
await page.locator('.qc-more').click();
await page.waitForTimeout(400);
await shot('18b-add-memory');
await page.locator('.choice', { hasText: 'Write a note' }).click();
await page.waitForTimeout(400);
await page.fill('#mem-title', 'QA test memory');
await page.fill('#mem-content', 'Created during an automated QA pass. Not a real memory.');
await page.fill('#mem-tags', 'qa, test');
await page.getByRole('button', { name: /Save memory/ }).click();
await page.waitForTimeout(800);
await shot('19-home-after-save');

// mobile-narrow check
await page.setViewportSize({ width: 360, height: 780 });
await page.waitForTimeout(400);
await shot('20-narrow-home');

// desktop check (centered shell)
await page.setViewportSize({ width: 1280, height: 900 });
await page.waitForTimeout(400);
await shot('21-desktop-home');

fs.writeFileSync('/home/user/qa/errors.txt', errors.join('\n') || 'no console errors');
console.log('ERRORS:', errors.length);
console.log(errors.join('\n'));
await browser.close();
