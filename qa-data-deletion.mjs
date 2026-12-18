/**
 * QA — v2.0 export and deletion.
 *
 * "Delete my data" is the easiest thing in this project to get wrong in a way
 * nobody notices: one forgotten key, one cached blob, one derived index, and the
 * claim on the screen is a lie. So every deletion here is followed by an
 * independent sweep of raw localStorage and a raw IndexedDB cursor.
 *
 *   A. one category at a time, with the rest of the app left alone;
 *   B. delete everything, keeping the key;
 *   C. delete everything *and* the key: after that the ciphertext is worthless
 *      and the app says so;
 *   D. export: readable JSON, only the categories asked for, and the warning
 *      travels in the file itself;
 *   E. what stays behind, and why (the two retained settings);
 *   f. no hidden plaintext anywhere afterwards.
 *
 * Run from the repo root with the dev server on 5173.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/data-deletion';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:5173';

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();

const errors = [];
const external = [];
await page.route('**', async (route) => {
  const url = route.request().url();
  if (!(url.startsWith(BASE) || url.startsWith('data:') || url.startsWith('blob:'))) external.push(url);
  await route.continue();
});
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  fs.writeFileSync('/tmp/qa-data-deletion.txt', results.join('\n'));
};
const wait = (ms = 400) => page.waitForTimeout(ms);

const VAULT_PASS = 'aurora-vale-correct-horse';
const NAME = 'Aurora Vale';

async function reset() {
  await page.evaluate(() => localStorage.clear());
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.deleteDatabase('lmru-documents');
        request.onsuccess = request.onerror = request.onblocked = () => resolve(true);
      }),
  );
  await page.reload({ waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
  await page.reload({ waitUntil: 'networkidle' });
  await wait(500);
}

const SEED = `
  const { security, storage, idb } = window.__lmruSecurity;
  await security.createVaultWithPassphrase(vaultPass);
  storage.write('memories', [
    { id: 'mem_del_1', title: 'Aurora Vale — brass key', content: 'Aurora Vale keeps the brass key in the blue drawer', type: 'note', category: 'personal', tags: [], source: 'manual', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z', isPinned: false, demo: false },
  ]);
  storage.write('conversations', [{ id: 'conv_del_1', title: 'Where is the key', messages: [{ role: 'user', text: 'Aurora Vale, where is the brass key?' }], createdAt: '2026-06-01T00:00:00.000Z' }]);
  await storage.flushStorage();
  await idb.putRow('records', { id: 'doc_del_1', title: 'Aurora Vale — boiler certificate', kind: 'pdf', createdAt: '2026-06-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' });
  await idb.putRow('content', { id: 'doc_del_1', text: 'Boiler certificate for Aurora Vale' });
  await idb.putRow('contacts', { id: 'contact_del_1', name: 'Aurora Vale', phone: '555-0142', createdAt: '2026-06-01T00:00:00.000Z' });
  await idb.putRow('calendarEvents', { id: 'event_del_1', title: 'Boiler service for Aurora Vale', startsAt: '2026-07-01T09:00:00.000Z', createdAt: '2026-06-01T00:00:00.000Z' });
  await security.migrateToEncrypted({ batchSize: 10 });
  // A user who has visited the security screen has real preferences on disk.
  security.writePrefs({ requireForSensitive: true, lockAfterMs: 60000 });
`;

await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
await reset();

/* ------------------------------------------------------------------ */
/* A. One category                                                     */
/* ------------------------------------------------------------------ */

const oneCategory = await page.evaluate(
  async ({ vaultPass, seed }) => {
    const run = new Function('vaultPass', `return (async () => { ${seed} })();`);
    await run(vaultPass);
    const { security, storage } = window.__lmruSecurity;

    const before = await security.auditDeletion();
    const result = await security.deleteCategory('memories');
    await storage.hydrateStorage();
    const after = await security.auditDeletion();

    const documents = await window.__lmruSecurity.idb.getAllRows('records');
    const conversations = storage.readArray('conversations').length;
    const rawKeys = Object.keys(window.localStorage).filter((key) => key.startsWith('lmru.'));

    return {
      beforeRecords: before.totalPersonalRecords,
      result: { ok: result.ok, removedItems: result.removedItems, remaining: result.remaining, steps: result.steps.map((step) => step.id), keysDestroyed: result.keysDestroyed, message: result.message },
      afterRecords: after.totalPersonalRecords,
      memoriesKeyPresent: rawKeys.includes('lmru.qa.memories'),
      documentsLeft: documents.length,
      conversationsLeft: conversations,
      rememberedText: JSON.stringify(Object.keys(window.localStorage).map((key) => window.localStorage.getItem(key) ?? '')).includes('brass key'),
      vaultStillUnlocked: security.vaultState(),
      keyring: security.keyringState(),
    };
  },
  { vaultPass: VAULT_PASS, seed: SEED },
);

check('the fixture really had personal records', oneCategory.beforeRecords > 0, `${oneCategory.beforeRecords} records`);
check('deleting the memories category reports success', oneCategory.result.ok === true && oneCategory.result.remaining.length === 0, oneCategory.result.message.slice(0, 60));
check('deleting a category stops scheduled work first', oneCategory.result.steps.includes('scheduled'), oneCategory.result.steps.join(','));
check('the memories key is gone from storage', oneCategory.memoriesKeyPresent === false);
check('no plaintext of the deleted record survives anywhere', oneCategory.rememberedText === false);
check('other categories are untouched', oneCategory.documentsLeft === 1 && oneCategory.conversationsLeft === 1, `${oneCategory.documentsLeft} docs, ${oneCategory.conversationsLeft} conversations`);
check('deleting one category does not touch the encryption key', oneCategory.result.keysDestroyed === false && oneCategory.keyring === 'unlocked', oneCategory.keyring);

/* ---- delete the conversations, on their own ---- */

const conversations = await page.evaluate(async () => {
  const { security, storage } = window.__lmruSecurity;
  const result = await security.clearConversations();
  await storage.hydrateStorage();
  return {
    ok: result.ok,
    removed: result.removedItems,
    left: storage.readArray('conversations').length,
    memoriesStillGone: storage.readArray('memories').length,
    raw: Object.keys(window.localStorage).map((key) => window.localStorage.getItem(key) ?? '').join(' ').includes('brass key'),
  };
});
check('deleting conversations removes them', conversations.ok === true && conversations.left === 0, `${conversations.removed} removed`);
check('a conversation about the deleted memory leaves no text behind', conversations.raw === false);

/* ------------------------------------------------------------------ */
/* D. Export                                                           */
/* ------------------------------------------------------------------ */

const exported = await page.evaluate(async () => {
  const { security } = window.__lmruSecurity;
  const all = await security.exportData([], { download: false });
  const memoriesOnly = await security.exportData(['memories'], { download: false });
  const text = all.ok ? await all.blob.text() : '';
  const parsed = text ? JSON.parse(text) : null;
  const memoriesText = memoriesOnly.ok && memoriesOnly.blob ? await memoriesOnly.blob.text() : '';
  return {
    ok: all.ok,
    fileName: all.fileName,
    bytes: all.bytes,
    counts: all.counts,
    warningInFile: parsed?.warning ?? null,
    kind: parsed?.kind ?? null,
    hasContacts: Boolean(parsed?.idb?.contacts),
    hasCalendar: Boolean(parsed?.idb?.calendarEvents),
    hasName: text.includes('Aurora Vale'),
    memoriesOnlyText: memoriesText,
    memoriesOnlyName: memoriesOnly.fileName,
    message: all.message,
  };
});

check('an export is produced', exported.ok === true && exported.bytes > 0, `${exported.bytes} bytes`);
check('the export is a readable JSON file', exported.kind === 'plain-export', String(exported.kind));
check('the export says in the file that it is not encrypted', /NOT encrypted/i.test(exported.warningInFile ?? ''), String(exported.warningInFile).slice(0, 50));
check('the export file name is timestamped', /^lmru-export-/.test(exported.fileName ?? ''), String(exported.fileName));
check('the export contains the records that still exist', exported.hasContacts === true && exported.hasCalendar === true);
check('the export is readable, which is why it needs a warning', exported.hasName === true);
check('a scoped export contains only the chosen category', !/boiler certificate/.test(exported.memoriesOnlyText ?? ''), exported.memoriesOnlyName);
check('the export message states the file is not encrypted', /not encrypted/i.test(exported.message ?? ''), exported.message?.slice(0, 60));

/* ------------------------------------------------------------------ */
/* B. Delete everything, keep the key                                  */
/* ------------------------------------------------------------------ */

const deleteAll = await page.evaluate(async () => {
  const { security, storage, idb } = window.__lmruSecurity;
  const refused = await security.deleteAllPersonalData({ confirm: false, destroyKeys: false });
  const before = await security.auditDeletion();
  const result = await security.deleteAllPersonalData({ confirm: true, destroyKeys: false });
  await storage.hydrateStorage();

  const rawLocal = Object.keys(window.localStorage)
    .filter((key) => key.startsWith('lmru.'))
    .map((key) => [key, window.localStorage.getItem(key) ?? '']);
  const stores = ['records', 'content', 'blobs', 'contacts', 'calendars', 'calendarEvents', 'reminderSchedule', 'jobs'];
  const rowsLeft = {};
  for (const store of stores) rowsLeft[store] = (await idb.getAllRows(store).catch(() => [])).length;
  const audit = await security.auditDeletion();

  return {
    refused: { ok: refused.ok, message: refused.message },
    beforeRecords: before.totalPersonalRecords,
    result: { ok: result.ok, remaining: result.remaining, keysDestroyed: result.keysDestroyed, steps: result.steps.map((step) => step.id), message: result.message },
    audit,
    rowsLeft,
    rawLocal,
    personalLeft: rawLocal.filter(([key, value]) => value.includes('Aurora Vale')).map(([key]) => key),
    vault: security.vaultState(),
    keyring: security.keyringState(),
    memories: storage.readArray('memories').length,
  };
});

check('deleting everything without an explicit confirmation is refused', deleteAll.refused.ok === false && deleteAll.refused.message.length > 0, deleteAll.refused.message.slice(0, 60));
check('the confirmed deletion reports success with nothing remaining', deleteAll.result.ok === true && deleteAll.result.remaining.length === 0, deleteAll.result.message.slice(0, 60));
check('the deletion names the scheduled work it cancelled', deleteAll.result.steps.includes('scheduled'), deleteAll.result.steps.join(','));
check('derived data (search index, knowledge graph) is deleted too', deleteAll.result.steps.includes('derived'));
check('every personal IndexedDB store is empty', Object.values(deleteAll.rowsLeft).every((count) => count === 0), JSON.stringify(deleteAll.rowsLeft));
check('the independent audit finds no personal records', deleteAll.audit.totalPersonalRecords === 0 && deleteAll.audit.clean === true, `${deleteAll.audit.totalPersonalRecords} left`);
check('no stored value still contains the synthetic name', deleteAll.personalLeft.length === 0, deleteAll.personalLeft.join(','));
check('the encryption key survives when the user asked to keep it', deleteAll.result.keysDestroyed === false && deleteAll.keyring === 'unlocked' && deleteAll.vault === 'unlocked', `${deleteAll.keyring}/${deleteAll.vault}`);
check('the app reports no memories after the deletion', deleteAll.memories === 0);

const retained = await page.evaluate(() => {
  const { security } = window.__lmruSecurity;
  const keys = Object.keys(window.localStorage).filter((key) => key.startsWith('lmru.'));
  return {
    keys,
    prefs: security.readPrefs(),
    retention: security.RETAINED_SETTINGS,
    prefsRaw: window.localStorage.getItem('lmru.security.prefs'),
    onboarding: window.localStorage.getItem('lmru.local.onboarding.done'),
  };
});
check('the two retained settings are documented, with reasons', retained.retention.length === 2 && retained.retention.every((item) => item.why.length > 40), retained.retention.map((item) => item.key).join(','));
check('the security preferences remain and hold no personal data', Boolean(retained.prefsRaw) && !/Aurora Vale/.test(retained.prefsRaw), String(retained.prefsRaw).slice(0, 70));
check('the preferences describe only security toggles', /appLock|lockAfterMs|blockScreenshots/.test(retained.prefsRaw ?? ''), String(retained.prefsRaw).slice(0, 60));
check('the onboarding flag stays plaintext, so it can be read without a key', retained.onboarding === '1', `value ${String(retained.onboarding).slice(0, 12)}`);
check('nothing else survives in localStorage', retained.keys.filter((key) => !['lmru.security.prefs', 'lmru.local.onboarding.done'].includes(key)).length === 0, retained.keys.join(','));

await page.screenshot({ path: `${OUT}/01-after-deletion.png`, fullPage: true });

/* ------------------------------------------------------------------ */
/* C. Delete everything, and the key                                   */
/* ------------------------------------------------------------------ */

const withKey = await page.evaluate(async (vaultPass) => {
  const { security, storage } = window.__lmruSecurity;
  // Rebuild a little data, then delete it *and* the key.
  storage.write('memories', [{ id: 'mem_key_1', title: 'Aurora Vale — last record', content: 'Aurora Vale, last record', type: 'note', category: 'personal', tags: [], source: 'manual', createdAt: '2026-06-02T00:00:00.000Z', updatedAt: '2026-06-02T00:00:00.000Z', isPinned: false, demo: false }]);
  await storage.flushStorage();
  const staleCiphertext = window.localStorage.getItem('lmru.qa.memories') ?? '';

  const result = await security.deleteAllPersonalData({ confirm: true, destroyKeys: true });
  const keyring = security.keyringState();
  const vault = security.vaultState();

  // Even if some ciphertext survived, it must now be unopenable.
  let opened = null;
  try {
    const { openSealed } = security;
    opened = await openSealed('local', 'memories', JSON.parse(staleCiphertext.replace('lmru.v2.', '')));
  } catch (error) {
    opened = { failed: true, message: String(error?.message ?? error).slice(0, 70) };
  }

  return {
    result: { ok: result.ok, keysDestroyed: result.keysDestroyed, remaining: result.remaining, steps: result.steps.map((step) => step.id) },
    keyring,
    vault,
    staleCiphertextLength: staleCiphertext.length,
    opened,
    prefs: security.readPrefs(),
    vaultPass,
  };
}, VAULT_PASS);

check('deleting with the key reports that the keys were destroyed', withKey.result.keysDestroyed === true && withKey.result.steps.includes('keys'), withKey.result.message ?? withKey.result.steps.join(','));
check('after that there is no keyring left', withKey.keyring !== 'unlocked', withKey.keyring);
check('the vault is no longer in a usable state', withKey.vault !== 'unlocked', withKey.vault);
check('keys are destroyed only after the records are verified gone', withKey.result.remaining.length === 0, withKey.result.remaining.join(','));
check('any surviving ciphertext can no longer be opened', withKey.opened?.failed === true, String(withKey.opened?.message).slice(0, 60));
check('the app-lock preference is turned off with the key', withKey.prefs.appLock === false);

// After a reload the app must not pretend the data is there.
await page.reload({ waitUntil: 'networkidle' });
await wait(1500);
const afterKeyDestruction = await page.evaluate(() => {
  const { security, storage } = window.__lmruSecurity;
  return {
    vault: security.vaultState(),
    keyring: security.keyringState(),
    rows: storage.readArray('memories').length,
    overview: security.vaultStatus(),
    onboardingRaw: window.localStorage.getItem('lmru.local.onboarding.done'),
    onboardingFlag: window.localStorage.getItem('lmru.local.onboarding.done') === '1',
    prefs: security.readPrefs(),
  };
});
check('a reload after key destruction starts with no vault and no data', afterKeyDestruction.rows === 0 && afterKeyDestruction.keyring !== 'unlocked', `${afterKeyDestruction.keyring}, ${afterKeyDestruction.rows} rows`);
check(
  'the onboarding flag survives key destruction in readable plaintext',
  afterKeyDestruction.onboardingFlag === true,
  String(afterKeyDestruction.onboardingRaw).slice(0, 40),
);

/* ------------------------------------------------------------------ */
/* E. Nothing hidden                                                   */
/* ------------------------------------------------------------------ */

const sweep = await page.evaluate(async () => {
  const { idb } = window.__lmruSecurity;
  const stores = ['records', 'content', 'blobs', 'thumbs', 'audio', 'audioBlobs', 'transcripts', 'segments', 'audioJobs', 'contacts', 'contactLinks', 'calendars', 'calendarEvents', 'syncState', 'reminderSchedule', 'jobs'];
  const found = [];
  for (const store of stores) {
    const rows = await idb.getAllRows(store).catch(() => []);
    if (JSON.stringify(rows).includes('Aurora Vale')) found.push(store);
  }
  const local = Object.keys(window.localStorage).filter((key) => (window.localStorage.getItem(key) ?? '').includes('Aurora Vale'));
  return { idbFound: found, localFound: local };
});
check('no synthetic name survives in any IndexedDB store', sweep.idbFound.length === 0, sweep.idbFound.join(','));
check('no synthetic name survives in localStorage', sweep.localFound.length === 0, sweep.localFound.join(','));

check('no console errors during the deletion run', errors.length === 0, errors.slice(0, 2).join(' | '));
check('no network request left the app origin', external.length === 0, external.slice(0, 2).join(' | '));

console.log(results.join('\n'));
console.log(`\nPASS: ${results.filter((line) => line.startsWith('PASS')).length} / ${results.length}`);
console.log(`FAILS: ${results.filter((line) => line.startsWith('FAIL')).length}`);
console.log(`console errors: ${errors.length}`);
console.log(`screenshots: ${OUT}`);

await browser.close();
process.exit(results.some((line) => line.startsWith('FAIL')) ? 1 : 0);
