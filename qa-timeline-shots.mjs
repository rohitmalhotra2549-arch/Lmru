import { chromium } from 'playwright';
import fs from 'node:fs';
const OUT = '/home/user/qa/timeline-review';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', e => errs.push(e.message));
page.on('console', m => m.type() === 'error' && errs.push(m.text()));
await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(400);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Nisha Kaur');
await page.fill('#email', 'nisha@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(900);
await page.evaluate(() => {
  const now = new Date();
  const day = (o, h = 10) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + o, h, 0, 0).toISOString();
  const memory = (over) => ({ id: `m_${Math.random().toString(36).slice(2, 9)}`, title: '', content: '', type: 'note', tags: [], isPinned: false, isFavorite: false, isImportant: false, isDemo: false, createdAt: day(-3), updatedAt: day(-3), ...over });
  const memories = [
    memory({ title: 'Laptop warranty', content: 'Three-year extended warranty from Croma. Keep the invoice with the box.', category: 'purchases', tags: ['electronics','warranty'], memoryDate: day(-2), importantDate: day(200), importantDateLabel: 'Warranty expires', isImportant: true }),
    memory({ title: 'Extended warranty card', content: 'Warranty card scanned at the counter.', type: 'photo', category: 'purchases', tags: ['warranty'], memoryDate: day(-2) }),
    memory({ title: 'Goa trip booking', content: 'Flight + hotel confirmation for the December break.', type: 'link', category: 'travel', tags: ['travel','goa'], url: 'https://example.com/booking/goa', memoryDate: day(20) }),
    memory({ title: 'Dentist appointment', content: 'Cleaning and check-up at Smile Care.', type: 'event', category: 'dates', tags: ['health'], importantDate: day(3), importantDateLabel: 'Dentist appointment' }),
    memory({ title: 'Q4 report', content: 'Draft circulated to the team.', category: 'work', tags: ['office'], memoryDate: day(-40) }),
    memory({ title: 'Passport scan', content: 'Front and back pages.', category: 'documents', documentName: 'passport.pdf', memoryDate: day(-400) }),
    memory({ title: 'Coffee with Riya', content: 'Caught up at the new cafe on Ferozepur Road.', category: 'people', tags: ['friends'], memoryDate: day(-1) }),
    memory({ title: 'Idea scribbled at the airport', content: 'No date written on this one.', category: 'notes', tags: ['ideas'], createdAt: day(-6), updatedAt: day(-6) }),
  ];
  const reminders = [
    { id: 'r_water', title: 'Pay water bill', description: 'Municipal bill for November.', dueAt: day(-3), frequency: 'once', status: 'active', isDemo: false, createdAt: day(-10) },
    { id: 'r_insurance', title: 'Renew insurance', description: 'Two-wheeler policy renewal.', dueAt: day(10), frequency: 'yearly', status: 'active', isDemo: false, createdAt: day(-5) },
    { id: 'r_timesheet', title: 'Submit timesheet', dueAt: day(-5), frequency: 'weekly', status: 'completed', completedAt: day(-5), isDemo: false, createdAt: day(-12) },
  ];
  localStorage.setItem('lmru.qa.memories', JSON.stringify(memories));
  localStorage.setItem('lmru.qa.reminders', JSON.stringify(reminders));
});
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(800);
await page.locator('.bottom-nav .nav-item', { hasText: 'Timeline' }).click();
await page.waitForTimeout(700);

const shot = async (name) => { await page.waitForTimeout(350); await page.screenshot({ path: `${OUT}/${name}.png` }); };
await shot('01-top');
// scroll segments
for (let i = 1; i <= 4; i++) {
  await page.locator('.screen').evaluate((el, n) => (el.scrollTop = n * 620), i);
  await shot(`02-scroll-${i}`);
}
await page.locator('.screen').evaluate(el => (el.scrollTop = 0));
// search open
await page.getByRole('button', { name: 'Search timeline' }).click();
await page.fill('.tlx-search-input', 'warranty');
await page.waitForTimeout(400);
await shot('03-search');
await page.fill('.tlx-search-input', '');
await page.getByRole('button', { name: 'Search timeline' }).click();
// week
await page.locator('.tlx-seg-btn', { hasText: 'Week' }).click();
await page.waitForTimeout(400);
await shot('04-week');
await page.locator('.screen').evaluate(el => (el.scrollTop = 420));
await shot('05-week-scroll');
// day
await page.locator('.tlx-seg-btn', { hasText: 'Day' }).click();
await page.waitForTimeout(400);
await page.locator('.screen').evaluate(el => (el.scrollTop = 0));
await shot('06-day');
// detail
await page.locator('.tlx-seg-btn', { hasText: 'Month' }).click();
await page.waitForTimeout(400);
await page.locator('.tlx-card', { hasText: 'Laptop warranty' }).first().click();
await page.waitForTimeout(500);
await shot('07-detail');
await page.locator('.tlx-detail').getByRole('button', { name: 'Edit date' }).click();
await page.waitForTimeout(300);
await shot('08-edit');
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
// upcoming detail
await page.locator('.tlx-up-card').first().click();
await page.waitForTimeout(400);
await shot('09-upcoming-detail');
await page.keyboard.press('Escape');
// empty states: clear data & reload
await page.evaluate(() => { localStorage.removeItem('lmru.qa.memories'); localStorage.removeItem('lmru.qa.reminders'); });
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(700);
await page.locator('.bottom-nav .nav-item', { hasText: 'Timeline' }).click();
await page.waitForTimeout(600);
await shot('10-empty');
// narrow
await page.setViewportSize({ width: 360, height: 780 });
await page.waitForTimeout(400);
await shot('11-empty-narrow');
console.log('errors:', errs);
await browser.close();
