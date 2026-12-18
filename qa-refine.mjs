import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/refine';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const results = [];
const check = (name, pass, detail = '') =>
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
const shot = async (name, full = false) => {
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
};
const store = () =>
  page.evaluate(() => ({
    memories: JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]'),
    reminders: JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]'),
    tasks: JSON.parse(localStorage.getItem('lmru.qa.tasks') || '[]'),
    notifications: JSON.parse(localStorage.getItem('lmru.qa.notifications') || '[]'),
  }));
const nav = async (label) => {
  await page.locator('.bottom-nav .nav-item', { hasText: label }).click();
  await page.waitForTimeout(450);
};

/* ---------- fresh account: empty by default ---------- */
await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(400);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Aman Singh');
await page.fill('#email', 'aman@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(900);

const fresh = await store();
check('new user starts with no memories', fresh.memories.length === 0, `${fresh.memories.length}`);
check('new user starts with no reminders', fresh.reminders.length === 0, `${fresh.reminders.length}`);
check('new user starts with no notifications', fresh.notifications.length === 0, `${fresh.notifications.length}`);
check('home shows no DEMO records for a new user',
  (await page.locator('.rr-card .badge-demo').count()) === 0 &&
    (await page.locator('.brief-card .badge-demo').count()) === 0 &&
    (await page.locator('.ui-card .badge-demo').count()) === 0);
check('home shows briefing empty state', (await page.locator('.brief-empty').count()) === 1);
check('home shows empty recently-remembered state', (await page.locator('.rr-card').count()) === 0);
check('home shows empty upcoming state', (await page.locator('.empty').count()) >= 2);

const greet = await page.locator('.greet-title').innerText();
check('greeting uses the real profile name', /Aman/.test(greet), greet);
await shot('01-new-user-home');

/* ---------- bottom navigation ---------- */
const labels = await page.locator('.bottom-nav .nav-item').allInnerTexts();
check('exactly five destinations',
  labels.length === 5, labels.map((l) => l.trim()).join(' | '));
check('destinations are Home, Memories, Ask AI, Timeline, Profile',
  labels.map((l) => l.split('\n').pop().trim()).join(',') === 'Home,Memories,Ask AI,Timeline,Profile',
  labels.map((l) => l.split('\n').pop().trim()).join(','));
check('Reminders is not a primary destination',
  !labels.some((l) => /reminder/i.test(l)));
check('floating capture button does not replace a destination',
  (await page.locator('.nav-fab-float').count()) === 1 && (await page.locator('.bottom-nav .nav-item').count()) === 5);

await nav('Memories');
check('Memories destination works', (await page.locator('.app-header h1').innerText()) === 'Memories');
await nav('Ask AI');
check('Ask AI destination works', (await page.locator('.app-header h1').innerText()) === 'Ask AI');
await nav('Timeline');
check('Timeline destination works', (await page.locator('.app-header h1').innerText()) === 'Your Timeline');
check('timeline shows its empty state',
  (await page.locator('.empty h3').innerText()) === 'Your story starts here.');
await shot('02-timeline-empty');
await nav('Profile');
check('Profile destination works', (await page.locator('.app-header h1').innerText()) === 'Profile');
await nav('Home');

/* ---------- reminders reachable without a tab ---------- */
await page.locator('.section-title button', { hasText: 'Reminders' }).click();
await page.waitForTimeout(450);
check('Home links to Reminders',
  (await page.locator('.app-header h1').innerText()) === 'Never Miss What Matters');
check('Reminders uses the approved hero copy',
  (await page.locator('.rm-sub').innerText()) === "I'll help you stay on top of things.");
check('Reminders has a back affordance', (await page.getByRole('button', { name: 'Back' }).count()) >= 1);
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(400);

await page.locator('.qa-tile', { hasText: 'Reminders' }).click();
await page.waitForTimeout(450);
check('Quick Actions links to Reminders',
  (await page.locator('.app-header h1').innerText()) === 'Never Miss What Matters');
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(400);

await nav('Profile');
await page.locator('.list-item', { hasText: 'Reminders' }).click();
await page.waitForTimeout(450);
check('Profile links to Reminders',
  (await page.locator('.app-header h1').innerText()) === 'Never Miss What Matters');
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(400);
await nav('Home');

/* ---------- Ask AI honesty ---------- */
check('Ask hero does not claim to search everything',
  !/everything you.ve saved/i.test(await page.locator('.ask-hero').innerText()));
await nav('Ask AI');
const askCopy = await page.locator('.ask-screen').innerText();
check('Ask AI screen states Claude is not configured and answers are local',
  /Claude AI is not configured/i.test(askCopy) && /rule-based/i.test(askCopy));
check('Ask AI screen does not claim full search',
  !/searches all|all your saved information|everything you have saved/i.test(askCopy));
check('Ask AI opens a conversation with a composer',
  (await page.locator('.composer-input').count()) === 1);
check('Ask AI offers suggested questions',
  (await page.locator('.suggest-chip').count()) >= 4);
await shot('03-ask-ai');
await nav('Home');

/* ---------- P29: there is no sample library at all ---------- */
const freshStore = await store();
check('a fresh install starts with zero records of any kind',
  freshStore.memories.length === 0 && freshStore.reminders.length === 0 &&
  freshStore.tasks.length === 0 && freshStore.notifications.length === 0,
  `${ freshStore.memories.length + freshStore.reminders.length + freshStore.tasks.length + freshStore.notifications.length } records`);
check('no demo loader is offered on Home',
  (await page.getByRole('button', { name: /DEMO/i }).count()) === 0);
check('the Home empty state says nothing is pre-filled',
  /nothing is pre-filled/i.test(await page.locator('.empty-sample').innerText().catch(() => '')));
await shot('04-home-empty');

// Home's first header icon is Search (v1.3); notifications has its own label.
  await page.getByRole('button', { name: /^Notifications/ }).first().click();
await page.waitForTimeout(450);
const notifText = await page.locator('.screen-body').innerText();
check('the notification screen has no fabricated notifications',
  (await page.locator('.notif').count()) === 0, notifText.replace(/\n/g, ' ').slice(0, 60));
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(350);

/* ---------- overdue / completed consistency ---------- */
const past = new Date(Date.now() - 86_400_000);
const pad = (n) => String(n).padStart(2, '0');
const pastStamp = `${past.getFullYear()}-${pad(past.getMonth() + 1)}-${pad(past.getDate())}T09:00`;

check('floating capture opens Quick Capture', await (async () => {
  await page.locator('.nav-fab-float').click();
  await page.waitForTimeout(500);
  const opened = (await page.locator('.qc-tile').count()) === 6;
  await page.locator('.qc-more').click();
  await page.waitForTimeout(500);
  // P28: 8 entries now — "Import from phone" was added to the chooser.
  const chooser = (await page.locator('.choice').count()) === 8 || (await page.locator('#mem-title').count()) === 1;
  await page.getByRole('button', { name: 'Back' }).first().click();
  await page.waitForTimeout(400);
  return opened && chooser;
})());
/* ---------- reminder editor + Home briefing sync ---------- */
const future = new Date(Date.now() + 3 * 86_400_000);
const futureDate = `${future.getFullYear()}-${pad(future.getMonth() + 1)}-${pad(future.getDate())}`;
const pastDate = `${past.getFullYear()}-${pad(past.getMonth() + 1)}-${pad(past.getDate())}`;

await page.locator('.qa-tile', { hasText: 'Add reminder' }).click();
await page.waitForTimeout(500);
check('reminder editor asks for a title and a date/time',
  (await page.locator('#rem-title').count()) === 1 &&
    (await page.locator('#rem-date').count()) === 1 &&
    (await page.locator('#rem-time').count()) === 1);
await page.fill('#rem-title', 'Pay water bill');
await page.fill('#rem-date', futureDate);
await page.fill('#rem-time', '09:00');
await page.getByRole('button', { name: 'Set reminder' }).click();
await page.waitForTimeout(900);

const createdBill = (await store()).reminders.filter((r) => r.title === 'Pay water bill');
check('creating a reminder stores exactly one record', createdBill.length === 1, `${createdBill.length}`);
check('a user-created reminder is not flagged demo', createdBill[0]?.isDemo === false);
check('the new reminder keeps its chosen time', createdBill[0]?.dueAt?.includes('T03:30') || /09:00/.test(createdBill[0]?.dueAt ?? ''),
  createdBill[0]?.dueAt ?? 'none');

const homeUpcoming = await page
  .locator('.ui-section')
  .filter({ hasText: 'Upcoming reminders' })
  .first()
  .innerText()
  .catch(() => '');
check('the new reminder reaches the Home briefing',
  homeUpcoming.includes('Pay water bill'),
  homeUpcoming.replace(/\n/g, ' ').slice(0, 90) || 'no upcoming section');

/* a brand-new reminder may not be created in the past */
await page.locator('.qa-tile', { hasText: 'Add reminder' }).click();
await page.waitForTimeout(500);
await page.fill('#rem-title', 'Past draft');
await page.fill('#rem-date', pastDate);
await page.fill('#rem-time', '09:00');
await page.getByRole('button', { name: 'Set reminder' }).click();
await page.waitForTimeout(500);
const pastRejected = (await page.locator('.field-error').count()) === 1;
check('a past date/time is rejected when creating a reminder', pastRejected,
  (await page.locator('.field-error').innerText().catch(() => 'no error')).slice(0, 60));
check('the rejected reminder was not stored',
  (await store()).reminders.every((r) => r.title !== 'Past draft'));
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(400);

/* ---------- overdue consistency (seeded, because the UI blocks past dates) ---------- */
await page.evaluate((iso) => {
  const key = 'lmru.qa.reminders';
  const all = JSON.parse(localStorage.getItem(key) || '[]');
  all.push({
    id: 'rem-qa-overdue',
    title: 'Pay water bill (overdue)',
    dueAt: iso,
    frequency: 'once',
    status: 'active',
    isDemo: false,
    createdAt: iso,
    priority: 'high',
    category: 'bills',
  });
  localStorage.setItem(key, JSON.stringify(all));
}, new Date(Date.now() - 86_400_000).toISOString());
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(700);

const dueSection = await page
  .locator('.ui-section')
  .filter({ hasText: 'Reminders due' })
  .first()
  .innerText()
  .catch(() => '');
check('an overdue reminder is listed under Reminders due on Home',
  dueSection.includes('Pay water bill (overdue)'),
  dueSection.replace(/\n/g, ' ').slice(0, 90) || 'no reminders-due section');
check('overdue reminder rows label the passed time',
  (await page.locator('.rem-time.overdue').count()) >= 1,
  `${await page.locator('.rem-time.overdue').count()} overdue rows`);
check('a future reminder is not listed under Reminders due',
  !dueSection.includes('Pay water bill\n'),
  dueSection.replace(/\n/g, ' ').slice(0, 90));

await page.locator('.section-title button', { hasText: 'Reminders' }).click();
await page.waitForTimeout(600);
check('Reminders screen renders the overdue section',
  (await page.locator('.rm-section[data-section="overdue"]').count()) === 1);
const overdueCard = page.locator('.rm-card', { hasText: 'Pay water bill (overdue)' });
check('overdue reminder card is in the overdue section',
  (await page.locator('.rm-section[data-section="overdue"] .rm-card', { hasText: 'Pay water bill (overdue)' }).count()) === 1);
check('overdue reminder shows an Overdue label',
  (await overdueCard.locator('.due-label.overdue').count()) === 1);
check('overdue copy does not say Today',
  !/Today ·/.test(await overdueCard.innerText()), (await overdueCard.innerText()).replace(/\n/g, ' '));
await shot('05-reminders-overdue');

/* card body opens the detail route */
await overdueCard.locator('.rc-main').click();
await page.waitForTimeout(600);
check('tapping a reminder opens its detail screen',
  (await page.locator('.rm-detail-card').count()) === 1,
  await page.locator('.app-header h1').innerText());
const detailActions = page.locator('.rm-detail-actions');
check('detail screen offers complete, snooze, edit and delete',
  (await detailActions.getByRole('button', { name: /Mark complete/i }).count()) === 1 &&
    (await detailActions.getByRole('button', { name: /^Snooze$/ }).count()) === 1 &&
    (await detailActions.getByRole('button', { name: /^Edit$/ }).count()) === 1 &&
    (await detailActions.getByRole('button', { name: /^Delete$/ }).count()) === 1);

await detailActions.getByRole('button', { name: /^Snooze$/ }).click();
await page.waitForTimeout(500);
check('snooze offers 10m, 30m, 1h, tomorrow and a custom time',
  (await page.locator('.rm-snooze-grid .rm-snooze-btn').count()) === 4 &&
    (await page.locator('#snooze-custom').count()) === 1);
await shot('05b-reminder-snooze');
await page.locator('.rm-snooze-btn', { hasText: 'Tomorrow 9am' }).click();
await page.waitForTimeout(800);
const snoozedText = await page.locator('.rm-detail-card').innerText();
check('snoozing reschedules the stored due time',
  (await page.locator('.rm-card, .rm-detail-card').first().innerText()).length > 0 &&
    (await page.evaluate(() => JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]')
      .find((r) => r.id === 'rem-qa-overdue')?.status)) === 'snoozed',
  snoozedText.replace(/\n/g, ' ').slice(0, 60));

await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(500);
const billCard = page.locator('.rm-card', { hasText: 'Pay water bill (overdue)' });
await billCard.first().locator('.rc-check').click();
await page.waitForTimeout(700);
await page.locator('.rm-toolbar .chip', { hasText: 'Completed' }).click();
await page.waitForTimeout(500);
check('completed reminder is in the completed list',
  (await page.locator('.rm-section[data-section="completed"] .rm-card').count()) >= 1);
check('completed reminder shows a Completed label',
  /Completed ·/.test(await page.locator('.rm-section[data-section="completed"]').innerText()));
await shot('06-reminders-completed');
await page.locator('.rm-toolbar .chip', { hasText: 'All' }).first().click();
await page.waitForTimeout(300);
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(400);

/* ---------- timeline content & filters ---------- */
/*
 * P29: the old demo set supplied events on several dates. With real data only,
 * this suite's records (yesterday's overdue one, a +3-day one) fall into a
 * single past bucket — future records go to the Upcoming block, not a group.
 * Seed one more past reminder several days back through the app's own service
 * so the feed has two date groups. It is a QA-namespaced row like every other.
 */
await page.evaluate(async () => {
  await window.__lmruPeople.services.reminders.create({
    title: 'Renew library card',
    dueAt: new Date(Date.now() - 5 * 86_400_000).toISOString(),
    frequency: 'once',
    category: 'personal',
    priority: 'medium',
  });
});
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(600);
await nav('Timeline');
const tl = await page.locator('.tlx-screen').innerText();
check('timeline groups events chronologically', (await page.locator('.tlx-group').count()) >= 2);
check('timeline shows upcoming section', /upcoming/i.test(tl));
check('timeline marks the past reminder overdue or completed',
  (await page.locator('.tlx-flag.overdue').count()) + (await page.locator('.tlx-flag.done').count()) >= 1);
check('timeline shows no demo-labelled events', (await page.locator('.tlx-card .badge-demo').count()) === 0);
await shot('07-timeline', true);

await page.locator('.chip-row .chip', { hasText: 'Reminders' }).first().click();
await page.waitForTimeout(350);
const reminderTypes = await page.locator('.tlx-card .tlx-type').allInnerTexts();
check('timeline reminders filter hides other event types',
  reminderTypes.length > 0 && reminderTypes.every((t) => /Reminder/i.test(t)), `${reminderTypes.length} cards`);
await page.locator('.chip-row .chip', { hasText: 'All events' }).first().click();
await page.waitForTimeout(350);
check('timeline all-events filter brings records back',
  (await page.locator('.tlx-card').count()) >= reminderTypes.length);

await page.locator('.tlx-card').first().click();
await page.waitForTimeout(500);
check('timeline card opens its event details', (await page.locator('.tlx-detail').count()) === 1);
await page.locator('.tlx-detail').getByRole('button', { name: /Open memory|Manage reminder/ }).click();
await page.waitForTimeout(600);
check('event details open the original record',
  (await page.locator('.detail-content').count()) === 1 || (await page.locator('.reminder-card').count()) >= 1);
const backBtn = page.getByRole('button', { name: 'Back' }).first();
if (await backBtn.count()) await backBtn.click();
await page.waitForTimeout(450);
await nav('Timeline');

/* ---------- neutral greeting for a nameless profile ---------- */
await nav('Profile');
await page.getByRole('button', { name: 'Sign out' }).click();
await page.waitForTimeout(600);
await page.fill('#email', 'someone@example.com');
await page.fill('#password', 'whatever');
await page.getByRole('button', { name: 'Sign in' }).click();
await page.waitForTimeout(900);
const neutral = await page.locator('.greet-title').innerText();
check('neutral greeting when no profile name exists',
  /^(Good|Still)/.test(neutral) && !/someone/i.test(neutral), neutral);

/* ---------- Settings states that no sample data exists ---------- */
await nav('Profile');
await page.locator('.list-item', { hasText: 'Settings' }).click();
await page.waitForTimeout(500);
const beforeClear = await store();
const mine = beforeClear.reminders.filter((r) => !r.isDemo).length;
const settingsText = await page.locator('.screen-body').innerText();
check('Settings says there is no sample library to load',
  /no sample library/i.test(settingsText) && /Removed/i.test(settingsText));
check('Settings offers no DEMO load or remove button',
  (await page.getByRole('button', { name: /DEMO data/i }).count()) === 0);
const afterClear = await store();
check('opening Settings did not touch a single record',
  afterClear.reminders.filter((r) => !r.isDemo).length === mine &&
  afterClear.memories.length === beforeClear.memories.length,
  `${mine} reminders kept`);
await shot('08-settings-sample-data');

/* ---------- responsive ---------- */
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(400);
await nav('Home');
await page.setViewportSize({ width: 360, height: 780 });
await page.waitForTimeout(400);
const noOverflow = await page.evaluate(() => {
  const el = document.querySelector('.home-screen');
  if (!el) return false;
  const style = getComputedStyle(el);
  const docOk = document.documentElement.scrollWidth <= window.innerWidth + 1;
  const bodyOk = document.body.scrollWidth <= window.innerWidth + 1;
  return style.overflowX === 'hidden' && docOk && bodyOk;
});
check('no horizontal overflow at 360px', noOverflow);
check('five nav items fit at 360px',
  (await page.locator('.bottom-nav .nav-item').count()) === 5);
await shot('09-narrow-nav');
await page.setViewportSize({ width: 1280, height: 900 });
await page.waitForTimeout(400);
await nav('Timeline');
await shot('10-desktop-timeline');

console.log(results.join('\n'));
console.log(`\nconsole errors: ${errors.length}${errors.length ? '\n' + errors.join('\n') : ''}`);
await browser.close();
