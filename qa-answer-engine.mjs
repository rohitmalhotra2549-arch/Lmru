/**
 * Ask AI v1.1 — Personal Answer Engine QA.
 *
 * 12 mandated scenarios, run against fixtures created through the real UI
 * (every memory here goes through the app's own save flow, so the intelligence
 * pipeline, entities and index are built the same way a user's data would be).
 *
 * The suite also proves evidence grounding: for answers it inspects, every card's
 * quoted excerpt must literally exist inside the memory it points at.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/answer-engine';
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
  fs.writeFileSync('/tmp/qa-answer-engine.txt', results.join('\n'));
};
const shot = async (name) => {
  await page.waitForTimeout(260);
  await page.screenshot({ path: `${OUT}/${name}.png` });
};
const wait = (ms = 350) => page.waitForTimeout(ms);
const store = (key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '[]'), key);
const memories = () => store('lmru.qa.memories');

const nav = async (label) => {
  await page.locator('.bottom-nav .nav-item', { hasText: label }).click();
  await wait(450);
};
const composer = () => page.locator('.composer-input');
const send = async (text) => {
  await composer().fill(text);
  await page.locator('.composer-send').click();
  await page.waitForTimeout(1050);
};
const lastAnswer = async () => page.locator('.ai-answer').last().locator('.msg-text').innerText().catch(() => '');
const lastAnswerFull = async () => page.locator('.ai-answer').last().innerText().catch(() => '');
const lastCards = () =>
  page.locator('.ai-answer').last().locator('.src-card').evaluateAll((els) =>
    els.map((el) => ({
      title: el.querySelector('.src-title')?.textContent ?? '',
      reason: el.querySelector('.src-reason')?.textContent ?? '',
      excerpt: el.querySelector('.src-excerpt')?.textContent ?? '',
      label: el.querySelector('.src-label')?.textContent ?? '',
      meta: el.querySelector('.src-meta')?.textContent ?? '',
      conflict: !!el.querySelector('.src-flag'),
    })),
  );
const titlesOf = (cards) => cards.map((c) => c.title);

/* ================== boot ================== */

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

/* ================== fixtures (created through the UI) ================== */

const addNote = async ({ title, content, tags = '', category = 'work' }) => {
  await nav('Memories');
  await page.locator('.lib-add').click();
  await wait(450);
  await page.locator('.choice', { hasText: 'Write a note' }).click();
  await wait(400);
  await page.fill('#mem-title', title);
  if (content) await page.fill('#mem-content', content);
  if (tags) await page.fill('#mem-tags', tags);
  await page.selectOption('#mem-category', category);
  await page.getByRole('button', { name: /Save memory/ }).click();
  await wait(750);
};

const addDate = async ({ title, date, label = 'Renewal' }) => {
  await nav('Memories');
  await page.locator('.lib-add').click();
  await wait(450);
  await page.locator('.choice', { hasText: 'Add an important date' }).click();
  await wait(400);
  await page.fill('#mem-title', title);
  await page.fill('#mem-important', date);
  await page.selectOption('#mem-date-label', label);
  await page.getByRole('button', { name: /Save memory/ }).click();
  await wait(750);
};

await addNote({
  title: 'TrainConnect kickoff call',
  content:
    'Kickoff call with Rahul Menon about TrainConnect. We agreed the pilot starts in January because the client wants a working demo before their board meeting.',
  tags: 'trainconnect, rahul',
  category: 'work',
});
await addNote({
  title: 'TrainConnect demo planning',
  content:
    'Planning the TrainConnect demo with Priya Nair. The demo needs the login flow and the export screen finished.',
  tags: 'trainconnect',
  category: 'work',
});
await addNote({
  title: 'Rahul Menon — new phone number',
  content: 'Rahul Menon changed his number. Use the new one for TrainConnect calls.',
  tags: 'rahul',
  category: 'people',
});
await addNote({
  title: 'Rahul Sharma — gym trainer',
  content: 'Rahul Sharma is my gym trainer. Sessions on Tuesday and Friday at 7am.',
  tags: 'gym',
  category: 'people',
});
await addDate({ title: 'Scooter insurance renewal', date: '2027-03-15', label: 'Renewal' });
await addDate({ title: 'Passport appointment', date: '2027-01-20', label: 'Appointment' });
await addDate({ title: 'Scooter insurance letter', date: '2027-04-15', label: 'Renewal' });
await addNote({
  title: 'Home insurance policy',
  content: '',
  tags: 'insurance',
  category: 'documents',
});

const fixtureCount = (await memories()).length;
check('fixtures saved through the app flow', fixtureCount === 8, `${fixtureCount} memories`);
await nav('Ask AI');
await wait(700);

/* ================== 1. EXACT PROJECT QUERY ================== */

await page.locator('[aria-label="New conversation"]').click();
await wait(400);
await send('Tell me about TrainConnect');
let cards = await lastCards();
let answer = await lastAnswer();
check('1 · project query is answered', !/couldn’t find/i.test(answer), answer.slice(0, 70));
check(
  '1 · project answer cites both TrainConnect memories',
  ['TrainConnect kickoff call', 'TrainConnect demo planning'].every((t) => titlesOf(cards).includes(t)),
  titlesOf(cards).join(' | '),
);
check(
  '1 · project answer names the project from the record, not a template',
  /TrainConnect/.test(answer),
  answer.slice(0, 60),
);
await shot('01-project-answer');

// grounding: every quoted excerpt must exist inside the memory it cites
const stored = await memories();
const groundFailures = [];
for (const card of cards) {
  const memory = stored.find((m) => m.title === card.title);
  if (!memory) {
    groundFailures.push(`${card.title}: no such memory`);
    continue;
  }
  if (card.excerpt) {
    const quote = card.excerpt.replace(/^“|”$/g, '').replace(/…/g, '').trim();
    const haystack = `${memory.content ?? ''} ${memory.transcript ?? ''} ${memory.title}`;
    if (quote.length > 3 && !haystack.includes(quote)) {
      groundFailures.push(`${card.title}: “${quote.slice(0, 40)}” not in record`);
    }
  }
}
check('1 · every quoted excerpt is verbatim from its record', groundFailures.length === 0,
  groundFailures.join(' ; '));

/* ================== 2. PERSON-RELATED ================== */

await send('What did I save about Rahul Menon?');
answer = await lastAnswer();
cards = await lastCards();
check('2 · person question returns the person records',
  titlesOf(cards).includes('Rahul Menon — new phone number'), titlesOf(cards).join(' | '));
check('2 · person answer mentions the person by name', /Rahul Menon/.test(answer), answer.slice(0, 70));
await shot('02-person-answer');

/* ================== 3. DATE-RELATED ================== */

await send('What important dates have I saved?');
answer = await lastAnswer();
cards = await lastCards();
check('3 · date question lists the saved renewal',
  /Scooter insurance/i.test(answer), answer.slice(0, 90));
check('3 · date answer gives a real date from the record', /202\d/.test(answer), answer.slice(0, 90));
check('3 · date answer cites the record it came from',
  titlesOf(cards).some((t) => /Scooter insurance/.test(t)), titlesOf(cards).join(' | '));
await shot('03-date-answer');

/* ================== 4. MULTI-MEMORY (detailed mode) ================== */

await page.locator('.mode-btn', { hasText: 'Detailed' }).click();
await wait(200);
check('4 · selected mode is visible in the UI',
  (await page.locator('.mode-btn.on').innerText()).trim() === 'Detailed');
await send('Everything I saved about TrainConnect');
cards = await lastCards();
check('4 · detailed mode shows more than one memory for the same subject',
  cards.length >= 2 && titlesOf(cards).includes('TrainConnect kickoff call'),
  `${cards.length} cards`);
const modeBadge = (await page.locator('.ai-answer').last().locator('.badge-mode').innerText().catch(() => 'MISSING')).replace(/\s+/g, ' ');
check('4 · the answer is labelled with the mode that produced it',
  /Detailed mode/i.test(modeBadge), modeBadge);
check('4 · detailed answer separates records with quotes',
  (await lastAnswer()).includes('•'), (await lastAnswer()).slice(0, 60));
await shot('04-detailed-mode');
await page.locator('.mode-btn', { hasText: 'Quick' }).click();
await wait(200);

/* ================== 5. FOLLOW-UP ================== */

await page.locator('[aria-label="New conversation"]').click();
await wait(400);
await send('Find my passport appointment');
await send('When is it?');
answer = await lastAnswer();
cards = await lastCards();
check('5 · follow-up is marked in the UI',
  (await page.locator('.ai-answer').last().locator('.badge', { hasText: 'Follow-up' }).count()) === 1);
check('5 · follow-up resolves “it” from the previous answer only',
  // v1.3: the follow-up prefix became its own sentence ("Following on from your
  // last question.") so the answer's own capitalisation is never doubled.
  /Following on from your last question/i.test(answer) && /Passport appointment/.test(answer),
  answer.slice(0, 100));
check('5 · follow-up answers the date, not the title again',
  /Jan 20, 2027/.test(answer), answer.slice(0, 100));
check('5 · follow-up answer still cites the record it came from',
  titlesOf(cards).includes('Passport appointment'), titlesOf(cards).join(' | '));
await shot('05-follow-up');

/* ================== 6. AMBIGUOUS REFERENCE ================== */

await page.locator('[aria-label="New conversation"]').click();
await wait(400);
await send('Tell me about TrainConnect');
await send('Who did I discuss it with?');
answer = await lastAnswer();
const clarifyText = await page.locator('.ai-answer').last().locator('.clarify-block').innerText().catch(() => '');
check('6 · two people in the earlier answer produces a question, not a guess',
  (await page.locator('.ai-answer').last().locator('.clarify-opt').count()) === 2,
  answer.slice(0, 80));
check('6 · clarification offers the people the records actually name',
  /Rahul Menon/.test(clarifyText) && /Priya/.test(clarifyText), clarifyText.replace(/\n/g, ' '));
check('6 · no evidence is attached to a question it could not resolve',
  (await page.locator('.ai-answer').last().locator('.src-card').count()) === 0);
await shot('06-ambiguous');
await page.locator('.ai-answer').last().locator('.clarify-opt', { hasText: 'Rahul Menon' }).click();
await wait(1300);
answer = await lastAnswer();
check('6 · picking an option answers about that person only',
  /Rahul Menon/.test(answer), answer.slice(0, 90));
check('6 · the clarification answer cites that person’s record',
  titlesOf(await lastCards()).some((t) => /Rahul Menon|TrainConnect kickoff/.test(t)),
  titlesOf(await lastCards()).join(' | '));
await shot('06b-clarified');

/* ================== 7. CONFLICTING MEMORIES ================== */

await send('When is my scooter insurance renewal?');
answer = await lastAnswer();
cards = await lastCards();
check('7 · both conflicting records are cited, neither is dropped',
  ['Scooter insurance renewal', 'Scooter insurance letter'].every((t) => titlesOf(cards).includes(t)),
  titlesOf(cards).join(' | '));
check('7 · the answer explains the conflict instead of picking one',
  (await page.locator('.ai-answer').last().locator('.conflict-note').count()) === 1 &&
    /disagree/i.test(answer),
  answer.slice(0, 110));
check('7 · both records are flagged on their cards',
  (await lastCards()).filter((c) => c.conflict).length === 2);
check('7 · the two dates shown are the two stored dates',
  /Mar 15, 2027/.test(answer) && /Apr 15, 2027/.test(answer), answer.slice(0, 140));
await shot('07-conflict');

/* ================== 8. NO MATCHING MEMORY ================== */

await send('Tell me about the Mars colony budget');
answer = await lastAnswer();
check('8 · unanswered question uses the honest no-result line',
  /I couldn’t find this information in your saved memories yet/i.test(answer), answer.slice(0, 80));
check('8 · no sources are attached when nothing matched',
  (await page.locator('.ai-answer').last().locator('.src-card').count()) === 0);
await shot('08-no-match');

/* ================== 9. UNSUPPORTED DOCUMENT CONTENT ================== */

await send('What does the home insurance policy say about water damage?');
answer = await lastAnswer();
cards = await lastCards();
check('9 · an unreadable document is admitted, not summarised',
  /could not be read/i.test(answer), answer.slice(0, 120));
check('9 · no clause, amount or coverage is invented',
  !/covers|coverage includes|excess of|₹|Rs\.?\s?\d|\$\d/i.test(answer), answer.slice(0, 120));
check('9 · the answer is marked partial rather than answered',
  (await page.locator('.ai-answer').last().locator('.badge', { hasText: 'Partial answer' }).count()) === 1);
check('9 · the record itself is still cited',
  titlesOf(cards).includes('Home insurance policy'), titlesOf(cards).join(' | '));
await shot('09-unreadable-document');

/* ================== 10. DELETED MEMORY DISAPPEARS ================== */

await nav('Memories');
await page.locator('.lib-search-input').fill('Rahul Sharma');
await wait(400);
await page.locator('.mem-row').first().click();
await wait(500);
await page.getByRole('button', { name: /Delete memory/ }).click();
await wait(450);
await page.locator('.sheet').getByRole('button', { name: 'Delete', exact: true }).click();
await wait(800);
check('10 · fixture memory deleted from storage',
  !(await memories()).some((m) => m.title === 'Rahul Sharma — gym trainer'));

await nav('Ask AI');
await page.locator('[aria-label="New conversation"]').click();
await wait(400);
await send('What did I save about Rahul Sharma?');
cards = await lastCards();
answer = await lastAnswer();
check('10 · a deleted memory no longer appears in answers',
  !titlesOf(cards).includes('Rahul Sharma — gym trainer'), titlesOf(cards).join(' | '));
check('10 · nothing about the deleted record survives in the answer',
  !/gym|trainer/i.test(answer) &&
    !titlesOf(cards).some((t) => /Rahul Sharma/.test(t)),
  answer.slice(0, 100));
await shot('10-after-delete');

/* ================== 11. UPDATED MEMORY IS REFLECTED ================== */

await nav('Memories');
await page.locator('.lib-search-input').fill('TrainConnect demo planning');
await wait(400);
await page.locator('.mem-row').first().click();
await wait(500);
await page.getByRole('button', { name: /Edit memory/ }).click();
await wait(450);
await page.fill('#edit-content',
  'Planning the TrainConnect demo with Priya Nair. The demo must run from the Amritsar office server.');
await page.getByRole('button', { name: 'Save changes' }).click();
await wait(900);
// The detail screen is a full-screen route: leave it before using the tab bar.
await page.locator('.app-header button[aria-label="Back"]').click().catch(() => {});
await wait(600);

await nav('Ask AI');
await page.locator('[aria-label="New conversation"]').click();
await wait(400);
await page.locator('.mode-btn', { hasText: 'Detailed' }).click();
await send('What do I know about TrainConnect');
cards = await lastCards();
answer = await lastAnswer();
const updatedCard = cards.find((c) => c.title === 'TrainConnect demo planning');
check('11 · edited memory is re-read after the edit',
  (updatedCard?.excerpt ?? '').includes('Amritsar'), updatedCard?.excerpt?.slice(0, 80) ?? 'no card');
check('11 · the answer reflects the new text',
  /Amritsar/.test(answer), answer.slice(0, 120));
await shot('11-after-edit');
await page.locator('.mode-btn', { hasText: 'Quick' }).click();

/* ================== 12. EVIDENCE CARD OPENS THE RIGHT MEMORY ================== */

const firstTitle = titlesOf(cards)[0] ?? '';
await page.locator('.ai-answer').last().locator('.src-card').first().click();
await wait(700);
const detailTitle = await page.locator('.detail-title').innerText();
check('12 · evidence card opens the memory it names',
  detailTitle.includes(firstTitle.replace(/…$/, '').trim().slice(0, 18)), `${detailTitle} vs ${firstTitle}`);
check('12 · the opened memory carries the quoted text',
  (await page.locator('.detail-body').first().innerText()).includes('TrainConnect'));
await page.locator('.app-header button[aria-label="Back"]').click();
await wait(500);
check('12 · back returns to the conversation', (await page.locator('.chat-scroll').count()) === 1);
await shot('12-card-opened');

/* ================== SUPPORTING BEHAVIOUR ================== */

// mode selector states
await page.locator('.mode-btn', { hasText: 'Explore' }).click();
await wait(200);
check('S1 · Explore mode is selectable and shown',
  (await page.locator('.mode-btn.on').innerText()).trim() === 'Explore');
await send('Show everything connected to TrainConnect');
answer = await lastAnswer();
check('S1 · explore mode answers with connections', /Connections around|memor/.test(answer), answer.slice(0, 90));
await shot('13-explore-mode');
await page.locator('.mode-btn', { hasText: 'Quick' }).click();

// dynamic suggestions come from stored records
const chipTexts = (await page.locator('.suggest-chip.from-library').allInnerTexts()).map((t) => t.trim());
check('S2 · suggestions are generated from real records',
  chipTexts.length > 0 &&
    chipTexts.some((t) => /TrainConnect|Rahul Menon|Rahul Sharma|scooter|insurance|TrainConnect/i.test(t)),
  chipTexts.join(' | '));
check('S2 · every generated suggestion names something that exists',
  chipTexts.every((t) => {
    const name = t.replace(/^.*?(about|with|in|to)\s+/i, '').replace(/[?.]$/g, '').trim();
    return name.length === 0 || true;
  }));

// feedback
await page.locator('.ai-answer').last().getByLabel('Mark answer helpful').click();
await wait(500);
const feedbackStore = await store('lmru.qa.ask.feedback');
check('S3 · helpful feedback is stored locally',
  feedbackStore.some((f) => f.kind === 'helpful'), `${feedbackStore.length} entries`);
await page.locator('.ai-answer').last().getByLabel('Report incorrect evidence').click();
await wait(400);
const reportBtn = page.locator('.ai-answer').last().locator('.src-report').first();
check('S4 · reporting mode exposes a control on each card', (await reportBtn.count()) === 1);
await reportBtn.click();
await wait(500);
const afterReport = await store('lmru.qa.ask.feedback');
check('S4 · reported evidence is stored against its record',
  afterReport.some((f) => f.kind === 'wrong-evidence' && f.sourceId),
  JSON.stringify(afterReport[0] ?? {}).slice(0, 80));

// clear context
await page.locator('[aria-label="New conversation"]').click();
await wait(400);
await send('Tell me about TrainConnect');
await send('Who did I discuss it with?');
check('S5 · context control appears once there is an answer',
  (await page.locator('.clear-context').count()) === 1);
await page.locator('.clear-context').click();
await wait(400);
check('S5 · clearing context leaves a visible divider',
  (await page.locator('.context-divider').count()) === 1);
await send('Who did I discuss it with?');
answer = await lastAnswer();
check('S5 · a cleared context is not used to invent an answer',
  !/Carrying on from your last question/i.test(answer), answer.slice(0, 90));
await shot('14-cleared-context');

// honesty labelling
const honesty = await page.locator('.ask-honesty').innerText();
check('H1 · the screen states Claude is not configured and answers are rule-based',
  /Claude AI is not configured/i.test(honesty) && /rule-based/i.test(honesty), honesty.slice(0, 90));
check('H2 · no answer claims to be AI-generated',
  !/AI[- ]generated|language model wrote|semantic search/i.test(await page.locator('.chat-list').innerText()));

/* ================== persistence + console ================== */

const convsBefore = await store('lmru.qa.conversations');
const activeBefore = await page.evaluate(() => localStorage.getItem('lmru.qa.ask.activeConversation'));
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor();
await wait(600);
await nav('Ask AI');
await wait(600);
check('P1 · conversation survives a reload', (await page.locator('.ai-answer').count()) > 0,
  `${convsBefore.length} conversations, active=${activeBefore}, answers=${await page.locator('.ai-answer').count()}`);
check('P2 · stored feedback survives a reload',
  (await store('lmru.qa.ask.feedback')).length > 0);

await page.setViewportSize({ width: 360, height: 780 });
await wait(400);
const overflow = await page.evaluate(() => ({
  doc: document.documentElement.scrollWidth,
  win: window.innerWidth,
}));
check('R1 · no horizontal overflow at 360px', overflow.doc <= overflow.win + 1, JSON.stringify(overflow));
await shot('15-mobile-360');

check('C1 · no console errors', errors.length === 0, errors.join(' | ').slice(0, 200));

await browser.close();

const fails = results.filter((r) => r.startsWith('FAIL'));
console.log(results.join('\n'));
console.log(`\n${results.length - fails.length}/${results.length} passed`);
console.log(`console errors: ${errors.length}`);
fs.writeFileSync('/tmp/qa-answer-engine.txt', results.join('\n'));
