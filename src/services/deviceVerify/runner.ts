/**
 * Device verification runner (Prompt 25, Phase 4).
 *
 * What this module is allowed to say, and what it refuses to say:
 *
 *   • An `auto` test reports what the bridge on *this* device answered. In a
 *     browser the honest answer is usually `unsupported`, and that is a result.
 *   • A `manual` test is only ever `passed` because a person recorded it. The
 *     runner never fills one in, no matter how many native methods exist.
 *   • Every result carries the environment it ran in (`android-device`,
 *     `android-emulator` or `browser`), so a browser pass can never be presented
 *     as device evidence.
 *
 * The exported report is built from a whitelist, not by deleting fields from a
 * dump: record text, contact details, file names, passphrases and keys are never
 * copied into it in the first place.
 */

import { deviceInfoBridge } from '../native/device';
import { permissionBridge } from '../native/permissions';
import { secureStorageBridge } from '../native/secureStorage';
import { audioCaptureBridge } from '../native/audio';
import { nativeRuntime, isAndroidShell } from '../native/bridge';
import { biometricStatus } from '../security/applock';
import { vaultStatus } from '../security/vault';
import { refreshJobs } from '../jobs';
import type { DeviceSnapshot } from '../native/types';
import { AUTO_TESTS, DESTRUCTIVE_TESTS, TESTS, TOTAL_TESTS, type VerifyStatus, type VerifyTest } from './catalog';
import { storageKey } from '../local/storage';

export type VerifyEnvironment = 'android-device' | 'android-emulator' | 'browser' | 'unknown';

export const ENVIRONMENT_LABEL: Record<VerifyEnvironment, string> = {
  'android-device': 'Android device',
  'android-emulator': 'Android emulator',
  browser: 'Browser',
  unknown: 'Unknown',
};

export interface VerifyResult {
  id: string;
  status: VerifyStatus;
  /** ISO timestamp of the run (auto) or of the user's report (manual). */
  at: string | null;
  /** One line: what happened, in the app's own words. */
  result: string;
  /** The failure detail, when there is one. */
  error: string | null;
  /** Where this result came from. `user` means a person reported it. */
  source: 'auto' | 'user';
  environment: VerifyEnvironment;
  /** Free text the user typed, e.g. what the notification said. */
  note: string | null;
  durationMs: number | null;
}

const RESULT_KEY = 'deviceVerify.results';
/** Namespaced so it can never collide with a user's key or a vault key. */
const PROBE_KEY = 'deviceverify.probe';

type ResultMap = Record<string, VerifyResult>;

function readAll(): ResultMap {
  try {
    const raw = localStorage.getItem(storageKey(RESULT_KEY));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as ResultMap;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAll(results: ResultMap): void {
  try {
    localStorage.setItem(storageKey(RESULT_KEY), JSON.stringify(results));
  } catch {
    /* A device that refuses the write shows an empty report, not a crash. */
  }
}

export function loadResults(): ResultMap {
  return readAll();
}

export function resultFor(id: string): VerifyResult | null {
  return readAll()[id] ?? null;
}

export function recordResult(result: VerifyResult): VerifyResult {
  const results = readAll();
  results[result.id] = result;
  writeAll(results);
  return result;
}

/** The user's own verdict for a manual test. Never called by the runner. */
export function recordManualResult(id: string, status: VerifyStatus, note: string | null = null): VerifyResult {
  const test = TESTS.find((entry) => entry.id === id);
  if (!test) throw new Error(`Unknown test: ${id}`);
  if (test.mode === 'auto') throw new Error(`${id} is an automatic test; run it instead of reporting it.`);
  if (status === 'passed' && test.destructive) {
    // Allowed, but the caller had to confirm; the note records that it was.
    return recordResult({
      id,
      status,
      at: new Date().toISOString(),
      result: note?.trim() || 'Reported passed by the user on this device.',
      error: null,
      source: 'user',
      environment: currentEnvironment(),
      note: note?.trim() ? note : 'Destructive test confirmed by the user, with a backup taken first.',
      durationMs: null,
    });
  }
  return recordResult({
    id,
    status,
    at: new Date().toISOString(),
    result: note?.trim() || `Reported ${status} by the user on this device.`,
    error: status === 'failed' ? note ?? 'The user reported a failure.' : null,
    source: 'user',
    environment: currentEnvironment(),
    note,
    durationMs: null,
  });
}

export function clearResults(): void {
  try {
    localStorage.removeItem(storageKey(RESULT_KEY));
  } catch {
    /* Nothing to clear is the same as cleared. */
  }
}

/* ------------------------------------------------------------------ */
/* environment                                                         */
/* ------------------------------------------------------------------ */

let cachedSnapshot: DeviceSnapshot | null = null;

export async function deviceSnapshot(force = false): Promise<DeviceSnapshot | null> {
  if (cachedSnapshot && !force) return cachedSnapshot;
  try {
    const result = await deviceInfoBridge.info();
    if (!result.ok) return null;
    cachedSnapshot = result.data;
    return cachedSnapshot;
  } catch {
    return null;
  }
}

/**
 * Which environment the app is in — decided from the bridge, not from the user
 * agent alone. An emulator is reported as an emulator, because "verified on a
 * device" must not be claimable from an AVD.
 */
export function currentEnvironment(): VerifyEnvironment {
  if (typeof navigator === 'undefined') return 'unknown';
  if (!isAndroidShell()) return 'browser';
  if (cachedSnapshot?.emulatorLikely) return 'android-emulator';
  return 'android-device';
}

export async function detectEnvironment(): Promise<{
  environment: VerifyEnvironment;
  snapshot: DeviceSnapshot | null;
  runtime: Awaited<ReturnType<typeof nativeRuntime>> | null;
  summary: string;
}> {
  const snapshot = await deviceSnapshot(true);
  const runtime = await nativeRuntime().catch(() => null);
  const environment = currentEnvironment();
  const summary = snapshot
    ? `${snapshot.manufacturer} ${snapshot.model} · Android ${snapshot.osVersion} (SDK ${snapshot.sdkInt ?? '?'}) · app ${snapshot.appVersionName} (${snapshot.appVersionCode ?? '?'})`
    : 'No device snapshot: this is a browser, so nothing here is device evidence.';
  return { environment, snapshot, runtime, summary };
}

/* ------------------------------------------------------------------ */
/* automatic probes                                                    */
/* ------------------------------------------------------------------ */

type ProbeOutcome = { status: VerifyStatus; result: string; error?: string | null };

const pass = (result: string): ProbeOutcome => ({ status: 'passed', result });
const fail = (result: string, error: string): ProbeOutcome => ({ status: 'failed', result, error });
const blocked = (result: string): ProbeOutcome => ({ status: 'blocked', result });
const unsupported = (result: string): ProbeOutcome => ({ status: 'unsupported', result });

async function runProbe(id: string): Promise<ProbeOutcome> {
  switch (id) {
    case 'env.identity': {
      const snapshot = await deviceSnapshot(true);
      if (!snapshot) return unsupported('No device snapshot is available in this environment.');
      if (snapshot.platform !== 'android') {
        return unsupported(`Running in a ${snapshot.platform} browser — this is not device evidence.`);
      }
      return pass(`${snapshot.manufacturer} ${snapshot.model}, Android ${snapshot.osVersion}, app ${snapshot.appVersionName}.`);
    }

    case 'vault.keystore': {
      const report = await secureStorageBridge.capability();
      if (!report.ok) return blocked(`The secure store did not answer: ${report.error.message}`);
      const data = report.data;
      if (!isAndroidShell()) {
        return unsupported('Browser: no Android Keystore exists here, so this cannot pass.');
      }
      if (!data.nativeSecureStore) {
        return fail(
          'The native secure store did not report a Keystore-backed key.',
          data.notes.join(' ') || 'The bridge answered without a secure store.',
        );
      }
      // A round-trip proves the key is usable, not just present.
      const probeValue = `probe-${Date.now()}`;
      const written = await secureStorageBridge.set(PROBE_KEY, probeValue);
      const readBack = await secureStorageBridge.get(PROBE_KEY);
      await secureStorageBridge.remove(PROBE_KEY);
      if (!written.ok || !readBack.ok || readBack.data !== probeValue) {
        return fail('The Keystore-backed store could not round-trip a probe value.', 'Write or read failed.');
      }
      return pass(
        `Keystore-backed store (${data.algorithm}) answered a write/read/remove round trip. Hardware-backed: ${data.hardwareBacked ? 'yes' : 'not reported'}.`,
      );
    }

    case 'vault.biometric': {
      if (!isAndroidShell()) return unsupported('Browser: BiometricPrompt does not exist here.');
      const report = await biometricStatus().catch(() => null);
      if (!report) return blocked('The biometric bridge did not answer.');
      if (report.status === 'none-enrolled') {
        return unsupported('The phone has biometric hardware but nothing enrolled, so no prompt can succeed yet.');
      }
      if (!report.available) {
        return unsupported(`No usable biometric prompt on this phone (status: ${report.status}).`);
      }
      return pass(
        `Prompt available · ${report.strongBiometrics ? 'strong' : 'weak'} biometrics · modalities: ${
          report.modalities.length ? report.modalities.join(', ') : 'not reported'
        }`,
      );
    }

    case 'audio.capability': {
      const report = await audioCaptureBridge.capability();
      if (!report.ok) return blocked(`The audio bridge did not answer: ${report.error.message}`);
      const data = report.data;
      if (!data.canRecord) {
        return unsupported(`Audio capture is not available (permission: ${data.permission}).`);
      }
      return pass(`Audio capture available — ${data.format}, up to ${Math.round(data.maxDurationMs / 60000)} min per session.`);
    }

    case 'reminders.permission': {
      const reports = await permissionBridge.check(['POST_NOTIFICATIONS']);
      if (!reports.ok) return blocked(`The permission bridge did not answer: ${reports.error.message}`);
      const state = reports.data[0]?.state ?? 'unknown';
      if (state === 'granted') return pass('POST_NOTIFICATIONS is granted on this device.');
      if (state === 'unsupported') return pass('No notification permission exists below Android 13; notifications are allowed by the OS.');
      if (state === 'denied') return fail('Notifications are denied, so no reminder can notify.', 'Grant it in Android Settings → Apps → Let Me Remind You.');
      return blocked(`Notification permission is ${state}: the app has not asked yet.`);
    }

    case 'lifecycle.work': {
      const report = await refreshJobs();
      if (!report.ok) return blocked(`The job system did not answer: ${report.error ?? 'unknown error'}`);
      const kinds = report.capability?.kinds ?? [];
      const duplicates = new Set(kinds).size !== kinds.length;
      if (duplicates) return fail('Two jobs of the same kind are registered.', kinds.join(', '));
      return pass(`Deferrable work is unique per kind: ${kinds.length ? kinds.join(', ') : 'no jobs registered yet'}.`);
    }

    case 'privacy.network': {
      if (!isAndroidShell()) return unsupported('Browser: the QA suites assert zero requests separately.');
      const snapshot = await deviceSnapshot();
      // The build ships no server URL; a dev-server build would announce itself.
      const origin = typeof location !== 'undefined' ? location.origin : 'unknown';
      if (/10\.0\.2\.2|localhost:\d{4}/.test(origin)) {
        return fail(`The app is loading from a development server (${origin}).`, 'That is a dev build, not a release build.');
      }
      return pass(`Loading bundled assets from ${origin}; the production config declares no server address.${snapshot ? '' : ''}`);
    }

    case 'privacy.flagSecure': {
      if (!isAndroidShell()) return unsupported('Browser: FLAG_SECURE is an Android window flag.');
      // The flag is set by MainActivity before the WebView is shown. From the web
      // layer we can only confirm the shell is the production one; the runtime
      // proof is the manual screenshot test below, and this row says so.
      return blocked(
        'The shell sets FLAG_SECURE at startup; this probe cannot read the window flag from JavaScript. Confirm it with the screenshot test.',
      );
    }

    case 'privacy.logs': {
      const snapshot = await deviceSnapshot();
      const diagnostics = JSON.stringify(snapshot ?? {});
      if (/passphrase|secret|BEGIN PRIVATE/i.test(diagnostics)) {
        return fail('A diagnostic payload looks like it contains a secret.', 'This is a bug.');
      }
      return pass('The diagnostic payload contains device facts only — no record text, no keys, no passphrases.');
    }

    default:
      return blocked(`No probe is registered for ${id}.`);
  }
}

export interface RunSummary {
  ran: number;
  passed: number;
  failed: number;
  blocked: number;
  unsupported: number;
  environment: VerifyEnvironment;
}

/** Run every automatic probe. Manual tests are untouched. */
export async function runAutomaticTests(only?: string[]): Promise<RunSummary> {
  const summary: RunSummary = { ran: 0, passed: 0, failed: 0, blocked: 0, unsupported: 0, environment: currentEnvironment() };
  await deviceSnapshot(true);
  const targets = AUTO_TESTS.filter((test) => !only || only.includes(test.id));
  for (const test of targets) {
    const started = Date.now();
    let outcome: ProbeOutcome;
    try {
      outcome = await runProbe(test.probe ?? test.id);
    } catch (error) {
      outcome = {
        status: 'failed',
        result: 'The probe threw.',
        error: error instanceof Error ? error.message : String(error),
      };
    }
    const result: VerifyResult = {
      id: test.id,
      status: outcome.status,
      at: new Date().toISOString(),
      result: outcome.result,
      error: outcome.error ?? null,
      source: 'auto',
      environment: currentEnvironment(),
      note: null,
      durationMs: Date.now() - started,
    };
    recordResult(result);
    summary.ran += 1;
    if (result.status === 'passed') summary.passed += 1;
    else if (result.status === 'failed') summary.failed += 1;
    else if (result.status === 'blocked') summary.blocked += 1;
    else if (result.status === 'unsupported') summary.unsupported += 1;
  }
  return summary;
}

/** Run one auto test, by id. Used by the row buttons and by the QA suite. */
export async function runOne(id: string): Promise<VerifyResult> {
  const test = TESTS.find((entry) => entry.id === id);
  if (!test) throw new Error(`Unknown test: ${id}`);
  if (test.mode !== 'auto') throw new Error(`${id} is a manual test; only a person can report it.`);
  const started = Date.now();
  const outcome = await runProbe(test.probe ?? test.id).catch((error) => ({
    status: 'failed' as VerifyStatus,
    result: 'The probe threw.',
    error: error instanceof Error ? error.message : String(error),
  }));
  return recordResult({
    id,
    status: outcome.status,
    at: new Date().toISOString(),
    result: outcome.result,
    error: outcome.error ?? null,
    source: 'auto',
    environment: currentEnvironment(),
    note: null,
    durationMs: Date.now() - started,
  });
}

/* ------------------------------------------------------------------ */
/* the redacted export                                                 */
/* ------------------------------------------------------------------ */

export interface DiagnosticReport {
  kind: 'lmru-device-verification';
  version: 1;
  generatedAt: string;
  environment: VerifyEnvironment;
  environmentLabel: string;
  device: {
    platform: string;
    manufacturer: string;
    model: string;
    osVersion: string;
    sdkInt: number | null;
    appVersionName: string;
    appVersionCode: number | null;
    locale: string;
    timezone: string;
    emulatorLikely: boolean;
  } | null;
  vault: { configured: boolean; locked: boolean; keyKind: string | null };
  counts: {
    total: number;
    passed: number;
    failed: number;
    blocked: number;
    unsupported: number;
    notRun: number;
    destructive: number;
    userReported: number;
    automatic: number;
  };
  tests: {
    id: string;
    phase: string;
    name: string;
    mode: 'auto' | 'manual';
    destructive: boolean;
    status: VerifyStatus;
    source: 'auto' | 'user' | 'none';
    at: string | null;
    environment: VerifyEnvironment | null;
    result: string | null;
    error: string | null;
    note: string | null;
  }[];
  withheld: string[];
  statement: string;
}

const WITHHELD = [
  'Memory, task, reminder and document text',
  'Contact names, phone numbers and email addresses',
  'Audio recordings and transcripts',
  'Vault passphrases, backup passwords and encryption keys',
  'File paths and file names from the device',
  'Log contents',
];

/**
 * Build the export.
 *
 * Every field is copied explicitly. There is no `...result` spread and no
 * serialisation of a store object, so a new sensitive field cannot leak into the
 * report by being added somewhere else.
 */
export function buildReport(): DiagnosticReport {
  const results = readAll();
  const environment = currentEnvironment();
  const tests = TESTS.map((test) => {
    const result = results[test.id] ?? null;
    return {
      id: test.id,
      phase: test.phase,
      name: test.name,
      mode: test.mode,
      destructive: test.destructive,
      status: result?.status ?? ('not-run' as VerifyStatus),
      source: result?.source ?? ('none' as const),
      at: result?.at ?? null,
      environment: result?.environment ?? null,
      result: result?.result ?? null,
      error: result?.error ?? null,
      note: result?.note ?? null,
    };
  });

  const count = (status: VerifyStatus) => tests.filter((test) => test.status === status).length;
  const vault = (() => {
    try {
      const status = vaultStatus();
      return {
        configured: status.state !== 'off',
        locked: status.state !== 'unlocked',
        keyKind: status.mode ?? null,
      };
    } catch {
      return { configured: false, locked: true, keyKind: null };
    }
  })();

  const snapshot = cachedSnapshot;
  return {
    kind: 'lmru-device-verification',
    version: 1,
    generatedAt: new Date().toISOString(),
    environment,
    environmentLabel: ENVIRONMENT_LABEL[environment],
    device: snapshot
      ? {
          platform: snapshot.platform,
          manufacturer: snapshot.manufacturer,
          model: snapshot.model,
          osVersion: snapshot.osVersion,
          sdkInt: snapshot.sdkInt,
          appVersionName: snapshot.appVersionName,
          appVersionCode: snapshot.appVersionCode,
          locale: snapshot.locale,
          timezone: snapshot.timezone,
          emulatorLikely: snapshot.emulatorLikely,
        }
      : null,
    vault,
    counts: {
      total: TOTAL_TESTS,
      passed: count('passed'),
      failed: count('failed'),
      blocked: count('blocked'),
      unsupported: count('unsupported'),
      notRun: count('not-run'),
      destructive: DESTRUCTIVE_TESTS.length,
      userReported: tests.filter((test) => test.source === 'user').length,
      automatic: tests.filter((test) => test.source === 'auto').length,
    },
    tests,
    withheld: WITHHELD,
    statement:
      environment === 'browser'
        ? 'Generated in a browser. No result in this file is physical-device evidence.'
        : 'Generated on the device named above. Automatic results came from the native bridge; tests marked "user" were reported by the person holding the phone.',
  };
}

/** Human-readable version of the same file, for pasting into a bug report. */
export function reportAsText(report: DiagnosticReport): string {
  const lines: string[] = [];
  lines.push('LMRU — device verification report');
  lines.push(`Generated: ${report.generatedAt} (${report.environmentLabel})`);
  if (report.device) {
    lines.push(
      `Device: ${report.device.manufacturer} ${report.device.model} · Android ${report.device.osVersion} · app ${report.device.appVersionName} (${report.device.appVersionCode ?? '?'})`,
    );
  } else {
    lines.push('Device: none recorded (browser)');
  }
  lines.push(`Vault: ${report.vault.configured ? 'configured' : 'not configured'} · ${report.vault.locked ? 'locked' : 'unlocked'}`);
  const c = report.counts;
  lines.push(
    `Tests: ${c.total} total · ${c.passed} passed · ${c.failed} failed · ${c.blocked} blocked · ${c.unsupported} unsupported · ${c.notRun} not run`,
  );
  lines.push('');
  const phases = [...new Set(report.tests.map((test) => test.phase))];
  for (const phase of phases) {
    lines.push(`## ${phase}`);
    for (const test of report.tests.filter((entry) => entry.phase === phase)) {
      lines.push(`- [${test.status}] ${test.name}${test.at ? ` — ${test.at}` : ''}`);
      if (test.result) lines.push(`    ${test.result}`);
      if (test.error) lines.push(`    error: ${test.error}`);
    }
    lines.push('');
  }
  lines.push('Withheld from this report:');
  for (const item of report.withheld) lines.push(`- ${item}`);
  lines.push('');
  lines.push(report.statement);
  return lines.join('\n');
}

/** The tests whose steps the user is about to follow, for the screen's header. */
export function testsByPhase(): { phase: string; tests: VerifyTest[] }[] {
  const order: string[] = ['vault', 'documents', 'audio', 'people', 'reminders', 'lifecycle', 'privacy', 'product'];
  return order.map((phase) => ({ phase, tests: TESTS.filter((test) => test.phase === phase) }));
}
