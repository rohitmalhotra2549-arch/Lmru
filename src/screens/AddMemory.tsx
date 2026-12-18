/**
 * Add memory — a capture chooser followed by a composer for the chosen type.
 *
 * What genuinely works in this environment:
 *  • notes, text information, links, important dates, tags, categories
 *  • document attachments via the system file picker (name/type/size stored)
 *  • photos via the system image picker (downscaled and stored on this device)
 * What does not, and is labelled as such: audio recording, video capture, and
 * anything that would need a server.
 */

import { useRef, useState } from 'react';
import {
  ArrowLeft,
  CalendarHeart,
  Camera,
  FileUp,
  ImagePlus,
  Images,
  Link2,
  Mic,
  NotebookPen,
  Sparkles,
  StickyNote,
  Trash2,
  Type,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Header } from '../components/chrome';
import { Button, DemoNotice, Toggle } from '../components/ui';
import { CATEGORIES } from '../lib/categories';
import { fileToThumbnail, formatBytes } from '../lib/image';
import type { MemoryCategory } from '../types';

type Mode = 'choose' | 'note' | 'text' | 'date' | 'link' | 'document' | 'photo' | 'voice';

const CHOICES: {
  id: Exclude<Mode, 'choose'>;
  label: string;
  hint: string;
  icon: React.ReactNode;
  accent: string;
  tint: string;
}[] = [
  {
    id: 'note',
    label: 'Write a note',
    hint: 'A quick thought, list or reminder to self.',
    icon: <StickyNote size={19} />,
    accent: '#4f7cff',
    tint: 'rgba(79, 124, 255, 0.14)',
  },
  {
    id: 'text',
    label: 'Add text information',
    hint: 'Reference details you want searchable later.',
    icon: <Type size={19} />,
    accent: '#e9edf7',
    tint: 'rgba(233, 237, 247, 0.1)',
  },
  {
    id: 'date',
    label: 'Add an important date',
    hint: 'Birthdays, renewals, deadlines, expiry.',
    icon: <CalendarHeart size={19} />,
    accent: '#fb7185',
    tint: 'rgba(251, 113, 133, 0.14)',
  },
  {
    id: 'link',
    label: 'Save a link',
    hint: 'A page or booking you want to keep.',
    icon: <Link2 size={19} />,
    accent: '#38bdf8',
    tint: 'rgba(56, 189, 248, 0.14)',
  },
  {
    id: 'document',
    label: 'Add a document',
    hint: 'Pick a PDF or file from this device.',
    icon: <FileUp size={19} />,
    accent: '#a78bfa',
    tint: 'rgba(167, 139, 250, 0.14)',
  },
  {
    id: 'photo',
    label: 'Add a photo',
    hint: 'Pick an image from this device.',
    icon: <ImagePlus size={19} />,
    accent: '#60a5fa',
    tint: 'rgba(96, 165, 250, 0.14)',
  },
  {
    id: 'voice',
    label: 'Record a voice note',
    hint: 'Type the transcript — recording is not available yet.',
    icon: <Mic size={19} />,
    accent: '#34d399',
    tint: 'rgba(52, 211, 153, 0.14)',
  },
];

const MODE_DEFAULT_CATEGORY: Record<Exclude<Mode, 'choose'>, MemoryCategory> = {
  note: 'notes',
  text: 'other',
  date: 'dates',
  link: 'notes',
  document: 'documents',
  photo: 'photos',
  voice: 'audio',
};

const MODE_TITLE: Record<Exclude<Mode, 'choose'>, string> = {
  note: 'New note',
  text: 'New information',
  date: 'New important date',
  link: 'Save a link',
  document: 'Add a document',
  photo: 'Add a photo',
  voice: 'New voice note',
};

export default function AddMemory() {
  const { refresh, toast, goBack, addMemorySeed, openVoice, openMemory, openGallery } = useApp();

  // The FAB and shortcuts can open the composer straight into a capture type.
  const seedMode: Mode = addMemorySeed.mode === 'note' || addMemorySeed.mode === 'voice'
    ? addMemorySeed.mode
    : addMemorySeed.mode === 'date'
      ? 'date'
      : addMemorySeed.mode === 'link'
        ? 'link'
        : addMemorySeed.mode === 'document'
          ? 'document'
          : addMemorySeed.mode === 'photo'
            ? 'photo'
            : 'choose';

  // The screen is mounted fresh on every navigation, so the seed only has to
  // be read once — changing it later must not reset the composer mid-edit.
  const [mode, setMode] = useState<Mode>(seedMode);

  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<MemoryCategory>('notes');
  const [tags, setTags] = useState('');
  const [important, setImportant] = useState(false);
  const [memoryDate, setMemoryDate] = useState('');
  const [importantDate, setImportantDate] = useState('');
  const [importantDateLabel, setImportantDateLabel] = useState('Deadline');
  const [url, setUrl] = useState('');
  const [transcript, setTranscript] = useState('');
  const [fileName, setFileName] = useState<string | undefined>();
  const [fileType, setFileType] = useState<string | undefined>();
  const [fileSize, setFileSize] = useState<number | undefined>();
  const [imageUrl, setImageUrl] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const documentInput = useRef<HTMLInputElement>(null);
  const photoInput = useRef<HTMLInputElement>(null);

  const pickMode = (next: Exclude<Mode, 'choose'>) => {
    setMode(next);
    setCategory(MODE_DEFAULT_CATEGORY[next]);
  };

  const handleDocument = (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    setFileType(file.type || 'application/octet-stream');
    setFileSize(file.size);
    if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, ''));
    toast('File reference attached — the file itself stays on this device.', 'info');
  };

  const handlePhoto = async (file: File | undefined) => {
    if (!file) return;
    try {
      const thumb = await fileToThumbnail(file);
      setImageUrl(thumb.dataUrl);
      setFileName(file.name);
      setFileType(file.type || 'image/jpeg');
      setFileSize(file.size);
      if (!title.trim()) setTitle(file.name.replace(/\.[^.]+$/, ''));
      // v1.5: tell the user when a photo is about to eat a serious slice of the
      // local budget, instead of letting the save fail later with a quota error.
      const stored = (await services.backup.health()).approxBytes + thumb.bytes;
      if (stored > 4_000_000) {
        toast(
          `This photo is stored on the device and brings local data to about ${formatBytes(stored)} — close to what browsers usually allow. Export a backup if it matters.`,
          'info',
        );
      } else {
        toast('Photo added and stored on this device.');
      }
    } catch {
      toast('That image could not be read. Try a different file.', 'error');
    }
  };

  const normaliseUrl = (value: string): string | null => {
    const raw = value.trim();
    if (!raw) return null;
    const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    try {
      const parsed = new URL(withScheme);
      return parsed.hostname.includes('.') ? parsed.toString() : null;
    } catch {
      return null;
    }
  };

  const save = async () => {
    if (mode === 'choose') return;

    const cleanTitle = title.trim();
    let saveUrl: string | undefined;

    if (mode === 'link') {
      const valid = normaliseUrl(url);
      if (!valid) {
        toast('Enter a valid link, e.g. example.com/page.', 'error');
        return;
      }
      saveUrl = valid;
    }

    if (!cleanTitle) {
      if (mode === 'link' && saveUrl) {
        // fall back to the domain as a title rather than blocking the save
      } else if (mode === 'photo' && !imageUrl) {
        toast('Choose a photo first.', 'error');
        return;
      } else if (mode === 'document' && !fileName) {
        toast('Choose a file first.', 'error');
        return;
      } else {
        toast('Give your memory a title.', 'error');
        return;
      }
    }

    if (mode === 'voice' && !transcript.trim()) {
      toast('Add the transcript so this memory is searchable.', 'error');
      return;
    }

    // Refuse to duplicate a record that already exists — open it instead.
    const existing = await services.memories
      .findDuplicate?.({ title: cleanTitle, content })
      .catch(() => null);
    if (existing) {
      toast('That memory is already saved — opening it.', 'info');
      goBack();
      openMemory(existing.id);
      return;
    }

    setBusy(true);
    try {
      const fallbackTitle = saveUrl
        ? new URL(saveUrl).hostname.replace(/^www\./, '')
        : fileName ?? 'Untitled memory';

      await services.memories.create({
        title: cleanTitle || fallbackTitle,
        content,
        type:
          mode === 'photo'
            ? 'photo'
            : mode === 'voice'
              ? 'voice'
              : mode === 'link'
                ? 'link'
                : mode === 'date'
                  ? 'event'
                  : 'note',
        category,
        isImportant: important,
        memoryDate: memoryDate ? new Date(`${memoryDate}T09:00:00`).toISOString() : undefined,
        tags: tags
          .split(',')
          .map((t) => t.trim().replace(/^#/, ''))
          .filter(Boolean),
        url: saveUrl,
        transcript: mode === 'voice' ? transcript.trim() : undefined,
        imageUrl: mode === 'photo' ? imageUrl : undefined,
        fileName,
        fileType,
        fileSize,
        importantDate:
          mode === 'date' && importantDate
            ? new Date(`${importantDate}T09:00:00`).toISOString()
            : undefined,
        importantDateLabel: mode === 'date' && importantDate ? importantDateLabel : undefined,
      });
      await refresh();
      toast('Memory saved.');
      goBack();
    } catch {
      toast('Could not save the memory.', 'error');
    } finally {
      setBusy(false);
    }
  };

  /* ---------------- chooser ---------------- */

  if (mode === 'choose') {
    return (
      <div className="screen">
        <Header
          title="Add memory"
          onBack={goBack}
          showNotifications={false}
        />
        <div className="screen-body">
          <div className="chooser-head">
            <h1 className="lib-title">What are you saving?</h1>
            <p className="lib-sub">Pick a type — you can change the category afterwards.</p>
          </div>

          <div className="chooser">
            {/*
              P28 — the entry point to the phone itself. This is NOT the internal
              library: it opens the gallery screen (permission ladder, discovery
              run, picked photos). "Browse library" elsewhere stays LMRU's own
              memories and is untouched by this row.
            */}
            <button
              className="choice choice-gallery"
              data-testid="choice-phone-gallery"
              onClick={() => openGallery('import')}
            >
              <span className="choice-icon" style={{ background: 'rgba(52,211,153,0.14)', color: '#34d399' }}>
                <Images size={19} />
              </span>
              <span className="choice-text">
                <span className="choice-label">Import from phone</span>
                <span className="choice-hint">
                  Pick photos with Android’s picker, or let LMRU list the gallery you allow.
                </span>
              </span>
            </button>
            {CHOICES.map((c) => (
              <button key={c.id} className="choice" onClick={() => pickMode(c.id)}>
                <span className="choice-icon" style={{ background: c.tint, color: c.accent }}>
                  {c.icon}
                </span>
                <span className="choice-text">
                  <span className="choice-label">{c.label}</span>
                  <span className="choice-hint">{c.hint}</span>
                </span>
              </button>
            ))}
          </div>

          <DemoNotice>
            Files you pick stay on this device. “Import from phone” opens the gallery screen, where you
            choose between Android’s picker and a discovery scan you start yourself — nothing is uploaded
            and nothing is scanned from other apps on its own.
          </DemoNotice>
        </div>
      </div>
    );
  }

  /* ---------------- composer ---------------- */

  const isPhoto = mode === 'photo';
  const isDocument = mode === 'document';
  const isVoice = mode === 'voice';
  const isLink = mode === 'link';
  const isDate = mode === 'date';

  return (
    <div className="screen">
      <Header
        title={MODE_TITLE[mode]}
        onBack={() => setMode('choose')}
        showNotifications={false}
      />
      <div className="screen-body">
        <div className="composer-mode">
          <span className="composer-mode-icon">
            {CHOICES.find((c) => c.id === mode)?.icon}
          </span>
          <span>{CHOICES.find((c) => c.id === mode)?.label}</span>
          <button className="composer-change" onClick={() => setMode('choose')}>
            <ArrowLeft size={13} /> Change
          </button>
        </div>

        {isPhoto && (
          <div className="picker-block">
            {imageUrl ? (
              <div className="picker-preview">
                <img src={imageUrl} alt="Selected preview" />
                <button
                  className="picker-remove"
                  onClick={() => {
                    setImageUrl(undefined);
                    setFileName(undefined);
                    setFileType(undefined);
                    setFileSize(undefined);
                  }}
                  aria-label="Remove photo"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ) : (
              <button className="picker-drop" onClick={() => photoInput.current?.click()}>
                <Camera size={22} />
                <strong>Choose a photo</strong>
                <span>Opens your device image picker</span>
              </button>
            )}
            <input
              ref={photoInput}
              type="file"
              accept="image/*"
              hidden
              data-testid="photo-input"
              onChange={(e) => handlePhoto(e.target.files?.[0])}
            />
            {fileName && <p className="field-hint">{fileName} · stored as a thumbnail on this device</p>}
          </div>
        )}

        {isDocument && (
          <div className="picker-block">
            <button className="picker-drop" onClick={() => documentInput.current?.click()}>
              <FileUp size={22} />
              <strong>{fileName ?? 'Choose a file'}</strong>
              <span>
                {fileName
                  ? `${fileType ?? 'file'}${fileSize ? ` · ${formatBytes(fileSize)}` : ''} · reference stored, file not uploaded`
                  : 'PDF, DOCX, TXT and similar — opens your device file picker'}
              </span>
            </button>
            <input
              ref={documentInput}
              type="file"
              hidden
              data-testid="document-input"
              accept=".pdf,.doc,.docx,.txt,.csv,.xlsx,.pptx,application/pdf,text/plain"
              onChange={(e) => handleDocument(e.target.files?.[0])}
            />
            {fileName && (
              <button
                className="picker-clear"
                onClick={() => {
                  setFileName(undefined);
                  setFileType(undefined);
                  setFileSize(undefined);
                }}
              >
                Remove attachment
              </button>
            )}
          </div>
        )}

        {isVoice && (
          <>
            <DemoNotice>
              A voice note saves the transcript only — no audio file is kept. You can record with the
              microphone in the voice assistant, or type the transcript here.
            </DemoNotice>
            <Button variant="secondary" size="sm" onClick={() => openVoice('note')}>
              <Mic size={15} /> Speak it instead
            </Button>
          </>
        )}

        <div className="field">
          <label htmlFor="mem-title">Title</label>
          <input
            id="mem-title"
            className="input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={
              isLink
                ? 'What is this link about?'
                : isDate
                  ? 'What is this date for?'
                  : 'What is this memory about?'
            }
            autoFocus
          />
        </div>

        {isLink && (
          <div className="field">
            <label htmlFor="mem-url">Link</label>
            <input
              id="mem-url"
              className="input"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="example.com/booking"
              inputMode="url"
            />
            <span className="field-hint">Stored as a real link you can open again.</span>
          </div>
        )}

        {isDate && (
          <>
            <div className="field">
              <label htmlFor="mem-important">Date</label>
              <input
                id="mem-important"
                className="input"
                type="date"
                value={importantDate}
                onChange={(e) => setImportantDate(e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="mem-date-label">What happens then?</label>
              <select
                id="mem-date-label"
                className="select"
                value={importantDateLabel}
                onChange={(e) => setImportantDateLabel(e.target.value)}
              >
                <option value="Deadline">Deadline</option>
                <option value="Bill due">Bill due</option>
                <option value="Warranty expires">Warranty expires</option>
                <option value="Renewal">Renewal</option>
                <option value="Birthday">Birthday</option>
                <option value="Appointment">Appointment</option>
                <option value="Departure">Departure</option>
                <option value="Important date">Other</option>
              </select>
            </div>
          </>
        )}

        <div className="field">
          <label htmlFor="mem-content">{isVoice ? 'Transcript' : 'Details'}</label>
          <textarea
            id="mem-content"
            className="textarea"
            value={isVoice ? transcript : content}
            onChange={(e) => (isVoice ? setTranscript(e.target.value) : setContent(e.target.value))}
            placeholder={
              isVoice
                ? 'Type what you would have said…'
                : 'Add the details you want to remember…'
            }
          />
        </div>

        <div className="field">
          <label htmlFor="mem-category">Category</label>
          <select
            id="mem-category"
            className="select"
            value={category}
            onChange={(e) => setCategory(e.target.value as MemoryCategory)}
          >
            {CATEGORIES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="mem-tags">Tags (comma separated)</label>
          <input
            id="mem-tags"
            className="input"
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            placeholder="family, ideas, work"
          />
        </div>

        <div className="field">
          <label htmlFor="mem-date">Memory date (optional)</label>
          <input
            id="mem-date"
            className="input"
            type="date"
            value={memoryDate}
            onChange={(e) => setMemoryDate(e.target.value)}
          />
          <span className="field-hint">When the thing itself happened. Defaults to today.</span>
        </div>

        <div className="setting-row">
          <div className="sr-text">
            <h4>Mark as important</h4>
            <p>Important memories can be filtered and sorted to the top.</p>
          </div>
          <Toggle on={important} onChange={setImportant} label="Mark as important" />
        </div>

        <Button onClick={save} disabled={busy}>
          {busy ? (
            'Saving…'
          ) : (
            <>
              <NotebookPen size={17} /> Save memory
            </>
          )}
        </Button>

        <p className="composer-foot">
          <Sparkles size={12} /> Saved locally on this device. Nothing is synced yet.
        </p>
      </div>
    </div>
  );
}
