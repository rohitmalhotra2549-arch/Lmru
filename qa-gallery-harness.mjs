/**
 * Shared Playwright boot helpers for gallery QA.
 *
 * `networkidle` is a flaky readiness signal for a Vite app with HMR and app
 * initialization. Wait for DOMContentLoaded and the actual test API instead.
 */
const BASE = process.env.LMRU_QA_BASE ?? 'http://127.0.0.1:5173';

async function waitForGalleryApi(page) {
  await page.waitForFunction(
    () => Boolean(window.__lmruGallery),
    undefined,
    { timeout: 30_000 },
  );
}

export async function openGalleryQaApp(page) {
  // Each suite gets a fresh BrowserContext. Seed the onboarding flags before
  // first navigation rather than loading the whole React app, clearing storage,
  // and reloading it multiple times (which made QA hangs hard to distinguish
  // from app failures).
  await page.addInitScript(() => {
    localStorage.clear();
    localStorage.setItem('lmru.onboarding.done', '1');
    localStorage.setItem('lmru.local.onboarding.done', '1');
  });
  await page.goto(`${BASE}/?qa=1`, { waitUntil: 'commit', timeout: 30_000 });
  await waitForGalleryApi(page);
}

export async function reloadGalleryQaApp(page) {
  await page.reload({ waitUntil: 'commit', timeout: 30_000 });
  await waitForGalleryApi(page);
}

async function waitForCoreHarness(page) {
  try {
    await page.waitForFunction(
      () => Boolean(window.__lmruGallery && window.__lmruSecurity),
      undefined,
      { timeout: 60_000, polling: 100 },
    );
  } catch (error) {
    const body = await page.locator('body').innerText().catch(() => '(body unavailable)');
    throw new Error(`Core gallery harness did not initialize: ${body}; ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function openGalleryCoreHarness(page) {
  await page.goto(`${BASE}/qa/gallery-harness.html?qa=1`, {
    waitUntil: 'commit',
    timeout: 30_000,
  });
  await waitForCoreHarness(page);
}

export async function reloadGalleryCoreHarness(page) {
  await page.reload({ waitUntil: 'commit', timeout: 30_000 });
  await waitForCoreHarness(page);
}
