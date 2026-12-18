import { chromium } from 'playwright';
import fs from 'node:fs';
const OUT = '/home/user/qa/home';
fs.mkdirSync(OUT, { recursive: true });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const p = await ctx.newPage();
const errors = [];
p.on('pageerror', (e) => errors.push(e.message));
await p.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await p.evaluate(() => localStorage.clear());
await p.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await p.reload({ waitUntil: 'networkidle' });
await p.waitForTimeout(400);
await p.getByRole('button', { name: 'Create an account' }).click();
await p.fill('#name', 'Nisha'); await p.fill('#email', 'nisha@example.com'); await p.fill('#password', 'secret1');
await p.getByRole('button', { name: 'Create account' }).click();
await p.waitForTimeout(800);
// simulate "start clean": wipe the seeded demo rows but keep the session
await p.evaluate(() => {
  localStorage.setItem('lmru.qa.memories', '[]');
  localStorage.setItem('lmru.qa.reminders', '[]');
  localStorage.setItem('lmru.qa.notifications', '[]');
});
await p.reload({ waitUntil: 'networkidle' });
await p.waitForTimeout(900);
await p.screenshot({ path: `${OUT}/12-empty-home.png`, fullPage: true });
console.log('empty states visible:',
  await p.locator('.brief-empty').count(),
  await p.locator('.empty').count());
console.log('errors', errors);
await b.close();
