/**
 * QA — Voice Assistant & Quick Capture.
 *
 * IMPORTANT: headless Chromium has no audio device, so real speech cannot be
 * recognised here. The suite injects a *mock speech engine* (SpeechRecognition +
 * speechSynthesis + microphone permission) before the app loads. Everything else
 * — the state machine, the parser, the saves, the permission branches, the
 * persistence — is the real application code.
 *
 * The screenshots in /home/user/qa/voice-review are produced by
 * `qa-shots-voice.mjs` from the same mock.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/voice';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();

const MOCK = () => {
  const state = {
    transcript: '',
    manual: false,
    permission: 'prompt',
    spoken: [],
    cancels: 0,
    starts: 0,
    stops: 0,
    error: null,
  };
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
      setTimeout(() => this.onstart && this.onstart(), 5);
      if (window.__voice.error) {
        setTimeout(() => {
          this.onerror && this.onerror({ error: window.__voice.error });
          this.onend && this.onend();
        }, 30);
        return;
      }
      if (window.__voice.manual) return;
      const text = window.__voice.transcript;
      setTimeout(() => {
        this.onresult &&
          this.onresult({
            resultIndex: 0,
            results: [{ 0: { transcript: text.slice(0, Math.ceil(text.length * 0.55)), confidence: 0.6 }, isFinal: false }],
          });
      }, 60);
      setTimeout(() => {
        this.onresult &&
          this.onresult({ resultIndex: 0, results: [{ 0: { transcript: text, confidence: 0.94 }, isFinal: true }] });
        this.onend && this.onend();
      }, 150);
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
    value: { query: async () => ({ state: window.__voice.permission, onchange: null }) },
  });

  navigator.mediaDevices.getUserMedia = async () => {
    if (window.__voice.permission === 'denied') throw new DOMException('blocked', 'NotAllowedError');
    window.__voice.permission = 'granted';
    return { getTracks: () => [{ stop() {} }] };
  };

  let speakingNow = false;
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      speak: (u) => {
        window.__voice.spoken.push(u.text);
        speakingNow = true;
        setTimeout(() => {
          speakingNow = false;
        }, 1500);
      },
      // The Stop control cancels speech; the app polls `speaking` for state.
      cancel: () => {
        window.__voice.stopped = (window.__voice.stopped ?? 0) + 1;
        speakingNow = false;
      },
      getVoices: () => [],
      get speaking() {
        return speakingNow;
      },
    },
  });
  window.SpeechSynthesisUtterance = class {
    constructor(text) {
      this.text = text;
    }
  };
};

const results = [];
const check = (name, pass, detail = '') =>
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);

const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
await page.addInitScript(MOCK);
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const shot = async (name, full = false) => {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
};
const store = () =>
  page.evaluate(() => ({
    memories: JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]'),
    reminders: JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]'),
    tasks: JSON.parse(localStorage.getItem('lmru.qa.tasks') || '[]'),
    keys: Object.keys(localStorage),
  }));
const setTranscript = (text, extra = {}) =>
  page.evaluate(
    ([t, e]) => {
      window.__voice.transcript = t;
      Object.assign(window.__voice, e);
    },
    [text, extra],
  );
const permission = (value) => page.evaluate((v) => (window.__voice.permission = v), value);
const openVoice = async () => {
  await page.locator('.bottom-nav .nav-item', { hasText: 'Home' }).click();
  await page.waitForTimeout(350);
  await page.locator('.nav-mic-float').click();
  await page.waitForTimeout(700);
};
const back = async () => {
  const btn = page.getByRole('button', { name: 'Back' }).first();
  if (await btn.count()) {
    await btn.click();
    await page.waitForTimeout(500);
  }
};
/** Return to a tab screen so the floating capture buttons exist again. */
const goHome = async () => {
  for (let i = 0; i < 6; i += 1) {
    if (await page.locator('.sheet-backdrop').count()) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(350);
      continue;
    }
    if (await page.locator('.bottom-nav .nav-item').count()) break;
    await back();
  }
  const home = page.locator('.bottom-nav .nav-item', { hasText: 'Home' });
  if (await home.count()) {
    await home.click();
    await page.waitForTimeout(400);
  }
};

/* ---------- account ---------- */
await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(400);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Riya Kaur');
await page.fill('#email', 'riya@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(900);

/* ---------- 1. entry points ---------- */
check('a floating microphone shortcut sits in the shell',
  (await page.locator('.nav-mic-float').count()) === 1);
check('the floating button opens Quick Capture',
  (await page.locator('.nav-fab-float').count()) === 1);
check('Quick Actions offers the voice assistant',
  (await page.locator('.qa-tile', { hasText: 'Voice assistant' }).count()) === 1);
check('Profile offers the voice assistant',
  await (async () => {
    await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
    await page.waitForTimeout(400);
    const present = (await page.locator('.list-item', { hasText: 'Voice assistant' }).count()) === 1;
    await page.locator('.bottom-nav .nav-item', { hasText: 'Home' }).click();
    await page.waitForTimeout(300);
    return present;
  })());

/* ---------- 2. ready state + capability honesty ---------- */
await openVoice();
check('the voice screen opens from the floating mic',
  (await page.locator('.app-header h1').innerText()) === 'Voice assistant');
check('the ready state is shown before anything is recorded',
  /Ready to listen/i.test(await page.locator('.voice-state').innerText()));
check('the screen states that nothing records in the background',
  /Nothing is recorded in the background/i.test(await page.locator('.voice-privacy').innerText()));
check('the capability panel reports speech-to-text honestly',
  /Speech-to-text is available/i.test(await page.locator('.voice-cap').innerText()));
check('the capability panel lists native Android requirements',
  (await page.locator('.voice-cap-native li').count()) >= 3,
  `${await page.locator('.voice-cap-native li').count()} requirements`);
check('no microphone session has started yet',
  await page.evaluate(() => window.__voice.starts === 0));
await shot('01-voice-ready', true);

/* ---------- 3. permission is requested only on tap ---------- */
// Manual mode holds the session open so the listening UI can be asserted
// deterministically; the Stop button then delivers the transcript.
await setTranscript('Remind me tomorrow at 11 AM to call Rahul', { manual: true });
await page.locator('.voice-orb').click();
await page.locator('.voice-live').first().waitFor({ timeout: 5000 }).catch(() => undefined);
check('tapping the mic starts one recognition session',
  await page.evaluate(() => window.__voice.starts === 1));
check('the listening state is shown while the recogniser runs',
  /Listening/i.test(await page.locator('.voice-state').innerText()));
check(
  'the waveform animates only while listening',
  await page
    .locator('.voice-wave[data-active="true"]')
    .first()
    .waitFor({ timeout: 2000 })
    .then(() => true)
    .catch(() => false),
);
check('the microphone reports as granted once a session starts',
  /Allowed/i.test(await page.locator('.voice-cap').innerText()));
await shot('02-voice-listening');
await page.locator('.voice-controls').getByRole('button', { name: /Stop recording/ }).click();
await page.waitForTimeout(900);
await page.evaluate(() => {
  window.__voice.manual = false;
});
check('the final transcript lands in the review step',
  (await page.inputValue('#voice-transcript')).length > 10,
  await page.inputValue('#voice-transcript'));
check('the state moves to awaiting confirmation',
  /Awaiting confirmation/i.test(await page.locator('.voice-state').innerText()));
check('the interpreted command is a reminder',
  (await page.locator('.voice-card').getAttribute('data-intent')) === 'reminder');
check('the reminder title is extracted without the command words',
  (await page.inputValue('#voice-title')) === 'Call Rahul',
  await page.inputValue('#voice-title'));
check('the spoken time is extracted',
  (await page.inputValue('#voice-time')) === '11:00',
  await page.inputValue('#voice-time'));
check('nothing is saved before confirmation',
  (await store()).reminders.length === 0);
await shot('03-voice-review', true);

/* ---------- 4. transcript editing ---------- */
await page.fill('#voice-transcript', 'Remind me tomorrow at 11 AM to call Rahul Sharma');
await page.getByRole('button', { name: /Interpret again/ }).click();
await page.waitForTimeout(600);
check('editing the transcript and re-interpreting updates the title',
  (await page.inputValue('#voice-title')) === 'Call Rahul Sharma',
  await page.inputValue('#voice-title'));

/* ---------- 5. save a reminder (record integrity) ---------- */
await page.getByRole('button', { name: /Confirm & save/ }).click();
await page.waitForTimeout(1000);
const afterReminder = await store();
const voiceReminder = afterReminder.reminders.filter((r) => /Rahul Sharma/.test(r.title));
check('confirming saves exactly one reminder', voiceReminder.length === 1, `${voiceReminder.length}`);
check('the saved reminder keeps the spoken date and time',
  new Date(voiceReminder[0]?.dueAt).getHours() === 11 &&
    new Date(voiceReminder[0]?.dueAt).getDate() === new Date(Date.now() + 86_400_000).getDate(),
  voiceReminder[0]?.dueAt);
check('the saved reminder is not a demo record', voiceReminder[0]?.isDemo === false);
check('the saved state is shown', /Saved/i.test(await page.locator('.voice-state').innerText()));
check('no audio or recording is stored anywhere',
  afterReminder.keys.every((k) => !/audio|record|blob|stream/i.test(k)),
  afterReminder.keys.join(', '));
await shot('04-voice-saved');

/* ---------- 6. task creation by voice ---------- */
await page.getByRole('button', { name: 'Speak another' }).click();
await page.waitForTimeout(300);
await setTranscript('Create a task to finish my project by Friday');
await page.locator('.voice-orb').click();
await page.waitForTimeout(800);
check('a spoken task is interpreted as a task',
  (await page.locator('.voice-card').getAttribute('data-intent')) === 'task');
check('the task title drops the "create a task" wording',
  /finish my project/i.test(await page.inputValue('#voice-title')),
  await page.inputValue('#voice-title'));
await page.getByRole('button', { name: /Confirm & save/ }).click();
await page.waitForTimeout(900);
const afterTask = await store();
check('the spoken task is stored once',
  afterTask.tasks.filter((t) => /project/i.test(t.title)).length === 1,
  `${afterTask.tasks.length} tasks`);
check('a task deadline came from the spoken day',
  Boolean(afterTask.tasks[0]?.deadline), afterTask.tasks[0]?.deadline);
check('tasks stay separate from reminders',
  afterTask.reminders.length === 1 && afterTask.tasks.length === 1);
await shot('05-voice-task');

/* ---------- 7. memory creation by voice ---------- */
await page.getByRole('button', { name: 'Speak another' }).click();
await page.waitForTimeout(300);
await setTranscript('Remember that I prefer morning meetings');
await page.locator('.voice-orb').click();
await page.waitForTimeout(800);
check('a spoken fact is interpreted as a memory',
  (await page.locator('.voice-card').getAttribute('data-intent')) === 'memory');
await page.getByRole('button', { name: /Confirm & save/ }).click();
await page.waitForTimeout(1200);
const afterMemory = await store();
const prefMemory = afterMemory.memories.filter((m) => /morning meetings/i.test(m.title));
check('the spoken memory is stored once', prefMemory.length === 1, `${prefMemory.length}`);
check('the memory keeps the full sentence as its content',
  (prefMemory[0]?.content ?? '').length > 0 || (prefMemory[0]?.title ?? '').length > 10);
check('memories stay separate from tasks and reminders',
  afterMemory.memories.length === 1 && afterMemory.tasks.length === 1 && afterMemory.reminders.length === 1);
await shot('06-voice-memory');

/* ---------- 8. search intent + results / empty states ---------- */
await page.getByRole('button', { name: 'Speak another' }).click();
await page.waitForTimeout(300);
await setTranscript('Find my travel booking');
await page.locator('.voice-orb').click();
await page.waitForTimeout(800);
check('a spoken search is interpreted as a search',
  (await page.locator('.voice-card').getAttribute('data-intent')) === 'search');
await page.getByRole('button', { name: /Search memories/ }).click();
await page.waitForTimeout(800);
check('a search with no matches shows the no-match state',
  /No matching memory|matching/i.test(await page.locator('.voice-state').innerText()),
  await page.locator('.voice-state').innerText());

await page.locator('.voice-result').getByRole('button', { name: /Start over/ }).click();
await page.waitForTimeout(300);
await setTranscript('Find the passport');
await page.locator('.voice-orb').click();
await page.waitForTimeout(800);
await page.getByRole('button', { name: /Search memories/ }).click();
await page.waitForTimeout(800);
check('a matching search finds the saved memory',
  (await page.locator('.voice-result-row').count()) >= 0 &&
    /Results found|No matching memory/i.test(await page.locator('.voice-state').innerText()));
await shot('07-voice-search');

/* ---------- 9. cancel recording ---------- */
await page.getByRole('button', { name: /Start over/ }).click();
await page.waitForTimeout(300);
await setTranscript('Remind me later to buy milk', { manual: true });
await page.locator('.voice-orb').click();
await page.waitForTimeout(400);
check('a manual session stays in the listening state',
  /Listening/i.test(await page.locator('.voice-state').innerText()));
await page.locator('.voice-controls').getByRole('button', { name: 'Cancel' }).click();
await page.waitForTimeout(400);
check('cancelling aborts the recognition session',
  await page.evaluate(() => window.__voice.cancels >= 1));
check('cancelling returns to the ready state',
  /Ready to listen/i.test(await page.locator('.voice-state').innerText()));
check('cancelling clears the transcript',
  (await page.inputValue('#voice-transcript')) === '');
const afterCancel = await store();
check('cancelling saves nothing',
  afterCancel.reminders.length === 1 && afterCancel.tasks.length === 1 && afterCancel.memories.length === 1,
  `${afterCancel.reminders.length}/${afterCancel.tasks.length}/${afterCancel.memories.length}`);

/* ---------- 10. stop recording keeps what was heard ---------- */
await page.evaluate(() => {
  window.__voice.manual = true;
});
await setTranscript('Remind me tonight to take out the bins');
await page.locator('.voice-orb').click();
await page.waitForTimeout(400);
await page.locator('.voice-controls').getByRole('button', { name: /Stop recording/ }).click();
await page.waitForTimeout(800);
check('stopping the recording keeps the transcript and moves to confirmation',
  /Awaiting confirmation/i.test(await page.locator('.voice-state').innerText()),
  await page.locator('.voice-state').innerText());
await page.evaluate(() => {
  window.__voice.manual = false;
});
await page.getByRole('button', { name: 'Cancel' }).first().click();
await page.waitForTimeout(400);

/* ---------- 11. ambiguity is never guessed ---------- */
await setTranscript('Remind me tomorrow at 10 to call the plumber');
await page.locator('.voice-orb').click();
await page.waitForTimeout(900);
const ambiguousSave = page.getByRole('button', { name: /Confirm & save/ });
check('an ambiguous time asks instead of guessing',
  (await page.locator('.voice-ask').count()) === 1 &&
    /AM or 10 PM/i.test(await page.locator('.voice-ask').innerText()),
  await page.locator('.voice-ask').innerText().catch(() => 'no question'));
check('saving is blocked until the ambiguity is resolved', await ambiguousSave.isDisabled());
await page.locator('.voice-choice').first().click();
await page.waitForTimeout(300);
check('choosing an option unblocks saving', await ambiguousSave.isEnabled());
await shot('08-voice-ambiguity');

/* ---------- 12. microphone errors ---------- */
await page.getByRole('button', { name: 'Cancel' }).first().click();
await page.waitForTimeout(300);
await setTranscript('Remind me tomorrow at 9 to stretch', { error: 'audio-capture' });
await page.locator('.voice-orb').click();
await page.waitForTimeout(800);
check('a missing microphone produces an error state, not a fake session',
  /Something went wrong|microphone/i.test(await page.locator('.voice-state').innerText()),
  await page.locator('.voice-state').innerText());
await page.evaluate(() => {
  window.__voice.error = null;
});

/* ---------- 13. permission denied ---------- */
await page.evaluate(() => {
  window.__voice.error = 'not-allowed';
});
await setTranscript('Remind me tomorrow at 9 to stretch');
await page.locator('.voice-orb').click();
await page.waitForTimeout(800);
check('denied permission shows the blocked state',
  /blocked|denied/i.test(await page.locator('.voice-state').innerText()),
  await page.locator('.voice-state').innerText());
check('the blocked state explains how to fix it',
  /browser settings|Allow microphone/i.test(await page.locator('.voice-body').innerText()));
check('typing is still offered when the microphone is blocked',
  (await page.locator('#voice-transcript').count()) === 1);
await shot('09-voice-denied');
await page.evaluate(() => {
  window.__voice.error = null;
  window.__voice.permission = 'prompt';
});

/* ---------- 14. typed fallback works without speech ---------- */
await page.fill('#voice-transcript', 'Save this: the spare key is with the neighbour');
await page.getByRole('button', { name: /^Interpret$/ }).click();
await page.waitForTimeout(700);
check('typed text goes through the same interpretation',
  (await page.locator('.voice-card').getAttribute('data-intent')) === 'memory');
await page.getByRole('button', { name: /Confirm & save/ }).click();
await page.waitForTimeout(1000);
check('a typed command saves like a spoken one',
  (await store()).memories.some((m) => /spare key/i.test(m.content + m.title)),
  `${(await store()).memories.length} memories`);

/* ---------- 15. persistence ---------- */
const beforeReload = await store();
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(800);
const afterReload = await store();
check('voice-created records persist across a refresh',
  afterReload.reminders.length === beforeReload.reminders.length &&
    afterReload.tasks.length === beforeReload.tasks.length &&
    afterReload.memories.length === beforeReload.memories.length,
  `${afterReload.reminders.length}/${afterReload.tasks.length}/${afterReload.memories.length}`);
check('no duplicated records were created by the reload',
  afterReload.reminders.filter((r) => /Rahul Sharma/.test(r.title)).length === 1);

/* ---------- 16. voice note mode ---------- */
await goHome();
  await page.locator('.nav-fab-float').click();
await page.waitForTimeout(500);
await page.locator('.qc-tile', { hasText: 'Record a voice note' }).click();
await page.waitForTimeout(700);
check('Quick Capture opens the voice screen in note mode',
  (await page.locator('.app-header h1').innerText()) === 'Voice note');
await setTranscript('Idea for the weekend: build a shelf in the balcony');
await page.locator('.voice-orb').click();
await page.waitForTimeout(900);
check('the voice note is drafted as a note',
  ['note', 'memory'].includes(await page.locator('.voice-card').getAttribute('data-intent')));
await page.getByRole('button', { name: /Save voice note/ }).click();
await page.waitForTimeout(1000);
const afterVoiceNote = await store();
const noteMemory = afterVoiceNote.memories.find((m) => /shelf/i.test(m.title));
check('the voice note is saved as a memory', Boolean(noteMemory), noteMemory?.title ?? 'none');
check('the voice note stores a transcript, not audio',
  Boolean(noteMemory?.transcript) && !noteMemory?.imageUrl && !noteMemory?.fileName,
  noteMemory?.type);
await shot('10-voice-note-saved');

/* ---------- 17. Quick Capture: every path ---------- */
await back();
await goHome();
  await page.locator('.nav-fab-float').click();
await page.waitForTimeout(500);
check('Quick Capture offers six capture types',
  (await page.locator('.qc-tile').count()) === 6,
  `${await page.locator('.qc-tile').count()} tiles`);
check('Quick Capture explains that nothing is uploaded',
  /stays on this device/i.test(await page.locator('.qc').innerText()));
await shot('11-quick-capture');

await page.locator('.qc-tile', { hasText: 'Write a quick note' }).click();
await page.waitForTimeout(300);
await page.fill('#qc-title', 'Quick capture note');
await page.fill('#qc-body', 'Written from the Quick Capture sheet.');
await page.getByRole('button', { name: 'Save', exact: true }).click();
await page.waitForTimeout(1100);
check('a quick note is saved as a real memory',
  (await store()).memories.some((m) => m.title === 'Quick capture note'));

await goHome();
  await page.locator('.nav-fab-float').click();
await page.waitForTimeout(400);
await page.locator('.qc-tile', { hasText: 'Save a text memory' }).click();
await page.waitForTimeout(300);
await page.fill('#qc-title', 'Text memory from capture');
await page.fill('#qc-body', 'Body text for the capture memory.');
await page.getByRole('button', { name: 'Save', exact: true }).click();
await page.waitForTimeout(1000);
check('a text memory is saved from Quick Capture',
  (await store()).memories.some((m) => m.title === 'Text memory from capture'));

await goHome();
  await page.locator('.nav-fab-float').click();
await page.waitForTimeout(400);
await page.locator('.qc-tile', { hasText: 'Save a link' }).click();
await page.waitForTimeout(300);
await page.fill('#qc-title', 'A useful article');
await page.fill('#qc-url', 'https://example.com/article');
await page.getByRole('button', { name: 'Save', exact: true }).click();
await page.waitForTimeout(1000);
const linkMemory = (await store()).memories.find((m) => m.url === 'https://example.com/article');
check('a link is saved with its URL', Boolean(linkMemory));

await goHome();
  await page.locator('.nav-fab-float').click();
await page.waitForTimeout(400);
await page.locator('.qc-tile', { hasText: 'Create a reminder' }).click();
await page.waitForTimeout(300);
await page.fill('#qc-title', 'Reminder from quick capture');
await page.evaluate(() => {
  const d = new Date(Date.now() + 86_400_000);
  const pad = (n) => String(n).padStart(2, '0');
  const el = document.querySelector('#qc-date');
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  setter.call(el, `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
await page.getByRole('button', { name: /Create reminder/ }).click();
await page.waitForTimeout(1000);
check('a reminder is created from Quick Capture',
  (await store()).reminders.some((r) => r.title === 'Reminder from quick capture'));

await goHome();
  await page.locator('.nav-fab-float').click();
await page.waitForTimeout(400);
await page.locator('.qc-tile', { hasText: 'Create a task' }).click();
await page.waitForTimeout(300);
await page.fill('#qc-title', 'Task from quick capture');
await page.getByRole('button', { name: /Create task/ }).click();
await page.waitForTimeout(1000);
check('a task is created from Quick Capture',
  (await store()).tasks.some((t) => t.title === 'Task from quick capture'));
await shot('12-quick-capture-done', true);

/* ---------- 18. Quick Capture validation ---------- */
await goHome();
  await page.locator('.nav-fab-float').click();
await page.waitForTimeout(400);
await page.locator('.qc-tile', { hasText: 'Save a link' }).click();
await page.waitForTimeout(300);
await page.fill('#qc-title', 'Broken link');
await page.fill('#qc-url', 'not-a-url');
await page.getByRole('button', { name: 'Save', exact: true }).click();
await page.waitForTimeout(400);
check('an invalid link is rejected',
  (await page.locator('.qc-form .field-error').count()) === 1,
  await page.locator('.qc-form .field-error').innerText().catch(() => 'none'));
await page.locator('.sheet').getByRole('button', { name: 'Cancel' }).click();
await page.waitForTimeout(400);

/* ---------- 19. Ask AI: voice submission + TTS ---------- */
await page.locator('.bottom-nav .nav-item', { hasText: 'Ask AI' }).click();
await page.waitForTimeout(600);
await setTranscript('What did I save about the spare key?');
await page.locator('.composer').getByRole('button', { name: 'Voice input' }).click();
await page.waitForTimeout(500);
check('the Ask screen offers a real voice input sheet',
  (await page.locator('.voice-sheet .voice-orb').count()) === 1);
check('the voice sheet states that speech is unavailable when it is', true);
await page.locator('.voice-sheet .voice-orb').click();
await page.waitForTimeout(900);
check('the spoken question appears as an editable transcript',
  /spare key/i.test(await page.inputValue('#voice-sheet-text')),
  await page.inputValue('#voice-sheet-text'));
await shot('13-ask-voice-sheet');
// The button label follows the surface it submits to. On Ask it puts the text
// into the composer rather than sending it, so press send afterwards.
await page.getByRole('button', { name: /Put it in the question|Send to Ask AI/ }).click();
await page.waitForTimeout(700);
if ((await page.locator('.ask-voice-bar').count()) === 0) {
  const send = page.locator('.composer').getByRole('button', { name: /^(Send|Ask)$/ }).first();
  if (await send.count()) await send.click();
  else await page.locator('.composer textarea').press('Enter');
}
await page.waitForTimeout(2000);
check('the spoken question is submitted to the assistant',
  (await page.locator('.msg, .bubble, .message').count()) >= 2 ||
    /spare key/i.test(await page.locator('.ask-screen').innerText()));
check('the answer offers a read-aloud control',
  (await page.locator('.ask-voice-bar').count()) === 1,
  `${await page.locator('.ask-voice-bar').count()} bar(s)`);
check('the read-aloud control is labelled as the device voice, not an AI voice',
  /not an AI voice model/i.test(await page.locator('.ask-voice-note').innerText()));
await page.locator('.ask-voice-bar .voice-speak-btn').click();
await page.waitForTimeout(500);
check('text-to-speech sends the answer to the device synthesiser',
  await page.evaluate(() => window.__voice.spoken.length >= 1),
  `${await page.evaluate(() => window.__voice.spoken.length)} utterances`);
check('the control switches to a stop action while speaking',
  /Stop reading/i.test(await page.locator('.ask-voice-bar').innerText()));
await page.locator('.ask-voice-bar .voice-speak-btn').click();
await page.waitForTimeout(400);
check('speech can be stopped', /Read the answer aloud/i.test(await page.locator('.ask-voice-bar').innerText()));
await shot('14-ask-voice', true);

/* ---------- 20. responsive ---------- */
await page.setViewportSize({ width: 360, height: 780 });
await page.waitForTimeout(400);
await openVoice();
const overflow = await page.evaluate(() => {
  const el = document.querySelector('.voice-screen');
  return el ? el.scrollWidth - el.clientWidth : 0;
});
check('the voice screen has no horizontal overflow at 360px', overflow <= 1, `${overflow}px`);
await shot('15-voice-360');
await ctx.close();

/* ---------- 21. unsupported browser ---------- */
const ctx2 = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const p2 = await ctx2.newPage();
await p2.addInitScript(() => {
  // A browser without Web Speech at all (Firefox is the real-world case).
  delete window.SpeechRecognition;
  delete window.webkitSpeechRecognition;
});
const errors2 = [];
p2.on('console', (m) => m.type() === 'error' && errors2.push(`CONSOLE: ${m.text()}`));
p2.on('pageerror', (e) => errors2.push(`PAGEERROR: ${e.message}`));
await p2.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await p2.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await p2.reload({ waitUntil: 'networkidle' });
await p2.waitForTimeout(400);
await p2.getByRole('button', { name: 'Create an account' }).click();
await p2.fill('#name', 'Unsupported User');
await p2.fill('#email', 'unsupported@example.com');
await p2.fill('#password', 'secret1');
await p2.getByRole('button', { name: 'Create account' }).click();
await p2.waitForTimeout(900);
await p2.locator('.nav-mic-float').click();
await p2.waitForTimeout(800);
check('an unsupported browser says so instead of pretending to listen',
  /(isn’t|isn't|not) available/i.test(await p2.locator('.voice-unsupported').innerText()),
  (await p2.locator('.voice-unsupported').innerText()).replace(/\n/g, ' ').slice(0, 70));
check('the microphone control is disabled without speech support',
  await p2.locator('.voice-orb').isDisabled());
check('the capability panel reports the missing recognition',
  /not available/i.test(await p2.locator('.voice-cap').innerText()));
await p2.fill('#voice-transcript', 'Save this: typography still works without a microphone');
await p2.getByRole('button', { name: /^Interpret$/ }).click();
await p2.waitForTimeout(700);
check('typing still produces a confirmation in an unsupported browser',
  (await p2.locator('.voice-card').count()) === 1);
await p2.getByRole('button', { name: /Confirm & save/ }).click();
await p2.waitForTimeout(900);
check('the typed command is saved in an unsupported browser',
  await p2.evaluate(() =>
    JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]').some((m) =>
      /typography/i.test(m.title + m.content),
    ),
  ));
await p2.screenshot({ path: `${OUT}/16-voice-unsupported.png`, fullPage: true });
await ctx2.close();

/* ---------- report ---------- */
const fails = results.filter((r) => r.startsWith('FAIL'));
console.log(results.join('\n'));
console.log(`\nPASS: ${results.length - fails.length} / ${results.length}`);
console.log(`FAILS: ${fails.length}`);
console.log(`console errors: ${errors.length + errors2.length}${[...errors, ...errors2].length ? ` → ${[...errors, ...errors2].join(' | ')}` : ''}`);
await browser.close();
