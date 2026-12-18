/**
 * Transcript review.
 *
 * The screen where a recording becomes something the user actually owns. It keeps
 * three things visually separate, because conflating them is how a speech
 * recogniser's mistake becomes a "fact":
 *
 *   1. **The transcript** — what the engine heard, with its timestamps, editable
 *      and deletable one part at a time.
 *   2. **The corrections** — the user's own words, marked as such everywhere.
 *   3. **The proposals** — rule-based extractions from the approved text, each with
 *      the exact quote it came from, and nothing saved until the user approves.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  AudioLines,
  Check,
  Clock,
  Loader2,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Search,
  ShieldOff,
  ShieldCheck,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { Header } from '../components/chrome';
import '../audio.css';
import { Button, Sheet } from '../components/ui';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { formatClock } from '../services/audio';
import type { AudioRecord, TranscriptSegment, VoiceProposal } from '../services/audio/types';

export default function TranscriptDetail() {
  const { goBack, selectedAudioId, transcriptSeekMs, toast } = useApp();
  const audioId = selectedAudioId ?? '';
  const [record, setRecord] = useState<AudioRecord | null>(null);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [proposals, setProposals] = useState<VoiceProposal[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [progressLine, setProgressLine] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [seekMs, setSeekMs] = useState<number | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const load = useCallback(async () => {
    if (!audioId) return;
    await services.audio.init();
    const found = services.audio.get(audioId);
    setRecord(found);
    const rows = services.audio.segments(audioId).filter((row) => row.status !== 'deleted');
    setSegments(rows);
    const extracted = services.audio.proposals(audioId);
    setProposals(extracted);
    setSelected(new Set(extracted.filter((proposal) => proposal.selected).map((proposal) => proposal.id)));
    const blob = await services.audio.originalUrl(audioId);
    setAudioUrl(blob);
  }, [audioId]);

  useEffect(() => {
    void load();
    const stop = services.audio.onChange(() => void load());
    const stopProgress = services.audio.progress((state) => {
      if (state.audioId !== audioId) return;
      setProgressLine(state.message);
      if (state.status === 'done' || state.status === 'failed' || state.status === 'cancelled') {
        void load();
      }
    });
    return () => {
      stop();
      stopProgress();
    };
  }, [audioId, load]);

  useEffect(() => {
    if (transcriptSeekMs !== null) setSeekMs(transcriptSeekMs);
  }, [transcriptSeekMs]);

  const searchable = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return segments;
    return segments.filter((row) => (row.correctedText ?? row.text).toLowerCase().includes(needle));
  }, [segments, query]);

  const usable = segments.filter((row) => row.status === 'recognised');
  const failed = segments.filter((row) => row.status === 'failed');
  const progress = record?.progress ?? 0;
  const running = record ? services.audio.busy(record.id) : false;
  const selectedProposals = proposals.filter((proposal) => selected.has(proposal.id));

  const playFrom = (ms: number) => {
    setSeekMs(ms);
    if (!audioRef.current) {
      toast(
        record?.keepsOriginal
          ? 'The audio has not loaded yet.'
          : 'This recording’s original audio is not kept on the device, so it cannot be played here.',
        'info',
      );
      return;
    }
    audioRef.current.currentTime = ms / 1000;
    void audioRef.current.play().catch(() => {
      toast('Playback was blocked by the browser. Tap play in the audio bar.', 'info');
    });
  };

  const saveEdit = async (segmentId: string) => {
    await services.audio.setSegmentText(audioId, segmentId, draft);
    setEditing(null);
    await load();
    toast('Correction saved. Memories will use your words.', 'success');
  };

  const approve = async () => {
    if (!record) return;
    setBusy(true);
    try {
      const result = await services.audio.approve(audioId, {
        proposals: selectedProposals,
        mode: 'per-proposal',
      });
      if (!result) {
        toast('This recording is no longer in the library.', 'error');
        return;
      }
      if (result.memories.length === 0) {
        toast(result.skipped[0] ?? 'Nothing was selected, so no memory was created.', 'info');
      } else {
        toast(
          `${result.memories.length} memor${result.memories.length === 1 ? 'y' : 'ies'} created from this recording.`,
          'success',
        );
      }
      await load();
    } finally {
      setBusy(false);
    }
  };

  if (!record) {
    return (
      <div className="screen">
        <Header title="Transcript" onBack={() => goBack()} showNotifications={false} />
        <div className="screen-body">
          <p className="subtle">That recording is no longer in the library.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="screen audio-detail">
      <Header title={record.title} onBack={() => goBack()} showNotifications={false} />

      <div className="screen-body">
        <section className="doc-hero is-compact">
          <span className="doc-hero-icon">
            <AudioLines size={18} />
          </span>
          <div>
            <h2>{record.fileName}</h2>
            <p className="subtle">
              {record.info.label} ·{' '}
              {record.info.durationSeconds !== null
                ? formatClock(record.info.durationSeconds * 1000)
                : 'duration unknown'}
              {record.transcribed ? ' · transcribed on this device' : ' · not transcribed yet'}
            </p>
          </div>
        </section>

        {/* ---------- playback ---------- */}
        {audioUrl ? (
          <audio ref={audioRef} src={audioUrl} controls className="audio-player" data-testid="audio-player" />
        ) : (
          <p className="subtle doc-hint" data-testid="audio-no-player">
            The original audio is not stored on this device (that is the default), so transcript timestamps
            cannot be played back here. The transcript itself is complete and searchable.
          </p>
        )}

        {/* ---------- engine / progress ---------- */}
        <section className="doc-card is-quiet" data-testid="transcript-engine">
          <div className="doc-card-head">
            <ShieldCheck size={15} />
            <h3>{running ? 'Transcribing on this device' : 'How this transcript was produced'}</h3>
          </div>
          {running ? (
            <>
              <div className="audio-progress">
                <span style={{ width: `${progress}%` }} />
              </div>
              <p className="subtle">{progressLine ?? `Working… ${progress}%`}</p>
              <div className="doc-actions">
                <button className="doc-chip" type="button" onClick={() => services.audio.pause(audioId)}>
                  <Pause size={11} /> Pause
                </button>
                <button className="doc-chip" type="button" onClick={() => services.audio.resume(audioId)}>
                  <Play size={11} /> Resume
                </button>
                <button className="doc-chip" type="button" onClick={() => void services.audio.cancel(audioId)}>
                  <X size={11} /> Cancel
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="doc-hint">
                {record.info.decodeMethod === 'wav-pcm'
                  ? 'WAV (16-bit PCM) decoded in the app, then recognised by the on-device engine.'
                  : 'Decoded with the device’s own codec, then recognised by the on-device engine.'}
              </p>
              <p className="subtle">
                Language: {segments[0]?.language ?? 'not loaded'} (the model that was loaded — not a detection
                result). Confidence:{' '}
                {segments.some((row) => row.confidence !== null)
                  ? 'reported by the engine per part'
                  : 'not reported by this engine, so none is shown'}.
              </p>
              <div className="doc-actions">
                <button
                  className="doc-chip"
                  type="button"
                  onClick={async () => {
                    setBusy(true);
                    const result = await services.audio.transcribe(audioId, { reprocess: true });
                    setBusy(false);
                    if (!result.ok) toast(result.reason ?? 'Transcription could not start.', 'error');
                    await load();
                  }}
                  disabled={busy}
                  data-testid="transcript-reprocess"
                >
                  <RefreshCw size={11} /> {record.transcribed ? 'Reprocess' : 'Transcribe now'}
                </button>
                {failed.length > 0 && (
                  <button
                    className="doc-chip"
                    type="button"
                    onClick={async () => {
                      const result = await services.audio.retryFailed(audioId);
                      if (!result.ok) toast(result.reason ?? 'Those parts could not be retried.', 'error');
                      await load();
                    }}
                    data-testid="transcript-retry"
                  >
                    <RefreshCw size={11} /> Retry {failed.length} failed part{failed.length === 1 ? '' : 's'}
                  </button>
                )}
              </div>
            </>
          )}
        </section>

        {/* ---------- transcript ---------- */}
        <section className="doc-group" data-testid="transcript-parts">
          <div className="row-between">
            <h3>
              Transcript · {usable.length} part{usable.length === 1 ? '' : 's'}
            </h3>
            <span className="subtle">
              {usable.filter((row) => row.correctedText).length} corrected by you
            </span>
          </div>

          <label className="audio-search">
            <Search size={14} />
            <input
              type="search"
              placeholder="Search inside this transcript"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              data-testid="transcript-search"
            />
          </label>

          {searchable.length === 0 ? (
            <p className="subtle">
              {segments.length === 0
                ? 'This recording has not been transcribed. Use “Transcribe now” above.'
                : 'Nothing in this transcript matches that search.'}
            </p>
          ) : (
            <ul className="transcript-list">
              {searchable.map((row) => {
                const text = row.correctedText ?? row.text;
                const highlighted = seekMs !== null && seekMs >= row.startMs && seekMs < row.endMs;
                return (
                  <li
                    key={row.id}
                    className={`transcript-row ${highlighted ? 'is-current' : ''} ${row.status === 'failed' ? 'is-failed' : ''}`}
                    data-segment-id={row.id}
                  >
                    <button
                      className="transcript-time"
                      type="button"
                      onClick={() => playFrom(row.startMs)}
                      title={audioUrl ? 'Play from here' : 'The original audio is not stored'}
                      data-testid="transcript-play-from"
                    >
                      <Clock size={11} /> {formatClock(row.startMs)}
                    </button>
                    <div className="transcript-body">
                      {row.status === 'failed' ? (
                        <p className="transcript-failed">
                          <AlertTriangle size={12} /> This part could not be recognised
                          {row.error ? `: ${row.error}` : '.'}
                        </p>
                      ) : editing === row.id ? (
                        <>
                          <textarea
                            className="doc-text-edit"
                            value={draft}
                            onChange={(event) => setDraft(event.target.value)}
                            rows={3}
                            aria-label="Corrected text"
                          />
                          <div className="doc-actions">
                            <button className="doc-chip" type="button" onClick={() => void saveEdit(row.id)}>
                              <Check size={11} /> Save correction
                            </button>
                            <button className="doc-chip" type="button" onClick={() => setEditing(null)}>
                              Cancel
                            </button>
                            {row.correctedText && (
                              <button
                                className="doc-chip"
                                type="button"
                                onClick={() => void services.audio.setSegmentText(audioId, row.id, '').then(load)}
                              >
                                Use the original words
                              </button>
                            )}
                          </div>
                        </>
                      ) : (
                        <>
                          <p className="transcript-text">{text || '(no speech recognised in this part)'}</p>
                          {row.correctedText && (
                            <p className="subtle transcript-original">
                              Engine text: “{row.text}” — you replaced it.
                            </p>
                          )}
                          <div className="transcript-actions">
                            <button
                              className="doc-link"
                              type="button"
                              onClick={() => {
                                setEditing(row.id);
                                setDraft(text);
                              }}
                              data-testid="transcript-edit"
                            >
                              <Pencil size={11} /> Correct
                            </button>
                            <button
                              className="doc-link is-danger"
                              type="button"
                              onClick={() => void services.audio.deleteSegment(audioId, row.id).then(load)}
                              data-testid="transcript-delete-part"
                            >
                              <Trash2 size={11} /> Delete part
                            </button>
                            {row.confidence !== null && (
                              <span className="transcript-confidence">{row.confidence}% engine confidence</span>
                            )}
                          </div>
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* ---------- proposals ---------- */}
        <section className="doc-group" data-testid="voice-proposals">
          <div className="row-between">
            <h3>What could become a memory</h3>
            <span className="subtle">
              {selectedProposals.length} selected of {proposals.length}
            </span>
          </div>
          {proposals.length === 0 ? (
            <p className="subtle">
              Nothing was extracted. Proposals come from rules over the recognised words, so a transcript with
              no tasks, dates or decisions produces none — nothing is invented to fill the list.
            </p>
          ) : (
            <ul className="proposal-list">
              {proposals.map((proposal) => (
                <li key={proposal.id} className={`proposal-row ${proposal.needsReview ? 'needs-review' : ''}`}>
                  <label className="proposal-select">
                    <input
                      type="checkbox"
                      checked={selected.has(proposal.id)}
                      onChange={(event) =>
                        setSelected((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(proposal.id);
                          else next.delete(proposal.id);
                          return next;
                        })
                      }
                      data-testid="proposal-select"
                    />
                    <span>
                      <em className={`proposal-kind ${proposal.kind}`}>{proposal.kind}</em>{' '}
                      {proposal.text}
                    </span>
                  </label>
                  <p className="proposal-quote">
                    “{proposal.quote}” · {formatClock(proposal.startMs)}–{formatClock(proposal.endMs)}
                  </p>
                  {proposal.needsReview && (
                    <p className="proposal-review">
                      <AlertTriangle size={11} /> {proposal.reviewReason}
                    </p>
                  )}
                  <p className="subtle">
                    {proposal.method}
                    {proposal.confidence !== null ? ` · ${proposal.confidence}% rule score` : ' · not scored'}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* ---------- approve ---------- */}
        <section className="doc-save" data-testid="transcript-approve-bar">
          <Button onClick={() => void approve()} disabled={busy || selectedProposals.length === 0}>
            {busy
              ? 'Saving…'
              : `Approve ${selectedProposals.length} memor${selectedProposals.length === 1 ? 'y' : 'ies'}`}
          </Button>
          <p className="subtle">
            Nothing on this screen is a memory yet. Approving creates one memory per selected proposal, each
            with the recording, the timestamp and the exact words attached.
          </p>
          {record.memoryIds.length > 0 && (
            <p className="subtle" data-testid="transcript-memories">
              <Check size={12} /> {record.memoryIds.length} memor
              {record.memoryIds.length === 1 ? 'y' : 'ies'} already created from this recording.
            </p>
          )}
        </section>

        <section className="doc-card is-quiet">
          <h3>Controls</h3>
          <button
            className="doc-link"
            type="button"
            onClick={() => {
              void services.audio.exclude(audioId, !record.excluded).then(() => void load());
              toast(
                record.excluded ? 'Searchable by Ask AI again.' : 'Excluded from Ask AI search.',
                'info',
              );
            }}
          >
            {record.excluded ? <Check size={12} /> : <ShieldOff size={12} />}
            {record.excluded ? 'Include in Ask AI search' : 'Exclude from Ask AI search'}
          </button>
          <button
            className="doc-link is-danger"
            type="button"
            onClick={() => {
              void services.audio.deleteTranscript(audioId).then(() => void load());
              toast('Transcript deleted. The recording record stays.', 'info');
            }}
            data-testid="transcript-delete-all"
          >
            <Trash2 size={12} /> Delete the transcript
          </button>
          <button className="doc-link is-danger" type="button" onClick={() => setConfirmDelete(true)}>
            <Trash2 size={12} /> Remove this recording
          </button>
        </section>
      </div>

      <Sheet open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Remove this recording?">
        <p>
          The record, its transcript, its stored audio (if any) and its extracted proposals are deleted from
          this device. Memories you already approved stay in your library.
        </p>
        <div className="doc-sheet-actions">
          <Button
            variant="danger"
            onClick={async () => {
              await services.audio.remove(audioId, { deleteMemories: false });
              setConfirmDelete(false);
              toast('Recording removed. Approved memories were kept.', 'info');
              goBack();
            }}
          >
            Remove it
          </Button>
          <Button variant="secondary" onClick={() => setConfirmDelete(false)}>
            <X size={13} /> Keep it
          </Button>
        </div>
      </Sheet>

      <p className="subtle doc-footer">
        <Wand2 size={11} /> Proposals are rule-based over the transcript text. They are suggestions for you to
        approve, never facts.
      </p>
      {running && (
        <p className="subtle doc-footer">
          <Loader2 size={11} className="spin" /> Transcription continues while this screen is open.
        </p>
      )}
    </div>
  );
}
