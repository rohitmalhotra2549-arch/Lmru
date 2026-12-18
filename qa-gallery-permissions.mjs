/**
 * qa-gallery-permissions.mjs — P26 Phase 2, the gallery access ladder.
 *
 * The ladder decides one thing: may LMRU read the photo library, and if not, why
 * not. Getting it wrong in either direction is a product failure — too generous
 * and the app queries media it has no right to (a Play policy violation), too
 * strict and the user sees "denied" when they actually granted a subset.
 *
 * A browser cannot produce a real Android permission report, so the suite drives
 * the *pure* mapping (`window.__lmruGallery.computeAccess`) with every
 * combination a phone could report, and asserts the invariants that matter:
 *
 *   1. `canScanGallery` is true ONLY for granted-full or a real partial grant;
 *   2. Android 12 and below never becomes `full`, even if a report lies;
 *   3. `partial` is never presented as `full`;
 *   4. permanent denial is only ever fixable through Settings;
 *   5. every level has a reason and a next step a user can act on;
 *   6. the two options the UI offers describe what they actually allow.
 *
 * Run against the dev server on 5173:  node qa-gallery-permissions.mjs
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/gallery-permissions';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:5173';

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();

const errors = [];
const external = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  fs.writeFileSync('/tmp/qa-gallery-permissions.txt', results.join('\n'));
};
const wait = (ms = 400) => page.waitForTimeout(ms);

await page.route('**', async (route) => {
  const url = route.request().url();
  const local = url.startsWith(BASE) || url.startsWith('data:') || url.startsWith('blob:');
  if (!local) external.push(`${route.request().method()} ${url}`);
  await route.continue();
});

/* bootstrap */
await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.setItem('lmru.onboarding.done', '1'));
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await wait(500);
const createBtn = page.getByRole('button', { name: 'Create an account' });
if (await createBtn.count()) {
  await createBtn.click();
  await page.fill('#name', 'QA Gallery');
  await page.fill('#email', 'qa.gallery@example.com');
  await page.fill('#password', 'secret1');
  await page.getByRole('button', { name: 'Create account' }).click();
  await wait(900);
}

const hasFacade = await page.evaluate(() => Boolean(window.__lmruGallery?.computeAccess));
check('the gallery access ladder is published to the page', hasFacade);

if (!hasFacade) {
  await browser.close();
  console.log(results.join('\n'));
  process.exit(1);
}

/* helper that runs the pure mapper inside the page */
const compute = (input) =>
  page.evaluate((payload) => {
    const out = window.__lmruGallery.computeAccess(payload);
    return {
      level: out.level,
      canScanGallery: out.canScanGallery,
      canUsePicker: out.canUsePicker,
      canRequest: out.canRequest,
      mustOpenSettings: out.mustOpenSettings,
      reason: out.reason,
      nextStep: out.nextStep,
    };
  }, input);

const report = (permission, state, permanentlyDenied = false) => ({
  permission,
  state,
  permanentlyDenied,
});

/* ------------------------------------------------------------------ */
/* 1. no native layer                                                  */
/* ------------------------------------------------------------------ */

const noNative = await compute({ native: false, platform: null, sdkInt: null, reports: [] });
check('browser: level is unavailable', noNative.level === 'unavailable', noNative.level);
check('browser: gallery scanning is not claimed', noNative.canScanGallery === false);
check('browser: the picker is still offered', noNative.canUsePicker === true);
check('browser: the reason names the browser', /browser/i.test(noNative.reason), noNative.reason);
check('browser: no request is offered', noNative.canRequest === false);

const ios = await compute({ native: false, platform: 'ios', sdkInt: null, reports: [] });
check('iOS: level is unavailable and named', ios.level === 'unavailable' && /iOS/i.test(ios.reason));

/* ------------------------------------------------------------------ */
/* 2. Android 12 and below — picker only, by policy                    */
/* ------------------------------------------------------------------ */

const oldAndroid = await compute({ native: true, platform: 'android', sdkInt: 30, reports: [] });
check('API 30: level is picker', oldAndroid.level === 'picker', oldAndroid.level);
check('API 30: no gallery scan', oldAndroid.canScanGallery === false);
check('API 30: reason explains the missing permission honestly', /storage permission/i.test(oldAndroid.reason), oldAndroid.reason);
check('API 30: no permission request is dangled', oldAndroid.canRequest === false);

const oldAndroidLying = await compute({
  native: true,
  platform: 'android',
  sdkInt: 31,
  reports: [report('READ_MEDIA_IMAGES', 'granted')],
});
check('API 31: a granted report cannot unlock scanning', oldAndroidLying.canScanGallery === false);

/* ------------------------------------------------------------------ */
/* 3. Android 13+ full grant                                           */
/* ------------------------------------------------------------------ */

const full = await compute({
  native: true,
  platform: 'android',
  sdkInt: 33,
  reports: [report('READ_MEDIA_IMAGES', 'granted')],
});
check('API 33 + granted: level is full', full.level === 'full', full.level);
check('API 33 + granted: scanning allowed', full.canScanGallery === true);
check('API 33 + granted: reason describes what is readable', /photos and screenshots/i.test(full.reason), full.reason);

/* ------------------------------------------------------------------ */
/* 4. Android 14 partial ("Select photos")                             */
/* ------------------------------------------------------------------ */

const partial = await compute({
  native: true,
  platform: 'android',
  sdkInt: 34,
  reports: [report('READ_MEDIA_IMAGES', 'partial'), report('READ_MEDIA_VISUAL_USER_SELECTED', 'granted')],
});
check('API 34 partial: level is partial', partial.level === 'partial', partial.level);
check('API 34 partial: never reported as full', partial.level !== 'full');
check('API 34 partial: scanning the permitted subset is allowed', partial.canScanGallery === true);
check('API 34 partial: reason says only the chosen photos', /nothing else in your gallery/i.test(partial.reason), partial.reason);

const partialViaSelectedOnly = await compute({
  native: true,
  platform: 'android',
  sdkInt: 34,
  reports: [report('READ_MEDIA_IMAGES', 'denied'), report('READ_MEDIA_VISUAL_USER_SELECTED', 'granted')],
});
check('API 34 subset grant alone is treated as partial, not denied', partialViaSelectedOnly.level === 'partial', partialViaSelectedOnly.level);

const partialOnOldApi = await compute({
  native: true,
  platform: 'android',
  sdkInt: 33,
  reports: [report('READ_MEDIA_IMAGES', 'denied'), report('READ_MEDIA_VISUAL_USER_SELECTED', 'granted')],
});
check('API 33: a subset grant cannot exist, so it is not honoured as partial', partialOnOldApi.level !== 'partial', partialOnOldApi.level);

/* ------------------------------------------------------------------ */
/* 5. denial, permanent denial                                         */
/* ------------------------------------------------------------------ */

const denied = await compute({
  native: true,
  platform: 'android',
  sdkInt: 34,
  reports: [report('READ_MEDIA_IMAGES', 'denied')],
});
check('denied: level is denied', denied.level === 'denied', denied.level);
check('denied: the dialog may be shown again', denied.canRequest === true);
check('denied: picker still offered', denied.canUsePicker === true);
check('denied: reason says nothing was read', /Nothing in your photos has been read/i.test(denied.reason), denied.reason);

const blocked = await compute({
  native: true,
  platform: 'android',
  sdkInt: 34,
  reports: [report('READ_MEDIA_IMAGES', 'permanently-denied', true)],
});
check('permanent denial: level is permanently-denied', blocked.level === 'permanently-denied', blocked.level);
check('permanent denial: only Settings can change it', blocked.mustOpenSettings === true && blocked.canRequest === false);
check('permanent denial: next step names Android Settings', /Settings/i.test(blocked.nextStep), blocked.nextStep);

const prompt = await compute({
  native: true,
  platform: 'android',
  sdkInt: 34,
  reports: [report('READ_MEDIA_IMAGES', 'prompt')],
});
check('never-asked: level is picker (not denied)', prompt.level === 'picker', prompt.level);
check('never-asked: a request is offered', prompt.canRequest === true);

/* ------------------------------------------------------------------ */
/* 6. invariant sweep: no report combination can invent access        */
/* ------------------------------------------------------------------ */

const states = ['granted', 'partial', 'denied', 'permanently-denied', 'prompt', 'unsupported'];
const sweep = await page.evaluate((stateList) => {
  const out = [];
  for (const sdk of [23, 30, 32, 33, 34, 35]) {
    for (const images of stateList) {
      for (const selected of stateList) {
        const access = window.__lmruGallery.computeAccess({
          native: true,
          platform: 'android',
          sdkInt: sdk,
          reports: [
            { permission: 'READ_MEDIA_IMAGES', state: images, permanentlyDenied: images === 'permanently-denied' },
            { permission: 'READ_MEDIA_VISUAL_USER_SELECTED', state: selected, permanentlyDenied: selected === 'permanently-denied' },
          ],
        });
        out.push({ sdk, images, selected, level: access.level, scan: access.canScanGallery });
      }
    }
  }
  return out;
}, states);

check('sweep ran every combination', sweep.length === 6 * states.length * states.length, `${sweep.length} combos`);

const illegal = sweep.filter((row) => {
  if (!row.scan) return false;
  if (row.sdk < 33) return true; // nothing allows scanning on API ≤ 32
  if (row.images === 'granted') return false;
  if (row.sdk >= 34 && (row.images === 'partial' || row.selected === 'granted')) return false;
  return true; // any other combination claiming scan is a lie
});
check('no combination claims scanning without a real grant', illegal.length === 0, JSON.stringify(illegal.slice(0, 3)));

const fullLies = sweep.filter((row) => row.level === 'full' && row.images !== 'granted');
check('"full" is only ever produced by a granted READ_MEDIA_IMAGES', fullLies.length === 0, JSON.stringify(fullLies.slice(0, 3)));

const partialWithoutSubset = sweep.filter(
  (row) => row.level === 'partial' && !(row.sdk >= 34 && (row.images === 'partial' || row.selected === 'granted')),
);
check('"partial" is only ever produced by a real subset grant', partialWithoutSubset.length === 0, JSON.stringify(partialWithoutSubset.slice(0, 3)));

/* ------------------------------------------------------------------ */
/* 7. copy and options                                                 */
/* ------------------------------------------------------------------ */

const copy = await page.evaluate(() => {
  const levels = ['full', 'partial', 'picker', 'denied', 'permanently-denied', 'unavailable'];
  return {
    labels: window.__lmruGallery.labels,
    optionCount: window.__lmruGallery.options.length,
    options: window.__lmruGallery.options.map((o) => ({ id: o.id, title: o.title, allows: o.allows, doesNotAllow: o.doesNotAllow })),
    missingLabels: levels.filter((level) => !window.__lmruGallery.labels[level]),
  };
});
check('every level has a user-facing label', copy.missingLabels.length === 0, copy.missingLabels.join(', '));
check('exactly two access options are offered', copy.optionCount === 2, `${copy.optionCount}`);
check('Option A is selected photos', copy.options[0].id === 'selected');
check('Option B is the whole gallery', copy.options[1].id === 'full');
const fullText = copy.options[1].doesNotAllow.join(' ');
check('the full-gallery option says photos are never copied out', /never copies/i.test(fullText), fullText.slice(0, 60));
check('the full-gallery option says nothing is sent anywhere', /never sends them anywhere/i.test(fullText));
check('the full-gallery option limits itself to images', /image files/i.test(copy.options[1].allows.join(' ')));

const reasons = await page.evaluate(() => {
  const inputs = [
    { native: false, platform: null, sdkInt: null, reports: [] },
    { native: true, platform: 'android', sdkInt: 30, reports: [] },
    { native: true, platform: 'android', sdkInt: 33, reports: [{ permission: 'READ_MEDIA_IMAGES', state: 'granted', permanentlyDenied: false }] },
    { native: true, platform: 'android', sdkInt: 34, reports: [{ permission: 'READ_MEDIA_IMAGES', state: 'denied', permanentlyDenied: false }] },
  ];
  return inputs.map((input) => {
    const access = window.__lmruGallery.computeAccess(input);
    return { reason: access.reason, nextStep: access.nextStep };
  });
});
check('every level carries a reason', reasons.every((r) => r.reason && r.reason.length > 20));
check('every level carries a next step', reasons.every((r) => r.nextStep && r.nextStep.length > 10));

/* ------------------------------------------------------------------ */
/* 8. scan gating                                                      */
/* ------------------------------------------------------------------ */

const gating = await page.evaluate(() => {
  const mk = (sdk, state) =>
    window.__lmruGallery.computeAccess({
      native: true,
      platform: 'android',
      sdkInt: sdk,
      reports: [{ permission: 'READ_MEDIA_IMAGES', state, permanentlyDenied: state === 'permanently-denied' }],
    });
  return {
    paused: window.__lmruGallery.canStartScan(mk(34, 'granted'), { paused: true }),
    denied: window.__lmruGallery.canStartScan(mk(34, 'denied'), { paused: false }),
    ready: window.__lmruGallery.canStartScan(mk(34, 'granted'), { paused: false }),
  };
});
check('paused settings block a scan', gating.paused.ok === false && /paused/i.test(gating.paused.reason), gating.paused.reason);
check('denied access blocks a scan with the access reason', gating.denied.ok === false && gating.denied.reason.length > 20);
check('full access and not paused allows a scan', gating.ready.ok === true);

/* ------------------------------------------------------------------ */
/* 9. environment                                                      */
/* ------------------------------------------------------------------ */

check('no external network requests', external.length === 0, external.join(', '));
check('no console or page errors', errors.length === 0, errors.slice(0, 2).join(' | '));

await page.screenshot({ path: `${OUT}/gallery-permissions.png`, fullPage: false });
await browser.close();

const pass = results.filter((r) => r.startsWith('PASS')).length;
const fail = results.filter((r) => r.startsWith('FAIL')).length;
console.log(results.join('\n'));
console.log(`\nCHECKS: ${results.length}  PASS: ${pass}  FAILS: ${fail}`);
process.exit(fail === 0 ? 0 : 1);
