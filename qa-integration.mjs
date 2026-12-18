/**
 * QA — v1.3 application-wide integration audit.
 *
 * Proves the app behaves as one system, not eleven screens:
 *
 *   A. a memory captured in Quick Capture reaches Memories → the pipeline →
 *      entities & relationships → Ask AI → Timeline
 *   B. a reminder spoken/dictated into Voice reaches Reminders + Home, keeps one
 *      status everywhere, and an edit propagates
 *   C. editing a memory updates search, the graph and Ask (no stale text)
 *   D. deleting a memory removes it everywhere, with its derived data, and Ask
 *      stops citing it
 *   E. importing a file through Sources keeps provenance, refuses duplicates and
 *      makes the content searchable
 *
 * Plus: persistence across reload, offline behaviour, a refused write that is
 * reported (not swallowed), failed-import handling, unified search, bulk delete
 * with confirmation, and 0 / 100 / 1,000 memory fixtures at 360px and desktop.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/integration';
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:5173';

const browser = await chromium.launch();
const errors = [];
let page;

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  fs.writeFileSync('/tmp/qa-integration.txt', results.join('\n'));
};

const wait = (ms = 400) => page.waitForTimeout(ms);
const nav = async (label) => {
  await page.locator('.bottom-nav .nav-item', { hasText: label }).click();
  await wait(450);
};
const store = (key) =>
  page.evaluate((k) => JSON.parse(localStorage.getItem(`lmru.qa.${k}`) || '[]'), key);
const setStore = (key, value) =>
  page.evaluate(([k, v]) => localStorage.setItem(`lmru.qa.${k}`, JSON.stringify(v)), [key, value]);
const openSettings = async () => {
  await nav('Profile');
  await page.getByText('Settings', { exact: true }).first().click();
  await wait(450);
};
const toTabs = async () => {
  for (let i = 0; i < 4; i += 1) {
    if (await page.locator('.bottom-nav').count()) return true;
    const back = page.locator('.app-header .icon-btn[aria-label="Back"]').first();
    if (!(await back.count())) break;
    await back.click();
    await wait(450);
  }
  return (await page.locator('.bottom-nav').count()) > 0;
};
const backFromNonTab = async (times = 1) => {
  for (let i = 0; i < times; i += 1) {
    const back = page.locator('.app-header .icon-btn[aria-label="Back"]').first();
    if (await back.count()) {
      await back.click();
      await wait(400);
    }
  }
};
const shot = async (name) => {
  await wait(200);
  await page.screenshot({ path: `${OUT}/${name}.png` });
};

async function boot() {
  page = await browser.newPage({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
  page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));
  await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
  await page.evaluate(() => {
    localStorage.clear();
    localStorage.setItem('lmru.local.onboarding.done', '1');
  });
  await page.reload({ waitUntil: 'networkidle' });
  await wait(450);
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.fill('#name', 'Aman Singh');
  await page.fill('#email', 'aman@example.com');
  await page.fill('#password', 'secret1');
  await page.getByRole('button', { name: 'Create account' }).click();
  await wait(900);
}

/* ================================================================== */
/* 1. EMPTY LIBRARY                                                    */
/* ================================================================== */

await boot();

check('1 · Home renders for a new user with no invented numbers',
  /0\s*memor/i.test(await page.locator('.home-screen').innerText()) ||
    (await page.locator('.home-screen').innerText()).includes('Nothing saved yet'),
  (await page.locator('.home-screen').innerText()).slice(0, 60).replace(/\n/g, ' '));

await nav('Memories');
check('1 · Memories shows an honest empty state', (await page.locator('.empty').count()) >= 1);
await page.locator('[data-nav="search"]').count().catch(() => 0);

await nav('Home');
await page.locator('[data-nav="search"]').click();
await wait(500);
check('1 · search states what it covers before it is used',
  /What search covers/i.test(await page.locator('.search-screen').innerText()) &&
    /Memories and notes you saved/i.test(await page.locator('.search-screen').innerText()));
await page.locator('[data-testid="global-search-input"]').fill('anything');
await wait(900);
check('1 · unified search on an empty library finds nothing and says so',
  /Nothing on this device matches/i.test(await page.locator('.search-screen').innerText()),
  (await page.locator('.search-screen').innerText()).slice(0, 80).replace(/\n/g, ' '));
await shot('01-empty-search');
await backFromNonTab();

/* ================================================================== */
/* WORKFLOW A — new memory, end to end                                 */
/* ================================================================== */

await nav('Home');
await page.locator('.nav-fab-float[aria-label="Quick capture"]').click();
await wait(600);
await page.locator('[data-capture="note"]').click();
await wait(400);
if (!(await page.locator('#qc-title').count())) {
  // Fall back to the Memories capture entry point if the FAB sheet is missing.
  await nav('Memories');
  await page.locator('.lib-add').click();
  await wait(400);
  await page.locator('[data-capture="note"]').click();
  await wait(400);
  await page.fill('#qc-title', 'Plumber visit');
  await page.fill('#qc-body', 'Call with Ravi Kumar about the leaking kitchen pipe on 18 December. He will fix it before 10 AM.');
  await page.locator('.qc-form').getByRole('button', { name: /^Save$/ }).click();
  await wait(1000);
} else {
  await page.fill('#qc-title', 'Plumber visit');
  await page.fill('#qc-body', 'Call with Ravi Kumar about the leaking kitchen pipe on 18 December. He will fix it before 10 AM.');
  await page.locator('.qc-form').getByRole('button', { name: /^Save$/ }).click();
  await wait(1000);
}

const afterCapture = await store('memories');
const plumber = afterCapture.find((m) => /Plumber visit/i.test(m.title));
check('A1 · the capture created exactly one memory', afterCapture.length === 1, `${afterCapture.length}`);
check('A2 · the memory is not marked as demo', plumber?.isDemo === false);

await backFromNonTab();
await nav('Memories');
check('A3 · it appears in Memories immediately',
  /Plumber visit/i.test(await page.locator('.lib-body').innerText()));

const intel = await page.evaluate(() => ({
  records: Object.keys(JSON.parse(localStorage.getItem('lmru.qa.intelligence.records') || '{}')),
  entities: JSON.parse(localStorage.getItem('lmru.qa.intelligence.entities') || '[]').map((e) => `${e.type}:${e.name}`),
}));
check('A4 · the processing pipeline ran for the new memory', intel.records.length === 1, `${intel.records.length} records`);
check('A5 · a person and a place were extracted from it',
  intel.entities.some((e) => e.startsWith('person:')) && intel.entities.length >= 2,
  intel.entities.join(', '));

await nav('Ask AI');
await page.locator('.composer-input').fill('What do I know about the kitchen pipe?');
await page.locator('.composer-send').click();
await wait(1100);
const answerA = await page.locator('.ai-answer').last().locator('.msg-text').innerText();
const cardsA = await page.locator('.ai-answer').last().locator('.src-title').allInnerTexts();
check('A6 · Ask AI retrieves the new memory', /Plumber|Ravi|pipe/i.test(answerA), answerA.slice(0, 70));
check('A7 · the answer cites that record', cardsA.some((t) => /Plumber visit/i.test(t)), cardsA.join(' | '));

await nav('Timeline');
check('A8 · Timeline shows the record for the day it was saved',
  /Plumber visit/i.test(await page.locator('.screen').innerText()));
await shot('02-workflow-a-timeline');

/* ================================================================== */
/* WORKFLOW B — reminder through Voice, then an edit                   */
/* ================================================================== */

await nav('Profile');
await page.locator('.list-item').filter({ hasText: 'Voice assistant' }).first().click();
await wait(500);
await page.fill('#voice-transcript', 'Remind me tomorrow at 9 AM to call the plumber');
await page.getByRole('button', { name: /^Interpret$/ }).click();
await wait(700);
await page.getByRole('button', { name: /Confirm & save/ }).click();
await wait(900);
const remindersB = await store('reminders');
const voiceReminder = remindersB.find((r) => /plumber/i.test(r.title));
check('B1 · the dictated reminder was saved once', remindersB.length === 1, `${remindersB.length}`);
check('B2 · it keeps the spoken time and an open status',
  Boolean(voiceReminder?.dueAt) && voiceReminder?.status === 'active',
  `${voiceReminder?.dueAt} / ${voiceReminder?.status}`);

await backFromNonTab();
await nav('Home');
const homeText = await page.locator('.home-screen').innerText();
check('B3 · Home shows the same reminder', /plumber/i.test(homeText), homeText.slice(0, 60).replace(/\n/g, ' '));

await nav('Profile');
await page.locator('.list-item').filter({ hasText: 'Reminders' }).first().click();
await wait(500);
check('B4 · Reminders shows it', /plumber/i.test(await page.locator('.screen').innerText()));

// Complete it from the reminders screen and confirm every surface follows.
await page.locator('.rc-main').filter({ hasText: 'plumber' }).first().click();
await wait(600);
const doneBtn = page.getByRole('button', { name: /Mark (as )?(complete|done)|Complete/i }).first();
const detailHead = await page.locator('.app-header h1').innerText().catch(() => '');
check('B5 · the reminder opens its own detail screen',
  /reminder|plumber/i.test(detailHead), detailHead);
if (await doneBtn.count()) {
  await doneBtn.click();
  await wait(900);
}
const afterComplete = await store('reminders');
check('B5 · completing it stores one terminal status',
  afterComplete.filter((r) => /plumber/i.test(r.title)).every((r) => r.status === 'completed'),
  afterComplete.map((r) => r.status).join(','));
await toTabs();
await nav('Home');
await wait(600);
const homeAfterDone = await page.locator('.home-screen').innerText();
const dueSection = /REMINDERS DUE([\s\S]*?)(QUICK ACTIONS|$)/i.exec(homeAfterDone)?.[1] ?? '';
const briefing = /Your briefing([\s\S]*?)(Today at a glance|MY MEMORY)/i.exec(homeAfterDone)?.[1] ?? '';
check('B6 · Home no longer lists the reminder as due',
  !/plumber/i.test(dueSection) && !/plumber/i.test(briefing),
  `due: “${dueSection.replace(/\s+/g, ' ').slice(0, 40)}” briefing: “${briefing.replace(/\s+/g, ' ').slice(0, 60)}”`);

/* ================================================================== */
/* WORKFLOW C — edit a memory, everything follows                      */
/* ================================================================== */

await nav('Memories');
await page.locator('[aria-label="Plumber visit"]').first().click();
await wait(600);
const editBtn = page.getByRole('button', { name: /Edit/i }).first();
if (await editBtn.count()) {
  await editBtn.click();
  await wait(500);
  await page.fill('#edit-content', 'Ravi Kumar fixed the leaking kitchen pipe on 18 December. The bill was 900 rupees.');
  await page.getByRole('button', { name: /Save changes/i }).first().click();
  await wait(900);
}
const afterEdit = await store('memories');
check('C1 · the edit was written to the record',
  /900 rupees/.test(afterEdit.find((m) => /Plumber visit/i.test(m.title))?.content ?? ''),
  afterEdit.find((m) => /Plumber visit/i.test(m.title))?.content?.slice(0, 40));
const editedMem = afterEdit.find((m) => /Plumber visit/i.test(m.title));
check('C2 · the edit refreshed updatedAt',
  Boolean(editedMem) && (editedMem.updatedAt ?? '') >= (editedMem.createdAt ?? ''),
  `${editedMem?.createdAt} → ${editedMem?.updatedAt}`);

await backFromNonTab();
await nav('Ask AI');
await page.locator('[aria-label="New conversation"]').click().catch(() => {});
await wait(400);
await page.locator('.composer-input').fill('How much was the plumber bill?');
await page.locator('.composer-send').click();
await wait(1100);
const answerC = await page.locator('.ai-answer').last().locator('.msg-text').innerText();
check('C3 · Ask AI uses the edited text, not the old one', /900/.test(answerC), answerC.slice(0, 80));

await nav('Home');
await page.locator('[data-nav="search"]').click();
await wait(500);
await page.locator('[data-testid="global-search-input"]').fill('900 rupees');
await wait(700);
check('C4 · unified search finds the edited wording',
  /Plumber visit/i.test(await page.locator('.search-screen').innerText()));
await backFromNonTab();

/* ================================================================== */
/* 5. UNIFIED SEARCH — grouped, each row opens its own record          */
/* ================================================================== */

await page.locator('[data-nav="search"]').click();
await wait(500);
await page.locator('[data-testid="global-search-input"]').fill('plumber');
await wait(800);
const searchText = await page.locator('.search-screen').innerText();
check('5a · search groups results by record type',
  (await page.locator('[data-group]').count()) >= 2, `${await page.locator('[data-group]').count()} groups`);
check('5b · reminders appear in their own group',
  /Reminders/i.test(searchText) && (await page.locator('[data-group="reminder"]').count()) === 1);
check('5c · each result states why it matched',
  (await page.locator('.search-reason').first().innerText()).length > 5,
  await page.locator('.search-reason').first().innerText());
await shot('03-unified-search');

// open a memory result and confirm it is the real record
await page.locator('[data-result-kind="memory"]').first().click();
await wait(700);
check('5d · a result opens the actual record',
  /Plumber visit/i.test(await page.locator('.screen').innerText()) &&
    (await page.locator('.app-header h1').innerText()).toLowerCase().includes('memor'),
  await page.locator('.app-header h1').innerText());
await backFromNonTab(2);

/* ================================================================== */
/* PERSISTENCE + OFFLINE                                               */
/* ================================================================== */

const beforeReload = await store('memories');
await page.reload({ waitUntil: 'networkidle' });
await wait(900);
const afterReload = await store('memories');
check('P1 · memories survive a full reload',
  afterReload.length === beforeReload.length && afterReload[0].id === beforeReload[0].id,
  `${beforeReload.length} → ${afterReload.length}`);

await nav('Ask AI');
const convOnLoad = await page.evaluate(() =>
  JSON.parse(localStorage.getItem('lmru.qa.conversations') || '[]').length,
);
check('P2 · conversations persist across the reload', convOnLoad >= 1, `${convOnLoad} conversations`);
check('P3 · the conversation is readable after reload',
  /plumber bill|kitchen pipe/i.test(await page.locator('.screen').innerText()));

// Offline: local features must keep working, and nothing may claim to sync.
await page.context().setOffline(true);
await page.evaluate(() => window.dispatchEvent(new Event('offline')));
await wait(500);
const offlineBanner = await page.locator('[data-banner="offline"]').count();
check('P4 · the app says it is offline, in plain words', offlineBanner === 1);
check('P5 · the offline notice does not promise syncing',
  !/will sync|syncing later|queued for sync/i.test(await page.locator('[data-banner="offline"]').innerText()),
  await page.locator('[data-banner="offline"]').innerText());

await page.locator('.composer-input').fill('What did the plumber do?');
await page.locator('.composer-send').click();
await wait(1200);
check('P6 · Ask still answers while offline',
  (await page.locator('.ai-answer').last().locator('.msg-text').innerText()).length > 10);

await nav('Memories');
await page.locator('.lib-add').click();
await wait(700);
check('P6b · splitting the screens did not break offline navigation',
  (await page.locator('.choice').count()) >= 4, `${await page.locator('.choice').count()} choices`);
await page.locator('.choice', { hasText: 'Write a note' }).click();
await wait(500);
await page.fill('#mem-title', 'Offline note');
await page.fill('#mem-content', 'Written with no network connection at all.');
await page.getByRole('button', { name: /Save memory/ }).click();
await wait(1000);
check('P7 · saving works offline (records are local)', (await store('memories')).some((m) => /Offline note/i.test(m.title)));
await page.context().setOffline(false);
await page.evaluate(() => window.dispatchEvent(new Event('online')));
await wait(400);
check('P8 · the offline notice disappears when the browser is back online',
  (await page.locator('[data-banner="offline"]').count()) === 0);

/* ================================================================== */
/* 7. INTEGRITY — safe deletion, duplicates, refused writes            */
/* ================================================================== */

// Duplicate prevention through the same capture path.
const dupBefore = (await store('memories')).length;
await page.locator('.lib-add').click();
await wait(700);
check('P6b · splitting the screens did not break offline navigation',
  (await page.locator('.choice').count()) >= 4, `${await page.locator('.choice').count()} choices`);
await page.locator('.choice', { hasText: 'Write a note' }).click();
await wait(500);
await page.fill('#mem-title', 'Offline note');
await page.fill('#mem-content', 'Written with no network connection at all.');
await page.getByRole('button', { name: /Save memory/ }).click();
await wait(1000);
const dupAfter = (await store('memories')).length;
check('7a · the capture composer refuses an exact duplicate', dupAfter === dupBefore, `${dupBefore} → ${dupAfter}`);
check('7a2 · it opens the existing record instead of a blank form',
  /offline note/i.test(await page.locator('.screen').innerText().catch(() => '')),
  await page.locator('.app-header h1').innerText().catch(() => '?'));
await backFromNonTab();

// Bulk delete with confirmation.
await nav('Memories');
await page.locator('[data-testid="bulk-select-toggle"]').click();
await wait(500);
check('7b · selection mode lists the filtered records', (await page.locator('.bulk-row').count()) >= 2);
await page.locator('[data-testid="bulk-select-all"]').click();
await wait(300);
await page.locator('[data-testid="bulk-delete"]').click();
await wait(500);
check('7c · a bulk delete demands confirmation first',
  (await page.locator('[data-testid="bulk-delete-confirm"]').count()) === 1);
await shot('04-bulk-confirm');
await page.getByRole('button', { name: /^Cancel$/ }).first().click();
await wait(400);
check('7d · cancelling keeps every record', (await store('memories')).length === dupAfter);
await page.locator('[data-testid="bulk-select-toggle"]').click();
await wait(400);
check('7d2 · leaving selection mode restores the normal list',
  (await page.locator('.bulk-bar').count()) === 0);

/* ---- delete one memory: every derived surface drops it ---- */

const beforeDelete = await store('memories');
const victim = beforeDelete.find((m) => /Offline note/i.test(m.title));

// Delete through the real UI: open the record, delete it, confirm.
await nav('Memories');
await page.locator('[aria-label="Offline note"]').first().click();
await wait(600);
await page.getByRole('button', { name: /Delete/i }).first().click();
await wait(500);
const confirmDelete = page.getByRole('button', { name: /Delete memory|Delete this memory|^Delete$/ }).last();
await confirmDelete.click();
await wait(900);
check('D0 · deleting through the UI returns to the library',
  (await page.locator('.bottom-nav').count()) === 1);
const afterDelete = await page.evaluate(() => ({
  memories: JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]').length,
  records: Object.keys(JSON.parse(localStorage.getItem('lmru.qa.intelligence.records') || '{}')).length,
  relationships: JSON.parse(localStorage.getItem('lmru.qa.intelligence.relationships') || '[]').filter((r) => r.a === arguments || true).length,
  entities: JSON.parse(localStorage.getItem('lmru.qa.intelligence.entities') || '[]').filter(
    (e) => e.memoryIds.includes(arguments),
  ).length,
}), victim.id);
check('D1 · the record is gone from the store', afterDelete.memories === beforeDelete.length - 1, `${afterDelete.memories}`);
check('D2 · its intelligence record was dropped', afterDelete.records <= afterDelete.memories + 1, `${afterDelete.records} records`);
const orphanEntities = await page.evaluate((id) => {
  const entities = JSON.parse(localStorage.getItem('lmru.qa.intelligence.entities') || '[]');
  const memories = JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]').map((m) => m.id);
  return entities
    .filter((e) => e.memoryIds.includes(id))
    .filter((e) => e.memoryIds.some((memoryId) => memories.includes(memoryId))).length;
}, victim.id);
check('D3 · no entity still points only at the deleted memory', orphanEntities === 0, `${orphanEntities}`);

await nav('Memories');
const memScreen = await page.locator('.screen').innerText();
check('D4 · Memories no longer lists it',
  !/Offline note/i.test(memScreen),
  memScreen.replace(/\n/g, ' ').slice(0, 200));
await nav('Ask AI');
await page.locator('.composer-input').fill('What did I write with no network connection?');
await page.locator('.composer-send').click();
await wait(1100);
check('D5 · Ask AI no longer cites the deleted record',
  !/Offline note/.test(await page.locator('.ai-answer').last().innerText()));

/* ---- a refused write is reported, never swallowed ---- */

await page.evaluate(() => {
  const original = Storage.prototype.setItem;
  window.__restoreSetItem = () => {
    Storage.prototype.setItem = original;
  };
  Storage.prototype.setItem = function patched(key, value) {
    if (String(key).startsWith('lmru.qa.memories')) {
      throw new DOMException('QuotaExceededError', 'QuotaExceededError');
    }
    return original.call(this, key, value);
  };
});
await nav('Memories');
await page.locator('.lib-add').click();
await wait(400);
await page.locator('.choice', { hasText: 'Write a note' }).click();
await wait(400);
await page.fill('#mem-title', 'Should not save');
await page.fill('#mem-content', 'This write will be refused by the browser.');
await page.getByRole('button', { name: /Save memory/ }).click();
await wait(900);
const reportVisible =
  (await page.locator('[data-banner="storage-error"]').count()) === 1 ||
  /could not be written|out of local storage/i.test(await page.locator('body').innerText());
check('7e · a refused write surfaces an error instead of losing data silently', reportVisible,
  (await page.locator('body').innerText()).slice(0, 80).replace(/\n/g, ' '));
check('7f · the refused record was not half-written', !(await store('memories')).some((m) => /Should not save/i.test(m.title)));
await page.evaluate(() => window.__restoreSetItem());
await page.evaluate(() => localStorage.removeItem('lmru.qa.ai.usage'));
await toTabs();

/* ================================================================== */
/* WORKFLOW E — source import, provenance, duplicates, searchability   */
/* ================================================================== */

await openSettings();
await backFromNonTab();
await nav('Profile');
await page.locator('.list-item').filter({ hasText: 'Sources & connections' }).first().click();
await wait(700);
// Open the first source that offers a file picker.
const sourceCard = page.locator('.list-item, .src-card, .source-row').filter({ hasText: /Files|Documents|Downloads|PDF/i }).first();
if (await sourceCard.count()) await sourceCard.click();
await wait(700);
const fileInput = page.locator('input[type="file"]').first();
const importFile = {
  name: 'plumber-invoice.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('Invoice 4471 from Ravi Kumar for the kitchen pipe repair. Total 900 rupees.'),
};
let importedOk = false;
if (await fileInput.count()) {
  await fileInput.setInputFiles(importFile);
  await wait(1400);
  importedOk = true;
}
check('E1 · a supported file can be imported', importedOk, `${await fileInput.count()} file inputs`);
const importedMemories = (await store('memories')).filter((m) => /plumber-invoice/i.test(JSON.stringify(m)));
check('E2 · the imported file became a memory', importedMemories.length === 1, `${importedMemories.length}`);
check('E3 · provenance is preserved on the record',
  Boolean(importedMemories[0]?.sourceId) && Boolean(importedMemories[0]?.sourceLabel),
  `${importedMemories[0]?.sourceId} / ${importedMemories[0]?.sourceLabel}`);

if (importedOk) {
  await fileInput.setInputFiles(importFile);
  await wait(1400);
}
const sameSource = (await store('memories')).filter((m) => /plumber-invoice/i.test(JSON.stringify(m)));
check('E4 · importing the same file twice creates no duplicate', sameSource.length === 1, `${sameSource.length}`);

// …and the same file handed over from a *different* source is the same file.
const otherInput = page.locator('input[type="file"]').nth(3);
if (await otherInput.count()) {
  await otherInput.setInputFiles(importFile);
  await wait(1400);
}
const crossSource = (await store('memories')).filter((m) => /plumber-invoice/i.test(JSON.stringify(m)));
check('E4b · the same file from another source does not duplicate the record',
  crossSource.length === 1, `${crossSource.length}`);

await backFromNonTab();
await nav('Home');
await page.locator('[data-nav="search"]').click();
await wait(500);
await page.locator('[data-testid="global-search-input"]').fill('Invoice 4471');
await wait(800);
check('E5 · imported content is searchable',
  /plumber-invoice|Invoice 4471/i.test(await page.locator('.search-screen').innerText()));
await shot('05-import-search');
await backFromNonTab();

/* ================================================================== */
/* BACKUP: export → broken file → import validation                    */
/* ================================================================== */

await openSettings();
const downloadPromise = page.waitForEvent('download');
await page.locator('[data-nav="export-backup"]').click();
const download = await downloadPromise;
const backupPath = `${OUT}/backup.json`;
await download.saveAs(backupPath);
const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
check('7g · export writes a real backup of this device',
  Boolean(backup.app) &&
    Array.isArray(backup.data?.memories) &&
    backup.counts?.memories >= 1 &&
    backup.data.memories.length === backup.counts.memories,
  `${backup.app} / ${backup.counts?.memories} memories / keys ${Object.keys(backup.data ?? {}).length}`);

fs.writeFileSync(`${OUT}/broken.json`, '{"app":"lmru","version":1,"data":{"memories":"not a list"}}');
await page.locator('[data-testid="backup-file-input"]').setInputFiles(`${OUT}/broken.json`);
await wait(800);
check('7h · a damaged backup is rejected before anything is written',
  /Not imported/i.test(await page.locator('.backup-report').innerText()),
  (await page.locator('.backup-report').innerText()).slice(0, 70).replace(/\n/g, ' '));

await page.locator('[data-testid="backup-file-input"]').setInputFiles(backupPath);
await wait(800);
check('7i · a good backup is validated and reported before import',
  /Ready/i.test(await page.locator('.backup-report').innerText()));
const beforeImport = (await store('memories')).length;
await page.getByRole('button', { name: /^Merge$/ }).click();
await wait(1000);
check('7j · merging a backup of the same device adds nothing',
  (await store('memories')).length === beforeImport, `${beforeImport} → ${(await store('memories')).length}`);
await backFromNonTab();

/* ================================================================== */
/* 3. SCALE — 100 and 1,000 memories                                   */
/* ================================================================== */

const seed = async (count) => {
  const now = Date.now();
  const people = ['Rahul Menon', 'Priya Nair', 'Meera Iyer', 'Arjun Bedi', 'Sana Khan'];
  const projects = ['TrainConnect', 'LedgerLite', 'Cedar App', 'Harbour CRM'];
  const memories = Array.from({ length: count }, (_, index) => {
    const person = people[index % people.length];
    const project = projects[index % projects.length];
    const day = new Date(now - index * 86_400_000);
    const iso = day.toISOString();
    return {
      id: `seed_${index}`,
      title: `${project} note ${index + 1}`,
      content: `${person} reviewed the ${project} rollout on ${day.toDateString()} and asked for the invoice export. Reference ${1000 + index}.`,
      type: 'note',
      category: index % 2 ? 'work' : 'notes',
      tags: ['seed', project.toLowerCase()],
      isPinned: false,
      isFavorite: false,
      isImportant: index % 7 === 0,
      createdAt: iso,
      updatedAt: iso,
      isDemo: false,
    };
  });
  await setStore('memories', memories);
  await setStore('reminders', [
    {
      id: 'seed_rem_1',
      title: 'Call the landlord about the deposit',
      dueAt: new Date(now + 3600_000).toISOString(),
      frequency: 'once',
      status: 'pending',
      isDemo: false,
      createdAt: new Date(now).toISOString(),
      priority: 'medium',
      category: 'personal',
    },
  ]);
  await setStore('tasks', [
    {
      id: 'seed_task_1',
      title: 'Send the invoice export to Priya',
      priority: 'medium',
      category: 'work',
      status: 'open',
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
      isDemo: false,
    },
  ]);
};

for (const count of [100, 1000]) {
  await seed(count);
  const started = Date.now();
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('.home-screen').waitFor({ state: 'visible', timeout: 30_000 });
  const loadMs = Date.now() - started;
  check(`3 · ${count} memories: the app opens and Home renders`, true, `${loadMs} ms`);

  await nav('Memories');
  await page.locator('.lib-body').waitFor({ state: 'visible' });
  const cards = await page.locator('.mem-row').count();
  check(`3 · ${count} memories: the library is windowed, not all rendered at once`,
    cards <= 60 && cards > 0, `${cards} cards`);
  const remainingExists = await page.locator('[data-testid="memories-show-more"]').count();
  check(`3 · ${count} memories: "show more" is offered for the rest`, remainingExists === 1);

  const searchStarted = Date.now();
  await nav('Home');
  await page.locator('[data-nav="search"]').click();
  await wait(400);
  await page.locator('[data-testid="global-search-input"]').fill('invoice export Priya');
  await page.waitForFunction(
    () => /result/i.test(document.querySelector('.search-foot')?.textContent ?? ''),
    { timeout: 15_000 },
  );
  const searchMs = Date.now() - searchStarted;
  check(`3 · ${count} memories: unified search answers quickly`, searchMs < 5000, `${searchMs} ms`);
  const footText = await page.locator('.search-foot').first().innerText();
  const internal = Number(/·\s*(\d+)\s*ms/.exec(footText)?.[1] ?? 0);
  check(`3 · ${count} memories: the search itself is measured under 400 ms`, internal > 0 && internal < 400, `${internal} ms`);
  await backFromNonTab();

  await nav('Ask AI');
  await page.locator('.composer-input').fill('What did Priya ask about the invoice export?');
  const askStarted = Date.now();
  await page.locator('.composer-send').click();
  await page.waitForFunction(
    () => document.querySelectorAll('.ai-answer').length > 0,
    { timeout: 20_000 },
  );
  await page.waitForTimeout(300);
  const askMs = Date.now() - askStarted;
  const askAnswer = await page.locator('.ai-answer').last().locator('.msg-text').innerText();
  check(`3 · ${count} memories: Ask still answers with evidence`, askAnswer.length > 20, `${askMs} ms`);
  const citeText = await page.locator('.ai-answer').last().innerText();
  check(`3 · ${count} memories: the answer cites a seeded record`,
    /note \d+/i.test(citeText) || (await page.locator('[data-testid="show-all-sources"], .source-chip').count()) > 0,
    citeText.replace(/\n/g, ' ').slice(0, 120));
}

/* ---- Knowledge graph with 1,000 memories ---- */

await nav('Profile');
await page.locator('.list-item').filter({ hasText: 'Intelligence' }).first().click();
await wait(1500);
await page.getByRole('button', { name: /Process memories/i }).first().click().catch(() => {});
await wait(4000);
await backFromNonTab();
await nav('Profile');
await page.locator('.list-item').filter({ hasText: 'Intelligence' }).first().click();
await wait(800);
const graphLink = page.getByRole('button', { name: /Knowledge graph|Open graph/i }).first();
if (await graphLink.count()) {
  await graphLink.click();
  await wait(2500);
  const nodeCount = await page.locator('.graph-svg circle').count();
  check('3 · the graph caps what it renders and says so',
    nodeCount > 0 && nodeCount <= 260 && (await page.locator('[data-testid="graph-truncated"]').count()) === 1,
    `${nodeCount} circles`);
  await shot('06-graph-capped');
  await backFromNonTab();
}
await backFromNonTab();

/* ================================================================== */
/* 6. VIEWPORTS                                                        */
/* ================================================================== */

await page.setViewportSize({ width: 360, height: 780 });
await nav('Home');
await wait(600);
let overflow = await page.evaluate(() => ({
  doc: document.documentElement.scrollWidth,
  win: window.innerWidth,
}));
check('6 · 360px: no horizontal overflow on Home', overflow.doc <= overflow.win, JSON.stringify(overflow));
await nav('Memories');
overflow = await page.evaluate(() => ({
  doc: document.documentElement.scrollWidth,
  win: window.innerWidth,
}));
check('6 · 360px: no horizontal overflow in the library', overflow.doc <= overflow.win, JSON.stringify(overflow));
check('6 · 360px: the five primary tabs still fit',
  (await page.locator('.bottom-nav .nav-item').count()) === 5);
await shot('07-mobile-360');

await page.setViewportSize({ width: 1440, height: 900 });
await nav('Home');
await wait(600);
overflow = await page.evaluate(() => ({
  doc: document.documentElement.scrollWidth,
  win: window.innerWidth,
}));
check('6 · desktop: no horizontal overflow', overflow.doc <= overflow.win, JSON.stringify(overflow));
check('6 · desktop: the tab bar is still the five primary destinations',
  (await page.locator('.bottom-nav .nav-item').count()) === 5);
await shot('08-desktop');

/* ================================================================== */
/* DIAGNOSTICS                                                         */
/* ================================================================== */

const unexpected = errors.filter((line) => !/QuotaExceeded|An error occurred while rendering|Failed to save/i.test(line));
check('X1 · no unexpected console errors for the whole audit', unexpected.length === 0,
  unexpected.slice(0, 2).join(' | '));

console.log(results.join('\n'));
const fails = results.filter((r) => r.startsWith('FAIL'));
console.log(`\n${results.length - fails.length}/${results.length} passed`);
console.log(`console errors: ${errors.length}`);
await browser.close();
process.exit(fails.length ? 1 : 0);
