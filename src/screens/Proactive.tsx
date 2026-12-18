/**
 * Proactive — the assistant's own screen.
 *
 * Four blocks, in the order the user needs them:
 *
 *   1. the daily briefing (Today / Remember / Recently), every row with a source;
 *   2. suggestions — commitments it noticed, each one still only a suggestion;
 *   3. what may need attention — alerts, with snooze / dismiss / mute;
 *   4. controls — what the assistant is allowed to do, and when.
 *
 * The screen is deliberately not a dashboard. It shows nothing it cannot quote,
 * and when there is nothing to show it says so in one line.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Bell, BellOff, Check, Clock, ExternalLink, MessageSquare, RefreshCw, Sparkles, X } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { Button, EmptyState, Sheet } from '../components/ui';
import {
  getSettings,
  loadContext,
  updateSettings,
  dismiss as dismissDetection,
  restore as restoreDetection,
  approve as approveDetection,
  alertsFor,
  snoozeAlert,
  dismissAlert,
  muteAlertKind,
  refresh as refreshProactive,
  scan as scanContext,
  subjects as proactiveSubjects,
  dossierFor,
  type CommitmentDetection,
  type DailyBriefing,
  type ProactiveAlert,
  type ProactiveSettings,
  type ProactiveContext,
} from '../services/proactive';
import { notificationText, shouldNotify } from '../services/proactive/alerts';
import {
  briefingAlarmState,
  deliverAlertNotifications,
  syncBriefingAlarm,
  type AlertDeliveryReport,
} from '../services/proactive/briefingAlarm';
import { services } from '../services';
import { isSchedulable } from '../services/proactive/detect';

const CLASS_LABEL: Record<string, string> = {
  'explicit-reminder': 'You asked to be reminded',
  'explicit-task': 'You said this needs doing',
  'inferred-commitment': 'Reads as a promise',
  'possible-commitment': 'Tentative',
  'general-intention': 'An intention, no date',
  'completed-commitment': 'Describes something done',
};

const KIND_LABEL: Record<string, string> = {
  task: 'Task',
  'follow-up': 'Follow-up',
  deadline: 'Deadline',
  appointment: 'Appointment',
  decision: 'Decision',
  renewal: 'Renewal',
  'waiting-on': 'Waiting on someone',
};

function dateWords(iso: string | null): string {
  if (!iso) return 'no date';
  const parsed = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(parsed.getTime())) return 'no date';
  return parsed.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

function dayWords(iso: string | null): string {
  if (!iso) return 'no date';
  const parsed = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(parsed.getTime())) return 'no date';
  const today = new Date();
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const days = Math.round((new Date(parsed.getFullYear(), parsed.getMonth(), parsed.getDate()).getTime() - start.getTime()) / 86_400_000);
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  return days > 0 ? `in ${days} days` : `${Math.abs(days)} days ago`;
}

export default function Proactive() {
  const { navigate, toast, openMemory, refresh, userName } = useApp() as unknown as {
    navigate: (route: string) => void;
    toast: (message: string, kind?: 'success' | 'info' | 'error') => void;
    openMemory: (id: string) => void;
    refresh: () => Promise<void> | void;
    userName?: string;
  };

  const [settings, setSettings] = useState<ProactiveSettings>(() => getSettings());
  const [context, setContext] = useState<ProactiveContext | null>(null);
  const [briefing, setBriefing] = useState<DailyBriefing | null>(null);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  const [openDetection, setOpenDetection] = useState<CommitmentDetection | null>(null);
  const [alarm, setAlarm] = useState(() => briefingAlarmState());
  const [dossier, setDossier] = useState<{ label: string; kind: 'person' | 'project'; body: ReturnType<typeof dossierFor> | null } | null>(null);
  const [delivery, setDelivery] = useState<AlertDeliveryReport | null>(null);

  const load = useCallback(async () => {
    const next = await loadContext(new Date());
    setContext(next);
    const { briefingFor } = await import('../services/proactive');
    setBriefing(briefingFor(next, userName));
    setSettings(getSettings());
    setLoaded(true);
  }, [userName]);

  useEffect(() => {
    void (async () => {
      await load();
      try {
        setAlarm((await syncBriefingAlarm()).state === 'scheduled'
          ? briefingAlarmState()
          : briefingAlarmState());
      } catch {
        /* The alarm state is reported, not fatal. */
      }
    })();
  }, [load]);

  const alerts: ProactiveAlert[] = useMemo(
    () => (context ? alertsFor(context) : []),
    [context],
  );

  const suggestions = useMemo(
    () => (context?.detections ?? []).filter((detection) => detection.status === 'suggested'),
    [context],
  );
  const approved = useMemo(
    () => (context?.detections ?? []).filter((detection) => detection.status === 'approved'),
    [context],
  );
  const dismissed = useMemo(
    () => (context?.detections ?? []).filter((detection) => detection.status === 'dismissed'),
    [context],
  );

  /* Notifications are delivered only while this screen is open, only when the
   * user switched them on, and only when the cooldown allows it. */
  useEffect(() => {
    if (!settings.notifications || !settings.alertsEnabled) return;
    let alive = true;
    void (async () => {
      try {
        const capability = await services.notifications.capability();
        const report = await deliverAlertNotifications(alerts, {
          settings,
          permission:
            capability.permission === 'granted'
              ? 'granted'
              : capability.permission === 'denied'
                ? 'denied'
                : 'unsupported',
          deliver: async (alert, detail) => {
            const text = notificationText(alert, detail);
            const result = await services.notifications.show(text);
            return result.shown;
          },
        });
        if (alive) setDelivery(report);
      } catch {
        /* A refused notification is never an error worth interrupting for. */
      }
    })();
    return () => {
      alive = false;
    };
    // Intentionally keyed on the alert set and the switches, not on every render.
  }, [alerts, settings]);

  const runScan = async () => {
    if (!context) return;
    setBusy(true);
    try {
      const outcome = scanContext(context);
      const { context: updated } = await refreshProactive();
      setContext(updated);
      const { briefingFor } = await import('../services/proactive');
      setBriefing(briefingFor(updated, userName));
      toast(
        outcome.ran
          ? `Scanned ${outcome.recordsScanned} record${outcome.recordsScanned === 1 ? '' : 's'}: ${outcome.added} new, ${outcome.updated} updated.`
          : outcome.reason,
        'info',
      );
    } catch (error) {
      toast(error instanceof Error ? error.message : 'The scan could not finish.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const approve = async (detection: CommitmentDetection) => {
    try {
      const result = await approveDetection(detection.id);
      if (!result.ok) {
        toast(result.reason, 'error');
        return;
      }
      await Promise.all([load(), refresh()]);
      toast(
        result.alreadyExisted
          ? 'That was already saved — nothing was duplicated.'
          : result.kind === 'reminder'
            ? `Reminder created for “${result.reminder.title}”.`
            : `Task created: “${result.task.title}”.`,
        'success',
      );
      setOpenDetection(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : 'That could not be saved.', 'error');
    }
  };

  const dismiss = async (detection: CommitmentDetection) => {
    dismissDetection(detection.id);
    await load();
    toast('Dismissed. It stays in the library, just out of the way.', 'info');
  };

  const toggle = (patch: Partial<ProactiveSettings>) => {
    setSettings(updateSettings(patch));
    void syncBriefingAlarm().then(() => setAlarm(briefingAlarmState())).catch(() => undefined);
  };

  return (
    <div className="screen proactive-screen">
      <header className="app-header">
        <button className="icon-btn" aria-label="Back" onClick={() => navigate('home')}>
          <ArrowLeft size={18} />
        </button>
        <h1 className="screen-title">Assistant</h1>
        <button className="icon-btn" aria-label="Assistant controls" onClick={() => setControlsOpen(true)}>
          <Sparkles size={18} />
        </button>
      </header>

      <div className="screen-body proactive-body">
        {/* ---------------- briefing ---------------- */}
        <section className="card proactive-briefing">
          <div className="proactive-head">
            <div>
              <p className="proactive-eyebrow">Daily briefing</p>
              <h2 className="proactive-title">{briefing?.headline ?? 'Building your briefing…'}</h2>
            </div>
            <Button variant="secondary" onClick={() => void runScan()} disabled={busy}>
              <RefreshCw size={14} /> {busy ? 'Scanning…' : 'Scan'}
            </Button>
          </div>

          {briefing && briefing.disabled && (
            <p className="proactive-note">{briefing.emptyReason}</p>
          )}

          {briefing && !briefing.disabled && briefing.isEmpty && (
            <div className="proactive-empty">
              <p>{briefing.emptyReason}</p>
            </div>
          )}

          {briefing?.sections.map((section) => (
            <div key={section.id} className="proactive-section">
              <div className="proactive-section-head">
                <h3>{section.title}</h3>
                <span className="proactive-count">{section.items.length}</span>
              </div>
              <p className="proactive-subtle">{section.subtitle}</p>
              {section.items.length === 0 ? (
                <p className="proactive-none">Nothing here.</p>
              ) : (
                <ul className="proactive-items">
                  {section.items.map((item) => (
                    <li key={item.id} className={`proactive-item ${item.priority === 'high' ? 'high' : ''}`}>
                      <button
                        className="proactive-item-main"
                        onClick={() => {
                          if (item.refs.memoryId) openMemory(item.refs.memoryId);
                          else if (item.refs.taskId) navigate('tasks');
                          else if (item.refs.reminderId) navigate('reminders');
                          else if (item.refs.documentId) navigate('documents');
                          else if (item.refs.eventId) navigate('calendar');
                        }}
                      >
                        <span className="proactive-item-title">
                          {item.timeLabel && <span className="proactive-time">{item.timeLabel}</span>}
                          {item.title}
                        </span>
                        <span className="proactive-item-detail">{item.detail}</span>
                        {item.evidence?.excerpt && (
                          <span className="proactive-quote">“{item.evidence.excerpt.slice(0, 120)}”</span>
                        )}
                      </button>
                      <span className={`proactive-tag ${item.status === 'suggested' ? 'suggested' : ''}`}>
                        {item.status === 'suggested'
                          ? 'suggested'
                          : item.status === 'extracted'
                            ? 'from document'
                            : item.status === 'noted'
                              ? 'noted'
                              : 'confirmed'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}

          {!loaded && <p className="proactive-subtle">Reading your saved records…</p>}
        </section>

        {/* ---------------- suggestions ---------------- */}
        <section className="card">
          <div className="proactive-section-head">
            <h3>Suggestions</h3>
            <span className="proactive-count">{suggestions.length}</span>
          </div>
          <p className="proactive-subtle">
            Things your notes say you took on. Nothing here is a task until you approve it.
          </p>

          {suggestions.length === 0 ? (
            <p className="proactive-none">
              {context && context.corpus.length === 0
                ? 'No records to read yet. Save a note and this fills itself in.'
                : 'Nothing waiting for approval.'}
            </p>
          ) : (
            <ul className="proactive-items">
              {suggestions.slice(0, 12).map((detection) => (
                <li key={detection.id} className="proactive-item" data-kind="suggestion">
                  <button className="proactive-item-main" onClick={() => setOpenDetection(detection)}>
                    <span className="proactive-item-title">{detection.title}</span>
                    <span className="proactive-item-detail">
                      {CLASS_LABEL[detection.className] ?? detection.className} ·{' '}
                      {detection.className === 'general-intention'
                        ? 'not a task'
                        : KIND_LABEL[detection.kind] ?? detection.kind}
                      {detection.person ? ` · ${detection.person}` : ''} · {dayWords(detection.when?.iso ?? null)}
                    </span>
                    <span className="proactive-quote">“{detection.excerpt.slice(0, 130)}”</span>
                    <span className="proactive-item-detail">
                      From {detection.source.label} · confidence {Math.round(detection.confidence * 100)}%
                      {detection.when?.needsConfirmation ? ' · date needs confirming' : ''}
                    </span>
                  </button>
                  <div className="proactive-actions">
                    {isSchedulable(detection.className) ? (
                      <button className="proactive-act approve" onClick={() => void approve(detection)}>
                        <Check size={13} /> Approve
                      </button>
                    ) : (
                      <span className="proactive-act muted-act">
                        Saved as a note only — nothing to schedule
                      </span>
                    )}
                    <button className="proactive-act" onClick={() => void dismiss(detection)}>
                      <X size={13} /> Dismiss
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* ---------------- alerts ---------------- */}
        <section className="card">
          <div className="proactive-section-head">
            <h3>Needs attention</h3>
            <span className="proactive-count">{alerts.length}</span>
          </div>
          <p className="proactive-subtle">Dated commitments, deadlines and document dates. Nothing claims you forgot anything.</p>

          {alerts.length === 0 ? (
            <p className="proactive-none">Nothing needs your attention right now.</p>
          ) : (
            <ul className="proactive-items">
              {alerts.slice(0, 10).map((alert) => (
                <li key={alert.key} className={`proactive-item ${alert.priority === 'high' ? 'high' : ''}`}>
                  <div className="proactive-item-main as-div">
                    <span className="proactive-item-title">{alert.title}</span>
                    <span className="proactive-item-detail">{alert.body}</span>
                    {alert.evidence?.excerpt && (
                      <span className="proactive-quote">“{alert.evidence.excerpt.slice(0, 120)}”</span>
                    )}
                  </div>
                  <div className="proactive-actions">
                    {alert.evidence?.memoryId && (
                      <button className="proactive-act" onClick={() => openMemory(alert.evidence?.memoryId as string)}>
                        <ExternalLink size={13} /> Source
                      </button>
                    )}
                    <button className="proactive-act" onClick={() => { snoozeAlert(alert.key, 3); void load(); }}>
                      <Clock size={13} /> Snooze 3d
                    </button>
                    <button className="proactive-act" onClick={() => { dismissAlert(alert.key); void load(); }}>
                      <X size={13} /> Dismiss
                    </button>
                    <button className="proactive-act" onClick={() => { muteAlertKind(alert.kind); void load(); }}>
                      <BellOff size={13} /> Mute this kind
                    </button>
                    <button className="proactive-act" onClick={() => { const notify = shouldNotify(alert); toast(notify.notify ? 'This would be sent now.' : `Not sent: ${notify.reason}.`, 'info'); }}>
                      <Bell size={13} /> Would it notify?
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* ---------------- people & projects ---------------- */}
        {context && proactiveSubjects().length > 0 && (
          <section className="card">
            <div className="proactive-section-head">
              <h3>People &amp; projects</h3>
              <span className="proactive-count">{proactiveSubjects().length}</span>
            </div>
            <p className="proactive-subtle">
              Assembled from what your notes say and nothing else. No feelings, no assumptions about who anyone is to
              you.
            </p>
            <div className="proactive-chips top-gap">
              {proactiveSubjects()
                .slice(0, 8)
                .map((subject) => (
                  <button
                    key={`${subject.type}:${subject.name}`}
                    className="proactive-chip"
                    onClick={() =>
                      setDossier({
                        label: subject.name,
                        kind: subject.type === 'person' ? 'person' : 'project',
                        body: dossierFor(context, subject.name, subject.type === 'person' ? 'person' : 'project'),
                      })
                    }
                  >
                    {subject.name}
                    {subject.outstanding > 0 ? ` · ${subject.outstanding} open` : ''}
                  </button>
                ))}
            </div>
          </section>
        )}

        {/* ---------------- approved + dismissed ---------------- */}
        {(approved.length > 0 || dismissed.length > 0) && (
          <section className="card">
            <div className="proactive-section-head">
              <h3>Your decisions</h3>
              <span className="proactive-count">{approved.length + dismissed.length}</span>
            </div>
            <ul className="proactive-items">
              {approved.map((detection) => (
                <li key={detection.id} className="proactive-item" data-kind="suggestion">
                  <div className="proactive-item-main as-div">
                    <span className="proactive-item-title">{detection.title}</span>
                    <span className="proactive-item-detail">
                      Approved{detection.linkedTaskId ? ' as a task' : detection.linkedReminderId ? ' as a reminder' : ''}
                    </span>
                  </div>
                </li>
              ))}
              {dismissed.map((detection) => (
                <li key={detection.id} className="proactive-item muted">
                  <div className="proactive-item-main as-div">
                    <span className="proactive-item-title">{detection.title}</span>
                    <span className="proactive-item-detail">Dismissed — never rescheduled automatically</span>
                  </div>
                  <div className="proactive-actions">
                    <button
                      className="proactive-act"
                      onClick={() => { restoreDetection(detection.id); void load(); toast('Restored to suggestions.', 'info'); }}
                    >
                      Undo
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* ---------------- settings summary ---------------- */}
        <section className="card proactive-settings">
          <div className="proactive-section-head">
            <h3>Assistant controls</h3>
            <button className="proactive-link" onClick={() => setControlsOpen(true)}>
              Change
            </button>
          </div>
          <p className="proactive-subtle">
            {settings.enabled ? 'Proactive analysis is on.' : 'Proactive analysis is off — nothing is scanned.'}{' '}
            Briefing {settings.briefingEnabled ? `at ${settings.briefingTime}` : 'off'}. Notifications{' '}
            {settings.notifications ? 'on' : 'off'}. Lock-screen detail: {settings.notificationDetail}.
          </p>
          <p className="proactive-subtle">
            {settings.notifications
              ? alarm.state === 'scheduled'
                ? `The briefing alarm is armed for ${alarm.atIso ? new Date(alarm.atIso).toLocaleString() : 'its next time'}.`
                : `Briefing alarm: ${alarm.state}${alarm.error ? ` — ${alarm.error}` : ''}.`
              : 'Notifications are off, so nothing is scheduled to interrupt you.'}
          </p>
          {delivery && delivery.attempted > 0 && (
            <p className="proactive-subtle">
              {delivery.delivered > 0
                ? `${delivery.delivered} notification${delivery.delivered === 1 ? '' : 's'} sent while the app is open.`
                : `Nothing was sent: ${delivery.suppressed[0]?.reason ?? 'the platform refused'}.`}
            </p>
          )}
          <p className="proactive-subtle">
            Everything here is computed on this device from records you already saved. Nothing is uploaded, and no
            provider is called. There is no background scan: while the app is closed the library stays encrypted and
            unread.
          </p>
        </section>
      </div>

      {/* ---------------- controls sheet ---------------- */}
      <Sheet open={controlsOpen} onClose={() => setControlsOpen(false)} title="Assistant controls">
        <div className="proactive-controls">
          <label className="proactive-row">
            <span>
              <strong>Proactive analysis</strong>
              <em>Read saved notes for commitments. Off means nothing is scanned.</em>
            </span>
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(event) => toggle({ enabled: event.target.checked })}
            />
          </label>
          <label className="proactive-row">
            <span>
              <strong>Daily briefing</strong>
              <em>Show Today / Remember / Recently on the home screen.</em>
            </span>
            <input
              type="checkbox"
              checked={settings.briefingEnabled}
              onChange={(event) => toggle({ briefingEnabled: event.target.checked })}
            />
          </label>
          <label className="proactive-row">
            <span>
              <strong>Briefing time</strong>
              <em>The time the reminder to read it would arrive.</em>
            </span>
            <input
              type="time"
              value={settings.briefingTime}
              onChange={(event) => toggle({ briefingTime: event.target.value })}
            />
          </label>
          <label className="proactive-row">
            <span>
              <strong>In-app alerts</strong>
              <em>Show things that may need attention.</em>
            </span>
            <input
              type="checkbox"
              checked={settings.alertsEnabled}
              onChange={(event) => toggle({ alertsEnabled: event.target.checked })}
            />
          </label>
          <label className="proactive-row">
            <span>
              <strong>Notifications</strong>
              <em>Needs the system permission. Off by default.</em>
            </span>
            <input
              type="checkbox"
              checked={settings.notifications}
              onChange={(event) => toggle({ notifications: event.target.checked })}
            />
          </label>
          <label className="proactive-row">
            <span>
              <strong>Lock-screen detail</strong>
              <em>“Private” shows only that something is waiting.</em>
            </span>
            <select
              value={settings.notificationDetail}
              onChange={(event) => toggle({ notificationDetail: event.target.value as 'private' | 'summary' })}
            >
              <option value="private">Private</option>
              <option value="summary">Show the title</option>
            </select>
          </label>

          <div className="proactive-row as-div">
            <span>
              <strong>Briefing sections</strong>
              <em>Which sections the briefing shows.</em>
            </span>
          </div>
          <div className="proactive-chips">
            {(['today', 'remember', 'recently'] as const).map((section) => {
              const on = settings.briefingSections.includes(section);
              return (
                <button
                  key={section}
                  className={`proactive-chip ${on ? 'on' : ''}`}
                  onClick={() =>
                    toggle({
                      briefingSections: on
                        ? settings.briefingSections.filter((entry) => entry !== section)
                        : [...settings.briefingSections, section],
                    })
                  }
                >
                  {section}
                </button>
              );
            })}
          </div>

          <div className="proactive-row as-div">
            <span>
              <strong>Muted alert kinds</strong>
              <em>Kinds you switched off with “Mute this kind”.</em>
            </span>
          </div>
          {settings.mutedAlertKinds.length === 0 ? (
            <p className="proactive-none">None muted.</p>
          ) : (
            <div className="proactive-chips">
              {settings.mutedAlertKinds.map((kind) => (
                <button
                  key={kind}
                  className="proactive-chip on"
                  onClick={() => toggle({ mutedAlertKinds: settings.mutedAlertKinds.filter((entry) => entry !== kind) })}
                >
                  {kind} ✕
                </button>
              ))}
            </div>
          )}

          <Button variant="secondary" onClick={() => navigate('settings')}>
            <MessageSquare size={14} /> All settings
          </Button>
        </div>
      </Sheet>

      {/* ---------------- one suggestion ---------------- */}
      <Sheet open={Boolean(openDetection)} onClose={() => setOpenDetection(null)} title="Suggestion">
        {openDetection && (
          <div className="proactive-detail">
            <p className="proactive-eyebrow">{CLASS_LABEL[openDetection.className] ?? openDetection.className}</p>
            <h3 className="proactive-title">{openDetection.title}</h3>
            <p className="proactive-quote big">“{openDetection.excerpt}”</p>
            <dl className="proactive-facts">
              <div>
                <dt>From</dt>
                <dd>{openDetection.source.label}</dd>
              </div>
              <div>
                <dt>Kind</dt>
                <dd>
                  {openDetection.className === 'explicit-reminder'
                    ? 'Reminder'
                    : KIND_LABEL[openDetection.kind] ?? openDetection.kind}
                </dd>
              </div>
              <div>
                <dt>Due</dt>
                <dd>
                  {openDetection.when?.phrase ? `“${openDetection.when.phrase}” → ` : ''}
                  {openDetection.when?.iso ? dateWords(openDetection.when.iso) : dayWords(null)}
                  {openDetection.when?.needsConfirmation ? ' (needs confirming)' : ''}
                </dd>
              </div>
              {openDetection.person && (
                <div>
                  <dt>Person</dt>
                  <dd>{openDetection.person}</dd>
                </div>
              )}
              {openDetection.project && (
                <div>
                  <dt>Project</dt>
                  <dd>{openDetection.project}</dd>
                </div>
              )}
              <div>
                <dt>Why</dt>
                <dd>{openDetection.reason}</dd>
              </div>
              <div>
                <dt>Confidence</dt>
                <dd>{Math.round(openDetection.confidence * 100)}% — a rule, not a guarantee</dd>
              </div>
            </dl>
            <div className="proactive-actions wide">
              {openDetection.source.memoryId && (
                <Button variant="secondary" onClick={() => openMemory(openDetection.source.memoryId as string)}>
                  <ExternalLink size={14} /> Open source
                </Button>
              )}
              {isSchedulable(openDetection.className) ? (
                <Button onClick={() => void approve(openDetection)}>
                  <Check size={14} /> Approve as {openDetection.className === 'explicit-reminder' ? 'reminder' : 'task'}
                </Button>
              ) : (
                <p className="proactive-none">
                  {openDetection.className === 'general-intention'
                    ? 'An intention without a date is never scheduled. Add a date to the note if it becomes real.'
                    : 'This describes work already done, so there is nothing to create.'}
                </p>
              )}
            </div>
            <p className="proactive-subtle">
              Approving saves a {openDetection.className === 'explicit-reminder' ? 'reminder' : 'task'} with this sentence attached as
              its evidence. The original note is never changed.
            </p>
          </div>
        )}
      </Sheet>

      <Sheet
        open={Boolean(dossier)}
        onClose={() => setDossier(null)}
        title={dossier ? `${dossier.label} — ${dossier.kind}` : ''}
      >
        {dossier?.body && (
          <div className="proactive-detail">
            <p className="proactive-subtle">{dossier.body.summary}</p>
            {(['followUps', 'pending', 'inProgress', 'planned', 'blocked', 'confirmed'] as const).map((group) => {
              const lines = dossier.body ? dossier.body[group] : [];
              if (!lines.length) return null;
              const title =
                group === 'followUps' ? 'Waiting on' : group === 'pending' ? 'Pending' :
                group === 'inProgress' ? 'In progress' : group === 'planned' ? 'Planned' :
                group === 'blocked' ? 'Blocked' : 'Confirmed done';
              return (
                <div key={group} className="proactive-section">
                  <div className="proactive-section-head">
                    <h3>{title}</h3>
                    <span className="proactive-count">{lines.length}</span>
                  </div>
                  <ul className="proactive-items">
                    {lines.map((line, index) => (
                      <li key={`${group}-${index}`} className="proactive-item">
                        <div className="proactive-item-main as-div">
                          <span className="proactive-item-title">{line.text}</span>
                          {line.evidence.excerpt && (
                            <span className="proactive-quote">“{line.evidence.excerpt}”</span>
                          )}
                          <span className="proactive-item-detail">From {line.evidence.label}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
            {dossier.body.isEmpty && <p className="proactive-none">Nothing in the library mentions this yet.</p>}
            {dossier.body.people.length > 0 && (
              <p className="proactive-subtle">Also named in these records: {dossier.body.people.join(', ')}.</p>
            )}
            {dossier.body.documents.length > 0 && (
              <p className="proactive-subtle">
                Documents: {dossier.body.documents.map((document) => document.title).join(', ')}.
              </p>
            )}
            <p className="proactive-subtle">
              Nothing here can be marked done from this screen: a later note that reads like completion is offered as a
              suggestion on the task itself.
            </p>
          </div>
        )}
      </Sheet>

      {loaded && context && context.corpus.length === 0 && suggestions.length === 0 && alerts.length === 0 && (
        <div className="proactive-float-empty">
          <EmptyState
            icon={<Sparkles size={22} />}
            title="Nothing to notice yet"
            body="Save a note like “I promised Rahul the proposal before Friday” and this screen will pick it up — as a suggestion, never as a task."
          />
        </div>
      )}
    </div>
  );
}
