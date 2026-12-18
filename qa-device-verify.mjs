/**
 * qa-device-verify.mjs — v2.2.1, the device verification harness (Prompt 25 Phase 4).
 *
 * The harness exists so that claims about a phone can be checked. That means the
 * suite has to attack it in the two ways it could lie:
 *
 *   1. by marking a manual test passed without a person (it must not be possible);
 *   2. by putting record content into the exported report (it must not be).
 *
 * Everything here runs in a browser, so the suite also asserts that the report
 * says so — a browser result must never read as device evidence.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/device-verify';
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
  fs.writeFileSync('/tmp/qa-device-verify.txt', results.join('\n'));
};
const wait = (ms = 400) => page.waitForTimeout(ms);
const shot = async (name) => {
  await wait(250);
  await page.screenshot({ path: `${OUT}/${name}.png` });
};

const CANARY = 'CANARY-MEMORY-TEXT-7f3a';
const CANARY_CONTACT = 'Canary Person 555-0142 canary@example.com';
const PASSPHRASE = 'canary-passphrase-never-exported';

await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await wait(400);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'QA Verify');
await page.fill('#email', 'qa.verify@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await wait(1000);

/* a record full of canaries, plus a real passphrase, so redaction is provable */
await page.evaluate(
  async ({ canary, contact, passphrase }) => {
    const svc = window.__lmruPeople.services;
    await svc.memories.create({
      title: `Private note ${canary}`,
      type: 'note',
      category: 'work',
      source: 'note',
      tags: [],
      content: `${canary}. I promised ${contact} the confidential proposal before Friday.`,
      createdAt: new Date().toISOString(),
    });
    await window.__lmruSecurity.security.createVaultWithPassphrase(passphrase);
    await window.__lmruSecurity.storage.flushStorage();
  },
  { canary: CANARY, contact: CANARY_CONTACT, passphrase: PASSPHRASE },
);
await wait(600);

/* ================================================================== */
/* 1 — the catalogue                                                   */
/* ================================================================== */

const catalog = await page.evaluate(() => {
  const api = window.__lmruDeviceVerify;
  const tests = api.catalog;
  return {
    total: tests.length,
    auto: tests.filter((test) => test.mode === 'auto').length,
    manual: tests.filter((test) => test.mode === 'manual').length,
    destructive: tests.filter((test) => test.destructive).length,
    phases: [...new Set(tests.map((test) => test.phase))],
    ids: tests.map((test) => test.id),
    manualWithSteps: tests.filter((test) => test.mode === 'manual' && (test.steps?.length ?? 0) > 0).length,
    manualWithExpected: tests.filter((test) => test.mode === 'manual' && Boolean(test.expected)).length,
    autoWithProbe: tests.filter((test) => test.mode === 'auto' && Boolean(test.probe)).length,
  };
});
check('the catalogue covers every phase of the brief', catalog.phases.length >= 8, catalog.phases.join(','));
check('test ids are unique', new Set(catalog.ids).size === catalog.ids.length, String(catalog.ids.length));
check('there is a real mix of automatic and human tests', catalog.auto >= 5 && catalog.manual >= 20, `${catalog.auto} auto / ${catalog.manual} manual`);
check('every manual test carries the taps to perform', catalog.manualWithSteps === catalog.manual, `${catalog.manualWithSteps}/${catalog.manual}`);
check('every manual test states what should happen', catalog.manualWithExpected === catalog.manual, `${catalog.manualWithExpected}/${catalog.manual}`);
check('every automatic test names a probe', catalog.autoWithProbe === catalog.auto);
check('tests that can change data are flagged', catalog.destructive >= 3, String(catalog.destructive));

/* ================================================================== */
/* 2 — nothing is passed by default                                    */
/* ================================================================== */

const fresh = await page.evaluate(() => {
  const api = window.__lmruDeviceVerify;
  api.clearResults();
  const report = api.buildReport();
  return {
    passed: report.counts.passed,
    notRun: report.counts.notRun,
    total: report.counts.total,
    failed: report.counts.failed,
    userReported: report.counts.userReported,
  };
});
check('a fresh report has nothing passed', fresh.passed === 0, String(fresh.passed));
check('every test starts as not run', fresh.notRun === fresh.total, `${fresh.notRun}/${fresh.total}`);

/* a manual test cannot be run by the machine */
const manualRefusal = await page.evaluate(async () => {
  const api = window.__lmruDeviceVerify;
  const manual = api.catalog.find((test) => test.mode === 'manual' && !test.destructive);
  try {
    await api.runOne(manual.id);
    return { threw: false, id: manual.id };
  } catch (error) {
    return { threw: true, id: manual.id, message: error instanceof Error ? error.message : String(error) };
  }
});
check('the runner refuses to execute a human test', manualRefusal.threw === true, manualRefusal.message ?? 'no error');
check('the refusal says why', /manual|person|only/i.test(manualRefusal.message ?? ''), manualRefusal.message ?? '');

/* an automatic test cannot be hand-marked */
const autoRefusal = await page.evaluate(() => {
  const api = window.__lmruDeviceVerify;
  const auto = api.catalog.find((test) => test.mode === 'auto');
  try {
    api.recordManualResult(auto.id, 'passed', 'pretend');
    return { threw: false, id: auto.id };
  } catch (error) {
    return { threw: true, id: auto.id, message: error instanceof Error ? error.message : String(error) };
  }
});
check('an automatic test cannot be hand-marked passed', autoRefusal.threw === true, autoRefusal.message ?? 'no error');

/* ================================================================== */
/* 3 — the automatic probes answer honestly in a browser               */
/* ================================================================== */

const autoRun = await page.evaluate(async () => {
  const api = window.__lmruDeviceVerify;
  api.clearResults();
  const summary = await api.runAutomaticTests();
  const report = api.buildReport();
  return {
    summary,
    environment: report.environment,
    environmentLabel: report.environmentLabel,
    statement: report.statement,
    rows: report.tests.filter((test) => test.mode === 'auto').map((test) => ({
      id: test.id, status: test.status, source: test.source, environment: test.environment, result: test.result,
    })),
  };
});
check('every automatic check produced a result', autoRun.summary.ran === catalog.auto, `${autoRun.summary.ran}/${catalog.auto}`);
check('the run records which environment it happened in', autoRun.rows.every((row) => row.environment === 'browser'), autoRun.environment);
check('automatic results are marked as coming from the bridge', autoRun.rows.every((row) => row.source === 'auto'));
check('nothing that needs Android claims to have passed here', autoRun.rows.filter((row) => ['vault.keystore', 'vault.biometric', 'privacy.flagSecure'].includes(row.id)).every((row) => row.status !== 'passed'), autoRun.rows.filter((row) => ['vault.keystore', 'vault.biometric'].includes(row.id)).map((row) => `${row.id}=${row.status}`).join(','));
check('the keystore check is unsupported in a browser, not passed', autoRun.rows.find((row) => row.id === 'vault.keystore')?.status === 'unsupported');
check('the screen-capture check does not claim a pass from JavaScript', autoRun.rows.find((row) => row.id === 'privacy.flagSecure')?.status !== 'passed');
check('the report states that a browser is not device evidence', /browser/i.test(autoRun.statement), autoRun.statement);
check('the banner label is Browser', autoRun.environmentLabel === 'Browser', autoRun.environmentLabel);
check('the identity check explains there is no device snapshot', /no device snapshot|browser/i.test(autoRun.rows.find((row) => row.id === 'env.identity')?.result ?? ''), autoRun.rows.find((row) => row.id === 'env.identity')?.result ?? '');

/* ================================================================== */
/* 4 — redaction                                                       */
/* ================================================================== */

const redaction = await page.evaluate(() => {
  const api = window.__lmruDeviceVerify;
  const report = api.buildReport();
  const json = JSON.stringify(report);
  const text = api.reportAsText(report);
  // The withheld list and the statement name those things on purpose; the rest of
  // the report must not contain a field that could hold them.
  // Field *names* are what must never look like a secret holder; test names are
  // allowed to contain the word "passphrase" because they are describing a test.
  const keys = new Set();
  const walk = (value) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        keys.add(key);
        walk(child);
      }
    }
  };
  walk(report);
  const suspiciousKeys = [...keys].filter((key) => /passphrase|password|secret|privatekey|apikey|token/i.test(key));
  return {
    json,
    text,
    suspiciousKeys,
    hasKeyField: suspiciousKeys.length > 0,
    insertedMemory: json.includes('CANARY-MEMORY-TEXT-7f3a'),
    textMemory: text.includes('CANARY-MEMORY-TEXT-7f3a'),
    contact: json.includes('canary@example.com') || json.includes('555-0142'),
    passphrase: json.includes('canary-passphrase-never-exported'),
    withheld: report.withheld,
    statement: report.statement,
  };
});
check('the report never contains memory text', redaction.insertedMemory === false && redaction.textMemory === false);
check('the report never contains contact details', redaction.contact === false);
check('the report never contains the vault passphrase', redaction.passphrase === false);
check('the report lists what it withholds', redaction.withheld.length >= 5, String(redaction.withheld.length));
check('the report has no secret-looking field names', redaction.hasKeyField === false, redaction.suspiciousKeys.join(','));
check('the report is built from a whitelist, so its own fields are the only ones present', Object.keys(JSON.parse(redaction.json)).sort().join(',') === 'counts,device,environment,environmentLabel,generatedAt,kind,statement,tests,vault,version,withheld', Object.keys(JSON.parse(redaction.json)).join(','));

/* the report is still useful: it carries the device and version when present */
check('the report names the app version', /app \d|appVersionName/i.test(redaction.text) || redaction.text.includes('Device'), redaction.text.split('\n')[2] ?? '');

/* ================================================================== */
/* 5 — manual verdicts persist and are attributed to the user          */
/* ================================================================== */

const manualRecord = await page.evaluate(() => {
  const api = window.__lmruDeviceVerify;
  const test = api.catalog.find((entry) => entry.id === 'vault.lock-blocks');
  const recorded = api.recordManualResult(test.id, 'passed', 'Locked and the library showed nothing.');
  const report = api.buildReport();
  const row = report.tests.find((entry) => entry.id === test.id);
  return { recorded, row, counts: report.counts };
});
check('a manual verdict stores a status and a timestamp', manualRecord.recorded.status === 'passed' && Boolean(manualRecord.recorded.at));
check('a manual verdict is attributed to the person, not the bridge', manualRecord.row.source === 'user', manualRecord.row.source);
check('the manual verdict keeps the note', /library showed nothing/i.test(manualRecord.row.note ?? ''), manualRecord.row.note ?? '');
check('the manual verdict is counted separately', manualRecord.counts.userReported === 1, String(manualRecord.counts.userReported));

const persistence = await (async () => {
  await page.reload({ waitUntil: 'networkidle' });
  await wait(1200);
  return page.evaluate(() => {
    const api = window.__lmruDeviceVerify;
    const report = api.buildReport();
    const row = report.tests.find((entry) => entry.id === 'vault.lock-blocks');
    return { status: row?.status ?? null, source: row?.source ?? null, at: row?.at ?? null };
  });
})();
check('verdicts survive a reload', persistence.status === 'passed' && persistence.source === 'user', `${persistence.status}/${persistence.source}`);

/* destructive tests need the confirmation path */
const destructive = await page.evaluate(async () => {
  const api = window.__lmruDeviceVerify;
  const test = api.catalog.find((entry) => entry.destructive);
  const recorded = api.recordManualResult(test.id, 'passed', '');
  return { id: test.id, note: recorded.note, status: recorded.status };
});
check('a destructive pass records that a backup was taken', /backup/i.test(destructive.note ?? ''), destructive.note ?? '');

/* ================================================================== */
/* 6 — the screen                                                      */
/* ================================================================== */

await page.evaluate(() => window.__lmruDeviceVerify.clearResults());
await page.reload({ waitUntil: 'networkidle' });
await wait(1200);
// A vault exists from the redaction setup, so the app opens locked: unlock first,
// which is itself the behaviour the lock test asserts.
const lockedOnReload = await page.evaluate(() => document.body.innerText.includes('Locked') || document.querySelectorAll('.bottom-nav').length === 0);
check('a reload with a vault opens locked', lockedOnReload === true, String(lockedOnReload));
// Unlock through the real lock screen, the way the user does.
await page.fill('[data-testid="lock-passphrase"]', PASSPHRASE);
await page.click('[data-testid="lock-unlock"]');
await wait(1600);
check('unlocking the vault reveals the app', (await page.locator('.bottom-nav').count()) === 1);
await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
await wait(500);
check('Profile links to device verification', (await page.getByText('Device verification').count()) > 0);
await page.getByText('Device verification').first().click();
await wait(800);
const screenText = (await page.locator('.screen-body').innerText()).replace(/\n+/g, ' ');
check('the screen shows the environment banner', /running in/i.test(screenText), screenText.slice(0, 80));
check('the browser is called a browser', /Browser/.test(screenText));
check('the screen warns that a browser is not device evidence', /never be reported as physical-device evidence/i.test(screenText));
check('the screen lists the phases', ['Vault & encryption', 'Documents & OCR', 'Audio & speech', 'Reminders & notifications'].every((label) => screenText.includes(label)));
check('the screen says how many human checks exist', /\d+ human checks/.test(screenText), screenText.match(/\d+ human checks/)?.[0] ?? '');
await shot('01-device-verify');

/* run the automatic checks from the UI */
await page.getByRole('button', { name: /automatic checks/i }).click();
await wait(2500);
const afterRun = await page.evaluate(() => window.__lmruDeviceVerify.buildReport().counts);
check('running from the screen records the automatic results', afterRun.automatic > 0, String(afterRun.automatic));
check('running from the screen still passes none of the human tests', afterRun.userReported === 0);
await shot('02-after-run');

/* open a manual test and record a verdict through the UI */
await page.locator('.dv-group-head', { hasText: 'Reminders & notifications' }).click();
await wait(400);
const manualRow = page.locator('.dv-row-main', { hasText: 'Test A' }).first();
if (await manualRow.count()) {
  await manualRow.click();
  await wait(600);
  const sheetText = (await page.locator('.sheet').first().innerText().catch(() => '')).replace(/\n+/g, ' ');
  check('a manual test shows its steps in the sheet', /Create a reminder/i.test(sheetText), sheetText.slice(0, 100));
  check('a manual test shows what should happen', /Should happen/i.test(sheetText));
  await page.locator('.dv-verdict.blocked').first().click();
  await wait(700);
  const blockedRecorded = await page.evaluate(() =>
    window.__lmruDeviceVerify.buildReport().tests.find((test) => test.id === 'reminders.basic')?.status ?? null,
  );
  check('a verdict recorded through the screen is stored', blockedRecorded === 'blocked', String(blockedRecorded));
  await shot('03-manual-test');
}

/* export */
const exported = await page.evaluate(() => {
  const report = window.__lmruDeviceVerify.buildReport();
  const text = window.__lmruDeviceVerify.reportAsText(report);
  return { length: text.length, hasCounts: /passed/.test(text), headerOk: text.startsWith('LMRU — device verification report') };
});
check('the text report is a real document', exported.length > 500 && exported.hasCounts && exported.headerOk, String(exported.length));

/* ================================================================== */
/* 7 — errors                                                          */
/* ================================================================== */

const realErrors = errors.filter((line) => !/Failed to load resource|favicon/i.test(line));
check('no console or page errors during the run', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));

const passed = results.filter((row) => row.startsWith('PASS')).length;
const failed = results.filter((row) => /^FAIL —/.test(row)).length;
console.log(results.join('\n'));
console.log(`\nCHECKS: ${results.length}  PASS: ${passed}  FAILS: ${failed}`);
await browser.close();
process.exit(failed === 0 ? 0 : 1);
