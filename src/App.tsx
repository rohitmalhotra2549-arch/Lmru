/**
 * App shell: routes to screens, renders persistent chrome (bottom nav) on tab
 * routes, and mounts global toasts.
 *
 * Screens are pure compositions of components + the app context. They contain
 * no provider-specific code, so swapping local services for Supabase later
 * requires no changes here.
 */

import { Suspense, lazy, useEffect } from 'react';
import { prefetchRoutes } from './lib/prefetch';
import { AppProvider, useApp } from './store/AppContext';
import { BottomNav } from './components/chrome';
import { Toasts } from './components/ui';
import { ConnectivityBanner } from './components/connectivity';
import { LockScreen } from './components/lock';
import { lockDecision } from './services/security';
import Splash from './screens/Splash';
import Onboarding from './screens/Onboarding';
import Auth from './screens/Auth';
import Home from './screens/Home';
import Memories from './screens/Memories';
const MemoryCategory = lazy(() => import('./screens/MemoryCategory'));
const MemoryDetail = lazy(() => import('./screens/MemoryDetail'));
const AddMemory = lazy(() => import('./screens/AddMemory'));
const Reminders = lazy(() => import('./screens/Reminders'));
const ReminderDetail = lazy(() => import('./screens/ReminderDetail'));
const AddReminder = lazy(() => import('./screens/AddReminder'));
const Tasks = lazy(() => import('./screens/Tasks'));
const Voice = lazy(() => import('./screens/Voice'));
import { QuickCaptureSheet } from './components/quickCapture';
import Ask from './screens/Ask';
const Notifications = lazy(() => import('./screens/Notifications'));
import Profile from './screens/Profile';
import Timeline from './screens/Timeline';
const Settings = lazy(() => import('./screens/Settings'));
const Sources = lazy(() => import('./screens/Sources'));
const SourceDetail = lazy(() => import('./screens/SourceDetail'));
const Intelligence = lazy(() => import('./screens/Intelligence'));
const KnowledgeGraph = lazy(() => import('./screens/KnowledgeGraph'));
const AiProviders = lazy(() => import('./screens/AiProviders'));
const NativeStatus = lazy(() => import('./screens/NativeStatus'));
const DataHealth = lazy(() => import('./screens/DataHealth'));
const SearchScreen = lazy(() => import('./screens/Search'));
const Documents = lazy(() => import('./screens/Documents'));
const DocumentDetail = lazy(() => import('./screens/DocumentDetail'));
const AudioLibrary = lazy(() => import('./screens/AudioLibrary'));
const TranscriptDetail = lazy(() => import('./screens/TranscriptDetail'));
const Contacts = lazy(() => import('./screens/Contacts'));
const Calendar = lazy(() => import('./screens/Calendar'));
const Security = lazy(() => import('./screens/Security'));
const Proactive = lazy(() => import('./screens/Proactive'));
const DeviceVerify = lazy(() => import('./screens/DeviceVerify'));
// P28 — the phone gallery: permission ladder, discovery run, picked photos.
const Gallery = lazy(() => import('./screens/Gallery'));
import './App.css';

/**
 * Primary destinations. Reminders is intentionally NOT a tab: it stays
 * reachable from Home, Quick Actions, Profile and the assistant flows.
 */
const TAB_ROUTES = new Set(['home', 'memories', 'ask', 'timeline', 'profile']);

function Router() {
  const { route, loading } = useApp();

  if (loading) return <Splash />;

  switch (route) {
    case 'splash':
      return <Splash />;
    case 'onboarding':
      return <Onboarding />;
    case 'auth':
      return <Auth />;
    case 'home':
      return <Home />;
    case 'memories':
      return <Memories />;
    case 'memory-category':
      return <MemoryCategory />;
    case 'memory-detail':
      return <MemoryDetail />;
    case 'add-memory':
      return <AddMemory />;
    case 'reminders':
      return <Reminders />;
    case 'reminder-detail':
      return <ReminderDetail />;
    case 'add-reminder':
      return <AddReminder />;
    case 'tasks':
      return <Tasks />;
    case 'voice':
      return <Voice />;
    case 'ask':
      return <Ask />;
    case 'timeline':
      return <Timeline />;
    case 'notifications':
      return <Notifications />;
    case 'profile':
      return <Profile />;
    case 'settings':
      return <Settings />;
    case 'sources':
      return <Sources />;
    case 'source-detail':
      return <SourceDetail />;
    case 'intelligence':
      return <Intelligence />;
    case 'graph':
      return <KnowledgeGraph />;
    case 'native':
      return <NativeStatus />;
    case 'data-health':
      return <DataHealth />;
    case 'ai':
      return <AiProviders />;
    case 'search':
      return <SearchScreen />;
    case 'documents':
      return <Documents />;
    case 'document-detail':
      return <DocumentDetail />;
    case 'audio':
      return <AudioLibrary />;
    case 'transcript-detail':
      return <TranscriptDetail />;
    case 'contacts':
      return <Contacts />;
    case 'calendar':
      return <Calendar />;
    case 'security':
      return <Security />;
    case 'proactive':
      return <Proactive />;
    case 'device-verify':
      return <DeviceVerify />;
    case 'gallery':
      return <Gallery />;
    default:
      return <Home />;
  }
}

/** Shown for the few milliseconds a split route takes to arrive. */
function RouteFallback() {
  return (
    <div className="screen" style={{ padding: 24 }}>
      <p className="subtle" style={{ fontSize: 12 }}>
        Loading…
      </p>
    </div>
  );
}

function Shell() {
  const { route, quickCaptureOpen, closeQuickCapture } = useApp();
  const showNav = TAB_ROUTES.has(route);
  /**
   * v2.0: the lock is a state of the vault, not a screen. When it is on, the
   * shell renders the lock above everything — and there is nothing underneath
   * to see, because the data key is not in this process.
   */
  const locked = lockDecision().locked;

  // Warm the split chunks once the first screen is on screen, so every
  // route is already cached when the device goes offline.
  useEffect(() => {
    prefetchRoutes();
  }, []);

  return (
    <div className="shell">
      <div className="app">
        {/*
          v1.5 accessibility: a skip link and a real <main> landmark. Without
          the landmark a screen reader has no way to jump past the header and
          navigation, which on every screen is the first thing it announces.
        */}
        <a className="skip-link" href="#main-content">
          Skip to content
        </a>
        <div className={`app-content ${showNav ? 'with-nav' : ''}`}>
          <ConnectivityBanner />
          {/* Split routes: the five tabs load eagerly, everything else on demand. */}
          <main id="main-content" tabIndex={-1}>
            <Suspense fallback={<RouteFallback />}>
              <Router />
            </Suspense>
          </main>
        </div>
        {showNav && <BottomNav />}
        {locked && <LockScreen />}
        {/* Global capture sheet — reachable from the floating button on every tab. */}
        <QuickCaptureSheet open={quickCaptureOpen} onClose={closeQuickCapture} />
        <Toasts />
      </div>
    </div>
  );
}

export default function App() {
  return (
    <AppProvider>
      <Shell />
    </AppProvider>
  );
}
