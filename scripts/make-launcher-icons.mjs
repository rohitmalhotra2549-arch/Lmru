/**
 * Renders the LMRU launcher icons from the app's own mark.
 *
 * Android needs PNG mipmaps below API 26 (the adaptive-icon XML only applies on
 * 8.0+), and hand-drawing nine of them in an editor is how icons drift from the
 * product. This script renders one SVG in Chromium at each density, so the
 * launcher icon is literally the same artwork as the splash screen.
 *
 * Run: node scripts/make-launcher-icons.mjs
 */
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const RES = 'android/app/src/main/res';

/** Brand tokens, mirrored from src/index.css. */
const BLUE = '#4F7CFF';
const VIOLET = '#8B5CF6';
const NAVY = '#070B16';

/** Rounded-square mark with the bell, at a 108-unit design grid. */
function markSvg({ rounded = true } = {}) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108" width="108" height="108">
  <defs>
    <linearGradient id="g" x1="30" y1="30" x2="80" y2="80" gradientUnits="userSpaceOnUse">
      <stop offset="0" stop-color="${BLUE}"/>
      <stop offset="1" stop-color="${VIOLET}"/>
    </linearGradient>
  </defs>
  ${
    rounded
      ? `<rect x="8" y="8" width="92" height="92" rx="26" fill="${NAVY}"/>
         <rect x="24" y="24" width="60" height="60" rx="19" fill="url(#g)"/>`
      : `<circle cx="54" cy="54" r="52" fill="${NAVY}"/>
         <circle cx="54" cy="54" r="34" fill="url(#g)"/>`
  }
  <path d="M42 62c0 0 2.6-3.4 2.6-10.6 0-5.8 4.2-10 9.4-10s9.4 4.2 9.4 10c0 7.2 2.6 10.6 2.6 10.6z" fill="#fff"/>
  <path d="M51.2 65.4a2.9 2.9 0 0 0 5.6 0" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>
  <path d="M38.6 48.4c0-5 1.8-9.6 4.4-13.2M69.4 48.4c0-5-1.8-9.6-4.4-13.2" fill="none" stroke="#fff" stroke-opacity="0.8" stroke-width="2.2" stroke-linecap="round"/>
</svg>`;
}

/** Splash lockup: mark above the wordmark, on the brand background. */
function splashSvg(width, height) {
  const scale = Math.min(width, height) / 10;
  const mark = scale * 1.5;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="${width}" height="${height}" fill="${NAVY}"/>
  <g transform="translate('${(width - mark) / 2}' '${height / 2 - mark * 0.62}') scale(${mark / 108})">
    <rect x="0" y="0" width="108" height="108" rx="34" fill="url(#g)"/>
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="108" y2="108" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="${BLUE}"/>
        <stop offset="1" stop-color="${VIOLET}"/>
      </linearGradient>
    </defs>
    <g transform="translate(12 12) scale(0.78)">
      <path d="M42 62c0 0 2.6-3.4 2.6-10.6 0-5.8 4.2-10 9.4-10s9.4 4.2 9.4 10c0 7.2 2.6 10.6 2.6 10.6z" fill="#fff"/>
      <path d="M51.2 65.4a2.9 2.9 0 0 0 5.6 0" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>
      <path d="M38.6 48.4c0-5 1.8-9.6 4.4-13.2M69.4 48.4c0-5-1.8-9.6-4.4-13.2" fill="none" stroke="#fff" stroke-opacity="0.8" stroke-width="2.2" stroke-linecap="round"/>
    </g>
  </g>
  <text x="50%" y="${height / 2 + mark * 0.72}" text-anchor="middle"
        font-family="Inter, system-ui, sans-serif" font-size="${Math.round(scale * 0.62)}"
        fill="#E9EDF7" letter-spacing="0.5">Let Me Remind You</text>
</svg>`;
}

const DENSITIES = [
  ['mdpi', 1],
  ['hdpi', 1.5],
  ['xhdpi', 2],
  ['xxhdpi', 3],
  ['xxxhdpi', 4],
];

const browser = await chromium.launch();
const page = await browser.newPage();

async function render(svg, size, outPath) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<html><body style="margin:0;background:transparent">${svg}</body></html>`,
    { waitUntil: 'load' },
  );
  const buffer = await page.screenshot({
    omitBackground: true,
    clip: { x: 0, y: 0, width: size, height: size },
  });
  await mkdir(path.dirname(outPath), { recursive: true });
  await writeFile(outPath, buffer);
}

for (const [density, factor] of DENSITIES) {
  const legacy = Math.round(48 * factor);
  await render(markSvg(), legacy, `${RES}/mipmap-${density}/ic_launcher.png`);
  await render(markSvg({ rounded: false }), legacy, `${RES}/mipmap-${density}/ic_launcher_round.png`);
  // 108dp × density, drawn only in the middle 66%, matching the adaptive safe zone.
  const fg = Math.round(108 * factor);
  await render(markSvg({ rounded: false }), fg, `${RES}/mipmap-${density}/ic_launcher_foreground.png`);
}

// Splash: portrait and landscape, per density.
const SPLASH = [
  ['drawable-port-mdpi', 320, 480], ['drawable-port-hdpi', 480, 800],
  ['drawable-port-xhdpi', 720, 1280], ['drawable-port-xxhdpi', 960, 1600],
  ['drawable-port-xxxhdpi', 1280, 1920],
  ['drawable-land-mdpi', 480, 320], ['drawable-land-hdpi', 800, 480],
  ['drawable-land-xhdpi', 1280, 720], ['drawable-land-xxhdpi', 1600, 960],
  ['drawable-land-xxxhdpi', 1920, 1280],
];

for (const [dir, w, h] of SPLASH) {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(
    `<html><body style="margin:0">${splashSvg(w, h)}</body></html>`,
    { waitUntil: 'load' },
  );
  const buffer = await page.screenshot({ clip: { x: 0, y: 0, width: w, height: h } });
  await mkdir(`${RES}/${dir}`, { recursive: true });
  await writeFile(`${RES}/${dir}/splash.png`, buffer);
}

await browser.close();
console.log('launcher icons + splash rendered from the LMRU mark');
