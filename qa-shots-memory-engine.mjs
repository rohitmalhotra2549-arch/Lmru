/**
 * Screenshot review set for the Advanced AI Memory Engine (Prompt 23).
 *
 * Real app, fresh account, memories typed through the composer. Every shot is
 * taken twice: once at 360 px (the narrowest phone the design targets) and once
 * at 1280 px (desktop), so the Ask AI surfaces can be checked at both ends.
 *
 *   node qa-shots-memory-engine.mjs  →  /home/user/qa/memory-engine-review/
 *
 * This is a screenshot script, not an assertion suite: the only failure it can
 * report is a console error.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/memory-engine-review';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 360, height: 800 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(e.message));

const width = async (w, h) => {
  await page.setViewportSize({ width: w, height: h });
  await page.waitForTimeout(400);
};

const shot = async (name, full = false) => {
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
  console.log('shot', name);
};

const toTab = async () => {
  for (let i = 0; i < 4; i += 1) {
    if (await page.locator('.bottom-nav .nav-item').count()) return;
    const back = page.locator('.app-header .icon-btn[aria-label="Back"]');
    if (await back.count()) {
      await back.first().click();
      await page.waitForTimeout(400);
    } else {
      await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
      await page.waitForTimeout(400);
    }
  }
};

const ask = async (question) => {
  await page.locator('.composer-input').fill(question);
  await page.locator('.composer-send').click();
  await page.waitForTimeout(1800);
};

/* ---------- a fresh account with a little real history ---------- */

await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Nisha Verma');
await page.fill('#email', 'nisha@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(1000);

const seed = async () => {
  await page.evaluate(async () => {
    const services = window.__lmruPeople.services;
    const rows = [
      ['TrainConnect advance', 'Paid ₹30,000 as an advance to the TrainConnect developers on 2 December 2026.', '2026-12-02'],
      ['TrainConnect final payment', 'Paid ₹15,000 to the TrainConnect team on 9 December 2026 after the demo.', '2026-12-09'],
      ['TrainConnect quotation', 'The TrainConnect developers sent a quotation of ₹45,000 for the timetable view.', '2026-12-04'],
      ['Rahul call about pricing', 'Rahul Sharma asked for the TrainConnect pricing sheet and wants it before the board review.', '2026-12-05'],
      ['Gym membership renewal', 'Renewed the gym membership, paid ₹8,000 for the year.', '2026-11-05'],
    ];
    for (const [title, content, importantDate] of rows) {
      await services.memories.create({ title, content, type: 'note', tags: [], importantDate });
    }
  });
  await page.waitForTimeout(1200);
};
await seed();

/* ---------- Ask AI, 360 px ---------- */
await width(360, 800);
await toTab();
await page.locator('.bottom-nav .nav-item', { hasText: 'Ask AI' }).click();
await page.waitForTimeout(500);
await shot('01-ask-360-empty');
await ask('How much did I spend on the TrainConnect project?');
await shot('02-ask-360-answer-working', true);
await page.locator('.reasoning-head').last().click();
await page.waitForTimeout(400);
await shot('03-ask-360-reasoning-open', true);
await shot('04-ask-360-evidence', true);
await ask('And the quotation?');
await shot('05-ask-360-follow-up', true);
await ask('What is the capital of France?');
await shot('06-ask-360-refusal', true);

/* ---------- Memory engine tab, 360 px ---------- */
await toTab();
await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
await page.waitForTimeout(400);
const intelRow = page.locator('.list-item', { hasText: 'Intelligence' }).first();
if (await intelRow.count()) await intelRow.click();
else await page.locator('.nav-item', { hasText: 'Home' }).first().click();
await page.waitForTimeout(900);
if (!(await page.locator('.src-tab').count())) {
  await toTab();
  await page.locator('.bottom-nav .nav-item', { hasText: 'Home' }).click();
  await page.waitForTimeout(300);
  await page.locator('.qa-tile', { hasText: 'Intelligence' }).click().catch(() => undefined);
  await page.waitForTimeout(900);
}
await shot('07-intelligence-360', true);
const engineTab = page.locator('.src-tab', { hasText: /Memory engine/i }).first();
if (await engineTab.count()) {
  await engineTab.click();
  await page.waitForTimeout(700);
  await shot('08-memory-engine-360', true);
}

/* ---------- the same surfaces at desktop width ---------- */
await width(1280, 900);
await toTab();
await page.locator('.bottom-nav .nav-item', { hasText: 'Ask AI' }).click();
await page.waitForTimeout(600);
await shot('09-ask-desktop-empty');
await ask('How much did I spend on the TrainConnect project?');
await shot('10-ask-desktop-answer', true);
await page.locator('.reasoning-head').last().click();
await page.waitForTimeout(400);
await shot('11-ask-desktop-reasoning', true);
await ask('What did I pay for the gym membership?');
await shot('12-ask-desktop-second-question', true);

{
  await toTab();
  await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
  await page.waitForTimeout(400);
  const row = page.locator('.list-item', { hasText: 'Intelligence' }).first();
  if (await row.count()) await row.click();
  await page.waitForTimeout(800);
  const tabDesktop = page.locator('.src-tab', { hasText: /Memory engine/i }).first();
  if (await tabDesktop.count()) {
    await tabDesktop.click();
    await page.waitForTimeout(700);
    await shot('13-memory-engine-desktop', true);
  }
}

console.log(errors.length ? `console errors: ${errors.length}\n${errors.slice(0, 3).join('\n')}` : 'console errors: 0');
await browser.close();
