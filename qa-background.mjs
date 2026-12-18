/**
 * QA — Background intelligence (v1.9).
 *
 * Runs in a browser, where there is no WorkManager and no AlarmManager. That is
 * the point: this suite proves the app *says so* at every layer rather than
 * pretending a job ran.
 *
 *   A. the bridges report `unavailable` with a reason, and the job ledger starts
 *      empty instead of inventing history;
 *   B. enqueuing, cancelling, maintenance, re-arming and notification actions all
 *      return honest failures or no-ops in a browser — never a fake success;
 *   C. the wiring is right where it can be checked statically: reminders go
 *      through AlarmManager (the background bridge), jobs go through WorkManager,
 *      and the two are never mixed;
 *   D. notification text is generic, so a lock screen never shows what a reminder
 *      was about.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/background';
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

/* ---------------- A. capability, stated honestly ---------------- */

const capability = await page.evaluate(async () => {
  const work = await import('/src/services/native/work.ts');
  return { cap: await work.workBridge.capability(), kinds: work.WORK_KINDS };
});
check('WorkManager is unavailable in a browser, and says so', capability.cap.ok && capability.cap.data.available === false);
check('the reason is a sentence, not a code', typeof capability.cap.data.reason === 'string' && capability.cap.data.reason.length > 10, capability.cap.data.reason);
check('the three job kinds are declared up front', capability.kinds.length === 3 && capability.kinds.includes('schedule-rearm'));
check('unique work is not claimed in a browser', capability.cap.data.uniqueWork === false);
check('retry is not claimed in a browser', capability.cap.data.retry === false);

const jobState = await page.evaluate(async () => {
  const jobs = await import('/src/services/jobs/index.ts');
  const refreshed = await jobs.refreshJobs();
  return {
    ok: refreshed.ok,
    error: refreshed.error,
    available: refreshed.capability ? refreshed.capability.available : null,
    records: jobs.jobRecords().map((row) => ({ kind: row.kind, state: row.state, attempts: row.attempts })),
  };
});
check('refreshing job state never invents a run', jobState.available === false && jobState.records.every((row) => row.state === 'UNKNOWN'));
check('every job kind has a ledger row', jobState.records.length === 3, `${jobState.records.length}`);
check('no job claims to have run', jobState.records.every((row) => row.state === 'UNKNOWN' && row.attempts === 0));

const maintenance = await page.evaluate(async () => {
  const jobs = await import('/src/services/jobs/index.ts');
  return jobs.runOpenAppMaintenance();
});
check('open-app maintenance fails honestly in a browser', maintenance.ok === false);
check('all three jobs are reported as skipped, not run', maintenance.skipped.length === 3, maintenance.skipped.join(','));
check('nothing was enqueued', maintenance.enqueued.length === 0);
check('the note explains why a browser cannot do this', /browser tab cannot run work/i.test(maintenance.notes.join(' ')));

const enqueue = await page.evaluate(async () => {
  const jobs = await import('/src/services/jobs/index.ts');
  const attempt = await jobs.enqueueJob('integrity-check');
  const cancel = await jobs.cancelJob('integrity-check');
  return { attempt: { ok: attempt.ok, error: attempt.error }, cancel };
});
check('enqueuing a job in a browser returns a real failure', enqueue.attempt.ok === false && /Android/i.test(enqueue.attempt.error ?? ''), enqueue.attempt.error);
check('cancelling a non-existent job is refused rather than reported as done', enqueue.cancel === false);

/* ---------------- B. reminder scheduling ---------------- */

const scheduling = await page.evaluate(async () => {
  const scheduler = await import('/src/services/reminders/scheduler.ts');
  const future = new Date(Date.now() + 3_600_000).toISOString();
  const past = new Date(Date.now() - 3_600_000).toISOString();
  const reminder = (id, dueAt, status = 'active', frequency = 'once') => ({
    id, title: `Synthetic ${id}`, dueAt, frequency, status, isDemo: false, createdAt: new Date().toISOString(),
  });

  const report = await scheduler.syncReminders([
    reminder('r1', future),
    reminder('r2', past),
    reminder('r3', future, 'completed'),
  ]);
  const rows = scheduler.schedules().map((row) => ({ reminderId: row.reminderId, state: row.state, dedupeKey: row.dedupeKey }));
  const safe = scheduler.safeNotificationText({ id: 'r1', title: 'Pay the electricity bill', dueAt: future });
  const rearm = await scheduler.rearmAll([reminder('r1', future)]);
  const actions = await scheduler.applyNotificationActions(
    { complete: async () => {}, snooze: async () => ({}) },
    [],
  );
  return {
    report,
    rows,
    safe,
    route: scheduler.routeForReminder('r1'),
    rearm,
    actions,
  };
});
check('scheduling reports the platform as unsupported in a browser', scheduling.report.unsupported === true);
check('only the future, active reminder is attempted', scheduling.report.attempted === 1, `attempted=${scheduling.report.attempted}`);
check('an overdue reminder is skipped, not armed in the past', scheduling.report.skipped >= 1);
check('nothing is reported as armed', scheduling.report.scheduled === 0);
check('the mirror records why a reminder is not armed', scheduling.rows.some((row) => row.state === 'unsupported' || row.state === 'failed'), JSON.stringify(scheduling.rows));
check('a completed reminder gets no schedule row', !scheduling.rows.some((row) => row.reminderId === 'r3'));
check('the note says a closed tab cannot wake itself', /closed tab|browser/i.test(scheduling.report.notes.join(' ')));
check('notification text is generic by default', scheduling.safe.title === 'Reminder' && !/electricity/i.test(scheduling.safe.body), scheduling.safe.body);
check('the notification body still tells the time', /\d/.test(scheduling.safe.body));
check('a reminder deep link is a route, not free text', scheduling.route === 'reminder:r1');
check('re-arming in a browser reports unsupported', scheduling.rearm.unsupported === true && scheduling.rearm.restored === 0);
check('with no notification actions there is nothing to apply', scheduling.actions.applied === 0 && scheduling.actions.snoozed.length === 0);

/* ---------------- C. the wiring is right ---------------- */

const wiring = await page.evaluate(async () => {
  const schedulerSrc = await fetch('/src/services/reminders/scheduler.ts').then((r) => r.text());
  const jobsSrc = await fetch('/src/services/jobs/index.ts').then((r) => r.text());
  const backgroundSrc = await fetch('/src/services/native/background.ts').then((r) => r.text());
  const jobBridgeSrc = await fetch('/src/services/native/work.ts').then((r) => r.text());
  return { schedulerSrc, jobsSrc, backgroundSrc, jobBridgeSrc };
});
check('reminders are scheduled through the alarm bridge', /backgroundTaskBridge\.schedule/.test(wiring.schedulerSrc));
check('the reminder scheduler never touches WorkManager', !/workBridge|native\/work/.test(wiring.schedulerSrc));
check('background jobs are enqueued through the work bridge', /workBridge\.enqueue/.test(wiring.jobsSrc));
check('no polling interval is defined anywhere in the job layer', !/setInterval|setTimeout\(\s*run/i.test(wiring.jobsSrc));
check('the alarm bridge names AlarmManager, not exact alarms', /setAndAllowWhileIdle/.test(wiring.backgroundSrc));
check('the work bridge declares the three job kinds', /schedule-rearm/.test(wiring.jobBridgeSrc) && /missed-reminders/.test(wiring.jobBridgeSrc) && /integrity-check/.test(wiring.jobBridgeSrc));

/* ---------------- D. the status screen states it ---------------- */

await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
await page.waitForTimeout(300);
await page.getByRole('button', { name: /^Settings$/i }).first().click();
await page.waitForTimeout(600);
await page.locator('[data-nav="native-status"]').click();
await page.waitForTimeout(1200);
const nativeText = await page.locator('body').innerText();
check('the status screen has a contacts/calendar/background section', /contacts, calendar & background, right now/i.test(nativeText));
check('it reports the contacts provider honestly', /Contacts provider/.test(nativeText));
check('it reports the calendar provider honestly', /Calendar provider/.test(nativeText));
check('it reports WorkManager honestly', /WorkManager \(background jobs\)/.test(nativeText));
check('it reports reminder alarms honestly', /Reminder alarms/.test(nativeText));
check('it says exact alarms were not requested', /exact alarms: not requested/i.test(nativeText));
check('it states the force-stop limitation plainly', /force-stop/i.test(nativeText) && /nothing until the app is opened again/i.test(nativeText));
check('it reports notification channels and permission', /Notification permission & channels/.test(nativeText));
await shot('01-native-status-v19');

/* ---------------- E. storage ---------------- */

const stores = await page.evaluate(
  () =>
    new Promise((resolve) => {
      const request = indexedDB.open('lmru-documents');
      request.onsuccess = () => {
        resolve([...request.result.objectStoreNames]);
        request.result.close();
      };
      request.onerror = () => resolve([]);
    }),
);
check('job and reminder-schedule stores exist', stores.includes('jobs') && stores.includes('reminderSchedule'), stores.join(','));

/* ---------------- report ---------------- */
const fails = results.filter((r) => r.startsWith('FAIL'));
console.log(results.join('\n'));
console.log(`\nPASS: ${results.length - fails.length} / ${results.length}`);
console.log(`FAILS: ${fails.length}`);
console.log(`console errors: ${errors.length}${errors.length ? ` \u2192 ${errors.join(' | ')}` : ''}`);
await browser.close();
