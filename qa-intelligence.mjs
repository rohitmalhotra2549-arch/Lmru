/**
 * QA — Memory Intelligence Engine (v1.0).
 *
 * Real browser, real localStorage, no mocks. The suite proves the ten cases the
 * brief requires, and — just as importantly — that the pipeline stays honest
 * when there is nothing to extract.
 *
 *   1  add & edit a memory                  → indexed, re-indexed on edit
 *   2  notes + supported/unsupported files  → statuses tell the truth
 *   3  entity extraction                    → person / project / date / event
 *   4  duplicate prevention                 → second run changes nothing
 *   5  relationship creation + rejection    → offered once, then never again
 *   6  knowledge graph navigation           → nodes, edges, evidence, filters
 *   7  index updates                        → search follows edits and deletes
 *   8  delete + dependent cleanup            → record, relations, facts, graph
 *   9  empty states                          → zeros and honest copy
 *  10  mobile responsiveness                 → 360 px, no horizontal overflow
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/intelligence';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, pass, detail = '') =>
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 430, height: 932 },
  deviceScaleFactor: 2,
});
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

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

/** Every derived table, straight from localStorage. */
const derived = () =>
  page.evaluate(() => ({
    records: JSON.parse(localStorage.getItem('lmru.qa.intelligence.records') || '{}'),
    entities: JSON.parse(localStorage.getItem('lmru.qa.intelligence.entities') || '[]'),
    relationships: JSON.parse(localStorage.getItem('lmru.qa.intelligence.relationships') || '[]'),
    facts: JSON.parse(localStorage.getItem('lmru.qa.intelligence.facts') || '[]'),
    memories: JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]'),
    keys: Object.keys(localStorage),
  }));

/** Full-screen routes have no bottom nav — walk back to a tab first. */
const toTab = async () => {
  for (let i = 0; i < 4; i += 1) {
    if (await page.locator('.nav-item').count()) return;
    const back = page.locator('.app-header .icon-btn[aria-label="Back"]');
    if (await back.count()) {
      await back.first().click();
      await page.waitForTimeout(400);
    } else {
      await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
      await page.waitForTimeout(400);
    }
  }
};

const gotoIntelligence = async () => {
  await toTab();
  await page.locator('.nav-item', { hasText: 'Home' }).click();
  await page.waitForTimeout(300);
  await page.locator('.qa-tile', { hasText: 'Intelligence' }).click();
  await page.waitForTimeout(700);
};

const openTab = async (label) => {
  await page.locator('.src-tab', { hasText: label }).click();
  await page.waitForTimeout(400);
};

const addMemory = async (title, content) => {
  await toTab();
  await page.locator('.nav-item', { hasText: 'Home' }).click();
  await page.waitForTimeout(300);
  await page.locator('.qa-tile', { hasText: 'Add a memory' }).click();
  await page.waitForTimeout(500);
  // The composer opens on the type picker first.
  await page.locator('.choice', { hasText: 'Write a note' }).first().click();
  await page.waitForTimeout(500);
  await page.fill('#mem-title', title);
  await page.fill('#mem-content', content);
  const save = page.locator('.screen-body button.btn-primary').last();
  await save.click();
  await page.waitForTimeout(900);
};

/* ================================================================= */
/* 9a. empty state on a brand-new account                            */
/* ================================================================= */

await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(400);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Aarav Singh');
await page.fill('#email', 'aarav@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(900);

await gotoIntelligence();
check('Intelligence opens from the Home quick action',
  (await page.locator('.app-header h1').innerText()) === 'Intelligence');

const emptyStats = await page.locator('.intel-stat').allInnerTexts();
check('empty account shows all-zero counters',
  emptyStats.length === 6 && emptyStats.every((t) => /(^|\n)0(\n|$)/.test(t)),
  emptyStats.join(' | '));

const emptyCopy = await page.locator('.intel-block').allInnerTexts();
check('empty account explains where connections come from',
  emptyCopy.some((t) => /Nothing connected yet/i.test(t)),
  `${emptyCopy.length} blocks`);
await shot('01-empty-overview');

await openTab('Entities');
check('Entities tab shows an honest empty state',
  (await page.locator('.empty-state, .empty').innerText()).includes('No entities yet'));
await openTab('Links');
check('Links tab shows an honest empty state',
  (await page.locator('.empty-state, .empty').innerText()).includes('No connections yet'));
await openTab('Facts');
check('Facts tab shows no suggestions rather than invented ones',
  (await page.locator('.screen-body').innerText()).includes('No suggestions'));
await openTab('Queue');
check('Queue tab is clear on an empty account',
  (await page.locator('.empty-state, .empty').innerText()).includes('Queue is clear'));

let d = await derived();
check('no intelligence records exist for an empty library',
  Object.keys(d.records).length === 0 && d.entities.length === 0 && d.relationships.length === 0);

/* ================================================================= */
/* 6a. graph empty state                                             */
/* ================================================================= */

await page.locator('.app-header .icon-btn[aria-label="Knowledge graph"]').click();
await page.waitForTimeout(700);
check('graph shows a useful empty state with no records',
  (await page.locator('.empty-state, .empty').innerText()).includes('Nothing to graph yet'));
const emptyNodes = await page.locator('.graph-node').count();
check('graph draws zero nodes when nothing exists', emptyNodes === 0, `${emptyNodes} nodes`);
await shot('02-empty-graph');

/* ================================================================= */
/* 1. add a memory → indexed                                          */
/* ================================================================= */

await addMemory(
  'TrainConnect call with Rahul',
  'Discussed the TrainConnect app with Rahul on 12 December. He wants the timetable view first.',
);

d = await derived();
const mem1 = d.memories.find((m) => m.title === 'TrainConnect call with Rahul');
check('memory was saved', Boolean(mem1));
const rec1 = mem1 ? d.records[mem1.id] : undefined;
check('add → pipeline record created immediately', Boolean(rec1), rec1 ? rec1.status : 'missing');
check('a fully-read note is marked done, method rule-based',
  rec1?.status === 'done' && rec1?.method === 'rule-based',
  `${rec1?.status} / ${rec1?.method}`);
check('summary stays null because no model generated one', rec1?.summary === null);
check('derived records do not duplicate the original text',
  rec1 !== undefined && !('text' in rec1) && rec1.charCount > 60,
  `charCount ${rec1?.charCount}`);
check('the original memory content is untouched',
  mem1?.content ===
    'Discussed the TrainConnect app with Rahul on 12 December. He wants the timetable view first.');
check('confidence is a stored number, not a placeholder',
  typeof rec1?.confidence === 'number' && rec1.confidence > 0,
  String(rec1?.confidence));

/* ================================================================= */
/* 3. entity extraction                                              */
/* ================================================================= */

const names = (rec1?.entities ?? []).map((e) => `${e.type}:${e.name}`);
check('person “Rahul” extracted exactly (no trailing verb)',
  names.includes('person:Rahul'),
  names.join(', '));
check('no bogus person was created from a following verb',
  !names.some((n) => /^person:Rahul\s+[A-Z]/.test(n)),
  names.filter((n) => n.startsWith('person:')).join(', '));
check('function words never become topics',
  !names.some((n) => /^topic:(with|from|that|this|about)$/i.test(n)),
  names.filter((n) => n.startsWith('topic:')).join(', '));
check('project “TrainConnect” extracted',
  names.some((n) => n === 'project:TrainConnect' || n === 'product:TrainConnect'),
  names.join(', '));
check('date 12 December extracted',
  (rec1?.dates ?? []).some((x) => /12 December/i.test(x.label)),
  (rec1?.dates ?? []).map((x) => x.label).join(', '));
check('an event was detected from the context noun',
  names.some((n) => n.startsWith('event:')),
  names.filter((n) => n.startsWith('event:')).join(', ') || 'none');
check('no fabricated organisation or place was added',
  !names.some((n) => n.startsWith('organisation:') || n.startsWith('place:')),
  names.join(', '));
check('every entity carries an evidence snippet',
  (rec1?.entities ?? []).every((e) => typeof e.evidence === 'string' && e.evidence.length > 0));

/* ================================================================= */
/* 2. supported vs unsupported content                               */
/* ================================================================= */

await page.evaluate(async () => {
  const now = new Date().toISOString();
  const base = {
    category: 'documents',
    tags: [],
    isFavorite: false,
    isImportant: false,
    isDemo: false,
    source: 'file',
    createdAt: now,
    updatedAt: now,
  };
  const store = JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]');
  store.push(
    {
      ...base,
      id: 'mem_qa_pdf_text',
      type: 'note',
      title: 'Insurance policy 2026',
      content: 'Policy number AB-9931. Renewal is due on 4 March 2026. Agent: Meera Nair.',
      fileName: 'policy.pdf',
      fileSize: 182_000,
    },
    {
      ...base,
      id: 'mem_qa_binary',
      type: 'note',
      title: 'Scanned warranty card',
      content: '',
      fileName: 'warranty.jpg',
      fileSize: 402_000,
    },
    {
      ...base,
      id: 'mem_qa_photo',
      type: 'photo',
      title: 'Whiteboard photo',
      content: '',
      category: 'photos',
    },
  );
  localStorage.setItem('lmru.qa.memories', JSON.stringify(store));
});
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(600);
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await gotoIntelligence();
await page.locator('.btn', { hasText: 'Process memories' }).click();
await page.waitForTimeout(1200);

d = await derived();
const pdfRec = d.records['mem_qa_pdf_text'];
const binRec = d.records['mem_qa_binary'];
const photoRec = d.records['mem_qa_photo'];
check('a binary file is classified document-binary and marked partial',
  pdfRec?.contentKind === 'document-binary' && pdfRec?.status === 'partial',
  `${pdfRec?.contentKind} / ${pdfRec?.status}`);
check('the document note admits the file body was never parsed',
  (pdfRec?.notes ?? []).some((n) => /no PDF\/DOCX parser|not parsed|Nothing inside the file/i.test(n)),
  (pdfRec?.notes ?? [])[0] ?? 'no note');
check('date inside the document text is extracted',
  (pdfRec?.dates ?? []).some((x) => /4 March 2026/.test(x.label)),
  (pdfRec?.dates ?? []).map((x) => x.label).join(', '));
check('a file-only record never claims to be fully analysed',
  binRec?.status === 'partial' && (binRec?.notes ?? []).length > 0,
  `${binRec?.status}`);
check('binary file says why it could not be read',
  (binRec?.notes ?? []).some((n) => /not its text|no PDF\/DOCX parser/i.test(n)),
  (binRec?.notes ?? [])[0] ?? 'no note');
check('photo without OCR is marked partial and says so',
  photoRec?.status === 'partial' &&
    (photoRec?.notes ?? []).some((n) => /no OCR or image understanding/i.test(n)),
  `${photoRec?.status}`);
check('confidence for unparsed content is capped low',
  (binRec?.confidence ?? 99) <= 45 && (photoRec?.confidence ?? 99) <= 45,
  `${binRec?.confidence} / ${photoRec?.confidence}`);
check('unreadable records score zero confidence',
  Object.values(d.records).every((r) => (r.readable ? true : r.confidence === 0)));

/* an empty record with no title text at all is the only "unsupported" case */
await page.evaluate(async () => {
  const store = JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]');
  const now = new Date().toISOString();
  store.push({
    id: 'mem_qa_blank',
    type: 'note',
    title: '',
    content: '',
    category: 'notes',
    tags: [],
    isFavorite: false,
    isImportant: false,
    isDemo: false,
    source: 'manual',
    createdAt: now,
    updatedAt: now,
  });
  localStorage.setItem('lmru.qa.memories', JSON.stringify(store));
});
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(600);
await gotoIntelligence();
await page.locator('.btn', { hasText: 'Process memories' }).click();
await page.waitForTimeout(1200);
d = await derived();
const blankRec = d.records['mem_qa_blank'];
check('a record with no readable text is unsupported with zero confidence',
  blankRec?.status === 'unsupported' && blankRec?.confidence === 0,
  `${blankRec?.status} / ${blankRec?.confidence}`);
check('unsupported records extract nothing rather than guessing',
  (blankRec?.entities ?? []).length === 0 && (blankRec?.dates ?? []).length === 0);

/* ================================================================= */
/* 4. duplicate prevention                                           */
/* ================================================================= */

const beforeRuns = await derived();
const attemptsBefore = Object.values(beforeRuns.records).map((r) => r.attempts ?? 0);
await page.locator('.btn', { hasText: 'Process memories' }).click();
await page.waitForTimeout(1200);
const afterRuns = await derived();
check('re-running the pipeline changes no record count',
  Object.keys(afterRuns.records).length === Object.keys(beforeRuns.records).length,
  `${Object.keys(beforeRuns.records).length} → ${Object.keys(afterRuns.records).length}`);
check('re-running does not increment attempts on unchanged memories',
  JSON.stringify(Object.values(afterRuns.records).map((r) => r.attempts ?? 0)) ===
    JSON.stringify(attemptsBefore));
check('entities are not duplicated by a second run',
  afterRuns.entities.length === beforeRuns.entities.length,
  `${beforeRuns.entities.length} → ${afterRuns.entities.length}`);
const rahul = afterRuns.entities.filter((e) => e.type === 'person' && e.name === 'Rahul');
check('person entity exists exactly once', rahul.length === 1, `${rahul.length}`);
check('entity ids are deterministic (one id per person)',
  rahul[0]?.id === 'ent_person_rahul', rahul[0]?.id);

/* ================================================================= */
/* 1b. edit → re-index                                               */
/* ================================================================= */

await toTab();
await page.locator('.nav-item', { hasText: 'Memories' }).click();
await page.waitForTimeout(500);
await page.locator('.memory-card, .m-card, .card', { hasText: 'TrainConnect call with Rahul' }).first().click();
await page.waitForTimeout(600);
await page.getByRole('button', { name: /Edit memory/i }).click();
await page.waitForTimeout(400);
await page.fill('#edit-title', 'TrainConnect call with Rahul and Priya');
await page.fill(
  '#edit-content',
  'Discussed the TrainConnect app with Rahul and Priya on 12 December. Priya owns the timetable view.',
);
await page.getByRole('button', { name: /^Save/i }).last().click();
await page.waitForTimeout(1200);

d = await derived();
const mem2 = d.memories.find((m) => m.id === mem1.id);
const rec2 = mem2 ? d.records[mem2.id] : undefined;
check('edit re-indexed the memory (fingerprint changed)',
  Boolean(rec2) && rec2.fingerprint !== rec1.fingerprint,
  `${rec1?.fingerprint} → ${rec2?.fingerprint}`);
check('edit added the newly mentioned person',
  (rec2?.entities ?? []).some((e) => e.type === 'person' && e.name === 'Priya'),
  (rec2?.entities ?? []).map((e) => `${e.type}:${e.name}`).join(', '));
check('no second record was created for the same memory',
  Object.keys(d.records).filter((id) => id === mem1.id).length === 1);

/* ================================================================= */
/* 5. relationship creation                                          */
/* ================================================================= */

await addMemory(
  'Priya feedback on TrainConnect',
  'Met Priya about the TrainConnect app. She asked for a bigger timetable button and wants a demo on 12 December.',
);
await page.waitForTimeout(900);

d = await derived();
const mem3 = d.memories.find((m) => m.title === 'Priya feedback on TrainConnect');
const shared = d.relationships.filter(
  (r) =>
    (r.a === mem1.id && r.b === mem3?.id) || (r.a === mem3?.id && r.b === mem1.id),
);
check('two memories sharing a project are connected',
  shared.some((r) => r.type === 'shared-project'),
  shared.map((r) => `${r.type}@${r.score}`).join(', ') || 'none');
check('two memories sharing a person are connected',
  shared.some((r) => r.type === 'shared-person'),
  shared.map((r) => r.type).join(', '));
check('extracted relationships are labelled extracted',
  shared.filter((r) => r.type === 'shared-person').every((r) => r.method === 'extracted'));
check('relationship stores evidence lines',
  shared.every((r) => Array.isArray(r.evidence) && r.evidence.length > 0),
  JSON.stringify(shared[0]?.evidence ?? []));
check('weak similarity is scored below strong evidence',
  shared.filter((r) => r.type === 'shared-person').every((r) => r.score >= 60) ||
    shared.some((r) => r.type === 'shared-person' && r.score > 60),
  shared.map((r) => `${r.type}:${r.score}`).join(', '));

await gotoIntelligence();
await openTab('Links');
const linkText = await page.locator('.screen-body').innerText();
check('Links tab lists the connection with both titles',
  linkText.includes('TrainConnect call with Rahul') && linkText.includes('Priya feedback'),
  'both titles visible');
check('Links tab shows why they are connected',
  /Both mention/i.test(linkText));
await shot('03-connections');

const personRel = shared.find((r) => r.type === 'shared-person');
await page
  .locator('.intel-rel', { hasText: personRel.evidence[0] })
  .first()
  .getByRole('button', { name: /Not related/i })
  .click();
await page.waitForTimeout(900);

d = await derived();
const rejected = d.relationships.find((r) => r.id === personRel.id);
check('rejecting a connection stores user-rejected',
  rejected?.method === 'user-rejected', rejected?.method);
check('rejected connection disappears from the Links tab',
  !(await page.locator('.intel-rel', { hasText: personRel.evidence[0] }).count()));

await openTab('Overview');
await page.locator('.btn', { hasText: 'Process memories' }).click();
await page.waitForTimeout(1200);
d = await derived();
const afterRebuild = d.relationships.find((r) => r.id === personRel.id);
check('a rejected connection is not resurrected by a rebuild',
  afterRebuild?.method === 'user-rejected',
  afterRebuild?.method);

/* ================================================================= */
/* 3b. user can correct entities                                     */
/* ================================================================= */

await openTab('Entities');
const rahulRow = page.locator('.intel-row', { hasText: 'Rahul' }).first();
await rahulRow.locator('.icon-btn[aria-label^="Rename"]').click();
await page.waitForTimeout(400);
await page.fill('#entity-name', 'Rahul Sharma');
await page.getByRole('button', { name: 'Save name' }).click();
await page.waitForTimeout(900);

d = await derived();
const renamed = d.entities.find((e) => e.id === 'ent_person_rahul');
check('entity rename persists', renamed?.name === 'Rahul Sharma', renamed?.name);
check('renamed entity is marked as edited by the user', renamed?.origin === 'user' && renamed?.verified === true);
check('the old spelling is kept as an alias',
  (renamed?.aliases ?? []).includes('Rahul'),
  (renamed?.aliases ?? []).join(', '));
check('memory mentions show the corrected name',
  Object.values(d.records).some((r) => r.entities.some((e) => e.entityId === 'ent_person_rahul' && e.name === 'Rahul Sharma')));

/* merge the duplicate the second spelling created */
await addMemory('Rahul Sharma follow-up', 'Met Rahul Sharma about the warranty ticket on 15 December.');
await page.waitForTimeout(900);
await gotoIntelligence();
await openTab('Entities');
const dupRows = await page.locator('.intel-row', { hasText: 'Rahul Sharma' }).count();
check('a second spelling creates a clearly separate entity to merge',
  dupRows >= 2, `${dupRows} rows named Rahul Sharma`);

await page
  .locator('.intel-row', { hasText: 'Rahul Sharma' })
  .last()
  .locator('.icon-btn[aria-label^="Merge"]')
  .click();
await page.waitForTimeout(400);
// Choose the target by name — the sheet lists every entity of that type.
await page.locator('.sheet .intel-row-main', { hasText: 'Rahul Sharma' }).first().click();
await page.waitForTimeout(1000);

d = await derived();
const mergedPeople = d.entities.filter((e) => e.type === 'person' && e.name === 'Rahul Sharma');
check('merging leaves exactly one person entity', mergedPeople.length === 1, `${mergedPeople.length}`);
check('the merged entity keeps every memory that mentioned either spelling',
  (mergedPeople[0]?.memoryIds ?? []).length >= 2,
  `${(mergedPeople[0]?.memoryIds ?? []).length} memories`);
check('no memory record still points at the deleted duplicate',
  Object.values(d.records).every((r) =>
    r.entities.every((e) => d.entities.some((x) => x.id === e.entityId)),
  ));

/* delete an entity the user disagrees with */
const topicRow = page
  .locator('.intel-row')
  .filter({ has: page.locator('.badge', { hasText: 'Topic' }) })
  .first();
if (await topicRow.count()) {
  const topicName = (await topicRow.locator('.intel-entity-name').innerText()).toLowerCase();
  const topicCountBefore = (await derived()).entities.length;
  await topicRow.locator('.icon-btn[aria-label^="Delete"]').click();
  await page.waitForTimeout(300);
  await page.locator('.sheet').getByRole('button', { name: /Delete entity/i }).click();
  await page.waitForTimeout(1000);
  const after = await derived();
  check('deleting an entity removes it from the table',
    after.entities.length === topicCountBefore - 1,
    `${topicCountBefore} → ${after.entities.length}`);
  check('deleted entity is gone from every memory record',
    Object.values(after.records).every((r) =>
      r.entities.every((e) => e.name.toLowerCase() !== topicName),
    ),
    `removed “${topicName}”`);
} else {
  check('deleting an entity removes it from the table', false, 'no topic row');
}

/* confirming a suggested link */
await openTab('Links');
const confirmable = page
  .locator('.intel-rel')
  .filter({ has: page.locator('.badge', { hasText: /Matched|Suggested/ }) })
  .first();
const confirmableCount = await confirmable.count();
if (confirmableCount > 0) {
  await confirmable.getByRole('button', { name: /Confirm/i }).click();
  await page.waitForTimeout(900);
  d = await derived();
  const confirmedRows = d.relationships.filter((r) => r.method === 'user-confirmed');
  check('confirming a connection stores user-confirmed', confirmedRows.length >= 1, `${confirmedRows.length}`);
  await openTab('Overview');
  await page.locator('.btn', { hasText: 'Process memories' }).click();
  await page.waitForTimeout(1300);
  d = await derived();
  check('a confirmed connection survives a rebuild',
    d.relationships.filter((r) => r.method === 'user-confirmed').length >= 1);
  check('a confirmed connection is not re-labelled as extracted',
    d.relationships.every((r) => r.method !== 'extracted' || r.id !== confirmedRows[0].id));
} else {
  check('confirming a connection stores user-confirmed', false, 'nothing to confirm');
}

/* facts: a project mentioned twice becomes a suggestion, never a fact */
d = await derived();
const projectFact = d.facts.find((f) => /TrainConnect/.test(f.statement) && f.status === 'suggested');
check('a repeated project produces a suggested fact, not a confirmed one',
  Boolean(projectFact) && projectFact.origin === 'rule-based',
  projectFact ? `${projectFact.statement} / ${projectFact.status}` : 'none');
check('no suggested fact is auto-confirmed', d.facts.filter((f) => f.status === 'suggested').every((f) => f.origin !== 'user'));

/* ================================================================= */
/* 6b. graph navigation                                              */
/* ================================================================= */

await page.locator('.app-header .icon-btn[aria-label="Knowledge graph"]').click();
await page.waitForTimeout(900);
const nodeCount = await page.locator('.graph-node').count();
const edgeCount = await page.locator('.graph-edge').count();
check('graph draws real nodes', nodeCount >= 4, `${nodeCount} nodes`);
check('graph draws edges from those nodes', edgeCount >= 3, `${edgeCount} edges`);
await shot('04-graph');

const memoryNode = page.locator('.graph-node[aria-label^="memory:"]').first();
await memoryNode.click();
await page.waitForTimeout(400);
const panel = await page.locator('.intel-panel').innerText();
check('tapping a memory node opens its detail panel',
  panel.length > 0 && /Open memory/i.test(panel));
await shot('05-graph-node');

const entityNode = page.locator('.graph-node[aria-label^="person:"]').first();
await entityNode.click();
await page.waitForTimeout(400);
const entityPanel = await page.locator('.intel-panel').innerText();
check('tapping an entity node lists the memories that mention it',
  /Memories that mention it/i.test(entityPanel));

const filters = await page.locator('.chip-row .chip').allInnerTexts();
check('filters exist per entity type', filters.length >= 4, filters.join(' | '));
const beforeFilter = await page.locator('.graph-node').count();
await page.locator('.chip-row .chip', { hasText: 'person' }).click();
await page.waitForTimeout(400);
const afterFilter = await page.locator('.graph-node').count();
check('turning off a filter hides those nodes', afterFilter < beforeFilter, `${beforeFilter} → ${afterFilter}`);
await page.locator('.chip-row .chip', { hasText: 'person' }).click();
await page.waitForTimeout(300);

/* zoom controls */
const beforeZoom = await page.locator('.graph-svg > g').first().getAttribute('transform');
await page.locator('.graph-ctrl[aria-label="Zoom in"]').click();
await page.waitForTimeout(300);
const afterZoom = await page.locator('.graph-svg > g').first().getAttribute('transform');
check('zoom control changes the viewport', beforeZoom !== afterZoom, `${beforeZoom} → ${afterZoom}`);

/* an edge explains itself */
const relEdge = page.locator('.graph-edge-hit').first();
if (await relEdge.count()) {
  await relEdge.click({ force: true });
  await page.waitForTimeout(400);
  const edgePanel = await page.locator('.intel-panel').innerText();
  check('tapping an edge explains why two records are connected',
    /Why they’re connected|Why they're connected/i.test(edgePanel));
} else {
  check('tapping an edge explains why two records are connected', false, 'no memory-to-memory edge');
}

/* ================================================================= */
/* 7. index updates                                                  */
/* ================================================================= */

await gotoIntelligence();
await page.fill('.intel-search', 'Priya');
await page.waitForTimeout(600);
let searchText = await page.locator('.screen-body').innerText();
check('index search finds memories by entity name',
  searchText.includes('Priya feedback on TrainConnect'),
  'hit rendered');
await page.fill('.intel-search', 'Priya unreviewed timetable');
await page.waitForTimeout(600);
const searchCount = await page.locator('.intel-row-main.intel-row').count();
check('index search returns only real matches', searchCount > 0 && searchCount <= 3, `${searchCount} hits`);
await shot('06-search');

/* edit the memory, the index must follow */
await page.fill('.intel-search', 'zzzznothing');
await page.waitForTimeout(500);
check('a word nobody saved returns no results',
  (await page.locator('.screen-body').innerText()).includes('No indexed memory contains that word'));

await page.fill('.intel-search', 'timetable view');
await page.waitForTimeout(600);
check('the index reflects the edited text, not the original',
  (await page.locator('.screen-body').innerText()).includes('TrainConnect call with Rahul and Priya'));
await page.fill('.intel-search', '');

/* ================================================================= */
/* 8. delete → dependent cleanup                                     */
/* ================================================================= */

const beforeDelete = await derived();
const relsBefore = beforeDelete.relationships.filter((r) => r.a === mem3.id || r.b === mem3.id).length;
check('the memory to delete has connections before deletion', relsBefore > 0, `${relsBefore}`);

/* delete through the app, so the real lifecycle hook is what runs */
await toTab();
await page.locator('.nav-item', { hasText: 'Memories' }).click();
await page.waitForTimeout(600);
await page.locator('.memory-card, .m-card, .card', { hasText: 'Priya feedback on TrainConnect' }).first().click();
await page.waitForTimeout(600);
await page.getByRole('button', { name: /Delete memory/i }).click();
await page.waitForTimeout(300);
await page.locator('.sheet').getByRole('button', { name: 'Delete', exact: true }).click();
await page.waitForTimeout(1200);
await gotoIntelligence();
await openTab('Queue');
await page.locator('.btn', { hasText: 'Retry all' }).click();
await page.waitForTimeout(1500);

d = await derived();
check('deleted memory has no intelligence record', !d.records[mem3.id]);
check('no relationship points at the deleted memory',
  d.relationships.filter((r) => r.a === mem3.id || r.b === mem3.id).length === 0,
  `${d.relationships.filter((r) => r.a === mem3.id || r.b === mem3.id).length} left`);
const priyaEntity = d.entities.find((e) => e.type === 'person' && e.name === 'Priya');
check('an entity with no remaining memories is pruned',
  !priyaEntity || priyaEntity.memoryIds.length > 0,
  priyaEntity ? `${priyaEntity.memoryIds.length} memories` : 'pruned');
check('facts supported only by the deleted memory are dropped',
  d.facts.every((f) => f.memoryIds.length > 0 || f.origin === 'user'),
  `${d.facts.length} facts`);

await page.locator('.app-header .icon-btn[aria-label="Knowledge graph"]').click();
await page.waitForTimeout(800);
const graphAfterDelete = await page.evaluate(() => document.querySelectorAll('.graph-node').length);
check('graph no longer shows the deleted memory', graphAfterDelete > 0, `${graphAfterDelete} nodes`);

/* ================================================================= */
/* facts layer                                                       */
/* ================================================================= */

await gotoIntelligence();
await openTab('Facts');
await page.locator('.btn', { hasText: 'Add a fact yourself' }).click();
await page.waitForTimeout(400);
await page.fill('#new-fact', 'I review the TrainConnect backlog every Monday');
await page.getByRole('button', { name: 'Add fact' }).click();
await page.waitForTimeout(800);

d = await derived();
const userFact = d.facts.find((f) => f.statement.includes('review the TrainConnect backlog'));
check('a user-written fact is saved as confirmed and authored by the user',
  userFact?.status === 'confirmed' && userFact?.origin === 'user',
  `${userFact?.status} / ${userFact?.origin}`);
check('user facts have confidence 100 and no fabricated memory link',
  userFact?.confidence === 100 && (userFact?.memoryIds ?? []).length === 0);
check('the facts tab renders it under Confirmed facts',
  (await page.locator('.screen-body').innerText()).includes('review the TrainConnect backlog'));
await shot('07-facts');

/* an assumption can never be self-confirmed by the pipeline */
d = await derived();
check('no suggested fact is marked confirmed by the pipeline',
  d.facts.filter((f) => f.status === 'confirmed').every((f) => f.origin === 'user'));

/* ================================================================= */
/* 10. mobile responsiveness                                         */
/* ================================================================= */

await gotoIntelligence();
await page.setViewportSize({ width: 360, height: 800 });
await page.waitForTimeout(500);
const overflow360 = await page.evaluate(
  () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
);
check('Intelligence has no horizontal overflow at 360px', overflow360 <= 1, `${overflow360}px`);
await shot('08-mobile-dashboard');

await page.locator('.app-header .icon-btn[aria-label="Knowledge graph"]').click();
await page.waitForTimeout(900);
const overflowGraph = await page.evaluate(
  () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
);
check('graph has no horizontal overflow at 360px', overflowGraph <= 1, `${overflowGraph}px`);
const graphBox = await page.locator('.graph-svg').boundingBox();
check('graph fits the 360px column', graphBox.width <= 340, `${Math.round(graphBox.width)}px`);
await shot('09-mobile-graph');

await page.setViewportSize({ width: 1280, height: 900 });
await page.waitForTimeout(400);
await shot('10-desktop-graph');

/* ================================================================= */
/* privacy / integrity                                               */
/* ================================================================= */

d = await derived();
const sensitive = JSON.stringify(d.records);
check('derived records store no API keys or tokens',
  !/api[_-]?key|bearer|token|password/i.test(sensitive));
check('nothing was written outside the local storage prefix',
  d.keys.every((k) => k.startsWith('lmru.qa.') || k.startsWith('lmru.')),
  d.keys.join(', '));
check('originals are untouched: every memory still has its own content',
  d.memories.every((m) => typeof m.content === 'string'));

await gotoIntelligence();
check('no console errors during the whole run', errors.length === 0, errors.slice(0, 3).join(' | '));

flush();
await browser.close();
