/**
 * App chrome: header + bottom navigation. Shared by all main screens.
 */

import type { ReactNode } from 'react';
import { ArrowLeft, Bell, BellRing, BookOpen, Brain, Clock3, Home, Mic, Plus, User } from 'lucide-react';
import { useApp, type Tab } from '../store/AppContext';

export function Header({
  title,
  children,
  onBack,
  showNotifications = true,
}: {
  title: string;
  children?: ReactNode;
  onBack?: () => void;
  showNotifications?: boolean;
}) {
  const { navigate, unreadCount } = useApp();
  return (
    <header className="app-header">
      {onBack && (
        <button className="icon-btn" onClick={onBack} aria-label="Back">
          <ArrowLeft size={19} />
        </button>
      )}
      <h1>{title}</h1>
      {children}
      {showNotifications && (
        <button
          className="icon-btn"
          onClick={() => navigate('notifications')}
          aria-label="Notifications"
        >
          {unreadCount > 0 ? <BellRing size={19} /> : <Bell size={19} />}
          {unreadCount > 0 && <span className="dot" />}
        </button>
      )}
    </header>
  );
}

const TABS: { id: Tab; label: string; icon: ReactNode }[] = [
  { id: 'home', label: 'Home', icon: <Home size={21} /> },
  { id: 'memories', label: 'Memories', icon: <BookOpen size={21} /> },
  { id: 'ask', label: 'Ask AI', icon: <Brain size={21} /> },
  { id: 'timeline', label: 'Timeline', icon: <Clock3 size={21} /> },
  { id: 'profile', label: 'Profile', icon: <User size={21} /> },
];

export function BottomNav() {
  const { tab, setTab, navigate, openQuickCapture, openVoice } = useApp();

  const goTab = (t: Tab) => {
    setTab(t);
    navigate(t);
  };

  return (
    <>
      {/* Quick capture floats above the bar so it never takes a destination slot.
          It steps aside on the assistant screen, where it would cover the
          composer's send button. The mic shortcut sits beside it: speaking is
          always one tap away. */}
      {tab !== 'ask' && (
        <>
          <button
            className="nav-mic-float"
            onClick={() => openVoice('assistant')}
            aria-label="Voice assistant"
          >
            <Mic size={19} />
          </button>
          <button
            className="nav-fab-float"
            onClick={openQuickCapture}
            aria-label="Quick capture"
          >
            <Plus size={24} strokeWidth={2.6} />
          </button>
        </>
      )}
      <nav className="bottom-nav">
        {TABS.map((t) => (
          <button
            key={t.id}
            className={`nav-item ${tab === t.id ? 'active' : ''}`}
            onClick={() => goTab(t.id)}
            aria-current={tab === t.id ? 'page' : undefined}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </nav>
    </>
  );
}

export function LogoMark({ size = 88 }: { size?: number }) {
  return (
    <div className="logo-mark" style={{ width: size, height: size, borderRadius: size * 0.32 }}>
      <BellRing size={size * 0.48} />
    </div>
  );
}
