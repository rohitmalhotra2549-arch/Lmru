/**
 * qa-clean-data.mjs — P29, demo-data removal and real-data preservation.
 *
 * What this suite is for: the difference between "we deleted the seed file" and
 * "this phone has no sample records in it". It therefore works on the store
 * itself, not on the components:
 *
 *   1. a fresh install has nothing in it, and no screen offers to fill it;
 *   2. a legacy demo row (the exact shape the deleted loader wrote) is deleted by
 *      the boot cleanup, while a genuine row written beside it survives;
 *   3. a row whose provenance cannot be established is preserved and reported;
 *   4. the purge is idempotent, and its counts are written down;
 *   5. the empty states of every tab are truthful, and survive a restart;
 *   6. the QA sandbox (`?qa=1`) writes to `lmru.qa.*` and never to `lmru.local.*`;
 *   7. a vault still seals, still locks, and still keeps genuine records.
 *
 * Run against the dev server on 5173:  node qa-clean-data.mjs
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/clean-data';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:5173';
const URL = `${BASE}/?qa=1`;

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();

const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  fs.writeFileSync('/tmp/qa-clean-data.txt', results.join('\n'));
};
const wait = (ms = 400) => page.waitForTimeout(ms);
const shot = async (name) => page.screenshot({ path: `${OUT}/${name}.png`, fullPage: false });

const store = () =>
  page.evaluate(() => ({
    memories: JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]'),
    reminders: JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]'),
    tasks: JSON.parse(localStorage.getItem('lmru.qa.tasks') || '[]'),
    notifications: JSON.parse(localStorage.getItem('lmru.qa.notifications') || '[]'),
  }));

const prodKeys = () =>
  page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('lmru.local.')));
const qaKeys = () =>
  page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('lmru.qa.')));

/* ---------------- bootstrap ---------------- */

await page.goto(URL, { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await wait(500);
const createBtn = page.getByRole('button', { name: 'Create an account' });
if (await createBtn.count()) {
  await createBtn.click();
  await page.fill('#name', 'QA Clean Data');
  await page.fill('#email', 'qa.clean@example.com');
  await page.fill('#password', 'secret1');
  await page.getByRole('button', { name: 'Create account' }).click();
  await wait(900);
}

/* ---------------- 1. the sandbox is the sandbox ---------------- */

check('the QA page runs in the isolated namespace',
  (await page.evaluate(() => window.__lmruHygiene?.qaMode)) === true);
check('the QA namespace is used for records',
  (await page.evaluate(() => window.__lmruHygiene?.storagePrefix())) === 'lmru.qa.');

/* ---------------- 2. a fresh install is empty ---------------- */

const fresh = await store();
check('memories: a fresh install stores nothing', fresh.memories.length === 0, `${fresh.memories.length}`);
check('reminders: a fresh install stores nothing', fresh.reminders.length === 0, `${fresh.reminders.length}`);
check('tasks: a fresh install stores nothing', fresh.tasks.length === 0, `${fresh.tasks.length}`);
check('notifications: a fresh install stores nothing', fresh.notifications.length === 0, `${fresh.notifications.length}`);

const inventory = await page.evaluate(() => window.__lmruHygiene.inventory());
check('the provenance inventory reports zero demo rows',
  inventory.demoTotal === 0, `${inventory.demoTotal}`);
check('the inventory reports zero ambiguous rows', inventory.ambiguous.length === 0);

/* ---------------- 3. no loader anywhere in the UI ---------------- */

const demoServiceGone = await page.evaluate(() => typeof window.__lmruPeople?.services?.demo === 'undefined');
check('the demo-data service no longer exists in the app', demoServiceGone);

const seedModuleGone = await page.evaluate(async () => {
  // Vite answers unknown paths with index.html, so a 200 does not mean the
  // module exists — the check is that no JavaScript module comes back.
  const res = await fetch('/src/services/local/seed.ts').catch(() => null);
  if (!res) return 'no-response';
  const body = await res.text();
  return body.trimStart().startsWith('<') ? 'gone' : 'present';
});
check('the seed module is gone from the source tree', seedModuleGone === 'gone', seedModuleGone);

await page.locator('.bottom-nav .nav-item', { hasText: 'Home' }).click();
await wait(400);
check('Home offers no sample-data button',
  (await page.getByRole('button', { name: /DEMO|sample data/i }).count()) === 0);
await page.locator('.bottom-nav .nav-item', { hasText: 'Memories' }).click();
await wait(400);
check('Memories offers no sample-data button',
  (await page.getByRole('button', { name: /DEMO|sample data/i }).count()) === 0);
await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
await wait(300);
await page.locator('.list-item', { hasText: 'Settings' }).click();
await wait(500);
check('Settings offers no DEMO load button',
  (await page.getByRole('button', { name: /DEMO data/i }).count()) === 0);
check('Settings states that no sample library exists',
  /no sample library/i.test(await page.locator('.screen-body').innerText()));
await shot('01-settings-no-sample-data');
await page.getByRole('button', { name: 'Back' }).first().click();
await wait(300);

/* ---------------- 4. truthful empty states on every tab ---------------- */

await page.locator('.bottom-nav .nav-item', { hasText: 'Home' }).click();
await wait(500);
const homeText = await page.locator('.screen-body').innerText();
check('Home says nothing is pre-filled', /nothing is pre-filled/i.test(homeText));

await page.locator('.bottom-nav .nav-item', { hasText: 'Memories' }).click();
await wait(500);
check('Memories empty state is truthful',
  /library is empty/i.test(await page.locator('.screen-body').innerText()));
const libCount = await page.locator('.lib-count').first().innerText().catch(() => '');
check('Memories shows no invented count', /0 memories|No memories/i.test(libCount) || libCount === '', libCount);
await shot('02-memories-empty');

await page.locator('.bottom-nav .nav-item', { hasText: 'Ask AI' }).click();
await wait(500);
check('Ask AI empty state is truthful',
  /library is empty/i.test(await page.locator('.ask-screen').innerText()));
await shot('03-ask-empty');

await page.locator('.bottom-nav .nav-item', { hasText: 'Timeline' }).click();
await wait(500);
check('Timeline empty state is truthful',
  /story starts here|no events/i.test(await page.locator('.screen-body').innerText()));
await shot('04-timeline-empty');

await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
await wait(300);
await page.locator('.list-item', { hasText: 'Settings' }).click();
await wait(400);
await page.getByRole('button', { name: 'Back' }).first().click();
await wait(300);
await page.evaluate(() => window.__lmruPeople.services.reminders.list());
await page.locator('.bottom-nav .nav-item', { hasText: 'Home' }).click();
await wait(300);
await page.locator('.qa-tile', { hasText: 'Reminders' }).click();
await wait(500);
check('Reminders empty state is truthful',
  /Nothing to remind you yet/i.test(await page.locator('.screen-body').innerText()));
await shot('05-reminders-empty');

/* ---------------- 5. a legacy demo row is deleted, a genuine one is kept ---------------- */

const baseline = await page.evaluate(() => ({
  memories: JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]').length,
  reminders: JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]').length,
}));
await page.evaluate(() => {
  const now = new Date().toISOString();
  const rows = JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]');
  rows.push(
    { id: 'demo_mem_1', title: 'Mom’s birthday dinner', content: 'Book a table for 8.', type: 'event',
      category: 'dates', tags: ['family'], isImportant: true, isPinned: true, isFavorite: true,
      isDemo: true, createdAt: now, updatedAt: now },
    { id: 'user_mem_keep', title: 'My own note about the plumber', content: 'Paid cash, ₹1,200.',
      type: 'note', category: 'notes', tags: [], isImportant: false, isPinned: false, isFavorite: false,
      isDemo: false, createdAt: now, updatedAt: now },
    { id: 'ambiguous_mem_1', title: 'A record with a broken demo flag', content: 'Kept on purpose.',
      type: 'note', category: 'notes', tags: [], isImportant: false, isPinned: false, isFavorite: false,
      isDemo: 'yes', createdAt: now, updatedAt: now },
  );
  localStorage.setItem('lmru.qa.memories', JSON.stringify(rows));
  const reminders = JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]');
  reminders.push(
    { id: 'demo_rem_1', title: 'Car insurance renewal', dueAt: now, category: 'other', frequency: 'once',
      isImportant: false, isCompleted: false, isDemo: true, createdAt: now, updatedAt: now },
  );
  localStorage.setItem('lmru.qa.reminders', JSON.stringify(reminders));
});

const beforeBoot = await page.evaluate(() => {
  const memories = JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]');
  const reminders = JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]');
  return {
    memories: memories.length,
    reminders: reminders.length,
    ids: memories.map((m) => m.id),
  };
});
check('the legacy rows were written for the test',
  beforeBoot.memories === baseline.memories + 3 && beforeBoot.reminders === baseline.reminders + 1,
  `${beforeBoot.memories}/${beforeBoot.reminders} (was ${baseline.memories}/${baseline.reminders}) ids=${beforeBoot.ids.join(',')}`);

const dryRun = await page.evaluate(() => window.__lmruHygiene.purge({ dryRun: true }));
check('a dry run reports exactly the demo rows without deleting them',
  dryRun.removedTotal === 2 && dryRun.wrote === false, `${dryRun.removedTotal} [${JSON.stringify(dryRun.removed)}]`);
const stillThere = await page.evaluate(() =>
  JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]').length);
check('the dry run changed nothing in storage', stillThere === beforeBoot.memories, `${stillThere}`);

await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor();
await wait(900);

const afterBoot = await store();
const ids = afterBoot.memories.map((m) => m.id);
check('boot deleted the demo memory', !ids.includes('demo_mem_1'), ids.join(','));
check('boot deleted the demo reminder', !afterBoot.reminders.some((r) => r.id === 'demo_rem_1'));
check('boot kept the record the user wrote', ids.includes('user_mem_keep'));
check('boot kept the record it could not classify', ids.includes('ambiguous_mem_1'));
check('no demo-flagged row survives anywhere',
  afterBoot.memories.every((m) => m.isDemo !== true) && afterBoot.reminders.every((r) => r.isDemo !== true));

const cleanup = await page.evaluate(() => window.__lmruHygiene.last());
check('the cleanup wrote its own record', typeof cleanup.lastPurgeAt === 'string');
check('the cleanup records a run that removed 2 rows',
  cleanup.runs.some((run) => run.removedTotal === 2),
  JSON.stringify(cleanup.runs.map((run) => run.removedTotal)));
check('the cleanup total is cumulative, not overwritten by a later empty run',
  cleanup.removedTotal >= 2, `${cleanup.removedTotal}`);
check('the cleanup reports the preserved ambiguous row', cleanup.preservedAmbiguous === 1,
  `${cleanup.preservedAmbiguous}`);

const second = await page.evaluate(() => window.__lmruHygiene.purge());
check('a second purge removes nothing (idempotent)', second.removedTotal === 0, `${second.removedTotal}`);

const inventoryAfter = await page.evaluate(() => window.__lmruHygiene.inventory());
check('the inventory now reports one ambiguous row for manual review',
  inventoryAfter.ambiguous.length === 1 && inventoryAfter.ambiguous[0].id === 'ambiguous_mem_1',
  JSON.stringify(inventoryAfter.ambiguous.map((a) => a.id)));
check('the inventory counts the genuine row as user data and the unreadable one as ambiguous',
  inventoryAfter.stores.find((s) => s.key === 'memories')?.user === 1 &&
    inventoryAfter.stores.find((s) => s.key === 'memories')?.unknown === 1,
  JSON.stringify(inventoryAfter.stores.find((s) => s.key === 'memories')));

/* ---------------- 6. the user's own record is visible and survives ---------------- */

await page.locator('.bottom-nav .nav-item', { hasText: 'Memories' }).click();
await wait(600);
const libText = await page.locator('.screen-body').innerText();
check('the genuine memory is rendered in the library', /plumber/i.test(libText));
check('the deleted demo memory is not rendered anywhere', !/Mom’s birthday dinner|birthday dinner/i.test(libText));

const libCountAfter = await page.locator('.lib-count').first().innerText().catch(() => '');
check('the count reflects the two stored rows', /2/.test(libCountAfter), libCountAfter);
await shot('06-library-after-cleanup');

await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor();
await wait(800);
await page.locator('.bottom-nav .nav-item', { hasText: 'Memories' }).click();
await wait(500);
const afterRestart = await store();
check('the genuine memory survives a restart', afterRestart.memories.some((m) => m.id === 'user_mem_keep'));
check('the demo memory stays gone after a restart',
  !afterRestart.memories.some((m) => m.id === 'demo_mem_1'));
check('the ambiguous row is still preserved after a restart',
  afterRestart.memories.some((m) => m.id === 'ambiguous_mem_1'));

/* ---------------- 7. Ask AI cannot reach a deleted demo record ---------------- */

await page.locator('.bottom-nav .nav-item', { hasText: 'Ask AI' }).click();
await wait(500);
await page.locator('.composer-input').fill('When is my mom’s birthday dinner?');
await page.locator('.composer-send').click();
await wait(1600);
const answer = await page.locator('.ai-answer .msg-text').last().innerText();
check('Ask AI does not answer from the deleted demo record',
  !/birthday dinner/i.test(answer) || /could not find|no memories|nothing/i.test(answer),
  answer.replace(/\n/g, ' ').slice(0, 90));
await shot('07-ask-after-cleanup');

/* ---------------- 8. the sandbox never touches production keys ---------------- */

const leaked = await prodKeys();
check('the QA run wrote nothing into the production namespace',
  leaked.filter((k) => !k.endsWith('onboarding.done')).length === 0, leaked.join(','));
const qa = await qaKeys();
check('the QA run wrote its records into the QA namespace',
  qa.some((k) => k.endsWith('memories')), qa.slice(0, 4).join(','));

/* a page opened WITHOUT ?qa=1 must resolve to production keys */
const prodPage = await ctx.newPage();
await prodPage.goto(`${BASE}/`, { waitUntil: 'networkidle' });
await wait(600);
const prodMode = await prodPage.evaluate(() => ({
  qa: window.__lmruHygiene?.qaMode ?? null,
  prefix: window.__lmruHygiene?.storagePrefix() ?? null,
}));
check('a normally-opened page is NOT in QA mode', prodMode.qa === false, String(prodMode.qa));
check('a normally-opened page uses the production namespace',
  prodMode.prefix === 'lmru.local.', String(prodMode.prefix));
const prodTouch = await prodPage.evaluate(() => {
  const rows = JSON.parse(localStorage.getItem('lmru.local.memories') || '[]');
  return rows.length;
});
check('the production namespace is still empty after all of the above', prodTouch === 0, `${prodTouch}`);
await prodPage.close();
await shot('08-isolation');

/* ---------------- 9. the vault still seals and still keeps real records ---------------- */

const vault = await page.evaluate(async () => {
  const { security, storage } = window.__lmruSecurity;
  await security.createVaultWithPassphrase('qa-clean-passphrase');
  storage.write('memories', JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]'));
  await storage.flushStorage();
  // Sealing happens on migration/write, not on vault creation alone.
  await security.migrateToEncrypted({ batchSize: 10 });
  await storage.flushStorage();
  await new Promise((r) => setTimeout(r, 400));
  const raw = localStorage.getItem('lmru.qa.memories') || '';
  return { sealed: raw.startsWith('lmru.v2.'), length: raw.length };
});
check('records are sealed once a vault exists', vault.sealed, `${vault.length} bytes`);

await page.reload({ waitUntil: 'networkidle' });
await wait(700);
const locked = await page.evaluate(() => Boolean(document.querySelector('[data-testid="lock-passphrase"]')));
check('the app comes back locked after a restart', locked);
if (locked) {
  await page.fill('[data-testid="lock-passphrase"]', 'qa-clean-passphrase');
  await page.click('[data-testid="lock-unlock"]');
  await wait(1200);
}
// The store is sealed now, so it is read through the app, not through JSON.
const afterUnlock = await page.evaluate(() => ({
  memories: window.__lmruSecurity.storage.read('memories', []),
}));
check('unlocking restores the genuine memory', afterUnlock.memories.some((m) => m.id === 'user_mem_keep'));
check('unlocking does not resurrect the demo record',
  !afterUnlock.memories.some((m) => m.id === 'demo_mem_1'));
await shot('09-vault-intact');

/* ---------------- 10. hygiene ---------------- */

check('no console or page errors during the run', errors.length === 0, errors.slice(0, 2).join(' , '));

await browser.close();
const pass = results.filter((r) => r.startsWith('PASS')).length;
const fail = results.filter((r) => r.startsWith('FAIL')).length;
console.log(results.join('\n'));
console.log(`\nCHECKS: ${results.length}  PASS: ${pass}  FAILS: ${fail}`);
console.log(`screenshots: ${OUT}`);
process.exit(fail === 0 ? 0 : 1);
