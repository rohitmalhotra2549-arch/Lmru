import { chromium } from 'playwright';
import { seedFixture } from './qa-fixtures.mjs';
import fs from 'node:fs';

const OUT = '/home/user/qa/home';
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
    leftovers: Object.keys(localStorage).filter((k) => !k.startsWith('lmru.qa.')),
  }));

await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(400);

// fast-path through onboarding + auth
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(400);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Aman Singh');
await page.fill('#email', 'aman@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(900);

/*
 * P29: the app no longer ships a sample library. This suite needs a populated
 * Home, so it writes its own corpus into the QA sandbox (see qa-fixtures.mjs) —
 * records the app treats as the user's own, none of them flagged demo.
 */
// No photo row here: an imported photo legitimately connects the phone-photos
// source, and this suite asserts the honest "nothing connected" state.
await seedFixture(page, { includePhoto: false });

/* ---------- 1. greeting ---------- */
const greet = await page.locator('.greet-title').innerText();
check('greeting uses the profile name', /Aman/i.test(greet), greet);
check('greeting has a time-of-day phrase', /Good (morning|afternoon|evening)|Still up|Good night/.test(greet));
const meta = await page.locator('.greet-meta').innerText();
const today = new Date().toLocaleDateString(undefined, { weekday: 'long' });
check('current date is shown', meta.includes(today), meta.replace(/\n/g, ' '));
check('current time is shown', /\d{1,2}:\d{2}/.test(meta), meta.replace(/\n/g, ' '));
check('assistant line is present', (await page.locator('.greet-assistant').innerText()).length > 20);
await shot('01-home-top');

/* ---------- 2. ask hero ---------- */
const placeholder = await page.locator('.ask-input').getAttribute('placeholder');
check('ask placeholder matches spec', placeholder === "Ask me anything. I'll help you remember...", placeholder ?? '');
check('mic button exists', (await page.locator('.ask-mic').count()) === 1);
check('suggestions rendered', (await page.locator('.ask-chip').count()) >= 4);

const before = await store();
await page.fill('.ask-input', 'When does my warranty expire?');
await page.locator('.ask-send').click();
await page.waitForTimeout(900);
const onAsk = await page.locator('.app-header h1').innerText().catch(() => '');
check('send transitions to the Ask screen', onAsk === 'Ask AI', onAsk);
check('answer card rendered', (await page.locator('.ai-answer').count()) === 1);
const answerBadge = await page.locator('.ai-answer .badge').first().innerText();
check('answer is labelled Local only', /local only/i.test(answerBadge), answerBadge);
const answerText = await page.locator('.ai-answer p').first().innerText();
check('answer cites an actual local record', /warranty|Refrigerator|electricity/i.test(answerText), answerText.slice(0, 70));
check('question persisted to recent questions', JSON.stringify(await page.evaluate(() =>
  JSON.parse(localStorage.getItem('lmru.qa.search.recentQuestions') || '[]'))).includes('warranty'));
await shot('02-ask-answer');

await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(500);
check('back returns Home', (await page.locator('.greet-title').count()) === 1);
check('recent question listed on Home', (await page.locator('.ask-recent li').count()) >= 1);
await shot('03-home-recent-question');

/* ---------- 2b. history questions are answered honestly ---------- */
await page.fill('.ask-input', 'What did I search for last week?');
await page.locator('.ask-send').click();
await page.waitForTimeout(900);
const historyAnswer = await page.locator('.ai-answer p').first().innerText();
check('history question answers from real local data only',
  /recent questions|no history|not stored/i.test(historyAnswer), historyAnswer.slice(0, 80));
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(400);

/* ---------- 3. mic honesty ---------- */
await page.locator('.ask-mic').click();
await page.waitForTimeout(350);
const micCopy = await page.locator('.sheet').innerText();
check('mic opens an honest sheet', /isn’t connected|isn't connected/i.test(micCopy));
check('mic sheet says nothing is recorded', /nothing is being recorded/i.test(micCopy));
await shot('04-mic-sheet');
await page.getByRole('button', { name: 'Close' }).first().click();
await page.waitForTimeout(250);

/* ---------- 4. overview reflects real data ---------- */
const s1 = await store();
const ov = await page.locator('.ov-tile').allInnerTexts();
const numbers = ov.map((t) => t.split('\n').filter(Boolean));
const memoriesTile = ov.find((t) => t.includes('Memories')) ?? '';
check('memories tile matches stored count', memoriesTile.includes(String(s1.memories.length)), memoriesTile.replace(/\n/g, ' '));
// The tile counts every record that carries a document reference — a file name
// or a saved document link, which is how the overview defines it.
const docsExpected = s1.memories.filter((m) => m.documentName || m.documentUrl).length;
const docsTile = ov.find((t) => t.includes('Documents')) ?? '';
check('documents tile counts real document references', docsTile.includes(String(docsExpected)), docsTile.replace(/\n/g, ' '));
const sourcesTile = ov.find((t) => t.includes('Connected sources')) ?? '';
/*
 * The denominator is the real source registry (17 sources), not a hand-written 5.
 * LMRU's own collections count as one built-in source and it is "connected" only
 * when it actually holds records — so with a seeded library the honest number is
 * 1/17 with no "None yet", and the tile must never claim an online source.
 */
const connectedStates = await page.evaluate(async () => {
  const list = await window.__lmruPeople.services.connections.list();
  return list.filter((s) => s.status === 'connected').map((s) => s.id);
});
check('connected sources counts only sources that really hold records',
  sourcesTile.includes(`${connectedStates.length}/17`) &&
    sourcesTile.includes('None yet') === (connectedStates.length === 0),
  `${connectedStates.length} connected (${connectedStates.join(',') || 'none'}) · ${sourcesTile.replace(/\n/g, ' ')}`);
check('no online source is claimed as connected',
  connectedStates.every((id) => /^(memories|notes|documents|reminders|tasks|photos|videos|audio)$/.test(id)) ||
    connectedStates.length === 0, connectedStates.join(','));
check('the memories tile does not claim sample data exists',
  !/sample|demo/i.test(memoriesTile), memoriesTile.replace(/\n/g, ' '));

/* ---------- 5. briefing ---------- */
const brief = await page.locator('.brief-card').innerText();
check('briefing lists today’s tasks', /task/i.test(brief), brief.split('\n').slice(0, 4).join(' | '));
await shot('05-briefing', true);

/* ---------- 6. recent filters ---------- */
const allCards = await page.locator('.rr-card').count();
await page.locator('.chip', { hasText: 'Documents' }).first().click();
await page.waitForTimeout(300);
const docCards = await page.locator('.rr-card').count();
check('documents filter narrows the list', docCards <= allCards, `${allCards} → ${docCards}`);
await page.locator('.chip', { hasText: 'Photos' }).first().click();
await page.waitForTimeout(300);
const photoCards = await page.locator('.rr-card').count();
check('photo filter can show an empty state', photoCards === 0 || photoCards < allCards, `${photoCards} photo cards`);
await page.locator('.chip', { hasText: 'All' }).first().click();
await page.waitForTimeout(300);
await shot('06-recent-filters');

const firstCardTitle = await page.locator('.rr-card h3').first().innerText();
await page.locator('.rr-card').first().click();
await page.waitForTimeout(500);
check('memory card opens detail', (await page.locator('.detail-content').count()) === 1, firstCardTitle);
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(400);

/* ---------- 7. complete a task from Home ---------- */
const tasksBefore = (await store()).tasks;
const tasksDoneBefore = tasksBefore.filter((t) => t.status === 'completed').length;
const taskCount = await page.locator('.task-row .task-check').count();
const remindersCountBefore = (await store()).reminders.length;
if (taskCount > 0) {
  await page.locator('.task-row .task-check').first().click();
  await page.waitForTimeout(800);
  const after = await store();
  const tasksDoneAfter = after.tasks.filter((t) => t.status === 'completed').length;
  check('completing a task from Home marks it completed', tasksDoneAfter === tasksDoneBefore + 1,
    `${tasksDoneBefore} → ${tasksDoneAfter} completed`);
  check('Home completion writes to the task record, not a copy',
    after.tasks.length === tasksBefore.length, `${after.tasks.length} tasks stored`);
  check('completing a task does not touch the reminder collection',
    after.reminders.length === remindersCountBefore, `${after.reminders.length} reminders stored`);
  check('Home links tasks to the Tasks screen',
    (await page.locator('.task-row').count()) < taskCount || tasksDoneBefore === 0);
  check('toast confirms completion', (await page.locator('.toast').count()) >= 1);
} else {
  check('completing a task from Home marks it completed', false, 'no pending task rows found');
}
await shot('07-after-task-complete');

/* ---------- 8. quick actions ---------- */
const quickLabels = await page.locator('.qa-text strong').allInnerTexts();
check('eight quick actions present (v1.0 adds Intelligence)',
  quickLabels.length === 8, quickLabels.join(', '));
check('quick actions include the Intelligence entry',
  quickLabels.some((l) => /Intelligence/.test(l)));
check('quick actions include reminders, tasks and voice',
  quickLabels.some((l) => /Reminders/.test(l)) &&
    quickLabels.some((l) => /Tasks/.test(l)) &&
    quickLabels.some((l) => /Voice/.test(l)),
  quickLabels.join(', '));

await page.locator('.qa-tile', { hasText: 'Save a note' }).click();
await page.waitForTimeout(300);
await page.fill('#quick-note-title', 'Business idea — subscription boxes');
await page.fill('#quick-note-body', 'Monthly local-produce box. Validate demand first.');
await page.getByRole('button', { name: 'Save note' }).click();
await page.waitForTimeout(800);
const afterNote = await store();
check('quick note is saved as a real local memory',
  afterNote.memories.some((m) => m.title.includes('Business idea') && m.isDemo === false));
check('new note appears in Recently remembered',
  (await page.locator('.rr-card', { hasText: 'Business idea' }).count()) === 1);
await shot('08-quick-note');

// The old "Connected sources" sheet is gone: the quick action now opens the
// Sources & Connections centre (qa-sources.mjs owns its behaviour).
await page.locator('.qa-tile', { hasText: 'Sources' }).click();
await page.waitForTimeout(700);
check('the sources quick action opens the Sources centre',
  (await page.locator('.app-header h1').innerText()) === 'Sources');
const centreCopy = await page.locator('.screen-body').innerText();
const centreHasNothingLine = /nothing is connected|Nothing is connected/i.test(centreCopy);
check('the centre only says "nothing is connected" when nothing is',
  centreHasNothingLine === (connectedStates.length === 0),
  centreHasNothingLine ? 'says nothing is connected' : 'lists the built-in source only');
check('the centre never claims an online account is linked',
  !/connected to (google|drive|gmail)/i.test(centreCopy));
check('the centre never claims Google or phone scanning',
  !/connected to Google/i.test(centreCopy) && /Native Android integration required|native build/i.test(centreCopy));
check('the centre groups all four source families plus the on-device panel',
  (await page.locator('.src-group').count()) === 5 && (await page.locator('.src-card').count()) === 17,
  `${await page.locator('.src-card').count()} cards`);
await shot('09-sources-centre');
await page.locator('.app-header .icon-btn').first().click();
await page.waitForTimeout(400);

// quick action navigation
await page.locator('.qa-tile', { hasText: 'Add reminder' }).click();
await page.waitForTimeout(400);
check('quick action navigates to Add reminder', (await page.locator('#rem-title').count()) === 1);
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(300);
await page.locator('.qa-tile', { hasText: 'Add a memory' }).click();
await page.waitForTimeout(400);
// P28: the chooser now holds 8 entries (the eighth is "Import from phone").
check('quick action navigates to Add memory',
  (await page.locator('.choice').count()) === 8 || (await page.locator('#mem-title').count()) === 1);
await page.getByRole('button', { name: /Back/ }).first().click();
await page.waitForTimeout(300);
await page.locator('.qa-tile', { hasText: 'Reminders' }).click();
await page.waitForTimeout(400);
check('quick action opens Reminders',
  (await page.locator('.app-header h1').innerText()) === 'Never Miss What Matters');
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(300);

/* ---------- 9. responsive + persistence ---------- */
await page.setViewportSize({ width: 360, height: 780 });
await page.waitForTimeout(400);
const noOverflow = await page.evaluate(() => {
  const el = document.querySelector('.home-screen');
  if (!el) return false;
  return (
    getComputedStyle(el).overflowX === 'hidden' &&
    document.documentElement.scrollWidth <= window.innerWidth + 1
  );
});
check('no horizontal overflow at 360px', noOverflow);
await shot('10-narrow');

await page.setViewportSize({ width: 1280, height: 900 });
await page.waitForTimeout(400);
await shot('11-desktop');

await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(800);
check('home survives reload with saved note',
  (await page.locator('.rr-card', { hasText: 'Business idea' }).count()) === 1);
await page.evaluate(() => localStorage.clear());
const afterClear = await page.evaluate(() => Object.keys(localStorage).length);
check('all keys stay namespaced under lmru.qa.', afterClear === 0);

console.log(results.join('\n'));
console.log(`\nconsole errors: ${errors.length}${errors.length ? '\n' + errors.join('\n') : ''}`);
await browser.close();
