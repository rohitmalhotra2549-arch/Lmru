/**
 * Device verification (Prompt 25, Phase 4) — the screen the phone user runs.
 *
 * Design rules it follows, because a testing tool that flatters itself is worse
 * than none:
 *
 *   · an automatic row reports what the bridge answered, and in a browser that is
 *     usually "unsupported" — never "passed";
 *   · a manual row shows the exact taps and the expected result, and stays
 *     "not run" until a person records a verdict;
 *   · a row that could change data is flagged, and asks before it is recorded;
 *   · the exported report is built from a whitelist, and the screen says what is
 *     withheld from it.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleSlash,
  Copy,
  Download,
  HelpCircle,
  Loader2,
  MinusCircle,
  PlayCircle,
  RefreshCw,
  Smartphone,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { Button, Sheet } from '../components/ui';
import {
  AUTO_TESTS,
  DESTRUCTIVE_TESTS,
  PHASE_LABEL,
  STATUS_LABEL,
  TOTAL_TESTS,
  type VerifyStatus,
  type VerifyTest,
} from '../services/deviceVerify/catalog';
import {
  ENVIRONMENT_LABEL,
  buildReport,
  clearResults,
  detectEnvironment,
  loadResults,
  recordManualResult,
  reportAsText,
  runAutomaticTests,
  runOne,
  testsByPhase,
  type VerifyResult,
} from '../services/deviceVerify/runner';

const STATUS_ICON: Record<VerifyStatus, React.ReactNode> = {
  'not-run': <MinusCircle size={14} />,
  passed: <CheckCircle2 size={14} />,
  failed: <XCircle size={14} />,
  blocked: <CircleSlash size={14} />,
  unsupported: <HelpCircle size={14} />,
};

const MANUAL_STATUSES: VerifyStatus[] = ['passed', 'failed', 'blocked', 'unsupported'];

function statusClass(status: VerifyStatus): string {
  return `dv-status dv-${status}`;
}

function when(iso: string | null): string {
  if (!iso) return 'never';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return 'never';
  const minutes = Math.round((Date.now() - date.getTime()) / 60000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return date.toLocaleDateString();
}

export default function DeviceVerify() {
  const { navigate, toast } = useApp();
  const [environment, setEnvironment] = useState<{ label: string; summary: string; raw: string }>({
    label: '',
    summary: 'Reading the device…',
    raw: 'unknown',
  });
  const [results, setResults] = useState<Record<string, VerifyResult>>(() => loadResults());
  const [running, setRunning] = useState(false);
  const [openTest, setOpenTest] = useState<VerifyTest | null>(null);
  const [openPhase, setOpenPhase] = useState<string | null>('vault');
  const [noteDraft, setNoteDraft] = useState('');
  const [pendingDestructive, setPendingDestructive] = useState<VerifyStatus | null>(null);
  const [reportOpen, setReportOpen] = useState(false);

  const refresh = useCallback(async () => {
    const detected = await detectEnvironment();
    setEnvironment({ label: ENVIRONMENT_LABEL[detected.environment], summary: detected.summary, raw: detected.environment });
    setResults(loadResults());
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const counts = useMemo(() => {
    const rows = testsByPhase().flatMap((group) => group.tests.map((test) => results[test.id]?.status ?? 'not-run'));
    const count = (status: VerifyStatus) => rows.filter((row) => row === status).length;
    return {
      total: rows.length,
      passed: count('passed'),
      failed: count('failed'),
      blocked: count('blocked'),
      unsupported: count('unsupported'),
      notRun: count('not-run'),
    };
  }, [results]);

  const runAll = async () => {
    setRunning(true);
    try {
      const summary = await runAutomaticTests();
      setResults(loadResults());
      toast(
        `Ran ${summary.ran} automatic checks: ${summary.passed} passed, ${summary.unsupported} unsupported, ${summary.blocked} blocked, ${summary.failed} failed.`,
        summary.failed ? 'error' : 'info',
      );
    } catch (error) {
      toast(error instanceof Error ? error.message : 'The checks could not run.', 'error');
    } finally {
      setRunning(false);
    }
  };

  const runSingle = async (test: VerifyTest) => {
    try {
      const result = await runOne(test.id);
      setResults(loadResults());
      toast(`${test.name}: ${STATUS_LABEL[result.status]}. ${result.result}`, result.status === 'failed' ? 'error' : 'info');
    } catch (error) {
      toast(error instanceof Error ? error.message : 'That check could not run.', 'error');
    }
  };

  const submitManual = (test: VerifyTest, status: VerifyStatus, noteOverride?: string) => {
    if (test.destructive && status === 'passed' && !pendingDestructive) {
      setPendingDestructive(status);
      return;
    }
    const note = noteOverride ?? noteDraft;
    recordManualResult(test.id, status, note.trim() ? note.trim() : null);
    setResults(loadResults());
    setPendingDestructive(null);
    setNoteDraft('');
    setOpenTest(null);
    toast(`Recorded “${STATUS_LABEL[status]}” for ${test.name}.`, status === 'failed' ? 'error' : 'success');
  };

  const exportReport = async (mode: 'copy' | 'download') => {
    const report = buildReport();
    const text = reportAsText(report);
    if (mode === 'copy') {
      try {
        await navigator.clipboard.writeText(text);
        toast('Report copied. It contains no records, names, keys or passphrases.', 'success');
      } catch {
        setReportOpen(true);
      }
      return;
    }
    try {
      const blob = new Blob([text], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `lmru-verification-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.txt`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast('Report saved. Check what it contains before sharing it.', 'success');
    } catch {
      setReportOpen(true);
    }
  };

  const groups = testsByPhase();
  const browserWarning = environment.raw === 'browser';
  const emulatorWarning = environment.raw === 'android-emulator';

  return (
    <div className="screen dv-screen">
      <header className="app-header">
        <button className="icon-btn" aria-label="Back" onClick={() => navigate('profile')}>
          <ArrowLeft size={18} />
        </button>
        <h1 className="screen-title">Device verification</h1>
        <button className="icon-btn" aria-label="Refresh" onClick={() => void refresh()}>
          <RefreshCw size={18} />
        </button>
      </header>

      <div className="screen-body dv-body">
        <section className="card dv-env">
          <div className="dv-env-head">
            <span className="dv-env-icon">
              <Smartphone size={16} />
            </span>
            <div>
              <p className="dv-eyebrow">Running in</p>
              <h2>{environment.label || 'Detecting…'}</h2>
              <p className="dv-env-summary">{environment.summary}</p>
            </div>
          </div>

          {(browserWarning || emulatorWarning) && (
            <p className="dv-warning">
              <AlertTriangle size={13} />
              {browserWarning
                ? 'This is a browser, not a phone. Results here can never be reported as physical-device evidence.'
                : 'This is an emulator. Android Keystore, biometrics and notification delivery are not real here.'}
            </p>
          )}

          <div className="dv-counts">
            <span className="dv-count dv-passed">{counts.passed} passed</span>
            <span className="dv-count dv-failed">{counts.failed} failed</span>
            <span className="dv-count dv-blocked">{counts.blocked} blocked</span>
            <span className="dv-count dv-unsupported">{counts.unsupported} unsupported</span>
            <span className="dv-count">{counts.notRun} not run</span>
            <span className="dv-count dv-total">of {TOTAL_TESTS}</span>
          </div>

          <div className="dv-actions">
            <Button onClick={() => void runAll()} disabled={running}>
              {running ? <Loader2 size={14} className="spin" /> : <PlayCircle size={14} />}
              {running ? 'Running…' : `Run ${AUTO_TESTS.length} automatic checks`}
            </Button>
            <Button variant="secondary" onClick={() => void exportReport('copy')}>
              <Copy size={14} /> Copy report
            </Button>
            <Button variant="secondary" onClick={() => void exportReport('download')}>
              <Download size={14} /> Save report
            </Button>
          </div>

          <p className="dv-note">
            Automatic checks ask the native bridge on this phone. The {TOTAL_TESTS - AUTO_TESTS.length} human checks stay
            “Not run” until you record what you saw — nothing is marked passed because a native method exists.
          </p>
        </section>

        {groups.map((group) => {
          const collapsed = openPhase !== group.phase;
          const groupResults = group.tests.map((test) => results[test.id]?.status ?? 'not-run');
          const done = groupResults.filter((status) => status !== 'not-run').length;
          return (
            <section className="card dv-group" key={group.phase}>
              <button className="dv-group-head" onClick={() => setOpenPhase(collapsed ? group.phase : null)}>
                <div>
                  <h3>{PHASE_LABEL[group.phase as keyof typeof PHASE_LABEL] ?? group.phase}</h3>
                  <p>
                    {done}/{group.tests.length} recorded · {group.tests.filter((test) => test.mode === 'auto').length} automatic
                  </p>
                </div>
                {collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
              </button>

              {!collapsed && (
                <ul className="dv-list">
                  {group.tests.map((test) => {
                    const result = results[test.id];
                    const status: VerifyStatus = result?.status ?? 'not-run';
                    return (
                      <li key={test.id} className="dv-row">
                        <button className="dv-row-main" onClick={() => { setOpenTest(test); setNoteDraft(result?.note ?? ''); }}>
                          <span className={statusClass(status)}>
                            {STATUS_ICON[status]} {STATUS_LABEL[status]}
                          </span>
                          <span className="dv-row-title">
                            {test.name}
                            {test.destructive && <span className="dv-flag">changes data</span>}
                            {test.mode === 'auto' && <span className="dv-flag auto">automatic</span>}
                          </span>
                          <span className="dv-row-desc">{test.description}</span>
                          {result && (
                            <span className="dv-row-result">
                              {result.result}
                              {result.at ? ` · ${when(result.at)} · ${result.source === 'user' ? 'you reported' : 'bridge answer'}` : ''}
                            </span>
                          )}
                          {result?.error && <span className="dv-row-error">{result.error}</span>}
                        </button>
                        {test.mode === 'auto' && (
                          <button className="dv-run" onClick={() => void runSingle(test)} aria-label={`Run ${test.name}`}>
                            <PlayCircle size={14} /> Run
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          );
        })}

        <section className="card dv-withheld">
          <h3>What the report never contains</h3>
          <ul>
            <li>Memory, task, reminder or document text</li>
            <li>Contact names, numbers or email addresses</li>
            <li>Recordings or transcripts</li>
            <li>Passphrases, backup passwords or encryption keys</li>
            <li>File names or device paths</li>
          </ul>
          <p className="dv-note">
            {DESTRUCTIVE_TESTS.length} tests can change data. They are marked, and the app asks before recording one —
            take a backup first.
          </p>
          <Button
            variant="secondary"
            onClick={() => {
              clearResults();
              setResults({});
              toast('Verification results cleared. Your records were not touched.', 'info');
            }}
          >
            <Trash2 size={14} /> Clear recorded results
          </Button>
        </section>
      </div>

      {/* ---------------- one test ---------------- */}
      <Sheet open={Boolean(openTest)} onClose={() => setOpenTest(null)} title={openTest?.name ?? ''}>
        {openTest && (
          <div className="dv-detail">
            <div className="dv-detail-head">
              <span className={statusClass(results[openTest.id]?.status ?? 'not-run')}>
                {STATUS_ICON[results[openTest.id]?.status ?? 'not-run']}{' '}
                {STATUS_LABEL[results[openTest.id]?.status ?? 'not-run']}
              </span>
              {openTest.permission && <span className="dv-flag">permission: {openTest.permission}</span>}
              {openTest.destructive && <span className="dv-flag danger">changes data</span>}
            </div>
            <p className="dv-detail-desc">{openTest.description}</p>

            {openTest.steps && (
              <ol className="dv-steps">
                {openTest.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            )}
            {openTest.expected && (
              <p className="dv-expected">
                <strong>Should happen:</strong> {openTest.expected}
              </p>
            )}

            {openTest.mode === 'auto' ? (
              <div className="dv-auto-box">
                <Button onClick={() => { void runSingle(openTest); }}>
                  <PlayCircle size={14} /> Run this check
                </Button>
                <p className="dv-note">This one is answered by the bridge, not by you — it cannot be marked by hand.</p>
              </div>
            ) : (
              <div className="dv-manual">
                <label className="dv-note-label" htmlFor="dv-note">
                  What did you see? (optional, included in the report)
                </label>
                <textarea
                  id="dv-note"
                  className="dv-note-input"
                  rows={3}
                  value={noteDraft}
                  onChange={(event) => setNoteDraft(event.target.value)}
                  placeholder="For example: notification arrived at 14:32 with no text on the lock screen."
                />

                {openTest.destructive && (
                  <p className="dv-warning small">
                    <AlertTriangle size={13} />
                    This test can change or delete data. Take a backup first (Profile → Security → Export backup).
                  </p>
                )}

                <div className="dv-verdicts">
                  {MANUAL_STATUSES.map((status) => (
                    <button
                      key={status}
                      className={`dv-verdict ${status}`}
                      onClick={() => submitManual(openTest, status)}
                    >
                      {STATUS_ICON[status]} {STATUS_LABEL[status]}
                    </button>
                  ))}
                </div>
                <p className="dv-note">
                  Recording a verdict writes only the status, your note and the time. It never touches your records.
                </p>
              </div>
            )}

            {results[openTest.id]?.at && (
              <p className="dv-note">
                Last recorded {when(results[openTest.id].at)} ·{' '}
                {results[openTest.id].source === 'user' ? 'reported by you' : 'answered by the bridge'} ·{' '}
                {results[openTest.id].environment}
              </p>
            )}
          </div>
        )}
      </Sheet>

      {/* ---------------- destructive confirmation ---------------- */}
      <Sheet
        open={pendingDestructive !== null}
        onClose={() => setPendingDestructive(null)}
        title="This test can change data"
      >
        <div className="dv-detail">
          <p className="dv-warning">
            <AlertTriangle size={14} />
            {openTest?.name} rotates keys or deletes records. Only mark it passed if you took a backup and saw every record
            come back.
          </p>
          <div className="dv-actions">
            <Button
              onClick={() => {
                if (openTest) submitManual(openTest, 'passed', `${noteDraft} (backup taken first)`);
              }}
            >
              <CheckCircle2 size={14} /> I took a backup — record “Passed”
            </Button>
            <Button variant="secondary" onClick={() => setPendingDestructive(null)}>
              Cancel
            </Button>
          </div>
        </div>
      </Sheet>

      {/* ---------------- clipboard fallback ---------------- */}
      <Sheet open={reportOpen} onClose={() => setReportOpen(false)} title="Report">
        <div className="dv-detail">
          <p className="dv-note">Copy this text into wherever you are reporting the result.</p>
          <textarea
            className="dv-report-text"
            readOnly
            rows={14}
            value={reportAsText(buildReport())}
            onFocus={(event) => event.currentTarget.select()}
          />
        </div>
      </Sheet>
    </div>
  );
}
