import { chromium } from 'playwright';
import fs from 'node:fs';
const OUT = '/home/user/qa/reminders-review';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));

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
  const at = (offsetDays, h, m = 0) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays, h, m, 0, 0).toISOString();
  const reminders = [
    { id: 'r1', title: 'Pay the electricity bill', description: 'PSPCL — online payment portal.', dueAt: at(-1, 18), frequency: 'monthly', status: 'active', priority: 'urgent', category: 'bills', notes: 'Consumer number 1123 4455 66', createdAt: at(-8, 9), isDemo: false },
    { id: 'r2', title: 'Call the electrician', description: 'He said he would come in the morning.', dueAt: at(0, 9, 30), frequency: 'once', status: 'active', priority: 'high', category: 'followups', createdAt: at(-1, 20), isDemo: false },
    { id: 'r3', title: 'Dentist appointment', description: 'Dr. Sharma, City Dental.', dueAt: at(0, 17), frequency: 'once', status: 'active', priority: 'medium', category: 'health', createdAt: at(-3, 11), isDemo: false },
    { id: 'r4', title: 'Renew bike insurance', description: 'Policy expires soon.', dueAt: at(1, 11), frequency: 'yearly', status: 'active', priority: 'high', category: 'bills', createdAt: at(-5, 10), isDemo: false },
    { id: 'r5', title: 'Pay rent', dueAt: at(6, 10), frequency: 'monthly', status: 'active', priority: 'medium', category: 'bills', createdAt: at(-20, 10), isDemo: false },
    { id: 'r6', title: 'Order the water filter cartridges', dueAt: at(12, 12), frequency: 'custom', repeatEveryDays: 45, status: 'active', priority: 'low', category: 'shopping', createdAt: at(-2, 15), isDemo: false },
    { id: 'r7', title: 'Book the Goa flight', dueAt: at(-4, 16), frequency: 'once', status: 'completed', completedAt: at(-4, 17), priority: 'medium', category: 'travel', createdAt: at(-9, 12), isDemo: false },
  ];
  const tasks = [
    { id: 't1', title: 'Renew the two-wheeler policy', description: 'Compare two quotes first.', deadline: at(-2, 18), priority: 'high', category: 'bills', status: 'pending', createdAt: at(-6, 9), updatedAt: at(-6, 9), isDemo: false },
    { id: 't2', title: 'Send the signed rent agreement', description: 'Scan page 2 and email it.', deadline: at(0, 19), priority: 'urgent', category: 'work', status: 'in_progress', createdAt: at(-1, 9), updatedAt: at(0, 9), isDemo: false },
    { id: 't3', title: 'Book the gas cylinder refill', deadline: at(0, 12), priority: 'medium', category: 'shopping', status: 'pending', createdAt: at(-2, 9), updatedAt: at(-2, 9), isDemo: false },
    { id: 't4', title: 'Draft the Q1 proposal', deadline: at(4, 17), priority: 'medium', category: 'work', status: 'pending', createdAt: at(-3, 9), updatedAt: at(-3, 9), isDemo: false },
    { id: 't5', title: 'Read the insurance fine print', priority: 'low', category: 'other', status: 'pending', createdAt: at(-4, 9), updatedAt: at(-4, 9), isDemo: false },
    { id: 't6', title: 'Back up photos to the external drive', priority: 'low', category: 'personal', status: 'completed', createdAt: at(-8, 9), updatedAt: at(-2, 9), completedAt: at(-2, 9), isDemo: false },
  ];
  localStorage.setItem('lmru.qa.reminders', JSON.stringify(reminders));
  localStorage.setItem('lmru.qa.tasks', JSON.stringify(tasks));
});
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(800);

const shot = async (name) => { await page.waitForTimeout(350); await page.screenshot({ path: `${OUT}/${name}.png` }); };
const scroll = (n) => page.locator('.screen').evaluate((el, y) => (el.scrollTop = y), n);

// home
await shot('01-home');
await page.locator('.section-title button', { hasText: 'Reminders' }).click();
await page.waitForTimeout(700);
await shot('02-reminders-top');
await scroll(560); await shot('03-reminders-scroll');
await scroll(1400); await shot('04-reminders-scroll2');
await scroll(0);
// detail
await page.locator('.reminder-card', { hasText: 'Pay the electricity bill' }).locator('.rc-main').click();
await page.waitForTimeout(600);
await shot('05-detail');
await page.getByRole('button', { name: 'Snooze' }).click();
await page.waitForTimeout(500);
await shot('06-snooze');
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
// editor
await page.getByRole('button', { name: 'Edit' }).click();
await page.waitForTimeout(600);
await shot('07-editor');
await scroll(500); await shot('08-editor-scroll');
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(500);
// smart add
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(500);
await page.getByRole('button', { name: /Smart add/ }).click();
await page.waitForTimeout(500);
await shot('09-smart-empty');
await page.locator('.smart-example').first().click();
await page.waitForTimeout(500);
await shot('10-smart-parsed');
await page.keyboard.press('Escape');
await page.waitForTimeout(300);
// tasks
await page.locator('.rm-switch').click();
await page.waitForTimeout(700);
await shot('11-tasks-top');
await scroll(700); await shot('12-tasks-scroll');
await scroll(0);
await page.getByRole('button', { name: 'Add task' }).first().click();
await page.waitForTimeout(500);
await shot('13-task-editor');
console.log('errors:', errs);
await browser.close();
