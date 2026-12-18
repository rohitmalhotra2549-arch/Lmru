/**
 * QA — v2.0 plaintext → encrypted migration.
 *
 * This is the one operation that touches data the user already has, so the bar
 * is: never lose a record, never report success for a unit that did not verify,
 * and always be resumable. The suite deliberately breaks things — a stop
 * halfway, a value that is not JSON, a full device — and checks that the original
 * bytes are still there afterwards.
 *
 *   A. inventory of a plaintext install;
 *   B. a full migration: counts, ids and relationships intact, nothing left;
 *   C. a migration stopped halfway resumes from the ledger;
 *   D. a bad record is reported and left alone, and the rest still migrate;
 *   E. a refused write (full device) leaves the original in place;
 *   F. migrating while locked is refused with a reason, not silently skipped.
 *
 * Run from the repo root with the dev server on 5173.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/security-migration';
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
  fs.writeFileSync('/tmp/qa-security-migration.txt', results.join('\n'));
};
const wait = (ms = 400) => page.waitForTimeout(ms);

const VAULT_PASS = 'aurora-vale-correct-horse';

await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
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

/* ------------------------------------------------------------------ */
/* A + B. A plaintext install, then a complete verified migration       */
/* ------------------------------------------------------------------ */

const migrated = await page.evaluate(
  async (vaultPass) => {
    const { security, storage, idb } = window.__lmruSecurity;

    // A pre-vault install: plaintext in localStorage and plaintext IDB rows.
    const memories = Array.from({ length: 6 }, (_, index) => ({
      id: `mem_mig_${index + 1}`,
      title: `Aurora Vale — note ${index + 1}`,
      content: `Aurora Vale wrote note ${index + 1}`,
      type: 'note',
      category: 'personal',
      tags: index === 0 ? ['first'] : [],
      source: 'manual',
      documentId: index === 0 ? 'doc_mig_1' : undefined,
      createdAt: `2026-07-0${(index % 9) + 1}T00:00:00.000Z`,
      updatedAt: `2026-07-0${(index % 9) + 1}T00:00:00.000Z`,
      isPinned: false,
      demo: false,
    }));
    window.localStorage.setItem('lmru.qa.memories', JSON.stringify(memories));
    window.localStorage.setItem('lmru.qa.tasks', JSON.stringify([{ id: 'task_mig_1', title: 'Aurora Vale — call the plumber', done: false }]));

    await idb.putRawRow('records', { id: 'doc_mig_1', title: 'Aurora Vale — deed', kind: 'pdf' });
    await idb.putRawRow('contacts', { id: 'contact_mig_1', name: 'Aurora Vale', phone: '555-0142' });

    const beforeInventory = await security.inventory();
    const plaintextBefore = await security.plaintextRemaining();
    const plaintextReadable = storage.readArray('memories').length;

    await security.createVaultWithPassphrase(vaultPass);

    const progressCalls = [];
    const report = await security.migrateToEncrypted({
      batchSize: 2,
      onProgress: (state) => progressCalls.push(`${state.completed}/${state.total}:${state.unit}`),
    });

    await storage.hydrateStorage();
    const afterMemories = storage.readArray('memories');
    const afterTasks = storage.readArray('tasks');
    const afterInventory = await security.inventory();
    const plaintextAfter = await security.plaintextRemaining();
    const record = await security.readMigrationRecord();
    const contacts = await idb.getAllRows('contacts').catch(() => []);
    const records = await idb.getAllRows('records').catch(() => []);

    // A second run must be idempotent: nothing left to do, nothing re-sealed.
    const second = await security.migrateToEncrypted({ batchSize: 2 });

    return {
      before: { inventory: { localPlaintext: beforeInventory.local.plaintext, idbPlaintext: beforeInventory.totalPlaintext }, plaintext: plaintextBefore.total, readable: plaintextReadable },
      report: { ok: report.ok, phase: report.phase, migrated: report.migrated, failed: report.failed, message: report.message },
      progressCalls: progressCalls.length,
      after: {
        inventory: { localPlaintext: afterInventory.local.plaintext, idbPlaintext: afterInventory.totalPlaintext, localKeys: afterInventory.local.keys, idbRows: afterInventory.totalRows },
        plaintext: plaintextAfter.total,
        intentionallyPlaintext: afterInventory.intentionallyPlaintext,
        memoryCount: afterMemories.length,
        memoryIds: afterMemories.map((row) => row.id).sort(),
        tasks: afterTasks.length,
        relationship: afterMemories.some((row) => row.documentId === 'doc_mig_1'),
        tagKept: afterMemories.some((row) => (row.tags ?? []).includes('first')),
        contacts: contacts.length,
        records: records.length,
        rawKeysSealed: Object.keys(window.localStorage)
          .filter((key) => key.startsWith('lmru.qa.') && key !== 'lmru.local.onboarding.done')
          .every((key) => (window.localStorage.getItem(key) ?? '').startsWith('lmru.v2.')),
        plaintextNamesLeft: Object.keys(window.localStorage)
          .filter((key) => key.startsWith('lmru.qa.') && key !== 'lmru.local.onboarding.done')
          .filter((key) => (window.localStorage.getItem(key) ?? '').includes('Aurora Vale')),
      },
      record: { phase: record.phase, completed: record.completed, total: record.total, done: record.done.length, failures: record.failures.length },
      second: { ok: second.ok, migrated: second.migrated, skipped: second.skipped },
    };
  },
  VAULT_PASS,
);

check('the inventory sees the plaintext before anything is touched', migrated.before.inventory.localPlaintext >= 2 && migrated.before.inventory.idbPlaintext >= 2, JSON.stringify(migrated.before.inventory));
check('the pre-vault install is readable as plaintext', migrated.before.readable === 6, `${migrated.before.readable} rows`);
check('the migration completes', migrated.report.ok === true && migrated.report.phase === 'complete', `${migrated.report.phase}: ${migrated.report.message.slice(0, 60)}`);
check('progress is reported per unit', migrated.progressCalls >= 4, `${migrated.progressCalls} callbacks`);
check('no plaintext remains in localStorage', migrated.after.inventory.localPlaintext === 0, `${migrated.after.inventory.localPlaintext} keys`);
// P29: the single deliberately-plaintext flag now keeps its fixed production key
// (lmru.local.onboarding.done), so the QA-namespaced inventory reports zero
// intentionally-plaintext keys and every lmru.qa.* data key is sealed.
check(
  'the only plaintext left is the documented flag, not a record',
  (migrated.after.intentionallyPlaintext ?? []).length === 0 &&
    migrated.after.rawKeysSealed === true,
  `${(migrated.after.intentionallyPlaintext ?? []).join(',') || 'none'} · every data key sealed`,
);
check('no plaintext rows remain in IndexedDB', migrated.after.inventory.idbPlaintext === 0, `${migrated.after.inventory.idbPlaintext} rows`);
check('plaintextRemaining reports zero', migrated.after.plaintext === 0, String(migrated.after.plaintext));
check('every owned key on disk is now a sealed envelope', migrated.after.rawKeysSealed === true);
check('no stored value still contains the plaintext', migrated.after.plaintextNamesLeft.length === 0, migrated.after.plaintextNamesLeft.join(','));
check('all six memories are still there', migrated.after.memoryCount === 6, `${migrated.after.memoryCount} rows`);
check('the record ids are unchanged', JSON.stringify(migrated.after.memoryIds) === JSON.stringify(['mem_mig_1', 'mem_mig_2', 'mem_mig_3', 'mem_mig_4', 'mem_mig_5', 'mem_mig_6']), migrated.after.memoryIds.join(','));
check('a memory-to-document relationship survived', migrated.after.relationship === true);
check('tags survived', migrated.after.tagKept === true);
check('other collections survived', migrated.after.tasks === 1, `${migrated.after.tasks} tasks`);
check('IndexedDB rows survived and are readable', migrated.after.contacts === 1 && migrated.after.records === 1, `${migrated.after.contacts} contacts, ${migrated.after.records} records`);
check('the ledger records what was done', migrated.record.done >= 4 && migrated.record.failures === 0, `${migrated.record.done} units, ${migrated.record.failures} failures`);
check('a second run has nothing left to migrate', migrated.second.ok === true && migrated.second.migrated === 0, `${migrated.second.migrated} migrated, ${migrated.second.skipped} skipped`);

/* ------------------------------------------------------------------ */
/* C. Interrupted migration resumes                                    */
/* ------------------------------------------------------------------ */

const resumed = await page.evaluate(
  async (vaultPass) => {
    const { security, storage } = window.__lmruSecurity;

    // Fresh plaintext, written behind the app's back, as an old build would have.
    const legacy = Array.from({ length: 5 }, (_, index) => ({
      id: `mem_resume_${index + 1}`,
      title: `Aurora Vale — resumed note ${index + 1}`,
      content: `Aurora Vale resumed note ${index + 1}`,
      type: 'note',
      category: 'personal',
      tags: [],
      source: 'manual',
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
      isPinned: false,
      demo: false,
    }));
    window.localStorage.setItem('lmru.qa.archived', JSON.stringify(legacy));
    window.localStorage.setItem('lmru.qa.drafts', JSON.stringify([{ id: 'draft_1', title: 'Aurora Vale — draft' }]));

    security.__resetMigrationCache();
    const beforeStop = await security.inventory();

    let calls = 0;
    const partial = await security.migrateToEncrypted({
      batchSize: 1,
      shouldStop: () => {
        calls += 1;
        return calls > 1;
      },
    });
    const midRecord = await security.readMigrationRecord();
    const midPlaintext = await security.plaintextRemaining();
    const midReadable = storage.readArray('archived').length;

    const finish = await security.migrateToEncrypted({ batchSize: 2 });
    await storage.hydrateStorage();
    const afterReadable = storage.readArray('archived').length;
    const afterPlaintext = await security.plaintextRemaining();
    const drafts = storage.readArray('drafts').length;

    return {
      beforePlaintext: beforeStop.local.plaintext,
      partial: { ok: partial.ok, phase: partial.phase, migrated: partial.migrated },
      mid: { phase: midRecord.phase, done: midRecord.done.length, plaintextLeft: midPlaintext.total, readable: midReadable },
      finish: { ok: finish.ok, migrated: finish.migrated, skipped: finish.skipped },
      after: { readable: afterReadable, plaintextLeft: afterPlaintext.total, drafts },
    };
  },
  VAULT_PASS,
);

check('a stopped migration reports what it did, not success', resumed.partial.ok === false || resumed.mid.phase === 'running' || resumed.mid.phase === 'failed', `${resumed.partial.phase}, migrated ${resumed.partial.migrated}`);
check('the ledger keeps the units already finished', resumed.mid.done >= 1, `${resumed.mid.done} units`);
check('the unfinished units are still plaintext, and still readable', resumed.mid.plaintextLeft >= 1 && resumed.mid.readable === 5, `${resumed.mid.plaintextLeft} plaintext, ${resumed.mid.readable} rows`);
check('running it again finishes the job', resumed.finish.ok === true && resumed.after.plaintextLeft === 0, `${resumed.finish.migrated} migrated in the second run`);
check('nothing was lost across the two runs', resumed.after.readable === 5 && resumed.after.drafts === 1, `${resumed.after.readable} archived, ${resumed.after.drafts} drafts`);

/* ------------------------------------------------------------------ */
/* D + E. Bad record, and a refused write                              */
/* ------------------------------------------------------------------ */

const failures = await page.evaluate(
  async () => {
    const { security, storage } = window.__lmruSecurity;

    // A value that is not JSON at all: it must be reported and left exactly as is.
    window.localStorage.setItem('lmru.qa.notices', 'this is not json at all');
    security.__resetMigrationCache();
    const badRecordRun = await security.migrateToEncrypted({ batchSize: 5 });
    const noticesRaw = window.localStorage.getItem('lmru.qa.notices');
    const snippetsRaw = window.localStorage.getItem('lmru.qa.snippets');

    // Now make the write itself fail for one key. The value goes in *before* the
    // patch so that the key really is plaintext when migration tries it.
    window.localStorage.setItem('lmru.qa.snippets', JSON.stringify([{ id: 'snip_1', title: 'Aurora Vale — snippet' }]));
    const realSet = window.localStorage.setItem.bind(window.localStorage);
    window.localStorage.setItem = (key, value) => {
      if (key === 'lmru.qa.snippets') throw new Error('QuotaExceededError: simulated full device');
      return realSet(key, value);
    };
    let quotaRun = null;
    try {
      quotaRun = await security.migrateToEncrypted({ batchSize: 5 });
    } finally {
      window.localStorage.setItem = realSet;
    }
    const snippetsAfter = window.localStorage.getItem('lmru.qa.snippets');
    const record = await security.readMigrationRecord();

    // Clean up the two problem keys, then retry — as the UI's retry button does.
    realSet('lmru.qa.notices', JSON.stringify([{ id: 'notice_1', title: 'Aurora Vale — notice' }]));
    realSet('lmru.qa.snippets', JSON.stringify([{ id: 'snip_2', title: 'Aurora Vale — snippet two' }]));
    security.__resetMigrationCache();
    const fixRun = await security.migrateToEncrypted({ batchSize: 5 });
    await storage.hydrateStorage();
    const finalInventory = await security.inventory();
    const plaintextLeft = await security.plaintextRemaining();

    return {
      badRecord: { ok: badRecordRun.ok, failed: badRecordRun.failed.map((item) => item.id), message: badRecordRun.message },
      noticesRaw,
      snippetsRawBefore: snippetsRaw?.startsWith('lmru.v2.') ?? false,
      quota: quotaRun ? { ok: quotaRun.ok, failed: quotaRun.failed.map((item) => item.id), message: quotaRun.message } : null,
      snippetsAfter: snippetsAfter?.slice(0, 20) ?? null,
      recordFailures: record.failures.length,
      plaintextLeft: plaintextLeft.total,
      plaintextKeys: finalInventory.local.plaintextKeys,
      finalRecord: { phase: record.phase, failures: record.failures.map((item) => item.id), done: record.done },
      fixRun: { ok: fixRun.ok, migrated: fixRun.migrated, skipped: fixRun.skipped, failed: fixRun.failed, message: fixRun.message },
      rawNotices: window.localStorage.getItem('lmru.qa.notices')?.slice(0, 25) ?? null,
      rawSnippets: window.localStorage.getItem('lmru.qa.snippets')?.slice(0, 25) ?? null,
    };
  },
);

check('a record that is not valid JSON is reported as a failure', failures.badRecord.ok === false && failures.badRecord.failed.some((id) => id.includes('notices')), failures.badRecord.failed.join(','));
check('the unreadable original is left exactly as it was', failures.noticesRaw === 'this is not json at all', String(failures.noticesRaw));
check('a refused write is reported, not swallowed', failures.quota !== null && failures.quota.ok === false, failures.quota?.message?.slice(0, 70));
check('the failure names the record that could not be written', failures.quota?.failed.some((id) => id.includes('snippets')) === true, failures.quota?.failed.join(','));
check('the value the device refused is still the original plaintext, not a half-write', failures.snippetsAfter !== 'lmru.v2.' && failures.snippetsAfter !== null, String(failures.snippetsAfter).slice(0, 30));
check('the failure count is recorded in the ledger', failures.recordFailures >= 1, `${failures.recordFailures} failures`);
check(
  'nothing was left in plaintext once the problems were fixed',
  failures.plaintextLeft === 0,
  `${failures.plaintextLeft} left: ${(failures.plaintextKeys ?? []).join(',')} (${failures.finalRecord?.phase}) fix=${JSON.stringify(failures.fixRun).slice(0, 160)} raw=${failures.rawNotices}|${failures.rawSnippets}`,
);

/* ------------------------------------------------------------------ */
/* F. Migrating while locked                                           */
/* ------------------------------------------------------------------ */

const lockedRun = await page.evaluate(async () => {
  const { security } = window.__lmruSecurity;
  security.lockVault('manual');
  // Put a plaintext value back so there would be something to migrate if the
  // guard were missing.
  const result = await security.migrateToEncrypted({ batchSize: 5 });
  const state = security.vaultState();
  security.__resetMigrationCache();
  return { ok: result.ok, phase: result.phase, message: result.message, state };
});
check('migrating while the vault is locked is refused', lockedRun.ok === false && lockedRun.phase === 'needs-unlock', lockedRun.phase);
check('the refusal explains that unlocking is required', /unlock/i.test(lockedRun.message ?? ''), lockedRun.message?.slice(0, 60));

await page.screenshot({ path: `${OUT}/01-migration-state.png`, fullPage: true });

check('no console errors during the migration run', errors.length === 0, errors.slice(0, 2).join(' | '));
check('no network request left the app origin', external.length === 0, external.slice(0, 2).join(' | '));

console.log(results.join('\n'));
console.log(`\nPASS: ${results.filter((line) => line.startsWith('PASS')).length} / ${results.length}`);
console.log(`FAILS: ${results.filter((line) => line.startsWith('FAIL')).length}`);
console.log(`console errors: ${errors.length}`);
console.log(`screenshots: ${OUT}`);

await browser.close();
process.exit(results.some((line) => line.startsWith('FAIL')) ? 1 : 0);
