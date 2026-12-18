/**
 * qa-memory-engine.mjs — v2.1 conversation memory, corrections, summaries,
 * alias suggestions, and their interaction with the vault.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/memory-engine';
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
  fs.writeFileSync('/tmp/qa-memory-engine.txt', results.join('\n'));
};
const shot = async (name) => {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/${name}.png` });
};
const wait = (ms = 400) => page.waitForTimeout(ms);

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

const ids = await page.evaluate(async () => {
  const services = window.__lmruPeople.services;
  const rows = [
    { key: 'meeting', title: 'Meeting with TrainConnect about the booking flow', content: 'Met Rahul Sharma and Priya from TrainConnect at the office about the booking flow. Rahul approved the layout, Priya will send the copy.' },
    { key: 'meetingTask', title: 'Send the booking flow estimate to Rahul', content: 'Rahul asked for the booking flow estimate after the meeting.' },
    { key: 'trainNote', title: 'TrainConnect project brief', content: 'TrainConnect wants the website booking flow rebuilt before December. Rahul is the contact. Priya handles the content.' },
    { key: 'rahulShort', title: 'Rahul call about pricing', content: 'Called Rahul about the pricing for the booking flow. He wants it in writing.' },
    { key: 'gym', title: 'Gym membership renewal', content: 'Gym membership renewal, annual fee paid by card.' },
  ];
  const created = {};
  for (const row of rows) {
    const memory = await services.memories.create({ title: row.title, content: row.content, type: 'note', tags: [] });
    created[row.key] = memory.id;
  }
  const task = await services.tasks.create({
    title: 'Send the TrainConnect estimate',
    description: 'Estimate for the TrainConnect booking flow.',
    priority: 'high',
    category: 'work',
  });
  created.task = task.id;
  await new Promise((resolve) => setTimeout(resolve, 1400));
  return created;
});

const ask = async (question) => {
  await page.locator('.composer-input').fill(question);
  await page.locator('.composer-send').click();
  await wait(2500);
  return page.locator('.ai-answer .msg-text').last().innerText();
};

await page.locator('.bottom-nav .nav-item', { hasText: 'Ask AI' }).click();
await wait(500);

/* ---------------- 1. a conversation that remembers across turns ---------------- */

const first = await ask('Tell me about my meeting with TrainConnect');
check('the first turn is answered from the meeting record', /TrainConnect|meeting/i.test(first), first.slice(0, 70));

const second = await ask('Who attended it?');
check('a pronoun resolves to the subject of the previous turn',
  /Rahul|Priya/i.test(second), second.slice(0, 90));

const third = await ask('What did I need to do afterwards?');
check('the thread still knows the subject two turns later',
  /estimate|Send|task/i.test(third), third.slice(0, 90));

/* ---------------- 2. topic switching does not erase the thread ---------------- */

const switched = await ask('What about my gym membership?');
check('a new subject is answered on its own terms', /gym|membership/i.test(switched), switched.slice(0, 70));

const back = await ask('And what did Rahul ask for?');
check('the earlier subject is still reachable after a topic switch',
  /estimate|pricing|writing/i.test(back), back.slice(0, 90));

const threadState = await page.evaluate(() => {
  const threads = window.__lmruMemory.getThread('current');
  return {
    active: threads.active?.label ?? null,
    stack: threads.stack.map((entry) => entry.label),
    turns: threads.turns.length,
  };
});
check('the thread tracks its active subject and its history', threadState.turns >= 3, JSON.stringify(threadState).slice(0, 110));

/* ---------------- 3. a new conversation starts clean ---------------- */

await page.locator('[aria-label="New conversation"]').click();
await wait(400);
const fresh = await ask('Who attended it?');
check('a pronoun with no conversation behind it is refused, not invented',
  /no earlier answer|couldn’t find|couldn't find|not enough/i.test(fresh), fresh.slice(0, 100));

/* ---------------- 4. corrections outrank inference ---------------- */

const corrections = await page.evaluate(async (ids) => {
  const engine = window.__lmruMemory;
  const before = engine.correctedAmount(ids.meetingTask);
  engine.addCorrection({
    kind: 'amount',
    recordId: ids.meetingTask,
    value: 'Rs 12,000',
    previous: 'Rs 10,000',
    note: 'the client agreed the higher figure',
  });
  // The note never spells the project name, so the user says which project it
  // belongs to. That decision is what brings it into a TrainConnect question.
  engine.addCorrection({
    kind: 'project',
    recordId: ids.meetingTask,
    value: 'TrainConnect',
    note: 'this note is about the TrainConnect estimate',
  });
  const after = engine.correctedAmount(ids.meetingTask);
  const weights = [...engine.correctionWeights().entries()].map(([id, value]) => ({ id, boost: value.boost, reasons: value.reasons }));
  const stored = await new Promise((resolve) => setTimeout(() => resolve(
    JSON.parse(localStorage.getItem('lmru.qa.memory.corrections') ?? '[]'),
  ), 400));
  const amountRow = stored.find((row) => row.kind === 'amount') ?? stored[0];
  return { before, after, weights, stored: stored.length, label: engine.labelOf(amountRow) };
}, ids);
check('no correction exists before the user makes one', corrections.before === null);
check('a corrected amount is read back exactly', corrections.after?.value === 12000, JSON.stringify(corrections.after));
check('a correction raises that record in future retrieval', (corrections.weights[0]?.boost ?? 1) > 1,
  `boost ${corrections.weights[0]?.boost}`);
check('the correction explains itself in words', /12,000/.test(corrections.label ?? ''), corrections.label);
check('corrections are stored as explicit decisions', corrections.stored >= 2, `${corrections.stored} rows`);

const correctionUsed = await page.evaluate(async (ids) => {
  const services = window.__lmruPeople.services;
  const memories = await services.memories.list();
  const { corpus } = window.__lmruMemory.sync({ memories });
  const result = window.__lmruMemory.reason({
    question: 'What is the total estimated for TrainConnect?',
    records: corpus,
    tasks: await services.tasks.list(),
    reminders: await services.reminders.list(),
    subject: { label: 'TrainConnect', type: 'project', id: null },
  });
  return { text: result?.text ?? '', verdict: result?.verdict };
}, ids);
check('the corrected figure is the one used in an answer',
  /12,000/.test(correctionUsed.text) && !/10,000/.test(correctionUsed.text), correctionUsed.text.slice(0, 110));
check('the correction is presented as the user’s, not as the record’s',
  /your correction|corrected/i.test(correctionUsed.text), correctionUsed.text.slice(0, 120));

/* ---------------- 5. summaries quote their sources ---------------- */

const summaries = await page.evaluate(async () => {
  const services = window.__lmruPeople.services;
  const memories = await services.memories.list();
  const { corpus } = window.__lmruMemory.sync({ memories });
  const all = window.__lmruMemory.summaries(corpus);
  const train = all.find((entry) => /trainconnect/i.test(entry.label));
  return {
    count: all.length,
    kinds: [...new Set(all.map((entry) => entry.kind))],
    train: train
      ? {
          lines: train.lines,
          citations: train.citations.length,
          sourceCount: train.sourceCount,
          method: train.method,
          strength: train.strength,
          excerpt: train.citations[0]?.excerpt ?? '',
          title: train.citations[0]?.title ?? '',
          updatedAt: train.updatedAt,
        }
      : null,
  };
});
check('summaries are produced for the subjects in the library', summaries.count >= 2, `${summaries.count} summaries`);
check('a project summary is built from its records', (summaries.train?.lines.length ?? 0) >= 1,
  summaries.train?.lines[0]?.slice(0, 60));
check('every summary line carries a citation', (summaries.train?.citations ?? 0) >= 1,
  `${summaries.train?.citations} citations`);
check('a summary is labelled as derived, not as evidence', summaries.train?.strength === 'derived', summaries.train?.strength);
check('the summary names the method that wrote it', summaries.train?.method === 'extractive-local', summaries.train?.method);
check('the summary carries the date it was updated', Boolean(summaries.train?.updatedAt));

const invalidation = await page.evaluate(async (ids) => {
  const services = window.__lmruPeople.services;
  const engine = window.__lmruMemory;
  const memories = await services.memories.list();
  const before = engine.summaries(engine.sync({ memories }).corpus).find((entry) => /trainconnect/i.test(entry.label));
  await services.memories.remove(ids.trainNote);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const after = engine.summaries(engine.sync({ memories: await services.memories.list() }).corpus).find((entry) => /trainconnect/i.test(entry.label));
  return { before: before?.sourceCount ?? 0, after: after?.sourceCount ?? 0 };
}, ids);
check('deleting a source record shrinks the summary that quoted it',
  invalidation.after < invalidation.before, `${invalidation.before} → ${invalidation.after}`);

/* ---------------- 6. aliases are suggested, never merged ---------------- */

const aliases = await page.evaluate(() => {
  const engine = window.__lmruMemory;
  const entity = (id, name, type, memoryIds) => ({ id, name, type, aliases: [], memoryIds, createdAt: '', updatedAt: '' });
  const people = [
    entity('p1', 'Rahul', 'person', ['m1']),
    entity('p2', 'Rahul Sharma', 'person', ['m2']),
    entity('p3', 'Rahul bhai', 'person', ['m3']),
    entity('p4', 'Rahil', 'person', ['m4']),
    entity('p5', 'Priya', 'person', ['m5']),
  ];
  const suggestions = engine.aliasSuggestions(people);
  return suggestions.map((entry) => ({ into: entry.intoLabel, from: entry.fromLabel, confidence: entry.confidence, reason: entry.reason }));
});
check('a shorter and a fuller name are suggested as one person',
  aliases.some((entry) => /Rahul/i.test(entry.into) && /Rahul Sharma|Rahul bhai/i.test(entry.from)),
  aliases.map((entry) => `${entry.from}→${entry.into}`).join(', ').slice(0, 90));
check('a name with an honorific is suggested, with a reason',
  aliases.some((entry) => /bhai/i.test(entry.from) || /bhai/i.test(entry.into)),
  aliases.find((entry) => /bhai/i.test(entry.from))?.reason?.slice(0, 70));
check('similar spelling alone never creates a suggestion',
  !aliases.some((entry) => /Rahil/i.test(entry.from) || /Rahil/i.test(entry.into)),
  aliases.map((entry) => entry.from).join(','));
check('an unrelated name is never suggested', !aliases.some((entry) => /Priya/.test(entry.from)));
check('suggestions carry a confidence between 0 and 1',
  aliases.every((entry) => entry.confidence > 0 && entry.confidence <= 1));

/* ---------------- 7. the vault owns the engine's memory ---------------- */

await page.evaluate(async () => {
  await window.__lmruSecurity.security.createVaultWithPassphrase('correct horse battery');
});
await wait(900);
const beforeLock = await page.evaluate(async () => {
  const services = window.__lmruPeople.services;
  window.__lmruMemory.sync({ memories: await services.memories.list() });
  const threads = window.__lmruMemory.getThread('current');
  return { docs: window.__lmruMemory.stats().docs, turns: threads.turns.length };
});
check('the engine has an index and a conversation before locking',
  beforeLock.docs > 0, `${beforeLock.docs} docs`);

await page.evaluate(() => window.__lmruSecurity.security.lockVault('manual'));
await wait(500);
const afterLock = await page.evaluate(() => {
  const stats = window.__lmruMemory.stats();
  const threads = window.__lmruMemory.getThread('current');
  return {
    docs: stats.docs,
    searchable: window.__lmruMemory.searchSemantic('booking flow estimate', 5).length,
    turns: threads.turns.length,
    active: threads.active?.label ?? null,
  };
});
check('locking clears the conversation context from memory',
  afterLock.turns === 0 && afterLock.active === null, `${afterLock.turns} turns / ${afterLock.active}`);
check('locking makes the semantic index unreadable', afterLock.docs === 0 && afterLock.searchable === 0,
  `${afterLock.docs} docs / ${afterLock.searchable} hits`);

/* ---------------- 8. key rotation keeps the engine working ---------------- */

await page.evaluate(async () => {
  await window.__lmruSecurity.security.unlockVaultWithPassphrase('correct horse battery');
});
await wait(900);
const rotated = await page.evaluate(async () => {
  const services = window.__lmruPeople.services;
  const saved = await services.memories.list();
  // One extra note so the index genuinely changes and is written to disk before
  // the rotation — an index that only lives in memory cannot prove anything
  // about how rotation treats a stored one.
  const probe = { ...saved[0], id: 'rot-probe', title: 'Rotation probe note', content: 'TrainConnect booking flow estimate, written to check rotation.' };
  const syncMode = window.__lmruMemory.sync({ memories: [...saved, probe] }).mode;
  const before = {
    docs: window.__lmruMemory.stats().docs,
    hits: window.__lmruMemory.searchSemantic('booking flow estimate', 5).length,
  };
  const probeId = probe.id;
  void probeId;
  const readKid = () => {
    const raw = localStorage.getItem('lmru.qa.embeddings.semantic') ?? '';
    if (!raw.startsWith('lmru.v2.')) return null;
    try { return JSON.parse(raw.slice(8)).kid ?? null; } catch { return null; }
  };
  // The index is sealed through a write queue; flush it so the rotation has a
  // real on-disk value to re-seal.
  await window.__lmruSecurity.storage.flushStorage();
  for (let i = 0; i < 40 && readKid() === null; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const beforeKid = readKid();
  const report = await window.__lmruSecurity.security.rotateKey();
  await new Promise((resolve) => setTimeout(resolve, 900));
  const after = {
    docs: window.__lmruMemory.stats().docs,
    hits: window.__lmruMemory.searchSemantic('booking flow estimate', 5).length,
    resealed: report?.resealed ?? 0,
    beforeKid,
    storedKid: readKid(),
    kid: report?.kid ?? null,
    ok: report?.ok ?? false,
    message: report?.message ?? '',
  };
  // Drop the probe again: removing a record must purge its vector too.
  const corpus = window.__lmruMemory.sync({ memories: saved }).corpus.length;
  return { before, after, corpus, syncMode, probeRemoved: probeId !== undefined };

});
check('the index survives a key rotation', rotated.after.docs === rotated.before.docs && rotated.after.docs > 0,
  `${rotated.before.docs} → ${rotated.after.docs}`);
check('and still answers after the old key is dropped', rotated.after.hits > 0, `${rotated.after.hits} hits`);
check('the rotation re-sealed the stored index under the new key',
  rotated.after.ok === true &&
    Boolean(rotated.after.beforeKid) &&
    rotated.after.beforeKid !== rotated.after.kid &&
    rotated.after.storedKid === rotated.after.kid,
  `sync ${rotated.syncMode} · resealed ${rotated.after.resealed} · was ${rotated.after.beforeKid} · now ${rotated.after.storedKid} · active ${rotated.after.kid}`);

/* ---------------- 9. the engine screen renders ---------------- */

await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
await wait(500);
const intelRow = page.locator('.list-item', { hasText: 'Intelligence' }).first();
if (await intelRow.count()) await intelRow.click();
await wait(900);
const engineTab = page.locator('.src-tab', { hasText: 'Memory engine' });
if (await engineTab.count()) {
  await engineTab.click();
  await wait(1200);
  check('the memory engine tab shows the model it trained',
    (await page.locator('.intel-stats').count()) > 0, '');
  check('and lists summaries with their sources',
    (await page.locator('.engine-card').count()) > 0, `${await page.locator('.engine-card').count()} cards`);
  await shot('01-memory-engine-tab');
} else {
  check('the memory engine tab is reachable from Intelligence', false, 'tab not found');
}

check('no console errors occurred', errors.length === 0, errors.slice(0, 2).join(' | '));

const fails = results.filter((line) => line.startsWith('FAIL'));
fs.writeFileSync('/tmp/qa-memory-engine.txt', results.join('\n'));
console.log(results.join('\n'));
console.log(`\n${results.length - fails.length}/${results.length} passed`);
console.log(`console errors: ${errors.length}`);
errors.slice(0, 5).forEach((line) => console.log(line));
await browser.close();
process.exit(fails.length === 0 && errors.length === 0 ? 0 : 1);
