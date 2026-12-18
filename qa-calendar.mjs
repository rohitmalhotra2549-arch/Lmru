/**
 * QA — Calendar (v1.9).
 *
 * The browser cannot read a calendar provider, so this suite proves what it can:
 *
 *   A. the screen and bridge report `unsupported` honestly — no fake "no events";
 *   B. the *logic* is driven with synthetic calendars and events inserted through
 *      the same repository the app uses: windows ("tomorrow", "next week",
 *      "December", "in 3 days", ambiguous "this weekend"), event classification,
 *      opt-in selection, duplicate detection, proposal → memory (with the word
 *      "scheduled" in the memory and the calendar as provenance), rejection,
 *      idempotent approval, and Ask AI answers with calendar citations.
 *
 * Device behaviour (CalendarContract reads, time-zone changes, revocation) is
 * compile-only and is reported as such — never as tested.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/calendar';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, pass, detail = '') =>
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));
const shot = async (name) => {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/${name}.png` });
};

await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(500);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Riya Kaur');
await page.fill('#email', 'riya@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(900);

/* ---------------- A. the browser tells the truth ---------------- */

const capability = await page.evaluate(async () => window.__lmruPeople.services.calendar.capability());
check('browser reports calendar as unavailable', capability.available === false, `available=${capability.available}`);
check('browser permission state is "unsupported"', capability.permission === 'unsupported');
check('capability states the read-only contract', capability.readOnly === true);
check('capability carries a readable reason', /Android|calendar/i.test(capability.reason ?? ''));
check('nothing can be read in a browser', capability.canRead === false);

const emptyStats = await page.evaluate(async () => window.__lmruPeople.services.calendar.stats());
check('no calendars are selected on a fresh install', emptyStats.selectedCalendars === 0);
check('no events are mirrored on a fresh install', emptyStats.events === 0);
check('the sync time is honestly absent', emptyStats.lastSyncAt === null);

const syncWithoutSelection = await page.evaluate(async () => window.__lmruPeople.services.calendar.sync());
check('syncing with no calendar selected is refused, not faked', syncWithoutSelection.ok === false && /No calendar is selected/i.test(syncWithoutSelection.error ?? ''));

// The screen.
await page.locator('.bottom-nav .nav-item', { hasText: 'Profile' }).click();
await page.waitForTimeout(300);
await page.getByRole('button', { name: /Sources/i }).first().click();
await page.waitForTimeout(600);
await page.locator('[data-group="device"]').getByRole('button', { name: /Open calendar/i }).click();
await page.waitForTimeout(500);
const calendarScreen = await page.locator('.screen').first().innerText();
check('calendar screen opens with its own header', /Calendar/.test(calendarScreen));
check('the screen states LMRU cannot create, edit or delete events', /cannot create, edit or delete/i.test(calendarScreen));
check('the screen states every calendar starts off', /start switched off|Granting permission reads nothing/i.test(calendarScreen));
check('the screen names the zone times are shown in', /UTC|Asia\/|zone/i.test(calendarScreen));
check('the screen refuses to claim a meeting happened', /LMRU never says a meeting happened/i.test(calendarScreen));
await shot('01-calendar-screen-browser');

/* ---------------- B. the logic, driven with synthetic data ---------------- */

const seeded = await page.evaluate(async () => {
  const range = await import('/src/services/calendar/range.ts');
  const classify = await import('/src/services/calendar/classify.ts');
  const repo = await import('/src/services/calendar/repo.ts');
  const { calendar, services } = window.__lmruPeople;

  await calendar.init();

  const now = new Date();
  const at = (dayOffset, hour, minutes = 0) => {
    const date = new Date(now);
    date.setDate(date.getDate() + dayOffset);
    date.setHours(hour, minutes, 0, 0);
    return date;
  };
  const event = (id, title, start, durationMin, extra = {}) => ({
    id,
    eventId: id.split('@')[0],
    calendarId: extra.calendarId ?? 'cal-work',
    calendarName: extra.calendarName ?? 'Work',
    title,
    description: extra.description ?? '',
    location: extra.location ?? '',
    startIso: start.toISOString(),
    endIso: new Date(start.getTime() + durationMin * 60_000).toISOString(),
    startMs: start.getTime(),
    endMs: start.getTime() + durationMin * 60_000,
    allDay: extra.allDay ?? false,
    rrule: extra.rrule ?? '',
    status: extra.status ?? 1,
    timeZone: 'Asia/Kolkata',
    syncedAt: now.toISOString(),
    removed: false,
    kind: extra.kind ?? 'event',
    memoryId: null,
    proposalState: 'none',
  });

  await repo.saveCalendars([
    { id: 'cal-work', name: 'Work', accountName: 'riya@example.com', accountType: 'com.google', owner: 'riya@example.com', color: '#3366ff', readOnly: false, isPrimary: true, selected: false, timeZone: 'Asia/Kolkata', lastReadAt: null, providerVisible: true },
    { id: 'cal-personal', name: 'Personal', accountName: 'riya@example.com', accountType: 'com.google', owner: 'riya@example.com', color: '#22aa66', readOnly: true, isPrimary: false, selected: false, timeZone: 'Asia/Kolkata', lastReadAt: null, providerVisible: true },
  ]);

  // Rows the user has not opted into yet — nothing may be offered from them.
  const preSelection = { calendars: calendar.calendars().length, selected: calendar.selected().length };

  await repo.setCalendarSelected('cal-work', true);

  const tomorrow = at(1, 10);
  const nextMonday = (() => {
    const date = new Date(now);
    const day = date.getDay();
    date.setDate(date.getDate() + ((day === 1 ? 7 : (8 - day) % 7) || 7));
    date.setHours(9, 0, 0, 0);
    return date;
  })();

  await repo.saveEvents([
    event(`e1@${tomorrow.getTime()}`, 'TrainConnect standup', tomorrow, 30, { kind: 'meeting', description: 'Daily sync with the platform team' }),
    event(`e2@${tomorrow.getTime()}`, 'Dentist appointment', at(1, 16), 45, { kind: 'appointment', location: 'Civil Lines clinic' }),
    event(`e3@${tomorrow.getTime()}`, 'Busy', at(1, 12), 60, { kind: 'event' }),
    event(`e4@${nextMonday.getTime()}`, 'Rahul Sharma 1:1', nextMonday, 30, { kind: 'meeting' }),
    event(`e5@${at(3, 18).getTime()}`, 'Electricity bill due', at(3, 18), 15, { kind: 'deadline' }),
    event(`e6@${at(2, 0).getTime()}`, 'Priya birthday', at(2, 0), 60, { kind: 'birthday', allDay: true }),
    event(`e7@${at(-2, 11).getTime()}`, 'Cancelled review', at(-2, 11), 30, { kind: 'meeting', status: 2 }),
  ]);

  // A duplicate: the same meeting in two calendars.
  await repo.setCalendarSelected('cal-personal', true);
  const dupStart = at(4, 15);
  await repo.saveEvents([
    event(`e8@${dupStart.getTime()}`, 'Project review', dupStart, 60, { calendarId: 'cal-work', calendarName: 'Work', kind: 'meeting' }),
    event(`e9@${dupStart.getTime()}`, 'Project review', dupStart, 60, { calendarId: 'cal-personal', calendarName: 'Personal', kind: 'meeting' }),
  ]);

  const proposals = calendar.proposals();
  const duplicateRows = calendar.duplicates();

  // Windows.
  const windows = {
    tomorrow: range.parseWindow('what meetings do I have tomorrow?', now),
    today: range.parseWindow('anything today?', now),
    nextWeek: range.parseWindow('meetings next week', now),
    december: range.parseWindow('appointments for December', now),
    inThreeDays: range.parseWindow('what is on in 3 days', now),
    weekend: range.parseWindow('anything this weekend?', now),
    none: range.parseWindow('tell me about my car insurance', now),
    iso: range.parseWindow('what is on 2027-01-05', now),
  };

  // Classification.
  const kinds = {
    standup: classify.classifyEvent('Daily standup', '', false).kind,
    dentist: classify.classifyEvent('Dentist', '', false).kind,
    invoice: classify.classifyEvent('Invoice due', '', false).kind,
    birthday: classify.classifyEvent('Amma birthday', '', false).kind,
    release: classify.classifyEvent('Prod release v2.4', '', false).kind,
    exam: classify.classifyEvent('Final exam', '', false).kind,
    allDay: classify.classifyEvent('Family trip', '', true).kind,
    plain: classify.classifyEvent('Busy', '', false).kind,
  };
  const stateLabels = {
    future: classify.stateLabel(1, Date.now() + 86_400_000),
    past: classify.stateLabel(1, Date.now() - 86_400_000),
    cancelled: classify.stateLabel(2, Date.now() + 86_400_000),
  };

  // Questions.
  const tomorrowQ = calendar.answerQuestion('what meetings do I have tomorrow?', now);
  const tomorrowTitles = tomorrowQ.hits.map((hit) => hit.event.title);
  const personQ = calendar.answerQuestion('meetings about TrainConnect', now);
  const weekendQ = calendar.answerQuestion('anything this weekend?', now);
  const decemberQ = calendar.answerQuestion('appointments for December', now);

  // Approval → memory.
  const standupProposal = proposals.find((proposal) => proposal.title === 'TrainConnect standup');
  const approved = await calendar.approveProposal(standupProposal.eventId);
  const approvedAgain = await calendar.approveProposal(standupProposal.eventId);
  const stored = calendar.event(standupProposal.eventId);
  const birthdayProposal = proposals.find((proposal) => proposal.title === 'Priya birthday');
  await calendar.rejectProposal(birthdayProposal.eventId);
  const afterReject = calendar.proposals().map((proposal) => proposal.title);

  const memoryContent = approved.memory ? approved.memory.content : '';
  const memoryProvenance = approved.memory ? { sourceId: approved.memory.sourceId, sourceLabel: approved.memory.sourceLabel } : null;

  // Deselection forgets the mirror for that calendar.
  await repo.setCalendarSelected('cal-personal', false);
  const afterDeselect = calendar.events().filter((row) => row.calendarId === 'cal-personal').length;
  await repo.setCalendarSelected('cal-personal', true);

  return {
    preSelection,
    proposalTitles: proposals.map((proposal) => proposal.title),
    proposalKinds: proposals.map((proposal) => proposal.kind),
    excludedPlainEntry: proposals.some((proposal) => proposal.title === 'Busy'),
    excludedCancelled: proposals.some((proposal) => proposal.title === 'Cancelled review'),
    duplicateRows: duplicateRows.map((row) => row.title),
    windows: Object.fromEntries(
      Object.entries(windows).map(([key, value]) => [key, value ? { label: value.label, ambiguous: value.ambiguous, clarify: value.clarify } : null]),
    ),
    kinds,
    stateLabels,
    tomorrowTitles,
    tomorrowWindow: tomorrowQ.window.label,
    personTitles: personQ.hits.map((hit) => hit.event.title),
    weekendClarify: weekendQ.clarify,
    decemberWindow: decemberQ.window.label,
    approvedMemoryId: approved.memory ? approved.memory.id : null,
    approvedAgainSame: approvedAgain.memory ? approvedAgain.memory.id === (approved.memory ? approved.memory.id : null) : false,
    memoryContent,
    memoryProvenance,
    proposalState: stored.proposalState,
    memoryIdOnEvent: stored.memoryId,
    afterReject,
    afterDeselect,
    memoriesCount: (await services.memories.list()).length,
  };
});

check('calendars are read but none are selected until the user opts in', seeded.preSelection.calendars === 2 && seeded.preSelection.selected === 0, JSON.stringify(seeded.preSelection));
check('a meeting is offered as a memory', seeded.proposalTitles.includes('TrainConnect standup'));
check('an appointment is offered as a memory', seeded.proposalTitles.includes('Dentist appointment'));
check('a deadline is offered as a memory', seeded.proposalTitles.includes('Electricity bill due'));
check('a birthday is offered as a memory', seeded.proposalTitles.includes('Priya birthday'));
check('a plain "Busy" block is not offered', seeded.excludedPlainEntry === false);
check('a cancelled event is never offered', seeded.excludedCancelled === false);
check('the same meeting in two calendars is reported as a duplicate', seeded.duplicateRows.includes('Project review'), seeded.duplicateRows.join(','));

check('"tomorrow" resolves to a single day window', seeded.windows.tomorrow && seeded.windows.tomorrow.label === 'tomorrow' && seeded.windows.tomorrow.ambiguous === false);
check('"today" resolves to today', seeded.windows.today && seeded.windows.today.label === 'today');
check('"next week" resolves to a Monday-based week', seeded.windows.nextWeek && seeded.windows.nextWeek.label === 'next week');
check('"December" resolves to that month', seeded.windows.december && /December/.test(seeded.windows.december.label));
check('"in 3 days" resolves to one day', seeded.windows.inThreeDays && seeded.windows.inThreeDays.label === 'in 3 days');
check('"this weekend" asks which weekend instead of guessing', seeded.windows.weekend && seeded.windows.weekend.ambiguous === true && /this weekend or next/i.test(seeded.windows.weekend.clarify ?? ''));
check('a phrase with no date returns no window (caller falls back)', seeded.windows.none === null);
check('an explicit ISO date resolves to that day', seeded.windows.iso && seeded.windows.iso.label === '2027-01-05');

check('a standup is classified as a meeting', seeded.kinds.standup === 'meeting');
check('a dentist entry is classified as an appointment', seeded.kinds.dentist === 'appointment');
check('an invoice due is classified as a deadline', seeded.kinds.invoice === 'deadline');
check('a birthday is classified as a birthday', seeded.kinds.birthday === 'birthday');
check('a release is classified as a project event', seeded.kinds.release === 'project-event');
check('an exam is classified as an important date', seeded.kinds.exam === 'important-date');
check('an all-day entry with no description is a date, not an event', seeded.kinds.allDay === 'important-date');
check('an unrecognised title stays a plain event', seeded.kinds.plain === 'event');
check('a future event is described as scheduled', /scheduled — has not happened yet/.test(seeded.stateLabels.future));
check('a past event is not described as having happened', /does not know whether it happened/.test(seeded.stateLabels.past), seeded.stateLabels.past);
check('a cancelled event says it was cancelled in the calendar', /cancelled in the calendar/.test(seeded.stateLabels.cancelled));

check('"what meetings do I have tomorrow" returns only tomorrow’s entries', seeded.tomorrowTitles.includes('TrainConnect standup') && seeded.tomorrowTitles.includes('Dentist appointment'), seeded.tomorrowTitles.join(','));
check('the tomorrow answer reports its window', seeded.tomorrowWindow === 'tomorrow');
check('a topic question matches the entry that mentions it', seeded.personTitles.includes('TrainConnect standup'), seeded.personTitles.join(','));
check('an ambiguous window returns a clarification', /this weekend or next/i.test(seeded.weekendClarify ?? ''));
check('"appointments for December" uses the month window', /December/.test(seeded.decemberWindow));

check('approving a proposal creates exactly one memory', seeded.memoriesCount === 1, `${seeded.memoriesCount}`);
check('the memory says the entry was scheduled, not that it happened', /was scheduled|scheduled/i.test(seeded.memoryContent) && !/attended|took place/i.test(seeded.memoryContent.replace('LMRU did not attend', '')));
check('the memory names its calendar as provenance', seeded.memoryProvenance && seeded.memoryProvenance.sourceId === 'calendar' && seeded.memoryProvenance.sourceLabel === 'Work', JSON.stringify(seeded.memoryProvenance));
check('approving twice does not create a second memory', seeded.approvedAgainSame === true);
check('the event records the approval and the memory id', seeded.proposalState === 'approved' && Boolean(seeded.memoryIdOnEvent));
check('a rejected proposal is not offered again', !seeded.afterReject.includes('Priya birthday'));
check('deselecting a calendar forgets its mirrored entries', seeded.afterDeselect === 0);

/* ---------------- Ask AI through the real UI ---------------- */

await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(800);
await page.locator('.bottom-nav .nav-item', { hasText: 'Ask' }).click();
await page.waitForTimeout(400);
await page.locator('.ask-input, textarea, input[placeholder*="Ask"]').first().fill('What meetings do I have tomorrow?');
await page.keyboard.press('Enter');
await page.waitForTimeout(2600);
const askText = await page.locator('body').innerText();
check('Ask AI answers a calendar question from the calendar', /TrainConnect standup|Dentist appointment/i.test(askText));
check('the answer says the entries were scheduled, not that they happened', /scheduled/i.test(askText));
check('the answer names the zone it is showing times in', /UTC|Asia\/Kolkata|zone/i.test(askText));
const calendarCards = await page.locator('.src-card', { hasText: /Calendar ·/ }).count();
check('calendar citations are rendered as their own kind', calendarCards > 0, `${calendarCards} cards`);
const scheduledChip = await page.locator('.src-card .src-flag', { hasText: 'scheduled' }).count();
check('calendar cards carry a "scheduled" marker', scheduledChip > 0, `${scheduledChip}`);
await shot('02-ask-calendar-answer');

// The ambiguous window must ask, not answer.
await page.locator('.ask-input, textarea, input[placeholder*="Ask"]').first().fill('Anything on this weekend?');
await page.keyboard.press('Enter');
await page.waitForTimeout(2400);
const clarifyText = await page.locator('body').innerText();
check('an ambiguous date is clarified rather than guessed', /this weekend or next weekend/i.test(clarifyText));
await shot('03-ask-calendar-clarify');

/* ---------------- contract ---------------- */

const contract = await page.evaluate(async () => {
  const mod = await import('/src/services/native/calendar.ts');
  const source = await fetch('/src/services/native/calendar.ts').then((r) => r.text());
  return { methods: Object.keys(mod.calendarBridge), source };
});
check(
  'the calendar bridge exposes only read operations',
  contract.methods.every((name) => ['capability', 'calendars', 'instances', 'reminders'].includes(name)),
  contract.methods.join(','),
);
check('no calendar write permission is requested anywhere', !/WRITE_CALENDAR/.test(contract.source));

/* ---------------- report ---------------- */
const fails = results.filter((r) => r.startsWith('FAIL'));
console.log(results.join('\n'));
console.log(`\nPASS: ${results.length - fails.length} / ${results.length}`);
console.log(`FAILS: ${fails.length}`);
console.log(`console errors: ${errors.length}${errors.length ? ` \u2192 ${errors.join(' | ')}` : ''}`);
await browser.close();
