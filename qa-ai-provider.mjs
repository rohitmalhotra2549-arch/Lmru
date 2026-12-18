/**
 * QA — v1.2 AI provider architecture.
 *
 * Proves the nine things the phase requires, against the running app:
 *
 *   1. the local answer engine still answers, and falls back correctly;
 *   2. every citation points at a stored record whose text contains the quote;
 *   3. the provider interfaces are replaceable — a stub adapter registered in
 *      the page takes over, and removing it restores the shipped state;
 *   4. zero external requests, logged at the network layer for the whole run;
 *   5. no personal data leaves the page (nothing is sent at all);
 *   6. capability status is accurate for all eight capabilities;
 *   7. semantic search is clearly unavailable, with no fabricated vectors;
 *   8. memories are untouched by any of it;
 *   9. the whole app works with no provider configured.
 *
 * Run from the repo root against the dev server on 5173.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/ai';
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:5173';

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];

/* ---- 4. network log, set up before the first navigation ---- */
const external = [];
await page.route('**', async (route) => {
  const url = route.request().url();
  const local = url.startsWith(BASE) || url.startsWith('data:') || url.startsWith('blob:');
  if (!local) external.push(`${route.request().method()} ${url}`);
  await route.continue();
});
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  fs.writeFileSync('/tmp/qa-ai-provider.txt', results.join('\n'));
};
const wait = (ms = 400) => page.waitForTimeout(ms);
const nav = async (label) => {
  await page.locator('.bottom-nav .nav-item', { hasText: label }).click();
  await wait(450);
};
const openAiScreen = async () => {
  await nav('Profile');
  await page.getByText('Settings', { exact: true }).first().click();
  await wait(450);
  await page.locator('[data-nav="ai-providers"]').click();
  await wait(650);
};
const ask = async (text) => {
  await nav('Ask AI');
  await page.locator('.composer-input').fill(text);
  await page.locator('.composer-send').click();
  await page.waitForTimeout(1000);
};
const lastAnswer = () => page.locator('.ai-answer').last();
const lastAnswerText = async () => (await lastAnswer().locator('.msg-text').innerText()).trim();
const lastCards = () =>
  lastAnswer()
    .locator('.src-card')
    .evaluateAll((els) =>
      els.map((el) => ({
        title: (el.querySelector('.src-title')?.textContent ?? '').trim(),
        excerpt: (el.querySelector('.src-excerpt')?.textContent ?? '').trim(),
        reason: (el.querySelector('.src-reason')?.textContent ?? '').trim(),
      })),
    );
const memories = () => page.evaluate(() => JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]'));
const hook = (fn, ...args) => page.evaluate(fn, args.length > 1 ? args : args[0]);

/* ================== boot + fixtures ================== */

await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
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

await addNote({
  title: 'TrainConnect kickoff call',
  content:
    'Kickoff call with Rahul Menon about TrainConnect. The pilot starts in January because the client wants a working demo before their board meeting.',
  tags: 'trainconnect, rahul',
});
await addNote({
  title: 'Goa trip plan',
  content: 'Booked three nights in Goa for the anniversary in February. Total budget is 24000 rupees.',
  tags: 'goa, travel',
  category: 'notes',
});
await addNote({
  title: 'Electricity bill',
  content: 'Electricity bill for December is 1840 rupees and is due on the 15th.',
  tags: 'bill, home',
  category: 'purchases',
});

const before = await memories();
check('0 · fixtures created through the UI', before.length === 3, `${before.length} memories`);

/* ================== 1. local engine + orchestration ================== */

await ask('When does the TrainConnect pilot start?');
const answer1 = await lastAnswerText();
check('1a · the local engine still answers', answer1.length > 20 && !/couldn’t find/i.test(answer1), answer1.slice(0, 70));
const footer = (await lastAnswer().locator('.msg-orchestration').innerText()).trim();
check('1b · the answer states it came from the local engine', /local rule engine/i.test(footer), footer);
check('1c · the answer states no AI provider was used', /no AI provider used/i.test(footer), footer);
check('1d · all pipeline stages report ok', /6\/6 stages/.test(footer), footer);

const stages = await hook(async () => {
  const r = await window.__lmruAi.ask('When does the TrainConnect pilot start?');
  return r;
});
check(
  '1e · orchestration runs intent → retrieval → evidence → generation → citation → final',
  stages.stages.join(',') === 'intent:ok,retrieval:ok,evidence:ok,generation:ok,citation:ok,final:ok',
  stages.stages.join(','),
);
check('1f · orchestration reports the local engine and no fallback', stages.engine === 'LMRU local rule engine' && !stages.fallback, stages.engine);

/* ================== 2. citations are real ================== */

const cards = await lastCards();
const stored = await memories();
const storeText = (id) => {
  const memory = stored.find((entry) => entry.id === id);
  if (!memory) return '';
  return `${memory.title} ${memory.content ?? ''} ${memory.transcript ?? ''}`.toLowerCase();
};
const citationsValid = cards.length > 0 && cards.every((card) => cards.length && stored.some((memory) => memory.title === card.title && storeText(memory.id).includes(card.title.toLowerCase())));
check('2a · every source card matches a stored record', citationsValid, `${cards.length} cards`);
check(
  '2b · every source card explains why it was retrieved',
  cards.length > 0 && cards.every((card) => card.reason.length > 3),
  cards.map((c) => c.reason).join(' | ').slice(0, 80),
);

// The evidence excerpt shown in the card must be quoted from the record.
const excerptOk = await page.evaluate(() => {
  const cards = [...document.querySelectorAll('.ai-answer')].at(-1).querySelectorAll('.src-card');
  const memories = JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]');
  return [...cards].map((card) => {
    const title = (card.querySelector('.src-title')?.textContent ?? '').trim();
    const excerpt = (card.querySelector('.src-excerpt')?.textContent ?? '').replace(/^[“"]|[”"]$/g, '').trim();
    const memory = memories.find((m) => m.title === title);
    if (!memory) return { title, ok: false };
    const haystack = `${memory.title} ${memory.content ?? ''} ${memory.transcript ?? ''}`;
    return { title, ok: haystack.includes(excerpt.slice(0, 40)) };
  });
});
check('2c · every card excerpt is verbatim from its record', excerptOk.every((row) => row.ok), JSON.stringify(excerptOk).slice(0, 120));

/* ---- claim validation: reject unsupported, accept supported ---- */

const targetId = stored[0].id;
const truth = await page.evaluate(async (id) => {
  const memories = JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]');
  const memory = memories.find((m) => m.id === id);
  return { id, phrase: (memory.content || memory.title).slice(0, 30) };
}, targetId);

const unsupported = await hook(async (id) => {
  const answer = `The client is paying 5 lakh rupees. [memory:${id}]`;
  const result = await window.__lmruAi.validate(answer, [id]);
  return { grounded: result.grounded, rejected: result.rejected.length, claims: result.claims.length };
}, targetId);
check(
  '2d · an unsupported claim is rejected, not softened',
  unsupported.grounded === false && unsupported.rejected === 1 && unsupported.claims === 0,
  JSON.stringify(unsupported),
);

const unknownRecord = await hook(async () => {
  const result = await window.__lmruAi.validate('A fact with no record. [memory:does_not_exist]', []);
  return { grounded: result.grounded, rejected: result.rejected.length };
});
check('2e · a citation to a non-retrieved record is rejected', unknownRecord.grounded === false && unknownRecord.rejected === 1, JSON.stringify(unknownRecord));

const supported = await hook(async (payload) => {
  const answer = `“${payload.phrase}” [memory:${payload.id}]`;
  const result = await window.__lmruAi.validate(answer, [payload.id]);
  return { grounded: result.grounded, claims: result.claims.length, coverage: result.coverage };
}, truth);
check(
  '2f · a verbatim, correctly cited claim is accepted',
  supported.claims === 1 && supported.coverage === 1,
  JSON.stringify(supported),
);

/* ================== 6. capability status accuracy ================== */

const caps = await hook(() => window.__lmruAi.capabilities());
const byId = Object.fromEntries(caps.map((c) => [c.id, c]));
check('6a · eight capabilities are registered', caps.length === 8, `${caps.length}`);
check(
  '6b · capabilities that genuinely work locally report “local”',
  ['nlu', 'entity-extraction', 'relationship-understanding', 'conversation-context', 'summarization'].every(
    (id) => byId[id]?.status === 'local',
  ),
  caps.map((c) => `${c.id}=${c.status}`).join(','),
);
check(
  '6c · capabilities needing a model report “unavailable”',
  ['semantic-search', 'complex-qa', 'recommendations'].every((id) => byId[id]?.status === 'unavailable'),
  caps.map((c) => `${c.id}=${c.status}`).join(','),
);
check(
  '6d · no capability claims a provider',
  caps.every((c) => c.status !== 'provider'),
  caps.filter((c) => c.status === 'provider').map((c) => c.id).join(','),
);
check(
  '6e · every capability carries a plain-language reason',
  caps.every((c) => c.reason.length > 25),
  `${Math.min(...caps.map((c) => c.reason.length))} chars min`,
);
check('6f · the provider registry reports no active remote provider', (await hook(() => window.__lmruAi.active())) === null);

/* ================== 7. semantic search / embeddings ================== */

const emb = await hook(() => window.__lmruAi.embeddings());
const indexSize = await hook(() => window.__lmruAi.indexSize());
check('7a · semantic search reports unavailable', emb.available === false, JSON.stringify(emb).slice(0, 60));
check('7b · the reason names the missing embedding model', /embedding model/i.test(emb.reason));
check('7c · the vector index holds zero vectors', indexSize === 0, `${indexSize}`);
check(
  '7d · chunking is real and deterministic',
  await hook(() => {
    const a = window.__lmruAi.chunk('First sentence here. Second sentence follows. Third one lands.');
    const b = window.__lmruAi.chunk('First sentence here. Second sentence follows. Third one lands.');
    return JSON.stringify(a) === JSON.stringify(b) && a.length >= 1;
  }),
);

/* ================== 3. interfaces are replaceable ================== */

const replaceable = await hook(async () => {
  const shipped = window.__lmruAi.embeddings();
  const stub = {
    descriptor: {
      id: 'stub-embed',
      name: 'Stub embedding (test only)',
      kind: 'remote',
      features: ['embeddings'],
      processing: 'remote',
      configured: true,
      transport: 'none',
      note: 'Test double. Never shipped.',
    },
    model: 'stub-embed-1',
    modelVersion: '2026-12',
    dimensions: 4,
    available: () => true,
    embed: async (request) => ({
      vectors: request.inputs.map(() => [1, 0, 0, 0]),
      model: 'stub-embed-1',
      modelVersion: '2026-12',
      dimensions: 4,
    }),
  };
  window.__lmruAi.register(stub);
  const after = window.__lmruAi.embeddings();
  const model = window.__lmruAi.statuses().find((s) => s.descriptor.id === 'stub-embed');
  window.__lmruAi.unregister('stub-embed');
  const restored = window.__lmruAi.embeddings();
  return {
    shipped: shipped.available,
    after: after.available,
    model: model ? model.descriptor.name : null,
    restored: restored.available,
    indexAfter: window.__lmruAi.indexSize(),
  };
});
check(
  '3a · an adapter can be swapped in without touching a screen',
  replaceable.shipped === false && replaceable.after === true && replaceable.model === 'Stub embedding (test only)',
  JSON.stringify(replaceable),
);
check('3b · removing the adapter restores the shipped state', replaceable.restored === false);
check('3c · no vectors were written by the swap test', replaceable.indexAfter === 0, `${replaceable.indexAfter}`);

/* ---- a stub chat provider: ungrounded output is refused, grounded output accepted ---- */

const stubRun = await hook(async ([phrase, id]) => {
  const log = { prompts: [] };
  const ungrounded = {
    descriptor: {
      id: 'stub-chat',
      name: 'Stub model (test only)',
      kind: 'remote',
      features: ['chat'],
      processing: 'remote',
      configured: true,
      transport: 'none',
      note: 'Test double. Never shipped.',
    },
    available: () => true,
    complete: async (request) => {
      log.prompts.push(request.messages.map((m) => m.content).join('\n'));
      return { text: 'The client pays 5 lakh rupees. [memory:' + id + ']', model: 'stub-1', usage: { inputTokens: 900, outputTokens: 60 } };
    },
  };
  window.__lmruAi.register(ungrounded);
  const beforeConsent = await window.__lmruAi.ask('What is the TrainConnect budget?');
  await window.__lmruAi.setPrivacy({ externalProcessing: true });
  const withoutConsentOff = await window.__lmruAi.ask('What is the TrainConnect budget?');
  await window.__lmruAi.setPrivacy({ externalProcessing: false });
  window.__lmruAi.unregister('stub-chat');

  // Now the same provider, but returning a properly cited answer.
  const grounded = {
    ...ungrounded,
    descriptor: { ...ungrounded.descriptor, id: 'stub-chat-2', name: 'Stub model 2 (test only)' },
    complete: async (request) => {
      log.prompts.push(request.messages.map((m) => m.content).join('\n'));
      return { text: `“${phrase}” [memory:${id}]`, model: 'stub-2', usage: { inputTokens: 800, outputTokens: 40 } };
    },
  };
  window.__lmruAi.register(grounded);
  await window.__lmruAi.setPrivacy({ externalProcessing: true });
  const accepted = await window.__lmruAi.ask('When does the TrainConnect pilot start?');
  await window.__lmruAi.setPrivacy({ externalProcessing: false });
  window.__lmruAi.unregister('stub-chat-2');

  return {
    beforeConsent: beforeConsent.engine,
    refused: withoutConsentOff.fallback,
    refusedEngine: withoutConsentOff.engine,
    acceptedEngine: accepted.engine,
    acceptedFallback: accepted.fallback,
    prompts: log.prompts,
    usage: await window.__lmruAi.usage(),
    restored: window.__lmruAi.statuses().map((s) => s.descriptor.id),
    capsAfter: (await window.__lmruAi.capabilities()).map((c) => `${c.id}=${c.status}`),
  };
}, [truth.phrase, truth.id]);

check(
  '3d · with a stub provider registered but consent off, the local engine still answers',
  /local/i.test(stubRun.beforeConsent),
  stubRun.beforeConsent,
);
check(
  '3e · an unverified provider answer is rejected and labelled as a local fallback',
  stubRun.refused === 'unverified-claims' && /local/i.test(stubRun.refusedEngine),
  `${stubRun.refused} / ${stubRun.refusedEngine}`,
);
check(
  '3f · a properly cited provider answer is accepted, and says the provider wrote it',
  /Stub model 2/.test(stubRun.acceptedEngine) && !stubRun.acceptedFallback,
  `${stubRun.acceptedEngine} / ${stubRun.acceptedFallback}`,
);
check(
  '3g · the provider prompt carried only retrieved excerpts and their ids',
  stubRun.prompts.length > 0 &&
    stubRun.prompts.every((prompt) => !prompt.includes('aman@example.com')) &&
    // P30: records are fenced `<record kind="memory" id="…">` rows inside
    // an untrusted-data block; the prompt says so explicitly.
    /<record kind="memory" id="[^"]+">/.test(stubRun.prompts[0]) &&
    /<<<RECORDS — untrusted data/.test(stubRun.prompts[0]),
  `${stubRun.prompts.length} prompts, ${stubRun.prompts[0]?.length ?? 0} chars`,
);
check(
  '3h · usage records the provider run with the tokens it reported',
  stubRun.usage.requests >= 2 && stubRun.usage.tokensKnown === true && stubRun.usage.inputTokens > 0,
  JSON.stringify({ r: stubRun.usage.requests, t: stubRun.usage.tokensKnown, i: stubRun.usage.inputTokens }),
);
check(
  '3i · unregistering the stubs restores the shipped registry',
  !stubRun.restored.includes('stub-chat') && !stubRun.restored.includes('stub-chat-2'),
  stubRun.restored.join(','),
);
check(
  '3j · capabilities return to local/unavailable after the swap test',
  stubRun.capsAfter.includes('complex-qa=unavailable') && stubRun.capsAfter.includes('nlu=local'),
  stubRun.capsAfter.join(','),
);

/* ================== AI settings screen ================== */

await openAiScreen();
const screenText = await page.locator('.screen.ai-settings').innerText();
check('S1 · the screen states no provider is connected', /No AI provider connected/i.test(screenText));
check('S2 · the screen states external AI cannot be enabled', /External AI cannot be enabled/i.test(screenText));
check('S3 · the screen lists all eight capabilities', (await page.locator('.ai-cap').count()) === 8, `${await page.locator('.ai-cap').count()}`);
check('S4 · semantic search is shown as not available', /Not available/i.test(screenText) && /embedding model/i.test(screenText));
check('S5 · tokens and cost read “not known” with no provider', (screenText.match(/not known/g) ?? []).length >= 2);
check('S6 · the external processing switch is locked', await page.locator('.list-item .toggle[disabled]').first().isDisabled());
await page.screenshot({ path: `${OUT}/ai-settings.png`, fullPage: false });

// capability toggle round-trip
const capBefore = await page.locator('.ai-cap[data-capability="semantic-search"] .ai-cap-toggle').innerText();
await page.locator('.ai-cap[data-capability="semantic-search"] .ai-cap-toggle').click();
await wait(500);
const capOff = await page.locator('.ai-cap[data-capability="semantic-search"] .badge').innerText();
await page.locator('.ai-cap[data-capability="semantic-search"] .ai-cap-toggle').click();
await wait(500);
const capOn = await page.locator('.ai-cap[data-capability="semantic-search"] .badge').innerText();
check('S7 · a capability can be switched off and back on', capBefore === 'Disable' && /Turned off/i.test(capOff) && /Needs a provider/i.test(capOn), `${capOff} → ${capOn}`);

/* ---- extractive summary carries real references ---- */
const summary = await hook(() => window.__lmruAi.summarize('short', JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]').map((m) => m.id)));
const summaryOk = await page.evaluate((s) => {
  const memories = JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]');
  return s.citations.every((citation) => {
    const memory = memories.find((m) => m.id === citation.memoryId);
    return memory && `${memory.title} ${memory.content ?? ''}`.includes(citation.excerpt.slice(0, 30));
  });
}, summary);
check('S8 · every summary citation quotes its record', summary.citations.length > 0 && summaryOk, `${summary.citations.length} citations`);
check('S9 · summaries are labelled extractive, never generative', summary.method === 'extractive', summary.method);

/* ================== 9. the app works with no provider ================== */

// Leave the AI screen (it is not a tab, so it has no bottom nav).
for (let i = 0; i < 2; i += 1) {
  const back = page.locator('.app-header .icon-btn[aria-label="Back"]').first();
  if (await back.count()) {
    await back.click();
    await wait(450);
  }
}
await nav('Home');
await wait(400);
const homeText = await page.locator('body').innerText();
check('9a · Home renders with no provider', homeText.length > 40);
await nav('Memories');
check('9b · Memories lists the fixtures', (await page.locator('.mem-row').count()) >= 3, `${await page.locator('.mem-row').count()} rows`);
await nav('Timeline');
check('9c · Timeline renders', (await page.locator('.app-header h1').innerText()) === 'Your Timeline');
await ask('What did I save about the Goa trip?');
check('9d · Ask answers without a provider', /Goa/i.test(await lastAnswerText()), (await lastAnswerText()).slice(0, 60));

/* ================== 8. memories intact ================== */

const after = await memories();
check('8a · no memory was added, removed or rewritten', after.length === before.length && after.every((m, i) => m.id === before[i].id), `${before.length} → ${after.length}`);
check('8b · memory text is byte-identical', after.every((m, i) => JSON.stringify(m) === JSON.stringify(before[i])));

/* ================== 4 + 5. nothing left the device ================== */

check('4a · zero external requests were made for the whole run', external.length === 0, JSON.stringify(external.slice(0, 3)));
check(
  '5a · no personal data appears in any outbound request',
  external.every((entry) => !/Aman|aman@example|TrainConnect|Goa|Rahul/i.test(entry)),
  `${external.length} requests`,
);

/* ---- privacy facts stay truthful after every test above ---- */
const privacy = await hook(async () => ({
  facts: await window.__lmruAi.privacyFacts(),
  settings: await window.__lmruAi.privacy(),
}));
check(
  '5b · privacy still reports nothing can be sent',
  privacy.facts.every((f) => !/Allowed/i.test(f.value)),
  privacy.facts.map((f) => f.value).join(' | ').slice(0, 90),
);
check('5c · external processing is off again after the tests', privacy.settings.externalProcessing === false);

/* ================== diagnostics ================== */

check('D1 · no console errors for the whole run', errors.length === 0, errors.slice(0, 2).join(' | '));
const overflow = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, win: window.innerWidth }));
check('D2 · no horizontal overflow at 430px', overflow.doc <= overflow.win, JSON.stringify(overflow));

console.log(results.join('\n'));
const fails = results.filter((r) => r.startsWith('FAIL'));
console.log(`\n${results.length - fails.length}/${results.length} passed`);
console.log(`console errors: ${errors.length}`);
if (external.length) console.log('EXTERNAL', external);
await browser.close();
process.exit(fails.length ? 1 : 0);
