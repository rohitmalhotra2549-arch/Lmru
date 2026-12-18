import { chromium } from 'playwright';
import { seedFixture, FIXTURE_COUNTS } from './qa-fixtures.mjs';
import fs from 'node:fs';

const OUT = '/home/user/qa/ask';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  fs.writeFileSync('/tmp/qa-ask.txt', results.join('\n'));
};
const shot = async (name) => {
  await page.waitForTimeout(280);
  await page.screenshot({ path: `${OUT}/${name}.png` });
};
const wait = (ms = 350) => page.waitForTimeout(ms);
const nav = async (label) => {
  await page.locator('.bottom-nav .nav-item', { hasText: label }).click();
  await wait(450);
};
const composer = () => page.locator('.composer-input');
const send = async (text) => {
  await composer().fill(text);
  await page.locator('.composer-send').click();
  await page.waitForTimeout(900);
};
const lastAnswer = async () => page.locator('.ai-answer .msg-text').last().innerText();
const lastSourceTitles = async () =>
  (await page.locator('.ai-answer').last().locator('.src-title').allInnerTexts()).map((t) => t.trim());
const store = (key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '[]'), key);
const conversations = async () => store('lmru.qa.conversations');

/* ---------------- boot ---------------- */

await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await wait(500);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Aman Singh');
await page.fill('#email', 'aman@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await wait(900);

/* ============ 1. SCREEN + EMPTY STATES (no memories yet) ============ */

await nav('Ask AI');
check('Ask AI is a primary destination', (await page.locator('.app-header h1').innerText()) === 'Ask AI');
check('title is “Ask Me Anything”',
  // v1.5: the hero title is an h2 — the screen already has one h1 (the header).
  (await page.locator('.ask-hero-left h1, .ask-hero-left h2').innerText()) === 'Ask Me Anything');
check('subtitle is “Your personal memory assistant.”',
  (await page.locator('.ask-hero-left p').innerText()) === 'Your personal memory assistant.');
check('assistant avatar is shown', (await page.locator('.ask-hero-ai .ai-orb').count()) === 1);
check('new conversation button exists', (await page.locator('[aria-label="New conversation"]').count()) === 1);
check('conversation history button exists', (await page.locator('[aria-label="Conversation history"]').count()) === 1);
check('composer placeholder matches spec',
  (await composer().getAttribute('placeholder')) === 'Ask me anything about your life...');
check('mic button present', (await page.locator('.composer-btn[aria-label="Voice input"]').count()) === 1);
check('attachment button present', (await page.locator('.composer-btn[aria-label="Attach"]').count()) === 1);
check('honesty strip says Claude is not configured and answers are local',
  /Claude AI is not configured/i.test(await page.locator('.ask-honesty').innerText()) &&
    /rule-based/i.test(await page.locator('.ask-honesty').innerText()));
check('empty library states the library is empty',
  /once you save something/i.test(await page.locator('.ask-empty h2').innerText()));
check('empty state links to add a memory', (await page.locator('.ask-empty-btn.primary').count()) === 1);

// no-memory question must not invent an answer
await send('When does my warranty expire?');
const emptyAnswer = await lastAnswer();
check('question against an empty library is answered honestly',
  /couldn’t find this information in your saved memories yet/i.test(emptyAnswer) &&
    /library is empty/i.test(emptyAnswer), emptyAnswer.slice(0, 90));
check('no sources are shown when nothing matched',
  (await page.locator('.ai-answer').last().locator('.src-card').count()) === 0);
check('assistant answers are labelled Local only',
  /local only/i.test(await page.locator('.ai-answer').last().locator('.badge').first().innerText()));
await shot('01-empty-library-answer');

/* ============ 2. LOAD REAL LOCAL DATA ============ */

/*
 * P29: the app's sample loader is gone. The retrieval corpus below is the suite's
 * own, written into the QA sandbox and read back by the app — so every answer this
 * file checks is produced from records that really are in the store.
 */
await nav('Home');
const seededCorpus = await seedFixture(page);
await nav('Home');
const loaded = await store('lmru.qa.memories');
check('the retrieval corpus is in the store',
  loaded.length === FIXTURE_COUNTS.memories, `${loaded.length} (seeded ${seededCorpus.memories})`);

// create a user memory (not demo) so retrieval is proven on user data too
await page.evaluate(() => {
  const rows = JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]');
  rows.push({
    id: 'user_mem_qa',
    title: 'Scooter service appointment',
    content: 'Booked at the workshop on Ferozepur Road for the 18th. Ask them to check the front brake.',
    type: 'note',
    category: 'dates',
    tags: ['scooter', 'service'],
    type2: undefined,
    importantDate: new Date(Date.now() + 7 * 86400000).toISOString(),
    importantDateLabel: 'Service',
    isPinned: false,
    isFavorite: false,
    isImportant: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    isDemo: false,
  });
  localStorage.setItem('lmru.qa.memories', JSON.stringify(rows));
});
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor();
await wait(700);
await nav('Ask AI');

check('previous conversation is restored after reload',
  (await page.locator('.ai-answer').count()) === 1);

/* ============ 3. SUGGESTIONS ============ */

await page.locator('[aria-label="New conversation"]').click();
await wait(400);
const chips = (await page.locator('.suggest-chip').allInnerTexts()).map((c) => c.trim());
check('suggested questions are shown', chips.length >= 4, `${chips.length} chips`);
check('suggestion set covers the required examples',
  ['What did I save last week?', 'Where is my electricity bill?', 'What tasks are pending?',
    'When does my warranty expire?', 'What did I search on Google?', 'Find my travel bookings.',
    'What do I need to remember today?'].every((q) => chips.includes(q)),
  chips.join(' | '));
check('empty state invites exploration once memories exist',
  /memories are waiting to be discovered/i.test(await page.locator('.ask-empty h2').innerText()));
await shot('02-empty-with-memories');

/* ============ 4. RETRIEVAL BY FIELD ============ */

// title
await page.locator('.suggest-chip', { hasText: 'When does my warranty expire?' }).click();
await wait(1000);
let titles = await lastSourceTitles();
check('search by title returns the warranty memory',
  titles.includes('Refrigerator warranty'), titles.join(' | '));
check('answer states the matching fact', /Jan 4, 2027|warranty expires/i.test(await lastAnswer()),
  (await lastAnswer()).slice(0, 70));
check('sources show why they matched',
  /appears in the title|Tagged/i.test(await page.locator('.ai-answer').last().locator('.src-reason').first().innerText()));
check('sources carry a date line',
  /Warranty expires ·|Memory date ·|Due /i.test(await page.locator('.ai-answer').last().locator('.src-meta').first().innerText()));
await shot('03-answer-warranty');

// description
await send('leaking pipe under the kitchen sink');
check('search by description finds the voice note',
  (await lastSourceTitles()).some((t) => /plumber/i.test(t)), (await lastSourceTitles()).join(' | '));

// tags
await send('show me things tagged travel');
check('search by tag works', (await lastSourceTitles()).length > 0 &&
  (await lastAnswer()).toLowerCase().includes('travel'), (await lastSourceTitles()).join(' | '));

// category
await send('Find my travel bookings.');
check('search by category returns travel records',
  (await lastSourceTitles()).some((t) => /Goa trip|Train ticket/i.test(t)),
  (await lastSourceTitles()).join(' | '));
await shot('04-answer-travel');

// date window
await send('What did I save last week?');
check('date-window question is answered from recent records',
  (await page.locator('.ai-answer').last().locator('.src-card').count()) >= 1 &&
    !/couldn’t find/i.test(await lastAnswer()), (await lastAnswer()).slice(0, 70));
await shot('05-answer-last-week');

// user-created memory (persistence + retrieval on real data)
await send('When is my scooter service?');
check('a memory the user wrote is found by retrieval',
  (await lastSourceTitles()).some((t) => /Scooter service/i.test(t)), (await lastSourceTitles()).join(' | '));
check('a record the suite wrote is not labelled DEMO',
  (await page.locator('.ai-answer').last().locator('.src-card', { hasText: 'Scooter service' })
    .locator('.badge-demo').count()) === 0);

// no results
await send('What is the airspeed velocity of an unladen swallow?');
const noResult = await lastAnswer();
check('no-result question uses the required sentence',
  /I couldn’t find this information in your saved memories yet\./i.test(noResult), noResult.slice(0, 90));
check('no-result answer shows no sources',
  (await page.locator('.ai-answer').last().locator('.src-card').count()) === 0);
await shot('06-no-results');

/* ============ 5. CONNECTED SOURCES THAT DO NOT EXIST ============ */

await send('What did I search on Google?');
const googleAnswer = await lastAnswer();
check('Google question is refused honestly',
  /Google Activity isn’t connected|can’t see your Google searches/i.test(googleAnswer),
  googleAnswer.slice(0, 90));
check('Google question produces no fabricated history',
  (await page.locator('.ai-answer').last().locator('.src-card').count()) === 0 &&
    !/\b(query|search term|you searched for)\b/i.test(googleAnswer));
await shot('07-google-honesty');

await send('What did I search for last week?');
const historyAnswer = await lastAnswer();
check('local search-history question is answered honestly',
  /not stored|no history|recent questions/i.test(historyAnswer), historyAnswer.slice(0, 90));

/* ============ 6. REMINDERS (pending tasks) ============ */

await send('What tasks are pending?');
const tasksAnswer = await lastAnswer();
const openSources = await page.locator('.ai-answer').last().locator('.src-card').count();
const sourceLabels = await page.locator('.ai-answer').last().locator('.src-label').allInnerTexts();
/*
 * Whatever the engine picks — the reminder collection or the task collection —
 * the answer must (a) cite at least one stored record, (b) label its sources, and
 * (c) name an item that really is open in the store. The labels are read from the
 * DOM rather than assumed, so a wrong label is a failure and not a pass.
 */
const openRows = (await page.evaluate(() => {
  const reminders = JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]');
  const tasks = JSON.parse(localStorage.getItem('lmru.qa.tasks') || '[]');
  return [
    ...reminders.filter((r) => r.status !== 'completed').map((r) => r.title),
    ...tasks.filter((t) => t.status !== 'completed').map((t) => t.title),
  ];
}));
check('pending items are answered from real stored records',
  openSources > 0 && openRows.some((title) => tasksAnswer.includes(title)),
  `${openSources} sources · ${tasksAnswer.slice(0, 70)}`);
check('open-item sources are labelled as reminders or tasks',
  sourceLabels.some((label) => /reminder|task/i.test(label)), sourceLabels.join('|'));

/* ============ 7. FOLLOW-UP CONTEXT ============ */

await page.locator('[aria-label="New conversation"]').click();
await wait(350);
await send('Where is my electricity bill?');
const firstBillAnswer = await lastAnswer();
check('bill question returns the electricity record',
  firstBillAnswer.includes('Electricity bill'), firstBillAnswer.slice(0, 70));
await send('When is it due?');
const followUpAnswer = await lastAnswer();
check('follow-up reuses the previous result',
  // v1.3 follows-up phrasing: "Following on from your last question."
  /following on|following up|carrying on/i.test(followUpAnswer) && /electricity bill/i.test(followUpAnswer),
  followUpAnswer.slice(0, 90));
check('follow-up answers the date, not the title again',
  /Due|Dec 14/i.test(followUpAnswer), followUpAnswer.slice(0, 90));
check('follow-up is marked in the UI',
  (await page.locator('.ai-answer').last().locator('.badge', { hasText: 'Follow-up' }).count()) === 1);
await shot('08-follow-up');

// follow-up without a prior result must not invent context
await page.locator('[aria-label="New conversation"]').click();
await wait(350);
await send('When is it due?');
check('follow-up with no context does not fabricate an answer',
  /couldn’t find/i.test(await lastAnswer()) ||
    (await page.locator('.ai-answer').last().locator('.src-card').count()) > 0,
  (await lastAnswer()).slice(0, 80));

/* ============ 8. OPENING A SOURCE ============ */

await page.locator('[aria-label="New conversation"]').click();
await wait(350);
await send('Where is my electricity bill?');
await page.locator('.ai-answer').last().locator('.src-card').first().click();
await wait(600);
check('source card opens the original memory',
  (await page.locator('.detail-title').innerText()).includes('Electricity bill'));
await page.locator('.app-header button[aria-label="Back"]').click();
await wait(600);
check('back returns to the conversation', (await page.locator('.chat-scroll').count()) === 1);

/* ============ 9. COMPOSER BEHAVIOUR ============ */

const beforeCount = await page.locator('.ai-answer').count();
await composer().fill('line one');
await composer().press('Shift+Enter');
await composer().type('line two');
check('Shift+Enter inserts a newline instead of sending',
  (await composer().inputValue()).includes('\n') && (await page.locator('.ai-answer').count()) === beforeCount);
await composer().press('Enter');
await wait(900);
check('Enter sends the message', (await page.locator('.ai-answer').count()) === beforeCount + 1);
check('user message shows a timestamp',
  /\d{1,2}:\d{2}/.test(await page.locator('.msg-user .msg-time').last().innerText()));
check('assistant answer shows a timestamp',
  /\d{1,2}:\d{2}/.test(await page.locator('.ai-answer .msg-time').last().innerText()));

// sending indicator
await composer().fill('What tasks are pending?');
await page.locator('.composer-send').click();
await wait(120);
check('sending indicator appears while searching',
  (await page.locator('.typing').count()) === 1);
await wait(1100);

/* ============ 10. MIC + ATTACH PLACEHOLDERS ============ */

await page.locator('.composer-btn[aria-label="Voice input"]').click();
await wait(500);
const micCopy = await page.locator('.sheet').innerText();
check('voice input opens a real speech sheet with an editable transcript',
  (await page.locator('.voice-sheet .voice-orb').count()) === 1 &&
    (await page.locator('#voice-sheet-text').count()) === 1);
check('the voice sheet never claims to be recording before the user taps',
  /requested when you tap|Type instead|not available/i.test(micCopy),
  micCopy.replace(/\n/g, ' ').slice(0, 80));
await shot('09-voice-sheet');
await page.locator('.sheet').getByRole('button', { name: 'Cancel' }).click();
await wait(300);

await page.locator('.composer-btn[aria-label="Attach"]').click();
await wait(400);
// P28 added "Import from phone" here too: photo + document + note → 4 rows.
check('attach sheet offers real capture paths',
  (await page.locator('.attach-list .choice').count()) === 4);
await page.locator('.sheet').getByRole('button', { name: 'Close' }).first().click();
await wait(300);

/* ============ 11. CONVERSATION MANAGEMENT ============ */

// history list
await page.locator('[aria-label="Conversation history"]').click();
await wait(500);
const histItems = await page.locator('.hist-item').count();
check('history lists saved conversations', histItems >= 2, `${histItems} conversations`);
await shot('10-history');

// rename
await page.locator('.hist-action[aria-label^="Rename"]').first().click();
await wait(400);
await page.fill('#conv-title', 'Bills and services');
await page.locator('.sheet').getByRole('button', { name: 'Save' }).click();
await wait(700);
check('conversation can be renamed',
  (await conversations()).some((c) => c.title === 'Bills and services'),
  (await conversations()).map((c) => c.title).join(' | '));

// continue a previous conversation
await page.locator('.hist-main', { hasText: 'Bills and services' }).click();
await wait(600);
check('a previous conversation can be continued',
  (await page.locator('.ai-answer').count()) >= 2);

// delete
await page.locator('[aria-label="Conversation history"]').click();
await wait(500);
const countBeforeDelete = (await conversations()).length;
await page.locator('.hist-action[aria-label^="Delete"]').first().click();
await wait(400);
await page.locator('.sheet').getByRole('button', { name: 'Delete', exact: true }).click();
await wait(700);
check('conversation can be deleted',
  (await conversations()).length === countBeforeDelete - 1,
  `${countBeforeDelete} → ${(await conversations()).length}`);
check('deleting a conversation does not touch memories',
  (await store('lmru.qa.memories')).length >= FIXTURE_COUNTS.memories + 1);
await page.locator('.sheet').getByRole('button', { name: 'Close' }).first().click();
await wait(300);

// new conversation
await page.locator('[aria-label="New conversation"]').click();
await wait(400);
check('new conversation clears the chat', (await page.locator('.ai-answer').count()) === 0);
check('new conversation shows the empty state again',
  (await page.locator('.ask-empty').count()) === 1);

// clear current conversation
await send('Where is my electricity bill?');
check('message added before clearing', (await page.locator('.msg-user').count()) >= 1);
await page.locator('[aria-label="Clear conversation"]').click();
await wait(400);
await page.locator('.sheet').getByRole('button', { name: 'Clear', exact: true }).click();
await wait(700);
check('clear removes the messages from the conversation',
  (await page.locator('.ai-answer').count()) === 0 && (await page.locator('.msg-user').count()) === 0);
check('clear keeps the stored conversation', (await conversations()).length >= 1);

/* ============ 12. PERSISTENCE ============ */

await send('When does my warranty expire?');
const beforeReload = await conversations();
const activeId = await page.evaluate(() =>
  JSON.parse(localStorage.getItem('lmru.qa.ask.activeConversation') || 'null'));
const beforeMessages = (beforeReload.find((c) => c.id === activeId) ?? beforeReload[0]).messages.length;

await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor();
await wait(900);
await nav('Ask AI');
await wait(600);
check('messages survive a refresh',
  (await page.locator('.msg-user').count()) >= 1 && (await page.locator('.ai-answer').count()) >= 1);
check('conversation is stored separately from memories',
  (await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('lmru.qa.')).join(',')))
    .includes('lmru.qa.conversations'),
  await page.evaluate(() =>
    Object.keys(localStorage).filter((k) => k.startsWith('lmru.qa.')).join(',')));
check('stored message count is unchanged after reload',
  ((await conversations()).find((c) => c.id === activeId)?.messages.length ?? 0) === beforeMessages);
await shot('11-after-reload');

/* ============ 13. EMPTY / EDGE STATES ============ */

/*
 * P29 — a legacy demo record must be unreachable by Ask AI. Two rows are written
 * straight into the store: one flagged demo (the shape the deleted loader wrote)
 * and one the user wrote. The boot cleanup must delete the first, keep the
 * second, and the answer must reflect exactly that.
 */
await page.evaluate(() => {
  const now = new Date().toISOString();
  const rows = JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]');
  rows.push(
    { id: 'demo_mem_qa_ask', title: 'Electricity bill (sample)', content: 'Sample bill for QA.',
      type: 'note', category: 'documents', tags: [], isImportant: false, isPinned: false,
      isFavorite: false, isDemo: true, createdAt: now, updatedAt: now },
    { id: 'user_mem_qa_ask', title: 'My real boiler receipt', content: 'Boiler service, paid in March.',
      type: 'note', category: 'documents', tags: [], isImportant: false, isPinned: false,
      isFavorite: false, isDemo: false, createdAt: now, updatedAt: now },
  );
  localStorage.setItem('lmru.qa.memories', JSON.stringify(rows));
});
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor();
await wait(900);
const afterPurge = await page.evaluate(() => {
  const rows = JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]');
  return { ids: rows.map((m) => m.id), demoLeft: rows.filter((m) => m.isDemo === true).length };
});
check('the legacy demo row is deleted at boot', !afterPurge.ids.includes('demo_mem_qa_ask'),
  afterPurge.ids.join(','));
check('the genuine row written beside it survives', afterPurge.ids.includes('user_mem_qa_ask'));
check('no demo-flagged row is left in storage', afterPurge.demoLeft === 0);
await nav('Ask AI');
await page.locator('[aria-label="New conversation"]').click();
await wait(400);
await send('Where is my boiler receipt?');
const answerAfterPurge = await lastAnswer();
check('Ask AI finds the record the user wrote', /boiler/i.test(answerAfterPurge),
  answerAfterPurge.slice(0, 80));
await page.locator('[aria-label="New conversation"]').click();
await wait(300);
await send('Where is my electricity bill?');
check('the deleted demo row itself is gone, not just its subject',
  !/Sample bill for QA|demo_mem_qa_ask/i.test(await lastAnswer()),
  (await lastAnswer()).slice(0, 80));
await shot('12-user-only');

/* ============ 14. RESPONSIVE ============ */

await page.setViewportSize({ width: 360, height: 740 });
await wait(500);
const overflow = await page.evaluate(() => ({
  doc: document.documentElement.scrollWidth,
  win: window.innerWidth,
  scroll: getComputedStyle(document.querySelector('.chat-scroll')).overflowY,
}));
check('no horizontal overflow at 360px', overflow.doc <= overflow.win + 1, JSON.stringify(overflow));
check('composer visible on a short screen',
  await page.locator('.composer-input').isVisible());
check('five nav items still fit', (await page.locator('.bottom-nav .nav-item').count()) === 5);
await shot('13-narrow');
await page.setViewportSize({ width: 1280, height: 900 });
await wait(500);
await shot('14-desktop');

console.log(results.join('\n'));
console.log(`\nconsole errors: ${errors.length}`);
if (errors.length) console.log(errors.slice(0, 8).join('\n'));
console.log(`\nFAILS: ${results.filter((r) => r.startsWith('FAIL')).length}`);
await browser.close();
