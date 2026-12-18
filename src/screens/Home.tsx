/**
 * Home — the assistant's front door.
 *
 * Order of attention:
 *   1. greeting + live date/time + one calm line from the assistant
 *   2. the Ask bar (the primary interaction)
 *   3. today's briefing
 *   4. memory overview
 *   5. recently remembered (with category filters)
 *   6. upcoming & important (tasks completable inline)
 *   7. quick actions
 *
 * All numbers come from locally stored records. Nothing here invents content,
 * claims a connection, or presents sample rows as personal data — seeded rows
 * carry the Demo badge and a "Sample data" source line.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bell, BellRing, Mic, Search } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { LogoMark } from '../components/chrome';
import { Button, DemoNotice, Sheet, initials } from '../components/ui';
import { AskCard } from '../components/home/AskCard';
import { OverviewCards, type OverviewTarget } from '../components/home/OverviewCards';
import { DailyBriefing, type BriefingTarget } from '../components/home/DailyBriefing';
import { RecentlyRemembered } from '../components/home/RecentlyRemembered';
import { UpcomingImportant } from '../components/home/UpcomingImportant';
import { QuickActions, type QuickActionId } from '../components/home/QuickActions';
import { NeedsAttention } from '../components/home/NeedsAttention';
import {
  getSettings as proactiveSettings,
  loadDetections,
  type CommitmentDetection,
  type ProactiveAlert,
} from '../services/proactive';
import { buildAlerts } from '../services/proactive/alerts';
import { syncBriefingAlarm } from '../services/proactive/briefingAlarm';
import { documentDatesFor } from '../services/proactive/docDates';
import { searchableRecords } from '../services/documents/repo';
import { buildDailyBriefing, type DailyBriefing as ProactiveBriefing } from '../services/proactive/briefing';
import {
  activeReminders,
  assistantLine,
  buildBriefing,
  capitalizeFirst,
  computeOverview,
  deadlines as pickDeadlines,
  filterMemories,
  formatClock,
  formatDateLine,
  greetingWord,
  importantItems,
  dueReminders,
  pendingTasks,
  recentlyRemembered,
  upcomingReminders,
  warranties as pickWarranties,
  type MemoryFilter,
} from '../components/home/homeUtils';
import type { SourceState } from '../types';

export default function Home() {
  const {
    user,
    memories,
    reminders,
    tasks,
    unreadCount,
    loading,
    navigate,
    openAddMemory,
    refresh,
    toast,
    openMemory,
    openMemories,
    openAsk,
    openVoice,
    openSources,
    openIntelligence,
    openSearch,
  } = useApp();

  /* ---------------- live clock ---------------- */
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  /* ---------------- supporting data ---------------- */
  // Connected sources come from the real connection manager — the tile is a
  // count of sources that genuinely hold imported records, never a decoration.
  const [sourceStates, setSourceStates] = useState<SourceState[]>([]);
  // v2.2 — proactive slices. Loaded separately so a failure in the detector can
  // never stop Home from rendering the records it already has.
  const [proactiveAlerts, setProactiveAlerts] = useState<ProactiveAlert[]>([]);
  const [suggestionCount, setSuggestionCount] = useState(0);
  const [assistantBriefing, setAssistantBriefing] = useState<ProactiveBriefing | null>(null);
  const [proactiveOff, setProactiveOff] = useState(false);
  const [recentQuestions, setRecentQuestions] = useState<string[]>([]);

  useEffect(() => {
    let alive = true;
    services.connections
      .list()
      .then((s) => alive && setSourceStates(s))
      .catch(() => alive && setSourceStates([]));
    services.search
      .listRecentQuestions()
      .then((q) => alive && setRecentQuestions(q))
      .catch(() => alive && setRecentQuestions([]));
    return () => {
      alive = false;
    };
  }, [memories.length]);

  /* ---------------- local UI state ---------------- */
  const [filter, setFilter] = useState<MemoryFilter>('all');
  const [micOpen, setMicOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  /* ---------------- derived view model ---------------- */
  const overview = useMemo(() => computeOverview(memories, sourceStates), [memories, sourceStates]);
  const briefing = useMemo(
    () => buildBriefing(memories, reminders, tasks, now),
    [memories, reminders, tasks, now],
  );
  const line = useMemo(() => assistantLine(briefing, memories.length), [briefing, memories.length]);

  /* ---------------- proactive (v2.2) ---------------- */
  useEffect(() => {
    let alive = true;
    // The briefing alarm is armed from the settings, never from a scan: this is
    // the only proactive thing that survives the app closing.
    void syncBriefingAlarm().catch(() => undefined);
    (async () => {
      try {
        const settings = proactiveSettings();
        if (!settings.enabled) {
          if (alive) setProactiveOff(true);
          return;
        }
        const detections = loadDetections();
        const docs = (() => {
          try {
            return searchableRecords();
          } catch {
            return [];
          }
        })();
        const nowDate = new Date();
        const alerts = buildAlerts({
          detections,
          tasks,
          reminders,
          docDates: documentDatesFor(docs, nowDate),
          now: nowDate,
        });
        const briefing = buildDailyBriefing({
          memories,
          tasks,
          reminders,
          detections,
          docDates: documentDatesFor(docs, nowDate),
          events: [],
          now: nowDate,
          settings,
        });
        if (!alive) return;
        setProactiveAlerts(alerts);
        setSuggestionCount(
          detections.filter((detection: CommitmentDetection) => detection.status === 'suggested').length,
        );
        setAssistantBriefing(briefing);
      } catch {
        if (alive) {
          setProactiveAlerts([]);
          setSuggestionCount(0);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [memories, reminders, tasks]);

  const recent = useMemo(() => recentlyRemembered(memories, 3), [memories]);
  const filtered = useMemo(() => filterMemories(recent, filter), [recent, filter]);

  // Tasks with a deadline today or already overdue — the work that needs doing.
  const dueTasks = useMemo(() => pendingTasks(tasks, now), [tasks, now]);
  const remindersDue = useMemo(() => dueReminders(reminders, now), [reminders, now]);
  const upcoming = useMemo(() => upcomingReminders(reminders, 3, now), [reminders, now]);
  const important = useMemo(() => importantItems(memories, 120, now), [memories, now]);
  const deadlines = useMemo(() => pickDeadlines(important), [important]);
  const warranties = useMemo(() => pickWarranties(important), [important]);

  // Real profile name, or a neutral greeting — never a name we invented.
  const firstName = user?.name?.trim() ? capitalizeFirst(user.name.trim().split(' ')[0]) : '';

  /* ---------------- actions ---------------- */

  const handleAsk = useCallback(
    (question: string) => {
      openAsk(question);
    },
    [openAsk],
  );

  const handleClearRecent = useCallback(async () => {
    await services.search.clearRecentQuestions();
    setRecentQuestions([]);
    toast('Recent questions cleared.', 'info');
  }, [toast]);

  const openConnect = useCallback(() => {
    openSources();
  }, [openSources]);

  const handleOverview = useCallback(
    (target: OverviewTarget) => {
      if (target === 'sources') {
        openConnect();
        return;
      }
      if (target === 'memories') {
        openMemories();
        return;
      }
      openMemories({ filter: target });
    },
    [openConnect, openMemories],
  );

  const handleBriefing = useCallback(
    (target: BriefingTarget) => {
      if (target === 'memories') {
        openMemories();
        return;
      }
      if (target === 'attention') {
        openMemories({ filter: 'important' });
        return;
      }
      navigate('reminders');
    },
    [navigate, openMemories],
  );

  const completeTask = useCallback(
    async (id: string) => {
      try {
        await services.tasks.complete(id);
        await refresh();
        toast('Task completed');
      } catch {
        toast('That task could not be updated.', 'error');
      }
    },
    [refresh, toast],
  );

  const saveNote = useCallback(async () => {
    if (!noteTitle.trim()) {
      toast('Give the note a title first.', 'error');
      return;
    }
    setSavingNote(true);
    try {
      await services.memories.create({
        title: noteTitle,
        content: noteBody,
        type: 'note',
        tags: [],
      });
      await refresh();
      setNoteOpen(false);
      setNoteTitle('');
      setNoteBody('');
      toast('Note saved to your memories.');
    } catch {
      toast('The note could not be saved.', 'error');
    } finally {
      setSavingNote(false);
    }
  }, [noteTitle, noteBody, refresh, toast]);

  const handleQuickAction = useCallback(
    (id: QuickActionId) => {
      switch (id) {
        case 'memory':
          openAddMemory('choose');
          break;
        case 'reminder':
          navigate('add-reminder');
          break;
        case 'note':
          setNoteOpen(true);
          break;
        case 'voice':
          openVoice('assistant');
          break;
        case 'reminders':
          navigate('reminders');
          break;
        case 'tasks':
          navigate('tasks');
          break;
        case 'source':
          openConnect();
          break;
        case 'intelligence':
          openIntelligence();
          break;
      }
    },
    [navigate, openConnect, openIntelligence],
  );

  /* ---------------- render ---------------- */

  if (loading) return <HomeSkeleton />;

  return (
    <div className="screen home-screen">
      <header className="home-head">
        <div className="home-brand">
          <LogoMark size={36} />
          <span>Let Me Remind You</span>
        </div>
        <div className="home-head-actions">
          <button
            className="icon-btn"
            onClick={openSearch}
            aria-label="Search everything"
            data-nav="search"
          >
            <Search size={18} />
          </button>
          <button
            className="icon-btn"
            onClick={() => navigate('notifications')}
            aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : 'Notifications'}
          >
            <Bell size={18} />
            {unreadCount > 0 && <span className="dot" />}
          </button>
          <button
            className="home-avatar"
            onClick={() => navigate('profile')}
            aria-label="Open profile"
          >
            {initials(user?.name?.trim() || user?.email || '·')}
          </button>
        </div>
      </header>

      <div className="screen-body home-body">
        {/* 1 — greeting */}
        <section className="greet reveal" style={{ ['--i' as string]: 0 }}>
          <h1 className="greet-title">
            {firstName ? (
              <>
                {greetingWord(now)}, <span className="grad">{firstName}</span>
              </>
            ) : (
              greetingWord(now)
            )}
          </h1>
          <div className="greet-meta">
            <span>{formatDateLine(now)}</span>
            <span className="greet-dot" />
            <span className="greet-clock">{formatClock(now)}</span>
          </div>
          <p className="greet-assistant">
            <span className="greet-spark">✦</span>
            {line}
          </p>
        </section>

        {/* 2 — ask */}
        <div className="reveal" style={{ ['--i' as string]: 1 }}>
          <AskCard
            recentQuestions={recentQuestions}
            onSubmit={handleAsk}
            onMic={() => setMicOpen(true)}
            onClearRecent={handleClearRecent}
          />
        </div>

        {/* 3 — briefing */}
        <div className="reveal" style={{ ['--i' as string]: 2 }}>
          <DailyBriefing
            briefing={briefing}
            dateLine="Today at a glance"
            onOpen={handleBriefing}
            onAddMemory={() => openAddMemory('choose')}
          />
        </div>

        {/* 3b — the assistant's slice: what may need attention (v2.2) */}
        <div className="reveal" style={{ ['--i' as string]: 3 }}>
          <NeedsAttention
            alerts={proactiveAlerts}
            suggestions={suggestionCount}
            briefingLine={assistantBriefing && !assistantBriefing.disabled ? assistantBriefing.headline : undefined}
            disabled={proactiveOff}
            onOpen={() => navigate('proactive')}
            onOpenAlert={(alert) => {
              if (alert.evidence?.memoryId) openMemory(alert.evidence.memoryId);
              else navigate('proactive');
            }}
          />
        </div>

        {/* 4 — overview */}
        <div className="reveal" style={{ ['--i' as string]: 3 }}>
          <OverviewCards overview={overview} onOpen={handleOverview} />
        </div>

        {/* 5 — recently remembered */}
        <div className="reveal" style={{ ['--i' as string]: 4 }}>
          <RecentlyRemembered
            memories={filtered}
            filter={filter}
            onFilter={setFilter}
            onOpen={openMemory}
            onSeeAll={() => openMemories()}
            onAdd={() => openAddMemory('choose')}
          />
        </div>

        {/* 6 — upcoming & important */}
        <div className="reveal" style={{ ['--i' as string]: 5 }}>
          <UpcomingImportant
            tasks={dueTasks}
            remindersDue={remindersDue}
            upcoming={upcoming}
            deadlines={deadlines}
            warranties={warranties}
            onCompleteTask={completeTask}
            onOpenTasks={() => navigate('tasks')}
            onOpenReminders={() => navigate('reminders')}
            onOpenMemory={openMemory}
            onAddReminder={() => navigate('add-reminder')}
          />
        </div>

        {/* 7 — quick actions */}
        <div className="reveal" style={{ ['--i' as string]: 6 }}>
          <QuickActions onAction={handleQuickAction} />
        </div>

        {activeReminders(reminders).length === 0 && memories.length === 0 && (
          <div className="empty-sample">
            <DemoNotice>
              Nothing here yet, and nothing is pre-filled. There is no sample library in this build:
              everything you see from now on is something you saved yourself. Nothing is synced or
              scanned on its own.
            </DemoNotice>
          </div>
        )}
      </div>

      {/* ---------- sheets ---------- */}

      <Sheet open={micOpen} onClose={() => setMicOpen(false)} title="Voice input">
        <div className="sheet-illustration">
          <Mic size={26} />
        </div>
        <p className="subtle" style={{ marginBottom: 8 }}>
          Voice input isn’t connected in this build. No microphone permission has been requested and
          nothing is being recorded.
        </p>
        <p className="subtle" style={{ marginBottom: 16, fontSize: 12.5 }}>
          Microphone capture arrives with the native Android phase. You can type your question for now
          — it works exactly the same way.
        </p>
        <div style={{ display: 'flex', gap: 10 }}>
          <Button variant="secondary" style={{ flex: 1 }} onClick={() => setMicOpen(false)}>
            Close
          </Button>
          <Button
            style={{ flex: 1 }}
            onClick={() => {
              setMicOpen(false);
              navigate('ask');
            }}
          >
            Type instead
          </Button>
        </div>
      </Sheet>

      <Sheet open={noteOpen} onClose={() => setNoteOpen(false)} title="Save a note">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="field">
            <label htmlFor="quick-note-title">Title</label>
            <input
              id="quick-note-title"
              className="input"
              value={noteTitle}
              onChange={(e) => setNoteTitle(e.target.value)}
              placeholder="What should I remember?"
              autoFocus
            />
          </div>
          <div className="field">
            <label htmlFor="quick-note-body">Details (optional)</label>
            <textarea
              id="quick-note-body"
              className="textarea"
              style={{ minHeight: 90 }}
              value={noteBody}
              onChange={(e) => setNoteBody(e.target.value)}
              placeholder="Add anything useful…"
            />
          </div>
          <Button onClick={saveNote} disabled={savingNote}>
            <BellRing size={16} /> {savingNote ? 'Saving…' : 'Save note'}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}

/* ---------------- loading skeleton ---------------- */

function HomeSkeleton() {
  return (
    <div className="screen home-screen" aria-busy="true" aria-live="polite">
      <div className="screen-body home-body">
        <div className="skel skel-greet" />
        <div className="skel skel-hero" />
        <div className="skel skel-card" />
        <div className="skel-row-group">
          <div className="skel skel-tile" />
          <div className="skel skel-tile" />
          <div className="skel skel-tile" />
        </div>
        <div className="skel skel-card" />
        <span className="sr-only">Loading your memories…</span>
      </div>
    </div>
  );
}
