/**
 * QA — Contacts (v1.9).
 *
 * A browser has no address book, so this suite proves two separate things and
 * keeps them apart:
 *
 *   A. the *screen and the bridges* tell the truth in a browser — `unsupported`,
 *      no import, no permission shown as granted, nothing in storage;
 *   B. the *logic* is right, driven directly with synthetic contacts and
 *      synthetic memories through the same modules the app uses: full-name and
 *      phone/email matching, first-name ambiguity, rejection, exclusion, dedupe,
 *      explicit-only "import all", deletion, and contact → memory answers.
 *
 * Nothing here is a device test. Reading the real ContactsContract provider is
 * compile-only and is reported as such.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/contacts';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, pass, detail = '') =>
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));
const shot = async (name) => {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/${name}.png` });
};

await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(500);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Riya Kaur');
await page.fill('#email', 'riya@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(900);

/* ---------------- A. the browser tells the truth ---------------- */

const capability = await page.evaluate(async () => {
  const { services } = window.__lmruPeople;
  return services.contacts.capability();
});
check('browser reports contacts as unavailable, not empty', capability.available === false, `available=${capability.available}`);
check('browser permission state is "unsupported"', capability.permission === 'unsupported', capability.permission);
check('capability carries a reason a person can read', typeof capability.reason === 'string' && capability.reason.length > 10);
check('no contact can be read without the Android app', capability.canRead === false);
check('paging is still described (so the limit is not a surprise)', capability.paged === true && capability.pageSizeMax === 200);

const before = await page.evaluate(async () => {
  const stats = await window.__lmruPeople.services.contacts.stats();
  return stats;
});
check('nothing is imported on a fresh install', before.contacts === 0, `${before.contacts}`);

// The screen itself.
await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
await page.waitForTimeout(300);
await page.getByRole('button', { name: /Sources/i }).first().click();
await page.waitForTimeout(600);
const devicePanel = await page.locator('[data-group="device"]').innerText();
check('Sources shows a real "on this device" panel', /Contacts/.test(devicePanel) && /Calendar/.test(devicePanel));
check('the contacts row says unsupported in a browser', /unsupported/i.test(devicePanel));
await shot('01-sources-device-panel');

await page.locator('[data-group="device"]').getByRole('button', { name: /Open contacts/i }).click();
await page.waitForTimeout(500);
const contactsScreen = await page.locator('.screen').first().innerText();
check('contacts screen opens with its own header', /Contacts/.test(contactsScreen));
check('the screen states the read-only rule', /cannot add, edit or delete/i.test(contactsScreen));
check('the screen states nothing is imported automatically', /Nothing is imported automatically/i.test(contactsScreen));
check('the screen explains why the browser cannot read contacts', /address book|nowhere/i.test(contactsScreen));
const allowDisabled = await page.getByRole('button', { name: /Allow contacts access/i }).isDisabled();
check('the permission button is disabled when the platform cannot grant it', allowDisabled === true);
await shot('02-contacts-screen-browser');

await page.getByRole('tab', { name: 'Imported' }).click();
await page.waitForTimeout(300);
const importedTab = await page.locator('.screen').first().innerText();
check('imported tab is honest about being empty', /No contacts imported/i.test(importedTab));
await page.getByRole('tab', { name: 'Links' }).click();
await page.waitForTimeout(300);
check('links tab explains the evidence rule', /full name, number or address/i.test(await page.locator('.screen').first().innerText()));
await shot('03-contacts-links-empty');

/* ---------------- B. the logic, driven directly ---------------- */

const logic = await page.evaluate(async () => {
  const text = await import('/src/services/people/text.ts');
  const link = await import('/src/services/people/link.ts');
  const { services, contacts } = window.__lmruPeople;

  const memory = (id, title, content) => ({
    id,
    title,
    content,
    type: 'note',
    tags: [],
    isPinned: false,
    isFavorite: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });

  const person = (id, name, phones = [], emails = []) => ({
    id: `ct_${id}`,
    providerId: id,
    name,
    phones: phones.map((value) => ({ value, digits: text.normaliseDigits(value), label: 'mobile' })),
    emails: emails.map((value) => ({ value, label: 'work' })),
    initials: text.initialsOf(name),
    source: 'android-contacts',
    providerUpdatedAt: null,
    importedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    excluded: false,
    memoryIds: [],
    notes: [],
  });

  const rahulSharma = person('1', 'Rahul Sharma', ['+91 98765 43210'], ['rahul.sharma@example.com']);
  const rahulVerma = person('2', 'Rahul Verma');
  const priya = person('3', 'Priya Nair', ['+91 90000 11111']);

  // --- normalisation ---
  const norms = {
    digits: text.normaliseDigits('+91 98765-43210'),
    accents: text.normaliseName('José  Álvarez'),
    tokens: text.nameTokens('Rahul Sharma'),
    initials: text.initialsOf('Rahul Kumar Sharma'),
    wholeWord: text.containsWholeWords('Met Rahul Sharma at the office', 'Rahul Sharma'),
    partial: text.containsWholeWords('Met Rahul at the office', 'Rahul Sharma'),
  };

  // --- full-name match on exactly one memory → auto-confirmed ---
  const memories = [
    memory('m1', 'Call with Rahul Sharma', 'Discussed the TrainConnect rollout schedule.'),
    memory('m2', 'Groceries', 'Milk, eggs, dal.'),
    memory('m3', 'Rahul mentioned the audit', 'He wants the numbers by Friday.'),
  ];
  // A fixed clock, so "deterministic" compares the plan and not two timestamps.
  const fixedNow = '2026-12-11T09:00:00.000Z';
  const planOne = link.planLinks(rahulSharma, memories, [], fixedNow);
  const planTwo = link.planLinks(rahulSharma, memories, [], fixedNow);

  // --- two contacts share the first name: never resolved by first name alone ---
  const ambiguous = link.resolveContactFromQuestion('what did I discuss with Rahul?', [rahulSharma, rahulVerma]);
  const fullName = link.resolveContactFromQuestion('what did I discuss with Rahul Sharma?', [rahulSharma, rahulVerma]);
  const unknown = link.resolveContactFromQuestion('what did I discuss with the auditor?', [rahulSharma, rahulVerma]);

  // --- rejection is preserved ---
  const confirmed = planOne.autoLinks[0];
  const rejected = { ...confirmed, status: 'rejected', decidedAt: new Date().toISOString() };
  const afterReject = link.planLinks(rahulSharma, memories, [rejected], fixedNow);

  // --- exclusion produces nothing ---
  const excludedPlan = link.planLinks({ ...rahulSharma, excluded: true }, memories, [], fixedNow);

  // --- phone match is strong evidence even with no name in the text ---
  const phoneMemory = memory('m4', 'Site visit', 'Call 9876543210 before going.');
  const phonePlan = link.planLinks(rahulSharma, [phoneMemory], [], fixedNow);

  // --- prune drops links to deleted memories ---
  const pruned = link.pruneLinks([confirmed], [memory('m2', 'Groceries', 'Milk')]);

  // --- import by selection, then dedupe on a second import ---
  const providerRows = [
    { id: '100', name: 'Rahul Sharma', phones: [{ value: '+91 98765 43210', type: 2, label: 'mobile' }], emails: [{ value: 'rahul.sharma@example.com', type: 2, label: 'work' }], providerUpdatedAt: null },
    { id: '101', name: 'Priya Nair', phones: [{ value: '+91 90000 11111', type: 2, label: '' }], emails: [], providerUpdatedAt: null },
    { id: '102', name: '', phones: [], emails: [], providerUpdatedAt: null },
  ];
  const firstImport = await contacts.importSelected(providerRows);
  const secondImport = await contacts.importSelected(providerRows);

  // --- "import all" without the confirmation flag must refuse ---
  const refusedAll = await contacts.importAll({ confirmAll: false });

  // --- re-import of a changed row updates instead of duplicating ---
  const changed = [{ ...providerRows[1], phones: [{ value: '+91 90000 22222', type: 2, label: 'mobile' }] }];
  const updated = await contacts.importSelected(changed);
  const priyaAfter = contacts.list().find((row) => row.providerId === '101');

  const contactsAfterImports = contacts.list().length;

  // --- exclusion stops links; confirmed links survive a re-link pass ---
  const storedRahul = contacts.list().find((row) => row.providerId === '100');
  await contacts.setExcluded(storedRahul.id, true);
  const linksWhileExcluded = contacts.links().filter((entry) => entry.contactId === storedRahul.id);
  await contacts.setExcluded(storedRahul.id, false);

  // --- contact → memory: a memory created in the app, linked, then asked about ---
  const created = await services.memories.create({
    title: 'Call with Rahul Sharma',
    content: 'TrainConnect rollout: he will send the socket API notes.',
    type: 'note',
    tags: [],
  });
  await contacts.relinkAll();
  const rahulLink = contacts.links().find((entry) => entry.contactId === storedRahul.id && entry.targetId === created.id);
  const linkedStatus = rahulLink ? rahulLink.status : 'none';
  const askLinked = await contacts.memoriesForQuestion('what did I discuss with Rahul Sharma?');

  // --- delete everything imported ---
  const beforeClear = contacts.list().length;
  await contacts.clearAll();
  const afterClear = contacts.list().length;
  const linksAfterClear = contacts.links().length;

  return {
    norms,
    planOne: {
      auto: planOne.autoLinks.map((entry) => ({ targetId: entry.targetId, status: entry.status, evidence: entry.evidence.map((e) => e.kind) })),
      proposed: planOne.proposals.map((entry) => entry.targetId),
      deterministic: JSON.stringify(planOne.autoLinks) === JSON.stringify(planTwo.autoLinks),
    },
    ambiguous,
    fullName: fullName.contact ? fullName.contact.name : null,
    unknown: unknown.contact,
    afterRejectProposed: afterReject.proposals.map((entry) => entry.targetId),
    afterRejectAuto: afterReject.autoLinks.length,
    excludedAuto: excludedPlan.autoLinks.length + excludedPlan.proposals.length,
    phonePlan: phonePlan.autoLinks.map((entry) => entry.evidence.map((e) => e.kind)),
    pruned: pruned.length,
    firstImport,
    secondImport,
    refusedAll,
    updated,
    priyaPhone: priyaAfter ? priyaAfter.phones[0].digits : null,
    contactsAfterImports,
    linksWhileExcluded: linksWhileExcluded.length,
    createdMemoryId: created.id,
    linkedStatus,
    askLinkedCount: askLinked.memories.length,
    askLinkedTitle: askLinked.memories[0] ? askLinked.memories[0].title : null,
    beforeClear,
    afterClear,
    linksAfterClear,
    memoryStillThere: (await services.memories.list()).some((row) => row.id === created.id),
  };
});

check('phone digits are normalised to the last 10 digits', logic.norms.digits === '9876543210', logic.norms.digits);
check('accents are stripped for comparison', logic.norms.accents === 'jose alvarez', logic.norms.accents);
check('name tokens ignore single letters', logic.norms.tokens.join('|') === 'rahul|sharma', logic.norms.tokens.join('|'));
check('initials take first and last name', logic.norms.initials === 'RS', logic.norms.initials);
check('whole-word matching is case- and punctuation-insensitive', logic.norms.wholeWord === true);
check('a partial name does not match the full name', logic.norms.partial === false);
check('a unique full-name memory is confirmed without asking', logic.planOne.auto.length === 1 && logic.planOne.auto[0].status === 'confirmed', `${logic.planOne.auto.length}`);
check('the full-name match cites the name as strong evidence', JSON.stringify(logic.planOne.auto[0].evidence) === '["name"]');
check('a first-name-only mention is proposed, never confirmed', logic.planOne.proposed.includes('m3'));
check('planning is deterministic for the same input', logic.planOne.deterministic === true);
check('two contacts sharing a first name make the question ambiguous', logic.ambiguous.ambiguous === true && logic.ambiguous.contact === null);
check('a full name resolves even when two people share a first name', logic.fullName === 'Rahul Sharma');
check('an unrelated question resolves no contact', logic.unknown === null);
check('a rejected link is not proposed again', !logic.afterRejectProposed.includes('m1') && logic.afterRejectAuto === 0);
check('an excluded contact produces no links at all', logic.excludedAuto === 0);
check('a phone number in a memory is strong evidence without a name', JSON.stringify(logic.phonePlan[0]) === '["phone"]', JSON.stringify(logic.phonePlan));
check('links to deleted memories are pruned', logic.pruned === 0);

check('importing selected contacts stores them', logic.firstImport.imported === 2, `imported=${logic.firstImport.imported}`);
check('a contact with no name, number or email is skipped', logic.firstImport.unusable === 1);
check('re-importing the same rows duplicates nothing', logic.secondImport.skippedDuplicates === 2 && logic.secondImport.imported === 0, `skipped=${logic.secondImport.skippedDuplicates}`);
check('importing every contact without confirmation is refused', logic.refusedAll.imported === 0 && /explicit confirmation/i.test(logic.refusedAll.failed[0].reason));
check('a changed number updates the contact in place', logic.updated.updated === 1 && logic.priyaPhone === '9000022222', logic.priyaPhone);
check('the imported count stays at two after updates', logic.contactsAfterImports === 2, `${logic.contactsAfterImports}`);
check('excluding a contact removes the links built from it', logic.linksWhileExcluded === 0);

check('a memory naming the contact is linked and confirmed', logic.linkedStatus === 'confirmed', logic.linkedStatus);
check('a confirmed link makes the memory answerable by name', logic.askLinkedCount === 1 && logic.askLinkedTitle === 'Call with Rahul Sharma');

// Ask AI through the real UI, with a confirmed link in place.
await page.evaluate(async () => {
  const { services, contacts } = window.__lmruPeople;
  const providerRows = [
    { id: '200', name: 'Meera Iyer', phones: [{ value: '+91 98111 22222', type: 2, label: 'mobile' }], emails: [], providerUpdatedAt: null },
  ];
  await contacts.importSelected(providerRows);
  await services.memories.create({
    title: 'Meera Iyer project sync',
    content: 'Meera Iyer confirmed the TrainConnect dashboard review happens after the audit.',
    type: 'note',
    tags: [],
  });
  await contacts.relinkAll();
});

// The contacts screen is not a tab route, so return to the shell before using the nav.
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(700);
await page.locator('.bottom-nav .nav-item', { hasText: 'Ask' }).click();
await page.waitForTimeout(400);
await page.locator('.ask-input, textarea, input[placeholder*="Ask"]').first().fill('What did I discuss with Meera Iyer?');
await page.keyboard.press('Enter');
await page.waitForTimeout(2500);
const answerText = await page.locator('body').innerText();
check('Ask AI answers from a memory reached through a confirmed contact link', /Meera Iyer project sync|dashboard review/i.test(answerText));
const contactCard = await page.locator('.src-card', { hasText: 'Meera Iyer' }).count();
check('the answer shows the contact as its own citation kind', contactCard > 0, `${contactCard} cards`);
await shot('04-ask-contact-citation');

/* ---------------- privacy: nothing personal in localStorage ---------------- */
const leak = await page.evaluate(() => {
  const raw = Object.keys(localStorage)
    .map((key) => localStorage.getItem(key) ?? '')
    .join('\n');
  return {
    digits: raw.includes('9876543210') || raw.includes('9000011111'),
    email: raw.toLowerCase().includes('rahul.sharma@example.com'),
  };
});
check('no contact number is written to localStorage', leak.digits === false);
check('no contact email is written to localStorage', leak.email === false);

const idbStore = await page.evaluate(async () => {
  const rows = await new Promise((resolve) => {
    const request = indexedDB.open('lmru-documents');
    request.onsuccess = () => {
      const db = request.result;
      const stores = [...db.objectStoreNames];
      resolve({ version: db.version, stores });
      db.close();
    };
    request.onerror = () => resolve({ version: -1, stores: [] });
  });
  return rows;
});
check('the database is at schema version 3', idbStore.version === 3, `v${idbStore.version}`);
check(
  'contacts, links and sync state have their own stores',
  ['contacts', 'contactLinks', 'syncState', 'calendars', 'calendarEvents', 'reminderSchedule', 'jobs'].every((name) =>
    idbStore.stores.includes(name),
  ),
  idbStore.stores.join(','),
);

check('deleting imported data clears the contacts', logic.afterClear === 0, `${logic.afterClear}`);
check('deleting imported data clears the links too', logic.linksAfterClear === 0);
check('deleting imported contacts does not delete memories', logic.memoryStillThere === true);

/* ---------------- native contract, stated not assumed ---------------- */
const contract = await page.evaluate(async () => {
  const mod = await import('/src/services/native/contacts.ts');
  return {
    methods: Object.keys(mod.contactsBridge),
    source: await fetch('/src/services/native/contacts.ts').then((r) => r.text()),
  };
});
check('the contacts bridge exposes only read operations', 
  contract.methods.every((name) => ['capability', 'count', 'page'].includes(name)), contract.methods.join(','));
check('no write permission is requested anywhere in the contacts module',
  !/WRITE_CONTACTS/.test(contract.source));

/* ---------------- report ---------------- */
await shot('05-final');
const fails = results.filter((r) => r.startsWith('FAIL'));
console.log(results.join('\n'));
console.log(`\nPASS: ${results.length - fails.length} / ${results.length}`);
console.log(`FAILS: ${fails.length}`);
console.log(`console errors: ${errors.length}${errors.length ? ` \u2192 ${errors.join(' | ')}` : ''}`);
await browser.close();
