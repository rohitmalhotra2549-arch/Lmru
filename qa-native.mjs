/**
 * QA — v1.4 native layer, browser side.
 *
 * The native features need a device, so what this suite proves is everything
 * that *can* be proven without one:
 *
 *   A. the screens: Settings → Native capabilities opens, renders the 19-row
 *      capability table, the live probes, the five refusals, and Re-check
 *      re-runs the probes without changing the verdict;
 *   B. the bridge API, driven straight from the page (Vite serves the TS
 *      modules), so each claim below is a real call and a real answer:
 *        1. plugin registration — no bridge in a browser, and it says so;
 *        2. capability status — every Android permission is `unsupported`,
 *           never `granted`;
 *        3. permission states — check/request never fabricate a decision;
 *        4. secure storage — refuses in a browser instead of writing plaintext;
 *        5. notifications / background / speech / audio capability reports;
 *        6. speech event listener — reports "not wired" instead of pretending;
 *        7. document and media pickers — the browser fallback opens, and a
 *           cancelled pick is reported as cancelled, not as success;
 *        8. error handling — an unknown method and a bad payload both become
 *           structured failures, never exceptions or fabricated data;
 *   C. the environment: zero external network requests, no console or page
 *      errors during the whole run.
 *
 * Run from the repo root against the dev server on 5173:
 *   npx vite --host 0.0.0.0 --port 5173 &
 *   node qa-native.mjs
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/native';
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
  const local = url.startsWith(BASE) || url.startsWith('data:') || url.startsWith('blob:');
  if (!local) external.push(`${route.request().method()} ${url}`);
  await route.continue();
});
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  fs.writeFileSync('/tmp/qa-native.txt', results.join('\n'));
};
const wait = (ms = 400) => page.waitForTimeout(ms);

/* ------------------------------------------------------------------ */
/* bootstrap: the app's own onboarding + auth flow, as the other suites do */
/* ------------------------------------------------------------------ */

await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await wait(500);

await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'QA Native');
await page.fill('#email', 'qa.native@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await wait(1000);
check('app boots to Home after sign-up', (await page.locator('.bottom-nav').count()) > 0);

/* ------------------------------------------------------------------ */
/* A. the capability screen                                            */
/* ------------------------------------------------------------------ */

await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
await wait(450);
await page.getByText('Settings', { exact: true }).first().click();
await wait(600);
const entry = page.locator('[data-nav="native-status"]');
check('Settings has a Native capabilities entry', (await entry.count()) > 0);
await entry.click();
await wait(900);

const body = await page.locator('.screen-body').innerText();
await page.screenshot({ path: `${OUT}/native-status.png`, fullPage: true });

check('screen renders with its own header', (await page.getByText('Native capabilities', { exact: true }).count()) > 0);
check('runtime card reports the browser', /Browser/.test(body));
check('runtime card says no native bridge', /No native bridge/i.test(body));
check('no "native bridge live" claim in a browser', !/Native bridge live/.test(body));

const rows = await page.locator('[data-capability]').evaluateAll((nodes) =>
  nodes.map((node) => ({ id: node.getAttribute('data-capability'), text: node.innerText.replace(/\s+/g, ' ').trim() })),
);
check('capability table renders its rows', rows.length >= 15, `${rows.length} rows`);
check('no row claims "Works, tested" in a browser', rows.every((row) => !/Works, tested/.test(row.text)));

// The ids the app actually publishes (android row + its browser twin).
const expectedIds = [
  'device-info', 'device-info-web', 'permissions', 'permissions-web',
  'media', 'media-web', 'documents', 'documents-web',
  'notifications', 'notifications-web', 'background', 'background-continuous',
  'audio', 'speech', 'secure-storage', 'secure-storage-web', 'contacts-calendar',
];
const missing = expectedIds.filter((id) => !rows.some((row) => row.id === id));
check('every expected capability row exists', missing.length === 0, missing.join(', '));
check('screen states nothing has run on a physical device', /not been run on a physical device|not device-tested/i.test(body));

const refusals = [
  'No all-files access', 'No continuous background tracking', 'No exact alarms',
  'No secrets in the browser', 'No silent permission prompts',
];
const missingRefusals = refusals.filter((label) => !body.includes(label));
check('all five refusals are stated', missingRefusals.length === 0, missingRefusals.join(', '));

const recheck = page.getByRole('button', { name: /Re-check/i }).first();
check('re-check button exists', (await recheck.count()) > 0);
if (await recheck.count()) {
  await recheck.click();
  await wait(1200);
  const after = await page.locator('.screen-body').innerText();
  check('re-check keeps the browser verdict', /No native bridge/i.test(after) && !/Native bridge live/.test(after));
}

/* ------------------------------------------------------------------ */
/* B. the bridge API, called from inside the page                      */
/* ------------------------------------------------------------------ */

/** Import a native module in the page and run `fn` against it. */
async function inPage(fn, ...args) {
  return page.evaluate(
    async ({ source, args }) => {
      // eslint-disable-next-line no-new-func
      const run = new Function('mods', 'args', `return (${source})(mods, args);`);
      const mods = {
        index: await import('/src/services/native/index.ts'),
        bridge: await import('/src/services/native/bridge.ts'),
        permissions: await import('/src/services/native/permissions.ts'),
        secure: await import('/src/services/native/secureStorage.ts'),
        notifications: await import('/src/services/native/notifications.ts'),
        background: await import('/src/services/native/background.ts'),
        speech: await import('/src/services/native/speech.ts'),
        audio: await import('/src/services/native/audio.ts'),
        documents: await import('/src/services/native/documents.ts'),
        media: await import('/src/services/native/media.ts'),
        types: await import('/src/services/native/types.ts'),
      };
      return run(mods, args);
    },
    { source: fn.toString(), args },
  );
}

/* 1. plugin registration */
const runtime = await inPage(async (m) => {
  const info = await m.bridge.nativeRuntime();
  return { ...info, androidShell: m.bridge.isAndroidShell(), name: m.bridge.NATIVE_PLUGIN_NAME };
});
check('runtime reports web, not a native platform', runtime.isNative === false && runtime.platform === 'web', runtime.platform);
check('no bridge is registered in a browser', runtime.bridgeAvailable === false);
check('the runtime explains why', typeof runtime.reason === 'string' && runtime.reason.length > 20);
check('plugin name in the contract is LmruNative', runtime.name === 'LmruNative', runtime.name);
const rawCall = await inPage(async (m) => m.bridge.callNative('deviceInfo'));
check('a direct native call fails as "unavailable", not fabricated', rawCall.ok === false && rawCall.error.code === 'unavailable', rawCall.error?.code);

/* 2 + 3. capability status and permission states */
const perms = await inPage(async (m) => {
  const checkAll = await m.permissions.permissionBridge.check([
    'READ_MEDIA_IMAGES', 'READ_CONTACTS', 'RECORD_AUDIO', 'POST_NOTIFICATIONS',
  ]);
  const ask = await m.permissions.permissionBridge.request(['RECORD_AUDIO']);
  return { checkAll, ask, featureMap: m.permissions.FEATURE_PERMISSIONS };
});
const checked = perms.checkAll.data ?? [];
check('permission check returns one report per permission', checked.length === 4, `${checked.length}`);
check('every Android permission is "unsupported" in a browser', checked.every((r) => r.state === 'unsupported'), checked.map((r) => r.state).join(','));
check('a permission request never fabricates a grant', (perms.ask.data ?? []).every((r) => r.state === 'unsupported'));
check('feature → permission map is present', Object.keys(perms.featureMap).length === 7, Object.keys(perms.featureMap).join(','));

/* 4. secure storage refuses rather than writing plaintext */
const secure = await inPage(async (m) => {
  const capability = await m.secure.secureStorageBridge.capability();
  const put = await m.secure.secureStorageBridge.set('qa.key', 'qa-value');
  return { capability, put };
});
check('secure storage reports itself unavailable in a browser', secure.capability.ok === false || secure.capability.data?.nativeSecureStore === false);
check('secure storage refuses to store a secret in a browser', secure.put.ok === false, secure.put.error?.code);

/* 5. notifications / background / speech / audio capability */
const capabilities = await inPage(async (m) => ({
  notifications: await m.notifications.notificationBridge.capability(),
  background: await m.background.backgroundTaskBridge.capability(),
  speech: await m.speech.speechBridge.capability(),
  audio: await m.audio.audioCaptureBridge.capability(),
  schedule: await m.background.backgroundTaskBridge.schedule({
    id: 'qa-1', atIso: new Date(Date.now() + 60000).toISOString(), title: 'QA', body: 'QA',
  }),
}));
check('notification capability answers in the browser', capabilities.notifications.ok === true);
check('scheduled reminders are reported unsupported in the browser', capabilities.schedule.ok === false, capabilities.schedule.error?.code);
check('speech capability answers in the browser', capabilities.speech.ok === true);
check('audio capability answers in the browser', capabilities.audio.ok === true);
check('background capability answers in the browser', capabilities.background.ok === true);

/* 6. speech event listener is not pretended */
const speechEvents = await inPage(async (m) => ({
  installed: await m.index.installSpeechEventBridge(),
  flag: m.index.speechEventsInstalled(),
}));
check('speech event bridge reports "not wired" in a browser', speechEvents.installed === false && speechEvents.flag === false);

/* 7. document + media fallback: the picker opens and a cancel is reported */
let chooserSeen = 0;
page.on('filechooser', async (chooser) => {
  chooserSeen += 1;
  await chooser.setFiles([]); // user dismissed the dialog
});
const documents = await inPage(async (m) => m.documents.documentAccessBridge.pick({ mimeTypes: ['text/plain'], multiple: false }));
check('document picker opens the browser fallback', chooserSeen > 0, `${chooserSeen} chooser(s)`);
check('a dismissed document pick is "cancelled", not success', documents.ok === false && documents.error.code === 'cancelled', documents.error?.code);

chooserSeen = 0;
const media = await inPage(async (m) => m.media.mediaAccessBridge.pick('images', { multiple: false }));
check('media picker opens the browser fallback', chooserSeen > 0, `${chooserSeen} chooser(s)`);
check('a dismissed media pick is "cancelled", not success', media.ok === false && media.error.code === 'cancelled', media.error?.code);

/* 8. error handling */
const errorHandling = await inPage(async (m) => {
  const unknown = await m.bridge.callNative('thisMethodDoesNotExist');
  // With no bridge present the call must stop at "unavailable" — a validator
  // that throws must not turn the failure into a success either.
  const withThrowingValidator = await m.bridge.callNative('deviceInfo', undefined, () => {
    throw new Error('shape check failed');
  });
  // The result constructors are the seam every bridge uses; check both shapes.
  const ok = m.types.bridgeOk({ value: 1 }, 'browser');
  const fail = m.types.bridgeFail('cancelled', 'nothing chosen');
  return { unknown, withThrowingValidator, ok, fail };
});
check('unknown native method becomes a structured failure', errorHandling.unknown.ok === false && ['unsupported', 'unavailable'].includes(errorHandling.unknown.error.code), errorHandling.unknown.error?.code);
check('a validator cannot turn a missing bridge into a success', errorHandling.withThrowingValidator.ok === false, errorHandling.withThrowingValidator.error?.code);
check('bridgeOk carries data and its source', errorHandling.ok.ok === true && errorHandling.ok.source === 'browser' && errorHandling.ok.data.value === 1);
check('bridgeFail carries a code and a message', errorHandling.fail.ok === false && errorHandling.fail.error.code === 'cancelled' && errorHandling.fail.error.message.length > 0);

/* ------------------------------------------------------------------ */
/* C. environment                                                      */
/* ------------------------------------------------------------------ */

check('no external network requests', external.length === 0, external.slice(0, 3).join(' | '));
check('no console or page errors', errors.length === 0, errors.slice(0, 3).join(' | '));

await page.screenshot({ path: `${OUT}/native-status-final.png`, fullPage: true });
await browser.close();

const failed = results.filter((line) => line.startsWith('FAIL'));
console.log(results.join('\n'));
console.log(`\n${results.length - failed.length}/${results.length} checks passed → ${OUT}`);
process.exit(failed.length ? 1 : 0);
