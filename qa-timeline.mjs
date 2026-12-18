/**
 * Timeline & life events — end-to-end suite.
 *
 * Covers: empty state, derived events, smart grouping, three views, calendar
 * navigation, date/category/range filters, search + sort, upcoming separation,
 * unknown-date handling, event details, editing an event date, deleting a
 * record, completing a reminder, adding a dated memory through the UI, opening
 * the original record, and persistence across a refresh.
 *
 * Seeds records directly into the same local store the app writes to (nothing
 * is DEMO-labelled because these are the user's own records).
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/timeline';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const results = [];
const check = (name, pass, detail = '') =>
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
const shot = async (name, full = false) => {
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: full });
};
const nav = async (label) => {
  await page.locator('.bottom-nav .nav-item', { hasText: label }).click();
  await page.waitForTimeout(450);
};
const store = () =>
  page.evaluate(() => ({
    memories: JSON.parse(localStorage.getItem('lmru.qa.memories') || '[]'),
    reminders: JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]'),
  }));
const cardTitles = () => page.locator('.tlx-card .tlx-title').allInnerTexts();

/* ---------- boot: fresh account ---------- */
await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(400);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Nisha Kaur');
await page.fill('#email', 'nisha@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await page.waitForTimeout(900);

await nav('Timeline');

/* ---------- empty state ---------- */
check('header reads Your Timeline', (await page.locator('.app-header h1').innerText()) === 'Your Timeline');
const heroText = await page.locator('.tlx-hero').innerText();
check('subtitle is the approved line', /Every moment, in its place\./.test(heroText), heroText.split('\n').pop());
check('current date is shown', (await page.locator('.tlx-today-date').count()) === 1,
  await page.locator('.tlx-today-date').innerText());
check('calendar button exists; search waits until there is something to search',
  (await page.getByRole('button', { name: 'Calendar navigation' }).count()) === 1 &&
  (await page.getByRole('button', { name: 'Search timeline' }).count()) === 0);
check('empty state headline', (await page.locator('.empty h3').innerText()) === 'Your story starts here.');
const emptyBody = await page.locator('.empty p').innerText();
check('empty state explains chronological history',
  /chronological order/i.test(emptyBody), emptyBody.slice(0, 60));
check('empty state offers add memory + add reminder',
  (await page.locator('.tlx-empty-actions button').count()) === 2);
check('no fabricated events on an empty timeline', (await page.locator('.tlx-card').count()) === 0);
await shot('01-empty');

/* ---------- seed real records ---------- */
await page.evaluate(() => {
  const now = new Date();
  const day = (offset) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, 10, 0, 0);
    return d.toISOString();
  };
  const iso = (offset) => day(offset);
  const memory = (over) => ({
    id: `m_${Math.random().toString(36).slice(2, 9)}`,
    title: '',
    content: '',
    type: 'note',
    tags: [],
    isPinned: false,
    isFavorite: false,
    isImportant: false,
    isDemo: false,
    createdAt: iso(-3),
    updatedAt: iso(-3),
    ...over,
  });
  const memories = [
    memory({
      title: 'Laptop warranty',
      content: 'Three-year extended warranty from Croma. Keep the invoice with the box.',
      type: 'note',
      category: 'purchases',
      tags: ['electronics', 'warranty'],
      memoryDate: day(-2),
      importantDate: day(200),
      importantDateLabel: 'Warranty expires',
      isImportant: true,
    }),
    memory({
      title: 'Extended warranty card',
      content: 'Warranty card scanned at the counter.',
      type: 'photo',
      category: 'purchases',
      tags: ['warranty'],
      memoryDate: day(-2),
    }),
    memory({
      title: 'Goa trip booking',
      content: 'Flight + hotel confirmation for the December break.',
      type: 'link',
      category: 'travel',
      tags: ['travel', 'goa'],
      url: 'https://example.com/booking/goa',
      memoryDate: day(20),
    }),
    memory({
      title: 'Dentist appointment',
      content: 'Cleaning and check-up at Smile Care.',
      type: 'event',
      category: 'dates',
      tags: ['health'],
      importantDate: day(3),
      importantDateLabel: 'Dentist appointment',
    }),
    memory({
      title: 'Q4 report',
      content: 'Draft circulated to the team.',
      type: 'note',
      category: 'work',
      tags: ['office'],
      memoryDate: day(-40),
    }),
    memory({
      title: 'Passport scan',
      content: 'Front and back pages.',
      type: 'note',
      category: 'documents',
      documentName: 'passport.pdf',
      memoryDate: day(-400),
    }),
    memory({
      title: 'Gym membership renewal',
      content: 'Renewal quote came in the post; the old rate holds until the end of the month.',
      type: 'note',
      category: 'health',
      tags: ['gym'],
      memoryDate: day(-9),
    }),
    memory({
      title: 'Coffee with Riya',
      content: 'Caught up at the new cafe on Ferozepur Road.',
      type: 'note',
      category: 'people',
      tags: ['friends'],
      memoryDate: day(-1),
    }),
    memory({
      title: 'Idea scribbled at the airport',
      content: 'No date written on this one.',
      type: 'note',
      category: 'notes',
      tags: ['ideas'],
      createdAt: iso(-6),
      updatedAt: iso(-6),
    }),
  ];
  const reminders = [
    {
      id: 'r_water',
      title: 'Pay water bill',
      description: 'Municipal bill for November.',
      dueAt: day(-3),
      frequency: 'once',
      status: 'active',
      isDemo: false,
      createdAt: iso(-10),
    },
    {
      id: 'r_insurance',
      title: 'Renew insurance',
      description: 'Two-wheeler policy renewal.',
      dueAt: day(10),
      frequency: 'yearly',
      status: 'active',
      isDemo: false,
      createdAt: iso(-5),
    },
    {
      id: 'r_timesheet',
      title: 'Submit timesheet',
      dueAt: day(-5),
      frequency: 'weekly',
      status: 'completed',
      completedAt: day(-5),
      isDemo: false,
      createdAt: iso(-12),
    },
  ];
  localStorage.setItem('lmru.qa.memories', JSON.stringify(memories));
  localStorage.setItem('lmru.qa.reminders', JSON.stringify(reminders));
});
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(700);
await nav('Timeline');

/* ---------- derived timeline ---------- */
const totalCards = await page.locator('.tlx-card').count();
const upCount = await page.locator('.tlx-up-card').count();
const stored = await store();
check('timeline derives one event per stored record',
  totalCards + upCount === stored.memories.length + stored.reminders.length,
  `${totalCards} feed + ${upCount} upcoming = ${stored.memories.length} memories + ${stored.reminders.length} reminders`);
check('search becomes available once records exist',
  (await page.getByRole('button', { name: 'Search timeline' }).count()) === 1);
const labels = (await page.locator('.tlx-group-head h3').allInnerTexts()).map((l) => l.trim());
check('smart groups are used', labels.length >= 4, labels.join(' | '));
/**
 * "Earlier this month" only exists when the month has days after the 1st and
 * before this week's Monday. The fixture is dated nine days back, so the group is
 * required exactly when that date lands in that window — never faked.
 */
const earlyMonthExpected = (() => {
  const now = new Date();
  const nineBack = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 9, 10);
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const weekday = (now.getDay() + 6) % 7; // Monday = 0
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - weekday);
  return nineBack >= monthStart && nineBack < weekStart;
})();
check('groups include earlier-this-month and previous-months',
  (!earlyMonthExpected || labels.some((l) => /Earlier this month/i.test(l))) &&
    labels.some((l) => /Previous months/i.test(l)),
  `${labels.join(' | ')}${earlyMonthExpected ? '' : ' (no earlier-this-month day in this calendar week)'}`);
check('groups include previous years', labels.some((l) => /Previous years/i.test(l)));
check('unknown-date section is labelled, not invented',
  labels.some((l) => /^date unknown$/i.test(l)) &&
  (await page.locator('.tlx-card .tlx-date.unknown', { hasText: 'No event date' }).count()) >= 1);
check('unknown-date record keeps its added date visible',
  (await page.locator('.tlx-group[data-group="unknown"] .tlx-added').count()) >= 1,
  await page.locator('.tlx-group[data-group="unknown"] .tlx-added').first().innerText());
check('date separators show record counts',
  (await page.locator('.tlx-day-count').count()) >= 3 &&
  /\d+ records?/.test(await page.locator('.tlx-day-count').first().innerText()));
await shot('02-month-overview', true);

/* ---------- upcoming separation ---------- */
const upcoming = page.locator('.tlx-upcoming');
check('upcoming section is clearly separated', (await upcoming.count()) === 1);
const upTitles = await upcoming.locator('.tlx-up-title').allInnerTexts();
check('upcoming holds only future records',
  upTitles.includes('Goa trip booking') && upTitles.includes('Dentist appointment') && upTitles.includes('Renew insurance'),
  upTitles.join(' | '));
check('past records never appear as upcoming',
  !upTitles.some((t) => /Pay water bill|Submit timesheet|Q4 report|Passport scan/i.test(t)));
const feedTitles = await cardTitles();
check('upcoming records are not duplicated in the past feed',
  !feedTitles.includes('Goa trip booking') && !feedTitles.includes('Renew insurance'));
check('overdue reminder is flagged, not upcoming',
  (await page.locator('.tlx-flag.overdue').count()) >= 1);
check('completed reminder is flagged completed',
  (await page.locator('.tlx-flag.done').count()) >= 1);
await page.locator('.tlx-up-card').first().scrollIntoViewIfNeeded();
await shot('03-upcoming');

/* ---------- calendar ---------- */
const cal = page.locator('.tlx-cal');
check('calendar renders a day grid', (await cal.locator('.tlx-cal-day').count()) >= 28,
  `${await cal.locator('.tlx-cal-day').count()} days`);
check('calendar marks dates that hold records', (await cal.locator('.tlx-cal-day.has').count()) >= 2);
check('calendar shows a record count badge', (await cal.locator('.tlx-cal-badge').count()) >= 2);
const monthTitle = await page.locator('.tlx-cal-title strong').innerText();
await page.getByRole('button', { name: 'Next month' }).click();
await page.waitForTimeout(300);
check('calendar navigates to the next month',
  (await page.locator('.tlx-cal-title strong').innerText()) !== monthTitle);
await page.getByRole('button', { name: 'Previous month' }).click();
await page.waitForTimeout(300);
check('calendar navigates back',
  (await page.locator('.tlx-cal-title strong').innerText()) === monthTitle);
await shot('04-calendar');

/* select a date that has records → filtered feed */
await cal.locator('.tlx-cal-day.has').first().click();
await page.waitForTimeout(400);
check('selecting a calendar date filters the feed',
  (await page.locator('.tlx-active-date').count()) === 1,
  await page.locator('.tlx-active-date').innerText());
const filteredTitles = await cardTitles();
check('date filter keeps only that day\'s records', filteredTitles.length >= 1 && filteredTitles.length <= 2,
  filteredTitles.join(' | '));
await shot('05-date-filter');
await page.locator('.tlx-clear-date').click();
await page.waitForTimeout(350);
check('clearing the date filter restores the timeline',
  (await page.locator('.tlx-active-date').count()) === 0 && (await page.locator('.tlx-card').count()) === totalCards);

await page.getByRole('button', { name: 'Jump to today' }).click();
await page.waitForTimeout(350);
check('jump to today selects the current month',
  (await page.locator('.tlx-cal-title strong').innerText()) ===
    new Date().toLocaleDateString(undefined, { month: 'long', year: 'numeric' }));

/* ---------- three views ---------- */
await page.locator('.tlx-seg-btn', { hasText: 'Day' }).click();
await page.waitForTimeout(400);
check('day view shows a date navigator', (await page.locator('.tlx-daynav').count()) === 1);
check('day view scopes the feed to one date',
  (await page.locator('.tlx-day').count()) <= 1 && (await page.locator('.tlx-card').count()) <= 3,
  `${await page.locator('.tlx-card').count()} cards`);
check('a day with no records says so instead of inventing events',
  (await page.locator('.tlx-none h3').count()) === 1 &&
  /Nothing saved on this day/.test(await page.locator('.tlx-none h3').innerText()));
await shot('06-day-view-empty');
await page.getByRole('button', { name: 'Previous day' }).click();
await page.waitForTimeout(400);
check('day navigation reaches yesterday\'s record',
  (await cardTitles()).includes('Coffee with Riya') && (await page.locator('.tlx-card').count()) === 1,
  (await cardTitles()).join(' | '));
await page.locator('.tlx-today-btn').click();
await page.waitForTimeout(300);
await shot('06b-day-view');
for (let i = 0; i < 3; i += 1) {
  await page.getByRole('button', { name: 'Next day' }).click();
  await page.waitForTimeout(220);
}
check('a future record appears on its own day instead of vanishing',
  (await cardTitles()).includes('Dentist appointment'), (await cardTitles()).join(' | '));
await page.locator('.tlx-today-btn').click();
await page.waitForTimeout(300);

await page.locator('.tlx-seg-btn', { hasText: 'Week' }).click();
await page.waitForTimeout(400);
check('week view shows a seven-day strip', (await page.locator('.tlx-week-day').count()) === 7);
check('week strip marks days with records', (await page.locator('.tlx-week-dot.has').count()) >= 1);
const weekCards = await page.locator('.tlx-card').count();
check('week view shows the week\'s records only', weekCards >= 1 && weekCards < totalCards,
  `${weekCards} of ${totalCards}`);
await page.getByRole('button', { name: 'Next week' }).click();
await page.waitForTimeout(350);
const nextWeekDays = await page.locator('.tlx-week-num').allInnerTexts();
await page.getByRole('button', { name: 'Previous week' }).click();
await page.waitForTimeout(350);
check('week navigation moves the date range',
  (await page.locator('.tlx-week-num').allInnerTexts()).join() !== nextWeekDays.join());
await shot('07-week-view');
await page.locator('.tlx-nav, .bottom-nav').first().waitFor();
await page.locator('.tlx-week-day').nth(2).click();
await page.waitForTimeout(350);
check('selecting a day in the week strip filters that day',
  (await page.locator('.tlx-active-date').count()) === 1);
await page.locator('.tlx-clear-date').click();
await page.waitForTimeout(300);

await page.locator('.tlx-seg-btn', { hasText: 'Month' }).click();
await page.waitForTimeout(400);
check('month view restores the calendar and full timeline',
  (await page.locator('.tlx-cal').count()) === 1 && (await page.locator('.tlx-card').count()) === totalCards);

/* ---------- category filters ---------- */
await page.locator('.chip-row .chip', { hasText: 'Travel' }).first().click();
await page.waitForTimeout(400);
const travelFeed = await page.locator('.tlx-card .tlx-type').allInnerTexts();
const travelUpcoming = await page.locator('.tlx-up-card .tlx-up-title').allInnerTexts();
check('travel filter shows only travel events',
  travelFeed.every((t) => /Travel/i.test(t)) &&
  travelUpcoming.length === 1 && travelUpcoming[0] === 'Goa trip booking',
  `${travelFeed.length} feed · ${travelUpcoming.join(',')}`);
await page.locator('.chip-row .chip', { hasText: 'Work' }).first().click();
await page.waitForTimeout(400);
check('work filter keeps only work events',
  (await page.locator('.tlx-card .tlx-type').allInnerTexts()).every((t) => /Work/i.test(t)) &&
  (await cardTitles()).includes('Q4 report'));
await page.locator('.chip-row .chip', { hasText: 'Purchases' }).first().click();
await page.waitForTimeout(400);
const purchaseTypes = await page.locator('.tlx-card .tlx-type').allInnerTexts();
check('purchases filter shows only purchase events',
  purchaseTypes.length >= 1 && purchaseTypes.every((t) => /Purchases/i.test(t)));
await page.locator('.chip-row .chip', { hasText: 'Important' }).first().click();
await page.waitForTimeout(400);
check('important filter keeps only starred records',
  (await cardTitles()).join(' | ').includes('Laptop warranty') &&
  !(await cardTitles()).join(' | ').includes('Coffee with Riya'));
await shot('08-important-filter');
await page.locator('.chip-row .chip', { hasText: 'All events' }).first().click();
await page.waitForTimeout(400);

/* ---------- range filter ---------- */
await page.locator('.chip-row .chip', { hasText: 'This week' }).first().click();
await page.waitForTimeout(400);
check('date-range preset narrows the timeline',
  (await page.locator('.tlx-card').count()) < totalCards,
  `${await page.locator('.tlx-card').count()} cards`);
await page.locator('.chip-row .chip', { hasText: 'Any time' }).first().click();
await page.waitForTimeout(400);

/* ---------- custom date range ---------- */
await page.locator('.chip-row .chip', { hasText: 'Custom' }).first().click();
await page.waitForTimeout(350);
const toDate = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
await page.fill('input[aria-label="From date"]', toDate(-3));
await page.fill('input[aria-label="To date"]', toDate(-1));
await page.waitForTimeout(450);
const rangeTitles = await cardTitles();
check('custom date range limits the feed to those days',
  rangeTitles.length >= 1 && !rangeTitles.includes('Q4 report') && !rangeTitles.includes('Passport scan'),
  rangeTitles.join(' | '));
await shot('08b-custom-range');
await page.locator('.chip-row .chip', { hasText: 'Any time' }).first().click();
await page.waitForTimeout(350);

/* ---------- search ---------- */
await page.getByRole('button', { name: 'Search timeline' }).click();
await page.waitForTimeout(300);
await page.fill('.tlx-search-input', 'warranty');
await page.waitForTimeout(450);
const searchTitles = await cardTitles();
check('search matches titles and tags',
  searchTitles.includes('Laptop warranty') && searchTitles.includes('Extended warranty card'), searchTitles.join(' | '));
check('search hides unrelated records', !searchTitles.includes('Q4 report'));
await shot('09-search');
await page.fill('.tlx-search-input', 'zzzz-nothing');
await page.waitForTimeout(400);
check('no-match state is honest', (await page.locator('.tlx-none').count()) === 1,
  await page.locator('.tlx-none h3').innerText());
await page.locator('.tlx-none').getByRole('button', { name: 'Clear filters' }).click();
await page.waitForTimeout(400);
check('clear filters restores every record', (await page.locator('.tlx-card').count()) === totalCards);

/* ---------- sort ---------- */
const firstNewest = (await cardTitles())[0];
await page.getByRole('button', { name: 'Sort oldest first' }).click();
await page.waitForTimeout(400);
const firstOldest = (await cardTitles())[0];
check('sort toggles chronological direction', firstNewest !== firstOldest, `${firstNewest} → ${firstOldest}`);
check('oldest-first starts with the oldest year', /Passport scan/i.test(firstOldest), firstOldest);
await shot('10-oldest-first');
await page.getByRole('button', { name: 'Sort newest first' }).click();
await page.waitForTimeout(400);

/* ---------- event details ---------- */
await page.locator('.tlx-card', { hasText: 'Laptop warranty' }).first().click();
await page.waitForTimeout(450);
const detailText = await page.locator('.tlx-detail').innerText();
check('event details show title, dates, category and source',
  /Laptop warranty/.test(detailText) &&
  /Event date/i.test(detailText) &&
  /Added/i.test(detailText) &&
  /Category/i.test(detailText) &&
  /Source/i.test(detailText),
  detailText.replace(/\n/g, ' · ').slice(0, 90));
check('event details show the real category label', /Purchases/.test(detailText));
const factRows = await page.locator('.tlx-facts > div').allInnerTexts();
const eventDateRow = factRows.find((r) => /Event date/i.test(r)) ?? '';
const addedRow = factRows.find((r) => /^Added/i.test(r)) ?? '';
check('event details list the event date and the added date as separate facts',
  /\w{3},? \d{1,2}/.test(eventDateRow) && /\w{3} \d{1,2}, \d{4}/.test(addedRow) && eventDateRow !== addedRow,
  `${eventDateRow.replace(/\n/g, ' ')} | ${addedRow.replace(/\n/g, ' ')}`);
const relatedText = await page.locator('.tlx-related').innerText();
check('related records come from a real stored field',
  /Related records/i.test(relatedText) && /(Same date|Shared tag “warranty”)/i.test(relatedText),
  relatedText.replace(/\n/g, ' · ').slice(0, 80));
await shot('11-event-details');

/* ---------- edit event date ---------- */
const oldDate = await page.evaluate(() =>
  JSON.parse(localStorage.getItem('lmru.qa.memories')).find((m) => m.title === 'Laptop warranty').memoryDate);
await page.locator('.tlx-detail').getByRole('button', { name: 'Edit date' }).click();
await page.waitForTimeout(300);
const newDate = (() => {
  const d = new Date();
  d.setDate(d.getDate() - 9);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
})();
await page.fill('.tlx-edit input[type="date"]', newDate);
await shot('12-edit-date');
await page.getByRole('button', { name: 'Save date' }).click();
await page.waitForTimeout(800);
const savedDate = await page.evaluate(() =>
  JSON.parse(localStorage.getItem('lmru.qa.memories')).find((m) => m.title === 'Laptop warranty').memoryDate);
check('editing the event date persists to the record',
  savedDate !== oldDate && savedDate.startsWith(newDate), `${oldDate?.slice(0, 10)} → ${savedDate?.slice(0, 10)}`);
check('the timeline regroups after the date edit',
  (await page.locator('.tlx-card', { hasText: 'Laptop warranty' }).count()) >= 1);

/* ---------- open the original record ---------- */
await page.locator('.tlx-card', { hasText: 'Laptop warranty' }).first().click();
await page.waitForTimeout(400);
await page.locator('.tlx-detail').getByRole('button', { name: 'Open memory' }).click();
await page.waitForTimeout(600);
check('event details open the original memory', (await page.locator('.detail-content').count()) === 1);
check('the opened memory is the right one',
  /Laptop warranty/.test(await page.locator('.detail-title').innerText()));
await shot('13-original-memory');
await page.getByRole('button', { name: 'Back' }).first().click();
await page.waitForTimeout(500);
await nav('Timeline');

/* ---------- complete a reminder from the timeline ---------- */
await page.locator('.tlx-card', { hasText: 'Pay water bill' }).first().click();
await page.waitForTimeout(400);
await page.locator('.tlx-detail').getByRole('button', { name: 'Complete' }).click();
await page.waitForTimeout(800);
const waterStatus = await page.evaluate(() =>
  JSON.parse(localStorage.getItem('lmru.qa.reminders')).find((r) => r.id === 'r_water').status);
check('completing a reminder from the timeline updates the record', waterStatus === 'completed', waterStatus);
check('completed reminder now reads Completed in the feed',
  (await page.locator('.tlx-flag.done').count()) >= 2);

/* ---------- delete a record ---------- */
const before = (await store()).memories.length;
await page.locator('.tlx-card', { hasText: 'Passport scan' }).first().click();
await page.waitForTimeout(400);
await page.locator('.tlx-detail').getByRole('button', { name: 'Delete', exact: true }).click();
await page.waitForTimeout(300);
const confirmText = await page.locator('.tlx-confirm').innerText();
check('deletion asks for confirmation', /permanently/i.test(confirmText), confirmText.split('\n')[0]);
await shot('14-delete-confirm');
await page.getByRole('button', { name: 'Delete permanently' }).click();
await page.waitForTimeout(900);
const afterMemories = (await store()).memories;
check('deleting removes the original record', afterMemories.length === before - 1, `${before} → ${afterMemories.length}`);
check('deleted record disappears from the timeline',
  (await page.locator('.tlx-card', { hasText: 'Passport scan' }).count()) === 0);

/* ---------- add a dated memory through the UI ---------- */
await page.locator('.nav-fab-float').click();
await page.waitForTimeout(500);
await page.locator('.qc-more').click();
await page.waitForTimeout(500);
await page.locator('.choice', { hasText: 'Write a note' }).click();
await page.waitForTimeout(600);
await page.fill('#mem-title', 'Bought a new desk');
await page.fill('#mem-content', 'Walnut desk delivered and assembled.');
await page.selectOption('#mem-category', 'purchases');
await page.fill('#mem-tags', 'home, furniture');
const backDate = (() => {
  const d = new Date();
  d.setDate(d.getDate() - 4);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
})();
await page.fill('#mem-date', backDate);
await page.getByRole('button', { name: /Save memory/ }).click();
await page.waitForTimeout(1000);
const added = (await store()).memories.find((m) => m.title === 'Bought a new desk');
check('a dated memory is saved with its event date',
  Boolean(added) && added.memoryDate.startsWith(backDate), added?.memoryDate?.slice(0, 10) ?? 'missing');
await nav('Timeline');
check('the new memory appears on the timeline',
  (await page.locator('.tlx-card', { hasText: 'Bought a new desk' }).count()) === 1);

/* ---------- unknown date can be cleared, never fabricated ---------- */
await page.locator('.tlx-card', { hasText: 'Coffee with Riya' }).first().click();
await page.waitForTimeout(400);
await page.locator('.tlx-detail').getByRole('button', { name: 'Edit date' }).click();
await page.waitForTimeout(300);
await page.fill('.tlx-edit input[type="date"]', '');
await page.getByRole('button', { name: 'Save date' }).click();
await page.waitForTimeout(800);
const cleared = await page.evaluate(() =>
  JSON.parse(localStorage.getItem('lmru.qa.memories')).find((m) => m.title === 'Coffee with Riya'));
check('clearing an event date leaves it unknown instead of guessing',
  !cleared.memoryDate && Boolean(cleared.createdAt), JSON.stringify(cleared.memoryDate));
check('the cleared record moves to the Date unknown group',
  (await page.locator('.tlx-group[data-group="unknown"] .tlx-card', { hasText: 'Coffee with Riya' }).count()) === 1);

/* ---------- persistence across refresh ---------- */
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(900);
await nav('Timeline');
check('timeline survives a refresh', (await page.locator('.tlx-card').count()) >= 8,
  `${await page.locator('.tlx-card').count()} cards`);
check('edited and added records persist after refresh',
  (await page.locator('.tlx-card', { hasText: 'Bought a new desk' }).count()) === 1);
check('completed reminder stays completed after refresh',
  (await page.evaluate(() =>
    JSON.parse(localStorage.getItem('lmru.qa.reminders')).find((r) => r.id === 'r_water').status)) === 'completed');

/* ---------- responsive ---------- */
await page.locator('.screen-body').evaluate((el) => (el.scrollTop = 0));
await page.setViewportSize({ width: 360, height: 780 });
await page.waitForTimeout(500);
const overflow = await page.evaluate(() => ({
  doc: document.documentElement.scrollWidth <= window.innerWidth + 1,
  app: getComputedStyle(document.querySelector('.app')).overflow === 'hidden',
  card: [...document.querySelectorAll('.tlx-card')].every((c) => c.scrollWidth <= c.clientWidth + 1),
}));
check('no horizontal overflow at 360px', overflow.doc && overflow.app && overflow.card, JSON.stringify(overflow));
await shot('15-narrow');
await page.setViewportSize({ width: 430, height: 932 });
await page.waitForTimeout(400);
await shot('16-final-timeline', true);

/* ---------- honest footer ---------- */
const footer = await page.locator('.tl-foot').innerText();
check('footer states records are local and nothing is scanned',
  /stored on this device/i.test(footer) && /Nothing is imported/i.test(footer), footer);

check('no console errors', errors.length === 0, errors.slice(0, 2).join(' ; '));

await browser.close();

const passed = results.filter((r) => r.startsWith('PASS')).length;
const failed = results.filter((r) => r.startsWith('FAIL'));
console.log(results.join('\n'));
console.log(`\n${passed}/${results.length} checks passed`);
if (failed.length) {
  console.log('\nFAILURES:\n' + failed.join('\n'));
  process.exitCode = 1;
}
