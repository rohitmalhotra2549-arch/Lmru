/**
 * QA — Tasks.
 *
 * Covers the task half of the phase: create / edit / delete, complete / reopen,
 * in-progress status, deadline rules (past = overdue, none = no deadline),
 * progress, filters and search, Home briefing sync, separation from reminders
 * and memories, persistence, and responsive layout.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/tasks';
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
const inFourDays = new Date(Date.now() + 4 * DAY);
const yesterday = new Date(Date.now() - DAY);

const store = () =>
  page.evaluate(() => ({
    memories: JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]'),
    reminders: JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]'),
    tasks: JSON.parse(localStorage.getItem('lmru.qa.tasks') || '[]'),
  }));
const taskNamed = async (title) => (await store()).tasks.filter((t) => t.title === title);
const openTasks = async () => {
  await page.locator('.bottom-nav .nav-item', { hasText: 'Home' }).click();
  await page.waitForTimeout(350);
  await page.locator('.qa-tile', { hasText: 'Tasks' }).click();
  await page.waitForTimeout(600);
};
const reload = async () => {
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
};
const backHome = async () => {
  const back = page.getByRole('button', { name: 'Back' }).first();
  if (await back.count()) {
    await back.click();
    await page.waitForTimeout(500);
  }
};

/* ---------- account ---------- */
await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await reload();
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Karan Mehta');
await page.fill('#email', 'karan@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(900);

/* ---------- 1. entry points + empty state ---------- */
await page.locator('.qa-tile', { hasText: 'Tasks' }).click();
await page.waitForTimeout(600);
check('Quick Actions opens the Tasks screen',
  (await page.locator('.app-header h1').innerText()) === 'Tasks');
check('tasks screen uses its own hero copy',
  (await page.locator('.rm-sub').innerText()) === 'Small steps, tracked properly.');
check('a new account has no stored tasks', (await store()).tasks.length === 0);
check('the empty state explains what tasks are',
  /No tasks yet/i.test(await page.locator('.tasks-body').innerText()));
check('the progress bar is shown even when empty',
  (await page.locator('.task-progress').count()) === 1 &&
    /0 of 0 done/.test(await page.locator('.task-progress').innerText()));
await shot('01-tasks-empty', true);
await backHome();
await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
await page.waitForTimeout(400);
check('Profile offers a Tasks entry point',
  (await page.locator('.list-item', { hasText: 'Tasks' }).count()) === 1);
await page.locator('.list-item', { hasText: 'Tasks' }).click();
await page.waitForTimeout(600);
check('the Profile entry point opens Tasks',
  (await page.locator('.app-header h1').innerText()) === 'Tasks');
await backHome();

/* ---------- 2. create a task with a deadline ---------- */
await openTasks();
await page.locator('.rm-hero-actions').getByRole('button', { name: /Add task/ }).click();
await page.waitForTimeout(500);
check('the task editor opens as a sheet with a title field',
  (await page.locator('.sheet h2').innerText()) === 'New task' &&
    (await page.locator('#task-title').count()) === 1);
await page.fill('#task-title', 'Send the signed rent agreement');
await page.fill('#task-desc', 'Scan page 2 and email it.');
await page.fill('#task-date', dateStamp(today));
// A time later today, so the task is "due today" whenever the suite runs.
const dueTime = new Date().getHours() >= 22 ? '23:55' : '23:30';
await page.fill('#task-time', dueTime);
await page.locator('.chip-row[aria-label="Task priority"]').getByRole('button', { name: 'High' }).click();
await page.selectOption('#task-category', 'work');
await page.locator('.sheet .task-editor').getByRole('button', { name: 'Add task' }).click();
await page.waitForTimeout(900);

const agreement = await taskNamed('Send the signed rent agreement');
check('creating a task stores exactly one record', agreement.length === 1, `${agreement.length}`);
const agreementRec = agreement[0] ?? {};
check('the task keeps its description, category and priority',
  agreementRec.description === 'Scan page 2 and email it.' &&
    agreementRec.category === 'work' &&
    agreementRec.priority === 'high');
check('the task keeps the chosen deadline',
  new Date(agreementRec.deadline).getHours() === Number(dueTime.slice(0, 2)) &&
    new Date(agreementRec.deadline).getDate() === today.getDate(),
  agreementRec.deadline);
check('the task starts as pending', agreementRec.status === 'pending', agreementRec.status);
const expectedSection =
  new Date(agreementRec.deadline).getTime() > Date.now() ? 'task-today' : 'task-overdue';
check(`the task appears under ${expectedSection}`,
  (await page
    .locator(`.rm-section[data-section="${expectedSection}"] .task-card`, { hasText: 'rent agreement' })
    .count()) === 1);
check('the task card shows priority, category and status',
  (await page.locator('.task-card', { hasText: 'rent agreement' }).locator('.rm-prio').count()) === 1 &&
    (await page.locator('.task-card', { hasText: 'rent agreement' }).locator('.rm-cat').count()) === 1 &&
    (await page.locator('.task-card', { hasText: 'rent agreement' }).locator('.rm-status').count()) === 1);
check('the progress line counts the new task',
  /0 of 1 done/.test(await page.locator('.task-progress').innerText()),
  await page.locator('.task-progress').innerText());
await shot('02-tasks-created');

/* ---------- 3. validation ---------- */
await page.locator('.rm-hero-actions').getByRole('button', { name: /Add task/ }).click();
await page.waitForTimeout(400);
await page.locator('.sheet .task-editor').getByRole('button', { name: 'Add task' }).click();
await page.waitForTimeout(400);
check('a task without a title is rejected',
  (await page.locator('.field-error').count()) === 1,
  await page.locator('.field-error').innerText().catch(() => 'none'));
check('the rejected task is not stored', (await store()).tasks.length === 1);
await shot('03-tasks-validation');

/* ---------- 4. deadlines: past = overdue, none = no deadline ---------- */
await page.fill('#task-title', 'File the insurance claim');
await page.fill('#task-date', dateStamp(yesterday));
await page.fill('#task-time', '11:00');
await page.locator('.sheet .task-editor').getByRole('button', { name: 'Add task' }).click();
await page.waitForTimeout(900);
const claim = await taskNamed('File the insurance claim');
check('a task may be saved with a past deadline (it becomes overdue)',
  claim.length === 1, `${claim.length}`);
const claimCard = page.locator('.task-card', { hasText: 'insurance claim' });
check('a past incomplete task is grouped under Overdue',
  (await page.locator('.rm-section[data-section="task-overdue"] .task-card', { hasText: 'insurance claim' }).count()) === 1);
check('the overdue task carries an Overdue chip',
  (await claimCard.locator('.rm-chip.rm-state.overdue').count()) === 1);
check('the overdue task is labelled with its passed deadline',
  /Overdue|yesterday|Yesterday/i.test(await claimCard.innerText()),
  (await claimCard.innerText()).replace(/\n/g, ' ').slice(0, 70));

await page.locator('.rm-hero-actions').getByRole('button', { name: /Add task/ }).click();
await page.waitForTimeout(400);
await page.fill('#task-title', 'Read the insurance fine print');
await page.locator('.task-toggle input').check();
await page.locator('.chip-row[aria-label="Task priority"]').getByRole('button', { name: 'Low' }).click();
await page.locator('.sheet .task-editor').getByRole('button', { name: 'Add task' }).click();
await page.waitForTimeout(900);
const noDeadline = await taskNamed('Read the insurance fine print');
check('a task can be saved with no deadline',
  noDeadline.length === 1 && noDeadline[0].deadline === undefined,
  `${noDeadline[0]?.deadline ?? 'none'}`);
check('a deadline-less task is grouped under No deadline',
  (await page.locator('.rm-section[data-section="task-nodeadline"] .task-card', { hasText: 'fine print' }).count()) === 1);
check('a deadline-less task is not treated as overdue',
  (await page.locator('.task-card', { hasText: 'fine print' }).locator('.rm-state.overdue').count()) === 0);
await shot('04-tasks-deadlines', true);

/* ---------- 5. in-progress status ---------- */
await page.locator('.task-card', { hasText: 'rent agreement' }).getByRole('button', { name: 'Start', exact: true }).click();
await page.waitForTimeout(800);
check('Start moves the task to in progress',
  (await taskNamed('Send the signed rent agreement'))[0]?.status === 'in_progress',
  (await taskNamed('Send the signed rent agreement'))[0]?.status);
check('an in-progress task shows its status chip',
  /In progress/i.test(await page.locator('.task-card', { hasText: 'rent agreement' }).innerText()));
await page.locator('.task-card', { hasText: 'rent agreement' }).getByRole('button', { name: 'Pause', exact: true }).click();
await page.waitForTimeout(800);
check('Pause returns the task to pending',
  (await taskNamed('Send the signed rent agreement'))[0]?.status === 'pending');
await page.locator('.task-card', { hasText: 'rent agreement' }).getByRole('button', { name: 'Start', exact: true }).click();
await page.waitForTimeout(700);

/* ---------- 6. complete / reopen + progress ---------- */
await page.locator('.task-card', { hasText: 'rent agreement' }).locator('.rc-check').click();
await page.waitForTimeout(800);
const doneRec = (await taskNamed('Send the signed rent agreement'))[0] ?? {};
check('ticking a task stores status completed', doneRec.status === 'completed', doneRec.status);
check('completing a task records a completion time', !!doneRec.completedAt);
check('the completed task moves to the Completed section',
  (await page.locator('.rm-section[data-section="task-completed"] .task-card', { hasText: 'rent agreement' }).count()) === 1);
check('completed work is excluded from the open counts',
  /2 open/.test(await page.locator('.rm-count-line').innerText()) &&
    !/3 open/.test(await page.locator('.rm-count-line').innerText()),
  await page.locator('.rm-count-line').innerText());
const progressText = await page.locator('.task-progress').innerText();
check('the progress bar counts the completed task',
  /1 of 3 done/.test(progressText) && /33%/.test(progressText),
  progressText.replace(/\n/g, ' '));
check('the progress fill matches the percentage',
  (await page.locator('.task-progress-fill').evaluate((el) => el.style.width)) === '33%',
  await page.locator('.task-progress-fill').evaluate((el) => el.style.width));
await shot('05-tasks-completed');
await page.locator('.task-card', { hasText: 'rent agreement' }).getByRole('button', { name: 'Reopen', exact: true }).click();
await page.waitForTimeout(800);
check('Reopen makes the task open again',
  (await taskNamed('Send the signed rent agreement'))[0]?.status !== 'completed');
check('the reopened task leaves the Completed section',
  (await page.locator('.rm-section[data-section="task-completed"] .task-card', { hasText: 'rent agreement' }).count()) === 0);

/* ---------- 7. edit ---------- */
await page.locator('.task-card', { hasText: 'rent agreement' }).getByRole('button', { name: 'Edit', exact: true }).click();
await page.waitForTimeout(500);
check('the edit sheet pre-fills the stored task',
  (await page.inputValue('#task-title')) === 'Send the signed rent agreement' &&
    (await page.inputValue('#task-desc')) === 'Scan page 2 and email it.');
await page.fill('#task-title', 'Send the signed rent agreement today');
await page.fill('#task-date', dateStamp(inFourDays));
await page.fill('#task-time', '12:00');
await page.locator('.chip-row[aria-label="Task priority"]').getByRole('button', { name: 'Urgent' }).click();
await page.getByRole('button', { name: 'Save changes' }).click();
await page.waitForTimeout(900);
const edited = await taskNamed('Send the signed rent agreement today');
check('editing updates the same record', edited.length === 1 && (await store()).tasks.length === 3,
  `${(await store()).tasks.length} tasks`);
check('editing keeps the task id', edited[0]?.id === agreementRec.id);
check('editing saves the new priority and deadline',
  edited[0]?.priority === 'urgent' &&
    new Date(edited[0].deadline).getDate() === inFourDays.getDate(),
  `${edited[0]?.priority} / ${edited[0]?.deadline}`);
check('the rescheduled task moves to Upcoming deadlines',
  (await page.locator('.rm-section[data-section="task-upcoming"] .task-card', { hasText: 'today' }).count()) === 1);
await shot('06-tasks-edited');

/* ---------- 8. filters + search + sort ---------- */
const filterLabels = await page.locator('.rm-toolbar .chip').allInnerTexts();
check('all six task filters are offered',
  ['All', 'Open', 'Due today', 'Overdue', 'Completed', 'High priority'].every((f) =>
    filterLabels.includes(f)),
  filterLabels.join(', '));

await page.locator('.rm-toolbar .chip', { hasText: 'Overdue' }).click();
await page.waitForTimeout(400);
check('the Overdue filter shows only overdue tasks',
  (await page.locator('.task-card').count()) === 1 &&
    (await page.locator('.task-card', { hasText: 'insurance claim' }).count()) === 1);
await page.locator('.rm-toolbar .chip', { hasText: 'Open' }).click();
await page.waitForTimeout(400);
check('the Open filter hides completed work',
  (await page.locator('.rm-card.done, .task-card.done').count()) === 0 &&
    (await page.locator('.task-card').count()) === 3);
await page.locator('.rm-toolbar .chip', { hasText: 'High priority' }).click();
await page.waitForTimeout(400);
const highTaskCount = await page.locator('.task-card').count();
check('the High priority filter narrows to urgent/high tasks',
  highTaskCount >= 1 &&
    (await page.locator('.task-card .rm-prio').allInnerTexts()).every((p) => /High|Urgent/i.test(p)),
  `${highTaskCount} cards`);
await page.locator('.rm-toolbar .chip', { hasText: 'Completed' }).click();
await page.waitForTimeout(400);
check('the Completed filter shows the completed state or its empty state',
  (await page.locator('.task-card').count()) === 0 || (await page.locator('.task-card.done').count()) >= 1);
await page.locator('.rm-toolbar .chip', { hasText: 'All' }).first().click();
await page.waitForTimeout(400);

await page.locator('.rm-hero-actions .icon-btn').click();
await page.waitForTimeout(300);
await page.fill('.rm-search-input', 'fine print');
await page.waitForTimeout(400);
check('search matches task titles',
  (await page.locator('.task-card').count()) === 1 &&
    (await page.locator('.task-card', { hasText: 'fine print' }).count()) === 1);
await page.fill('.rm-search-input', 'Scan page');
await page.waitForTimeout(400);
check('search matches task descriptions',
  (await page.locator('.task-card').count()) === 1,
  `${await page.locator('.task-card').count()} cards`);
await page.fill('.rm-search-input', 'zzzz');
await page.waitForTimeout(400);
check('a search with no matches shows the no-results state',
  (await page.locator('.rm-none').count()) === 1);
await page.fill('.rm-search-input', '');
await page.waitForTimeout(300);
await page.locator('.rm-hero-actions .icon-btn').click();
await page.waitForTimeout(300);

const sortBefore = await page.locator('.rm-sort').getAttribute('aria-label');
await page.locator('.rm-sort').click();
await page.waitForTimeout(400);
const sortAfter = await page.locator('.rm-sort').getAttribute('aria-label');
check('tasks can be sorted by priority as well as deadline',
  sortBefore !== sortAfter, `${sortBefore} \u2192 ${sortAfter}`);
await shot('07-tasks-filters');
await page.locator('.rm-sort').click();
await page.waitForTimeout(300);

/* ---------- 9. Home briefing sync ---------- */
await backHome();
await page.waitForTimeout(600);
const homeTasks = await page
  .locator('.ui-section')
  .filter({ hasText: 'Tasks due' })
  .first()
  .innerText()
  .catch(() => '');
check('Home shows an overdue task in the briefing',
  /insurance claim/i.test(homeTasks), homeTasks.replace(/\n/g, ' ').slice(0, 90));
check('Home marks overdue task rows as overdue',
  (await page.locator('.task-meta.overdue').count()) >= 1);
check('Home task rows can be completed inline',
  (await page.locator('.task-row .task-check').count()) >= 1);
const beforeHomeComplete = await store();
await page.locator('.task-row', { hasText: 'insurance claim' }).locator('.task-check').first().click();
await page.waitForTimeout(900);
const afterHomeComplete = await store();
check('completing from Home updates the task record itself',
  afterHomeComplete.tasks.length === beforeHomeComplete.tasks.length &&
    afterHomeComplete.tasks.find((t) => /insurance claim/.test(t.title))?.status === 'completed',
  `${afterHomeComplete.tasks.filter((t) => t.status === 'completed').length} completed`);
check('completing a task from Home leaves reminders untouched',
  afterHomeComplete.reminders.length === beforeHomeComplete.reminders.length);
await shot('08-home-task-sync');

/* ---------- 10. separation + persistence ---------- */
await reload();
await openTasks();
const afterReload = await store();
check('tasks persist across a refresh', afterReload.tasks.length === 3, `${afterReload.tasks.length} tasks`);
check('tasks are stored apart from reminders', afterReload.reminders.length === 0);
check('tasks are stored apart from memories', afterReload.memories.length === 0);
check('task ids are unique', await page.evaluate(() => {
  const all = JSON.parse(localStorage.getItem('lmru.qa.tasks') || '[]');
  return new Set(all.map((t) => t.id)).size === all.length;
}));
check('the completed task survives a refresh',
  afterReload.tasks.find((t) => /insurance claim/.test(t.title))?.status === 'completed');
check('the task list renders after a refresh',
  (await page.locator('.task-card').count()) === 3, `${await page.locator('.task-card').count()} cards`);

/* ---------- 11. delete ---------- */
await page.locator('.task-card', { hasText: 'fine print' }).getByRole('button', { name: 'Edit', exact: true }).click();
await page.waitForTimeout(500);
await page.getByRole('button', { name: /Delete task/ }).click();
await page.waitForTimeout(400);
check('deleting a task asks for confirmation',
  /Delete \u201cRead the insurance fine print\u201d permanently\?/i.test(
    await page.locator('.task-delete-confirm').innerText().catch(() => ''),
  ) || /permanently/i.test(await page.locator('.sheet').innerText()));
await page.getByRole('button', { name: /Delete permanently/ }).click();
await page.waitForTimeout(900);
check('deleting removes the task record',
  (await taskNamed('Read the insurance fine print')).length === 0);
check('deleting leaves the other tasks alone',
  (await store()).tasks.length === 2 && (await page.locator('.task-card').count()) === 2,
  `${(await store()).tasks.length} stored`);
await shot('09-tasks-after-delete', true);

/* ---------- 12. responsive ---------- */
await page.setViewportSize({ width: 360, height: 780 });
await page.waitForTimeout(500);
const overflow = await page.evaluate(() => {
  const el = document.querySelector('.tasks-screen');
  return el ? el.scrollWidth - el.clientWidth : 0;
});
check('no horizontal overflow at 360px', overflow <= 1, `${overflow}px`);
await shot('10-tasks-360');

/* ---------- report ---------- */
const fails = results.filter((r) => r.startsWith('FAIL'));
console.log(results.join('\n'));
console.log(`\nPASS: ${results.length - fails.length} / ${results.length}`);
console.log(`FAILS: ${fails.length}`);
console.log(`console errors: ${errors.length}${errors.length ? ` \u2192 ${errors.join(' | ')}` : ''}`);
await browser.close();
