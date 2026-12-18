/**
 * Global app state: session, data, navigation, toasts.
 *
 * Screens read/write through this context and the service registry — they
 * never touch storage directly. When Supabase arrives, only the services
 * change; this context stays.
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { services } from '../services';
import { runBootCleanup } from '../services/data/provenance';
import { intelligenceEngine } from '../services';
import { CORRUPTION_EVENT, STORAGE_ERROR_EVENT, hydrateStorage } from '../services/local/storage';
import { bootVault, migrateToEncrypted, interruptedRestore, installAutoLock, readPrefs, applySecureScreen, plaintextRemaining } from '../services/security';
import { backInterceptorCount, closeTopOverlay, decideBack } from '../lib/back';
import type { Memory, MemoryCategory, MemorySource, NotificationItem, Reminder, Task, User } from '../types';

/** All routes in the app. State-based navigation keeps the shell simple. */
export type Route =
  | 'splash'
  | 'onboarding'
  | 'auth'
  | 'home'
  | 'memories'
  | 'memory-category'
  | 'memory-detail'
  | 'add-memory'
  | 'reminders'
  | 'reminder-detail'
  | 'add-reminder'
  | 'tasks'
  | 'voice'
  | 'ask'
  | 'timeline'
  | 'notifications'
  | 'profile'
  | 'settings'
  | 'sources'
  | 'source-detail'
  | 'intelligence'
  | 'graph'
  | 'ai'
  | 'search'
  | 'native'
  | 'data-health'
  | 'documents'
  | 'document-detail'
  | 'audio'
  | 'transcript-detail'
  // v1.9 — connected sources and the schedules they hold.
  | 'contacts'
  | 'calendar'
  // v2.0 — the security, privacy, backup and deletion centre.
  | 'security'
  // v2.2 — the assistant's own screen: briefing, suggestions, alerts.
  | 'proactive'
  // v2.2.1 — the physical-device verification harness (Prompt 25).
  | 'device-verify'
  // v2.4 — the phone gallery: access, discovery, picked photos (Prompt 28).
  | 'gallery';

export type Tab = 'home' | 'memories' | 'ask' | 'timeline' | 'profile';

export interface Toast {
  id: number;
  message: string;
  kind: 'success' | 'info' | 'error';
  /** v1.5: an optional action (e.g. Undo) rendered inside the toast. */
  action?: { label: string; run: () => void };
}

interface AppState {
  route: Route;
  tab: Tab;
  /** Memory id currently open in memory-detail. */
  selectedMemoryId: string | null;
  /** Reminder id currently open in reminder-detail. */
  selectedReminderId: string | null;
  user: User | null;
  memories: Memory[];
  reminders: Reminder[];
  tasks: Task[];
  notifications: NotificationItem[];
  unreadCount: number;
  onboardingDone: boolean;
  toasts: Toast[];
  loading: boolean;
  /** v1.3: false when the browser reports no connection (local features still work). */
  online: boolean;
  /** v1.3: the last storage failure, if this device refused a write. */
  storageHint: string | null;
  dismissStorageHint: () => void;
  /** Filter the Memories screen should open with (set by Profile shortcuts etc.). */
  memoryFilterSeed: { filter: string; query: string; key: number };
  /** Category currently open in the dedicated category view. */
  selectedCategory: MemoryCategory | null;
  /** Capture type the add-memory composer should open with. */
  addMemorySeed: { mode: MemorySource | 'choose'; key: number };
  /** Memory id to pre-select when the add-reminder screen opens. */
  reminderMemorySeed: string | null;
  /** Reminder id the add-reminder screen should edit instead of creating. */
  reminderEditSeed: string | null;
  /** Question the Ask screen should answer immediately (from Home's ask bar). */
  askSeed: { question: string; key: number } | null;
  /** Voice screen entry mode — assistant, a voice note, or a spoken question. */
  voiceSeed: { mode: 'assistant' | 'note' | 'ask'; key: number } | null;
  /** Global Quick Capture sheet. */
  quickCaptureOpen: boolean;
  /** Source id currently open in source-detail. */
  selectedSourceId: string | null;
  /** v1.6: document id currently open in document-detail. */
  selectedDocumentId: string | null;
  /** v1.8: which recording the transcript screen is showing. */
  selectedAudioId: string | null;
  /** Open the intelligence dashboard / knowledge graph. */
  openIntelligence: () => void;
  /** v2.2: the assistant's own screen. */
  openProactive: () => void;
  /** v2.2.1: the device verification harness. */
  openDeviceVerify: () => void;
  /** P28 — the phone gallery (not the internal library). */
  openGallery: (intent?: 'scan' | 'import') => void;
  openGraph: () => void;
  openAi: () => void;
  /** v1.4: the native capability / honesty screen. */
  openNativeStatus: () => void;
  /** v1.5: schema, integrity, quarantine and undo. */
  openDataHealth: () => void;
  /** v1.3: unified search over every record type. */
  openSearch: () => void;
  /** v1.9: contacts import / review screen. */
  openContacts: () => void;
  /** v1.9: calendar selection, sync and memory proposals. */
  openCalendar: () => void;
  /** v1.9: a reminder the notification pointed at, when one arrived. */
  pendingReminderId: string | null;
  clearPendingReminder: () => void;

  navigate: (route: Route) => void;
  setTab: (tab: Tab) => void;
  openMemory: (id: string) => void;
  goBack: () => void;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (name: string, email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  completeOnboarding: () => void;
  refresh: () => Promise<void>;
  toast: (message: string, kind?: Toast['kind'], action?: Toast['action']) => void;
  /** v1.5: put back the last deleted record(s) from a recovery point. */
  undoDelete: (snapshotId: string) => Promise<void>;
  /** v1.5: schema version currently stored on this device. */
  schemaVersion: number;
  dismissToast: (id: number) => void;
  markNotificationRead: (id: string) => Promise<void>;
  markAllNotificationsRead: () => Promise<void>;
  /** Open Memories pre-filtered (e.g. favorites, a tag or a category). */
  openMemories: (seed?: { filter?: string; query?: string }) => void;
  /** Open the dedicated view for one category. */
  openCategory: (category: MemoryCategory) => void;
  /** Open the add-memory composer, optionally straight into a capture type. */
  openAddMemory: (mode?: MemorySource | 'choose') => void;
  clearAddMemorySeed: () => void;
  /** Open add-reminder pre-linked to a memory. */
  addReminderFor: (memoryId: string) => void;
  clearReminderSeed: () => void;
  /** Jump straight into the Ask screen with a question. */
  openAsk: (question: string) => void;
  clearAskSeed: () => void;
  /** Open a reminder's detail view. */
  openReminder: (id: string) => void;
  /** Open the add-reminder form prefilled for editing. */
  editReminder: (id: string) => void;
  clearReminderEditSeed: () => void;
  /** Open the Tasks screen. */
  openTasks: () => void;
  /** Open the Voice Assistant screen (optionally in note/ask mode). */
  openVoice: (mode?: 'assistant' | 'note' | 'ask') => void;
  /** Open the global Quick Capture sheet. */
  openQuickCapture: () => void;
  closeQuickCapture: () => void;
  /** Open the Sources & Connections centre. */
  openSources: () => void;
  /** Open one source's management screen. */
  openSource: (id: string) => void;
  /** v1.6: the document library (import, review, manage). */
  openDocuments: () => void;
  /** v1.6: review one imported document. */
  openDocument: (id: string) => void;
  /** v1.8: the audio library (import, record, transcribe). */
  openAudio: () => void;
  /** v1.8: review one recording's transcript, optionally at a timestamp. */
  openTranscript: (audioId: string, atMs?: number) => void;
  /** Which moment a transcript citation asked to hear. */
  transcriptSeekMs: number | null;
  /**
   * v2.0: load the session and the collections again. Called after the vault is
   * unlocked, because a locked boot deliberately reads nothing — reading while
   * locked would report every record as unreadable and cache the emptiness.
   */
  resumeAfterUnlock: () => Promise<void>;
}

const AppContext = createContext<AppState | null>(null);

const ONBOARDING_KEY = 'lmru.local.onboarding.done';

export function AppProvider({ children }: { children: ReactNode }) {
  const [route, setRoute] = useState<Route>('splash');
  const [tab, setTab] = useState<Tab>('home');
  const [selectedMemoryId, setSelectedMemoryId] = useState<string | null>(null);
  const [selectedReminderId, setSelectedReminderId] = useState<string | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [memories, setMemories] = useState<Memory[]>([]);
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [onboardingDone, setOnboardingDone] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [loading, setLoading] = useState(true);
  const [memoryFilterSeed, setMemoryFilterSeed] = useState({ filter: 'all', query: '', key: 0 });
  const [reminderMemorySeed, setReminderMemorySeed] = useState<string | null>(null);
  const [reminderEditSeed, setReminderEditSeed] = useState<string | null>(null);
  const [askSeed, setAskSeed] = useState<{ question: string; key: number } | null>(null);
  const [voiceSeed, setVoiceSeed] = useState<{ mode: 'assistant' | 'note' | 'ask'; key: number } | null>(
    null,
  );
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [selectedDocumentId, setSelectedDocumentId] = useState<string | null>(null);
  const [selectedAudioId, setSelectedAudioId] = useState<string | null>(null);
  /** v1.9: a reminder id delivered by a notification tap, consumed once. */
  const [pendingReminderId, setPendingReminderId] = useState<string | null>(null);
  const [transcriptSeekMs, setTranscriptSeekMs] = useState<number | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<MemoryCategory | null>(null);
  const [addMemorySeed, setAddMemorySeed] = useState<{ mode: MemorySource | 'choose'; key: number }>({
    mode: 'choose',
    key: 0,
  });
  const historyRef = useRef<Route[]>([]);
  // Current route is mirrored in a ref so navigation history is updated OUTSIDE
  // the state updater (React may invoke updaters twice, e.g. under StrictMode).
  const routeRef = useRef<Route>('splash');
  const tabRef = useRef<Tab>('home');
  const toastIdRef = useRef(0);
  const [schemaVersion, setSchemaVersion] = useState(0);

  /* ---------------------------------------------------------------- */
  /* v1.3: storage failures and offline state are surfaced, not swallowed. */
  /* ---------------------------------------------------------------- */
  const [online, setOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine,
  );
  const [storageHint, setStorageHint] = useState<string | null>(null);

  useEffect(() => {
    const onError = (event: Event) => {
      const detail = (event as CustomEvent<{ message: string }>).detail;
      setStorageHint(detail?.message ?? 'This device refused to store your last change.');
    };
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    const onCorrupt = (event: Event) => {
      const detail = (event as CustomEvent<{ key: string }>).detail;
      setStorageHint(
        `Part of the saved data ("${detail?.key ?? 'unknown'}") could not be read. A copy is kept in Settings → Data & recovery — nothing was deleted.`,
      );
    };
    window.addEventListener(CORRUPTION_EVENT, onCorrupt as EventListener);
    window.addEventListener(STORAGE_ERROR_EVENT, onError as EventListener);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener(CORRUPTION_EVENT, onCorrupt as EventListener);
      window.removeEventListener(STORAGE_ERROR_EVENT, onError as EventListener);
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, []);

  const refresh = useCallback(async () => {
    const [mems, rems, tsks, notifs] = await Promise.all([
      services.memories.list(),
      services.reminders.list(),
      services.tasks.list(),
      services.notifications.list(),
    ]);
    setMemories(mems);
    setReminders(rems);
    setTasks(tsks);
    setNotifications(notifs);
  }, []);



  /**
   * Foreground reminder watcher.
   *
   * While the app is open, a reminder whose due time passes fires a browser
   * notification (when the browser allows it) and lands in the in-app inbox.
   * Nothing is scheduled in the background — that needs the native Android
   * phase — and the UI says so.
   */
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    let lastCheck = Date.now();

    const tick = async () => {
      const now = Date.now();
      const from = lastCheck;
      lastCheck = now;
      if (cancelled) return;
      const list = await services.reminders.list();
      const crossed = list.filter((r) => {
        if (r.status === 'completed') return false;
        const due = new Date(r.dueAt).getTime();
        return due > from && due <= now;
      });
      if (crossed.length === 0) return;
      for (const reminder of crossed) {
        await services.notifications.show({
          title: reminder.title,
          body: 'This reminder is due now.',
        });
        await services.reminders.update(reminder.id, { notifiedAt: new Date().toISOString() });
      }
      await refresh();
    };

    const id = window.setInterval(() => {
      void tick();
    }, 20_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [user, refresh]);

  // Boot: open the vault, upgrade the local database, restore session + data,
  // then route. The vault comes first — reading a sealed record before the key
  // is in memory would look exactly like data loss.
  useEffect(() => {
    (async () => {
      let vaultBoot: Awaited<ReturnType<typeof bootVault>> | null = null;
      try {
        vaultBoot = await bootVault();
        if (vaultBoot.state === 'unlocked') await hydrateStorage();
      } catch {
        // A vault that cannot boot leaves the app usable in plaintext mode and
        // says so on the security screen; it never blocks the app from opening.
        vaultBoot = null;
      }

      /**
       * v2.0: a locked vault means "no key in this process", so nothing may be
       * read yet. Loading here would return empty collections (the ciphertext
       * cannot be parsed), the services would cache that emptiness, and the app
       * would look wiped rather than locked. The lock screen's unlock calls
       * `resumeAfterUnlock`, which runs exactly this loading sequence.
       */
      if (vaultBoot?.state === 'locked') {
        setLoading(false);
        return () => undefined;
      }

      // v1.5: migrations run BEFORE any service reads the collections, so a
      // record written by an older build is already shaped for this one.
      let migration: ReturnType<typeof services.data.migrate> | null = null;
      try {
        migration = services.data.migrate();
        setSchemaVersion(migration.to);
      } catch {
        // A failed migration must not stop the app from opening; the data
        // health screen reports the failure and the stamp stays where it was.
        setSchemaVersion(services.data.schema().version);
      }
      /*
       * P29 — before a single collection is read: delete anything the deleted
       * demo loader left behind on this device (and nothing else), so the first
       * render of the app can never show a sample record. Runs against the
       * sealed store after the vault opened, is idempotent, and records what it
       * did in `data.hygiene`.
       */
      try {
        runBootCleanup();
      } catch {
        // A cleanup that cannot read must not stop the app opening; the data
        // health screen reports storage failures independently.
      }
      const [currentUser] = await Promise.all([
        services.auth.getCurrentUser(),
        refresh(),
      ]);
      setUser(currentUser);
      // The engine's documented "app opens → reconcile" step. Without it the
      // derived tables were only ever built by save events, so records that
      // arrived any other way (a restored backup, a cleared index, a newer
      // pipeline version) were invisible to Ask AI, search and the graph.
      if (currentUser) void intelligenceEngine.reconcile().catch(() => undefined);
      const done = window.localStorage.getItem(ONBOARDING_KEY) === '1';
      setOnboardingDone(done);
      if (currentUser) go('home');
      else if (done) go('auth');
      else go('onboarding');
      setLoading(false);

      /* ---- v2.0: security housekeeping, after the app is on screen ---- */
      const stopAutoLock = installAutoLock();
      const prefs = readPrefs();
      if (prefs.blockScreenshots) void applySecureScreen(true);

      if (vaultBoot?.state === 'unlocked') {
        // Existing users: anything still in plaintext is encrypted now, in
        // small verified batches, without blocking the first screen.
        try {
          const remaining = await plaintextRemaining();
          if (remaining.total > 0) {
            const report = await migrateToEncrypted({ batchSize: 25 });
            await hydrateStorage();
            setToasts((t) => [
              ...t,
              {
                id: ++toastIdRef.current,
                kind: report.ok ? 'success' : 'error',
                message: report.message,
              },
            ]);
            window.setTimeout(() => setToasts((t) => t.slice(1)), 7000);
          }
        } catch {
          // Reported on the security screen, which reads the same ledger.
        }
      }

      const unfinished = await interruptedRestore().catch(() => null);
      if (unfinished) {
        window.setTimeout(() => {
          setToasts((t) => [
            ...t,
            {
              id: ++toastIdRef.current,
              kind: 'error',
              message: 'A restore did not finish. Security & Privacy → Restore can undo it.',
            },
          ]);
          window.setTimeout(() => setToasts((t) => t.slice(1)), 9000);
        }, 1400);
      }

      // Tell the user what happened to their data, once, and only when
      // something actually changed or went wrong.
      if (migration && migration.from > 0 && migration.applied.length > 0) {
        window.setTimeout(() => {
          setToasts((t) => [
            ...t,
            {
              id: ++toastIdRef.current,
              kind: 'info',
              message: `Local data upgraded to schema ${migration!.to}. Nothing was deleted.`,
            },
          ]);
          window.setTimeout(() => setToasts((t) => t.slice(1)), 5200);
        }, 900);
      }
      if (migration && !migration.ok) {
        window.setTimeout(() => {
          setToasts((t) => [
            ...t,
            {
              id: ++toastIdRef.current,
              kind: 'error',
              message: 'The local data upgrade did not finish. Settings → Data & recovery explains what happened.',
            },
          ]);
          window.setTimeout(() => setToasts((t) => t.slice(1)), 8000);
        }, 900);
      }
      return () => stopAutoLock();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]);

  const go = useCallback((next: Route) => {
    routeRef.current = next;
    setRoute(next);
  }, []);

  const setTabSafe = useCallback((next: Tab) => {
    tabRef.current = next;
    setTab(next);
  }, []);

  const navigate = useCallback(
    (next: Route) => {
      if (routeRef.current !== next) {
        historyRef.current.push(routeRef.current);
        routeRef.current = next;
      }
      setRoute(next);
      /*
       * P28: landing on one of the five tab screens means that tab is now the
       * one you are on — otherwise "Browse library" opened Memories while the nav
       * still highlighted Ask. Only the tab *state* changes; the route has
       * already been decided above, and non-tab routes are untouched.
       */
      if (next === 'home' || next === 'memories' || next === 'ask' || next === 'timeline' || next === 'profile') {
        setTabSafe(next);
      }
    },
    [setTabSafe],
  );

  const goBack = useCallback(() => {
    // Skip entries that point at the screen we are already on (e.g. a
    // deep-linked tab) so Back always visibly moves.
    let prev = historyRef.current.pop();
    while (prev && prev === routeRef.current) prev = historyRef.current.pop();
    go(prev ?? 'home');
  }, [go]);

  /** Send the user to the home tab, whatever screen they are on. */
  const goHome = useCallback(() => {
    setTabSafe('home');
    if (routeRef.current !== 'home') go('home');
  }, [go, setTabSafe]);

  /**
   * The loading half of boot, callable again after an unlock.
   *
   * Kept next to `refresh` because it is the same sequence in the same order:
   * schema first, then the session and the collections, then the derived engine.
   */
  const resumeAfterUnlock = useCallback(async () => {
    // The lock listeners are installed on the unlocked boot path; unlocking from
    // the lock screen takes a different route, and without this the app would sit
    // unlocked with no inactivity or background timer running.
    installAutoLock();
    try {
      services.data.migrate();
    } catch {
      // Reported by Data & recovery; never fatal.
    }
    /**
     * The unlocked boot path runs the same one-time cleanup as a cold start: an
     * app that was locked for days must not show a sample record the moment the
     * vault opens.
     */
    try {
      runBootCleanup();
    } catch {
      // Same reasoning as the cold path: never block an unlock on cleanup.
    }
    const [currentUser] = await Promise.all([services.auth.getCurrentUser(), refresh()]);
    setUser(currentUser);
    if (currentUser) {
      void intelligenceEngine.reconcile().catch(() => undefined);
      go('home');
    } else {
      const done = window.localStorage.getItem(ONBOARDING_KEY) === '1';
      setOnboardingDone(done);
      go(done ? 'auth' : 'onboarding');
    }
  }, [refresh, go]);


  /**
   * v1.5: make Back mean something.
   *
   * One decision function, two transports — Android's hardware/gesture back via
   * Capacitor's App plugin, and the browser's Back button via `popstate`.
   */
  useEffect(() => {
    if (!user) return;
    const handle = (): 'exit' | 'handled' => {
      const decision = decideBack({
        overlays: backInterceptorCount(),
        canGoBack: historyRef.current.length > 0,
        tab: tabRef.current,
        route: routeRef.current,
      });
      if (decision.action === 'close-overlay') {
        closeTopOverlay();
        return 'handled';
      }
      if (decision.action === 'go-back') {
        goBack();
        return 'handled';
      }
      if (decision.action === 'go-home') {
        goHome();
        return 'handled';
      }
      return 'exit';
    };

    /* ---- browser ---- */
    const onPop = () => {
      const outcome = handle();
      // Restore the sentinel so the next Back press is intercepted too; when
      // the app is at its root, let the browser leave.
      if (outcome !== 'exit') window.history.pushState({ lmru: 'back-sentinel' }, '');
    };
    if (!window.history.state?.lmru) window.history.pushState({ lmru: 'back-sentinel' }, '');
    window.addEventListener('popstate', onPop);

    /* ---- native (Android hardware / gesture back) ---- */
    let removeNative: (() => void) | null = null;
    let disposed = false;
    void (async () => {
      try {
        const { Capacitor } = await import('@capacitor/core');
        if (!Capacitor.isNativePlatform()) return;
        const { App: CapacitorApp } = await import('@capacitor/app');
        const listener = await CapacitorApp.addListener('backButton', () => {
          if (handle() === 'exit') void CapacitorApp.exitApp();
        });
        if (disposed) void listener.remove();
        else removeNative = () => void listener.remove();
      } catch {
        // No App plugin in this runtime: the browser path above still applies.
      }
    })();

    return () => {
      disposed = true;
      window.removeEventListener('popstate', onPop);
      removeNative?.();
    };
  }, [user, goBack, goHome]);

  const openMemory = useCallback(
    (id: string) => {
      setSelectedMemoryId(id);
      navigate('memory-detail');
    },
    [navigate],
  );

  const toast = useCallback(
    (message: string, kind: Toast['kind'] = 'success', action?: Toast['action']) => {
      const id = ++toastIdRef.current;
      setToasts((t) => [...t, { id, message, kind, action }]);
      // A toast with an action stays long enough to be acted on.
      window.setTimeout(
        () => {
          setToasts((t) => t.filter((x) => x.id !== id));
        },
        action ? 8000 : 3200,
      );
    },
    [],
  );

  /**
   * v1.5: undo a delete from its recovery point.
   *
   * The records come back verbatim; the derived index is rebuilt afterwards so
   * search, Ask and the graph see them again.
   */
  const undoDelete = useCallback(
    async (snapshotId: string) => {
      const result = services.data.restoreDeletion(snapshotId);
      if (!result.ok) {
        toast(result.message, 'error');
        return;
      }
      if (result.memoryIds.length > 0) {
        void intelligenceEngine.reconcile().catch(() => undefined);
      }
      await refresh();
      toast(result.message, 'success');
    },
    [refresh, toast],
  );

  const dismissToast = useCallback((id: number) => {
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);

  const signIn = useCallback(
    async (email: string, password: string) => {
      const u = await services.auth.signIn(email, password);
      setUser(u);
      await refresh();
      historyRef.current = [];
      go('home');
    },
    [go, refresh],
  );

  const signUp = useCallback(
    async (name: string, email: string, password: string) => {
      const u = await services.auth.signUp(name, email, password);
      setUser(u);
      await refresh();
      historyRef.current = [];
      go('home');
    },
    [go, refresh],
  );

  const signOut = useCallback(async () => {
    await services.auth.signOut();
    setUser(null);
    historyRef.current = [];
    go('auth');
  }, [go]);

  const completeOnboarding = useCallback(() => {
    window.localStorage.setItem(ONBOARDING_KEY, '1');
    setOnboardingDone(true);
    historyRef.current = [];
    go('auth');
  }, [go]);

  const markNotificationRead = useCallback(async (id: string) => {
    await services.notifications.markRead(id);
    setNotifications((ns) => ns.map((n) => (n.id === id ? { ...n, read: true } : n)));
  }, []);

  const markAllNotificationsRead = useCallback(async () => {
    await services.notifications.markAllRead();
    setNotifications((ns) => ns.map((n) => ({ ...n, read: true })));
  }, []);

  const openMemories = useCallback(
    (seed?: { filter?: string; query?: string }) => {
      setMemoryFilterSeed({
        filter: seed?.filter ?? 'all',
        query: seed?.query ?? '',
        key: Date.now(),
      });
      setTab('memories');
      navigate('memories');
    },
    [navigate],
  );

  const openCategory = useCallback(
    (category: MemoryCategory) => {
      setSelectedCategory(category);
      navigate('memory-category');
    },
    [navigate],
  );

  const openAddMemory = useCallback(
    (mode: MemorySource | 'choose' = 'choose') => {
      setAddMemorySeed({ mode, key: Date.now() });
      navigate('add-memory');
    },
    [navigate],
  );

  const clearAddMemorySeed = useCallback(() => setAddMemorySeed({ mode: 'choose', key: 0 }), []);

  const addReminderFor = useCallback(
    (memoryId: string) => {
      setReminderMemorySeed(memoryId);
      navigate('add-reminder');
    },
    [navigate],
  );

  const clearReminderSeed = useCallback(() => setReminderMemorySeed(null), []);

  const openReminder = useCallback(
    (id: string) => {
      setSelectedReminderId(id);
      navigate('reminder-detail');
    },
    [navigate],
  );

  /**
   * v1.9: the notification → screen hand-off.
   *
   * A reminder notification carries `route = reminder:<id>`, and a tap on it may
   * cold-start the app. The route is stored natively and consumed exactly once, so
   * a relaunch does not reopen a reminder the user already dismissed. Actions taken
   * from the notification (Snooze / Done) are reconciled here as well, so the record
   * and what the user pressed cannot drift apart.
   */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { notificationBridge } = await import('../services/native/notifications');
        const delivered = await notificationBridge.pendingRoute();
        if (!cancelled && delivered.ok && delivered.data) {
          const value = delivered.data;
          if (value.startsWith('reminder:')) {
            const id = value.slice('reminder:'.length);
            setSelectedReminderId(id);
            setPendingReminderId(id);
            navigate('reminder-detail');
          } else if (value === 'calendar') {
            navigate('calendar');
          } else if (value === 'contacts') {
            navigate('contacts');
          }
        }

        const actions = await notificationBridge.takeActions();
        if (!cancelled && actions.ok && actions.data.length > 0) {
          const reminders = await services.reminders.list();
          const { applyNotificationActions } = await import('../services/reminders/scheduler');
          await applyNotificationActions(services.reminders, reminders);
          await refresh();
        }
      } catch {
        // No notification bridge in this runtime — nothing to reconcile.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [navigate, refresh]);

  const editReminder = useCallback(
    (id: string) => {
      setReminderEditSeed(id);
      navigate('add-reminder');
    },
    [navigate],
  );

  const clearReminderEditSeed = useCallback(() => setReminderEditSeed(null), []);

  const openTasks = useCallback(() => navigate('tasks'), [navigate]);

  const openVoice = useCallback(
    (mode: 'assistant' | 'note' | 'ask' = 'assistant') => {
      setVoiceSeed({ mode, key: Date.now() });
      setQuickCaptureOpen(false);
      navigate('voice');
    },
    [navigate],
  );

  const openSources = useCallback(() => navigate('sources'), [navigate]);

  /** v1.6: document library + review. */
  const openDocuments = useCallback(() => navigate('documents'), [navigate]);
  const openDocument = useCallback(
    (id: string) => {
      setSelectedDocumentId(id);
      navigate('document-detail');
    },
    [navigate],
  );
  /** v1.8: audio library + transcript review. */
  const openAudio = useCallback(() => navigate('audio'), [navigate]);
  const openTranscript = useCallback(
    (audioId: string, atMs?: number) => {
      setSelectedAudioId(audioId);
      setTranscriptSeekMs(typeof atMs === 'number' ? atMs : null);
      navigate('transcript-detail');
    },
    [navigate],
  );
  /** v1.9: the two new connected-source screens. */
  const openContacts = useCallback(() => navigate('contacts'), [navigate]);
  const openCalendar = useCallback(() => navigate('calendar'), [navigate]);
  const clearPendingReminder = useCallback(() => setPendingReminderId(null), []);
  const openIntelligence = useCallback(() => navigate('intelligence'), [navigate]);
  const openProactive = useCallback(() => navigate('proactive'), [navigate]);
  const openDeviceVerify = useCallback(() => navigate('device-verify'), [navigate]);
  const openGallery = useCallback(
    (_intent?: 'scan' | 'import') => navigate('gallery'),
    [navigate],
  );
  const openGraph = useCallback(() => navigate('graph'), [navigate]);
  const openAi = useCallback(() => navigate('ai'), [navigate]);
  const openNativeStatus = useCallback(() => navigate('native'), [navigate]);
  const openDataHealth = useCallback(() => navigate('data-health'), [navigate]);
  const openSearch = useCallback(() => navigate('search'), [navigate]);

  const openSource = useCallback(
    (id: string) => {
      setSelectedSourceId(id);
      navigate('source-detail');
    },
    [navigate],
  );

  const openQuickCapture = useCallback(() => setQuickCaptureOpen(true), []);
  const closeQuickCapture = useCallback(() => setQuickCaptureOpen(false), []);

  const openAsk = useCallback(
    (question: string) => {
      const q = question.trim();
      if (!q) return;
      setAskSeed({ question: q, key: Date.now() });
      navigate('ask');
    },
    [navigate],
  );

  const clearAskSeed = useCallback(() => setAskSeed(null), []);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !n.read).length,
    [notifications],
  );

  const value: AppState = {
    route,
    tab,
    selectedMemoryId,
    selectedReminderId,
    user,
    memories,
    reminders,
    tasks,
    notifications,
    unreadCount,
    onboardingDone,
    toasts,
    loading,
    online,
    storageHint,
    dismissStorageHint: () => setStorageHint(null),
    memoryFilterSeed,
    selectedCategory,
    addMemorySeed,
    reminderMemorySeed,
    reminderEditSeed,
    askSeed,
    voiceSeed,
    quickCaptureOpen,
    selectedSourceId,
    selectedDocumentId,
    selectedAudioId,
    navigate,
    setTab: setTabSafe,
    openMemory,
    goBack,
    resumeAfterUnlock,
    signIn,
    signUp,
    signOut,
    completeOnboarding,
    refresh,
    toast,
    undoDelete,
    schemaVersion,
    dismissToast,
    markNotificationRead,
    markAllNotificationsRead,
    openMemories,
    openCategory,
    openAddMemory,
    clearAddMemorySeed,
    addReminderFor,
    clearReminderSeed,
    openAsk,
    clearAskSeed,
    openReminder,
    editReminder,
    clearReminderEditSeed,
    openTasks,
    openVoice,
    openQuickCapture,
    closeQuickCapture,
    openSources,
    openContacts,
    openCalendar,
    pendingReminderId,
    clearPendingReminder,
    openSource,
    openDocuments,
    openDocument,
    openAudio,
    openTranscript,
    transcriptSeekMs,
    openIntelligence,
    openProactive,
    openDeviceVerify,
    openGallery,
    openGraph,
    openAi,
    openNativeStatus,
    openDataHealth,
    openSearch,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppState {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside <AppProvider>');
  return ctx;
}
