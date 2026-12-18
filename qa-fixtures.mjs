/**
 * qa-fixtures.mjs — the test corpus for suites that need a populated library.
 *
 * Before P29 those suites clicked "Explore with DEMO sample data", which meant a
 * test's only way to get a library was the app's own sample loader. P29 deleted
 * that loader, and the suites now write their own corpus into the *isolated QA
 * namespace* (`?qa=1` → `lmru.qa.*`), through the same storage keys the app reads.
 *
 * Three rules make this honest:
 *
 *   1. Nothing here is flagged `isDemo`. This is the sandbox user's library, and
 *      the app must treat it as real data — the moment it were flagged, the boot
 *      cleanup would (correctly) delete it and the suite would be testing nothing.
 *   2. It is written only after the page has loaded in QA mode; the helper checks
 *      `storagePrefix()` and refuses to run in production mode.
 *   3. The app is reloaded afterwards, so every assertion is made against records
 *      that came back through the app's own read path.
 *
 * The content is chosen to exercise the things the suites assert about: a warranty
 * with an expiry date, an electricity bill with payment details, travel bookings,
 * a saved link, a photo, a video, a starred record, records created today and
 * records created weeks ago, plus reminders, tasks and notifications.
 */

const DAY = 86_400_000;

const iso = (daysAgo, hoursAgo = 0) =>
  new Date(Date.now() - daysAgo * DAY - hoursAgo * 3_600_000).toISOString();

export const FIXTURE_MEMORIES = [
  {
    id: 'mem_fx_fridge', title: 'Refrigerator warranty', type: 'note', category: 'purchases',
    content: 'Two-year warranty on the refrigerator. Service centre number is on the card.',
    tags: ['warranty', 'appliance'], documentName: 'refrigerator-warranty.pdf',
    importantDate: new Date(Date.now() + 40 * DAY).toISOString(),
    importantDateLabel: 'Warranty expires', isImportant: true, isPinned: true,
    createdAt: iso(12, 3), updatedAt: iso(12, 3),
  },
  {
    id: 'mem_fx_laptop', title: 'Laptop purchase receipt', type: 'link', category: 'purchases',
    content: 'Invoice for the laptop, three-year extended warranty added at the counter.',
    tags: ['warranty', 'receipt'], url: 'https://example.com/receipts/laptop-2024',
    documentUrl: 'https://example.com/receipts/laptop-2024',
    createdAt: iso(9, 1), updatedAt: iso(9, 1),
  },
  {
    id: 'mem_fx_bill', title: 'Electricity bill — October', type: 'note', category: 'documents',
    content: 'Payment details for the October electricity bill: consumer number 4417, paid at the counter.',
    tags: ['bill', 'electricity'], documentName: 'electricity-bill-oct.pdf',
    importantDate: new Date(Date.now() + 3 * DAY).toISOString(),
    importantDateLabel: 'Bill due',
    createdAt: iso(6, 2), updatedAt: iso(6, 2),
  },
  {
    id: 'mem_fx_insurance', title: 'Health insurance renewal', type: 'note', category: 'dates',
    content: 'Premium is due next quarter. Policy documents are in the blue folder.',
    tags: ['insurance', 'health'],
    importantDate: new Date(Date.now() + 21 * DAY).toISOString(),
    importantDateLabel: 'Renewal due',
    createdAt: iso(18, 4), updatedAt: iso(18, 4),
  },
  {
    id: 'mem_fx_train', title: 'Train ticket PNR', type: 'note', category: 'travel',
    content: 'Booking reference for the train to Amritsar. Coach B4, seat 37.',
    tags: ['travel', 'train'], documentName: 'train-pnr.pdf',
    importantDate: new Date(Date.now() + 5 * DAY).toISOString(),
    importantDateLabel: 'Journey', isImportant: true,
    createdAt: iso(4, 6), updatedAt: iso(4, 6),
  },
  {
    id: 'mem_fx_goa', title: 'Goa trip booking', type: 'link', category: 'travel',
    content: 'Hotel booking confirmation for the Goa trip. Free cancellation until the 20th.',
    tags: ['travel', 'hotel'], url: 'https://example.com/bookings/6e-2043',
    createdAt: iso(15, 5), updatedAt: iso(15, 5),
  },
  {
    id: 'mem_fx_leak', title: 'Plumber visit — kitchen sink leak', type: 'voice', category: 'audio',
    content: 'Leaking pipe under the kitchen sink. Plumber said the washer needs replacing.',
    transcript: 'Leaking pipe under the kitchen sink; the plumber said the washer needs replacing.',
    tags: ['home', 'repair'], createdAt: iso(2, 2), updatedAt: iso(2, 2),
  },
  {
    id: 'mem_fx_boiler', title: 'Boiler service receipt', type: 'note', category: 'documents',
    content: 'Boiler receipt: the annual boiler service was paid in March and the boiler warranty is filed with the boiler paperwork.',
    tags: ['receipt', 'boiler'], documentName: 'boiler-service.pdf',
    createdAt: iso(30, 1), updatedAt: iso(30, 1),
  },
  {
    id: 'mem_fx_balcony', title: 'Balcony renovation clip', type: 'voice', category: 'videos',
    content: 'Walkthrough of the balcony before the tiling started.',
    tags: ['home', 'renovation'], fileName: 'balcony-clip.mp4', fileType: 'video/mp4',
    createdAt: iso(22, 3), updatedAt: iso(22, 3),
  },
  {
    id: 'mem_fx_plant', title: 'Screenshot: plant watering schedule', type: 'photo', category: 'photos',
    content: 'Screenshot of the watering schedule for the balcony plants.',
    tags: ['garden'], imageUrl: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
    createdAt: iso(11, 7), updatedAt: iso(11, 7),
  },
  {
    id: 'mem_fx_washer', title: 'Washing machine warranty extension', type: 'note', category: 'purchases',
    content: 'Extended the washing machine warranty by another year at the service centre.',
    tags: ['warranty', 'appliance'], createdAt: iso(0, 4), updatedAt: iso(0, 4),
  },
  {
    id: 'mem_fx_purifier', title: 'Water purifier warranty card', type: 'note', category: 'documents',
    content: 'Warranty card for the water purifier, filter change every six months.',
    tags: ['warranty'], documentName: 'purifier-warranty.pdf',
    createdAt: iso(0, 2), updatedAt: iso(0, 2),
  },
  {
    id: 'mem_fx_passport', title: 'Passport renewal', type: 'link', category: 'dates',
    content: 'Appointment booked for the passport renewal. Carry the old passport and photos.',
    tags: ['document', 'passport'], url: 'https://example.com/appointments/passport',
    importantDate: new Date(Date.now() + 12 * DAY).toISOString(),
    importantDateLabel: 'Appointment', isImportant: true,
    createdAt: iso(7, 3), updatedAt: iso(7, 3),
  },
  {
    id: 'mem_fx_school', title: 'School fee receipt', type: 'note', category: 'documents',
    content: 'Second-term school fee receipt, paid by transfer.',
    tags: ['receipt', 'school'], documentName: 'school-fee.pdf',
    createdAt: iso(25, 6), updatedAt: iso(25, 6),
  },
  {
    id: 'mem_fx_rc', title: 'Bike RC copy', type: 'note', category: 'documents',
    content: 'Scanned copy of the bike registration certificate for the insurance renewal.',
    tags: ['document', 'vehicle'], documentName: 'bike-rc.jpg',
    createdAt: iso(19, 2), updatedAt: iso(19, 2),
  },
  {
    id: 'mem_fx_wifi', title: 'Wifi bill payment', type: 'note', category: 'other',
    content: 'Paid the monthly broadband bill; the reference number is in the message thread.',
    tags: ['bill', 'internet'], createdAt: iso(3, 5), updatedAt: iso(3, 5),
  },
].map((row) => ({
  isPinned: false, isFavorite: false, isImportant: false, ...row,
  memoryDate: row.createdAt, isDemo: false,
}));

const tomorrow = new Date(Date.now() + DAY);
const at = (d, h) => {
  const copy = new Date(d);
  copy.setHours(h, 0, 0, 0);
  return copy.toISOString();
};

export const FIXTURE_REMINDERS = [
  {
    id: 'rem_fx_electricity', title: 'Pay electricity bill', category: 'bills', priority: 'high',
    frequency: 'once', status: 'pending', dueAt: at(tomorrow, 10),
    createdAt: iso(1), updatedAt: iso(1), isDemo: false,
  },
  {
    id: 'rem_fx_purifier', title: 'Change water purifier filter', category: 'personal', priority: 'medium',
    frequency: 'yearly', status: 'pending', dueAt: at(new Date(Date.now() + 9 * DAY), 11),
    createdAt: iso(2), updatedAt: iso(2), isDemo: false,
  },
];

export const FIXTURE_TASKS = [
  {
    id: 'tsk_fx_call', title: 'Call the plumber about the kitchen sink', priority: 'high',
    category: 'followups', status: 'pending', deadline: at(new Date(), 18),
    createdAt: iso(1), updatedAt: iso(1), isDemo: false,
  },
  {
    id: 'tsk_fx_insurance', title: 'Send insurance documents to the agent', priority: 'medium',
    category: 'followups', status: 'pending', deadline: at(tomorrow, 12),
    createdAt: iso(2), updatedAt: iso(2), isDemo: false,
  },
  {
    id: 'tsk_fx_done', title: 'Pay the broadband bill', priority: 'low',
    category: 'bills', status: 'completed', completedAt: iso(1),
    createdAt: iso(4), updatedAt: iso(1), isDemo: false,
  },
];

export const FIXTURE_NOTIFICATIONS = [
  {
    id: 'ntf_fx_bill', title: 'Electricity bill due tomorrow', type: 'reminder', read: false,
    body: '“Pay electricity bill” is due tomorrow at 10:00.', createdAt: iso(0, 3), isDemo: false,
  },
  {
    id: 'ntf_fx_warranty', title: 'Warranty expiring', type: 'system', read: true,
    body: 'The refrigerator warranty expires in 40 days.', createdAt: iso(1, 2), isDemo: false,
  },
];

/**
 * Write the corpus into the sandbox and reload, so the app reads it back itself.
 * Refuses to run outside `?qa=1` — a fixture must never reach a real library.
 */
export async function seedFixture(page, options = {}) {
  const mode = await page.evaluate(() => ({
    qa: Boolean(window.__lmruHygiene?.qaMode),
    prefix: window.__lmruHygiene?.storagePrefix?.() ?? null,
  }));
  if (!mode.qa || mode.prefix !== 'lmru.qa.') {
    throw new Error(`seedFixture refused: not in the QA namespace (${JSON.stringify(mode)})`);
  }

  await page.evaluate(
    ({ memories, reminders, tasks, notifications, withReminders, withTasks, withNotifications }) => {
      localStorage.setItem('lmru.qa.memories', JSON.stringify(memories));
      if (withReminders) localStorage.setItem('lmru.qa.reminders', JSON.stringify(reminders));
      if (withTasks) localStorage.setItem('lmru.qa.tasks', JSON.stringify(tasks));
      if (withNotifications) localStorage.setItem('lmru.qa.notifications', JSON.stringify(notifications));
    },
    {
      memories: options.includePhoto === false
        ? FIXTURE_MEMORIES.filter((row) => !row.imageUrl)
        : FIXTURE_MEMORIES,
      reminders: FIXTURE_REMINDERS,
      tasks: FIXTURE_TASKS,
      notifications: FIXTURE_NOTIFICATIONS,
      withReminders: options.reminders !== false,
      withTasks: options.tasks !== false,
      withNotifications: options.notifications !== false,
    },
  );

  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(900);
  return {
    memories: options.includePhoto === false
      ? FIXTURE_MEMORIES.filter((row) => !row.imageUrl).length
      : FIXTURE_MEMORIES.length,
    reminders: options.reminders === false ? 0 : FIXTURE_REMINDERS.length,
    tasks: options.tasks === false ? 0 : FIXTURE_TASKS.length,
  };
}

export const FIXTURE_COUNTS = {
  memories: FIXTURE_MEMORIES.length,
  reminders: FIXTURE_REMINDERS.length,
  tasks: FIXTURE_TASKS.length,
  notifications: FIXTURE_NOTIFICATIONS.length,
};
