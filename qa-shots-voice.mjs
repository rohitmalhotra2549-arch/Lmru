/**
 * Voice & Quick Capture — screenshot walkthrough.
 *
 * The microphone is mocked: headless Chromium has no audio device, so a real
 * recognition session cannot run here. The mock only replaces the browser's
 * speech engine — every app state, parser, save and permission branch is the
 * real code path. `qa-voice.mjs` asserts the behaviour; this script captures the
 * design.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/voice-review';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const MOCK = () => {
  const state = { transcript: '', manual: false, permission: 'prompt', spoken: [], starts: 0, stops: 0, cancels: 0, error: null };
  window.__voice = state;

  class MockRecognition {
    constructor() {
      this.lang = '';
      this.continuous = false;
      this.interimResults = false;
      this.maxAlternatives = 1;
      this.onresult = null;
      this.onerror = null;
      this.onend = null;
      this.onstart = null;
    }
    start() {
      window.__voice.starts += 1;
      setTimeout(() => this.onstart && this.onstart(), 10);
      if (window.__voice.error) {
        setTimeout(() => {
          this.onerror && this.onerror({ error: window.__voice.error });
          this.onend && this.onend();
        }, 40);
        return;
      }
      if (window.__voice.manual) return;
      const text = window.__voice.transcript;
      setTimeout(() => {
        this.onresult &&
          this.onresult({
            resultIndex: 0,
            results: [{ 0: { transcript: text.slice(0, Math.ceil(text.length * 0.6)), confidence: 0.6 }, isFinal: false }],
          });
      }, 70);
      setTimeout(() => {
        this.onresult &&
          this.onresult({ resultIndex: 0, results: [{ 0: { transcript: text, confidence: 0.94 }, isFinal: true }] });
        this.onend && this.onend();
      }, 180);
    }
    stop() {
      window.__voice.stops += 1;
      const text = window.__voice.transcript;
      this.onresult &&
        this.onresult({ resultIndex: 0, results: [{ 0: { transcript: text, confidence: 0.94 }, isFinal: true }] });
      this.onend && this.onend();
    }
    abort() {
      window.__voice.cancels += 1;
      this.onend && this.onend();
    }
  }
  window.SpeechRecognition = MockRecognition;
  window.webkitSpeechRecognition = MockRecognition;

  Object.defineProperty(navigator, 'permissions', {
    configurable: true,
    value: {
      query: async () => ({ state: window.__voice.permission, onchange: null }),
    },
  });

  navigator.mediaDevices.getUserMedia = async () => {
    if (window.__voice.permission === 'denied') throw new DOMException('blocked', 'NotAllowedError');
    return { getTracks: () => [{ stop() {} }] };
  };

  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      speak: (u) => window.__voice.spoken.push(u.text),
      cancel: () => {},
      getVoices: () => [],
      speaking: false,
    },
  });
  window.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text;
    }
  };
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
// Registered as an init script so the mock survives reloads.
await page.addInitScript(MOCK);
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const shot = async (name, full = false) => {
  await page.waitForTimeout(320);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
};

/* ---------- account ---------- */
await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(400);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Nisha Verma');
await page.fill('#email', 'nisha@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(900);

// a little data so search + memory results are real
await page.evaluate(() => {
  const now = new Date().toISOString();
  localStorage.setItem(
    'lmru.qa.memories',
    JSON.stringify([
      {
        id: 'mem-shot-1',
        title: 'Travel booking — Goa flights',
        content: 'IndiGo 6E 214, 14 Feb, seats 12A and 12B. Hotel confirmed for three nights.',
        type: 'note',
        category: 'travel',
        tags: ['travel'],
        isPinned: false,
        isFavorite: false,
        isImportant: false,
        createdAt: now,
        updatedAt: now,
        isDemo: false,
      },
      {
        id: 'mem-shot-2',
        title: 'Passport renewal notes',
        content: 'Passport expires in June. Book the appointment at the regional office.',
        type: 'note',
        category: 'documents',
        tags: [],
        isPinned: false,
        isFavorite: false,
        isImportant: false,
        createdAt: now,
        updatedAt: now,
        isDemo: false,
      },
    ]),
  );
});
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(700);

/* 01 — home with the new capture affordances */
await shot('01-home-capture');

/* 02 — voice screen, ready to listen */
await page.locator('.nav-mic-float').click();
await page.waitForTimeout(700);
await shot('02-voice-ready', true);

/* 03 — listening (mock held open) */
await page.evaluate(() => {
  window.__voice.manual = true;
  window.__voice.transcript = 'Remind me tomorrow at 11 AM to call Rahul';
});
await page.locator('.voice-orb').click();
await page.waitForTimeout(600);
await shot('03-voice-listening');
await page.evaluate(() => {
  window.__voice.manual = false;
});
await page.locator('.voice-controls').getByRole('button', { name: /Stop recording/ }).click();
await page.waitForTimeout(900);

/* 04 — confirmation card */
await shot('04-voice-review', true);

/* 05 — saved */
await page.getByRole('button', { name: /Confirm & save/ }).click();
await page.waitForTimeout(900);
await shot('05-voice-saved');

/* 06 — search intent */
await page.getByRole('button', { name: 'Speak another' }).click();
await page.waitForTimeout(300);
await page.evaluate(() => {
  window.__voice.transcript = 'Find my travel booking';
});
await page.locator('.voice-orb').click();
await page.waitForTimeout(1200);
await shot('06-voice-search-review', true);
await page.getByRole('button', { name: /Search memories/ }).click();
await page.waitForTimeout(900);
await shot('07-voice-results');

/* 08 — permission denied */
await page.getByRole('button', { name: 'Start over' }).click();
await page.waitForTimeout(300);
await page.evaluate(() => {
  window.__voice.permission = 'denied';
});
await page.locator('.voice-orb').click();
await page.waitForTimeout(800);
await shot('08-voice-denied');
await page.evaluate(() => {
  window.__voice.permission = 'prompt';
});

/* 09 — unsupported browser */
await page.evaluate(() => {
  delete window.SpeechRecognition;
  delete window.webkitSpeechRecognition;
});
await page.locator('.app-header .icon-btn').first().click();
await page.waitForTimeout(400);
await page.locator('.nav-mic-float').click();
await page.waitForTimeout(800);
await shot('09-voice-unsupported', true);
// Reload restores the injected mock (init script) so later shots have speech.
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(800);

/* 10 — quick capture sheet */
await page.locator('.nav-fab-float').click();
await page.waitForTimeout(600);
await shot('10-quick-capture');
await page.locator('.qc-tile', { hasText: 'Write a quick note' }).click();
await page.waitForTimeout(400);
await shot('11-quick-capture-note');
await page.locator('.qc-back').click();
await page.waitForTimeout(300);
await page.locator('.qc-tile', { hasText: 'Create a reminder' }).click();
await page.waitForTimeout(400);
await shot('12-quick-capture-reminder');
await page.locator('.sheet .icon-btn').first().click();
await page.waitForTimeout(400);

/* 13 — ask screen with voice sheet + read aloud */
await page.locator('.bottom-nav .nav-item', { hasText: 'Ask AI' }).click();
await page.waitForTimeout(600);
await page.evaluate(() => {
  window.__voice.transcript = 'What did I save about my passport?';
});
await page.locator('.composer').getByRole('button', { name: 'Voice input' }).click();
await page.waitForTimeout(600);
await shot('13-ask-voice-sheet');
await page.locator('.voice-sheet .voice-orb').click();
await page.waitForTimeout(1300);
await shot('13b-ask-voice-transcript');
// Speech recognition cannot run headless, so the sheet's transcript box is typed
// into directly — that is the same text the microphone would have produced, and
// it enables the sheet's own submit button.
await page.locator('#voice-sheet-text').fill('What did I save about my passport?');
await page.waitForTimeout(200);
await page.locator('.voice-sheet-actions button').last().click();
await page.waitForTimeout(1600);
await shot('14-ask-voice-answer', true);

/* 15 — voice note mode */
await page.locator('.bottom-nav .nav-item', { hasText: 'Home' }).click();
await page.waitForTimeout(500);
await page.locator('.nav-fab-float').click();
await page.waitForTimeout(400);
await page.locator('.qc-tile', { hasText: 'Record a voice note' }).click();
await page.waitForTimeout(700);
await shot('15-voice-note-mode');

console.log('errors:', errors);
await browser.close();
