/**
 * qa-gallery-bridge.mjs — P27, the native contract and the honesty of the bridge.
 *
 * Two halves:
 *
 *   A. **static contract** (read from disk, not from the running app): the seven
 *      gallery methods exist in Kotlin, are listed in `METHODS`, are called from
 *      TypeScript, and nothing was renamed or duplicated. The permission alias for
 *      Android 14 partial access is present.
 *   B. **runtime honesty** (in a browser): every gallery call fails with
 *      `unsupported` and says why. A browser must never return photos, a count or
 *      bytes — there is no photo library here, and a stub that pretended otherwise
 *      would poison every later phase.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = '/home/user/let-me-remind-you';
const OUT = '/home/user/qa/gallery-bridge';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:5173';

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
};

/* ------------------------------------------------------------------ */
/* A. static contract                                                  */
/* ------------------------------------------------------------------ */

const plugin = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/letmeremindyou/app/LmruNativePlugin.kt'), 'utf8');
const galleryKt = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/letmeremindyou/app/bridges/GalleryBridge.kt'), 'utf8');
const galleryTs = fs.readFileSync(path.join(ROOT, 'src/services/native/gallery.ts'), 'utf8');
const permKt = fs.readFileSync(path.join(ROOT, 'android/app/src/main/java/com/letmeremindyou/app/bridges/PermissionBridge.kt'), 'utf8');
const manifest = fs.readFileSync(path.join(ROOT, 'android/app/src/main/AndroidManifest.xml'), 'utf8');

const EXPECTED = [
  'galleryCapability',
  'galleryPermissionState',
  'galleryCount',
  'galleryQueryPage',
  'galleryGetItem',
  'galleryOpenThumbnail',
  'galleryReadBytes',
];

const kotlinMethods = [...plugin.matchAll(/@PluginMethod\s+fun\s+([A-Za-z0-9]+)/g)].map((m) => m[1]);
check('the plugin exposes 80 methods (73 + the 7 gallery ones)', kotlinMethods.length === 80, `${kotlinMethods.length}`);
check('no method name is declared twice', new Set(kotlinMethods).size === kotlinMethods.length);
check(
  'no previously existing method was renamed away',
  ['pickMedia', 'readDocumentBytes', 'ocrCapability', 'startAudioRecording', 'bridgeInfo', 'secureCapability'].every((m) => kotlinMethods.includes(m)),
);
for (const method of EXPECTED) {
  check(`Kotlin implements ${method}`, kotlinMethods.includes(method));
}

const methodsBlock = plugin.match(/val METHODS = listOf\(([\s\S]*?)\)/);
const declared = new Set(methodsBlock ? [...methodsBlock[1].matchAll(/"([A-Za-z0-9]+)"/g)].map((m) => m[1]) : []);
for (const method of EXPECTED) {
  check(`METHODS lists ${method}`, declared.has(method));
}
check('METHODS lists exactly the implemented methods', [...declared].every((m) => kotlinMethods.includes(m)) && declared.size === kotlinMethods.length);

for (const method of EXPECTED) {
  check(`TypeScript calls ${method}`, galleryTs.includes(`'${method}'`));
}
const galleryInterface = fs.readFileSync(path.join(ROOT, 'src/services/native/types.ts'), 'utf8').match(/export interface GalleryBridge \{([\s\S]*?)\n\}/);
const interfaceMethods = galleryInterface ? [...galleryInterface[1].matchAll(/^\s{2}([a-zA-Z]+)\(/gm)].map((m) => m[1]) : [];
check('the TS wrapper declares all seven as one interface', interfaceMethods.length === 7, interfaceMethods.join(','));

check('GalleryBridge refuses with permission-required', /failure\("permission-required"/.test(galleryKt));
check('GalleryBridge never touches the deprecated DATA column', !/MediaStore\.Images\.Media\.DATA\b/.test(galleryKt));
check('GalleryBridge queries images only', /MediaStore\.Images\.Media\.EXTERNAL_CONTENT_URI/.test(galleryKt) && !/MediaStore\.Video|MediaStore\.Audio|MediaStore\.Files/.test(galleryKt));
check('GalleryBridge caps image reads at 12 MB', /MAX_IMAGE_BYTES = 12 \* 1024 \* 1024/.test(galleryKt));
check('GalleryBridge paginates with a keyset cursor, not an offset', /DATE_ADDED} < \?/.test(galleryKt) && !/LIMIT \$\{.*\} OFFSET/.test(galleryKt));
check('GalleryBridge downsamples thumbnails', /inSampleSize/.test(galleryKt) && /inJustDecodeBounds/.test(galleryKt));
check('GalleryBridge rejects with codes rather than raw exceptions', /call\.reject\(|failure\("unavailable"/.test(plugin + galleryKt));
check('PermissionBridge knows the Android 14 subset permission', /READ_MEDIA_VISUAL_USER_SELECTED/.test(permKt));
check('the manifest declares the subset permission', /READ_MEDIA_VISUAL_USER_SELECTED/.test(manifest));
const manifestWithoutComments = manifest.replace(/<!--[\s\S]*?-->/g, '');
check(
  'the manifest still refuses all-files access',
  !/MANAGE_EXTERNAL_STORAGE|READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE/.test(manifestWithoutComments),
);

/* ------------------------------------------------------------------ */
/* B. runtime honesty in a browser                                     */
/* ------------------------------------------------------------------ */

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));
const wait = (ms = 400) => page.waitForTimeout(ms);

await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.evaluate(() => localStorage.setItem('lmru.onboarding.done', '1'));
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

const probes = await page.evaluate(async () => {
  const gall = window.__lmruGallery;
  const provider = gall.nativeProvider();
  const capture = async (fn) => {
    try {
      const value = await fn();
      return { threw: false, value };
    } catch (error) {
      return { threw: true, code: error?.code ?? null, message: error?.message ?? String(error) };
    }
  };
  return {
    capability: await capture(() => provider.capability()),
    count: await capture(() => provider.count()),
    page: await capture(() => provider.queryPage(null, 50)),
    item: await capture(() => provider.getItem(1)),
    bytes: await capture(() => provider.readBytes(1)),
    hasFacade: typeof gall.runScan === 'function' && typeof gall.fake === 'function',
  };
});

check('the gallery facade is wired (scan + fake provider)', probes.hasFacade);
for (const [name, probe] of Object.entries({ capability: probes.capability, count: probes.count, page: probes.page, item: probes.item, bytes: probes.bytes })) {
  check(`browser: ${name} fails instead of inventing data`, probe.threw === true);
  check(`browser: ${name} failure carries the unsupported code`, probe.code === 'unsupported', String(probe.code));
}
check('browser: the message says this is an Android feature', /Android/i.test(probes.capability.message ?? ''), String(probes.capability.message).slice(0, 60));
check('browser: no photos were returned', probes.page.value === undefined);

/* the fake provider must obey the same contract, or the suites below prove nothing */
const fakeShape = await page.evaluate(async () => {
  const provider = window.__lmruGallery.fake({ items: [{ mediaId: 7 }, { mediaId: 9, dateAdded: 99 }] });
  const capability = await provider.capability();
  const count = await provider.count();
  const page = await provider.queryPage(null, 50);
  return { capability, count, page, first: page.items[0] };
});
check('fake provider reports a capability', fakeShape.capability.canQuery === true && fakeShape.capability.sdkInt === 34);
check('fake provider counts its items', fakeShape.count.total === 2 && fakeShape.count.exact === true);
check('fake provider pages newest first', fakeShape.first.mediaId === 9);
check('fake item carries a content URI, never a path', String(fakeShape.first.contentUri).startsWith('content://media/external/images/media/'));
check('fake item keeps null for what is not known', fakeShape.first.dateTaken === null);

await page.screenshot({ path: `${OUT}/bridge.png` });
check('no console or page errors during the run', errors.length === 0, errors.slice(0, 2).join(' | '));
await browser.close();

const pass = results.filter((r) => r.startsWith('PASS')).length;
const fail = results.filter((r) => r.startsWith('FAIL')).length;
console.log(results.join('\n'));
console.log(`\nCHECKS: ${results.length}  PASS: ${pass}  FAILS: ${fail}`);
fs.writeFileSync(`${OUT}/results.txt`, results.join('\n'));
process.exit(fail === 0 ? 0 : 1);
