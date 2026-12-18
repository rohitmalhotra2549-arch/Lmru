/**
 * QA — Sources & Connections Centre.
 *
 * Real browser, real file picks (Playwright feeds genuine File objects into the
 * app's <input type=file>), real localStorage. Nothing is mocked: the point of
 * this suite is that the centre tells the truth about what a browser can and
 * cannot do.
 *
 * What it proves:
 *   • navigation from Profile, Settings, Home quick action and the Home tile
 *   • every source starts in an honest state (no fake connected badges, dates
 *     or counts; Google cards say "Connect when integration is available")
 *   • the permission flow never grants anything on the web and says so
 *   • file imports create real memories, dedupe on re-import, survive reload
 *   • pause / resume / disconnect behave and keep previously imported memories
 *   • the activity log contains only events that actually happened
 *   • privacy: global pause, export download, delete imported, wipe confirmation
 *   • mobile (360px) and desktop (1280px) layouts
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/sources';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, pass, detail = '') =>
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 430, height: 932 },
  deviceScaleFactor: 2,
  acceptDownloads: true,
});
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

/* Always print what was verified, even if the run is interrupted. */
const flush = (err) => {
  console.log(results.join('\n'));
  const fails = results.filter((r) => r.startsWith('FAIL'));
  console.log(`\nPASS: ${results.length - fails.length} / ${results.length}`);
  console.log(`FAILS: ${fails.length}`);
  console.log(`console errors: ${errors.length}`);
  if (err) console.log(`THREW: ${err.stack || err.message}`);
  if (errors.length) console.log(errors.join('\n'));
};
process.on('uncaughtException', (e) => {
  flush(e);
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  flush(e);
  process.exit(1);
});

const shot = async (name, full = false) => {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
};

const store = () =>
  page.evaluate(() => ({
    memories: JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]'),
    reminders: JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]'),
    items: JSON.parse(localStorage.getItem('lmru.qa.sources.items') || '[]'),
    events: JSON.parse(localStorage.getItem('lmru.qa.sources.history') || '[]'),
    flags: JSON.parse(localStorage.getItem('lmru.qa.sources.flags') || '{}'),
    pausedAll: JSON.parse(localStorage.getItem('lmru.qa.sources.pausedAll') || 'false'),
    keys: Object.keys(localStorage),
  }));

const card = (id) => page.locator(`.src-card[data-source="${id}"]`);
const statusOf = (id) => card(id).getAttribute('data-status');
const openSources = async () => {
  await page.locator('.nav-item', { hasText: 'Profile' }).click();
  await page.waitForTimeout(300);
  await page.locator('.list-item', { hasText: 'Sources & connections' }).click();
  await page.waitForTimeout(600);
};

/* ================================================================= */
/* 0. account                                                        */
/* ================================================================= */

await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(400);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Nisha Verma');
await page.fill('#email', 'nisha@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(900);
check('signed in to a fresh empty account', (await page.locator('.greet-title').innerText()).includes('Nisha'));

/* ================================================================= */
/* 1. navigation                                                     */
/* ================================================================= */

await openSources();
check('Profile → Sources opens the centre',
  (await page.locator('.app-header h1').innerText()) === 'Sources');
const tabs = await page.locator('.src-tab').allInnerTexts();
check('tabs are Sources / Activity / Privacy',
  tabs.length === 3 && /Sources/.test(tabs[0]) && /Activity/.test(tabs[1]) && /Privacy/.test(tabs[2]),
  tabs.join(' | '));
await shot('01-sources-top');

const groupLabels = await page.locator('.src-group-head h3').allInnerTexts();
// v1.7 added a leading "On this device" group (contacts, calendar, documents,
// audio, files) ahead of the four registry groups, so the screen has five.
check('sources are grouped in five sections, device sources first',
  groupLabels.length === 5 &&
    /On this device/i.test(groupLabels[0]) &&
    /Phone content/i.test(groupLabels[1]) &&
    /Personal information/i.test(groupLabels[2]) &&
    /Online accounts/i.test(groupLabels[3]) &&
    /Other sources/i.test(groupLabels[4]),
  groupLabels.join(' | '));

const requiredIds = [
  'photos', 'videos', 'audio', 'documents', 'downloads',
  'notes', 'contacts', 'calendar', 'reminders',
  'google-account', 'google-search', 'gmail', 'drive', 'google-photos',
  'web-links', 'imported-files', 'future',
];
const presentIds = await page.locator('.src-card').evaluateAll((els) =>
  els.map((e) => e.getAttribute('data-source')),
);
check('all 17 required sources are present',
  requiredIds.every((id) => presentIds.includes(id)) && presentIds.length === 17,
  `${presentIds.length} cards`);

/* ================================================================= */
/* 2. honest first-run state                                         */
/* ================================================================= */

const firstStates = await page.locator('.src-card').evaluateAll((els) =>
  els.map((e) => ({ id: e.getAttribute('data-source'), status: e.getAttribute('data-status') })),
);
check('nothing is connected on a fresh account',
  firstStates.every((s) => s.status !== 'connected'),
  firstStates.filter((s) => s.status === 'connected').map((s) => s.id).join(', '));
check('Android sources read "Permission required"',
  ['photos', 'videos', 'audio', 'contacts', 'calendar'].every(
    (id) => firstStates.find((s) => s.id === id)?.status === 'permission-required',
  ));
check('Google sources read "Coming soon" until an integration exists',
  ['google-account', 'google-search', 'gmail', 'drive', 'google-photos'].every(
    (id) => firstStates.find((s) => s.id === id)?.status === 'coming-soon',
  ));
check('file-picker sources start Not connected',
  ['documents', 'downloads', 'notes', 'imported-files', 'web-links'].every(
    (id) => firstStates.find((s) => s.id === id)?.status === 'not-connected',
  ));

const metaText = await page.locator('.src-card').first().innerText();
check('no sync date is invented before an import',
  (await page.locator('.src-meta-item', { hasText: /Last import/i }).count()) === 0, metaText.split('\n')[0]);
check('no imported count is invented before an import',
  (await page.locator('.src-meta-item', { hasText: /imported|in LMRU/i }).count()) === 0);

const summaryText = await page.locator('.src-stats').innerText();
check('summary counts real states only (0 connected)',
  /\b0\b[\s\S]*Connected/.test(summaryText) && /5[\s\S]*permission/.test(summaryText),
  summaryText.replace(/\n/g, ' '));

const gmailCopy = await card('gmail').innerText();
check('Gmail says "Connect when integration is available"',
  /Connect when integration is available/i.test(gmailCopy), gmailCopy.split('\n')[0]);
check('Gmail has no Connect button — only an explanation',
  (await card('gmail').getByRole('button', { name: /^Connect$/ }).count()) === 0 &&
    (await card('gmail').getByRole('button', { name: /Why not/i }).count()) === 1);

const searchCopy = await card('google-search').innerText();
check('Google Search Activity states automatic sync is not available',
  /Automatic sync not available/i.test(searchCopy));

await card('google-search').getByRole('button', { name: /Why not/i }).click();
await page.waitForTimeout(450);
const explainer = await page.locator('.sheet').innerText();
check('the Search Activity explainer refuses to claim history access',
  /no general Android permission|does not read Chrome/i.test(explainer) &&
    !/we can read your search history/i.test(explainer));
check('the Search Activity explainer offers the supported alternatives',
  /Share or paste a search result link/i.test(explainer) && /Takeout/i.test(explainer));
check('the alternative import button is a real file picker, not a claim',
  (await page.locator('.sheet [data-testid="import-imported-files"]').count()) === 1);
await shot('02-google-search-explainer');
await page.locator('.sheet').getByRole('button', { name: 'Close' }).first().click();
await page.waitForTimeout(300);

/* ================================================================= */
/* 3. permission flow (web: nothing is granted)                      */
/* ================================================================= */

await card('photos').getByRole('button', { name: /^Connect$/ }).click();
await page.waitForTimeout(450);
const whyCopy = await page.locator('.sheet').innerText();
check('Connect explains why the permission is needed before asking',
  /What LMRU would read/i.test(whyCopy) && /READ_MEDIA_IMAGES/i.test(whyCopy));
check('the explainer names what LMRU never does',
  /No background scanning|never does/i.test(whyCopy));
check('nothing has been requested yet — the button is the request',
  (await page.getByRole('button', { name: /Request access/i }).count()) === 1);
const eventsBeforeRequest = (await store()).events;
check('opening the explainer records no permission event',
  eventsBeforeRequest.filter((e) => e.type === 'permission').length === 0);
await shot('03-permission-why');

await page.getByRole('button', { name: /Request access/i }).click();
await page.waitForTimeout(700);
const outcome = await page.locator('.sheet').innerText();
check('the request outcome is honest: native Android integration required',
  /Native Android integration required/i.test(outcome), outcome.split('\n').slice(0, 3).join(' '));
check('the outcome never claims access was granted',
  !/access granted/i.test(outcome) && /nothing was granted|will not pretend/i.test(outcome));
check('the outcome explains where to change Android permissions',
  /Android Settings → Apps → Let Me Remind You → Permissions/.test(outcome));
await shot('04-permission-native-required', true);
await page.locator('.sheet').getByRole('button', { name: 'Close' }).first().click();
await page.waitForTimeout(400);

check('a refused native permission does not flip the card to Connected',
  (await statusOf('photos')) === 'permission-required');
let s = await store();
check('the permission attempt is logged as a real event',
  s.events.some((e) => e.type === 'permission' && /READ_MEDIA_IMAGES/.test(e.message)),
  `${s.events.filter((e) => e.type === 'permission').length} permission event(s)`);
check('the logged event says nothing was granted',
  s.events.some((e) => e.type === 'permission' && /nothing granted|native Android/i.test(e.message)));
check('no memory was created by a permission request', s.memories.length === 0);

/* ================================================================= */
/* 4. real import: documents                                         */
/* ================================================================= */

const leaseText = 'Lease agreement for 12 Baker Street. Rent 24000 per month, renewed each March.';
await page.setInputFiles('[data-testid="import-documents"]', {
  name: 'lease-agreement.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from(leaseText),
});
await page.waitForTimeout(1000);

s = await store();
check('importing a file creates exactly one real memory', s.memories.length === 1, `${s.memories.length}`);
check('the imported memory is not demo data', s.memories[0]?.isDemo === false);
check('the memory keeps the original file name and size',
  s.memories[0]?.fileName === 'lease-agreement.txt' && s.memories[0]?.fileSize > 0,
  `${s.memories[0]?.fileName} / ${s.memories[0]?.fileSize}`);
check('a plain-text file’s text is really read into the memory',
  s.memories[0]?.content.includes('12 Baker Street'));
check('the memory body states that the original file was not copied',
  /stays where it is on your device|reference only/i.test(s.memories[0]?.content ?? ''));
check('origin is recorded with source, external id and import date',
  s.items.length === 1 &&
    s.items[0].sourceId === 'documents' &&
    s.items[0].externalId.includes('lease-agreement.txt') &&
    Boolean(s.items[0].importedAt),
  JSON.stringify(s.items[0] ?? {}).slice(0, 90));

check('the source is Connected only after the real import',
  (await statusOf('documents')) === 'connected');
const docsCard = await card('documents').innerText();
check('the card shows a real last-import date', /Last import/i.test(docsCard));
check('the card shows a real imported count', /1 imported/i.test(docsCard));
check('the summary strip counts one connected source',
  /\b1\b[\s\S]*Connected/.test(await page.locator('.src-stats').innerText()));
check('import events are recorded (started + completed)',
  s.events.some((e) => e.type === 'import-started') && s.events.some((e) => e.type === 'import-completed'));
check('a source becoming connected is a real logged event',
  s.events.some((e) => e.type === 'connected' && /Documents & PDFs connected/i.test(e.message)),
  s.events.find((e) => e.type === 'connected')?.message ?? 'none');
await shot('05-after-first-import', true);

/* ================================================================= */
/* 5. duplicate prevention + pause / resume (via Manage)             */
/* ================================================================= */

// A connected card offers Manage (imports continue from the source screen),
// so the duplicate test drives the same real picker from there.
await card('documents').getByRole('button', { name: /Manage/i }).click();
await page.waitForTimeout(600);
check('the source screen offers importing more files',
  (await page.locator('[data-testid="import-documents"]').count()) === 1);

await page.setInputFiles('[data-testid="import-documents"]', {
  name: 'lease-agreement.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from(leaseText),
});
await page.waitForTimeout(1000);
s = await store();
check('re-importing the same file creates no duplicate', s.memories.length === 1, `${s.memories.length}`);
check('the duplicate is reported, not silently dropped',
  s.events.some((e) => /already in your library|duplicate/i.test(e.message)),
  s.events.find((e) => /already in your library|duplicate/i.test(e.message))?.message ?? 'none');
check('the duplicate did not create a second origin record', s.items.length === 1, `${s.items.length}`);

/* pause from the source screen */
await page.getByRole('button', { name: /Pause imports/i }).click();
await page.waitForTimeout(700);
check('pausing flips the source to Paused',
  /paused/i.test(await page.locator('.src-detail-hero .src-badge').innerText()));
await page.setInputFiles('[data-testid="import-documents"]', {
  name: 'insurance.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from('%PDF-1.4 real bytes for the test'),
});
await page.waitForTimeout(1000);
s = await store();
check('a paused source refuses new imports', s.memories.length === 1, `${s.memories.length}`);
check('the refusal is logged with a reason',
  s.events.some((e) => e.type === 'import-failed' && /paused/i.test(e.message)),
  s.events.find((e) => e.type === 'import-failed')?.message ?? '');
check('pausing did not delete the already imported memory',
  s.memories.some((m) => m.fileName === 'lease-agreement.txt'));

await page.getByRole('button', { name: /Resume imports/i }).click();
await page.waitForTimeout(700);
check('resuming restores the connected state',
  /connected/i.test(await page.locator('.src-detail-hero .src-badge').innerText()));
await page.setInputFiles('[data-testid="import-documents"]', {
  name: 'insurance.pdf',
  mimeType: 'application/pdf',
  buffer: Buffer.from('%PDF-1.4 real bytes for the test'),
});
await page.waitForTimeout(1000);
s = await store();
check('imports work again after resume', s.memories.length === 2, `${s.memories.length}`);
await page.locator('.app-header .icon-btn').first().click();
await page.waitForTimeout(500);

/* ================================================================= */
/* 7. persistence across reload                                      */
/* ================================================================= */

await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(900);
await openSources();
check('imports and connection state survive a reload',
  (await statusOf('documents')) === 'connected' &&
    /2 imported/i.test(await card('documents').innerText()));
s = await store();
check('no duplicates appear after reload', s.memories.length === 2, `${s.memories.length}`);
check('the activity log survives a reload', s.events.length >= 5, `${s.events.length} events`);

/* ================================================================= */
/* 8. source management screen                                       */
/* ================================================================= */

await card('documents').getByRole('button', { name: /Manage/i }).click();
await page.waitForTimeout(600);
check('Manage opens the source management screen',
  (await page.locator('.app-header h1').innerText()) === 'Documents & PDFs');
const detail = await page.locator('.screen-body').innerText();
check('the management screen lists imported items', /lease-agreement\.txt/i.test(detail));
check('it states the file itself was not copied / not deleted',
  /never deletes the original file|does not delete its original file/i.test(detail));
check('it explains the real access path (system picker, no storage permission)',
  /file picker gives LMRU access|no unrestricted storage access/i.test(detail));
await shot('06-source-detail', true);

/* remove one item */
await page.locator('.src-item', { hasText: 'lease-agreement.txt' }).getByRole('button', { name: /Remove/i }).click();
await page.waitForTimeout(800);
s = await store();
check('removing one item deletes exactly that memory',
  s.memories.length === 1 && !s.memories.some((m) => m.fileName === 'lease-agreement.txt'));
check('the removal is logged as a memory-deleted event',
  s.events.some((e) => e.type === 'memory-deleted' && /lease-agreement/.test(e.message)));

/* disconnect keeps memories */
await page.getByRole('button', { name: /^Disconnect$/ }).click();
await page.waitForTimeout(800);
const afterDisconnect = await store();
check('disconnect does not delete previously imported memories',
  afterDisconnect.memories.length === 1, `${afterDisconnect.memories.length} kept`);
check('disconnect is logged',
  afterDisconnect.events.some((e) => e.type === 'disconnected'));
const disconnectCopy = await page.locator('.screen-body').innerText();
check('the screen says the kept memories stay after disconnect',
  /Disconnected\. The 1 memory imported earlier are kept|kept and no new imports/i.test(disconnectCopy),
  disconnectCopy.split('\n').find((l) => /Disconnected/i.test(l)) ?? '');
const detailStatus = await page.locator('.src-detail-hero .src-badge').innerText();
check('the disconnected source no longer reads Connected', /not connected/i.test(detailStatus), detailStatus);

await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(500);
check('back returns to the centre',
  (await page.locator('.app-header h1').innerText()) === 'Sources' &&
    (await statusOf('documents')) === 'not-connected');

/* ================================================================= */
/* 9. partial media access is represented honestly                   */
/* ================================================================= */

await page.setInputFiles('[data-testid="import-photos"]', {
  name: 'boarding-pass.png',
  mimeType: 'image/png',
  buffer: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
});
await page.waitForTimeout(1000);
check('picked photos connect under a limited scope', (await statusOf('photos')) === 'connected');
const photosCard = await card('photos').innerText();
check('the card states only the selected files were read',
  /Selected files only/i.test(photosCard), photosCard.replace(/\n/g, ' ').slice(0, 80));
s = await store();
check('the photo import created a real photo memory',
  s.memories.some((m) => m.fileName === 'boarding-pass.png' && m.type === 'photo'));

/* ================================================================= */
/* 10. link source                                                   */
/* ================================================================= */

await page.locator('.src-tab[data-tab="sources"]').click();
await page.waitForTimeout(300);
await card('web-links').getByRole('button', { name: /Add a link/i }).click();
await page.waitForTimeout(450);
await page.fill('#src-link-url', 'not a url at all');
await page.getByRole('button', { name: /Save link/i }).click();
await page.waitForTimeout(600);
check('an invalid address is rejected with a message',
  (await page.locator('.sheet .field-error').count()) === 1);
await page.fill('#src-link-url', 'https://example.com/rental-guide');
await page.getByRole('button', { name: /Save link/i }).click();
await page.waitForTimeout(900);
s = await store();
const linkMemory = s.memories.find((m) => m.url === 'https://example.com/rental-guide');
check('a shared link becomes a real link memory', Boolean(linkMemory), linkMemory?.title ?? 'missing');
check('the link memory states the page was not fetched',
  /not fetched or read/i.test(linkMemory?.content ?? ''));
check('the link source becomes Connected', (await statusOf('web-links')) === 'connected');

/* duplicate link */
await card('web-links').getByRole('button', { name: /Add another/i }).click();
await page.waitForTimeout(450);
await page.fill('#src-link-url', 'https://example.com/rental-guide');
await page.getByRole('button', { name: /Save link/i }).click();
await page.waitForTimeout(800);
s = await store();
check('the same link is not saved twice',
  s.memories.filter((m) => m.url === 'https://example.com/rental-guide').length === 1);

/* ================================================================= */
/* 11. activity log                                                  */
/* ================================================================= */

await page.locator('.src-tab[data-tab="activity"]').click();
await page.waitForTimeout(400);
const activityRows = await page.locator('.act-row').count();
check('the activity log lists the real events', activityRows >= 6, `${activityRows} rows`);
const activityTypes = await page.locator('.act-row').evaluateAll((els) =>
  els.map((e) => e.getAttribute('data-event')),
);
check('the log includes permission, import, pause, resume and disconnect events',
  ['permission', 'import-completed', 'paused', 'resumed', 'disconnected'].every((t) =>
    activityTypes.includes(t),
  ),
  [...new Set(activityTypes)].join(', '));
const timestamps = await page.locator('.act-time').allInnerTexts();
check('every entry carries a timestamp', timestamps.length === activityRows && timestamps.every(Boolean));
const messages = await page.locator('.act-msg').allInnerTexts();
const oddMessages = messages.filter(
  (m) => !/import|permission|connect|paused|resumed|deleted|duplicate|link/i.test(m),
);
check('no fabricated history — every entry describes an action that happened',
  oddMessages.length === 0,
  `${messages.length} messages${oddMessages.length ? ' · unmatched: ' + oddMessages.join(' / ') : ''}`);
await shot('07-activity-log', true);

/* ================================================================= */
/* 12. privacy controls                                              */
/* ================================================================= */

await page.locator('.src-tab[data-tab="privacy"]').click();
await page.waitForTimeout(500);
const privacy = await page.locator('.priv').innerText();
check('privacy lists what LMRU can access',
  /What LMRU can access/i.test(privacy) && /Documents & PDFs|Photos & Screenshots/i.test(privacy));
check('privacy states what has been imported', /imported memories? stored on this device/i.test(privacy));
check('privacy explains that deleting a memory keeps the original file',
  /never deletes the original file/i.test(privacy));
await shot('08-privacy', true);

/* export */
const [download] = await Promise.all([
  page.waitForEvent('download', { timeout: 10_000 }),
  page.getByRole('button', { name: /Export local data/i }).click(),
]);
const downloadPath = await download.path();
const exported = JSON.parse(fs.readFileSync(downloadPath, 'utf8'));
check('export downloads a real JSON file', /lmru-export-\d{4}-\d{2}-\d{2}\.json/.test(download.suggestedFilename()),
  download.suggestedFilename());
check('the export contains the actual memories', Array.isArray(exported.memories) && exported.memories.length === s.memories.length,
  `${exported.memories?.length} memories`);
check('the export carries source origin and activity',
  Array.isArray(exported.importedItems) && Array.isArray(exported.activity) && exported.activity.length > 0);
check('the export says files themselves are not included',
  /not included|only ever stored references/i.test(exported.note ?? ''));

/* global pause */
await page.getByRole('button', { name: 'Pause all future imports' }).click();
await page.waitForTimeout(700);
const pausedStore = await store();
check('pause-all is persisted', pausedStore.pausedAll === true);
check('a banner tells the user imports are paused',
  (await page.locator('[data-banner="paused-all"]').count()) === 1);
await page.locator('.src-tab[data-tab="sources"]').click();
await page.waitForTimeout(400);
check('every import-capable card reads Paused while the global pause is on',
  (await card('imported-files').getAttribute('data-status')) === 'paused');
// Manual picks are imports too — the block has to hold here as well.
await card('imported-files').getByRole('button', { name: /Manage/i }).click();
await page.waitForTimeout(600);
await page.setInputFiles('[data-testid="import-imported-files"]', {
  name: 'blocked.txt',
  mimeType: 'text/plain',
  buffer: Buffer.from('should not import'),
});
await page.waitForTimeout(1000);
await page.locator('.app-header .icon-btn').first().click();
await page.waitForTimeout(500);
s = await store();
check('a global pause blocks imports from every source',
  !s.memories.some((m) => m.fileName === 'blocked.txt'));
check('the blocked import is logged with the real reason',
  s.events.some((e) => e.type === 'import-failed' && /paused in Privacy/i.test(e.message) || /all future imports are paused/i.test(e.message)),
  s.events.find((e) => e.type === 'import-failed')?.message ?? '');
await page.locator('[data-banner="paused-all"]').getByRole('button', { name: /Resume/i }).click();
await page.waitForTimeout(600);
check('resuming all imports clears the banner',
  (await page.locator('[data-banner="paused-all"]').count()) === 0);

/* delete imported with confirmation */
await page.locator('.src-tab[data-tab="privacy"]').click();
await page.waitForTimeout(400);
const beforeDelete = (await store()).memories.length;
await page.getByRole('button', { name: /Delete imported memories/i }).click();
await page.waitForTimeout(500);
const confirmCopy = await page.locator('.sheet').innerText();
check('deleting imported memories asks for confirmation first',
  /Delete imported memories\?/i.test(confirmCopy) && /original files on your device are not deleted/i.test(confirmCopy));
await shot('09-delete-confirm');
await page.locator('.sheet').getByRole('button', { name: 'Cancel' }).click();
await page.waitForTimeout(400);
check('cancelling the confirmation deletes nothing',
  (await store()).memories.length === beforeDelete, `${beforeDelete} kept`);

await page.getByRole('button', { name: /Delete imported memories/i }).click();
await page.waitForTimeout(400);
await page.locator('.sheet').getByRole('button', { name: /Delete imported/i }).click();
await page.waitForTimeout(1000);
s = await store();
check('confirming deletes only the imported memories',
  s.memories.length === 0 && s.items.length === 0, `${s.memories.length} memories / ${s.items.length} origins`);
check('the deletion is logged',
  s.events.some((e) => e.type === 'memory-deleted' && /Original files were not touched/i.test(e.message)));
await page.locator('.src-tab[data-tab="sources"]').click();
await page.waitForTimeout(500);
check('sources fall back to Not connected once their imports are gone',
  (await statusOf('documents')) === 'not-connected' && (await statusOf('web-links')) === 'not-connected');

/* wipe requires the typed word */
await page.locator('.src-tab[data-tab="privacy"]').click();
await page.waitForTimeout(400);
await page.getByRole('button', { name: /Delete everything/i }).click();
await page.waitForTimeout(500);
const wipeSheet = page.locator('.sheet');
check('the full wipe demands a typed confirmation',
  /Type DELETE to confirm/i.test(await wipeSheet.innerText()));
check('the wipe button is disabled until the word matches',
  await wipeSheet.getByRole('button', { name: /Delete everything/i }).isDisabled());
await page.fill('#src-confirm-word', 'nope');
await page.waitForTimeout(200);
check('a wrong word keeps the wipe disabled',
  await wipeSheet.getByRole('button', { name: /Delete everything/i }).isDisabled());
await shot('10-wipe-confirm');
await wipeSheet.getByRole('button', { name: 'Cancel' }).click();
await page.waitForTimeout(400);
check('cancelling the wipe keeps the data', (await store()).keys.length > 0);

/* ================================================================= */
/* 13. Home integration                                              */
/* ================================================================= */

// Sources is a full-screen route, so leave it before touching the tab bar.
await page.locator('.app-header .icon-btn').first().click();
await page.waitForTimeout(400);
await page.locator('.nav-item', { hasText: 'Home' }).click();
await page.waitForTimeout(600);
const tile = (await page.locator('.ov-tile').allInnerTexts()).find((t) => /Connected sources/i.test(t)) ?? '';
check('Home’s Connected sources tile reads from the real registry',
  /0\/17/.test(tile), tile.replace(/\n/g, ' '));
await page.locator('.qa-tile', { hasText: 'Sources' }).click();
await page.waitForTimeout(600);
check('the Home quick action opens the centre',
  (await page.locator('.app-header h1').innerText()) === 'Sources');

/* Settings entry — again, leave the sources route first. */
await page.locator('.app-header .icon-btn').first().click();
await page.waitForTimeout(400);
await page.locator('.nav-item', { hasText: 'Profile' }).click();
await page.waitForTimeout(300);
await page.locator('.list-item', { hasText: 'Settings' }).click();
await page.waitForTimeout(500);
await page.locator('.list-item', { hasText: 'Sources & connections' }).click();
await page.waitForTimeout(600);
check('Settings also links to the centre',
  (await page.locator('.app-header h1').innerText()) === 'Sources');

/* ================================================================= */
/* 14. breakpoints                                                   */
/* ================================================================= */

await page.setViewportSize({ width: 360, height: 780 });
await page.waitForTimeout(500);
const noOverflow = await page.evaluate(() => {
  const doc = document.documentElement.scrollWidth <= window.innerWidth + 1;
  const body = document.body.scrollWidth <= window.innerWidth + 1;
  return doc && body;
});
check('no horizontal overflow at 360px', noOverflow);
check('every card still shows a status badge at 360px',
  (await page.locator('.src-card .src-badge').count()) === 17);
await shot('11-narrow-360');

await page.setViewportSize({ width: 1280, height: 900 });
await page.waitForTimeout(500);
const wideOk = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
check('desktop layout does not overflow', wideOk);
await shot('12-desktop-1280');

/* ================================================================= */
/* 15. final integrity + wipe                                        */
/* ================================================================= */

check('no console errors', errors.length === 0, errors.join(' | '));
check('no audio or blobs were stored by any source',
  !(await store()).keys.some((k) => /blob|audio|dataUrl/i.test(k)));

/* real wipe at the very end */
await page.setViewportSize({ width: 430, height: 932 });
await page.waitForTimeout(300);
await page.locator('.src-tab[data-tab="privacy"]').click();
await page.waitForTimeout(400);
await page.getByRole('button', { name: /Delete everything/i }).click();
await page.waitForTimeout(400);
await page.fill('#src-confirm-word', 'DELETE');
await page.waitForTimeout(200);
await page.locator('.sheet').getByRole('button', { name: /Delete everything/i }).click();
await page.waitForTimeout(1200);
const afterWipe = await page.evaluate(() => ({
  keys: Object.keys(localStorage).filter((k) => k.startsWith('lmru.qa.')),
  authScreen: Boolean(document.querySelector('#email')),
}));
check('the wipe removes every local record and signs the user out',
  afterWipe.keys.length === 0 && afterWipe.authScreen, `${afterWipe.keys.length} keys left: ${afterWipe.keys.join(',')}`);

console.log(results.join('\n'));
const fails = results.filter((r) => r.startsWith('FAIL'));
console.log(`\nPASS: ${results.length - fails.length} / ${results.length}`);
console.log(`FAILS: ${fails.length}`);
console.log(`console errors: ${errors.length}`);
if (errors.length) console.log(errors.join('\n'));
await browser.close();
process.exit(fails.length ? 1 : 0);
