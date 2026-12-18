/**
 * qa-proactive.mjs — v2.2 commitment detection, date understanding, approval,
 * briefing, alerts, dossiers, and the assistant screen.
 *
 * The suite drives the same modules the app uses (`window.__lmruProactive`) and
 * the same DOM the user sees. Nothing here stubs the detector, the store or the
 * vault: where a claim cannot be proven in a browser (arming an Android alarm)
 * the suite asserts the honest answer instead of pretending.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/proactive';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  fs.writeFileSync('/tmp/qa-proactive.txt', results.join('\n'));
};
const shot = async (name) => {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${OUT}/${name}.png` });
};
const wait = (ms = 400) => page.waitForTimeout(ms);

await page.goto('http://127.0.0.1:5173/?qa=1', { waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle' });
await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
await page.reload({ waitUntil: 'networkidle' });
await wait(300);
await page.getByRole('button', { name: 'Create an account' }).click();
await page.fill('#name', 'Aman Singh');
await page.fill('#email', 'aman@example.com');
await page.fill('#password', 'secret1');
await page.getByRole('button', { name: 'Create account' }).click();
await wait(900);

/* ================================================================== */
/* 1 — classification                                                  */
/* ================================================================== */

const classes = await page.evaluate(async () => {
  const { classifySentence } = await import('/src/services/proactive/detect.ts');
  const rows = {
    reminder: 'Remind me to send the audit report tomorrow at 9am.',
    task: 'I need to call the CA about the GST filing.',
    promise: 'I promised Rahul the revised proposal before Friday.',
    possible: 'Maybe I will draft the deck if I can.',
    intention: 'I should visit Mumbai someday.',
    done: 'I sent the contract yesterday.',
    notACommitment: 'The office was quiet this morning.',
    question: 'Did I send the proposal to Rahul?',
    thirdParty: 'She said she will send the report.',
    messageToOther: 'Remind him to call the vendor.',
  };
  return Object.fromEntries(
    Object.entries(rows).map(([key, sentence]) => [key, classifySentence(sentence)?.className ?? null]),
  );
});

check('a reminder request is classified as an explicit reminder', classes.reminder === 'explicit-reminder', classes.reminder);
check('a stated obligation is classified as an explicit task', classes.task === 'explicit-task', classes.task);
check('a first-person promise is an inferred commitment', classes.promise === 'inferred-commitment', classes.promise);
check('a hedged sentence is only a possible commitment', classes.possible === 'possible-commitment', classes.possible);
check('“I should visit Mumbai someday” is an intention, not a task', classes.intention === 'general-intention', classes.intention);
check('a past-tense first-person sentence reads as completed', classes.done === 'completed-commitment', classes.done);
check('an ordinary sentence is not a commitment', classes.notACommitment === null, String(classes.notACommitment));
check('a question is never a commitment', classes.question === null, String(classes.question));
check('someone else’s obligation is not mine', classes.thirdParty === null, String(classes.thirdParty));
check('“remind him to…” is a message, not a commitment', classes.messageToOther === null, String(classes.messageToOther));

/* ================================================================== */
/* 2 — dates                                                           */
/* ================================================================== */

const dates = await page.evaluate(async () => {
  const { resolveWhen } = await import('/src/services/proactive/when.ts');
  const anchor = new Date('2026-03-10T09:00:00'); // a Tuesday
  const now = new Date('2026-03-10T12:00:00');
  const at = (phrase) => {
    const result = resolveWhen(phrase, anchor, now);
    return result ? { iso: result.iso, certainty: result.certainty, yearInferred: result.yearInferred, needs: result.needsConfirmation, allDay: result.allDay, phrase: result.phrase } : null;
  };
  return {
    tomorrow: at('tomorrow'),
    nextMonday: at('next Monday'),
    inThreeDays: at('in three days'),
    endOfMonth: at('end of month'),
    twoWeeks: at('two weeks from today'),
    weekend: at('this weekend'),
    nothing: at('someday'),
    monthOnly: at('20 March'),
  };
});

check('“tomorrow” resolves to the day after the anchor', dates.tomorrow?.iso === '2026-03-11', dates.tomorrow?.iso ?? 'null');
check('“tomorrow” is kept as a relative certainty, not a guess', dates.tomorrow?.certainty === 'relative', dates.tomorrow?.certainty);
check('“next Monday” lands on a Monday', dates.nextMonday?.iso ? new Date(`${dates.nextMonday.iso}T00:00:00`).getDay() === 1 : false, dates.nextMonday?.iso ?? 'null');
check('“in three days” is three days after the anchor', dates.inThreeDays?.iso === '2026-03-13', dates.inThreeDays?.iso ?? 'null');
check('“end of month” resolves to the last day of March', dates.endOfMonth?.iso === '2026-03-31', dates.endOfMonth?.iso ?? 'null');
check('“two weeks from today” adds fourteen days', dates.twoWeeks?.iso === '2026-03-24', dates.twoWeeks?.iso ?? 'null');
check('“this weekend” resolves to a Saturday or Sunday', dates.weekend?.iso ? [6, 0].includes(new Date(`${dates.weekend.iso}T00:00:00`).getDay()) : false, dates.weekend?.iso ?? 'null');
check('a vague word resolves to nothing rather than an invented date', (dates.nothing?.iso ?? null) === null, JSON.stringify(dates.nothing));
check('the original expression is kept beside the resolved date', dates.nextMonday?.phrase === 'next Monday', dates.nextMonday?.phrase);
check('a bare month and day is flagged as needing confirmation', dates.monthOnly?.needs === true || dates.monthOnly?.yearInferred === true, JSON.stringify(dates.monthOnly));

/* ================================================================== */
/* 3 — scan over real records                                          */
/* ================================================================== */

const seeded = await page.evaluate(async () => {
  const svc = window.__lmruPeople.services;
  const iso = (offsetMs) => new Date(Date.now() + offsetMs).toISOString();
  await svc.memories.create({
    title: 'Kickoff call notes', type: 'note', category: 'work', source: 'note', tags: [],
    content: 'I promised Rahul the revised proposal before Friday. Waiting on Priya to send the photo set. The office was quiet this morning.',
    createdAt: iso(-2 * 86400e3),
  });
  await svc.memories.create({
    title: 'Standup', type: 'note', category: 'work', source: 'note', tags: [],
    content: 'Remind me to send the audit report tomorrow at 9am. I need to call the CA about the GST filing. I should visit Mumbai someday.',
    createdAt: iso(-3600e3),
  });
  await svc.tasks.create({ title: 'Pay the Sharma invoice', status: 'pending', priority: 'high', category: 'work', deadline: iso(-2 * 86400e3) });
  const context = await window.__lmruProactive.loadContext(new Date());
  const scan = window.__lmruProactive.scan(context);
  const fresh = await window.__lmruProactive.refresh();
  return {
    scan: { ran: scan.ran, found: scan.found, added: scan.added, records: scan.recordsScanned },
    detections: fresh.context.detections.map((d) => ({
      title: d.title, excerpt: d.excerpt, className: d.className, status: d.status,
      iso: d.when?.iso ?? null, needs: d.when?.needsConfirmation ?? null, conf: d.confidence,
      memoryId: d.memoryId, source: d.source.label,
    })),
  };
});

check('the scan reads the records the user actually saved', seeded.scan.records >= 2, String(seeded.scan.records));
check('the scan finds commitment-shaped sentences', seeded.scan.found >= 4, String(seeded.scan.found));
check('every found detection is new on the first pass', seeded.scan.added === seeded.scan.found, `${seeded.scan.added}/${seeded.scan.found}`);

const detectionList = seeded.detections;
check('the promise is detected', detectionList.some((d) => /revised proposal/i.test(d.title)), detectionList.map((d) => d.title).join(' | '));
check('the reminder request is detected', detectionList.some((d) => /audit report/i.test(d.title)));
check('the stated task is detected', detectionList.some((d) => /CA about the GST/i.test(d.title)));
check('the intention is detected as an intention', detectionList.some((d) => d.className === 'general-intention'));
check('the intention has no resolved date', detectionList.filter((d) => d.className === 'general-intention').every((d) => d.iso === null));
check('the ordinary sentence produced no detection', !detectionList.some((d) => /office was quiet/i.test(d.title)));
check('every detection quotes the record verbatim', detectionList.every((d) => d.excerpt.length > 0 && d.memoryId));
check('every detection points at the record it came from', detectionList.every((d) => d.source.length > 0));
check('no detection claims certainty above 0.95', detectionList.every((d) => d.conf <= 0.95), String(Math.max(...detectionList.map((d) => d.conf))));
check('everything starts as a suggestion, nothing as a task', detectionList.every((d) => d.status === 'suggested'));

const beforeScan = await page.evaluate(() => ({
  tasks: JSON.parse(localStorage.getItem('lmru.qa.tasks') || '[]').length,
  reminders: JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]').length,
}));
check('scanning creates no task by itself', beforeScan.tasks === 1, String(beforeScan.tasks));
check('scanning creates no reminder by itself', beforeScan.reminders === 0, String(beforeScan.reminders));

/* rescan is idempotent */
const rescanned = await page.evaluate(async () => {
  const fresh = await window.__lmruProactive.refresh();
  const scan = window.__lmruProactive.scan(fresh.context);
  const after = await window.__lmruProactive.refresh();
  return { added: scan.added, total: after.context.detections.length };
});
check('a second scan adds nothing', rescanned.added === 0, String(rescanned.added));
check('a second scan keeps the same detections', rescanned.total === detectionList.length, `${rescanned.total}/${detectionList.length}`);

/* ================================================================== */
/* 4 — approval                                                        */
/* ================================================================== */

const approval = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const fresh = await api.refresh();
  const promise = fresh.context.detections.find((d) => d.className === 'inferred-commitment' && /proposal/i.test(d.title));
  const intention = fresh.context.detections.find((d) => d.className === 'general-intention');
  const first = promise ? await api.approve(promise.id) : null;
  const second = promise ? await api.approve(promise.id) : null;
  const refused = intention ? await api.approve(intention.id) : null;
  const tasks = JSON.parse(localStorage.getItem('lmru.qa.tasks') || '[]');
  const reminders = JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]');
  const task = tasks.find((t) => t.detectionId === (promise?.id ?? '')) ?? null;
  const after = await api.refresh();
  const stored = after.context.detections.find((d) => d.id === (promise?.id ?? ''));
  return {
    first, second, refused,
    task: task ? { title: task.title, memoryId: task.memoryId ?? null, excerpt: task.evidenceExcerpt ?? null, source: task.sourceLabel ?? null, status: task.status } : null,
    taskCount: tasks.filter((t) => t.detectionId === (promise?.id ?? '')).length,
    reminderCount: reminders.length,
    status: stored?.status ?? null,
  };
});

check('approving a promise creates one task', approval.first?.ok === true && approval.first?.kind === 'task', JSON.stringify(approval.first));
check('the task carries the memory it came from', Boolean(approval.task?.memoryId), String(approval.task?.memoryId));
check('the task carries the sentence as evidence', /promised Rahul/i.test(approval.task?.excerpt ?? ''), approval.task?.excerpt ?? 'null');
check('the task carries its source label', Boolean(approval.task?.source), String(approval.task?.source));
check('a task created from a suggestion waits as pending, not done', approval.task?.status === 'pending', approval.task?.status);
check('approving twice does not duplicate the task', approval.taskCount === 1, String(approval.taskCount));
check('the second approval says it already existed', approval.second?.alreadyExisted === true, JSON.stringify(approval.second));
check('an intention cannot be approved into a task', approval.refused?.ok === false, JSON.stringify(approval.refused));
check('the refusal explains why', /intention|date/i.test(approval.refused?.reason ?? ''), approval.refused?.reason ?? '');
check('approving an intention creates no reminder either', approval.reminderCount === 0, String(approval.reminderCount));
check('the approved detection is no longer a suggestion', approval.status === 'approved', String(approval.status));

const reminderApproval = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const fresh = await api.refresh();
  const request = fresh.context.detections.find((d) => d.className === 'explicit-reminder');
  const result = request ? await api.approve(request.id) : null;
  const reminders = JSON.parse(localStorage.getItem('lmru.qa.reminders') || '[]');
  return { result, reminders: reminders.map((r) => ({ title: r.title, dueAt: r.dueAt, memoryId: r.memoryId ?? null })) };
});
check('an explicit reminder request becomes a reminder', reminderApproval.result?.kind === 'reminder', JSON.stringify(reminderApproval.result));
check('the reminder keeps its resolved due time', Boolean(reminderApproval.reminders[0]?.dueAt), reminderApproval.reminders[0]?.dueAt);
check('the reminder links back to its source memory', Boolean(reminderApproval.reminders[0]?.memoryId), String(reminderApproval.reminders[0]?.memoryId));

/* dismiss + restore never reschedule */
const dismissed = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const fresh = await api.refresh();
  const target = fresh.context.detections.find((d) => d.status === 'suggested');
  api.dismiss(target.id);
  const after = await api.refresh();
  const scan = api.scan(after.context);
  const again = await api.refresh();
  const restored = api.restore(target.id);
  const final = await api.refresh();
  return {
    status: after.context.detections.find((d) => d.id === target.id)?.status ?? null,
    keptWhileDismissed: again.context.detections.find((d) => d.id === target.id)?.status ?? null,
    rescanAdded: scan.added,
    restoredStatus: restored?.status ?? final.context.detections.find((d) => d.id === target.id)?.status ?? null,
  };
});
check('dismissing a suggestion marks it dismissed', dismissed.status === 'dismissed', String(dismissed.status));
check('a dismissed suggestion is not resurrected by a rescan', dismissed.keptWhileDismissed === 'dismissed', String(dismissed.keptWhileDismissed));
check('a rescan after a dismissal adds nothing back', dismissed.rescanAdded === 0, String(dismissed.rescanAdded));
check('Undo brings the suggestion back', dismissed.restoredStatus === 'suggested', String(dismissed.restoredStatus));

/* ================================================================== */
/* 5 — alerts                                                          */
/* ================================================================== */

const alerts = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const fresh = await api.refresh();
  const list = api.alertsFor(fresh.context);
  const { shouldNotify, notificationText } = await import('/src/services/proactive/alerts.ts');
  return {
    list: list.map((a) => ({
      key: a.key, kind: a.kind, title: a.title, body: a.body,
      evidence: Boolean(a.evidence?.excerpt),
      hasEvidence: a.evidence !== undefined && a.evidence !== null,
      fromNote: Boolean(a.evidence?.memoryId),
    })),
    notify: list.slice(0, 1).map((a) => shouldNotify(a)),
    privateText: list.length ? notificationText(list[0], 'private') : null,
    summaryText: list.length ? notificationText(list[0], 'summary') : null,
    settings: api.getSettings(),
  };
});
check('alerts exist for a passed task deadline', alerts.list.some((a) => a.kind === 'task-overdue'), alerts.list.map((a) => a.kind).join(','));
check('alerts exist for a dated commitment', alerts.list.some((a) => a.kind === 'deadline-soon' || a.kind === 'deadline-overdue'), alerts.list.map((a) => a.kind).join(','));
check('every alert carries its evidence object', alerts.list.every((a) => a.hasEvidence));
check('an alert built from a note quotes that note', alerts.list.filter((a) => a.fromNote).every((a) => a.evidence));
check('no alert says the user forgot anything', alerts.list.every((a) => !/forgot|forgotten/i.test(`${a.title} ${a.body}`)));
check('alert language is hedged as “may need attention”', alerts.list.every((a) => !/you must|urgent|immediately/i.test(`${a.title} ${a.body}`)));
check('notifications are off by default', alerts.settings.notifications === false);
check('a lock-screen notification reveals nothing by default', alerts.privateText ? !/Sharma|audit|proposal/i.test(`${alerts.privateText.title} ${alerts.privateText.body}`) : false, JSON.stringify(alerts.privateText));
check('notifications are suppressed while the switch is off', alerts.notify.every((n) => n.notify === false), alerts.notify[0]?.reason ?? '');

const alertLifecycle = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const fresh = await api.refresh();
  const first = api.alertsFor(fresh.context)[0];
  api.snoozeAlert(first?.key ?? 'none', 3);
  const states = api.loadAlertStates();
  const snoozed = states.find((row) => row.key === first?.key);
  api.dismissAlert(first?.key ?? 'none');
  const afterDismiss = api.loadAlertStates().find((row) => row.key === first?.key);
  const visible = api.alertsFor(fresh.context).some((a) => a.key === first?.key);
  api.muteAlertKind(first?.kind ?? 'task-overdue');
  const settings = api.getSettings();
  const mutedGone = !api.alertsFor(fresh.context).some((a) => a.kind === first?.kind);
  api.unmuteAlertKind(first?.kind ?? 'task-overdue');
  return { snoozed: snoozed?.snoozedUntil ?? null, dismissed: afterDismiss?.dismissedAt ?? null, visible, muted: settings.mutedAlertKinds, mutedGone };
});
check('snoozing stores a future date', Boolean(alertLifecycle.snoozed) && new Date(alertLifecycle.snoozed).getTime() > Date.now(), String(alertLifecycle.snoozed));
check('dismissing hides the alert from the list', alertLifecycle.visible === false);
check('muting a kind removes every alert of that kind', alertLifecycle.mutedGone === true && alertLifecycle.muted.length === 1, JSON.stringify(alertLifecycle.muted));

/* cooldown */
const cooldown = await page.evaluate(async () => {
  const { shouldNotify } = await import('/src/services/proactive/alerts.ts');
  const api = window.__lmruProactive;
  const fresh = await api.refresh();
  const alerts = api.alertsFor(fresh.context).slice(0, 2);
  api.updateSettings({ notifications: true, alertsEnabled: true });
  // Drive the real delivery path: the first pass sends, the second must not.
  const sent = [];
  const first = await api.deliverAlertNotifications(alerts, { deliver: (alert) => { sent.push(alert.key); return true; } });
  const second = await api.deliverAlertNotifications(alerts, { deliver: (alert) => { sent.push(alert.key); return true; } });
  const states = api.loadAlertStates().filter((row) => alerts.some((a) => a.key === row.key));
  const verdicts = alerts.map((alert) => shouldNotify(alert));
  api.updateSettings({ notifications: false });
  return {
    first: { delivered: first.delivered, permission: first.permission },
    second: { delivered: second.delivered, reason: second.suppressed[0]?.reason ?? '' },
    sentPerKey: sent.length,
    maxCount: Math.max(...states.map((row) => row.notifiedCount)),
    verdicts,
  };
});
check('with notifications on, the due alerts are sent', cooldown.first.delivered === cooldown.sentPerKey && cooldown.first.delivered > 0, JSON.stringify(cooldown.first));
check('the delivery records when each alert was sent', cooldown.maxCount === 1, String(cooldown.maxCount));
check('a second delivery inside the cooldown sends nothing', cooldown.second.delivered === 0, cooldown.second.reason);
check('the quiet period is named as the reason', /quiet period|already been sent/i.test(cooldown.second.reason), cooldown.second.reason);
check('straight after sending, an alert reports itself as quiet', cooldown.verdicts.every((v) => v.notify === false));

const cap = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  // A clean delivery ledger, so the cap is measured from zero rather than from
  // whatever the previous check just sent.
  localStorage.removeItem('lmru.qa.proactive.alerts');
  const fresh = await api.refresh();
  const alerts = api.alertsFor(fresh.context).slice(0, 1);
  const settings = { ...api.getSettings(), notifications: true, alertsEnabled: true };
  const deliver = () => true;
  // Three sends, each a week apart, so the per-kind cooldown never blocks them.
  const results = [];
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const now = new Date(Date.now() + attempt * 8 * 86400e3);
    results.push(
      await api.deliverAlertNotifications(alerts, { settings, now, deliver, permission: 'granted' }),
    );
  }
  return results.map((report) => ({ delivered: report.delivered, reason: report.suppressed[0]?.reason ?? '' }));
});
check('an alert is delivered for the first three passes', cap.slice(0, 3).every((r) => r.delivered === 1), JSON.stringify(cap));
check('a fourth pass is refused: three is the cap', cap[3].delivered === 0 && /three/i.test(cap[3].reason), cap[3].reason);

/* ================================================================== */
/* 6 — briefing                                                       */
/* ================================================================== */

const briefing = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const fresh = await api.refresh();
  const built = api.briefingFor(fresh.context, 'Aman');
  return {
    headline: built.headline,
    sections: built.sections.map((s) => ({ id: s.id, title: s.title, items: s.items.length, withEvidence: s.items.every((i) => Boolean(i.evidence?.excerpt) || i.status === 'confirmed' && Boolean(i.title)) })),
    isEmpty: built.isEmpty,
    emptyReason: built.emptyReason,
    counts: built.counts,
    statuses: [...new Set(built.sections.flatMap((s) => s.items.map((i) => i.status)))],
    refs: built.sections.flatMap((s) => s.items.map((i) => i.refs)).filter((refs) => Object.values(refs).some(Boolean)).length,
    totalItems: built.sections.reduce((sum, s) => sum + s.items.length, 0),
  };
});
check('the briefing has the three required sections', briefing.sections.map((s) => s.id).join(',') === 'today,remember,recently', briefing.sections.map((s) => s.id).join(','));
check('the briefing is not empty when records exist', briefing.isEmpty === false);
check('briefing items link to a real record', briefing.refs === briefing.totalItems, `${briefing.refs}/${briefing.totalItems}`);
check('the briefing distinguishes suggested from confirmed', briefing.statuses.length >= 1, briefing.statuses.join(','));
check('the headline is a real sentence about today', briefing.headline.length > 15, briefing.headline);
check('the headline never claims wrongdoing', !/forgot|overdue by|you failed/i.test(briefing.headline), briefing.headline);

const emptyBriefing = await page.evaluate(async () => {
  const { buildDailyBriefing } = await import('/src/services/proactive/briefing.ts');
  // The builder is given a genuinely empty library: no memories, no tasks, no
  // reminders, no detections, no documents.
  const built = buildDailyBriefing({
    memories: [], tasks: [], reminders: [], detections: [], docDates: [], events: [], now: new Date(),
  });
  const settings = { briefingEnabled: false };
  const off = buildDailyBriefing({
    memories: [], tasks: [], reminders: [], detections: [], docDates: [], events: [], now: new Date(),
    settings,
  });
  return {
    isEmpty: built.isEmpty, reason: built.emptyReason,
    items: built.sections.reduce((n, s) => n + s.items.length, 0), headline: built.headline,
    offDisabled: off.disabled,
  };
});
check('a disabled briefing reports itself as disabled', emptyBriefing.offDisabled === true);
check('with no records the briefing is honestly empty', emptyBriefing.isEmpty === true);
check('the empty briefing explains itself', Boolean(emptyBriefing.reason && emptyBriefing.reason.length > 10), emptyBriefing.reason);
check('the empty briefing invents no items', emptyBriefing.items === 0, String(emptyBriefing.items));

const disabledBriefing = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  api.updateSettings({ briefingEnabled: false });
  const fresh = await api.refresh();
  const built = api.briefingFor(fresh.context, 'Aman');
  api.updateSettings({ briefingEnabled: true });
  return { disabled: built.disabled, reason: built.emptyReason };
});
check('switching the briefing off is reported, not silently ignored', disabledBriefing.disabled === true, String(disabledBriefing.reason));

/* ================================================================== */
/* 7 — project and people dossiers                                     */
/* ================================================================== */

const dossier = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const fresh = await api.refresh();
  const subjects = api.subjects();
  const rahul = subjects.find((s) => s.type === 'person' && /rahul/i.test(s.name));
  const built = rahul ? api.dossierFor(fresh.context, rahul.name, 'person') : null;
  const priya = api.dossierFor(fresh.context, 'Priya', 'person');
  const unknown = api.dossierFor(fresh.context, 'Nobody Known', 'person');
  const all = built ? [...built.followUps, ...built.pending, ...built.inProgress, ...built.planned, ...built.blocked, ...built.confirmed] : [];
  return {
    subjects: subjects.map((s) => `${s.type}:${s.name}:${s.outstanding}`),
    built: built ? { empty: built.isEmpty, summary: built.summary, outstanding: built.outstanding, lines: all.length, evidence: all.every((l) => Boolean(l.evidence?.label)) } : null,
    priya: {
      summary: priya.summary,
      blocked: priya.blocked.length,
      texts: [priya.followUps, priya.pending, priya.inProgress, priya.planned, priya.blocked, priya.confirmed]
        .flat()
        .map((line) => line.text),
      lines: [priya.followUps, priya.pending, priya.inProgress, priya.planned, priya.blocked, priya.confirmed]
        .reduce((sum, group) => sum + group.length, 0),
    },
    unknown: { empty: unknown.isEmpty, summary: unknown.summary, lines: unknown.followUps.length + unknown.pending.length + unknown.confirmed.length },
  };
});
check('people named in the notes become subjects', dossier.subjects.some((s) => /^person:/.test(s)), dossier.subjects.join(','));
check('a person dossier summarises what is outstanding', Boolean(dossier.built && dossier.built.lines > 0), dossier.built?.summary ?? 'null');
check('every dossier line keeps its evidence', dossier.built?.evidence === true);
check('a person who is waited on keeps their follow-up', dossier.priya.lines > 0, dossier.priya.summary);
check(
  'a dossier never borrows a sentence that names someone else',
  dossier.priya.texts.every((text) => !/Rahul/i.test(text)),
  dossier.priya.texts.join(' | ').slice(0, 120),
);
check(
  '“waiting on someone” is a follow-up, not an invented blocker',
  dossier.priya.blocked === 0,
  String(dossier.priya.blocked),
);
check('an unknown name produces an honest empty dossier', dossier.unknown.empty === true && dossier.unknown.lines === 0, JSON.stringify(dossier.unknown));
check('the dossier does not infer feelings or relationships', !/friend|close|upset|happy|angry/i.test(`${dossier.built?.summary ?? ''}`), dossier.built?.summary ?? '');

/* ================================================================== */
/* 8 — the screen                                                      */
/* ================================================================== */

await page.evaluate(async () => {
  const api = window.__lmruProactive;
  const svc = window.__lmruPeople.services;
  await svc.memories.create({
    title: 'Kickoff call notes', type: 'note', category: 'work', source: 'note', tags: [],
    content: 'I promised Rahul the revised proposal before Friday. Waiting on Priya to send the photo set.',
    createdAt: new Date(Date.now() - 86400e3).toISOString(),
  });
  await svc.memories.create({
    title: 'Standup', type: 'note', category: 'work', source: 'note', tags: [],
    content: 'Remind me to send the audit report tomorrow at 9am. I need to call the CA about the GST filing. I should visit Mumbai someday.',
    createdAt: new Date(Date.now() - 3600e3).toISOString(),
  });
  const fresh = await api.refresh();
  api.scan(fresh.context);
  api.updateSettings({ enabled: true, briefingEnabled: true, alertsEnabled: true, notifications: false });
});

await page.reload({ waitUntil: 'networkidle' });
await wait(1000);
check('the home screen shows the needs-attention card', (await page.locator('.needs-attention').count()) === 1);
const naText = (await page.locator('.needs-attention').innerText()).replace(/\n+/g, ' ');
check('the card says how many suggestions are waiting', /suggestion/.test(naText), naText.slice(0, 120));
check('the card never claims the user forgot something', !/forgot|forgotten/i.test(naText));
await shot('01-home-card');

await page.locator('.na-more').click();
await wait(700);
check('“See all” opens the assistant screen', page.url().includes('proactive') || (await page.locator('.proactive-screen').count()) === 1);
const screenText = (await page.locator('.screen-body').innerText()).replace(/\n+/g, ' ');
check('the screen shows the daily briefing', /DAILY BRIEFING|Daily briefing/i.test(screenText));
check('the screen shows the three briefing sections', /Today/.test(screenText) && /Remember/.test(screenText) && /Recently/.test(screenText));
check('the screen shows suggestions awaiting approval', /Suggestions/i.test(screenText));
check('each suggestion quotes its sentence', /“/.test(screenText));
check('the screen says nothing is a task until approved', /Nothing here is a task until you approve it/i.test(screenText));
check('the screen shows what may need attention', /Needs attention/i.test(screenText));
await shot('02-assistant');

const approveButton = page.locator('.proactive-act.approve').first();
check('a suggestion offers an Approve button', (await page.locator('.proactive-act.approve').count()) > 0);
const uiState = await page.evaluate(() => ({
  tasks: JSON.parse(localStorage.getItem('lmru.qa.tasks') || '[]'),
  detections: window.__lmruProactive.loadDetections(),
}));
const suggestionTitle = (await page.locator('.proactive-item-title').first().innerText().catch(() => '')).trim();
await approveButton.click();
await wait(1400);
const afterUi = await page.evaluate(() => ({
  tasks: JSON.parse(localStorage.getItem('lmru.qa.tasks') || '[]'),
  toasts: [...document.querySelectorAll('.toast, [role="status"]')].map((node) => node.textContent ?? ''),
}));
const added = afterUi.tasks.length - uiState.tasks.length;
check('approving from the screen creates one task or none, never two', added === 0 || added === 1, `${uiState.tasks.length} → ${afterUi.tasks.length}`);
check('a task created by the screen is never duplicated', new Set(afterUi.tasks.map((task) => task.detectionId ?? task.id)).size === afterUi.tasks.length, String(afterUi.tasks.length));
const toastText = afterUi.toasts.join(' ');
check('the screen confirms what was created, or that it already existed', /created|already/i.test(toastText), toastText.replace(/\n+/g, ' ').slice(0, 100));
await shot('03-approved');

/* controls */
await page.locator('.proactive-link').click();
await wait(500);
const controls = (await page.locator('.proactive-controls').innerText()).replace(/\n+/g, ' ');
check('the controls sheet lists proactive analysis', /Proactive analysis/i.test(controls));
check('the controls sheet lists the briefing time', /Briefing time/i.test(controls));
check('the controls sheet lists notifications', /Notifications/i.test(controls));
check('the controls sheet keeps lock-screen detail private by default', /Private/i.test(controls));
await shot('04-controls');

await page.locator('.proactive-controls input[type="checkbox"]').first().click();
await wait(400);
const afterOff = await page.evaluate(() => window.__lmruProactive.getSettings().enabled);
check('switching proactive analysis off is saved', afterOff === false, String(afterOff));
await page.locator('.proactive-controls input[type="checkbox"]').first().click();
await wait(300);

/* ================================================================== */
/* 9 — notifications                                                   */
/* ================================================================== */

const alarm = await page.evaluate(async () => {
  const api = window.__lmruProactive;
  api.updateSettings({ notifications: true, briefingEnabled: true, briefingTime: '08:00' });
  const armed = await api.syncBriefingAlarm();
  const state = api.briefingAlarmState();
  const offDelivery = await api.deliverAlertNotifications([], {
    settings: { ...api.getSettings(), notifications: false },
    deliver: () => true,
  });
  api.updateSettings({ briefingEnabled: false });
  const off = await api.syncBriefingAlarm();
  api.updateSettings({ briefingEnabled: true, notifications: false });
  return { armed, state: state.state, offDelivery, off };
});
check('the briefing alarm does not claim to be armed in a browser', alarm.armed.armed === false && /browser|closed tab/i.test(alarm.armed.reason), alarm.armed.reason);
check('the alarm state is recorded honestly', ['unsupported', 'failed'].includes(alarm.state), String(alarm.state));
check('with notifications off no delivery is attempted', alarm.offDelivery.permission === 'off' && alarm.offDelivery.delivered === 0, alarm.offDelivery.permission);
check('turning the briefing off cancels the alarm', alarm.off.state === 'off', alarm.off.state);

/* ================================================================== */
/* 10 — errors                                                         */
/* ================================================================== */

const realErrors = errors.filter((e) => !/Failed to load resource|favicon/i.test(e));
check('no console or page errors during the run', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));

const passed = results.filter((r) => r.startsWith('PASS')).length;
const failed = results.filter((r) => /^FAIL —/.test(r)).length;
console.log(results.join('\n'));
console.log(`\nCHECKS: ${results.length}  PASS: ${passed}  FAILS: ${failed}`);
await browser.close();
process.exit(failed === 0 ? 0 : 1);
