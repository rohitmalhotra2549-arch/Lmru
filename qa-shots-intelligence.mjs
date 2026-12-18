/**
 * Screenshot review set for the Memory Intelligence Engine (v1.0).
 *
 * Uses the real app: a fresh account, memories typed through the composer, the
 * pipeline run from the dashboard, then the screens the phase added. Nothing is
 * seeded from code and nothing is faked — if the pipeline finds nothing, the
 * screenshots show exactly that.
 *
 *   node qa-shots-intelligence.mjs  →  /home/user/qa/intelligence-review/
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/intelligence-review';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(e.message));

const shot = async (name, full = false) => {
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
  console.log('shot', name);
};

const toTab = async () => {
  for (let i = 0; i < 4; i += 1) {
    if (await page.locator('.nav-item').count()) return;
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

const openIntelligence = async () => {
  await toTab();
  await page.locator('.nav-item', { hasText: 'Home' }).click();
  await page.waitForTimeout(300);
  await page.locator('.qa-tile', { hasText: 'Intelligence' }).click();
  await page.waitForTimeout(800);
};

const tab = async (label) => {
  await page.locator('.src-tab', { hasText: label }).click();
  await page.waitForTimeout(500);
};

const addMemory = async (title, content) => {
  await toTab();
  await page.locator('.nav-item', { hasText: 'Home' }).click();
  await page.waitForTimeout(250);
  await page.locator('.qa-tile', { hasText: 'Add a memory' }).click();
  await page.waitForTimeout(400);
  await page.locator('.choice', { hasText: 'Write a note' }).first().click();
  await page.waitForTimeout(400);
  await page.fill('#mem-title', title);
  await page.fill('#mem-content', content);
  await page.locator('.screen-body button.btn-primary').last().click();
  await page.waitForTimeout(900);
};

/* ---------- fresh account ---------- */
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

/* ---------- empty states ---------- */
await openIntelligence();
await shot('01-empty-dashboard', true);
await tab('Entities');
await shot('02-empty-entities');
await tab('Queue');
await shot('03-empty-queue');
await page.locator('.app-header .icon-btn[aria-label="Knowledge graph"]').click();
await page.waitForTimeout(700);
await shot('04-empty-graph');

/* ---------- real memories ---------- */
await addMemory(
  'TrainConnect call with Rahul',
  'Discussed the TrainConnect app with Rahul on 12 December. He wants the timetable view first and a demo before the board review.',
);
await addMemory(
  'Priya feedback on TrainConnect',
  'Met Priya about the TrainConnect app on 12 December. She asked for a bigger timetable button and sent the accessibility notes.',
);
await addMemory(
  'Insurance policy renewal',
  'Policy number AB-9931. Renewal is due on 4 March 2026. Agent: Meera at the Ludhiana branch office.',
);
await addMemory(
  'Passport appointment',
  'Passport renewal appointment at the Regional Passport Office on 20 January 2026. Carry the old passport and two photos.',
);

/* ---------- dashboard ---------- */
await openIntelligence();
await page.locator('.btn', { hasText: 'Process memories' }).click();
await page.waitForTimeout(1500);
await shot('05-dashboard-filled', true);
await page.fill('.intel-search', 'TrainConnect');
await page.waitForTimeout(700);
await shot('06-search-index');
await page.fill('.intel-search', '');

await tab('Entities');
await shot('07-entities', true);

await tab('Links');
await shot('08-connections', true);

await tab('Facts');
await shot('09-facts');

await tab('Queue');
await shot('10-queue');

/* ---------- graph ---------- */
await page.locator('.app-header .icon-btn[aria-label="Knowledge graph"]').click();
await page.waitForTimeout(900);
await shot('11-graph');
await page.locator('.graph-node[aria-label^="person:"]').first().click();
await page.waitForTimeout(500);
await shot('12-graph-entity', true);
await page.locator('.graph-node[aria-label^="memory:"]').first().click();
await page.waitForTimeout(500);
await shot('13-graph-memory', true);
const edge = page.locator('.graph-edge-hit').first();
if (await edge.count()) {
  await edge.click({ force: true });
  await page.waitForTimeout(500);
  await shot('14-graph-why-connected', true);
}

/* ---------- memory detail ---------- */
await toTab();
await page.locator('.nav-item', { hasText: 'Memories' }).click();
await page.waitForTimeout(600);
await page.locator('.memory-card, .m-card, .card', { hasText: 'TrainConnect call with Rahul' }).first().click();
await page.waitForTimeout(800);
await shot('15-memory-detail-intelligence', true);

/* ---------- mobile & desktop ---------- */
await page.setViewportSize({ width: 360, height: 800 });
await openIntelligence();
await shot('16-mobile-dashboard', true);
await page.locator('.app-header .icon-btn[aria-label="Knowledge graph"]').click();
await page.waitForTimeout(900);
await shot('17-mobile-graph');

await page.setViewportSize({ width: 1280, height: 900 });
await openIntelligence();
await shot('18-desktop-dashboard');
await page.locator('.app-header .icon-btn[aria-label="Knowledge graph"]').click();
await page.waitForTimeout(900);
await shot('19-desktop-graph');

console.log(`\nconsole errors: ${errors.length}`);
if (errors.length) console.log(errors.slice(0, 5).join('\n'));
await browser.close();
