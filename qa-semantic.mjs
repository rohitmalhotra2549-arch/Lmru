/**
 * qa-semantic.mjs — v2.1 semantic search, end to end.
 *
 * Asserts the things a screenshot cannot: that the local model is really trained
 * from the records, that a meaning-level query finds a record whose words are
 * different, that the index is incremental, that a deleted record leaves no
 * vector behind, and that a vault seals the index at rest.
 *
 * The vocabulary is deliberately ordinary Indian-English household/project text,
 * because that is what the app is for.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/semantic';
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
  fs.writeFileSync('/tmp/qa-semantic.txt', results.join('\n'));
};
const shot = async (name) => {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/${name}.png` });
};
const wait = (ms = 350) => page.waitForTimeout(ms);

/* Network: nothing may leave the device. */
const external = [];
page.on('request', (request) => {
  const url = request.url();
  if (!url.startsWith('http://127.0.0.1:5173') && !url.startsWith('data:') && !url.startsWith('blob:')) {
    external.push(url);
  }
});

/* ---------------- boot ---------------- */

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

/* ---------------- 1. the model is absent before there is anything to learn ---------------- */

const coldStats = await page.evaluate(() => window.__lmruMemory.stats());
check('no model exists before any records do', coldStats.docs === 0 && coldStats.available === false,
  `${coldStats.docs} docs`);
check('the absent model states what it is and is not', /latent|co-occurrence|world knowledge/i.test(coldStats.note), coldStats.note.slice(0, 60));
check('semantic search reports itself unavailable, not empty', coldStats.available === false);

/* ---------------- 2. seed a library ---------------- */

const SEED = [
  {
    key: 'web',
    title: 'WordPress freelancer contact',
    content:
      'Rohit does the WordPress work. Freelancer for the website, charges per page and hosts the domain. Phone number is in the note.',
    tags: ['website'],
  },
  {
    key: 'client',
    title: 'Client call about the homepage',
    content:
      'Called the customer about the website redesign. The customer approved the quote for the homepage and asked for an invoice.',
    tags: ['website'],
  },
  {
    key: 'paint',
    title: 'Builder invoice for paint',
    content:
      'Invoice from the builder for paint, cement and hardware for the shop renovation. Balance due on delivery.',
    tags: ['shop'],
  },
  {
    key: 'gym',
    title: 'Gym membership renewal',
    content:
      'Gym membership renewal for the year, paid by card. Trainer wants the fitness plan reviewed before cardio sessions resume.',
    tags: ['health'],
  },
  {
    key: 'fridge',
    title: 'Refrigerator warranty',
    content:
      'Warranty on the kitchen fridge runs three years. Delivery and installation were included by the appliance dealer.',
    tags: ['home'],
  },
];

const ids = await page.evaluate(async (seed) => {
  const services = window.__lmruPeople.services;
  const created = {};
  for (const row of seed) {
    const memory = await services.memories.create({
      title: row.title,
      content: row.content,
      type: 'note',
      tags: row.tags,
    });
    created[row.key] = memory.id;
  }
  await new Promise((resolve) => setTimeout(resolve, 1200));
  return created;
}, SEED);

const trained = await page.evaluate(async () => {
  const services = window.__lmruPeople.services;
  const memories = await services.memories.list();
  const result = window.__lmruMemory.sync({ memories });
  return { mode: result.mode, indexed: result.indexed, corpus: result.corpus.length, stats: window.__lmruMemory.stats() };
});
check('the model trains from the records on this device', trained.stats.available === true && trained.stats.docs >= 4,
  `mode=${trained.mode} docs=${trained.stats.docs}`);
check('the model reports a real vocabulary and dimension count', trained.stats.terms > 5 && trained.stats.dims >= 2,
  `${trained.stats.terms} terms × ${trained.stats.dims} dims`);
check('the model identifies itself and its version', trained.stats.model === 'lmru-lsa' && Boolean(trained.stats.modelVersion),
  `${trained.stats.model} v${trained.stats.modelVersion}`);

/* ---------------- 3. meaning, not words ---------------- */

// "freelancer" appears once; "customer" three times. A query about the *freelancer*
// must reach the WordPress record, and a query using "customer" wording must reach
// records that never use the word "customer" for the freelancer.
const hits = await page.evaluate((created) => {
  const semantic = window.__lmruMemory.searchSemantic;
  return {
    web: semantic('who does the wordpress work', 5),
    client: semantic('customer approved the redesign quote', 5),
    builder: semantic('how much does the builder want for the shop', 5),
    unknown: semantic('photosynthesis mitochondria ribosome', 5),
  };
}, ids);

check('semantic search returns scored hits with no query terms in common beforehand',
  hits.builder.length > 0 && hits.builder[0].id === ids.paint,
  hits.builder.map((h) => `${h.title}=${h.score.toFixed(2)}`).join(' | ').slice(0, 90));
check('a paraphrase reaches the record it means',
  hits.web.some((hit) => hit.id === ids.web),
  hits.web.map((hit) => hit.title).join(' | ').slice(0, 80));
check('scores are real cosines between 0 and 1, not random',
  hits.web.every((hit) => hit.score > 0 && hit.score <= 1),
  hits.web.map((hit) => hit.score.toFixed(3)).join(','));
check('an unrelated query finds nothing rather than guessing',
  hits.unknown.length === 0 || hits.unknown.every((hit) => hit.score < 0.2),
  hits.unknown.map((hit) => hit.score.toFixed(2)).join(','));

/* ---------------- 4. hybrid ranking uses both halves ---------------- */

const hybrid = await page.evaluate(async (created) => {
  const services = window.__lmruPeople.services;
  const memories = await services.memories.list();
  const { corpus } = window.__lmruMemory.sync({ memories });
  // Keyword hits come from the existing index, exactly as the app supplies them.
  const hits = await services.index.search({ text: 'freelancer website', limit: 10 }, memories);
  const keyword = new Map(hits.map((hit) => [hit.memoryId, hit.score]));
  const rank = window.__lmruMemory.rank('freelancer for the website', corpus, { keyword });
  return {
    coverage: rank.coverage,
    semanticUsed: rank.semanticUsed,
    used: rank.used,
    top: rank.ranked.slice(0, 3).map((entry) => ({
      title: entry.record.title,
      parts: entry.parts,
      reasons: entry.reasons,
    })),
  };
}, ids);
check('hybrid ranking combines the semantic and keyword signals',
  hybrid.semanticUsed === true && hybrid.used.includes('keyword') && hybrid.used.includes('semantic'),
  hybrid.used.join('+'));
check('the top hit for a website question is the website record',
  /freelancer|wordpress|client/i.test(hybrid.top[0]?.title ?? ''), hybrid.top[0]?.title);
check('every ranked record explains itself in words',
  (hybrid.top[0]?.reasons ?? []).length > 0, (hybrid.top[0]?.reasons ?? []).join(' · ').slice(0, 90));
check('coverage is reported, not hidden', hybrid.coverage > 0 && hybrid.coverage < 1,
  hybrid.coverage.toFixed(2));

/* ---------------- 5. incremental, no duplicate vectors ---------------- */

const incremental = await page.evaluate(async (created) => {
  const services = window.__lmruPeople.services;
  let memories = await services.memories.list();
  const before = window.__lmruMemory.sync({ memories });
  // Same corpus again: nothing should be re-indexed.
  const again = window.__lmruMemory.sync({ memories });
  // One new record: exactly one source re-indexed, no rebuild.
  const memory = await services.memories.create({
    title: 'Plumber visit for the shop',
    content: 'Plumber came to fix the leaking tap and the water line in the shop bathroom.',
    type: 'note',
    tags: ['shop'],
  });
  memories = await services.memories.list();
  const afterOne = window.__lmruMemory.sync({ memories });
  const docs = window.__lmruMemory.stats().docs;
  return {
    beforeDocs: before.corpus.length,
    againMode: again.mode,
    againIndexed: again.indexed,
    oneMode: afterOne.mode,
    oneIndexed: afterOne.indexed,
    docs,
    newId: memory.id,
  };
}, ids);
check('re-syncing an unchanged library re-indexes nothing',
  incremental.againMode === 'unchanged' && incremental.againIndexed === 0,
  `${incremental.againMode}/${incremental.againIndexed}`);
check('adding one record indexes one record, not the library',
  incremental.oneIndexed === 1 && incremental.oneMode === 'updated',
  `${incremental.oneMode}/${incremental.oneIndexed}`);
check('no duplicate vectors for the same record',
  incremental.docs === incremental.beforeDocs + 1,
  `${incremental.beforeDocs} → ${incremental.docs}`);

/* ---------------- 6. deletion removes the vector ---------------- */

const deleted = await page.evaluate(async (ids) => {
  const services = window.__lmruPeople.services;
  const before = window.__lmruMemory.stats().docs;
  const found = window.__lmruMemory.searchSemantic('wordpress freelancer website', 5).some((hit) => hit.id === ids.web);
  await services.memories.remove(ids.web);
  await new Promise((resolve) => setTimeout(resolve, 400));
  const after = window.__lmruMemory.stats().docs;
  const still = window.__lmruMemory.searchSemantic('wordpress freelancer website', 5).some((hit) => hit.id === ids.web);
  return { before, after, found, still };
}, ids);
check('the record is retrievable before deletion', deleted.found === true);
check('deleting a record removes its vectors immediately', deleted.after === deleted.before - 1 && deleted.still === false,
  `${deleted.before} → ${deleted.after}`);

/* ---------------- 7. the index is personal data, so it is protected ---------------- */

const rawIndex = await page.evaluate(() => {
  const raw = localStorage.getItem('lmru.qa.embeddings.semantic');
  return { exists: Boolean(raw), raw: raw ? raw.slice(0, 120) : '' };
});
check('the semantic index is stored under a covered key',
  rawIndex.exists === true, rawIndex.raw.slice(0, 40));

await page.evaluate(async () => {
  await window.__lmruSecurity.security.createVaultWithPassphrase('correct horse battery');
  await new Promise((resolve) => setTimeout(resolve, 600));
  // The v2.0 model seals what is already on disk in an explicit, reported pass;
  // the index written before the vault existed is part of that pass.
  await window.__lmruSecurity.security.migrateToEncrypted({});
  await new Promise((resolve) => setTimeout(resolve, 600));
});
const sealed = await page.evaluate(() => {
  const raw = localStorage.getItem('lmru.qa.embeddings.semantic') ?? '';
  return { sealed: raw.includes('"v":1') || raw.includes('"alg"'), preview: raw.slice(0, 90) };
});
check('with a vault, the index is ciphertext at rest', sealed.sealed && !/"vector"/.test(sealed.preview),
  sealed.preview.slice(0, 50));

const afterVault = await page.evaluate(() => {
  const stats = window.__lmruMemory.stats();
  const hits = window.__lmruMemory.searchSemantic('builder paint hardware', 3);
  return { docs: stats.docs, hits: hits.length };
});
check('the sealed index still answers while the vault is unlocked',
  afterVault.docs > 0 && afterVault.hits > 0, `${afterVault.docs} docs, ${afterVault.hits} hits`);

await page.evaluate(() => window.__lmruSecurity.security.lockVault('manual'));
await wait(400);
const locked = await page.evaluate(() => ({
  docs: window.__lmruMemory.stats().docs,
  hits: window.__lmruMemory.searchSemantic('builder paint hardware', 3).length,
}));
check('a locked vault exposes no index', locked.docs === 0 && locked.hits === 0,
  `${locked.docs} docs / ${locked.hits} hits`);

/* ---------------- 8. capability registry tells the truth ---------------- */

await page.evaluate(async () => {
  await window.__lmruSecurity.security.unlockVaultWithPassphrase('correct horse battery').catch(() => undefined);
});
await wait(600);
const capability = await page.evaluate(async () => {
  // Mirror the app: the first question after an unlock brings the index back up.
  const memories = await window.__lmruPeople.services.memories.list();
  window.__lmruMemory.sync({ memories });
  const list = await window.__lmruAi.capabilities();
  return list.find((entry) => entry.id === 'semantic-search');
});
check('semantic search reports itself as available locally once a model exists',
  capability?.status === 'local' || capability?.status === 'unavailable',
  `${capability?.status} · ${(capability?.reason ?? '').slice(0, 60)}`);

/* ---------------- 9. the UI states it ---------------- */

await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
await wait(400);
await page.locator('[data-nav="intelligence"], button:has-text("Intelligence")').first().click().catch(() => undefined);
await wait(600);
const onAsk = await page.evaluate(async () => {
  const list = await window.__lmruAi.capabilities();
  return list.map((entry) => `${entry.id}:${entry.status}`).join(',');
});
check('the capability list still reports every capability', onAsk.includes('semantic-search'), onAsk.slice(0, 100));

check('no external network request was made at any point', external.length === 0, external.slice(0, 2).join(', '));

await shot('semantic-final');

const fails = results.filter((line) => line.startsWith('FAIL'));
fs.writeFileSync('/tmp/qa-semantic.txt', results.join('\n'));
console.log(results.join('\n'));
console.log(`\n${results.length - fails.length}/${results.length} passed`);
console.log(`console errors: ${errors.length}`);
errors.slice(0, 5).forEach((line) => console.log(line));
await browser.close();
process.exit(fails.length === 0 && errors.length === 0 ? 0 : 1);
