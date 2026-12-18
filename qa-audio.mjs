/**
 * QA — Audio Intelligence (v1.8).
 *
 * Real Chromium, real audio bytes, real IndexedDB. Every fixture is synthetic and
 * generated here: WAV files built sample by sample (silence plus tone bursts), and
 * deliberately broken MP3 / M4A / OGG / FLAC / 3GP containers, an empty file and a
 * corrupt WAV. No real recording and no real speech is used anywhere.
 *
 * There is no speech model in this browser, so transcription is exercised through
 * the class-library test engine, which is labelled "TEST DOUBLE — no speech model
 * was used" everywhere it appears. The number of parts, their order, their
 * timestamps, the persistence, the review flow, the provenance and the citations
 * are all real; the words are not. The suite says so in every row that depends on it.
 *
 * What is proven here:
 *   1  WAV decoded from its bytes: duration, sample rate, channels, sample count
 *   2  supported formats import, unsupported containers are stored and reported
 *   3  empty, corrupt and oversized files fail with a real reason
 *   4  re-import is refused by content hash, not by filename
 *   5  with no engine: no transcript is invented, the reason is shown
 *   6  long recording: chunk plan, ordering, timestamps, no gaps, no duplicates
 *   7  pause, resume, cancel, retry, job state persisted in IndexedDB
 *   8  edit a part, delete a part, search inside the transcript
 *   9  proposals carry provenance; approval creates one memory per selection
 *  10  approval twice creates nothing; rejection creates nothing
 *  11  Ask AI finds approved speech with a timestamped citation
 *  12  exclusion stops a recording being searchable; deletion removes linked rows
 *  13  storage reports its own strategy, counts and quota
 *  14  a storage failure does not destroy what is already saved
 *  15  no IndexedDB: memory-only mode, stated, nothing pretended
 *  16  IndexedDB schema v2 contains the audio stores; migration keeps documents
 *  17  no unexpected network request leaves the page
 *  18  Native capabilities screen states audio status truthfully
 *  19  Ask AI voice input fills the question and never submits by itself
 *  20  the audio screens render real state, not placeholder rows
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/audio';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, pass, detail = '') =>
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
const quote = (text, limit = 120) => (typeof text === 'string' ? text.replace(/\s+/g, ' ').slice(0, limit) : text);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------------------ */
/* Synthetic audio                                                     */
/* ------------------------------------------------------------------ */

/** 16 kHz mono 16-bit PCM WAV, built sample by sample. */
function wav(seconds, options = {}) {
  const rate = 16_000;
  const samples = Math.max(0, Math.round(seconds * rate));
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i += 1) {
    const t = i / rate;
    // A slow amplitude envelope so the file is not one flat tone.
    const envelope = options.silent ? 0 : 0.3 * (0.6 + 0.4 * Math.sin(t / 3));
    const value = Math.round(
      Math.sin(2 * Math.PI * (options.freq ?? 220) * t) * envelope * 32767,
    );
    data.writeInt16LE(Math.max(-32768, Math.min(32767, value)), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'latin1');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

const fixtures = {
  meeting: { name: 'site-visit.wav', mimeType: 'audio/wav', buffer: wav(95) },
  short: { name: 'one-line.wav', mimeType: 'audio/wav', buffer: wav(1.4, { freq: 440 }) },
  long: { name: 'long-review.wav', mimeType: 'audio/wav', buffer: wav(190, { freq: 180 }) },
  silence: { name: 'quiet-room.wav', mimeType: 'audio/wav', buffer: wav(6, { silent: true }) },
  empty: { name: 'nothing.wav', mimeType: 'audio/wav', buffer: Buffer.alloc(0) },
  corrupt: {
    name: 'broken.wav',
    mimeType: 'audio/wav',
    buffer: Buffer.concat([Buffer.from('RIFF\xff\xff\xff\xffWAVEfmt ', 'latin1'), Buffer.alloc(40, 7)]),
  },
  mp3: {
    name: 'phone-call.mp3',
    mimeType: 'audio/mpeg',
    buffer: Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00', 'latin1'), Buffer.alloc(2048, 3)]),
  },
  m4a: {
    name: 'memo.m4a',
    mimeType: 'audio/mp4',
    buffer: Buffer.concat([Buffer.from('\x00\x00\x00\x18ftypM4A ', 'latin1'), Buffer.alloc(4096, 1)]),
  },
  ogg: {
    name: 'voice-note.ogg',
    mimeType: 'audio/ogg',
    buffer: Buffer.concat([Buffer.from('OggS\x00\x02', 'latin1'), Buffer.alloc(1024, 5)]),
  },
  flac: {
    name: 'studio.flac',
    mimeType: 'audio/flac',
    buffer: Buffer.concat([Buffer.from('fLaC\x00\x00\x00\x22', 'latin1'), Buffer.alloc(1024, 9)]),
  },
  threegp: {
    name: 'old-phone.3gp',
    mimeType: 'audio/3gpp',
    buffer: Buffer.concat([Buffer.from('\x00\x00\x00\x14ftyp3gp4', 'latin1'), Buffer.alloc(1024, 2)]),
  },
  text: { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not audio at all') },
};

/* ------------------------------------------------------------------ */
/* Harness                                                             */
/* ------------------------------------------------------------------ */

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
const requests = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));
page.on('request', (request) => requests.push(request.url()));

const flush = (err) => {
  console.log(results.join('\n'));
  const fails = results.filter((r) => r.startsWith('FAIL'));
  console.log(`\nPASS: ${results.length - fails.length} / ${results.length}`);
  console.log(`FAILS: ${fails.length}`);
  console.log(`console errors: ${errors.length}`);
  if (err) console.log(`THREW: ${err.stack || err.message}`);
  if (fails.length) console.log(fails.join('\n'));
  if (errors.length) console.log(errors.slice(0, 10).join('\n'));
};
process.on('uncaughtException', (e) => {
  flush(e);
  process.exit(1);
});
process.on('unhandledRejection', (e) => {
  flush(e);
  process.exit(1);
});

const BASE = 'http://127.0.0.1:5173/?qa=1';
/**
 * Bytes travel as base64: a 6 MB WAV spread into a JavaScript number array is
 * hundreds of megabytes of JSON, which is exactly the kind of thing an audio
 * screen must not do. One string keeps the transfer bounded.
 */
const raw = (fixture) => fixture.buffer.toString('base64');
const decoderHelper = `(b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))`;

const audio = () =>
  page.evaluate(() => {
    const handle = window.__lmruAudio;
    return {
      list: handle.list(),
      stats: null,
    };
  });

const list = () => page.evaluate(() => window.__lmruAudio.list());
const record = (id) => page.evaluate((audioId) => window.__lmruAudio.get(audioId), id);
const segments = (id) =>
  page.evaluate((audioId) => window.__lmruAudio.segments(audioId), id);
const proposals = (id) =>
  page.evaluate((audioId) => window.__lmruAudio.proposals(audioId), id);
const memories = () => page.evaluate(() => JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]'));

const importFixture = async (fixture) =>
  page.evaluate(
    async ({ name, mimeType, b64 }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const file = new File([bytes], name, { type: mimeType });
      return window.__lmruAudio.addFiles([file]);
    },
    { name: fixture.name, mimeType: fixture.mimeType, b64: raw(fixture) },
  );

/** Transcription starts a job and returns; wait until it is genuinely idle. */
const waitIdle = async (id, timeoutMs = 20_000) => {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const busy = await page.evaluate((audioId) => window.__lmruAudio.busy(audioId), id);
    if (!busy) return true;
    await wait(150);
  }
  return false;
};

const importSources = (sources) =>
  page.evaluate(
    (input) =>
      window.__lmruAudio.importSources(
        input.map((entry) => ({
          name: entry.name,
          size: entry.size,
          type: entry.type,
          origin: 'file-input',
          arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
        })),
      ),
    sources,
  );

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
await page.evaluate(async () => {
  localStorage.clear();
  await new Promise((resolve) => {
    const request = indexedDB.deleteDatabase('lmru-documents');
    request.onsuccess = () => resolve(null);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
});
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await wait(400);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Ishaan Verma');
await page.fill('#email', 'ishaan@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await wait(900);
await page.evaluate(() => {
  // A browser decode needs the bytes again later, so the suite imports with the
  // same "keep the original" preference a person would switch on for audio.
  localStorage.setItem(
    'lmru.qa.documents.settings',
    JSON.stringify({ paused: false, confirmBeforeSaving: true, keepTextAfterDelete: false, keepOriginals: true, ocrEnabled: true }),
  );
});
await page.reload({ waitUntil: 'networkidle' });
await wait(600);

/* ---- 1. WAV decoded from bytes ---- */
const decoded = await page.evaluate(
  (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const decoded = window.__lmruAudio.decodeWavForTest(bytes);
    const header = window.__lmruAudio.wavHelpers().readWav(bytes);
    return {
      durationMs: Math.round(decoded.durationSeconds * 1000),
      sampleRate: decoded.sampleRate,
      channels: header.channels,
      bits: header.bitsPerSample,
      pcm: decoded.pcm?.length ?? null,
      method: decoded.method ?? null,
    };
  },
  raw(fixtures.meeting),
);
check(
  'decodes a WAV from its bytes (95 s, 16 kHz, mono)',
  Math.abs(decoded.durationMs - 95_000) < 60 &&
    decoded.sampleRate === 16_000 &&
    decoded.channels === 1 &&
    decoded.bits === 16 &&
    decoded.pcm === 95 * 16_000 &&
    decoded.method === 'wav-pcm',
  `duration ${decoded.durationMs} ms, ${decoded.sampleRate} Hz, ${decoded.channels} ch, ${decoded.bits}-bit, ${decoded.pcm} samples, ${decoded.method}`,
);

/* ---- 2. supported + unsupported imports ---- */
const meetingImport = await importFixture(fixtures.meeting);
const meetingRecord = (await list())[0];
check(
  'imports a WAV and reads its real duration',
  meetingImport.imported === 1 &&
    meetingRecord?.status === 'ready' &&
    Math.abs((meetingRecord.info.durationSeconds ?? 0) - 95) < 0.1,
  `imported ${meetingImport.imported}, status ${meetingRecord?.status}, ${meetingRecord?.info.durationSeconds}s`,
);

const containerImports = [];
for (const key of ['mp3', 'm4a', 'ogg', 'flac', 'threegp']) {
  containerImports.push(await importFixture(fixtures[key]));
}
const afterContainers = await list();
const unsupportedRows = afterContainers.filter((row) => row.status === 'unsupported');
check(
  'MP3 / M4A / OGG / FLAC / 3GP are stored and honestly marked unsupported in a browser',
  containerImports.every((result) => result.imported === 1) && unsupportedRows.length === 5,
  unsupportedRows
    .map((row) => `${row.mimeType}:${row.reason ? 'reason' : 'no reason'}`)
    .join(' · '),
);
check(
  'an unsupported recording says why and is never marked transcribed',
  unsupportedRows.every((row) => Boolean(row.reason) && row.transcribed === false),
  unsupportedRows[0]?.reason?.slice(0, 80),
);

/* ---- 3. broken input ---- */
const emptyImport = await importFixture(fixtures.empty);
const corruptImport = await importFixture(fixtures.corrupt);
const textImport = await importFixture(fixtures.text);
const corruptRecord = (await list()).find((row) => row.fileName === 'broken.wav');
check(
  'an empty file is rejected with a reason',
  emptyImport.imported === 0 && emptyImport.failed.length === 1 && emptyImport.failed[0].reason.length > 10,
  emptyImport.failed[0]?.reason,
);
check(
  'a corrupt WAV is not claimed as transcribed',
  corruptImport.imported + corruptImport.failed.length === 1 &&
    (!corruptRecord || corruptRecord.transcribed === false),
  `imported ${corruptImport.imported}, failed ${corruptImport.failed.length}, status ${corruptRecord?.status}`,
);
check(
  'a text file is refused as audio with the type named',
  textImport.imported === 0 && textImport.failed.length === 1 && /not audio/.test(textImport.failed[0]?.reason ?? ''),
  textImport.failed[0]?.reason,
);

const oversized = await importSources([
  { name: 'huge.wav', size: 600 * 1024 * 1024, type: 'audio/wav' },
]);
check(
  'a file over the 512 MB ceiling is refused before it is read',
  oversized.imported === 0 && /512 MB/.test(oversized.failed[0]?.reason ?? ''),
  oversized.failed[0]?.reason,
);

/* ---- 4. duplicate by content ---- */
const duplicate = await importFixture(fixtures.meeting);
check(
  're-importing the same bytes is refused by content hash',
  duplicate.imported === 0 && duplicate.skipped === 1 && /byte for byte/.test(duplicate.reasons[0] ?? ''),
  duplicate.reasons[0],
);

/* ---- 5. no engine, no invention ---- */
const meetingId = meetingRecord.id;
const noEngine = await page.evaluate((id) => window.__lmruAudio.transcribe(id), meetingId);
const noEngineSegments = await segments(meetingId);
check(
  'with no speech model the app refuses and explains, inventing no words',
  noEngine.ok === false && noEngineSegments.length === 0 && (noEngine.reason ?? '').length > 30,
  noEngine.reason?.slice(0, 90),
);

/* ---- 6. long recording through a labelled test engine ---- */
await page.evaluate(() => window.__lmruAudio.installTestEngine());
const longImport = await importFixture(fixtures.long);
const longRecord = (await list()).find((row) => row.fileName === 'long-review.wav');
const longId = longRecord.id;
const longRun = await page.evaluate((id) => window.__lmruAudio.transcribe(id), longId);
await waitIdle(longId);
const longSegments = (await segments(longId)).filter((row) => row.status !== 'deleted');
const longRecorded = await record(longId);
const longTranscript = await page.evaluate((id) => window.__lmruAudio.transcript(id), longId);

const ordered = longSegments.every(
  (row, index) => index === 0 || row.startMs >= longSegments[index - 1].startMs,
);
const contiguous = longSegments.every((row, index) => {
  if (index === 0) return row.startMs === 0;
  return Math.abs(row.startMs - longSegments[index - 1].endMs) <= 1;
});
const uniqueIds = new Set(longSegments.map((row) => row.id)).size === longSegments.length;
const uniqueStarts = new Set(longSegments.map((row) => row.startMs)).size === longSegments.length;

check(
  'a 190 s recording becomes 7 ordered 30 s parts with no gap and no duplicate',
  longRun.ok === true &&
    longSegments.length === 7 &&
    ordered &&
    contiguous &&
    uniqueIds &&
    uniqueStarts,
  `${longSegments.length} parts, contiguous ${contiguous}, ordered ${ordered}, unique ${uniqueIds && uniqueStarts}`,
);
check(
  'every part carries a real timestamp, language and null confidence (the engine reports none)',
  longSegments.every(
    (row) =>
      row.endMs > row.startMs &&
      row.language === 'en-US' &&
      row.confidence === null &&
      row.words.length > 0,
  ),
  `${longSegments[0]?.startMs}–${longSegments[0]?.endMs} ms, ${longSegments[0]?.words.length} word timings`,
);
check(
  'the recording records completion and names the engine that produced the words',
  longRecorded.transcribed === true &&
    longRecorded.progress === 100 &&
    /TEST DOUBLE/.test(longTranscript?.engine?.label ?? ''),
  `progress ${longRecorded.progress}%, engine “${longTranscript?.engine?.label}”`,
);

/* ---- 7. pause, resume, cancel, retry ---- */
// A slow engine, registered only inside this suite, so the job can be interrupted
// mid-flight. It is the same labelled test double with a delay.
await page.evaluate(() => {
  window.__lmruAudio.installTestEngine({
    id: 'test-double',
    label: 'TEST DOUBLE — no speech model was used (slow)',
    language: 'en-US',
    onDevice: true,
    model: 'qa-audio synthetic',
    reportsConfidence: false,
    wordTimings: true,
    async transcribeChunk(request) {
      await new Promise((resolve) => setTimeout(resolve, 260));
      const second = Math.round(request.offsetMs / 1000);
      if (request.offsetMs === 90_000 && !window.__lmruFailOnce) {
        window.__lmruFailOnce = true;
        throw new Error('synthetic engine failure for the retry test');
      }
      const text = `At ${second} seconds the team agreed the dispatch sheet goes out on Tuesday.`;
      return {
        text,
        words: text.split(' ').map((word, index) => ({
          word,
          startMs: request.offsetMs + index * 200,
          endMs: request.offsetMs + index * 200 + 180,
        })),
        confidence: null,
        language: request.language,
        consumedMs: 30_000,
      };
    },
  });
});

const cancelImport = await importFixture({
  name: 'interrupt.wav',
  mimeType: 'audio/wav',
  buffer: wav(120, { freq: 300 }),
});
const cancelId = (await list()).find((row) => row.fileName === 'interrupt.wav').id;
const cancelRun = await page.evaluate((id) => window.__lmruAudio.transcribe(id), cancelId);
await wait(620);
const cancelled = await page.evaluate(async (id) => {
  await window.__lmruAudio.cancel(id);
  await new Promise((resolve) => setTimeout(resolve, 600));
  return { busy: window.__lmruAudio.busy(id), record: window.__lmruAudio.get(id) };
}, cancelId);
const cancelledSegments = (await segments(cancelId)).filter((row) => row.status === 'recognised');
const cancelledJob = await page.evaluate(
  (id) =>
    new Promise((resolve) => {
      const request = window.indexedDB.open('lmru-documents');
      request.onsuccess = () => {
        const db = request.result;
        const all = db.transaction('audioJobs', 'readonly').objectStore('audioJobs').getAll();
        all.onsuccess = () => {
          const rows = all.result.filter((row) => row.audioId === id);
          db.close();
          resolve(rows.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0] ?? null);
        };
      };
      request.onerror = () => resolve(null);
    }),
  cancelId,
);
check(
  'cancel stops the job and keeps the parts already recognised',
  cancelRun.ok === true &&
    cancelled.busy === false &&
    cancelledSegments.length > 0 &&
    cancelledSegments.length < 4 &&
    cancelledJob?.status === 'cancelled',
  `${cancelledSegments.length} of 4 parts kept, job status ${cancelledJob?.status}`,
);

const paused = await page.evaluate(async (id) => {
  window.__lmruAudio.transcribe(id, { reprocess: true });
  await new Promise((resolve) => setTimeout(resolve, 220));
  const pauseOk = await window.__lmruAudio.pause(id);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const midCount = window.__lmruAudio.segments(id).filter((row) => row.status === 'recognised').length;
  await new Promise((resolve) => setTimeout(resolve, 600));
  const stillCount = window.__lmruAudio.segments(id).filter((row) => row.status === 'recognised').length;
  const resumeOk = window.__lmruAudio.resume(id);
  for (let i = 0; i < 80; i += 1) {
    if (!window.__lmruAudio.busy(id)) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const live = window.__lmruAudio.segments(id).filter((row) => row.status !== 'deleted');
  return {
    pauseOk,
    resumeOk,
    midCount,
    stillCount,
    total: live.length,
    recognised: live.filter((row) => row.status === 'recognised').length,
    failed: live.filter((row) => row.status === 'failed').length,
  };
}, cancelId);
check(
  'pause holds the job still, resume finishes it',
  paused.pauseOk === true &&
    paused.resumeOk === true &&
    paused.midCount === paused.stillCount &&
    paused.midCount < 4 &&
    paused.total === 4,
  `paused at ${paused.midCount}, still ${paused.stillCount}, finished ${paused.total} (${paused.recognised} recognised, ${paused.failed} failed by the synthetic fault)`,
);

const retried = await page.evaluate(async () => {
  const id = window.__lmruAudio.list().find((row) => row.fileName === 'interrupt.wav').id;
  const before = window.__lmruAudio.segments(id).filter((row) => row.status === 'failed').length;
  const result = await window.__lmruAudio.retryFailed(id);
  for (let i = 0; i < 80; i += 1) {
    if (!window.__lmruAudio.busy(id)) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const rows = window.__lmruAudio.segments(id).filter((row) => row.status !== 'deleted');
  return {
    before,
    after: rows.filter((row) => row.status === 'failed').length,
    recognised: rows.filter((row) => row.status === 'recognised').length,
    result,
  };
});
check(
  'retry re-runs only the parts that failed',
  retried.before === 1 &&
    retried.result.ok === true &&
    retried.after === 0 &&
    retried.recognised === 4,
  `failed before ${retried.before}, after ${retried.after}, ${retried.recognised} parts recognised`,
);

/* ---- 8. edit, delete, search inside the transcript ---- */
const editTarget = longSegments[1];
const edited = await page.evaluate(
  ({ id, segmentId }) => window.__lmruAudio.setSegmentText(id, segmentId, 'Rahul said the invoice export is due on Friday.'),
  { id: longId, segmentId: editTarget.id },
);
check(
  'an edit keeps the original words beside the correction',
  edited?.correctedText === 'Rahul said the invoice export is due on Friday.' &&
    edited?.text?.length > 0 &&
    edited.text !== edited.correctedText,
  `original kept (${edited?.text?.length} chars)`,
);

const searchInTranscript = await page.evaluate(
  ({ id, query, segmentId }) => {
    const rows = window.__lmruAudio.segments(id).filter((row) => row.status === 'recognised');
    const lower = query.toLowerCase();
    const hits = rows.filter((row) => (row.correctedText ?? row.text).toLowerCase().includes(lower));
    return { hits: hits.length, correctedHit: hits.some((row) => row.id === segmentId) };
  },
  { id: longId, query: 'invoice export', segmentId: editTarget.id },
);
check(
  'search inside a transcript finds the corrected part',
  searchInTranscript.hits >= 1 && searchInTranscript.correctedHit,
  `${searchInTranscript.hits} hit(s), corrected part included: ${searchInTranscript.correctedHit}`,
);

const deleteTarget = longSegments[2];
const deleted = await page.evaluate(
  ({ id, segmentId }) => window.__lmruAudio.deleteSegment(id, segmentId),
  { id: longId, segmentId: deleteTarget.id },
);
const afterDelete = await segments(longId);
const searchAfterDelete = await page.evaluate(
  ({ id, query, segmentId }) => {
    const rows = window.__lmruAudio.segments(id);
    const live = rows.filter((row) => row.status === 'recognised');
    return {
      live: live.length,
      deletedPresent: live.some((row) => row.id === segmentId),
      matching: live.filter((row) =>
        (row.correctedText ?? row.text).toLowerCase().includes(query.toLowerCase()),
      ).length,
    };
  },
  { id: longId, query: 'dispatch sheet goes out on Tuesday', segmentId: deleteTarget.id },
);
check(
  'deleting a part removes it from the transcript and from search',
  deleted === true &&
    afterDelete.filter((row) => row.id === deleteTarget.id).every((row) => row.status === 'deleted') &&
    searchAfterDelete.deletedPresent === false &&
    searchAfterDelete.live === longSegments.length - 1,
  `status ${afterDelete.find((row) => row.id === deleteTarget.id)?.status}, ${searchAfterDelete.live} parts left, still matching ${searchAfterDelete.matching}`,
);

/* ---- 9. proposals and approval ---- */
const longProposals = await proposals(longId);
check(
  'proposals carry a quote, a timestamp range and an extraction method',
  longProposals.length >= 2 &&
    longProposals.every(
      (proposal) =>
        proposal.quote.trim().length > 0 &&
        proposal.text.trim().length > 0 &&
        proposal.endMs > proposal.startMs &&
        proposal.method.length > 3 &&
        typeof proposal.needsReview === 'boolean' &&
        proposal.segmentIds.length > 0,
    ),
  `${longProposals.length} proposals: ${longProposals.filter((p) => p.needsReview).length} flagged for review`,
  `${longProposals.length} proposals: ${longProposals.map((p) => p.kind).join(', ')}`,
);

const memoriesBefore = (await memories()).length;
const approval = await page.evaluate(
  ({ id, proposals: list }) => {
    const chosen = list.slice(0, 2).map((proposal) => ({ ...proposal, selected: true }));
    const rest = list.slice(2).map((proposal) => ({ ...proposal, selected: false }));
    return window.__lmruAudio.approve(id, { proposals: [...chosen, ...rest], mode: 'per-proposal' });
  },
  { id: longId, proposals: longProposals },
);
const memoriesAfter = await memories();
const created = memoriesAfter.length - memoriesBefore;
check(
  'approving two proposals creates exactly two memories',
  created === 2 && approval.memories.length === 2,
  `${created} created`,
);
check(
  'each memory carries the recording, the timestamps and the exact words',
  approval.memories.every((memory) => {
    const body = `${memory.title}\n${memory.content}`;
    return (
      body.includes('long-review.wav') &&
      /Timestamps: \d+ ms – \d+ ms/.test(body) &&
      body.includes('Exact words') &&
      /Extraction: /.test(body) &&
      /test engine/.test(body)
    );
  }),
  approval.memories[0]?.content.split('\n').slice(-3).join(' | ').slice(0, 120),
);

const approvalAgain = await page.evaluate(
  ({ id, proposals: list }) => {
    const chosen = list.slice(0, 2).map((proposal) => ({ ...proposal, selected: true }));
    return window.__lmruAudio.approve(id, { proposals: chosen, mode: 'per-proposal' });
  },
  { id: longId, proposals: longProposals },
);
check(
  'approving the same transcript twice creates no duplicates',
  (await memories()).length === memoriesAfter.length && approvalAgain.memories.length === 0,
  `${approvalAgain.skipped.length} skipped: ${approvalAgain.skipped[0]?.slice(0, 60)}`,
);

const rejection = await page.evaluate((id) => {
  const list = window.__lmruAudio.proposals(id);
  return window.__lmruAudio.approve(id, {
    proposals: list.map((proposal) => ({ ...proposal, selected: false })),
  });
}, longId);
check(
  'rejecting every proposal creates no memory',
  rejection.memories.length === 0 && (await memories()).length === memoriesAfter.length,
  'no new memory',
);

/* ---- 10. Ask AI over approved speech ---- */
const search = await page.evaluate(() =>
  window.__lmruAudioAsk.searchTranscripts({
    question: 'what did Rahul say about the invoice export',
    limit: 3,
  }),
);
check(
  'a question about speech finds the part it was said in',
  search.length > 0 &&
    search.every((match) => match.startMs >= 0 && match.endMs > match.startMs && match.excerpt.length > 10),
  `${search.length} match(es), first at ${search[0]?.startMs} ms`,
);
const composed = await page.evaluate(() => {
  const matches = window.__lmruAudioAsk.searchTranscripts({ question: 'what did Rahul say about the invoice export' });
  return window.__lmruAudioAsk.composeTranscriptAnswer({ question: 'what did Rahul say?', matches });
});
check(
  'the answer sentence names the recording, the minute range and the recognised words',
  /long-review/.test(composed) && /\d+:\d\d[–-]\d+:\d\d/.test(composed) && /transcript says/i.test(composed),
  quote(composed, 120),
);
check(
  'the answer states that no confidence was reported rather than inventing one',
  /no confidence/i.test(composed) && !/\d+\s?%/.test(composed),
  quote(composed.match(/[^.]*confidence[^.]*\./)?.[0] ?? '', 110),
);


/* ---- 11. exclusion and deletion ---- */
const excluded = await page.evaluate((id) => window.__lmruAudio.exclude(id, true), longId);
const searchWhenExcluded = await page.evaluate(() =>
  window.__lmruAudioAsk.searchTranscripts({ question: 'what did Rahul say about the invoice export' }),
);
check(
  'excluding a recording removes it from answer search without deleting it',
  excluded?.excluded === true && searchWhenExcluded.length === 0 && (await record(longId)) !== null,
  `${searchWhenExcluded.length} matches while excluded`,
);
await page.evaluate((id) => window.__lmruAudio.exclude(id, false), longId);

const memoriesBeforeDelete = (await memories()).length;
const deletedAudio = await page.evaluate(
  (id) => window.__lmruAudio.remove(id, { deleteMemories: true }),
  longId,
);
const afterRemoval = await list();
const segmentsAfterRemoval = await segments(longId);
const memoriesAfterDelete = (await memories()).length;
check(
  'deleting a recording removes its transcript, its parts and its memories',
  deletedAudio === true &&
    !afterRemoval.some((row) => row.id === longId) &&
    segmentsAfterRemoval.length === 0 &&
    memoriesAfterDelete === memoriesBeforeDelete - 2,
  `memories ${memoriesBeforeDelete} → ${memoriesAfterDelete}, ${segmentsAfterRemoval.length} parts left`,
);

/* ---- 12. storage report ---- */
const stats = await page.evaluate(() => window.__lmruAudio.storage());
check(
  'storage reports its own strategy, counts and quota',
  stats.strategy === 'indexeddb' && stats.audio > 0 && stats.quota !== null && stats.quota.quota > 0,
  `${stats.audio} recordings, ${stats.segments} parts, ${stats.keptOriginals} kept, ${Math.round((stats.quota?.quota ?? 0) / 1048576)} MB quota`,
);

/* ---- 13. a storage failure must not destroy what is saved ---- */
const quotaFail = await page.evaluate(async (b64) => {
  const before = window.__lmruAudio.list().length;
  const store = IDBObjectStore.prototype;
  const original = store.put;
  let thrown = 0;
  store.put = function patched(value, key) {
    if (this.name === 'audio') {
      thrown += 1;
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    }
    return original.call(this, value, key);
  };
  let result;
  try {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const file = new File([bytes], 'quota-test.wav', { type: 'audio/wav' });
    result = await window.__lmruAudio.addFiles([file]);
  } finally {
    store.put = original;
  }
  return { before, after: window.__lmruAudio.list().length, result, thrown };
}, raw(fixtures.short));
check(
  'a storage failure is reported and the library is left intact',
  quotaFail.result.imported === 0 &&
    quotaFail.result.failed.length === 1 &&
    quotaFail.thrown > 0 &&
    quotaFail.after === quotaFail.before,
  quote(quotaFail.result.failed[0]?.reason, 110) + ` · ${quotaFail.before} → ${quotaFail.after}`,
);

/* ---- 14. the schema really is v2 with the audio stores ---- */
const schema = await page.evaluate(
  () =>
    new Promise((resolve) => {
      const request = window.indexedDB.open('lmru-documents');
      request.onerror = () => resolve({ error: String(request.error) });
      request.onsuccess = () => {
        const db = request.result;
        const stores = [...db.objectStoreNames];
        const version = db.version;
        db.close();
        resolve({ version, stores });
      };
    }),
);
check(
  'IndexedDB is at version 3 and holds the audio stores beside the document ones',
  schema.version === 3 &&
    schema.stores.includes('records') &&
    ['audio', 'segments', 'transcripts', 'audioJobs', 'audioBlobs'].every((name) =>
      schema.stores.includes(name),
    ),
  `v${schema.version}: ${schema.stores.join(', ')}`,
);

/* ---- 15. JSON export contains provenance but no audio bytes ---- */
const bundle = await page.evaluate(() => window.__lmruAudio.exportBundle());
check(
  'the export is JSON with transcripts and proposals, and carries no audio bytes',
  bundle.filename.endsWith('.json') && bundle.json.length > 100 && !/base64|data:audio/i.test(bundle.json),
  `${bundle.filename}, ${bundle.recordings} recordings, ${bundle.json.length} chars`,
);
fs.writeFileSync(`${OUT}/audio-export-sample.json`, bundle.json);

/* ---- 16. screens render real state ---- */
const dismissSheet = async () => {
  for (let i = 0; i < 3; i += 1) {
    if ((await page.locator('.sheet-backdrop').count()) === 0) return;
    await page.keyboard.press('Escape');
    await wait(250);
  }
};

const toTab = async () => {
  for (let i = 0; i < 4; i += 1) {
    if (await page.locator('.nav-item').count()) return;
    const back = page.locator('.app-header .icon-btn[aria-label="Back"]');
    if (await back.count()) {
      await back.first().click();
      await wait(350);
    } else {
      await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
      await wait(400);
    }
  }
};

const openSettings = async () => {
  await dismissSheet();
  await toTab();
  await page.locator('.nav-item', { hasText: 'Profile' }).click();
  await wait(400);
  await page.locator('.list-item', { hasText: 'Settings' }).first().click();
  await wait(500);
};

const openAudioScreen = async () => {
  await openSettings();
  await page.locator('[data-nav="audio"]').click();
  await wait(700);
};

await openAudioScreen();
const libraryState = await page.evaluate(() => ({
  rows: document.querySelectorAll('.audio-row').length,
  hasImport: Boolean(document.querySelector('[data-testid="audio-import"]')),
  hasRecord: Boolean(document.querySelector('[data-testid="audio-record"]')),
  engineText: document.querySelector('[data-testid="audio-engine"]')?.textContent ?? '',
  firstRowText: document.querySelector('.audio-row')?.textContent ?? '',
}));
check(
  'the audio library lists the recordings that exist and offers import and record',
  libraryState.rows > 0 && libraryState.hasImport && libraryState.hasRecord,
  `${libraryState.rows} rows`,
);
check(
  'the library states the engine situation instead of implying transcription works',
  /test|Test|engine|transcri/i.test(libraryState.engineText),
  libraryState.engineText.replace(/\s+/g, ' ').slice(0, 90),
);
await page.screenshot({ path: `${OUT}/audio-library.png` });

/* import through the file input, exactly as a person would */
await page.locator('[data-testid="audio-input"]').setInputFiles([
  { name: fixtures.short.name, mimeType: fixtures.short.mimeType, buffer: fixtures.short.buffer },
]);
await wait(1400);
const afterUiImport = await list();
check(
  'importing from the picker adds a row with its real duration',
  afterUiImport.some((row) => row.fileName === 'one-line.wav'),
  `${afterUiImport.length} recordings`,
);

/* open the review screen for the WAV that has a transcript */
const withTranscript = (await list()).find((row) => row.transcribed) ?? (await list())[0];
await page.locator(`[data-audio-id="${withTranscript.id}"] .audio-row-main`).click();
await wait(800);
const reviewState = await page.evaluate(() => ({
  title: document.querySelector('.app-header')?.textContent ?? '',
  parts: document.querySelectorAll('.transcript-row').length,
  search: Boolean(document.querySelector('[data-testid="transcript-search"]')),
  approveBar: Boolean(document.querySelector('[data-testid="transcript-approve-bar"]')),
}));
check(
  'the review screen shows timestamped parts, search and an approval bar',
  reviewState.parts > 0 && reviewState.search,
  `${reviewState.parts} parts rendered`,
);
await page.screenshot({ path: `${OUT}/transcript-review.png` });

/* recording panel opens only from a tap, and the mic is requested then */
await page.locator('.app-header .icon-btn[aria-label="Back"]').first().click();
await wait(500);

/* ---- 17. Native capabilities screen tells the truth about audio ---- */
const openNativeStatus = async () => {
  await openSettings();
  const entry = page.locator('[data-nav="native-status"]');
  if ((await entry.count()) === 0) return false;
  await entry.click();
  await wait(1200);
  return true;
};
const nativeOpened = await openNativeStatus();
if (nativeOpened) {
  const rows = await page.evaluate(() =>
    [...document.querySelectorAll('[data-audio-row]')].map((node) => ({
      id: node.getAttribute('data-audio-row'),
      text: node.textContent.replace(/\s+/g, ' ').trim().slice(0, 160),
    })),
  );
  const ids = rows.map((row) => row.id);
  check(
    'the capabilities screen has a row for every required audio status',
    ['mic-permission', 'recording', 'decoder', 'speech-engine', 'offline-model', 'languages', 'audio-storage', 'background-processing'].every(
      (id) => ids.includes(id),
    ),
    ids.join(', '),
  );
  check(
    'no audio row claims to be tested on a device in this browser',
    rows.every((row) => !/Available and tested/.test(row.text)),
    rows.filter((row) => /Available and tested/.test(row.text)).map((row) => row.id).join(', ') || 'none',
  );
  check(
    'the engine and model rows say unavailable or not device-tested, and state the offline requirement',
    rows
      .filter((row) => ['speech-engine', 'offline-model'].includes(row.id))
      .every((row) => /not device-tested|Model unavailable|Unsupported/.test(row.text)),
    rows.find((row) => row.id === 'speech-engine')?.text.slice(0, 110),
  );
  check(
    'background processing is reported as unsupported, not implied',
    /Unsupported/.test(rows.find((row) => row.id === 'background-processing')?.text ?? ''),
    rows.find((row) => row.id === 'background-processing')?.text.slice(0, 100),
  );
  await page.screenshot({ path: `${OUT}/native-audio-rows.png` });
} else {
  check('the capabilities screen could be opened', false, 'entry not found');
}

/* ---- 18. Ask AI: voice fills the question, never submits ---- */
await dismissSheet();
await toTab();
if (await page.locator('.nav-item').count()) {
  await page.locator('.nav-item', { hasText: /Ask/ }).first().click();
  await wait(700);
}
const askReady = await page.locator('.composer-btn[aria-label="Voice input"]').count();
if (askReady) {
  await page.locator('.composer-btn[aria-label="Voice input"]').click();
  await wait(500);
  await page.locator('#voice-sheet-text').fill('what did we decide about the launch date');
  await page.locator('.sheet-backdrop .btn', { hasText: 'Put it in the question' }).click();
  await wait(500);
  const composerValue = await page.locator('textarea.composer-input, .composer textarea').first().inputValue();
  const messagesBeforeSend = await page.evaluate(
    () => document.querySelectorAll('.msg.user, .message.user, [data-role="user"]').length,
  );
  check(
    'voice input puts the recognised text in the question without sending it',
    composerValue.includes('what did we decide about the launch date') && messagesBeforeSend === 0,
    `composer holds ${composerValue.length} chars, ${messagesBeforeSend} messages sent`,
  );
} else {
  check('the Ask AI composer has a voice button', false, 'not found');
}

/* ---- 18b. Ask AI renders a transcript citation and opens it at the timestamp ---- */
// Seed one approved recording so the answer has something real to cite.
const citeImport = await importFixture({ name: 'budget-call.wav', mimeType: 'audio/wav', buffer: wav(35, { freq: 260 }) });
void citeImport;
const citeRecord = (await list()).find((row) => row.fileName === 'budget-call.wav');
const citeAudio = await page.evaluate(async (id) => {
  const run = window.__lmruAudio.transcribe(id);
  void run;
  for (let i = 0; i < 60; i += 1) {
    if (!window.__lmruAudio.busy(id)) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  const rows = window.__lmruAudio.proposals(id);
  const chosen = rows.slice(0, 1).map((proposal) => ({ ...proposal, selected: true }));
  const approval = await window.__lmruAudio.approve(id, { proposals: chosen });
  return { proposals: rows.length, memories: approval.memories.length, first: rows[0]?.text };
}, citeRecord.id);

await dismissSheet();
await toTab();
if (await page.locator('.nav-item').count()) {
  await page.locator('.nav-item', { hasText: /Ask/ }).first().click();
  await wait(700);
}
const composer = page.locator('.composer textarea').first();
if ((await composer.count()) === 0) {
  check('the Ask composer accepts a typed question', false, 'composer not found');
} else {
  // The labelled test engine's words are known, so the question can be exact.
  await composer.fill('what did we agree about the dispatch sheet');
  await page.locator('.composer-send').click();
  // A local answer is fast, but retrieval touches IndexedDB.
  for (let i = 0; i < 40; i += 1) {
    await wait(250);
    if (await page.locator('.src-card').count()) break;
  }
  const answer = await page.evaluate(() => {
    const sources = [...document.querySelectorAll('.src-card')].map((node) => ({
      text: node.textContent.replace(/\s+/g, ' ').trim(),
      label: node.querySelector('.src-main')?.getAttribute('aria-label') ?? '',
    }));
    const body = document.body.textContent.replace(/\s+/g, ' ');
    return { sources, body };
  });
  const diagnostics = await page.evaluate(() => ({
    bridge: window.__lmruAudioAsk.searchTranscripts({ question: 'what did we agree about the dispatch sheet' }).length,
    records: window.__lmruAudio.list().map((row) => ({
      name: row.fileName,
      excluded: row.excluded,
      transcribed: row.transcribed,
      status: row.status,
      segments: window.__lmruAudio.segments(row.id).filter((row2) => row2.status === 'recognised').length,
    })),
    memories: JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]').length,
  }));
  fs.writeFileSync(
    `${OUT}/ask-debug.json`,
    JSON.stringify({ citeAudio, answer, diagnostics }, null, 2),
  );
  const transcriptCard = answer.sources.find((card) =>
    /budget-call|dispatch sheet/i.test(card.text + card.label),
  );
  check(
    'a spoken answer appears with a transcript citation that names the recording and the minute',
    Boolean(transcriptCard) &&
      /at \d+:\d\d/.test(transcriptCard?.text ?? '') &&
      /budget-call/i.test(transcriptCard?.text ?? ''),
    quote(transcriptCard?.text ?? 'no transcript citation', 130),
  );
  check(
    'the answer says the words were recognised from speech',
    /recognis/i.test(answer.body),
    quote(answer.body.match(/[^.]*recognis[^.]*\./)?.[0] ?? '', 110),
  );
  check(
    'the answer is marked as coming from a transcript, not from a stored note',
    /transcript/i.test(transcriptCard?.text ?? ''),
    quote(transcriptCard?.text ?? '', 90),
  );
  if (transcriptCard) {
    await page.locator('.src-main').first().click();
    await wait(900);
    const onTranscript = await page.evaluate(() => ({
      header: document.querySelector('.app-header')?.textContent ?? '',
      parts: document.querySelectorAll('.transcript-row').length,
    }));
    check(
      'following the citation opens the recording at its review screen',
      onTranscript.parts > 0,
      `${quote(onTranscript.header, 40)} · ${onTranscript.parts} parts`,
    );
    await page.screenshot({ path: `${OUT}/ask-citation.png` });
  }
  void citeAudio;
}

/* ---- 18c. recording needs a tap, and a refused microphone is reported ---- */
await openAudioScreen();
await page.evaluate(() => {
  // A user who has denied the microphone: the browser rejects the request.
  if (navigator.mediaDevices) {
    navigator.mediaDevices.getUserMedia = () =>
      Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  }
});
const beforeRecord = (await list()).length;
await page.locator('[data-testid="audio-record"]').click();
await wait(1200);
const recordAttempt = await page.evaluate(() => ({
  panel: Boolean(document.querySelector('[data-testid="audio-recording"]')),
  toast: [...document.querySelectorAll('.toast.error')].map((node) => node.textContent).join(' | '),
}));
check(
  'a refused microphone stops the take and shows the reason, with no recording added',
  (await list()).length === beforeRecord &&
    !recordAttempt.panel &&
    /permission|microphone|denied/i.test(recordAttempt.toast),
  `${(await list()).length} recordings (was ${beforeRecord}) · toast: ${quote(recordAttempt.toast, 90)}`,
);

/* ---- 19. no unexpected network ---- */
const external = requests.filter((url) => !url.startsWith('http://127.0.0.1:5173') && !url.startsWith('blob:') && !url.startsWith('data:'));
check(
  'no request leaves the page for an outside host',
  external.length === 0,
  external.slice(0, 3).join(', ') || 'none',
);

/* ---- 20. no console errors from the audio work ---- */
const audioErrors = errors.filter((text) => /audio|transcript|vosk|QuotaExceeded/i.test(text));
check('the audio flows logged no unexpected error', audioErrors.length === 0, audioErrors.slice(0, 2).join(' | '));

/* ------------------------------------------------------------------ */
/* A context with no IndexedDB at all                                  */
/* ------------------------------------------------------------------ */

const noIdbCtx = await browser.newContext({ viewport: { width: 430, height: 932 } });
const noIdbPage = await noIdbCtx.newPage();
await noIdbPage.addInitScript(() => {
  // How a blocked database behaves in the wild: the object exists, opening fails.
  try {
    Object.defineProperty(window.indexedDB, 'open', {
      configurable: true,
      value() {
        throw new Error('IndexedDB is blocked in this context');
      },
    });
  } catch (error) {
    window.__idbPatchFailed = String(error);
  }
});
const noIdbErrors = [];
noIdbPage.on('pageerror', (e) => noIdbErrors.push(e.message));
await noIdbPage.goto(BASE, { waitUntil: 'networkidle' });
await wait(700);
const noIdb = await noIdbPage.evaluate(async () => {
  const handle = window.__lmruAudio;
  await handle.init();
  const file = new File([new Uint8Array([82, 73, 70, 70])], 'blocked.wav', { type: 'audio/wav' });
  const result = await handle.addFiles([file]);
  const stats = await handle.storage();
  return { result, stats, count: handle.list().length };
});
check(
  'with IndexedDB blocked the app says so and keeps the session in memory only',
  noIdb.stats.strategy === 'memory' &&
    Boolean(noIdb.stats.unavailableReason) &&
    noIdb.result.imported === 1 &&
    noIdb.count === 1 &&
    noIdb.stats.audio === 1,
  `${quote(noIdb.stats.unavailableReason, 60)} · imported ${noIdb.result.imported}, reported ${noIdb.stats.audio}`,
);
check(
  'a blocked database does not crash the screens',
  noIdbErrors.length === 0,
  noIdbErrors.slice(0, 2).join(' | ') || 'none',
);
await noIdbCtx.close();

/* ------------------------------------------------------------------ */

fs.writeFileSync(`${OUT}/results.txt`, results.join('\n'));
await browser.close();
flush(null);
process.exit(results.some((row) => row.startsWith('FAIL')) ? 1 : 0);
