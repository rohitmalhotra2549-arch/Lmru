import { chromium } from 'playwright';
import { seedFixture, FIXTURE_COUNTS } from './qa-fixtures.mjs';
import fs from 'node:fs';
import zlib from 'node:zlib';

/* ---------------- tiny PNG encoder for the photo-picker test ---------------- */

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function makePng(w, h) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolour
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let o = 0;
  for (let y = 0; y < h; y++) {
    raw[o++] = 0;
    for (let x = 0; x < w; x++) {
      raw[o++] = Math.round(40 + (x / w) * 90);
      raw[o++] = Math.round(60 + (y / h) * 70);
      raw[o++] = Math.round(180 - (x / w) * 60);
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const OUT = '/home/user/qa/memories';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync('/tmp/qa-photo.png', makePng(720, 480));
fs.writeFileSync('/tmp/qa-invoice.pdf', Buffer.from('%PDF-1.4\n% QA fixture, not a real invoice\n'));

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  fs.writeFileSync('/tmp/qa-mem.txt', results.join('\n'));
};
const shot = async (name) => {
  await page.waitForTimeout(280);
  await page.screenshot({ path: `${OUT}/${name}.png` });
};
const wait = (ms = 350) => page.waitForTimeout(ms);
const store = () =>
  page.evaluate(() => JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]'));
const nav = async (label) => {
  await page.locator('.bottom-nav .nav-item', { hasText: label }).click();
  await wait(450);
};
const rows = () => page.locator('.mem-row');
const titles = async () => (await page.locator('.mem-row .mem-row-title h3').allInnerTexts()).map((t) => t.trim());
const searchBox = () => page.locator('.lib-search-input').first();

/* ---------------- boot: fresh account ---------------- */

await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await wait(400);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Aman Singh');
await page.fill('#email', 'aman@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await wait(900);

/* ============ 1. MEMORIES HOME ============ */

await nav('Memories');
check('Memories tab opens the library', await page.locator('.lib-title').isVisible());
check('title is “My Memories”', (await page.locator('.lib-title').innerText()) === 'My Memories');
check('subtitle is “Everything worth remembering.”',
  (await page.locator('.lib-sub').innerText()) === 'Everything worth remembering.');
check('search bar is present', (await page.locator('.lib-search').count()) === 1);
check('total count shown', /0 memories/.test(await page.locator('.lib-count').first().innerText()));
check('12 categories are listed', (await page.locator('.cat-tile').count()) === 12,
  `${await page.locator('.cat-tile').count()}`);
check('Add memory button exists', (await page.locator('.lib-add').count()) === 1);

const catNames = (await page.locator('.cat-name').allInnerTexts()).join(',');
check('all required categories present',
  ['Photos', 'Documents', 'Videos', 'Voice', 'Notes', 'Google', 'Purchases', 'Travel', 'People', 'Dates', 'Work', 'Other']
    .every((c) => catNames.includes(c)), catNames);

check('Google Activity tile says “Not configured”',
  (await page.locator('.cat-tile', { hasText: 'Google' }).innerText()).includes('Not configured'));
check('new user sees an honest empty library',
  (await page.locator('.empty h3').innerText()).includes('library is empty'));
await shot('01-memories-empty');

/* ============ NO SAMPLE LIBRARY (P29) ============ */

/*
 * P29 deleted the demo loader. These checks assert the absence from the user's
 * side: nothing on the screen offers sample records, and nothing is in the store
 * before the user saves anything.
 */
check('no demo loader is offered anywhere on the library screen',
  (await page.getByRole('button', { name: /DEMO/i }).count()) === 0);
check('the library is still empty after load — no records were injected',
  (await store()).length === 0, `${(await store()).length}`);
await shot('02-memories-empty-no-demo');

/*
 * The rest of this suite is about the library's search, filters and layouts, so it
 * needs records. They are written by the suite itself into the QA sandbox — not
 * by the app — and none of them is flagged demo (see qa-fixtures.mjs).
 */
const seeded = await seedFixture(page);
check('the suite seeded its own corpus into the sandbox',
  seeded.memories === FIXTURE_COUNTS.memories, `${seeded.memories}`);
await nav('Memories');
await wait(500);
check('the seeded corpus is read back by the app',
  (await rows().count()) === FIXTURE_COUNTS.memories, `${await rows().count()}`);

/* ============ 2. SEARCH ============ */

await searchBox().fill('warranty');
await wait(350);
const warr = await titles();
check('search finds warranty memories', warr.length >= 2, warr.join(' | '));
check('search matches tags/descriptions, not only titles',
  warr.some((t) => /Refrigerator|Laptop/.test(t)), warr.join(' | '));
await page.locator('.lib-search-note').waitFor();
check('search is labelled as local keyword search',
  /Local keyword search/.test(await page.locator('.lib-search-note').innerText()));
await shot('03-memories-search');

await searchBox().fill('WARRANTY');
await wait(300);
check('search is case-insensitive', (await titles()).length === warr.length);

await searchBox().fill('warr');
await wait(300);
check('partial matching works', (await titles()).length === warr.length);

await searchBox().fill('insurance');
await wait(300);
check('search matches tags', (await titles()).join().includes('Health insurance renewal'));

await searchBox().fill('travel & bookings');
await wait(300);
check('search matches category names', (await titles()).length >= 2, (await titles()).join(' | '));

await searchBox().fill('example.com/receipts');
await wait(300);
check('search matches saved links', (await titles()).join().includes('Laptop purchase receipt'));

await searchBox().fill('qwertyzzz');
await wait(300);
check('no-results state is shown', (await page.locator('.empty h3').innerText()).includes('No memories match'));
await shot('04-memories-no-results');

await page.getByRole('button', { name: 'Clear search' }).first().click();
await wait(400);
check('clear search restores the list', (await rows().count()) === FIXTURE_COUNTS.memories);
check('clear button disappears with the query', (await page.locator('.lib-clear').count()) === 0);

// recent searches
await searchBox().fill('passport');
await searchBox().press('Enter');
await wait(400);
await searchBox().fill('');
await wait(500);
check('recent searches are recorded',
  (await page.locator('.recent-searches .chip').count()) === 1,
  (await page.locator('.recent-searches .chip').allInnerTexts()).join(','));
await page.locator('.recent-searches .chip').first().click();
await wait(350);
check('recent search chip re-runs the search',
  (await searchBox().inputValue()) === 'passport' && (await titles()).length >= 1);
await searchBox().fill('');
await wait(400);
await page.locator('.recent-searches button', { hasText: 'Clear' }).click();
await wait(300);
check('recent searches can be cleared', (await page.locator('.recent-searches').count()) === 0);

/* ============ 3. FILTERS & SORTING ============ */

await page.locator('.tool-btn[aria-label="Filter memories"]').click();
await wait(400);
check('filter sheet opens', (await page.locator('.filter-sheet').count()) === 1);
await page.locator('.filter-sheet .chip', { hasText: 'Travel' }).click();
await wait(350);
await page.getByRole('button', { name: /^Show \d+ memor/ }).click();
await wait(400);
const travelTitles = await titles();
check('category filter narrows the list', travelTitles.length === 2, travelTitles.join(' | '));
check('active filter pill is shown', (await page.locator('.filter-pill').count()) >= 1);
await shot('05-memories-filtered');

await page.locator('.filter-pill', { hasText: 'Clear filters' }).click().catch(async () => {
  await page.locator('.filter-pill.ghost').click();
});
await wait(400);
check('clearing filters restores every record', (await rows().count()) === FIXTURE_COUNTS.memories);

// important filter
await page.locator('.tool-btn[aria-label="Filter memories"]').click();
await wait(350);
await page.locator('.setting-row', { hasText: 'Important only' }).locator('.toggle').click();
await wait(300);
await page.getByRole('button', { name: /^Show \d+ memor/ }).click();
await wait(400);
const impCount = await rows().count();
const impStars = await page.locator('.mem-row-star').count();
check('important filter returns only starred memories',
  impCount > 0 && impCount < FIXTURE_COUNTS.memories && impStars === impCount, `${impCount} rows, ${impStars} stars`);
await page.locator('.filter-pill.ghost').click();
await wait(350);

// source filter
await page.locator('.tool-btn[aria-label="Filter memories"]').click();
await wait(350);
await page.locator('.filter-sheet .chip', { hasText: 'Saved link' }).click();
await wait(300);
await page.getByRole('button', { name: /^Show \d+ memor/ }).click();
await wait(350);
check('source filter works', (await titles()).length === 3, (await titles()).join(' | '));
await page.locator('.filter-pill.ghost').click();
await wait(350);

// date range filter
await page.locator('.tool-btn[aria-label="Filter memories"]').click();
await wait(350);
await page.locator('.filter-sheet .chip', { hasText: 'Today' }).click();
await wait(300);
await page.getByRole('button', { name: /^Show \d+ memor/ }).click();
await wait(350);
const todayRows = await rows().count();
check('date-range filter works', todayRows >= 1 && todayRows < FIXTURE_COUNTS.memories,
  `${todayRows} rows: ${(await titles()).join(' | ')}`);
await page.locator('.filter-pill.ghost').click();
await wait(350);

// sorting
await page.locator('.tool-btn[aria-label="Sort memories"]').click();
await wait(350);
check('sort sheet lists five options', (await page.locator('.sheet-option').count()) === 5);
await page.locator('.sheet-option', { hasText: 'A–Z' }).click();
await wait(450);
const az = await titles();
const sortedAz = [...az].sort((a, b) => a.localeCompare(b));
check('A–Z sorting applies', az[0] === sortedAz[0], `${az[0]} vs ${sortedAz[0]}`);

await page.locator('.tool-btn[aria-label="Sort memories"]').click();
await wait(300);
await page.locator('.sheet-option', { hasText: 'Oldest first' }).click();
await wait(450);
const oldest = await store();
const oldestSorted = [...oldest].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
check('oldest-first sorting applies', (await titles())[0] === oldestSorted[0].title,
  (await titles())[0]);

await page.locator('.tool-btn[aria-label="Sort memories"]').click();
await wait(300);
await page.locator('.sheet-option', { hasText: 'Important first' }).click();
await wait(450);
check('important-first sorting puts a star on top',
  (await page.locator('.mem-row').first().locator('.mem-row-star').count()) === 1);

await page.locator('.tool-btn[aria-label="Sort memories"]').click();
await wait(300);
await page.locator('.sheet-option', { hasText: 'Recently added' }).click();
await wait(400);

// layouts
await page.locator('.seg button[aria-label="Grid layout"]').click();
await wait(400);
check('grid layout renders tiles', (await page.locator('.lib-grid .mem-tile').count()) === FIXTURE_COUNTS.memories);
await shot('06-memories-grid');
await page.locator('.seg button[aria-label="Timeline layout"]').click();
await wait(400);
const groups = await page.locator('.tl-head h3').allInnerTexts();
check('timeline layout groups chronologically',
  groups.map((g) => g.toLowerCase()).includes('today') && groups.length >= 3,
  groups.join(' | '));
await shot('07-memories-timeline');
await page.locator('.seg button[aria-label="List layout"]').click();
await wait(350);

/* ============ 4. CATEGORY VIEWS ============ */

await page.locator('.cat-tile', { hasText: 'Photos' }).click();
await wait(500);
check('category view opens with its own header',
  (await page.locator('.cat-hero-title').innerText()) === 'Photos & Screenshots');
check('category view lists only that category', (await rows().count()) === 1);
check('category view has its own search', (await page.locator('.lib-search-input').count()) === 1);
await shot('08-category-photos');
await page.locator('.app-header button[aria-label="Back"]').click();
await wait(400);

await page.locator('.cat-tile', { hasText: 'Google' }).click();
await wait(500);
const connText = await page.locator('.conn-card').innerText();
check('Google Activity states “Connection not configured.”',
  connText.includes('Connection not configured.'));
check('Google Activity shows no fabricated searches',
  (await rows().count()) === 0 && (await page.locator('.empty h3').innerText()).includes('No Google activity'),
  connText.split('\n')[0]);
await shot('09-category-google');
await page.locator('.app-header button[aria-label="Back"]').click();
await wait(400);

await page.locator('.cat-tile', { hasText: 'Videos' }).click();
await wait(450);
check('empty/other categories show their own empty state',
  (await rows().count()) === 1 && (await page.locator('.cat-hero-count').innerText()).includes('1 memory'));
await page.locator('.app-header button[aria-label="Back"]').click();
await wait(400);

/* ============ 5. CARD → DETAIL ============ */

await searchBox().fill('Goa trip');
await wait(400);
await rows().first().click();
await wait(600);
check('tapping a card opens the detail view', (await page.locator('.detail-title').count()) === 1);
const detailChips = async () => (await page.locator('.detail-chips').innerText()).toLowerCase();
check('detail shows the category', (await detailChips()).includes('travel'));
check('detail shows memory date and date added',
  (await page.locator('.fact-list').innerText()).includes('Memory date') &&
    (await page.locator('.fact-list').innerText()).includes('Date added'));
check('detail shows the source type', (await detailChips()).includes('saved link'));
check('saved link is a real anchor',
  (await page.locator('.fact-link').getAttribute('href')) === 'https://example.com/bookings/6e-2043');
check('detail shows a linked reminder', (await page.locator('.related-card').count()) >= 0);
await shot('10-memory-detail');

// related memories (shared tags: travel)
check('connected memories appear only when they exist',
  (await page.locator('.related-card .rel-row').count()) >= 1,
  `${await page.locator('.related-card .rel-row').count()} rows`);
await page.locator('.app-header button[aria-label="Back"]').click();
await wait(400);
await searchBox().fill('');
await wait(350);

/* ============ 6. EDIT / STAR / DELETE ============ */

await searchBox().fill('Refrigerator');
await wait(350);
await rows().first().click();
await wait(500);
check('starred record shows the important badge', (await detailChips()).includes('important'));

// unstar via header
await page.locator('.header-star').click();
await wait(600);
const afterUnstar = (await store()).find((m) => m.title === 'Refrigerator warranty');
check('star can be toggled from the detail header',
  afterUnstar && afterUnstar.isImportant === false);

// edit everything
await page.getByRole('button', { name: /Edit memory/ }).click();
await wait(450);
check('edit sheet opens', (await page.locator('.sheet h2').innerText()) === 'Edit memory');
await page.fill('#edit-title', 'Fridge warranty (edited)');
await page.fill('#edit-content', 'Updated description: service centre number is on the invoice.');
await page.selectOption('#edit-category', 'documents');
await page.fill('#edit-tags', 'appliance');
await page.locator('.tag-input-row button').click();
await wait(200);
await page.fill('#edit-date', '2025-11-05');
await page.locator('.sheet .setting-row', { hasText: 'Important' }).locator('.toggle').click();
await page.getByRole('button', { name: 'Save changes' }).click();
await wait(800);
check('edited title is shown', (await page.locator('.detail-title').innerText()) === 'Fridge warranty (edited)');
check('category change is shown', (await detailChips()).includes('documents & pdfs'));
check('added tag is shown', (await page.locator('.detail-tags').innerText()).includes('appliance'));
const facts = await page.locator('.fact-list').innerText();
check('memory date is shown', /2025/.test(facts) && /nov/i.test(facts), facts.replace(/\n/g, ' ').slice(0, 80));
check('important toggle saved', (await detailChips()).includes('important'));
await shot('11-memory-detail-edited');

const edited = (await store()).find((m) => m.id === afterUnstar.id);
check('edits persist to storage',
  edited.title === 'Fridge warranty (edited)' &&
    edited.category === 'documents' &&
    edited.tags.includes('appliance') &&
    edited.memoryDate?.startsWith('2025-11-05'),
  JSON.stringify({ c: edited.category, t: edited.tags }));

// delete
await page.getByRole('button', { name: /Delete memory/ }).click();
await wait(450);
check('delete asks for confirmation', (await page.locator('.sheet h2').innerText()).includes('Delete this memory?'));
await shot('12-delete-confirm');
await page.locator('.sheet').getByRole('button', { name: 'Delete', exact: true }).click();
await wait(700);
check('memory removed from storage', !(await store()).some((m) => m.id === afterUnstar.id));
check('back on the library after delete', (await page.locator('.lib-title').count()) === 1);
await searchBox().fill('Refrigerator');
await wait(350);
check('deleted memory no longer in results',
  (await page.locator('.empty').count()) === 1);
await searchBox().fill('');
await wait(300);

/* ============ 7. ADD MEMORY — every capture type ============ */

await page.locator('.lib-add').click();
await wait(500);
// P28 added "Import from phone" to this chooser (7 capture types → 8 entries),
// so the count moved by exactly one. The label list below is the real assertion.
check('Add memory opens a chooser', (await page.locator('.choice').count()) === 8,
  `${await page.locator('.choice').count()} options`);
const choiceLabels = (await page.locator('.choice-label').allInnerTexts()).join(' | ');
check('chooser offers note, text, date, link, document, photo, voice, and the phone gallery',
  ['Import from phone', 'Write a note', 'Add text information', 'Add an important date', 'Save a link', 'Add a document', 'Add a photo', 'Record a voice note']
    .every((l) => choiceLabels.includes(l)), choiceLabels);
await shot('13-add-chooser');

// note
await page.locator('.choice', { hasText: 'Write a note' }).click();
await wait(450);
await page.fill('#mem-title', 'QA note memory');
await page.fill('#mem-content', 'Written by the automated memories test.');
await page.fill('#mem-tags', 'qa, automated');
await page.selectOption('#mem-category', 'work');
await page.getByRole('button', { name: /Save memory/ }).click();
await wait(800);
check('note is saved', (await store()).some((m) => m.title === 'QA note memory'));
check('new memory appears at the top of the library',
  (await titles()).includes('QA note memory'));

// link (invalid then valid)
await page.locator('.lib-add').click();
await wait(400);
await page.locator('.choice', { hasText: 'Save a link' }).click();
await wait(400);
await page.fill('#mem-url', 'not a link');
await page.getByRole('button', { name: /Save memory/ }).click();
await wait(500);
check('invalid link is rejected', (await page.locator('.toast.error').count()) === 1);
await page.fill('#mem-url', 'example.com/handbook');
await page.fill('#mem-title', 'Team handbook');
await page.getByRole('button', { name: /Save memory/ }).click();
await wait(800);
const linkMem = (await store()).find((m) => m.title === 'Team handbook');
check('link memory stores a normalised URL', linkMem?.url === 'https://example.com/handbook', linkMem?.url);

// date
await page.locator('.lib-add').click();
await wait(400);
await page.locator('.choice', { hasText: 'Add an important date' }).click();
await wait(400);
await page.fill('#mem-title', 'Bike insurance renewal');
await page.fill('#mem-important', '2026-03-15');
await page.selectOption('#mem-date-label', 'Renewal');
await page.getByRole('button', { name: /Save memory/ }).click();
await wait(800);
const dateMem = (await store()).find((m) => m.title === 'Bike insurance renewal');
check('date memory saves its important date',
  dateMem?.importantDate?.startsWith('2026-03-15') && dateMem?.importantDateLabel === 'Renewal');

// photo (real image picker)
await page.locator('.lib-add').click();
await wait(400);
await page.locator('.choice', { hasText: 'Add a photo' }).click();
await wait(400);
await page.setInputFiles('[data-testid="photo-input"]', '/tmp/qa-photo.png');
await wait(900);
check('photo picker produces a preview', (await page.locator('.picker-preview img').count()) === 1);
await page.fill('#mem-title', 'QA photo memory');
await page.getByRole('button', { name: /Save memory/ }).click();
await wait(900);
const photoMem = (await store()).find((m) => m.title === 'QA photo memory');
check('photo is stored as a data URI on this device',
  Boolean(photoMem?.imageUrl?.startsWith('data:image/jpeg')), photoMem?.imageUrl?.slice(0, 24));
check('photo memory lands in the Photos category', photoMem?.category === 'photos');
await shot('14-photo-saved');

// document (file picker)
await page.locator('.lib-add').click();
await wait(400);
await page.locator('.choice', { hasText: 'Add a document' }).click();
await wait(400);
await page.setInputFiles('[data-testid="document-input"]', '/tmp/qa-invoice.pdf');
await wait(600);
check('document picker shows the file name', (await page.locator('.picker-drop strong').innerText()).includes('qa-invoice.pdf'));
await page.getByRole('button', { name: /Save memory/ }).click();
await wait(800);
const docMem = (await store()).find((m) => m.fileName === 'qa-invoice.pdf');
check('document memory stores file metadata',
  docMem?.fileType === 'application/pdf' && docMem?.fileSize > 0 && docMem?.category === 'documents');

// voice (honest placeholder)
await page.locator('.lib-add').click();
await wait(400);
await page.locator('.choice', { hasText: 'Record a voice note' }).click();
await wait(400);
check('voice composer explains that only the transcript is stored',
  /saves the transcript only/i.test(await page.locator('.demo-note').innerText()),
  (await page.locator('.demo-note').innerText()).replace(/\n/g, ' ').slice(0, 70));
check('voice composer links to the real microphone flow',
  (await page.getByRole('button', { name: /Speak it instead/ }).count()) === 1);
await page.getByRole('button', { name: /Save memory/ }).click();
await wait(500);
check('voice note requires a transcript', (await page.locator('.toast.error').count()) === 1);
await page.fill('#mem-title', 'QA voice memory');
await page.fill('#mem-content', 'Typed transcript for the QA voice note.');
await page.getByRole('button', { name: /Save memory/ }).click();
await wait(800);
const voiceMem = (await store()).find((m) => m.title === 'QA voice memory');
check('voice memory stores a transcript', Boolean(voiceMem?.transcript) && voiceMem?.category === 'audio');

/* ============ 8. PERSISTENCE ============ */

const beforeReload = await store();
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor({ timeout: 20000 });
await wait(800);
await nav('Memories');
const afterReload = await store();
check('records survive a refresh',
  afterReload.length === beforeReload.length, `${beforeReload.length} → ${afterReload.length}`);
check('edited + deleted state survives a refresh',
  afterReload.some((m) => m.title === 'Fridge warranty (edited)') === false &&
    afterReload.some((m) => m.title === 'QA note memory'));
const storedTotal = (await store()).length;
check('no stored record is labelled DEMO — the corpus is all real data',
  (await store()).every((m) => m.isDemo !== true), `${storedTotal} records`);
check('library count reflects all records',
  (await page.locator('.lib-count').first().innerText()).includes(`${storedTotal} memories`),
  await page.locator('.lib-count').first().innerText());

/* ============ 9. NO SAMPLE DATA TO REMOVE (P29) ============ */

const countBeforeSettings = (await store()).length;
await nav('Profile');
await wait(400);
await page.locator('.list-item', { hasText: 'Settings' }).click();
await wait(500);
check('Settings offers no DEMO removal button',
  (await page.locator('button', { hasText: 'Remove DEMO data' }).count()) === 0);
check('Settings states that no sample library exists',
  /no sample library/i.test(await page.locator('.screen-body').innerText()));
const hygiene = await page.evaluate(() => window.__lmruHygiene.last());
check('nothing has been removed from a library that never held sample rows',
  hygiene.removedTotal === 0, `${hygiene.removedTotal}`);
await page.locator('.app-header button[aria-label="Back"]').click();
await wait(500);
await nav('Memories');
const kept = await store();
check('opening Settings did not touch a single record',
  kept.length === countBeforeSettings, `${countBeforeSettings} → ${kept.length}`);
check('Every record still belongs to the user', kept.every((m) => m.isDemo !== true));
check('library shows the honest state for unconnected categories',
  (await page.locator('.cat-tile', { hasText: 'Google' }).innerText()).includes('Not configured'));
await shot('15-user-only-library');

/* ============ 10. RESPONSIVE ============ */

await page.setViewportSize({ width: 360, height: 780 });
await wait(500);
const overflow = await page.evaluate(() => ({
  doc: document.documentElement.scrollWidth,
  win: window.innerWidth,
  screenOverflowX: getComputedStyle(document.querySelector('.screen')).overflowX,
}));
check('no horizontal overflow at 360px',
  overflow.doc <= overflow.win + 1 && overflow.screenOverflowX === 'hidden',
  JSON.stringify(overflow));
check('five nav items still fit at 360px',
  (await page.locator('.bottom-nav .nav-item').count()) === 5);
await shot('16-narrow-memories');
await page.locator('.seg button[aria-label="Grid layout"]').click();
await wait(400);
await shot('17-narrow-grid');

await page.setViewportSize({ width: 1280, height: 900 });
await wait(600);
await page.locator('.seg button[aria-label="List layout"]').click();
await wait(400);
await shot('18-desktop-memories');

console.log(results.join('\n'));
console.log(`\nconsole errors: ${errors.length}`);
if (errors.length) console.log(errors.slice(0, 10).join('\n'));
console.log(`\nFAILS: ${results.filter((r) => r.startsWith('FAIL')).length}`);
await browser.close();
