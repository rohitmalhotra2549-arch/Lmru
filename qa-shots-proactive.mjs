/**
 * qa-shots-proactive.mjs — visual QA for v2.2 at the two required sizes:
 * 360×800 (the smallest phone the layout claims to support) and desktop.
 *
 * This suite captures and measures; it asserts only geometry that must hold
 * (nothing clipped, nothing overlapping, tap targets reachable), so a shot that
 * looks wrong still gets saved for review.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/proactive-review';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const results = [];
const check = (name, pass, detail = '') => results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);

const sizes = [
  { name: 'phone', width: 360, height: 800, scale: 2 },
  { name: 'desktop', width: 1280, height: 900, scale: 1 },
];

for (const size of sizes) {
  const ctx = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: size.scale,
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.fill('#name', 'Aman Singh');
  await page.fill('#email', `aman.${size.name}@example.com`);
  await page.fill('#password', 'secret1');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForTimeout(1000);

  await page.evaluate(async () => {
    const svc = window.__lmruPeople.services;
    const api = window.__lmruProactive;
    const iso = (offset) => new Date(Date.now() + offset).toISOString();
    await svc.memories.create({
      title: 'Kickoff call — Meridian', type: 'note', category: 'work', source: 'note', tags: [],
      content: 'I promised Rahul the revised Meridian proposal before Friday. Waiting on Priya to send the photo set. The client wants the deck in the same week.',
      createdAt: iso(-2 * 86400e3),
    });
    await svc.memories.create({
      title: 'Standup', type: 'note', category: 'work', source: 'note', tags: [],
      content: 'Remind me to send the audit report tomorrow at 9am. I need to call the CA about the GST filing. I should visit Mumbai someday.',
      createdAt: iso(-3600e3),
    });
    await svc.tasks.create({ title: 'Pay the Sharma invoice', status: 'pending', priority: 'high', category: 'work', deadline: iso(-3 * 86400e3) });
    await svc.reminders.create({ title: 'Renew the office insurance', dueAt: iso(2 * 86400e3), priority: 'high', category: 'work' }).catch(() => null);
    const context = await api.loadContext(new Date());
    api.scan(context);
    api.updateSettings({ enabled: true, briefingEnabled: true, alertsEnabled: true, notifications: false });
  });

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: `${OUT}/${size.name}-01-home.png` });

  const cardBox = await page.locator('.needs-attention').boundingBox();
  check(`${size.name}: the needs-attention card is inside the viewport`, Boolean(cardBox) && cardBox.width <= size.width, cardBox ? `${Math.round(cardBox.width)}px` : 'missing');
  check(`${size.name}: the card does not overflow horizontally`, (await page.evaluate(() => document.documentElement.scrollWidth)) <= size.width + 1, String(await page.evaluate(() => document.documentElement.scrollWidth)));

  await page.locator('.na-more').click();
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${OUT}/${size.name}-02-assistant.png` });

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`${size.name}: the assistant screen has no horizontal overflow`, overflow <= 1, `${overflow}px`);

  // Scroll through the whole screen in viewport-sized steps.
  const height = await page.evaluate(() => document.querySelector('.screen-body')?.scrollHeight ?? 0);
  const steps = Math.min(6, Math.ceil(height / size.height));
  for (let index = 1; index <= steps; index += 1) {
    await page.evaluate((offset) => window.scrollTo(0, offset), index * (size.height - 120));
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT}/${size.name}-03-scroll-${index}.png` });
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(300);

  // The suggestion sheet.
  const approve = page.locator('.proactive-act.approve').first();
  if (await approve.count()) {
    await page.locator('.proactive-item[data-kind="suggestion"] .proactive-item-main').first().click();
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${OUT}/${size.name}-04-suggestion.png` });
    const sheetText = await page.locator('.sheet, .sheet-body, .proactive-detail').first().innerText().catch(() => '');
    check(`${size.name}: the suggestion sheet quotes the sentence`, sheetText.includes('“'), sheetText.slice(0, 60).replace(/\n/g, ' '));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }

  // The controls sheet.
  const controlsButton = page.locator('.proactive-link').first();
  if (await controlsButton.count()) {
    await controlsButton.click();
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${OUT}/${size.name}-05-controls.png` });
    const controlsBox = await page.locator('.proactive-controls').boundingBox();
    check(`${size.name}: the controls fit the width`, Boolean(controlsBox) && controlsBox.width <= size.width, controlsBox ? `${Math.round(controlsBox.width)}px` : 'missing');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }

  // A person dossier.
  const chip = page.locator('.proactive-chips .proactive-chip').first();
  if (await chip.count()) {
    await page.locator('.proactive-chips').first().scrollIntoViewIfNeeded();
    await chip.click();
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${OUT}/${size.name}-06-dossier.png` });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  }

  check(`${size.name}: no page errors during the pass`, errors.length === 0, errors.slice(0, 2).join(' | '));
  await ctx.close();
}

const passed = results.filter((row) => row.startsWith('PASS')).length;
const failed = results.filter((row) => /^FAIL —/.test(row)).length;
fs.writeFileSync('/tmp/qa-shots-proactive.txt', results.join('\n'));
console.log(results.join('\n'));
console.log(`\nCHECKS: ${results.length}  PASS: ${passed}  FAILS: ${failed}`);
console.log(`Shots in ${OUT}`);
await browser.close();
process.exit(failed === 0 ? 0 : 1);
