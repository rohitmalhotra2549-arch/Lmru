/**
 * The audio library — import, record, and see what is actually transcribed.
 *
 * The screen is deliberately honest about state: a recording that cannot be
 * decoded says so on its row, a file with no engine says why, and a transcript in
 * progress shows the chunk it is on rather than an indeterminate spinner.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AudioLines,
  CircleStop,
  Download,
  FileAudio,
  Loader2,
  Mic,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Upload,
} from 'lucide-react';
import { Header } from '../components/chrome';
import '../audio.css';
import { Button, Sheet } from '../components/ui';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { formatClock } from '../services/audio';
import type { AudioRecord } from '../services/audio/types';
import type { TranscriptionCapability } from '../services/native/transcription';
import { audioCaptureBridge } from '../services/native/audio';
import { isAndroidShell } from '../services/native/bridge';

export default function AudioLibrary() {
  const { goBack, navigate, openTranscript, toast } = useApp();
  const [records, setRecords] = useState<AudioRecord[]>([]);
  const [caps, setCaps] = useState<TranscriptionCapability | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [modelSheet, setModelSheet] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<Record<string, string>>({});
  const [recording, setRecording] = useState<{
    sessionId: string;
    elapsedMs: number;
    paused: boolean;
    level: number;
  } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const pollRef = useRef<number | null>(null);

  const reload = useCallback(() => setRecords(services.audio.list()), []);

  useEffect(() => {
    let alive = true;
    void services.audio.init().then(() => alive && reload());
    void services.audio.capability().then((next) => alive && setCaps(next));
    const stop = services.audio.onChange(reload);
    const stopProgress = services.audio.progress((state) => {
      setProgress((current) => ({
        ...current,
        [state.audioId]: state.message,
      }));
      if (state.status === 'done' || state.status === 'failed') reload();
    });
    return () => {
      alive = false;
      stop();
      stopProgress();
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, [reload]);

  const engineLine = useMemo(() => {
    if (!caps) return 'Checking the on-device engine…';
    if (!caps.available) return caps.reason ?? 'No offline speech engine in this build.';
    if (!caps.modelReady) return 'Engine present. No speech model installed yet.';
    return `Ready · ${caps.installedLanguages.join(', ')}`;
  }, [caps]);

  const startImport = async () => {
    if (importing) return;
    if (!isAndroidShell()) {
      inputRef.current?.click();
      return;
    }
    setImporting(true);
    setNotice(null);
    try {
      const result = await services.audio.importViaPicker();
      setNotice(
        result.failed.length > 0
          ? `${result.failed.length} file(s) could not be read: ${result.failed[0].reason}`
          : result.imported === 0
            ? (result.reasons[0] ?? 'Nothing was added.')
            : `${result.imported} recording${result.imported === 1 ? '' : 's'} added.`,
      );
      reload();
    } finally {
      setImporting(false);
    }
  };

  const onPickFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setImporting(true);
    try {
      const result = await services.audio.addFiles(Array.from(files));
      setNotice(
        result.imported === 0
          ? (result.reasons[0] ?? result.failed[0]?.reason ?? 'Nothing was added.')
          : `${result.imported} recording${result.imported === 1 ? '' : 's'} added.`,
      );
      reload();
    } finally {
      setImporting(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const beginRecording = async () => {
    const permission = await audioCaptureBridge.requestPermission();
    if (!permission.ok) {
      toast(permission.error.message, 'error');
      return;
    }
    const started = await audioCaptureBridge.start();
    if (!started.ok) {
      toast(started.error.message, 'error');
      return;
    }
    setRecording({ sessionId: started.data.sessionId, elapsedMs: 0, paused: false, level: 0 });
    pollRef.current = window.setInterval(async () => {
      const status = await audioCaptureBridge.status(started.data.sessionId);
      if (status.ok) {
        setRecording({
          sessionId: started.data.sessionId,
          elapsedMs: status.data.elapsedMs,
          paused: status.data.paused,
          level: status.data.level,
        });
      }
    }, 250);
  };

  const stopRecording = async () => {
    if (!recording) return;
    if (pollRef.current) window.clearInterval(pollRef.current);
    const sessionId = recording.sessionId;
    setRecording(null);
    const stopped = await audioCaptureBridge.stop(sessionId);
    if (!stopped.ok || !stopped.data.filePath) {
      toast('That recording could not be saved.', 'error');
      return;
    }
    const record = await services.audio.addRecording({
      filePath: stopped.data.filePath,
      durationMs: stopped.data.durationMs,
      sizeBytes: stopped.data.sizeBytes,
    });
    reload();
    if (record) toast('Recording saved. Transcribe it when you are ready.', 'success');
  };

  const cancelRecording = async () => {
    if (!recording) return;
    if (pollRef.current) window.clearInterval(pollRef.current);
    await audioCaptureBridge.discard(recording.sessionId);
    setRecording(null);
    toast('Recording discarded. Nothing was saved.', 'info');
  };

  const togglePause = async () => {
    if (!recording) return;
    if (recording.paused) await audioCaptureBridge.resume(recording.sessionId);
    else await audioCaptureBridge.pause(recording.sessionId);
  };

  const installModel = async (language: string) => {
    setInstalling(true);
    try {
      const result = await services.audio.installModel(language);
      if (result.ok) {
        toast(`${result.data.label} model installed on this device.`, 'success');
        setCaps(await services.audio.capability());
        setModelSheet(false);
      } else {
        toast(result.error.message, 'error');
      }
    } finally {
      setInstalling(false);
    }
  };

  const transcribe = async (record: AudioRecord) => {
    const result = await services.audio.transcribe(record.id);
    if (!result.ok) {
      setNotice(result.reason ?? 'That recording could not be transcribed.');
      if (result.needs === 'install-model') setModelSheet(true);
    } else {
      toast('Transcribing on this device. You can pause or cancel any time.', 'info');
    }
    reload();
  };

  return (
    <div className="screen audio-screen">
      <Header title="Voice & Audio" onBack={() => goBack()} showNotifications={false} />
      <div className="screen-body">
        <section className="doc-hero">
          <span className="doc-hero-icon">
            <AudioLines size={20} />
          </span>
          <div>
            <h2>Recordings you can search</h2>
            <p className="subtle">
              Import or record audio, transcribe it on this device, then turn what was said into memories you
              approve.
            </p>
          </div>
        </section>

        <div className="doc-actions">
          <Button onClick={() => void startImport()} disabled={importing} data-testid="audio-import">
            <Upload size={15} /> {importing ? 'Reading…' : 'Import audio'}
          </Button>
          {!recording ? (
            <Button variant="secondary" onClick={() => void beginRecording()} data-testid="audio-record">
              <Mic size={15} /> Record
            </Button>
          ) : (
            <Button variant="secondary" onClick={() => void togglePause()} data-testid="audio-pause">
              {recording.paused ? <Play size={15} /> : <Pause size={15} />}
              {recording.paused ? 'Resume' : 'Pause'}
            </Button>
          )}
          <input
            ref={inputRef}
            type="file"
            multiple
            hidden
            accept=".wav,.mp3,.m4a,.aac,.ogg,.opus,.flac,.3gp,.amr,audio/*"
            onChange={(event) => void onPickFiles(event.target.files)}
            data-testid="audio-input"
          />
        </div>

        {recording && (
          <section className="doc-card audio-recording" data-testid="audio-recording">
            <div className="row-between">
              <strong>
                <CircleStop size={14} /> Recording · {formatClock(recording.elapsedMs)}
                {recording.paused ? ' (paused)' : ''}
              </strong>
              <div className="audio-recording-actions">
                <button className="doc-chip" type="button" onClick={() => void stopRecording()}>
                  <Square size={11} /> Stop &amp; keep
                </button>
                <button className="doc-chip" type="button" onClick={() => void cancelRecording()}>
                  Cancel
                </button>
              </div>
            </div>
            <div className="audio-meter" aria-hidden>
              <span style={{ width: `${Math.round(recording.level * 100)}%` }} />
            </div>
            <p className="subtle">
              The microphone is open only while this panel is on screen. Audio stays in this app’s private
              storage.
            </p>
          </section>
        )}

        <section className="doc-card is-quiet" data-testid="audio-engine">
          <div className="doc-card-head">
            <ShieldCheck size={15} />
            <h3>On-device engine</h3>
          </div>
          <p className="doc-hint">{engineLine}</p>
          {caps?.available && (
            <p className="subtle">
              {caps.engine} · {caps.wordTimings ? 'word timings' : 'no word timings'} ·{' '}
              {caps.reportsConfidence ? 'confidence from the engine' : 'no confidence reported'}
            </p>
          )}
          {caps?.available && caps.installedLanguages.length === 0 && (
            <button className="doc-link" type="button" onClick={() => setModelSheet(true)} data-testid="audio-install-model">
              <Download size={12} /> Install a speech model
            </button>
          )}
        </section>

        {notice && (
          <div className="doc-notice" role="status">
            <AlertTriangle size={14} /> {notice}
          </div>
        )}

        {records.length === 0 ? (
          <div className="doc-empty">
            <FileAudio size={22} />
            <p>No recordings yet</p>
            <span className="subtle">
              Import an audio file or record something. Nothing is transcribed until you ask for it, and
              nothing becomes a memory until you approve it.
            </span>
          </div>
        ) : (
          <section className="doc-group">
            <h3>{records.length} recording{records.length === 1 ? '' : 's'}</h3>
            <ul className="audio-list">
              {records.map((record) => {
                const busy = services.audio.busy(record.id);
                const line = progress[record.id] ?? record.reason;
                return (
                  <li key={record.id} className="audio-row" data-audio-id={record.id}>
                    <button className="audio-row-main" onClick={() => openTranscript(record.id)}>
                      <span className="audio-row-title">{record.title}</span>
                      <span className="subtle audio-row-meta">
                        {record.info.label} ·{' '}
                        {record.info.durationSeconds !== null
                          ? formatClock(record.info.durationSeconds * 1000)
                          : 'duration unknown'}
                        {record.transcribed ? ' · transcribed' : ''}
                        {record.memoryIds.length > 0 ? ` · ${record.memoryIds.length} memories` : ''}
                      </span>
                      {line && <span className="subtle audio-row-note">{line}</span>}
                    </button>
                    {busy ? (
                      <span className="audio-row-state" data-testid="audio-progress">
                        <Loader2 size={13} className="spin" /> {record.progress}%
                      </span>
                    ) : (
                      <button
                        className="doc-chip"
                        type="button"
                        onClick={() => void transcribe(record)}
                        disabled={!record.info.decodable}
                        data-testid="audio-transcribe"
                      >
                        {record.transcribed ? <RefreshCw size={11} /> : <Play size={11} />}
                        {record.transcribed ? 'Reprocess' : 'Transcribe'}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section className="doc-group">
          <h3>Storage</h3>
          <button
            className="doc-link"
            type="button"
            onClick={async () => {
              const bundle = await services.audio.exportBundle();
              const blob = new Blob([bundle.json], { type: 'application/json' });
              const url = URL.createObjectURL(blob);
              const anchor = document.createElement('a');
              anchor.href = url;
              anchor.download = bundle.filename;
              anchor.click();
              window.setTimeout(() => URL.revokeObjectURL(url), 4000);
              toast(
                bundle.recordings === 0
                  ? 'There is nothing to export yet.'
                  : `Exported ${bundle.recordings} transcript${bundle.recordings === 1 ? '' : 's'} (text only, no audio).`,
                'info',
              );
            }}
            data-testid="audio-export"
          >
            <Download size={12} /> Export transcripts
          </button>
          <button className="doc-link" type="button" onClick={() => navigate('native')}>
            <ShieldCheck size={12} /> What this build can do
          </button>
        </section>
      </div>

      <Sheet open={modelSheet} onClose={() => setModelSheet(false)} title="Install a speech model?">
        <div className="doc-caps" data-testid="audio-model-sheet">
          <p>
            The engine (Vosk) is already in the app. It needs a language model, which is a one-time download
            straight from the model’s publisher. Nothing is uploaded, and recognition afterwards runs entirely
            on this device.
          </p>
          {(caps?.models ?? []).map((model) => (
            <div key={model.language} className="audio-model-row">
              <div>
                <strong>{model.label}</strong>
                <p className="subtle">
                  {(model.sizeBytes / (1024 * 1024)).toFixed(0)} MB · {model.source}
                </p>
              </div>
              {model.installed ? (
                <em className="src-support">Installed</em>
              ) : (
                <button
                  className="doc-chip"
                  type="button"
                  disabled={installing}
                  onClick={() => void installModel(model.language)}
                  data-testid={`audio-install-${model.language}`}
                >
                  {installing ? 'Installing…' : 'Download & install'}
                </button>
              )}
            </div>
          ))}
          <p className="subtle">
            If you would rather not download anything, audio still imports, plays and is described — it simply
            cannot be transcribed.
          </p>
        </div>
      </Sheet>
    </div>
  );
}
