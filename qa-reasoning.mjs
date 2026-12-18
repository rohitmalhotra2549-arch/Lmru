/**
 * qa-reasoning.mjs — v2.1 multi-memory reasoning.
 *
 * Every check here answers the same question: did LMRU use the records it says it
 * used, and did it refuse when the evidence could not support a number?
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/reasoning';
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
  fs.writeFileSync('/tmp/qa-reasoning.txt', results.join('\n'));
};
const shot = async (name) => {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/${name}.png` });
};
const wait = (ms = 400) => page.waitForTimeout(ms);

const external = [];
page.on('request', (request) => {
  const url = request.url();
  if (!url.startsWith('http://127.0.0.1:5173') && !url.startsWith('data:') && !url.startsWith('blob:')) external.push(url);
});

/* ---------------- boot + account ---------------- */

await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'load', timeout: 120000 });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'load' });
await wait(900);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Aman Singh');
await page.fill('#email', 'aman@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await wait(1200);

/* ---------------- the library ---------------- */

const ids = await page.evaluate(async () => {
  const services = window.__lmruPeople.services;
  const rows = [
    {
      key: 'proposal',
      title: 'TrainConnect proposal for the website',
      content:
        'Proposal sent to TrainConnect. Website redesign quotation Rs 45,000 for the homepage and the booking flow.',
      date: '2026-09-12',
      tags: ['TrainConnect'],
    },
    {
      key: 'advance',
      title: 'TrainConnect advance received',
      content: 'TrainConnect paid the advance Rs 15,000 by UPI for the website project.',
      date: '2026-09-20',
      tags: ['TrainConnect'],
    },
    {
      key: 'final',
      title: 'TrainConnect final invoice',
      content: 'Final invoice: balance Rs 30,000 paid on delivery for the website project.',
      date: '2026-11-04',
      tags: ['TrainConnect'],
    },
    {
      key: 'kickoff',
      title: 'TrainConnect kickoff meeting',
      content:
        'Kickoff call with Rahul from TrainConnect about the website. We agreed the homepage comes first and the booking flow second.',
      date: '2026-09-15',
      tags: ['TrainConnect'],
    },
    {
      key: 'conflict',
      title: 'Shop renovation invoice',
      content: 'Invoice from the builder. Total Rs 1,20,000 for paint and hardware. Grand total Rs 1,25,000 with labour.',
      date: '2026-08-02',
      tags: ['shop'],
    },
    {
      key: 'noamount',
      title: 'Builder site visit',
      content: 'Builder came to the shop to look at the wall before quoting. No figures discussed yet.',
      date: '2026-07-28',
      tags: ['shop'],
    },
    {
      key: 'undated',
      title: 'TrainConnect thank you note',
      content: 'Send TrainConnect a thank you note after the project closes.',
      tags: ['TrainConnect'],
    },
  ];
  const created = {};
  for (const row of rows) {
    const memory = await services.memories.create({
      title: row.title,
      content: row.content,
      type: 'note',
      tags: row.tags,
      importantDate: row.date,
    });
    created[row.key] = memory.id;
  }
  const reminder = await services.reminders.create({
    title: 'Call Rahul about the TrainConnect booking flow',
    description: 'Rahul asked for the booking flow estimate before the next meeting.',
    dueAt: new Date(Date.now() + 2 * 86400000).toISOString(),
    priority: 'high',
    category: 'work',
  });
  const doneTask = await services.tasks.create({
    title: 'Send the TrainConnect homepage draft',
    description: 'Homepage draft for TrainConnect.',
    priority: 'medium',
    category: 'work',
  });
  await services.tasks.update(doneTask.id, { status: 'completed' });
  const openTask = await services.tasks.create({
    title: 'Book the TrainConnect booking flow review',
    description: 'TrainConnect review of the booking flow.',
    priority: 'high',
    category: 'work',
  });
  await new Promise((resolve) => setTimeout(resolve, 1400));
  return { ...created, reminder: reminder.id, openTask: openTask.id, doneTask: doneTask.id };
});

const ask = async (question) => {
  await page.locator('.composer-input').fill(question);
  await page.locator('.composer-send').click();
  await wait(2600);
  return {
    text: await page.locator('.ai-answer .msg-text').last().innerText(),
    hasPanel: (await page.locator('.ai-answer').last().locator('.reasoning').count()) > 0,
    sources: (await page.locator('.ai-answer').last().locator('.src-title').allInnerTexts()).map((t) => t.trim()),
    unknownCount: await page.locator('.ai-answer').last().locator('.reasoning-list li').count(),
  };
};

await page.locator('.bottom-nav .nav-item', { hasText: 'Ask AI' }).click();
await wait(500);

/* ---------------- 1. a total built from real payments ---------------- */

const spend = await ask('How much did I spend on the TrainConnect project?');
check('a spend question is answered and shows its working', spend.hasPanel === true, spend.text.slice(0, 70));
check('payments are added: 15,000 + 30,000', /45,000/.test(spend.text), spend.text.slice(0, 90));
check('a quotation is not counted as money spent', !/₹75,000|₹90,000|₹1,20,000/.test(spend.text), spend.text.slice(0, 120));
check('the quotation is disclosed instead of silently dropped', /quotation|quote/i.test(spend.text), '');
await page.locator('.reasoning-head').last().click();
await wait(300);
const spendRows = await page.locator('.ai-answer').last().locator('.reasoning-list li').count();
check('it says which records it used', spendRows >= 2, `${spendRows} rows`);
check('every cited source is one of the used records',
  spend.sources.length >= 2 && spend.sources.every((title) => /TrainConnect/.test(title)),
  spend.sources.join(' | ').slice(0, 80));
check('the answer never mentions a currency it cannot support',
  !/(\$|usd)/i.test(spend.text) || /cannot|separate/i.test(spend.text), '');
await page.locator('.reasoning-head').last().click();
await wait(350);
await shot('01-spend-with-working');
const panel = await page.evaluate(() => document.querySelectorAll('.reasoning').length);
const panelBuilt = panel >= 1;

/* ---------------- 1b. an ambiguous "fee" is never counted ---------------- */

// A fee is the one label that genuinely points both ways: it can be quoted or
// already paid. It must not land in a spend total by default.
await page.evaluate(async () => {
  await window.__lmruPeople.services.memories.create({
    title: 'Gym membership renewal payment',
    content: 'Gym membership: paid ₹8,000 for the year, plus a joining fee of ₹2,400.',
    type: 'note',
    tags: ['Gym membership'],
    importantDate: '2026-11-05',
  });
  await new Promise((resolve) => setTimeout(resolve, 900));
});
await page.locator('[aria-label="New conversation"]').click();
await wait(350);
const fee = await ask('How much did I spend on the gym membership?');
check('a fee is not added to money spent', /8,000/.test(fee.text) && !/10,400/.test(fee.text), fee.text.slice(0, 130));
check('the fee is reported instead of dropped', /fee/i.test(fee.text), fee.text.slice(0, 160));
check('the answer says why the fee was left out', /quoted or already paid|open the record/i.test(fee.text), fee.text.slice(0, 170));

/* ---------------- 2. mixed currencies are refused, not averaged ---------------- */

// A second currency enters the library here, after the single-currency total has
// been proven, so the refusal is testing the refusal and not the fixture.
await page.evaluate(async () => {
  await window.__lmruPeople.services.memories.create({
    title: 'TrainConnect hosting subscription',
    content: 'TrainConnect hosting subscription paid to the provider, $120 per year, for the website.',
    type: 'note',
    tags: ['TrainConnect'],
    importantDate: '2026-10-01',
  });
  await new Promise((resolve) => setTimeout(resolve, 900));
});
await page.locator('[aria-label="New conversation"]').click();
await wait(350);
const mixed = await ask('How much did I spend on TrainConnect this year?');
check('mixed currencies never produce one invented total',
  /cannot be added|more than one currency|different currencies/i.test(mixed.text), mixed.text.slice(0, 120));
check('the refusal still shows each currency separately',
  /₹/.test(mixed.text) && /\$/.test(mixed.text), mixed.text.slice(0, 140));

/* ---------------- 3. conflicting figures in one record are shown ---------------- */

await page.locator('[aria-label="New conversation"]').click();
await wait(350);
const conflict = await ask('How much did the shop renovation cost?');
// Both figures must appear: the answer keeps the disagreement, it does not pick
// one and stay silent about the other.
check('a record that states two totals is reported, not silently resolved',
  /1,25,000/.test(conflict.text) && /1,20,000/.test(conflict.text),
  conflict.text.slice(0, 140));

/* ---------------- 4. a record with no amount is named as a gap ---------------- */

const gap = await ask('How much did I spend on the shop renovation?');
check('a related record with no amount is named, not counted as zero',
  /no readable amount|had no readable amount|not payments/i.test(gap.text), gap.text.slice(0, 120));

/* ---------------- 5. pending work comes from reminders and tasks, not guesses ---------------- */

await page.locator('[aria-label="New conversation"]').click();
await wait(350);
const pending = await ask('What tasks are still pending for TrainConnect?');
check('pending work is listed from real records', /TrainConnect/.test(pending.text) && /open|pending|Call Rahul/i.test(pending.text),
  pending.text.slice(0, 100));
check('a completed task is never listed as pending',
  !/Send the TrainConnect homepage draft/i.test(pending.text), pending.text.slice(0, 100));
check('the reminder is cited as a reminder', pending.sources.includes('Call Rahul about the TrainConnect booking flow'), pending.sources.join(' | ').slice(0, 80));

/* ---------------- 6. comparison uses two different records ---------------- */

await page.locator('[aria-label="New conversation"]').click();
await wait(350);
const compare = await ask('Compare the TrainConnect final invoice and the shop renovation invoice');
check('a comparison names two records and their figures',
  /invoice/i.test(compare.text) && /₹/.test(compare.text), compare.text.slice(0, 110));
check('the comparison states a difference rather than a verdict',
  /difference/i.test(compare.text), compare.text.slice(0, 110));

/* ---------------- 7. order comes from dates, and undated records are left out ---------------- */

await page.locator('[aria-label="New conversation"]').click();
await wait(350);
const order = await ask('What happened with the TrainConnect project before the final invoice?');
check('a sequence answer puts records in date order',
  /oldest first|dated record/i.test(order.text), order.text.slice(0, 110));
check('it distinguishes the date on the record from the date it was saved',
  /date on the record|happened|saved/i.test(order.text), order.text.slice(0, 140));
check('a record with no date is excluded rather than placed',
  !/thank you note, 12/i.test(order.text), '');

/* ---------------- 8. no invention for unsupported questions ---------------- */

await page.locator('[aria-label="New conversation"]').click();
await wait(350);
const why = await ask('Why did TrainConnect choose us over the other agency?');
check('a why-question without evidence is not answered from imagination',
  /couldn’t find|couldn't find|no records|not (in|saved)/i.test(why.text), why.text.slice(0, 120));

/* ---------------- 9. the reasoning is inspectable in the UI ---------------- */

check('the reasoning panel is a real UI element', panelBuilt, 'rendered with the first answer');

/* ---------------- 10. a locked vault stops all retrieval ---------------- */

await page.evaluate(async () => {
  await window.__lmruSecurity.security.createVaultWithPassphrase('correct horse battery');
});
await wait(900);
await page.evaluate(() => window.__lmruSecurity.security.lockVault('manual'));
await wait(700);
const locked = await page.evaluate(async () => {
  const services = window.__lmruPeople.services;
  const memories = await services.memories.list().catch(() => []);
  const reply = await services.assistant
    .ask({ question: 'How much did I spend on the TrainConnect project?', history: [], mode: 'quick' })
    .catch(() => null);
  return { memories: memories.length, answer: reply?.answer ?? '', sources: reply?.sources?.length ?? 0 };
});
check('a locked vault returns no records to the engine', locked.memories === 0, `${locked.memories}`);
check('and therefore no figures', !/45,000|15,000/.test(locked.answer), locked.answer.slice(0, 90));
check('a locked answer cites nothing', locked.sources === 0, `${locked.sources}`);

check('no external network request was made', external.length === 0, external.slice(0, 2).join(', '));

const fails = results.filter((line) => line.startsWith('FAIL'));
fs.writeFileSync('/tmp/qa-reasoning.txt', results.join('\n'));
console.log(results.join('\n'));
console.log(`\n${results.length - fails.length}/${results.length} passed`);
console.log(`console errors: ${errors.length}`);
errors.slice(0, 5).forEach((line) => console.log(line));
await browser.close();
process.exit(fails.length === 0 && errors.length === 0 ? 0 : 1);
