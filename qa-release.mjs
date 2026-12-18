/**
 * QA — v1.5 release hardening.
 *
 * Everything this suite asserts is something the release notes claim, so each
 * block maps to a section of docs/RELEASE-READINESS.md:
 *
 *   A. local data reliability — schema stamping and migration of legacy data,
 *      corrupt-key quarantine (a copy is kept, nothing is deleted), transactional
 *      imports, duplicate detection and repair, refused-write handling.
 *   B. safety of destructive actions — undo from the toast, undo after a
 *      reload, and the recovery list on the Data & recovery screen.
 *   C. navigation — the browser/hardware Back path: a detail screen steps back
 *      instead of leaving the app, a sheet closes first, and Escape closes it.
 *   D. privacy & security — only http(s) links become anchors, a `javascript:`
 *      URL is rendered as text, no external requests, no console errors, and
 *      localStorage is never described as encrypted.
 *   E. accessibility — landmarks, one h1, named controls, dialog semantics,
 *      focus moving into a sheet and returning to the trigger.
 *   F. layout — no horizontal overflow at 360, 390, 768 and 1280 px.
 *
 * Run from the repo root against the dev server on 5173:
 *   npx vite --host 0.0.0.0 --port 5173 &
 *   node qa-release.mjs
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/release';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:5173';

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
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
  fs.writeFileSync('/tmp/qa-release.txt', results.join('\n'));
};
const shot = async (name) => {
  await page.screenshot({ path: `${OUT}/${name}.png` });
};
const wait = (ms = 400) => page.waitForTimeout(ms);
/** Return to a tab route, whatever screen we are on (saves navigate to detail). */
const ensureTab = async () => {
  for (let i = 0; i < 4; i += 1) {
    if ((await page.locator('.bottom-nav .nav-item').count()) > 0) return;
    await page.evaluate(() => window.history.back());
    await wait(500);
    if ((await page.locator('.bottom-nav .nav-item').count()) > 0) return;
    await page.locator('.app-header .icon-btn').first().click().catch(() => {});
    await wait(500);
  }
};

const store = (key) => page.evaluate((k) => JSON.parse(localStorage.getItem(`lmru.qa.${k}`) ?? 'null'), key);
const setStore = (key, value) =>
  page.evaluate(
    ([k, v]) => localStorage.setItem(`lmru.qa.${k}`, typeof v === 'string' ? v : JSON.stringify(v)),
    [key, value],
  );

/* ------------------------------------------------------------------ */
/* bootstrap                                                           */
/* ------------------------------------------------------------------ */

await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await wait(500);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'QA Release');
await page.fill('#email', 'qa.release@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.locator('.bottom-nav').waitFor();
await wait(600);

/* ================================================================== */
/* A. local data reliability                                           */
/* ================================================================== */

const schema = await store('meta.schema');
check('a fresh install is stamped with the current schema', schema?.version === 2, `v${schema?.version}`);
check(
  'the stamp records which migrations ran',
  Array.isArray(schema?.migrations) && schema.migrations.includes('stamp-legacy-install'),
  (schema?.migrations ?? []).join(','),
);

/* --- A1: legacy data is migrated, not discarded -------------------- */
const legacyMemories = [
  {
    id: 'mem_legacy_1',
    title: 'Legacy note without timestamps',
    content: 'Written by an older build that did not store tags or dates.',
    type: 'note',
    isPinned: false,
    isFavorite: true,
    isDemo: false,
  },
  {
    id: 'mem_legacy_2',
    title: 'Legacy note with a broken date',
    content: 'createdAt is nonsense, so the migration must repair it.',
    type: 'note',
    tags: [],
    isPinned: false,
    isFavorite: false,
    createdAt: 'not-a-date',
    updatedAt: 'not-a-date',
    isDemo: false,
  },
];
const legacyReminders = [
  {
    id: 'rem_legacy_1',
    title: 'Legacy reminder with a broken due date',
    dueAt: '31/02/2020-ish',
    frequency: 'once',
    status: 'weird-status',
    isDemo: false,
    createdAt: 'also-bad',
  },
];
// Simulate a pre-v1.5 install: data present, no schema stamp.
await setStore('memories', legacyMemories);
await setStore('reminders', legacyReminders);
await page.evaluate(() => localStorage.removeItem('lmru.qa.meta.schema'));
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor();
await wait(900);

const migrated = await store('memories');
const migratedReminders = await store('reminders');
const migratedStamp = await store('meta.schema');
check('a legacy install is upgraded to the current schema', migratedStamp?.version === 2, `v${migratedStamp?.version}`);
check(
  'legacy memories keep their ids and titles (nothing deleted)',
  migrated?.length === 2 && migrated.every((m) => m.id && m.title),
  `${migrated?.length} records`,
);
check(
  'migrated memories gain the fields the current code assumes',
  migrated?.every((m) => Array.isArray(m.tags) && typeof m.createdAt === 'string' && typeof m.isPinned === 'boolean'),
);
check(
  'a favourite flag is carried into the newer "important" field',
  migrated?.find((m) => m.id === 'mem_legacy_1')?.isImportant === true,
);
check(
  'an unreadable created date is repaired, not left as text',
  migrated?.find((m) => m.id === 'mem_legacy_2')?.createdAt !== 'not-a-date' &&
    !Number.isNaN(Date.parse(migrated.find((m) => m.id === 'mem_legacy_2').createdAt)),
);
check(
  'an unreadable reminder due date is repaired and its status normalised',
  migratedReminders?.[0] &&
    !Number.isNaN(Date.parse(migratedReminders[0].dueAt)) &&
    ['active', 'completed', 'snoozed', 'paused'].includes(migratedReminders[0].status),
  migratedReminders?.[0]?.status,
);
check(
  'a pre-upgrade snapshot is kept when it fits',
  (await store('meta.snapshot'))?.data?.memories?.length === 2,
);

/* --- A2: corrupt data is quarantined, never binned ----------------- */
const CORRUPT = '{"broken": [1,2,3'; // truncated JSON
await setStore('tasks', CORRUPT);
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor();
await wait(900);
const quarantine = await store('recovery.quarantine');
check('a corrupt key does not stop the app from opening', await page.locator('.bottom-nav').count() === 1);
check(
  'the corrupt payload is reported to the UI',
  (await page.locator('.banner, .storage-hint, [role="status"]').count()) > 0 ||
    (await page.locator('body').innerText()).includes('could not be read'),
);
check(
  'a verbatim copy of the corrupt payload is kept in quarantine',
  Array.isArray(quarantine) && quarantine.some((q) => q.key === 'tasks' && q.raw === CORRUPT),
  `${quarantine?.length ?? 0} held`,
);

// Data & recovery must report it, with no automatic destructive "fix".
// Profile → Settings → Data recovery is the only route into it.
await page.locator('.bottom-nav .nav-item').nth(4).click();
await wait(600);
// Real coordinate click (a thumb, not a scripted DOM event): proves nothing
// invisible is floating over the row.
// Scroll with a real wheel gesture first: on a shortened viewport (a banner is
// showing, because the tasks key is corrupt) the row needs a scroll to be
// reachable, and it must come to rest ABOVE the fixed bottom nav.
await page.mouse.move(195, 500);
await page.mouse.wheel(0, 700);
await wait(600);
const settingsRow = await page.locator('.list-item:has-text("Settings")').first().boundingBox();
const navBox = await page.locator('.bottom-nav').boundingBox();
check(
  'a row near the bottom of a long screen scrolls clear of the bottom nav',
  Boolean(settingsRow && navBox && settingsRow.y + settingsRow.height <= navBox.y + 1),
  settingsRow && navBox ? `row bottom ${Math.round(settingsRow.y + settingsRow.height)} vs nav ${Math.round(navBox.y)}` : 'not measured',
);
if (settingsRow) {
  await page.mouse.click(settingsRow.x + settingsRow.width / 2, settingsRow.y + settingsRow.height / 2);
}
await wait(900);
const healthLink = page.locator('[data-nav="data-health"]');
await healthLink.first().waitFor({ timeout: 5000 }).catch(() => {});
if ((await healthLink.count()) > 0) {
  await healthLink.first().click();
  await wait(900);
  const body = await page.locator('.screen-body').innerText();
  check('Data & recovery reports the unreadable key', /could not be read/i.test(body));
  check('the integrity screen shows the schema version', /Schema version/i.test(body));
  check(
    'the quarantine count is shown, not hidden',
    /Unreadable data kept aside/i.test(body),
  );
  await shot('01-data-health-corrupt');
} else {
  check('Data & recovery is reachable from Settings', false, 'link not found');
}

/* --- A3: an import that cannot be written changes nothing ---------- */
const importProbe = await page.evaluate(async () => {
  const mod = await import('/src/services/data/backup.ts');
  const service = new mod.LocalBackupService();
  const before = JSON.parse(localStorage.getItem('lmru.qa.memories') ?? '[]').length;
  // A valid-shaped bundle, then make every write fail.
  const bundle = {
    app: 'lmru',
    version: 1,
    schemaVersion: 2,
    exportedAt: new Date().toISOString(),
    counts: { memories: 1 },
    data: {
      memories: [
        {
          id: 'mem_import_1',
          title: 'Imported record',
          content: 'Should not survive a refused write.',
          type: 'note',
          tags: [],
          isPinned: false,
          isFavorite: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          isDemo: false,
        },
      ],
    },
  };
  const original = Storage.prototype.setItem;
  Storage.prototype.setItem = function patched(key, value) {
    if (String(key).startsWith('lmru.qa.')) throw new DOMException('quota', 'QuotaExceededError');
    return original.call(this, key, value);
  };
  const summary = await service.importBackup(bundle, 'merge');
  Storage.prototype.setItem = original;
  const after = JSON.parse(localStorage.getItem('lmru.qa.memories') ?? '[]').length;
  return { summary, before, after };
});
check('an import that cannot be written reports failure', importProbe.summary.ok === false, importProbe.summary.message);
check('a refused import leaves the data exactly as it was', importProbe.before === importProbe.after, `${importProbe.before} → ${importProbe.after}`);

/* --- A4: duplicate detection and repair ---------------------------- */
await page.evaluate(() => {
  const now = new Date().toISOString();
  const dup = (id, when) => ({
    id,
    title: 'Duplicate trip note',
    content: 'The same note saved twice, identically.',
    type: 'note',
    tags: [],
    isPinned: false,
    isFavorite: false,
    isImportant: false,
    category: 'notes',
    createdAt: when,
    updatedAt: when,
    isDemo: false,
  });
  const existing = JSON.parse(localStorage.getItem('lmru.qa.memories') ?? '[]');
  localStorage.setItem(
    'lmru.qa.memories',
    JSON.stringify([...existing, dup('mem_dup_old', '2026-01-01T10:00:00.000Z'), dup('mem_dup_new', '2026-06-01T10:00:00.000Z')]),
  );
});
const dupReport = await page.evaluate(async () => {
  const mod = await import('/src/services/data/integrity.ts');
  const report = await mod.checkIntegrity();
  return { issues: report.issues.map((i) => ({ id: i.id, title: i.title, fixable: i.fixable })), duplicates: report.duplicates.length };
});
check('the integrity check finds exact duplicates', dupReport.duplicates === 1, `${dupReport.duplicates} group(s)`);
check(
  'the duplicate finding is offered as a repairable issue',
  dupReport.issues.some((i) => i.id === 'duplicates:memories' && i.fixable),
);

const dupRepair = await page.evaluate(async () => {
  const mod = await import('/src/services/data/integrity.ts');
  const before = JSON.parse(localStorage.getItem('lmru.qa.memories')).filter((m) => m.title === 'Duplicate trip note').length;
  const result = await mod.repairIntegrity(['duplicates:memories']);
  const rows = JSON.parse(localStorage.getItem('lmru.qa.memories')).filter((m) => m.title === 'Duplicate trip note');
  const held = JSON.parse(localStorage.getItem('lmru.qa.recovery.rows') ?? '[]').length;
  return { before, after: rows.length, keptId: rows[0]?.id, result, held };
});
check('repair keeps one copy of an exact duplicate', dupRepair.before === 2 && dupRepair.after === 1);
check('repair keeps the OLDEST copy', dupRepair.keptId === 'mem_dup_old', dupRepair.keptId);
check('the removed copy goes to quarantine, not the bin', dupRepair.held >= 1, `${dupRepair.held} row(s) held`);

/* --- A5: a refused write is never shown as success ----------------- */
const refused = await page.evaluate(async () => {
  const { services } = await import('/src/services/index.ts');
  const original = Storage.prototype.setItem;
  Storage.prototype.setItem = function patched(key, value) {
    if (String(key).startsWith('lmru.qa.memories')) throw new DOMException('quota', 'QuotaExceededError');
    return original.call(this, key, value);
  };
  let threw = false;
  let message = '';
  try {
    await services.memories.create({ title: 'Should fail', content: 'Refused write', type: 'note' });
  } catch (error) {
    threw = true;
    message = error instanceof Error ? error.message : String(error);
  }
  Storage.prototype.setItem = original;
  const health = await services.backup.health();
  return { threw, message, failedWrites: health.failedWrites };
});
check('a refused memory write throws instead of pretending to save', refused.threw, refused.message.slice(0, 60));
check('the refusal is counted in storage health', refused.failedWrites >= 1, `${refused.failedWrites} refused`);

/* ================================================================== */
/* B. undo                                                             */
/* ================================================================== */

await page.evaluate(() => localStorage.removeItem('lmru.qa.recovery.quarantine'));
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor();
await wait(800);

// Create one memory through the UI, then delete it and press Undo.
await page.locator('.nav-fab-float').click();
await wait(500);
await page.locator('.sheet [data-capture="note"]').first().click();
await wait(500);
await page.locator('.sheet input#qc-title, .sheet input[type="text"]').first().fill('Undo me');
await page.locator('.sheet textarea').first().fill('This record exists only to be deleted and restored.');
await page.locator('.sheet button:has-text("Save")').last().click();
await wait(1200);
const createdRow = (await store('memories'))?.find((m) => m.title === 'Undo me');
check('a memory can be created through Quick Capture', Boolean(createdRow), createdRow?.id);

// Saving a note opens it, so step back to a tab route first.
await ensureTab();
await page.locator('.bottom-nav .nav-item').nth(1).click();
await wait(700);
await page.locator('.mem-tile, .mem-row').filter({ hasText: 'Undo me' }).first().click();
await wait(600);
const before = (await store('memories')).length;
await page.locator('button:has-text("Delete")').first().click();
await wait(400);
await page.locator('.sheet button:has-text("Delete")').last().click();
await wait(900);
const afterDelete = (await store('memories')).length;
check('deleting a memory removes exactly one record', before - afterDelete === 1, `${before} → ${afterDelete}`);
const undoButton = page.locator('.toast-action');
check('the delete toast offers Undo', (await undoButton.count()) === 1, await undoButton.first().innerText().catch(() => ''));
// Regression (found by a real-coordinate click in this suite): a toast must not
// swallow taps on the content it floats over. Only its action button may be hit.
const toastPointer = await page.evaluate(() => {
  const toast = document.querySelector('.toast');
  const action = document.querySelector('.toast-action');
  return {
    toast: toast ? getComputedStyle(toast).pointerEvents : null,
    action: action ? getComputedStyle(action).pointerEvents : null,
  };
});
check(
  'a visible toast does not intercept taps on the content underneath',
  toastPointer.toast === 'none',
  String(toastPointer.toast),
);
check('the Undo button inside a toast is still clickable', toastPointer.action === 'auto', String(toastPointer.action));
await shot('02-delete-undo-toast');
if ((await undoButton.count()) > 0) {
  await undoButton.first().click();
  await wait(1400);
}
const afterUndo = (await store('memories')).length;
check('Undo restores the record', afterUndo === before, `${afterDelete} → ${afterUndo}`);
check(
  'the restored record keeps its own id and body',
  (await store('memories')).some((m) => m.id === createdRow?.id && m.content.includes('exists only to be deleted')),
);

// Undo still available after a reload (recovery list, not just the toast).
await page.locator('.bottom-nav .nav-item').nth(1).click();
await wait(600);
await page.locator('.mem-tile, .mem-row').filter({ hasText: 'Undo me' }).first().click();
await wait(500);
await page.locator('button:has-text("Delete")').first().click();
await wait(400);
await page.locator('.sheet button:has-text("Delete")').last().click();
await wait(900);
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor();
await wait(800);
const deletions = await store('recovery.deleted');
check('a deletion leaves a recovery point that survives a reload', Array.isArray(deletions) && deletions.length >= 1, `${deletions?.length ?? 0} held`);
const restoredAfterReload = await page.evaluate(async () => {
  const mod = await import('/src/services/data/deletions.ts');
  const [event] = mod.listDeletions();
  const result = mod.restoreDeletion(event.id);
  return { result, rows: JSON.parse(localStorage.getItem('lmru.qa.memories')).filter((m) => m.title === 'Undo me').length };
});
check('the recovery point restores the record after a reload', restoredAfterReload.rows === 1 && restoredAfterReload.result.ok);
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor();
await wait(700);

/* ================================================================== */
/* C. navigation / back                                                */
/* ================================================================== */

const backStates = await page.evaluate(async () => {
  const mod = await import('/src/lib/back.ts');
  return {
    overlay: mod.decideBack({ overlays: 1, canGoBack: true, tab: 'memories', route: 'memory-detail' }),
    history: mod.decideBack({ overlays: 0, canGoBack: true, tab: 'memories', route: 'memory-detail' }),
    tab: mod.decideBack({ overlays: 0, canGoBack: false, tab: 'memories', route: 'memories' }),
    root: mod.decideBack({ overlays: 0, canGoBack: false, tab: 'home', route: 'home' }),
  };
});
check('back closes an overlay first', backStates.overlay.action === 'close-overlay');
check('back steps through in-app history second', backStates.history.action === 'go-back');
check('back returns to Home from another tab third', backStates.tab.action === 'go-home');
check('back only exits at the home root', backStates.root.action === 'exit');

// Real browser history behaviour on a detail screen.
await page.locator('.bottom-nav .nav-item').nth(1).click();
await wait(700);
await page.locator('.mem-tile, .mem-row').first().click();
await wait(600);
const detailHeading = await page.locator('.app-header h1').first().innerText();
await page.evaluate(() => window.history.back());
await wait(800);
const afterBack = await page.locator('.app-header h1').first().innerText();
check('Back from a detail screen returns to the list', afterBack !== detailHeading && page.url().startsWith(BASE), `${detailHeading} → ${afterBack}`);

// Back with a sheet open closes the sheet and stays put.
await page.locator('.nav-fab-float').click();
await wait(500);
check('Quick Capture opens as a dialog', (await page.locator('[role="dialog"]').count()) === 1);
await page.evaluate(() => window.history.back());
await wait(700);
check('Back closes the sheet instead of leaving the screen', (await page.locator('[role="dialog"]').count()) === 0);
check('the app is still on the same screen after closing a sheet', page.url().startsWith(BASE));

// Escape still closes a sheet, and focus returns to the trigger.
const trigger = page.locator('.nav-fab-float');
await trigger.click();
await wait(500);
const focusInside = await page.evaluate(() => document.activeElement?.closest('[role="dialog"]') !== null);
check('focus moves into an open sheet', focusInside);
await page.keyboard.press('Escape');
await wait(500);
const focusReturned = await page.evaluate(() => document.activeElement?.classList.contains('nav-fab-float'));
check('focus returns to the trigger when a sheet closes', focusReturned);

/* ================================================================== */
/* D. privacy & security                                               */
/* ================================================================== */

await page.evaluate(() => {
  const list = JSON.parse(localStorage.getItem('lmru.qa.memories') ?? '[]');
  list.push({
    id: 'mem_xss_1',
    title: 'Link safety probe',
    content: 'Two links: one real, one hostile.',
    type: 'link',
    url: 'javascript:alert(1)',
    tags: [],
    isPinned: false,
    isFavorite: false,
    isImportant: false,
    category: 'documents',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    isDemo: false,
  });
  localStorage.setItem('lmru.qa.memories', JSON.stringify(list));
});
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor();
await wait(800);
await ensureTab();
await page.locator('.bottom-nav .nav-item').nth(1).click();
await wait(700);
await page.locator('.mem-tile, .mem-row').filter({ hasText: 'Link safety probe' }).first().click();
await wait(700);
const hrefs = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((a) => a.getAttribute('href')));
check('no anchor ever carries a javascript: URL', !hrefs.some((h) => /^javascript:/i.test(h ?? '')), hrefs.join(' ').slice(0, 80));
check(
  'the unsafe value is shown as text, with a reason',
  (await page.locator('.fact-note').count()) === 1,
);
await shot('03-unsafe-link-handled');

// v2.0: the Settings screen points at Security & privacy. With no vault created
// in this suite, it must not assert that records are encrypted — only that the
// controls exist.
await ensureTab();
await page.locator('.bottom-nav .nav-item').nth(4).click();
await wait(600);
await page.getByRole('button', { name: /Settings/ }).first().click().catch(() => {});
await wait(700);
const settingsText = await page.locator('body').innerText();
check(
  'the app does not claim storage is encrypted when there is no vault',
  !/(records are encrypted|stored encrypted|encrypted at rest)/i.test(settingsText) &&
    /Security & privacy|Encryption, lock, backup/i.test(settingsText),
  settingsText.split('\n').filter((line) => /encrypt/i.test(line)).join(' / ').slice(0, 90),
);
check('no external request was made in the whole run', external.length === 0, external.slice(0, 2).join(' '));

/* --- XSS: user text is rendered as text, never as markup ------------ */
await page.evaluate(() => {
  const list = JSON.parse(localStorage.getItem('lmru.qa.memories') ?? '[]');
  list.push({
    id: 'mem_xss_2',
    title: '<img src=x onerror="window.__xss=1">',
    content: '<script>window.__xss=2</script> plain text after',
    type: 'note',
    tags: ['<b>bold</b>'],
    isPinned: false,
    isFavorite: false,
    isImportant: false,
    category: 'notes',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    isDemo: false,
  });
  localStorage.setItem('lmru.qa.memories', JSON.stringify(list));
});
await page.reload({ waitUntil: 'networkidle' });
await page.locator('.bottom-nav').waitFor();
await wait(800);
await ensureTab();
await page.locator('.bottom-nav .nav-item').nth(1).click();
await wait(700);
const xssFired = await page.evaluate(() => Boolean(window.__xss));
check('stored markup in a record does not execute', xssFired === false);
check(
  'the markup is displayed as literal text',
  (await page.locator('.mem-tile, .mem-row').filter({ hasText: '<img src=x' }).count()) > 0,
);

/* ================================================================== */
/* E. accessibility                                                    */
/* ================================================================== */

await ensureTab();
await page.locator('.bottom-nav .nav-item').nth(0).click();
await wait(600);
const a11y = await page.evaluate(() => {
  const visible = (el) => el.getClientRects().length > 0;
  const unnamed = [...document.querySelectorAll('button, a[href], [role="button"]')]
    .filter(visible)
    .filter((el) => !((el.getAttribute('aria-label') || el.textContent || '').trim()))
    .map((el) => el.className);
  const inputs = [...document.querySelectorAll('input, textarea, select')]
    .filter(visible)
    .filter((el) => {
      const id = el.id;
      return !((id && document.querySelector(`label[for="${id}"]`)) || el.getAttribute('aria-label') || el.closest('label'));
    })
    .map((el) => el.tagName);
  return {
    unnamed,
    inputs,
    mains: document.querySelectorAll('main').length,
    h1: [...document.querySelectorAll('h1')].filter(visible).length,
    skip: Boolean(document.querySelector('a.skip-link')),
    lang: document.documentElement.lang,
    title: document.title,
  };
});
check('the page has a main landmark', a11y.mains === 1, `${a11y.mains}`);
check('there is exactly one h1 on the screen', a11y.h1 === 1, `${a11y.h1}`);
check('a skip-to-content link exists', a11y.skip);
check('every visible control has an accessible name', a11y.unnamed.length === 0, a11y.unnamed.slice(0, 3).join(' | '));
check('every visible input is labelled', a11y.inputs.length === 0, a11y.inputs.join(','));
check('the document declares a language', Boolean(a11y.lang) && a11y.lang.startsWith('en'), a11y.lang);
check('the document has a real title', a11y.title === 'Let Me Remind You', a11y.title);

const dialogA11y = await (async () => {
  await page.locator('.nav-fab-float').click();
  await wait(500);
  const info = await page.evaluate(() => {
    const dialog = document.querySelector('[role="dialog"]');
    return {
      role: Boolean(dialog),
      modal: dialog?.getAttribute('aria-modal') === 'true',
      labelled: Boolean(dialog?.getAttribute('aria-labelledby') && document.getElementById(dialog.getAttribute('aria-labelledby'))),
    };
  });
  await page.keyboard.press('Escape');
  await wait(300);
  return info;
})();
check('a sheet is a labelled modal dialog', dialogA11y.role && dialogA11y.modal && dialogA11y.labelled);

// Keyboard focus is visible (outline present after tabbing).
await page.keyboard.press('Tab');
await page.keyboard.press('Tab');
const focusRing = await page.evaluate(() => {
  const el = document.activeElement;
  if (!el) return null;
  const style = getComputedStyle(el);
  return { tag: el.tagName, outline: style.outlineStyle, width: style.outlineWidth };
});
check(
  'keyboard focus is visible (a real outline, not "none")',
  Boolean(focusRing && focusRing.outline !== 'none' && focusRing.width !== '0px'),
  JSON.stringify(focusRing),
);

/* ================================================================== */
/* F. layout across viewports                                          */
/* ================================================================== */

for (const [w, h, name] of [
  [360, 800, '360'],
  [390, 844, '390'],
  [768, 1024, '768'],
  [1280, 900, '1280'],
]) {
  await page.setViewportSize({ width: w, height: h });
  await wait(350);
  const screens = [
    [0, 'home'],
    [1, 'memories'],
    [2, 'ask'],
    [3, 'timeline'],
    [4, 'profile'],
  ];
  let worst = { over: 0, screen: '' };
  for (const [index, label] of screens) {
    await page.locator('.bottom-nav .nav-item').nth(index).click();
    await wait(450);
    const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - window.innerWidth));
    if (overflow > worst.over) worst = { over: overflow, screen: label };
  }
  check(`${name}px: no horizontal overflow on any tab`, worst.over === 0, worst.screen ? `${worst.screen} +${worst.over}px` : '');
  if (w === 360) await shot('04-layout-360');
  if (w === 390) await shot('05-layout-390');
  if (w === 1280) await shot('06-layout-1280');
}
await page.setViewportSize({ width: 390, height: 844 });

/* ================================================================== */
/* G. environment                                                      */
/* ================================================================== */

check('no external network requests', external.length === 0, external.slice(0, 2).join(' '));
check('no console or page errors', errors.length === 0, errors.slice(0, 2).join(' | '));

await browser.close();

const failures = results.filter((line) => line.startsWith('FAIL'));
fs.writeFileSync(
  '/tmp/qa-release.txt',
  `${results.join('\n')}\n\n${results.length - failures.length}/${results.length} checks passed\nFAILS: ${failures.length}\nconsole errors: ${errors.length}\n`,
);
console.log(results.join('\n'));
console.log(`\n${results.length - failures.length}/${results.length} checks passed → ${OUT}`);
if (failures.length) process.exitCode = 1;
