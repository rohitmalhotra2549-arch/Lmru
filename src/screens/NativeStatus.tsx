/**
 * Native capabilities (v1.4) — the honesty screen.
 *
 * Every row on this screen is computed at runtime from `collectNativeStatus()`:
 * a row that says "implemented" was answered by the Kotlin plugin on this
 * device, and a row that says "not tested on a device" is a bridge that compiles
 * and is wired but that nobody has run on hardware yet. There is no hard-coded
 * feature list here to drift out of date.
 *
 * The screen also states, in plain words, what the app deliberately does not do
 * (no all-files access, no continuous background tracking, no browser secrets)
 * because those refusals are product decisions the user should be able to read.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CircleSlash,
  Loader2,
  MinusCircle,
  RefreshCw,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { Header } from '../components/chrome';
import { Button } from '../components/ui';
import {
  collectNativeStatus,
  resetNativeBridgeCache,
  installSpeechEventBridge,
  speechEventsInstalled,
  type NativeDiagnostics,
} from '../services/native';
import type { CapabilityRow } from '../services/native/types';
import { audioDecodeBridge, transcriptionBridge } from '../services/native/transcription';
import { permissionBridge } from '../services/native/permissions';
import { audioCaptureBridge } from '../services/native/audio';
import { isAndroidShell } from '../services/native/bridge';
import { services } from '../services';

/**
 * The five truthful audio labels. Never "works" because an interface exists —
 * a row says "available and tested" only when this build actually ran the path.
 */
type AudioBadge = 'tested' | 'untested' | 'permission' | 'no-model' | 'unsupported' | 'failed';

const AUDIO_BADGE: Record<AudioBadge, { label(kind: 'native' | 'browser'): string; cls: string }> = {
  tested: { label: () => 'Available and tested', cls: 'badge-success' },
  untested: { label: () => 'Implemented, not device-tested', cls: 'badge-warning' },
  permission: { label: () => 'Permission required', cls: 'badge-warning' },
  'no-model': { label: () => 'Model unavailable', cls: 'badge-muted' },
  unsupported: { label: () => 'Unsupported here', cls: 'badge-muted' },
  failed: { label: () => 'Failed', cls: 'badge-muted' },
};

interface AudioRow {
  id: string;
  name: string;
  badge: AudioBadge;
  label?: string;
  detail: string;
  evidence: string;
}

const STATUS_META: Record<
  CapabilityRow['status'],
  { label: string; cls: string; icon: React.ReactNode }
> = {
  'implemented-tested': {
    label: 'Works, tested',
    cls: 'badge-success',
    icon: <CheckCircle2 size={12} />,
  },
  'implemented-untested': {
    label: 'Implemented — not device-tested',
    cls: 'badge-warning',
    icon: <AlertTriangle size={12} />,
  },
  'interface-only': {
    label: 'Interface only',
    cls: 'badge-muted',
    icon: <MinusCircle size={12} />,
  },
  'not-implemented': {
    label: 'Not implemented',
    cls: 'badge-muted',
    icon: <CircleSlash size={12} />,
  },
  unsupported: { label: 'Not possible here', cls: 'badge-muted', icon: <CircleSlash size={12} /> },
};

const PROBE_LABELS: Record<keyof NativeDiagnostics['probes'], string> = {
  device: 'Device',
  notifications: 'Notifications',
  background: 'Scheduled reminders',
  audio: 'Microphone',
  speech: 'Speech',
  secureStorage: 'Secure storage',
  permissionSample: 'Permission sample',
};

export default function NativeStatus() {
  const { goBack } = useApp();
  const [status, setStatus] = useState<NativeDiagnostics | null>(null);
  const [busy, setBusy] = useState(true);
  const [eventsWired, setEventsWired] = useState(speechEventsInstalled());
  const [audioRows, setAudioRows] = useState<AudioRow[] | null>(null);
  /** v1.9: contacts, calendar, reminders and background jobs, checked for real. */
  const [v19Rows, setV19Rows] = useState<AudioRow[] | null>(null);

  /**
   * Every audio row is derived from an answer, never from the existence of a
   * TypeScript helper: permission from the OS, decode from the media stack, the
   * engine from the transcription bridge, storage from IndexedDB itself.
   */
  const loadAudio = useCallback(async () => {
    const rows: AudioRow[] = [];
    const native = isAndroidShell();

    const permission = await permissionBridge.check(['RECORD_AUDIO']).catch(() => null);
    const mic = permission?.ok ? permission.data[0] : null;
    rows.push({
      id: 'mic-permission',
      name: 'Microphone permission',
      badge: !native ? 'unsupported' : !mic ? 'failed' : mic.state === 'granted' ? 'untested' : 'permission',
      label: !native
        ? 'Unsupported here'
        : !mic
          ? 'Failed'
          : mic.state === 'granted'
            ? 'Granted — asked only when you press record'
            : mic.permanentlyDenied
              ? 'Blocked in Android settings'
              : 'Permission required',
      detail: !native
        ? 'A browser asks for the microphone itself, through MediaRecorder.'
        : mic
          ? `Android reports ${mic.state}. The app never asks for the microphone on launch, and never records without a visible panel.`
          : 'The permission bridge did not answer, so the app cannot say what Android thinks.',
      evidence: !native ? 'No native permission layer in a browser.' : 'permissionBridge.check([RECORD_AUDIO])',
    });

    const capture = await audioCaptureBridge.capability().catch(() => null);
    rows.push({
      id: 'recording',
      name: 'Recording',
      badge: !capture?.ok ? 'failed' : capture.data.canRecord ? 'untested' : 'unsupported',
      label: !capture?.ok ? 'Failed' : capture.data.canRecord ? 'Implemented, not device-tested' : 'Unsupported here',
      detail: capture?.ok
        ? `Recorded as ${capture.data.format}. Pause, resume, stop and discard are wired; nothing is uploaded.`
        : (capture?.error.message ?? 'The recorder bridge did not answer.'),
      evidence: 'audioCaptureBridge.capability()',
    });

    const decode = await audioDecodeBridge.capability().catch(() => null);
    rows.push({
      id: 'decoder',
      name: 'Audio decoding (imported files)',
      badge: !decode?.ok ? 'failed' : decode.data.available ? 'untested' : 'unsupported',
      label: !decode?.ok ? 'Failed' : decode.data.available ? 'Implemented, not device-tested' : 'Unsupported here',
      detail: decode?.ok
        ? decode.data.available
          ? `MediaExtractor + MediaCodec to 16 kHz mono PCM. MIME types: ${decode.data.supportedMimeTypes.join(', ') || 'none reported'}.`
          : (decode.data.reason ?? 'No platform decoder is available.')
        : (decode?.error.message ?? 'The decode bridge did not answer.'),
      evidence: 'audioDecodeBridge.capability()',
    });

    const engine = await transcriptionBridge.capability().catch(() => null);
    const cap = engine?.ok ? engine.data : null;
    rows.push({
      id: 'speech-engine',
      name: 'Speech recognition engine',
      badge: !engine?.ok ? 'failed' : !cap?.available ? 'unsupported' : 'untested',
      label: !engine?.ok ? 'Failed' : !cap?.available ? 'Model unavailable' : 'Implemented, not device-tested',
      detail: !engine?.ok
        ? (engine?.error.message ?? 'The transcription bridge did not answer.')
        : cap?.available
          ? `${cap.engine} runs on this device only (no network call at recognition time). SpeechRecognizer in Android is used only for short spoken commands and is never assumed to be offline.`
          : (cap?.reason ?? 'No offline engine is built into this app.'),
      evidence: 'transcriptionBridge.capability()',
    });

    rows.push({
      id: 'offline-model',
      name: 'Offline language model',
      badge: !cap?.available ? 'unsupported' : cap.modelReady ? 'untested' : 'no-model',
      label: !cap?.available ? 'Unsupported here' : cap.modelReady ? 'Installed — not device-tested' : 'Model unavailable',
      detail: cap?.modelReady
        ? `Installed for ${cap.installedLanguages.join(', ')}. Models are downloaded only from the button in the audio screen, after you accept the size and the source.`
        : 'No model is installed. Nothing is downloaded in the background, and no transcript is invented without one.',
      evidence: 'transcriptionCapability().modelReady',
    });

    rows.push({
      id: 'languages',
      name: 'Languages',
      badge: !cap?.available ? 'unsupported' : cap.installedLanguages.length ? 'untested' : 'no-model',
      label: !cap?.available
        ? 'Unsupported here'
        : cap.installedLanguages.length
          ? `Installed: ${cap.installedLanguages.join(', ')}`
          : 'Model unavailable',
      detail: cap?.available
        ? `This build can install a model for ${cap.availableLanguages.join(', ') || 'no language'}. A language is offered only when a real model exists for it; accuracy is not claimed for either language until it is measured on a device.`
        : 'Without an engine there is no language to report.',
      evidence: 'transcriptionCapability().availableLanguages',
    });

    const stats = await services.audio.storage().catch(() => null);
    rows.push({
      id: 'audio-storage',
      name: 'Audio & transcript storage',
      badge: !stats ? 'failed' : stats.strategy === 'indexeddb' ? 'untested' : 'failed',
      label: !stats ? 'Failed' : stats.strategy === 'indexeddb' ? 'Implemented, not device-tested' : 'Failed',
      detail: !stats
        ? 'The audio repository did not answer.'
        : stats.strategy === 'indexeddb'
          ? `${stats.audio} recording(s), ${stats.segments} transcript part(s), ${stats.keptOriginals} kept original(s) in IndexedDB. ${stats.quota ? `${Math.round(stats.quota.usage / 1024)} KB of ${Math.round(stats.quota.quota / 1048576)} MB used.` : ''}`
          : `${stats.unavailableReason ?? 'IndexedDB is not available'}. Only the current session is held in memory — nothing is pretended to be saved.`,
      evidence: 'services.audio.storage()',
    });

    rows.push({
      id: 'background-processing',
      name: 'Processing in the background',
      badge: 'unsupported',
      label: 'Unsupported here',
      detail:
        'Transcription runs in the app while you are on the audio screen, on a background thread, with progress saved after every part. There is no foreground service and no work that continues when the app is closed.',
      evidence: 'No foreground service; no periodic worker',
    });

    setAudioRows(rows);
  }, []);

  /**
   * v1.9 checks. Each row asks the platform, and each state is one of the six the
   * prompt names: available-and-tested, implemented-not-device-tested,
   * permission-required, unsupported, disabled-by-user, failed.
   */
  const loadV19 = useCallback(async () => {
    const rows: AudioRow[] = [];
    const native = isAndroidShell();

    const [contactsCap, contactsStats] = await Promise.all([
      services.contacts.capability().catch(() => null),
      services.contacts.stats().catch(() => null),
    ]);
    rows.push({
      id: 'contacts',
      name: 'Contacts provider',
      badge: !contactsCap?.available
        ? 'unsupported'
        : contactsCap.canRead
          ? 'untested'
          : 'permission',
      label: !contactsCap?.available
        ? 'Unsupported here'
        : contactsCap.canRead
          ? 'Available — implemented, not device-tested'
          : 'Permission required',
      detail: contactsCap?.canRead
        ? `Read-only, paged reads. ${contactsStats?.contacts ?? 0} contact${(contactsStats?.contacts ?? 0) === 1 ? '' : 's'} imported by you.`
        : (contactsCap?.reason ?? 'READ_CONTACTS has not been granted, so nothing has been read.'),
      evidence: contactsCap
        ? `bridge: ${contactsCap.available ? 'available' : 'unavailable'} · permission: ${contactsCap.permission} · paged reads: ${contactsCap.paged}`
        : 'The contacts bridge did not answer.',
    });

    const [calendarCap, calendarStats] = await Promise.all([
      services.calendar.capability().catch(() => null),
      services.calendar.stats().catch(() => null),
    ]);
    rows.push({
      id: 'calendar',
      name: 'Calendar provider',
      badge: !calendarCap?.available ? 'unsupported' : calendarCap.canRead ? 'untested' : 'permission',
      label: !calendarCap?.available
        ? 'Unsupported here'
        : calendarCap.canRead
          ? 'Available — implemented, not device-tested'
          : 'Permission required',
      detail: calendarCap?.canRead
        ? `Read-only. ${calendarStats?.selectedCalendars ?? 0} calendar${(calendarStats?.selectedCalendars ?? 0) === 1 ? '' : 's'} selected, ${calendarStats?.events ?? 0} entries mirrored.`
        : (calendarCap?.reason ?? 'READ_CALENDAR has not been granted, so nothing has been read.'),
      evidence: calendarCap
        ? `bridge: ${calendarCap.available ? 'available' : 'unavailable'} · permission: ${calendarCap.permission} · read-only: ${calendarCap.readOnly}`
        : 'The calendar bridge did not answer.',
    });

    const jobs = await services.jobs.refresh().catch(() => null);
    const reminderSchedule = await import('../services/reminders/scheduler').then((mod) => mod.schedules()).catch(() => []);
    const armed = reminderSchedule.filter((row) => row.state === 'scheduled').length;
    const failed = reminderSchedule.filter((row) => row.state === 'failed').length;
    rows.push({
      id: 'workmanager',
      name: 'WorkManager (background jobs)',
      badge: !jobs?.capability?.available ? 'unsupported' : 'untested',
      label: !jobs?.capability?.available
        ? native
          ? 'Unavailable on this device'
          : 'Unsupported here'
        : 'Available — implemented, not device-tested',
      detail: !jobs?.capability?.available
        ? (jobs?.capability?.reason ?? 'A browser tab cannot run work after it is closed.')
        : `${jobs.jobs.filter((job) => job.state !== 'UNKNOWN').length} job${jobs.jobs.filter((job) => job.state !== 'UNKNOWN').length === 1 ? '' : 's'} known · unique work: ${jobs.capability.uniqueWork} · retry with backoff: ${jobs.capability.retry}`,
      evidence: jobs?.capability
        ? `kinds: ${jobs.capability.kinds.join(', ')} · constraints: ${jobs.capability.constraints.join(', ') || 'none'}`
        : 'The work bridge did not answer.',
    });

    rows.push({
      id: 'reminder-alarms',
      name: 'Reminder alarms',
      badge: !native ? 'unsupported' : failed > 0 ? 'failed' : 'untested',
      label: !native
        ? 'Unsupported here'
        : failed > 0
          ? 'Failed — see the reminder'
          : 'Inexact alarms, implemented — not device-tested',
      detail: native
        ? `${armed} reminder${armed === 1 ? '' : 's'} armed with AlarmManager. These are inexact: Android may deliver them late, and a force-stopped app receives nothing until it is opened again.`
        : 'A closed browser tab cannot wake itself, so no reminder is armed here. The in-app reminder list still works while the app is open.',
      evidence: `alarms armed: ${armed} · failed: ${failed} · exact alarms: not requested · force-stop: Android delivers nothing until the app is opened again`,
    });

    const notifications = await permissionBridge.check(['POST_NOTIFICATIONS']).catch(() => null);
    const notificationState = notifications?.ok ? notifications.data[0] : null;
    rows.push({
      id: 'notification-channel',
      name: 'Notification permission & channels',
      badge: !native ? 'unsupported' : notificationState?.state === 'granted' ? 'untested' : 'permission',
      label: !native
        ? 'Unsupported here'
        : notificationState?.state === 'granted'
          ? 'Granted — implemented, not device-tested'
          : notificationState?.permanentlyDenied
            ? 'Disabled by you in Android settings'
            : 'Permission required',
      detail: native
        ? 'Two channels exist: “Reminders” (with Snooze and Done actions) and “Maintenance” (quiet summaries). Notification text is generic by default.'
        : 'In a browser the app shows in-app toasts and the notification list; no system notification is posted.',
      evidence: notificationState ? `permission: ${notificationState.state}` : 'permission could not be read',
    });

    setV19Rows(rows);
  }, []);

  const load = useCallback(async () => {
    setBusy(true);
    resetNativeBridgeCache();
    try {
      const wired = await installSpeechEventBridge();
      setEventsWired(wired);
      setStatus(await collectNativeStatus());
      await loadAudio();
      await loadV19();
    } finally {
      setBusy(false);
    }
  }, [loadAudio, loadV19]);

  useEffect(() => {
    void load();
  }, [load]);

  const runtime = status?.runtime;
  const androidRows = status?.rows.filter((row) => row.channel === 'android') ?? [];
  const browserRows = status?.rows.filter((row) => row.channel === 'browser') ?? [];
  const implemented = androidRows.filter((row) => row.status === 'implemented-untested').length;

  return (
    <>
      <Header title="Native capabilities" onBack={goBack} showNotifications={false} />

      <div className="screen-body">
        {/* ---- 1. what this build is ---- */}
        <div className="card" data-native-runtime>
          <div className="row-between">
            <span className="ai-provider-name">
              <Smartphone size={16} color="var(--blue)" />
              {runtime?.isNative ? 'Android app' : 'Browser'}
            </span>
            <span className={`badge ${runtime?.bridgeAvailable ? 'badge-success' : 'badge-muted'}`}>
              {busy ? 'Checking…' : runtime?.bridgeAvailable ? 'Native bridge live' : 'No native bridge'}
            </span>
          </div>
          <p className="subtle" style={{ marginTop: 6, lineHeight: 1.55 }}>
            {runtime?.bridgeAvailable
              ? `The Kotlin plugin answered a probe (version ${runtime.pluginVersion ?? 'unknown'}). Everything below is reported from that answer, not from a list in the app.`
              : (runtime?.reason ??
                'Checking whether the native plugin is present in this build…')}
          </p>
          <p className="subtle" style={{ marginTop: 6, lineHeight: 1.55 }}>
            {implemented} of {androidRows.length} Android features are implemented. None of them has
            been run on a physical device yet, so each one is labelled “not device-tested” rather than
            “works”.
          </p>
          <div className="row-between" style={{ marginTop: 10 }}>
            <span className="subtle" style={{ fontSize: 11 }}>
              Speech events: {eventsWired ? 'wired to the Voice screen' : 'not wired in this build'}
            </span>
            <Button variant="ghost" size="sm" onClick={() => void load()} disabled={busy}>
              {busy ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
              Re-check
            </Button>
          </div>
        </div>

        {/* ---- 2. live probes ---- */}
        <p className="section-title">What the platform answered just now</p>
        <div className="list">
          {status
            ? (Object.keys(PROBE_LABELS) as (keyof NativeDiagnostics['probes'])[]).map((key) => {
                const probe = status.probes[key];
                return (
                  <div key={key} className="list-item static" style={{ alignItems: 'flex-start' }}>
                    <span style={{ marginTop: 2 }}>
                      {probe.ok ? (
                        <CheckCircle2 size={16} color="var(--green)" />
                      ) : (
                        <AlertTriangle size={16} color="var(--text-faint)" />
                      )}
                    </span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <span className="li-label">{PROBE_LABELS[key]}</span>
                      <p className="subtle" style={{ fontSize: 12, marginTop: 3, lineHeight: 1.5 }}>
                        {probe.summary}
                      </p>
                    </div>
                  </div>
                );
              })
            : (
              <div className="list-item static">
                <Loader2 size={16} className="spin" color="var(--text-faint)" />
                <span className="li-label">Running the probes…</span>
              </div>
            )}
        </div>

        {/* ---- 3. Android rows ---- */}
        <p className="section-title">In the Android app</p>
        <div className="ai-cap-list">
          {androidRows.map((row) => {
            const meta = STATUS_META[row.status];
            return (
              <div key={row.id} className="ai-cap" data-capability={row.id}>
                <div className="row-between">
                  <span className="ai-cap-label">{row.name}</span>
                  <span className={`badge ${meta.cls}`}>
                    {meta.icon}
                    {meta.label}
                  </span>
                </div>
                <p className="subtle ai-cap-reason">{row.detail}</p>
                <p className="subtle" style={{ fontSize: 11, marginTop: 4, lineHeight: 1.5 }}>
                  {row.evidence}
                </p>
              </div>
            );
          })}
        </div>

        {/* ---- 3b. audio runtime rows ---- */}
        <p className="section-title">Audio &amp; transcripts, right now</p>
        <div className="ai-cap-list" data-testid="audio-runtime-rows">
          {audioRows
            ? audioRows.map((row) => {
                const meta = AUDIO_BADGE[row.badge];
                return (
                  <div key={row.id} className="ai-cap" data-audio-row={row.id}>
                    <div className="row-between">
                      <span className="ai-cap-label">{row.name}</span>
                      <span className={`badge ${meta.cls}`}>{row.label ?? meta.label('native')}</span>
                    </div>
                    <p className="subtle ai-cap-reason">{row.detail}</p>
                    <p className="subtle" style={{ fontSize: 11, marginTop: 4 }}>
                      {row.evidence}
                    </p>
                  </div>
                );
              })
            : (
              <div className="ai-cap">
                <div className="row-between">
                  <span className="ai-cap-label">Checking audio…</span>
                  <span className="badge badge-muted">
                    <Loader2 size={12} className="spin" />
                  </span>
                </div>
              </div>
            )}
        </div>

        {/* ---- 3c. v1.9: contacts, calendar, reminders, jobs ---- */}
        <p className="section-title">Contacts, calendar &amp; background, right now</p>
        <div className="ai-cap-list" data-testid="v19-runtime-rows">
          {v19Rows
            ? v19Rows.map((row) => {
                const meta = AUDIO_BADGE[row.badge];
                return (
                  <div key={row.id} className="ai-cap" data-v19-row={row.id}>
                    <div className="row-between">
                      <span className="ai-cap-label">{row.name}</span>
                      <span className={`badge ${meta.cls}`}>{row.label ?? meta.label('native')}</span>
                    </div>
                    <p className="subtle ai-cap-reason">{row.detail}</p>
                    <p className="subtle" style={{ fontSize: 11, marginTop: 4 }}>
                      {row.evidence}
                    </p>
                  </div>
                );
              })
            : (
              <div className="ai-cap">
                <div className="row-between">
                  <span className="ai-cap-label">Checking contacts, calendar and jobs…</span>
                  <span className="badge badge-muted">
                    <Loader2 size={12} className="spin" />
                  </span>
                </div>
              </div>
            )}
        </div>

        {/* ---- 4. browser rows ---- */}
        <p className="section-title">In the browser</p>
        <div className="ai-cap-list">
          {browserRows.map((row) => {
            const meta = STATUS_META[row.status];
            return (
              <div key={row.id} className="ai-cap" data-capability={row.id}>
                <div className="row-between">
                  <span className="ai-cap-label">{row.name}</span>
                  <span className={`badge ${meta.cls}`}>
                    {meta.icon}
                    {meta.label}
                  </span>
                </div>
                <p className="subtle ai-cap-reason">{row.detail}</p>
                <p className="subtle" style={{ fontSize: 11, marginTop: 4 }}>
                  {row.evidence}
                </p>
              </div>
            );
          })}
        </div>

        {/* ---- 5. the refusals ---- */}
        <p className="section-title">What this app refuses to do</p>
        <div className="list">
          {[
            {
              label: 'No all-files access',
              body: 'Files are read only through the system picker, and only the items you chose. The app never requests MANAGE_EXTERNAL_STORAGE.',
            },
            {
              label: 'No continuous background tracking',
              body: 'No foreground service and no periodic worker. When the app is closed, the only thing that runs is the reminder alarm you created.',
            },
            {
              label: 'No exact alarms',
              body: 'Scheduled reminders may fire a few minutes late: the app does not request the restricted exact-alarm permission.',
            },
            {
              label: 'No secrets in the browser',
              body: 'Encrypted storage exists only in the Android app, where the key lives in the Android Keystore. In a browser the app refuses to store a secret.',
            },
            {
              label: 'No silent permission prompts',
              body: 'Permissions are requested one feature at a time, when you tap the feature that needs it. Nothing is asked during onboarding.',
            },
          ].map((item) => (
            <div key={item.label} className="list-item static" style={{ alignItems: 'flex-start' }}>
              <span style={{ marginTop: 2 }}>
                <ShieldCheck size={16} color="var(--green)" />
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <span className="li-label">{item.label}</span>
                <p className="subtle" style={{ fontSize: 12, marginTop: 3, lineHeight: 1.5 }}>
                  {item.body}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </>
  );
}
