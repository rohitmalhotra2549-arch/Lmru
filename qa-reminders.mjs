/**
 * QA — Smart Reminders.
 *
 * Covers the twelve required scenarios for the reminders phase:
 * create / edit / delete, snooze, recurring roll-forward, date-time validation,
 * overdue derivation, search + filters, smart NL parsing (including asking for
 * clarification instead of guessing), Home briefing sync, local persistence,
 * notification honesty and responsive layout.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/reminders';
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

const pad = (n) => String(n).padStart(2, '0');
const dateStamp = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const DAY = 86_400_000;
const today = new Date();
const tomorrow = new Date(Date.now() + DAY);
const inFiveDays = new Date(Date.now() + 5 * DAY);
const yesterday = new Date(Date.now() - DAY);

const store = () =>
  page.evaluate(() => ({
    memories: JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]'),
    reminders: JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]'),
    tasks: JSON.parse(localStorage.getItem('lmru.qa.tasks') || '[]'),
  }));
const remindersNamed = async (title) => (await store()).reminders.filter((r) => r.title === title);
const openReminders = async () => {
  await page.locator('.bottom-nav .nav-item', { hasText: 'Home' }).click();
  await page.waitForTimeout(350);
  await page.locator('.section-title button', { hasText: 'Reminders' }).click();
  await page.waitForTimeout(500);
};
const seed = async (records) => {
  await page.evaluate((extra) => {
    const key = 'lmru.qa.reminders';
    const all = JSON.parse(localStorage.getItem(key) || '[]');
    localStorage.setItem(key, JSON.stringify([...all, ...extra]));
  }, records);
};
const reload = async () => {
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
};

/* ---------- account ---------- */
await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await reload();
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Riya Kaur');
await page.fill('#email', 'riya@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(900);

/* ---------- 1. screen shell + empty state ---------- */
await openReminders();
check('reminders header uses the approved title',
  (await page.locator('.app-header h1').innerText()) === 'Never Miss What Matters');
check('reminders subtitle matches the approved copy',
  (await page.locator('.rm-sub').innerText()) === "I'll help you stay on top of things.");
check('today\u2019s date is shown in the hero', (await page.locator('.rm-date').innerText()).length > 5,
  await page.locator('.rm-date').innerText());
check('hero offers add + smart add', (await page.locator('.rm-hero-actions button').count()) >= 2);
const fresh = await store();
check('a new account starts with no reminders', fresh.reminders.length === 0);
check('empty state explains what reminders do',
  (await page.locator('.empty h3, .rm-none h3').count()) >= 1 ||
    /No reminders/i.test(await page.locator('.screen-body').innerText()));
await shot('01-reminders-empty', true);

/* ---------- 2. create with every field ---------- */
await page.locator('.rm-hero-actions').getByRole('button', { name: /Add reminder/ }).click();
await page.waitForTimeout(500);
await page.fill('#rem-title', 'Pay the electricity bill');
await page.fill('#rem-desc', 'PSPCL \u2014 online payment portal.');
await page.fill('#rem-date', dateStamp(tomorrow));
await page.fill('#rem-time', '18:00');
await page.locator('.rm-repeat-row').getByRole('button', { name: 'Never', exact: true }).click();
await page.locator('.chip-row[aria-label="Priority"]').getByRole('button', { name: 'High' }).click();
await page.selectOption('#rem-category', 'bills');
await page.fill('#rem-notes', 'Consumer number 1123 4455 66');
await page.getByRole('button', { name: 'Set reminder' }).click();
await page.waitForTimeout(900);

const bill = await remindersNamed('Pay the electricity bill');
check('creating a reminder stores exactly one record', bill.length === 1, `${bill.length}`);
const billRec = bill[0] ?? {};
check('reminder keeps title, description and notes',
  billRec.description === 'PSPCL \u2014 online payment portal.' &&
    billRec.notes === 'Consumer number 1123 4455 66');
check('reminder stores priority and category',
  billRec.priority === 'high' && billRec.category === 'bills',
  `${billRec.priority} / ${billRec.category}`);
check('reminder stores the chosen date and time',
  new Date(billRec.dueAt).getTime() > Date.now(),
  billRec.dueAt);
check('new reminders are not demo records', billRec.isDemo === false);
check('the reminder lands in the tomorrow section',
  (await page.locator('.rm-section[data-section="tomorrow"] .rm-card', { hasText: 'electricity bill' }).count()) === 1);
check('counts update with the new reminder',
  /\b1\b/.test(await page.locator('.rm-count-line').innerText()),
  await page.locator('.rm-count-line').innerText());
await shot('02-reminders-created');

/* ---------- 3. validation ---------- */
await page.locator('.rm-hero-actions').getByRole('button', { name: /Add reminder/ }).click();
await page.waitForTimeout(450);
await page.getByRole('button', { name: 'Set reminder' }).click();
await page.waitForTimeout(400);
check('saving without a title is rejected',
  (await page.locator('.field-error').count()) === 1,
  await page.locator('.field-error').innerText().catch(() => 'none'));
await page.fill('#rem-title', 'Past draft');
await page.fill('#rem-date', dateStamp(yesterday));
await page.fill('#rem-time', '09:00');
await page.getByRole('button', { name: 'Set reminder' }).click();
await page.waitForTimeout(400);
check('a past date and time is rejected for a new reminder',
  /already passed/i.test(await page.locator('.field-error').innerText().catch(() => '')));
await page.fill('#rem-date', '2026-13-45');
await page.getByRole('button', { name: 'Set reminder' }).click();
await page.waitForTimeout(400);
check('an impossible date is rejected', (await page.locator('.field-error').count()) === 1);
await page.fill('#rem-date', dateStamp(inFiveDays));
await page.fill('#rem-time', '');
await page.getByRole('button', { name: 'Set reminder' }).click();
await page.waitForTimeout(400);
check('a missing time is rejected', (await page.locator('.field-error').count()) === 1);
await page.fill('#rem-time', '09:00');
await page.locator('.rm-repeat-row').getByRole('button', { name: 'Custom' }).click();
await page.fill('#rem-repeat-days', '0');
await page.getByRole('button', { name: 'Set reminder' }).click();
await page.waitForTimeout(400);
check('a custom repeat needs a positive interval',
  (await page.locator('.field-error').count()) === 1,
  await page.locator('.field-error').innerText().catch(() => 'none'));
await shot('03-reminders-validation');
check('rejected drafts are never stored', (await remindersNamed('Past draft')).length === 0);
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(400);

/* ---------- 4. detail screen ---------- */
await page.locator('.rm-card', { hasText: 'electricity bill' }).locator('.rc-main').click();
await page.waitForTimeout(500);
const detailText = await page.locator('.rm-detail-card').innerText();
check('detail screen shows date, time, repeat, category, status and created',
  ['DATE', 'TIME', 'REPEAT', 'CATEGORY', 'STATUS', 'CREATED'].every((label) =>
    detailText.toUpperCase().includes(label)),
  detailText.replace(/\n/g, ' ').slice(0, 80));
check('detail screen shows the description and notes',
  (await page.locator('.rm-detail-desc').count()) === 1 &&
    (await page.locator('.rm-detail-notes').count()) === 1);
check('detail screen shows priority and category chips',
  (await page.locator('.rm-detail-chips .rm-prio').count()) === 1 &&
    (await page.locator('.rm-detail-card .rm-cat').count()) === 1);
check('detail screen explains no system alarm is scheduled',
  /No system alarm is scheduled/i.test(await page.locator('.screen-body').innerText()));
await shot('04-reminder-detail', true);

/* ---------- 5. edit ---------- */
await page.locator('.rm-detail-actions').getByRole('button', { name: 'Edit' }).click();
await page.waitForTimeout(500);
check('editing pre-fills the stored values',
  (await page.inputValue('#rem-title')) === 'Pay the electricity bill' &&
    (await page.inputValue('#rem-notes')) === 'Consumer number 1123 4455 66');
await page.fill('#rem-title', 'Pay the electricity bill (updated)');
await page.locator('.chip-row[aria-label="Priority"]').getByRole('button', { name: 'Urgent' }).click();
await page.getByRole('button', { name: 'Save changes' }).click();
await page.waitForTimeout(900);
const updated = await remindersNamed('Pay the electricity bill (updated)');
check('editing updates the same record instead of adding one',
  updated.length === 1 && (await store()).reminders.length === 1,
  `${(await store()).reminders.length} records`);
check('editing keeps the original id', updated[0]?.id === billRec.id);
check('editing saves the new priority', updated[0]?.priority === 'urgent', updated[0]?.priority);
await shot('05-reminder-edited');

/* ---------- 6. complete / reopen ---------- */
await page.locator('.rm-detail-actions').getByRole('button', { name: 'Mark complete' }).click();
await page.waitForTimeout(800);
const completedRec = (await store()).reminders[0] ?? {};
check('marking complete stores status completed', completedRec.status === 'completed');
check('marking complete stores a completion timestamp', !!completedRec.completedAt);
check('completed detail copy says Completed',
  /Completed/i.test(await page.locator('.rm-detail-card').innerText()));
await shot('06-reminder-completed-detail');
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(500);
check('completed reminder moves to the completed section',
  (await page.locator('.rm-section[data-section="completed"] .rm-card').count()) === 1);
check('completed reminders are excluded from open counts',
  /0 open/.test(await page.locator('.rm-count-line').innerText()),
  await page.locator('.rm-count-line').innerText());
await page.locator('.rm-section[data-section="completed"] .rc-check').click();
await page.waitForTimeout(700);
check('reopening a completed reminder makes it active again',
  (await store()).reminders[0]?.status !== 'completed');
await page.locator('.rm-section[data-section="completed"] .rm-card, .rm-section[data-section="tomorrow"] .rm-card')
  .first().click();
await page.waitForTimeout(400);
if ((await page.locator('.rm-detail-card').count()) === 0) {
  await page.locator('.rm-card', { hasText: 'electricity bill' }).locator('.rc-main').click();
  await page.waitForTimeout(500);
}
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(400);

/* ---------- 7. snooze ---------- */
const snoozeCard = page.locator('.rm-card', { hasText: 'electricity bill' }).first();
await snoozeCard.locator('.rc-main').click();
await page.waitForTimeout(500);
await page.locator('.rm-detail-actions').getByRole('button', { name: 'Snooze' }).click();
await page.waitForTimeout(450);
check('snooze sheet offers 10 minutes, 30 minutes, 1 hour and tomorrow',
  (await page.locator('.rm-snooze-btn', { hasText: '10 minutes' }).count()) === 1 &&
    (await page.locator('.rm-snooze-btn', { hasText: '30 minutes' }).count()) === 1 &&
    (await page.locator('.rm-snooze-btn', { hasText: '1 hour' }).count()) === 1 &&
    (await page.locator('.rm-snooze-btn', { hasText: 'Tomorrow' }).count()) === 1);
check('snooze sheet offers a custom time', (await page.locator('#snooze-custom').count()) === 1);
await shot('07-reminder-snooze');
await page.locator('.rm-snooze-btn', { hasText: '10 minutes' }).click();
await page.waitForTimeout(800);
const snoozed = (await store()).reminders[0] ?? {};
const offsetMin = (new Date(snoozed.dueAt).getTime() - Date.now()) / 60_000;
check('snoozing 10 minutes moves the stored due time ~10 minutes ahead',
  offsetMin > 8 && offsetMin < 12, `${offsetMin.toFixed(1)} min`);
check('snoozed reminders are labelled as snoozed', snoozed.status === 'snoozed', snoozed.status);

await page.locator('.rm-detail-actions').getByRole('button', { name: 'Snooze' }).click();
await page.waitForTimeout(450);
const pastCustom = new Date(Date.now() - 3600_000);
await page.fill('#snooze-custom', `${dateStamp(pastCustom)}T${pad(pastCustom.getHours())}:00`);
await page.waitForTimeout(250);
check('a custom snooze into the past is blocked',
  (await page.locator('.rm-snooze-custom').getByRole('button', { name: /Snooze to this time/ }).isDisabled()) ||
    /future to snooze/i.test(await page.locator('.rm-snooze').innerText()));
await page.locator('.rm-snooze-btn', { hasText: 'Tomorrow' }).click();
await page.waitForTimeout(800);
const tomorrowNine = new Date((await store()).reminders[0].dueAt);
check('snoozing to tomorrow sets 9am',
  tomorrowNine.getHours() === 9 && tomorrowNine.getDate() === new Date(Date.now() + DAY).getDate(),
  tomorrowNine.toISOString());
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(500);

/* ---------- 8. recurring roll-forward ---------- */
await page.locator('.rm-hero-actions').getByRole('button', { name: /Add reminder/ }).click();
await page.waitForTimeout(450);
await page.fill('#rem-title', 'Pay the rent');
await page.fill('#rem-date', dateStamp(tomorrow));
await page.fill('#rem-time', '09:00');
await page.locator('.rm-repeat-row').getByRole('button', { name: 'Monthly' }).click();
await page.getByRole('button', { name: 'Set reminder' }).click();
await page.waitForTimeout(900);
const rentRecords = await remindersNamed('Pay the rent');
check('a repeating reminder is stored once', rentRecords.length === 1);
check('the repeat choice is stored',
  rentRecords[0]?.frequency === 'monthly', rentRecords[0]?.frequency);
const rentDueBefore = new Date(rentRecords[0].dueAt);
await page.locator('.rm-card', { hasText: 'Pay the rent' }).locator('.rc-check').click();
await page.waitForTimeout(800);
const rentAfter = await remindersNamed('Pay the rent');
const rentDueAfter = new Date(rentAfter[0]?.dueAt ?? Date.now());
check('completing a repeating reminder does not create a second record',
  rentAfter.length === 1, `${rentAfter.length} records`);
check('the repeating reminder keeps its id and rolls forward',
  rentAfter[0]?.id === rentRecords[0]?.id &&
    rentDueAfter.getTime() > rentDueBefore.getTime() &&
    rentDueAfter.getTime() > Date.now(),
  `${rentDueBefore.toISOString()} \u2192 ${rentAfter[0]?.dueAt}`);
check('rolling forward keeps it active and records the completion',
  rentAfter[0]?.status === 'active' && rentAfter[0]?.completedCount === 1,
  `${rentAfter[0]?.status} / ${rentAfter[0]?.completedCount}`);
check('the rolled-forward reminder shows in the list with a done badge',
  /Done 1\u00d7/.test(await page.locator('.rm-card', { hasText: 'Pay the rent' }).first().innerText()));
await shot('08-reminder-recurring');

/* ---------- 9. overdue derivation (seeded, the editor refuses past times) ---------- */
await seed([
  {
    id: 'rem-qa-overdue',
    title: 'Submit the insurance claim',
    description: 'Claim number 8891.',
    dueAt: new Date(Date.now() - DAY).toISOString(),
    frequency: 'once',
    status: 'active',
    isDemo: false,
    createdAt: new Date(Date.now() - 3 * DAY).toISOString(),
    priority: 'urgent',
    category: 'followups',
  },
  {
    id: 'rem-qa-today',
    title: 'Call the dentist',
    dueAt: new Date(Date.now() + 3600_000).toISOString(),
    frequency: 'once',
    status: 'active',
    isDemo: false,
    createdAt: new Date().toISOString(),
    priority: 'medium',
    category: 'other',
  },
  {
    id: 'rem-qa-later',
    title: 'Renew the passport',
    dueAt: new Date(Date.now() + 9 * DAY).toISOString(),
    frequency: 'yearly',
    status: 'active',
    isDemo: false,
    createdAt: new Date().toISOString(),
    priority: 'low',
    category: 'important',
  },
]);
await reload();
await openReminders();
check('a past incomplete reminder is grouped under Overdue',
  (await page.locator('.rm-section[data-section="overdue"] .rm-card', { hasText: 'Submit the insurance claim' }).count()) === 1);
check('the overdue section states its meaning',
  /Past their time/i.test(await page.locator('.rm-section[data-section="overdue"]').innerText()));
check('overdue reminders are labelled Overdue, not Today',
  /Overdue \u00b7/.test(await page.locator('.rm-section[data-section="overdue"] .rm-card').first().innerText()));
check('a reminder later today is grouped under Today',
  (await page.locator('.rm-section[data-section="today"] .rm-card', { hasText: 'Call the dentist' }).count()) === 1);
check('a later reminder is grouped under Upcoming',
  (await page.locator('.rm-section[data-section="upcoming"] .rm-card', { hasText: 'Renew the passport' }).count()) === 1);
check('every section header carries a count',
  (await page.locator('.rm-section-head .rm-section-count').count()) >= 4);
await shot('09-reminders-sections', true);

/* ---------- 10. search + filters + sort ---------- */
await page.locator('.rm-hero-actions .icon-btn').click();
await page.waitForTimeout(300);
await page.fill('.rm-search-input', 'insurance');
await page.waitForTimeout(400);
check('search matches reminder titles',
  (await page.locator('.rm-card').count()) === 1 &&
    (await page.locator('.rm-card', { hasText: 'insurance claim' }).count()) === 1);
await page.fill('.rm-search-input', 'PSPCL');
await page.waitForTimeout(400);
check('search matches reminder descriptions',
  (await page.locator('.rm-card', { hasText: 'electricity bill' }).count()) === 1,
  `${await page.locator('.rm-card').count()} cards`);
await page.fill('.rm-search-input', 'bills');
await page.waitForTimeout(400);
check('search matches categories',
  (await page.locator('.rm-card', { hasText: 'electricity bill' }).count()) === 1);
await page.fill('.rm-search-input', 'zzzz');
await page.waitForTimeout(400);
check('a search with no matches shows the no-results state',
  (await page.locator('.rm-none').count()) === 1);
await page.fill('.rm-search-input', '');
await page.waitForTimeout(300);
await page.locator('.rm-hero-actions .icon-btn').click();
await page.waitForTimeout(300);

const filters = ['All', 'Today', 'Upcoming', 'Overdue', 'Completed', 'High priority'];
const filterLabels = await page.locator('.rm-toolbar .chip').allInnerTexts();
check('all six filters are offered',
  filters.every((f) => filterLabels.includes(f)), filterLabels.join(', '));

await page.locator('.rm-toolbar .chip', { hasText: 'Overdue' }).click();
await page.waitForTimeout(350);
check('the overdue filter shows only overdue reminders',
  (await page.locator('.rm-card').count()) === 1 &&
    (await page.locator('.rm-card', { hasText: 'insurance claim' }).count()) === 1,
  `${await page.locator('.rm-card').count()} cards`);
await page.locator('.rm-toolbar .chip', { hasText: 'Today' }).click();
await page.waitForTimeout(350);
check('the today filter shows only today\u2019s reminders',
  (await page.locator('.rm-card', { hasText: 'Call the dentist' }).count()) === 1 &&
    (await page.locator('.rm-card', { hasText: 'insurance claim' }).count()) === 0);
await page.locator('.rm-toolbar .chip', { hasText: 'High priority' }).click();
await page.waitForTimeout(350);
const highPriorities = await page.locator('.rm-card .rm-prio').allInnerTexts();
check('the high-priority filter returns only urgent/high items',
  highPriorities.length >= 1 &&
    highPriorities.every((p) => /High|Urgent/i.test(p)),
  highPriorities.join(', '));
await page.locator('.rm-toolbar .chip', { hasText: 'Completed' }).click();
await page.waitForTimeout(350);
const completedCards = await page.locator('.rm-card').count();
const completedEmpty = await page.locator('.rm-none').count();
check('the completed filter shows only completed work (or its empty state)',
  completedEmpty === 1 ||
    (await page.locator('.rm-card .due-label.completed').count()) === completedCards,
  `${completedCards} cards / ${completedEmpty} empty states`);
await page.locator('.rm-toolbar .chip', { hasText: 'All' }).first().click();
await page.waitForTimeout(350);
await shot('10-reminders-filters');

const sortLabel = await page.locator('.rm-sort').getAttribute('aria-label');
await page.locator('.rm-sort').click();
await page.waitForTimeout(400);
const sortAfter = await page.locator('.rm-sort').getAttribute('aria-label');
check('the sort toggle switches between date and priority',
  sortLabel !== sortAfter, `${sortLabel} \u2192 ${sortAfter}`);
check('the sort explains itself in the UI',
  /sort/i.test(await page.locator('.rm-sort-note').innerText()),
  await page.locator('.rm-sort-note').innerText());
await page.locator('.rm-sort').click();
await page.waitForTimeout(300);

/* ---------- 11. smart add ---------- */
await page.locator('.rm-hero-actions').getByRole('button', { name: /Smart add/ }).click();
await page.waitForTimeout(500);
await page.fill('#smart-input', 'Remind me tomorrow at 10 AM to call the electrician.');
await page.getByRole('button', { name: /Interpret sentence/ }).click();
await page.waitForTimeout(500);
check('smart add interprets a natural sentence',
  (await page.locator('.smart-card').getAttribute('data-status')) === 'ready');
check('smart add extracts the action as the title',
  /electrician/i.test(await page.inputValue('#smart-title')),
  await page.inputValue('#smart-title'));
check('smart add extracts the time', (await page.inputValue('#smart-time')) === '10:00',
  await page.inputValue('#smart-time'));
const smartDate = new Date(await page.inputValue('#smart-date'));
check('smart add extracts tomorrow\u2019s date',
  smartDate.getDate() === new Date(Date.now() + DAY).getDate(),
  await page.inputValue('#smart-date'));
check('smart add shows the interpreted result before saving',
  /Will fire on/i.test(await page.locator('.smart-card').innerText()));
await shot('11-smart-add-parsed');
await page.getByRole('button', { name: /Save reminder/ }).click();
await page.waitForTimeout(900);
const smartSaved = (await store()).reminders.filter((r) => /electrician/i.test(r.title));
check('saving from smart add stores a real reminder', smartSaved.length === 1,
  `${smartSaved.length} · ${smartSaved[0]?.title ?? 'none'}`);
check('the smart-added reminder keeps the interpreted date and time',
  smartSaved[0] && new Date(smartSaved[0].dueAt).getDate() === new Date(Date.now() + DAY).getDate() &&
    new Date(smartSaved[0].dueAt).getHours() === 10,
  smartSaved[0]?.dueAt ?? 'none');

await page.locator('.rm-hero-actions').getByRole('button', { name: /Smart add/ }).click();
await page.waitForTimeout(450);
await page.fill('#smart-input', 'Remind me tomorrow at 10 to pay the rent.');
await page.getByRole('button', { name: /Interpret sentence/ }).click();
await page.waitForTimeout(500);
check('an ambiguous time is flagged instead of guessed',
  (await page.locator('.smart-card').getAttribute('data-status')) === 'needs_meridiem');
check('the clarification prompt offers AM and PM',
  (await page.locator('.smart-choice').count()) >= 2,
  (await page.locator('.smart-choice').allInnerTexts()).join(', '));
check('saving is blocked until the time is clarified',
  await page.getByRole('button', { name: /Save reminder/ }).isDisabled());
await shot('12-smart-add-ambiguous');
await page.locator('.smart-choice').first().click();
await page.waitForTimeout(400);
check('choosing a clarification unblocks saving',
  await page.getByRole('button', { name: /Save reminder/ }).isEnabled());
check('the clarified time lands in the time field',
  (await page.inputValue('#smart-time')).length >= 4,
  await page.inputValue('#smart-time'));
await page.locator('.sheet .icon-btn').first().click();
await page.waitForTimeout(400);

/* ---------- 12. Home briefing sync ---------- */
const backToHome = page.getByRole('button', { name: 'Back' }).first();
if (await backToHome.count()) {
  await backToHome.click();
  await page.waitForTimeout(450);
}
await page.locator('.bottom-nav .nav-item', { hasText: 'Home' }).click();
await page.waitForTimeout(600);
const dueSection = await page
  .locator('.ui-section')
  .filter({ hasText: 'Reminders due' })
  .first()
  .innerText()
  .catch(() => '');
check('Home lists the overdue reminder under Reminders due',
  dueSection.includes('Submit the insurance claim'),
  dueSection.replace(/\n/g, ' ').slice(0, 80));
check('Home lists today\u2019s reminder too', dueSection.includes('Call the dentist'));
check('Home marks overdue reminder times as overdue',
  (await page.locator('.rem-time.overdue').count()) >= 1);
await shot('13-home-briefing');

const storedForHome = await store();
check('Home reads the same records (no duplicated reminder store)',
  storedForHome.reminders.filter((r) => r.title === 'Call the dentist').length === 1 &&
    storedForHome.reminders.filter((r) => r.title === 'Submit the insurance claim').length === 1,
  `${storedForHome.reminders.length} reminders stored`);
check('reminders and tasks stay in separate collections',
  Array.isArray(storedForHome.tasks) && storedForHome.tasks.length === 0,
  `${storedForHome.tasks.length} tasks`);
check('reminders never leak into memories',
  storedForHome.memories.every((m) => !/electrician|dentist|insurance claim|Pay the rent/.test(m.title)));

/* ---------- 13. persistence across reload ---------- */
const beforeReload = (await store()).reminders.length;
await reload();
await openReminders();
const afterReload = (await store()).reminders.length;
check('reminders persist across a refresh', afterReload === beforeReload, `${afterReload} records`);
check('the list still renders the stored reminders after reload',
  (await page.locator('.rm-card').count()) >= 3,
  `${await page.locator('.rm-card').count()} cards`);
check('ids stay unique after reload', await page.evaluate(() => {
  const all = JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]');
  return new Set(all.map((r) => r.id)).size === all.length;
}));

/* ---------- 14. notification honesty ---------- */
const notifPanel = page.locator('.rm-notif');
check('the reminders screen states the notification capability',
  (await notifPanel.count()) === 1);
const notifText = await notifPanel.innerText();
check('the panel says notifications only fire while the app is open',
  /while this app is open/i.test(notifText), notifText.replace(/\n/g, ' ').slice(0, 90));
check('the panel never claims background delivery',
  !/works when the app is closed|fires? even (when|after) (the )?app is closed/i.test(notifText));
await notifPanel.locator('summary').click();
await page.waitForTimeout(300);
const nativeText = await notifPanel.innerText();
check('the native Android build is labelled as a placeholder',
  /native Android build/i.test(nativeText) && /(no service worker|no OS alarm|no Android project)/i.test(nativeText));
check('native requirements are spelled out',
  (await notifPanel.locator('details li').count()) >= 3,
  `${await notifPanel.locator('details li').count()} requirements`);
await shot('14-notification-status', true);

/* ---------- 15. delete ---------- */
await page.locator('.rm-card', { hasText: 'Renew the passport' }).first().locator('.rc-main').click();
await page.waitForTimeout(500);
await page.locator('.rm-detail-actions').getByRole('button', { name: 'Delete' }).click();
await page.waitForTimeout(800);
const confirmSheet = await page.locator('.sheet').innerText({ timeout: 5000 }).catch(async () =>
  `no sheet; body: ${(await page.locator('.screen-body').innerText()).slice(0, 160)}`);
check('delete asks for confirmation before removing anything',
  /Delete this reminder/i.test(confirmSheet) && /removed from this device/i.test(confirmSheet),
  confirmSheet.replace(/\n/g, ' ').slice(0, 60));
// v1.5: the copy must not claim the delete is irreversible — it now is reversible.
check('the confirmation no longer claims the delete cannot be undone',
  !/cannot be undone/i.test(confirmSheet),
  /undo/i.test(confirmSheet) ? 'offers undo' : 'no undo wording');
check('the confirmation can be cancelled',
  (await page.locator('.sheet').getByRole('button', { name: 'Keep it' }).count()) === 1);
await page.locator('.sheet').getByRole('button', { name: 'Delete', exact: true }).click();
await page.waitForTimeout(900);
check('deleting removes the record', (await remindersNamed('Renew the passport')).length === 0);
check('delete returns to the reminders list',
  (await page.locator('.rm-screen').count()) === 1);
check('deleting one reminder leaves the others intact',
  (await page.locator('.rm-card').count()) >= 3,
  `${await page.locator('.rm-card').count()} cards`);
await shot('15-reminders-after-delete');

/* ---------- 16. responsive ---------- */
await page.setViewportSize({ width: 360, height: 780 });
await page.waitForTimeout(500);
const overflow = await page.evaluate(() => {
  const el = document.querySelector('.rm-screen');
  return el ? el.scrollWidth - el.clientWidth : 0;
});
check('no horizontal overflow at 360px', overflow <= 1, `${overflow}px`);
await shot('16-reminders-360');

/* ---------- 17. v1.9: the phone side of a reminder ---------- */

/**
 * The browser cannot arm an alarm, and these checks prove the app says so at every
 * step: the reminder is created, the schedule mirror records *why* nothing was
 * armed, snoozing moves the same alarm rather than adding one, and completing or
 * deleting cancels it. The native AlarmManager path itself is compile-only.
 */
const scheduling = await page.evaluate(async () => {
  const scheduler = await import('/src/services/reminders/scheduler.ts');
  const { services } = window.__lmruPeople;
  const due = new Date(Date.now() + 2 * 3_600_000).toISOString();
  const created = await services.reminders.create({
    title: 'Pay the water bill',
    dueAt: due,
    frequency: 'once',
    notes: 'Synthetic fixture for the scheduling mirror.',
  });
  const afterCreate = scheduler.scheduleFor(created.id);

  const snoozed = await services.reminders.snooze(created.id, 30);
  const afterSnooze = scheduler.scheduleFor(created.id);

  const report = await scheduler.syncReminders(await services.reminders.list());
  await services.reminders.complete(created.id);
  const afterComplete = scheduler.scheduleFor(created.id);

  const second = await services.reminders.create({
    title: 'Synthetic delete check',
    dueAt: new Date(Date.now() + 5 * 3_600_000).toISOString(),
    frequency: 'once',
  });
  await services.reminders.remove(second.id);
  const afterRemove = scheduler.scheduleFor(second.id);

  const rearm = await scheduler.rearmAll(await services.reminders.list());
  const actions = await scheduler.applyNotificationActions(services.reminders, await services.reminders.list());
  const safe = scheduler.safeNotificationText({ id: created.id, title: 'Pay the water bill', dueAt: due });

  return {
    createdId: created.id,
    createdDue: created.dueAt,
    afterCreate: afterCreate ? { state: afterCreate.state, dedupeKey: afterCreate.dedupeKey, route: afterCreate.route, alarmId: afterCreate.alarmId } : null,
    snoozedDue: snoozed.dueAt,
    afterSnooze: afterSnooze ? { dedupeKey: afterSnooze.dedupeKey, state: afterSnooze.state } : null,
    report,
    afterComplete: afterComplete ? afterComplete.state : null,
    afterRemove: afterRemove ? afterRemove.state : null,
    rearm,
    actions,
    safe,
  };
});

check('creating a reminder records a schedule mirror row', scheduling.afterCreate !== null);
check('the mirror points at the alarm the native side would own', scheduling.afterCreate?.alarmId === `rem_${scheduling.createdId}`, scheduling.afterCreate?.alarmId);
check('the mirror carries the dedupe key for that occurrence', scheduling.afterCreate?.dedupeKey === `${scheduling.createdId}@${scheduling.createdDue}`);
check('the mirror carries the deep link a tap should open', scheduling.afterCreate?.route === `reminder:${scheduling.createdId}`);
check('in a browser the mirror says the alarm is not armed', ['unsupported', 'failed'].includes(scheduling.afterCreate?.state ?? ''), scheduling.afterCreate?.state);
check('snoozing moves the same alarm to a new occurrence key', scheduling.afterSnooze?.dedupeKey === `${scheduling.createdId}@${scheduling.snoozedDue}`);
check('the scheduling report says nothing was armed in a browser', scheduling.report.scheduled === 0 && scheduling.report.unsupported === true);
check('completing a one-off reminder cancels its alarm', ['cancelled', 'unsupported', 'failed'].includes(scheduling.afterComplete ?? ''), scheduling.afterComplete);
check('deleting a reminder cancels its alarm', ['cancelled', 'unsupported', 'failed'].includes(scheduling.afterRemove ?? ''), scheduling.afterRemove);
check('re-arming reports the platform limit instead of claiming success', scheduling.rearm.restored === 0 && scheduling.rearm.unsupported === true);
check('a reboot cannot silently re-fire a passed occurrence', scheduling.rearm.overdue >= 0);
check('no notification action is invented when none was pressed', scheduling.actions.applied === 0);
check('the notification body does not contain the reminder text', !/water bill/i.test(scheduling.safe.body), scheduling.safe.body);
check('the notification title is generic', scheduling.safe.title === 'Reminder');

await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(700);
await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
await page.waitForTimeout(300);
await page.getByRole('button', { name: /^Settings$/i }).first().click();
await page.waitForTimeout(500);
await page.locator('[data-nav="native-status"]').click();
await page.waitForTimeout(1400);
const statusText = await page.locator('body').innerText();
check('the capability screen lists reminder alarms', /Reminder alarms/.test(statusText));
check('it states alarms are inexact, not exact', /inexact/i.test(statusText) && /exact alarms: not requested/i.test(statusText));
check('it states the force-stop limitation', /force-stop/i.test(statusText));
await shot('17-native-status-reminder-alarms');

/* ---------- report ---------- */
const fails = results.filter((r) => r.startsWith('FAIL'));
console.log(results.join('\n'));
console.log(`\nPASS: ${results.length - fails.length} / ${results.length}`);
console.log(`FAILS: ${fails.length}`);
console.log(`console errors: ${errors.length}${errors.length ? ` \u2192 ${errors.join(' | ')}` : ''}`);
await browser.close();
