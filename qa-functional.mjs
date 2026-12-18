import { chromium } from 'playwright';
import { seedFixture } from './qa-fixtures.mjs';

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 } });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(e.message));

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
};

await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(500);

// onboarding → auth → home
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(400);
check('onboarding flag respected (auth shown)', await page.locator('#email').count() === 1);

// sign up path
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Aman Singh');
await page.fill('#email', 'aman@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(900);
// P29: no sample library exists, so the suite seeds its own corpus in the sandbox.
await seedFixture(page);
check('sign up lands on Home', (await page.locator('.greet-title').innerText()).includes('Aman'));

// create memory — the floating button opens Quick Capture, which links to the
// full capture chooser.
await page.locator('.nav-fab-float').click();
await page.waitForTimeout(450);
await page.locator('.qc-more').click();
await page.waitForTimeout(450);
await page.locator('.choice', { hasText: 'Write a note' }).click();
await page.waitForTimeout(400);
await page.fill('#mem-title', 'Dentist follow-up');
await page.fill('#mem-content', 'Book cleaning in March.');
await page.fill('#mem-tags', 'health');
await page.getByRole('button', { name: /Save memory/ }).click();
await page.waitForTimeout(700);
const memTitleCount = await page.locator('.rr-card', { hasText: 'Dentist follow-up' }).count();
check('new memory persisted to Home', memTitleCount >= 1);

// pinned ordering + search
await page.locator('.nav-item', { hasText: 'Memories' }).click();
await page.waitForTimeout(300);
await page.fill('.lib-search-input', 'dentist');
await page.keyboard.press('Enter');
await page.waitForTimeout(300);
check('search filters memories', (await page.locator('.mem-row').count()) >= 1);

// open memory detail, verify tag navigation
await page.locator('.mem-row', { hasText: 'Dentist follow-up' }).first().click();
await page.waitForTimeout(300);
await page.locator('.tag-button', { hasText: 'health' }).first().click();
await page.waitForTimeout(400);
check('tag click filters Memories', (await page.locator('.lib-search-input').inputValue()) === 'health');

// remind-me prefill
await page.locator('.mem-row', { hasText: 'Dentist follow-up' }).first().click();
await page.waitForTimeout(300);
await page.getByRole('button', { name: 'Remind me' }).click();
await page.waitForTimeout(400);
const selectedMemory = await page.locator('#rem-memory').inputValue();
check('remind-me prefills linked memory', selectedMemory !== '', selectedMemory);
await page.fill('#rem-title', 'Dental cleaning');
await page.getByRole('button', { name: 'Set reminder' }).click();
await page.waitForTimeout(700);
const savedReminders = await page.evaluate(() =>
  JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]'));
const createdReminder = savedReminders.find((r) => r.title === 'Dental cleaning');
check('reminder created and stored', Boolean(createdReminder), createdReminder?.memoryId ?? 'no memoryId');
check('a reminder created in the app is stored as real data', createdReminder?.isDemo === false);

/*
 * A repeating reminder for the roll-forward test. The old demo set supplied one
 * called "Water the plants"; P29 removed that set, so the suite creates the same
 * record through the app's own reminder service — the code path a real save uses.
 */
await page.evaluate(async () => {
  await window.__lmruPeople.services.reminders.create({
    title: 'Water the plants',
    dueAt: new Date(Date.now() + 6 * 3600 * 1000).toISOString(),
    frequency: 'weekly',
    category: 'personal',
    priority: 'medium',
  });
});
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor();
await page.waitForTimeout(700);

// recurring reminder rolls forward on complete. The reload above restarts the
// app on a tab screen, so there is no Back button to press — go via Profile.
check('app restarts on a tab screen after reload', (await page.locator('.bottom-nav .nav-item').count()) === 5);
await page.locator('.nav-item', { hasText: 'Profile' }).click();
await page.waitForTimeout(300);
await page.locator('.list-item', { hasText: 'Reminders' }).click();
await page.waitForTimeout(400);
const weeklyBefore = await page.locator('.reminder-card', { hasText: 'Water the plants' }).count();
const weeklyStoreBefore = await page.evaluate(() =>
  JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]').filter((r) => r.title === 'Water the plants'));
await page.locator('.reminder-card', { hasText: 'Water the plants' }).locator('.rc-check').first().click();
await page.waitForTimeout(700);
const weeklyStoreAfter = await page.evaluate(() =>
  JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]').filter((r) => r.title === 'Water the plants'));
check('recurring reminder is stored exactly once', weeklyBefore === 1 && weeklyStoreAfter.length === 1,
  `${weeklyStoreBefore.length} before / ${weeklyStoreAfter.length} after`);
check('recurring reminder rolls forward in place',
  weeklyStoreAfter[0]?.id === weeklyStoreBefore[0]?.id &&
    new Date(weeklyStoreAfter[0].dueAt).getTime() > Date.now() &&
    weeklyStoreAfter[0].status === 'active' &&
    weeklyStoreAfter[0].completedCount === 1,
  `${weeklyStoreAfter[0]?.dueAt} / ${weeklyStoreAfter[0]?.status}`);
await page.locator('.rm-toolbar .chip', { hasText: 'Upcoming' }).click();
await page.waitForTimeout(400);
check('rolled-forward reminder stays in the upcoming list',
  (await page.locator('.reminder-card', { hasText: 'Water the plants' }).count()) === 1);
await page.locator('.rm-toolbar .chip', { hasText: 'Completed' }).click();
await page.waitForTimeout(400);
check('a repeating reminder is not duplicated into the completed list',
  (await page.locator('.reminder-card', { hasText: 'Water the plants' }).count()) === 0);
await page.locator('.rm-toolbar .chip', { hasText: 'All' }).first().click();
await page.waitForTimeout(300);

// favourites shortcut from profile (Reminders is no longer a tab: go back first)
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(350);
await page.locator('.nav-item', { hasText: 'Profile' }).click();
await page.waitForTimeout(300);
await page.locator('.list-item', { hasText: 'Favorites' }).click();
await page.waitForTimeout(400);
const favActive = await page.locator('.filter-pill').first().innerText();
const favCards = await page.locator('.mem-row').count();
const favStars = await page.locator('.mem-row-star').count();
check('favorites shortcut opens a starred-only list',
  /important|favorites/i.test(favActive) && favCards > 0 && favStars === favCards,
  `${favActive} / ${favCards} cards / ${favStars} stars`);

// notifications mark read
await page.locator('.nav-item', { hasText: 'Home' }).click();
await page.waitForTimeout(300);
await page.locator('.home-head-actions .icon-btn[aria-label*="Notification"], .home-head .icon-btn[aria-label*="Notification"]').first().click();
await page.waitForTimeout(300);
const unreadBefore = await page.locator('.notif.unread').count();
await page.locator('.notif').first().click();
await page.waitForTimeout(300);
const unreadAfter = await page.locator('.notif.unread').count();
check('notification marks read on tap', unreadAfter === unreadBefore - 1, `${unreadBefore}→${unreadAfter}`);

// persistence across reload
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(600);
check('session + data persist after reload', await page.locator('.greet-title').count() === 1);

// sign out returns to auth
await page.locator('.nav-item', { hasText: 'Profile' }).click();
await page.waitForTimeout(300);
await page.getByRole('button', { name: 'Sign out' }).click();
await page.waitForTimeout(500);
check('sign out returns to auth', await page.locator('#email').count() === 1);

// clear local data wipes storage
const remaining = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('lmru.qa.memories')).length);
check('memories key namespaced under lmru.qa.', remaining === 1);

console.log(results.join('\n'));
console.log('console errors:', errors.length, errors.slice(0, 5).join(' | '));
await browser.close();
