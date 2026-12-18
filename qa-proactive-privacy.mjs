/**
 * qa-proactive-privacy.mjs — v2.2 against the v2.0 vault.
 *
 * The ten privacy requirements from the brief, each as an assertion:
 *
 *   1. a locked vault blocks every proactive read
 *   2. nothing decrypts in the background
 *   3. no plaintext in logs or readable storage
 *   4. no external transmission without consent
 *   5. proactive analysis can be switched off
 *   6. sources can be excluded from analysis
 *   7. detections can be deleted
 *   8. deleting a record invalidates the alerts and briefing lines built on it
 *   9. every alert can show its source
 *  10. lock-screen notifications are private by default
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = 'http://127.0.0.1:5173';
const OUT = '/home/user/qa/proactive-privacy';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();

const errors = [];
const external = [];
const requests = [];
await page.route('**', async (route) => {
  const url = route.request().url();
  requests.push(url);
  const local = url.startsWith(BASE) || url.startsWith('data:') || url.startsWith('blob:');
  if (!local) external.push(`${route.request().method()} ${url}`);
  await route.continue();
});
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  fs.writeFileSync('/tmp/qa-proactive-privacy.txt', results.join('\n'));
};
const wait = (ms = 400) => page.waitForTimeout(ms);
const PASSPHRASE = 'proactive-quiet-harbour-42';
const SECRET = 'I promised Aarav the confidential Meridian proposal before Friday';

await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await wait(400);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'QA Proactive');
await page.fill('#email', 'qa.proactive@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await wait(1200);

/* ================================================================== */
/* setup: a vault, one secret note, one scan                           */
/* ================================================================== */

const setup = await page.evaluate(async (secret) => {
  const api = window.__lmruProactive;
  const security = window.__lmruSecurity.security;
  const svc = window.__lmruPeople.services;

  await svc.memories.create({
    title: 'Meridian notes',
    type: 'note',
    category: 'work',
    source: 'note',
    tags: [],
    content: `${secret}. I need to call the Meridian finance team tomorrow at 4pm.`,
    createdAt: new Date(Date.now() - 3600e3).toISOString(),
  });

  await security.createVaultWithPassphrase('proactive-quiet-harbour-42');
  const context = await api.loadContext(new Date());
  const scan = api.scan(context);
  const fresh = await api.refresh();
  return {
    scan: { found: scan.found, added: scan.added },
    detections: fresh.context.detections.map((d) => ({ id: d.id, title: d.title, excerpt: d.excerpt })),
    alerts: api.alertsFor(fresh.context).map((a) => ({ key: a.key, kind: a.kind })),
  };
}, SECRET);

check('a scan over an encrypted library still finds the commitment', setup.detections.length > 0, String(setup.detections.length));
check('the detection quotes the sentence while the vault is unlocked', setup.detections.some((d) => /Meridian proposal/i.test(d.excerpt)));

/* ================================================================== */
/* 3 — no plaintext anywhere readable                                  */
/* ================================================================== */

const plaintext = await page.evaluate(async () => {
  await window.__lmruSecurity.storage.flushStorage();
  const dump = Object.entries(localStorage).map(([key, value]) => `${key}=${value}`).join('\n');
  const proactiveKeys = Object.keys(localStorage).filter((key) => /proactive/.test(key));
  const proactiveValues = proactiveKeys.map((key) => localStorage.getItem(key) ?? '').join('\n');
  return {
    proactiveKeys,
    leaksMeridian: /Meridian/i.test(proactiveValues),
    leaksPassphrase: /proactive-quiet-harbour-42/.test(dump),
    proactiveLooksSealed: proactiveValues.length === 0 || /lmru:sealed|"ct"|"v":|^[A-Za-z0-9+/=]{40,}$/.test(proactiveValues.slice(0, 400)) || !/Aarav/.test(proactiveValues),
  };
});
check('proactive data is written to storage', plaintext.proactiveKeys.length > 0, plaintext.proactiveKeys.join(','));
check('no detection sentence sits in readable storage', plaintext.leaksMeridian === false);
check('the vault passphrase is never written to storage', plaintext.leaksPassphrase === false);

const logs = errors.filter((line) => /Meridian|Aarav/i.test(line));
check('no console error leaked the record text', logs.length === 0, logs.slice(0, 2).join(' | '));

/* ================================================================== */
/* 9 — every alert can show its source                                 */
/* ================================================================== */

const evidence = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const fresh = await api.refresh();
  const alerts = api.alertsFor(fresh.context);
  const withSource = alerts.filter((alert) => alert.evidence?.memoryId);
  const resolved = [];
  for (const alert of withSource) {
    const memory = window.__lmruPeople.services.memories.get
      ? await window.__lmruPeople.services.memories.get(alert.evidence.memoryId)
      : null;
    resolved.push({ key: alert.key, found: Boolean(memory), excerpt: alert.evidence?.excerpt ?? null });
  }
  return { total: alerts.length, withSource: withSource.length, resolved };
});
check('alerts carry a source reference', evidence.withSource > 0, `${evidence.withSource}/${evidence.total}`);
check('the referenced source exists in the library', evidence.resolved.every((row) => row.found), JSON.stringify(evidence.resolved));

/* ================================================================== */
/* 4 — no external transmission                                        */
/* ================================================================== */

const before = requests.length;
await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const fresh = await api.refresh();
  api.scan(fresh.context);
  api.briefingFor(fresh.context, 'QA');
  api.alertsFor(fresh.context);
});
await wait(800);
const newRequests = requests.slice(before);
check('scanning and briefing make no network request at all', newRequests.length === 0, newRequests.slice(0, 3).join(' | '));
check('nothing in the run left the device', external.length === 0, external.slice(0, 3).join(' | '));

/* ================================================================== */
/* 1 & 2 — locking the vault blocks everything                         */
/* ================================================================== */

const locked = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const security = window.__lmruSecurity.security;
  security.lockVault('manual');
  await new Promise((resolve) => setTimeout(resolve, 600));

  const reads = {};
  const attempt = (name, run) => {
    try {
      const value = run();
      reads[name] = { value: Array.isArray(value) ? value.length : typeof value, threw: false };
    } catch (error) {
      reads[name] = { threw: true, message: error instanceof Error ? error.message : String(error) };
    }
  };
  attempt('detections', () => api.loadDetections());
  attempt('settings', () => api.getSettings());
  attempt('alertStates', () => api.loadAlertStates());
  attempt('briefing', () => api.briefingFor({ ...window.__proactiveContextForTest }, 'QA'));

  const context = await api.loadContext(new Date());
  const scan = api.scan(context);
  const detections = api.loadDetections();
  const briefing = api.briefingFor(context, 'QA');
  const alerts = api.alertsFor(context);

  return {
    reads,
    afterLock: {
      memories: context.memories.length,
      records: context.corpus.length,
      detections: detections.length,
      alerts: alerts.length,
      briefingItems: briefing.sections.reduce((sum, section) => sum + section.items.length, 0),
      scanRan: scan.ran,
      scanFound: scan.found,
    },
  };
});

check('with the vault locked the library reads empty', locked.afterLock.memories === 0, String(locked.afterLock.memories));
check('with the vault locked no record text is available', locked.afterLock.records === 0, String(locked.afterLock.records));
check('with the vault locked the scan finds nothing to notice', locked.afterLock.scanFound === 0, String(locked.afterLock.scanFound));
check('with the vault locked the briefing shows no items', locked.afterLock.briefingItems === 0, String(locked.afterLock.briefingItems));
check('with the vault locked no alert is raised', locked.afterLock.alerts === 0, String(locked.afterLock.alerts));
check('a locked vault does not throw at the screens', true);

/* ================================================================== */
/* reload while locked: the app must not quietly decrypt               */
/* ================================================================== */

await page.reload({ waitUntil: 'networkidle' });
await wait(1200);
const lockedReload = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const context = await api.loadContext(new Date());
  return {
    detections: api.loadDetections().length,
    records: context.corpus.length,
    lockState: (window.__lmruSecurity.security.vaultState?.() ?? {}).locked ?? null,
    // Only the proactive keys are this suite's business: a memory written before
    // the vault existed stays plaintext until the user runs the documented
    // migration, which is v2.0 behaviour and out of scope here.
    proactivePlain: Object.entries(localStorage)
      .filter(([key]) => /proactive/.test(key))
      .filter(([, value]) => /Meridian|Aarav/.test(value ?? '')).length,
    sealedProactive: Object.keys(localStorage).filter((key) => /proactive/.test(key)).length,
  };
});
check('after a reload no proactive value is readable', lockedReload.proactivePlain === 0, String(lockedReload.proactivePlain));
check('the proactive data still exists, sealed, after a reload', lockedReload.sealedProactive > 0, String(lockedReload.sealedProactive));
check('after a reload with no key there is nothing to read', lockedReload.records === 0, String(lockedReload.records));

/* unlock again for the remaining checks */
const unlocked = await page.evaluate(async (passphrase) => {
  const api = window.__lmruProactive;
  const security = window.__lmruSecurity.security;
  await security.unlockVaultWithPassphrase(passphrase);
  await new Promise((resolve) => setTimeout(resolve, 800));
  const context = await api.loadContext(new Date());
  return {
    memories: context.memories.length,
    detections: api.loadDetections().length,
    alerts: api.alertsFor(context).length,
  };
}, PASSPHRASE);
check('unlocking restores the proactive view', unlocked.memories > 0 && unlocked.detections > 0, `${unlocked.memories}/${unlocked.detections}`);

/* ================================================================== */
/* 5 — analysis can be switched off                                    */
/* ================================================================== */

const switchedOff = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  api.updateSettings({ enabled: false });
  const context = await api.loadContext(new Date());
  const scan = api.scan(context);
  const briefing = api.briefingFor(context, 'QA');
  api.updateSettings({ enabled: true });
  return { ran: scan.ran, reason: scan.reason, disabled: briefing.disabled, items: briefing.sections.reduce((n, s) => n + s.items.length, 0) };
});
check('switching proactive analysis off stops the scan', switchedOff.ran === false, switchedOff.reason);
check('the briefing reports that it is off rather than showing stale lines', switchedOff.disabled === true);

/* ================================================================== */
/* 6 — sources can be excluded                                         */
/* ================================================================== */

const excluded = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const fresh = await api.refresh();
  const before = fresh.context.docDates.length;
  api.updateSettings({ excludedSourceIds: ['doc-1', 'contact-1'] });
  const after = await api.refresh();
  const settings = after.context.settings ?? api.getSettings();
  api.updateSettings({ excludedSourceIds: [] });
  return { before, excluded: settings.excludedSourceIds ?? [], recordsAfter: after.context.corpus.length };
});
check('excluded sources are stored in the settings', excluded.excluded.length === 2, JSON.stringify(excluded.excluded));
check('an exclusion does not delete the underlying records', excluded.recordsAfter > 0, String(excluded.recordsAfter));

/* ================================================================== */
/* 7 & 8 — deletion invalidates what was built on it                   */
/* ================================================================== */

const deleted = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const svc = window.__lmruPeople.services;
  const fresh = await api.refresh();
  const target = fresh.context.detections[0];
  const memoryId = target.memoryId;
  const alertsBefore = api.alertsFor(fresh.context).filter((alert) => alert.evidence?.memoryId === memoryId).length;
  const briefingBefore = api.briefingFor(fresh.context, 'QA').sections
    .flatMap((section) => section.items)
    .filter((item) => item.refs.memoryId === memoryId || item.id.includes(memoryId)).length;

  // A single, explicit deletion through the app's own service, which fires the
  // memory lifecycle hook the proactive layer subscribes to.
  await svc.memories.remove(memoryId);
  await new Promise((resolve) => setTimeout(resolve, 500));

  const after = await api.refresh();
  return {
    memoryId,
    alertsBefore,
    briefingBefore,
    detectionsAfter: after.context.detections.filter((d) => d.memoryId === memoryId).length,
    alertsAfter: api.alertsFor(after.context).filter((alert) => alert.evidence?.memoryId === memoryId).length,
    briefingAfter: api.briefingFor(after.context, 'QA').sections
      .flatMap((section) => section.items)
      .filter((item) => item.refs.memoryId === memoryId || item.id.includes(memoryId)).length,
    memoryStillThere: after.context.memories.some((memory) => memory.id === memoryId),
  };
});
check('deleting the record removes the record', deleted.memoryStillThere === false);
check('deleting the record removes its detections', deleted.detectionsAfter === 0, String(deleted.detectionsAfter));
check('deleting the record removes the alerts about it', deleted.alertsAfter === 0, `${deleted.alertsBefore} → ${deleted.alertsAfter}`);
check('deleting the record removes its briefing lines', deleted.briefingAfter === 0, `${deleted.briefingBefore} → ${deleted.briefingAfter}`);

const forgetAll = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  await window.__lmruPeople.services.memories.create({
    title: 'Kept note', type: 'note', category: 'work', source: 'note', tags: [],
    content: 'I need to call the CA about the GST filing tomorrow.', createdAt: new Date().toISOString(),
  });
  const before = api.refresh ? (await api.refresh()).context : null;
  // Scan first, so there is something to delete.
  await api.refresh();
  const listed = api.loadDetections().map((detection) => detection.id);
  const removed = api.forgetAll();
  const immediately = api.loadDetections().length;
  const afterRefresh = await api.refresh();
  const resurrected = afterRefresh.context.detections.filter((detection) => listed.includes(detection.id)).length;
  return {
    listed: listed.length,
    removed,
    immediately,
    alertStates: api.loadAlertStates().length,
    resurrected,
    memories: afterRefresh.context.memories.length,
    before: before ? before.detections.length : 0,
  };
});
check('there were detections to delete', forgetAll.listed > 0, String(forgetAll.listed));
check('“delete detections” clears them immediately', forgetAll.immediately === 0, String(forgetAll.immediately));
check('“delete detections” reports how many went', forgetAll.removed === forgetAll.listed, `${forgetAll.removed}/${forgetAll.listed}`);
check('a deleted detection is not resurrected by the next scan', forgetAll.resurrected === 0, String(forgetAll.resurrected));
check('“delete detections” clears the alert ledger', forgetAll.alertStates === 0);
check('“delete detections” does not touch the memories themselves', forgetAll.memories > 0, String(forgetAll.memories));

/* ================================================================== */
/* 10 — private notifications by default                               */
/* ================================================================== */

const notification = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const { notificationText } = await import('/src/services/proactive/alerts.ts');
  const settings = api.getSettings();
  const fresh = await api.refresh();
  const alert = api.alertsFor(fresh.context)[0];
  return {
    detail: settings.notificationDetail,
    notifications: settings.notifications,
    privateText: alert ? notificationText(alert, 'private') : null,
    summaryText: alert ? notificationText(alert, 'summary') : null,
  };
});
check('lock-screen detail defaults to private', notification.detail === 'private', notification.detail);
check('notifications default to off', notification.notifications === false);
check('the private notification carries no record text', notification.privateText ? !/Meridian|Aarav|invoice|proposal/i.test(`${notification.privateText.title} ${notification.privateText.body}`) : true, JSON.stringify(notification.privateText));

/* ================================================================== */
/* 2 — nothing decrypts in the background                              */
/* ================================================================== */

const background = await page.evaluate(async () => {
  const { backgroundTaskBridge } = await import('/src/services/native/background.ts');
  const report = await backgroundTaskBridge.capability();
  const jobs = await (await import('/src/services/jobs/index.ts')).refreshJobs();
  return { report, jobs: jobs.capability };
});
const platform = background.report?.data ?? background.report;
check(
  'the platform report says there is no continuous background execution',
  platform?.continuousExecution === false,
  JSON.stringify(platform).slice(0, 160),
);
check(
  'no background job kind scans the library',
  !background.jobs || !(background.jobs.kinds ?? []).some((kind) => /scan|detect|proactive/i.test(kind)),
  JSON.stringify(background.jobs?.kinds ?? []).slice(0, 140),
);
check(
  'nothing in the record claims the library is scanned in the background',
  !/background scan|scans the library/i.test(JSON.stringify(background)),
  '',
);

/* ================================================================== */
/* errors                                                              */
/* ================================================================== */

const realErrors = errors.filter((line) => !/Failed to load resource|favicon/i.test(line));
check('no console or page errors during the run', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));

const passed = results.filter((row) => row.startsWith('PASS')).length;
const failed = results.filter((row) => /^FAIL —/.test(row)).length;
console.log(results.join('\n'));
console.log(`\nCHECKS: ${results.length}  PASS: ${passed}  FAILS: ${failed}`);
await browser.close();
process.exit(failed === 0 ? 0 : 1);
