/**
 * QA — v2.0 app lock.
 *
 * The claim under test is narrow and testable in a browser: **the lock is a key
 * state, not a screen**. When the vault is locked this process cannot decrypt,
 * cannot write plaintext, and no value in localStorage can put it back.
 *
 * Android BiometricPrompt / Keystore-gated unwrap is COMPILE-ONLY in this
 * project (there is no device or emulator in the sandbox). What this suite does
 * prove about biometrics is the refusal path: with no keystore, the app says so
 * and does not fall back to a fake prompt or to a PIN it invented.
 *
 *   A. capability honesty in a browser;
 *   B. manual lock: state, keys, reads, writes;
 *   C. no localStorage bypass;
 *   D. inactivity lock and background lock really fire;
 *   E. the lock screen in the UI, and the security screen's lock facts.
 *
 * Run from the repo root with the dev server on 5173.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/biometric';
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
  fs.writeFileSync('/tmp/qa-biometric.txt', results.join('\n'));
};
const wait = (ms = 400) => page.waitForTimeout(ms);

const PASS = 'aurora-vale-correct-horse';

/* ------------------------------------------------------------------ */
/* A. Capability honesty                                               */
/* ------------------------------------------------------------------ */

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

const capability = await page.evaluate(async () => {
  const { security } = window.__lmruSecurity;
  const status = await security.biometricStatus();
  const overview = await security.securityOverview();
  return {
    status,
    overviewBiometrics: overview.biometrics,
    secureScreen: await security.applySecureScreen(true),
  };
});

check('a browser reports no biometric hardware', capability.status.available === false, capability.status.status);
check('the reason is stated, not left blank', (capability.status.notes ?? []).some((note) => /browser|android|sensor|key ?store/i.test(note)), (capability.status.notes ?? [])[0]?.slice(0, 80));
check('no strong biometric is claimed', capability.status.strongBiometrics === false && capability.status.modalities.length === 0);
check('the security overview repeats the same honest answer', capability.overviewBiometrics?.available === false);
check('screenshot blocking reports that it cannot be applied here', capability.secureScreen.ok === false && capability.secureScreen.applied === false, capability.secureScreen.message.slice(0, 60));

/* ------------------------------------------------------------------ */
/* B. The lock is a key state                                          */
/* ------------------------------------------------------------------ */

const locked = await page.evaluate(async (passphrase) => {
  const { security, storage } = window.__lmruSecurity;
  await security.createVaultWithPassphrase(passphrase);
  storage.write('memories', [
    {
      id: 'mem_lock_1',
      title: 'Aurora Vale — cellar combination',
      content: 'Aurora Vale keeps the cellar combination in the red tin',
      type: 'note',
      category: 'personal',
      tags: [],
      source: 'manual',
      createdAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-01T00:00:00.000Z',
      isPinned: false,
      demo: false,
    },
  ]);
  await storage.flushStorage();
  const before = storage.readArray('memories').length;

  const decision = security.lockNow('manual');
  const afterLock = {
    vault: security.vaultState(),
    keyring: security.keyringState(),
    decision,
    rowsWhileLocked: storage.readArray('memories').length,
    writeWhileLocked: storage.write('memories', []),
    keysInMemory: security.keyringInfo().kid,
  };

  const sensitive = await security.authenticateForSensitive('export');
  const confirmed = security.sensitiveRecentlyConfirmed();

  // A wrong passphrase must not open it, and must not leak whether data exists.
  let wrong = null;
  try {
    await security.unlockVaultWithPassphrase('not-the-passphrase-at-all');
    wrong = { ok: true };
  } catch (error) {
    wrong = { ok: false, message: String(error?.message ?? error).slice(0, 80) };
  }
  const afterWrong = { vault: security.vaultState(), rows: storage.readArray('memories').length };

  await security.unlockVaultWithPassphrase(passphrase);
  await storage.hydrateStorage();

  return {
    before,
    afterLock,
    sensitive,
    confirmed,
    wrong,
    afterWrong,
    afterUnlock: { vault: security.vaultState(), rows: storage.readArray('memories').length },
  };
}, PASS);

check('a memory is stored before locking', locked.before === 1, `${locked.before} rows`);
check('locking the app moves the vault to the locked state', locked.afterLock.vault === 'locked' && locked.afterLock.keyring === 'locked', `${locked.afterLock.vault}/${locked.afterLock.keyring}`);
check('the lock reports why it happened', locked.afterLock.decision.locked === true && locked.afterLock.decision.reason === 'manual', String(locked.afterLock.decision.reason));
check('a locked process cannot read its own ciphertext', locked.afterLock.rowsWhileLocked === 0, `${locked.afterLock.rowsWhileLocked} rows`);
check('a locked process refuses to write plaintext', locked.afterLock.writeWhileLocked === false);
check('a sensitive action is gated while locked', locked.sensitive.ok === false, locked.sensitive.message.slice(0, 60));
check('no recent authentication is claimed after a lock', locked.confirmed === false);
check('a wrong passphrase leaves the vault locked', locked.wrong.ok === false && locked.afterWrong.vault === 'locked', locked.wrong.message?.slice(0, 50));
check('a locked read reports zero rows rather than the data', locked.afterWrong.rows === 0);
check('the right passphrase unlocks and the data returns', locked.afterUnlock.vault === 'unlocked' && locked.afterUnlock.rows === 1, `${locked.afterUnlock.rows} rows`);

/* ------------------------------------------------------------------ */
/* C. There is no localStorage bypass                                  */
/* ------------------------------------------------------------------ */

const bypass = await page.evaluate(async () => {
  const { security, storage } = window.__lmruSecurity;
  security.lockNow('manual');

  // Everything a "fake lock screen" implementation would trust. None of it is
  // read by the vault, because the vault's state is a key, not a flag.
  const planted = {
    'lmru.qa.applock.unlocked': '1',
    'lmru.qa.vault.unlocked': 'true',
    'lmru.qa.security.unlockedAt': new Date().toISOString(),
    'lmru.qa.session': JSON.stringify({ unlocked: true }),
  };
  for (const [key, value] of Object.entries(planted)) window.localStorage.setItem(key, value);

  // A plaintext copy of the record, written behind the app's back, must not be
  // readable either: the app reads through the vault, which is locked.
  window.localStorage.setItem(
    'lmru.qa.memories',
    JSON.stringify([{ id: 'mem_injected', title: 'Injected', content: 'injected', type: 'note', category: 'personal', tags: [], source: 'manual', createdAt: '2026-03-02T00:00:00.000Z', updatedAt: '2026-03-02T00:00:00.000Z', isPinned: false, demo: false }]),
  );

  return {
    vault: security.vaultState(),
    decision: security.lockDecision(),
    rows: storage.readArray('memories').length,
    write: storage.write('memories', []),
  };
});

check('planted localStorage flags do not unlock the vault', bypass.vault === 'locked' && bypass.decision.locked === true, bypass.vault);
check('a plaintext record written into localStorage is not served while locked', bypass.rows === 0, `${bypass.rows} rows`);
check('a locked process still refuses writes after the bypass attempt', bypass.write === false);

// A reload must start locked, and the planted flags must still be ignored.
await page.reload({ waitUntil: 'networkidle' });
await wait(1500);
const afterReload = await page.evaluate(() => {
  const { security, storage } = window.__lmruSecurity;
  return { vault: security.vaultState(), decision: security.lockDecision(), rows: storage.readArray('memories').length };
});
check('a reload with planted flags still starts locked', afterReload.vault === 'locked' && afterReload.decision.locked === true, afterReload.vault);
check('no data is readable on that locked start', afterReload.rows === 0);
await page.screenshot({ path: `${OUT}/01-locked-with-planted-flags.png` });

/* ------------------------------------------------------------------ */
/* D. Inactivity and background lock                                   */
/* ------------------------------------------------------------------ */

// The app installs these listeners on its boot and after a lock-screen unlock.
// This section unlocks through the service API instead, so it installs them
// explicitly — the same function the app calls, not a re-implementation of it.
const idle = await page.evaluate(async (passphrase) => {
  const { security } = window.__lmruSecurity;
  security.installAutoLock();
  await security.unlockVaultWithPassphrase(passphrase).catch(() => undefined);
  security.markActivity();
  security.writePrefs({ appLock: true, lockAfterMs: 1000, lockOnBackground: true });
  return { vault: security.vaultState(), prefs: security.readPrefs() };
}, PASS);
check('the vault is unlocked with app lock enabled', idle.vault === 'unlocked' && idle.prefs.appLock === true, idle.prefs.lockAfterMs + 'ms');

await page.waitForTimeout(7000); // the app's timer ticks every 5 s
const afterIdle = await page.evaluate(() => {
  const { security } = window.__lmruSecurity;
  return { vault: security.vaultState(), decision: security.lockDecision() };
});
check('inactivity longer than the timeout locks the app', afterIdle.vault === 'locked', `${afterIdle.vault}, reason ${afterIdle.decision.reason}`);
check('the timeout lock states its reason', afterIdle.decision.reason === 'timeout', String(afterIdle.decision.reason));

const background = await page.evaluate(async (passphrase) => {
  const { security } = window.__lmruSecurity;
  security.installAutoLock();
  await security.unlockVaultWithPassphrase(passphrase).catch(() => undefined);
  security.writePrefs({ appLock: true, lockAfterMs: 0, lockOnBackground: true });

  // Pretend the app went to the background, exactly as the capacitor WebView does.
  const original = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState');
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  document.dispatchEvent(new Event('visibilitychange'));
  const hidden = { vault: security.vaultState(), reason: security.lockDecision().reason };

  // A pagehide (task switcher / app switched away) must also lock.
  await security.unlockVaultWithPassphrase(passphrase).catch(() => undefined);
  window.dispatchEvent(new Event('pagehide'));
  const pagehide = { vault: security.vaultState(), reason: security.lockDecision().reason };

  if (original) Object.defineProperty(Document.prototype, 'visibilityState', original);
  return { hidden, pagehide };
}, PASS);

check('going to the background locks the app', background.hidden.vault === 'locked' && background.hidden.reason === 'background', background.hidden.reason);
check('leaving the page (task switcher) locks the app', background.pagehide.vault === 'locked' && background.pagehide.reason === 'background', background.pagehide.reason);

/* ------------------------------------------------------------------ */
/* E. The screens                                                      */
/* ------------------------------------------------------------------ */

await page.reload({ waitUntil: 'networkidle' });
await wait(1500);
const lockScreenVisible = await page.locator('[data-testid="lock-passphrase"]').count();
check('the lock screen is what a locked start shows', lockScreenVisible === 1, `${lockScreenVisible} input(s)`);
await page.screenshot({ path: `${OUT}/02-lock-screen.png` });

await page.fill('[data-testid="lock-passphrase"]', PASS);
await page.click('[data-testid="lock-unlock"]');
await wait(2200);

// The app needs an account before it shows the tab bar; the lock screen is not a
// place to create one, so do it here the way a first run would.
if (!(await page.locator('.bottom-nav').count())) {
  const create = page.getByRole('button', { name: 'Create an account' });
  if (await create.count()) {
    await create.click();
    await wait(600);
    await page.fill('#name', 'QA App Lock');
    await page.fill('#email', 'qa.biometric@example.com');
    await page.fill('#password', 'secret1');
    await page.getByRole('button', { name: 'Create account' }).click();
    await wait(1600);
  }
}
const unlockedUi = await page.evaluate(() => ({ vault: window.__lmruSecurity.security.vaultState(), lockInputs: document.querySelectorAll('[data-testid="lock-passphrase"]').length }));
check('unlocking from the lock screen hides it', unlockedUi.vault === 'unlocked' && unlockedUi.lockInputs === 0, `${unlockedUi.vault}, ${unlockedUi.lockInputs} input(s)`);

// Reach the security screen: it must state the same facts the services report.
await page.evaluate(() => {
  const { security } = window.__lmruSecurity;
  security.writePrefs({ appLock: true, lockAfterMs: 60_000, lockOnBackground: true });
});
// The real navigation path: Profile → Settings → Security.
let onSecurity = 0;
const profileTab = page.locator('.bottom-nav .nav-item', { hasText: 'Profile' });
if (await profileTab.count()) {
  await profileTab.click();
  await wait(800);
  const settingsRow = page.locator('[data-nav="settings"]');
  if (await settingsRow.count()) {
    await settingsRow.click();
    await wait(800);
  } else {
    const settingsButton = page.getByRole('button', { name: 'Settings' });
    if (await settingsButton.count()) {
      await settingsButton.first().click();
      await wait(800);
    }
  }
  const securityRow = page.locator('[data-nav="security"]');
  if (await securityRow.count()) {
    await securityRow.click();
    await wait(1200);
  }
  onSecurity = await page.locator('[data-testid="security-lock"]').count();
}
check('the security screen renders its app-lock card', onSecurity === 1, `${onSecurity} card(s)`);
const lockCardText = onSecurity ? await page.locator('[data-testid="security-lock"]').innerText() : '';
check('the app-lock card states the real unlock method', /passphrase|biometric/i.test(lockCardText), lockCardText.slice(0, 90).replace(/\n/g, ' '));
check('the biometric status line says it is not available here', /not available|no biometric|android/i.test(lockCardText), lockCardText.split('\n').filter((line) => /biometric/i.test(line))[0]?.slice(0, 80));
// The v2.0 rotation control lives on the encryption card and must be reachable.
const rotateControl = page.locator('[data-testid="security-rotate"]');
check(
  'the encryption card offers a real key-rotation control',
  (await rotateControl.count()) === 1,
  `${await rotateControl.count()} control(s)`,
);
await page.screenshot({ path: `${OUT}/03-security-lock-card.png`, fullPage: true });

// Lock now from the UI and confirm the overlay appears over the real app.
const lockNowButton = page.locator('[data-testid="security-lock-now"]');
if (await lockNowButton.count()) {
  await lockNowButton.click();
  await wait(1200);
}
const overlayAfterButton = await page.locator('[data-testid="lock-passphrase"]').count();
check('the Lock now button really locks the app', overlayAfterButton === 1, `${overlayAfterButton} input(s)`);
await page.screenshot({ path: `${OUT}/04-locked-from-ui.png` });

check('no console errors during the app-lock run', errors.length === 0, errors.slice(0, 2).join(' | '));
check('no network request left the app origin', external.length === 0, external.slice(0, 2).join(' | '));

console.log(results.join('\n'));
console.log(`\nPASS: ${results.filter((line) => line.startsWith('PASS')).length} / ${results.length}`);
console.log(`FAILS: ${results.filter((line) => line.startsWith('FAIL')).length}`);
console.log(`console errors: ${errors.length}`);
console.log('Android BiometricPrompt / Keystore-gated unwrap / FLAG_SECURE: COMPILED ONLY — refusal path tested here, not the native prompt.');
console.log(`screenshots: ${OUT}`);

await browser.close();
process.exit(results.some((line) => line.startsWith('FAIL')) ? 1 : 0);
