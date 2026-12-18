import {
  BellRing,
  BrainCircuit,
  ChevronRight,
  Cog,
  Heart,
  Plug,
  ListChecks,
  LogOut,
  Mic,
  NotebookPen,
  Images,
  ShieldCheck,
  Sparkles,
  Search,
  ShieldQuestion,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { Header } from '../components/chrome';
import { Button, initials } from '../components/ui';

export default function Profile() {
  const {
    user,
    memories,
    reminders,
    tasks,
    navigate,
    signOut,
    openMemories,
    openVoice,
    openSources,
    openIntelligence,
    openProactive,
    openDeviceVerify,
    openGallery,
    openSearch,
  } =
    useApp();
  const demoCount = memories.filter((m) => m.isDemo).length;
  const favorites = memories.filter((m) => m.isFavorite).length;

  return (
    <div className="screen">
      <Header title="Profile" showNotifications={false} />
      <div className="screen-body">
        <div className="card profile-head">
          <div className="avatar">{initials(user?.name?.trim() || user?.email || '?')}</div>
          <div style={{ minWidth: 0 }}>
            <h2 style={{ fontSize: 18, fontWeight: 750 }}>
              {user?.name?.trim() || 'Local profile'}
            </h2>
            <p className="subtle" style={{ fontSize: 13 }}>{user?.email}</p>
            <span className="badge badge-demo" style={{ marginTop: 8 }}>Local demo account</span>
          </div>
        </div>

        <div className="stat-row">
          <div className="stat">
            <strong>{memories.length}</strong>
            <span>Memories</span>
          </div>
          <div className="stat">
            <strong>{reminders.filter((r) => r.status !== 'completed').length}</strong>
            <span>Reminders</span>
          </div>
          <div className="stat">
            <strong>{tasks.filter((t) => t.status !== 'completed').length}</strong>
            <span>Tasks</span>
          </div>
          <div className="stat">
            <strong>{favorites}</strong>
            <span>Favorites</span>
          </div>
        </div>

        {demoCount > 0 && (
          <p className="subtle" style={{ fontSize: 12 }}>
            {demoCount} of your memories are sample demo records — they are labelled with a Demo badge
            and are not real personal data.
          </p>
        )}

        <div className="list">
          <button className="list-item" onClick={() => openMemories()}>
            <NotebookPen size={18} color="var(--blue)" />
            <span className="li-label">All memories</span>
            <span className="li-value">{memories.length}</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={() => navigate('reminders')}>
            <BellRing size={18} color="var(--blue)" />
            <span className="li-label">Reminders</span>
            <span className="li-value">{reminders.filter((r) => r.status !== 'completed').length}</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={() => navigate('tasks')}>
            <ListChecks size={18} color="var(--blue)" />
            <span className="li-label">Tasks</span>
            <span className="li-value">{tasks.filter((t) => t.status !== 'completed').length}</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={openSearch} data-nav="search-profile">
            <Search size={18} color="var(--blue)" />
            <span className="li-label">Search everything</span>
            <span className="li-value">All record types</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={() => navigate('ask')}>
            <Sparkles size={18} color="var(--violet)" />
            <span className="li-label">Ask AI</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={() => openVoice('assistant')}>
            <Mic size={18} color="var(--blue)" />
            <span className="li-label">Voice assistant</span>
            <span className="li-value">Speak</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={openSources}>
            <Plug size={18} color="var(--violet)" />
            <span className="li-label">Sources & connections</span>
            <span className="li-value">Manage</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={openProactive}>
            <Sparkles size={18} color="var(--violet)" />
            <span className="li-label">Assistant</span>
            <span className="li-value">Briefing & suggestions</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" data-testid="profile-phone-gallery" onClick={() => openGallery('scan')}>
            <Images size={18} color="var(--success)" />
            <span className="li-label">Phone gallery</span>
            <span className="li-value">Access & discovery</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={openDeviceVerify}>
            <ShieldCheck size={18} color="var(--violet)" />
            <span className="li-label">Device verification</span>
            <span className="li-value">Test on this phone</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={openIntelligence}>
            <BrainCircuit size={18} color="var(--violet)" />
            <span className="li-label">Intelligence</span>
            <span className="li-value">What LMRU read</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={() => navigate('settings')}>
            <Cog size={18} color="var(--blue)" />
            <span className="li-label">Settings</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
          <button className="list-item" onClick={() => openMemories({ filter: 'favorites' })}>
            <Heart size={18} color="var(--violet)" />
            <span className="li-label">Favorites</span>
            <span className="li-value">{favorites}</span>
            <ChevronRight size={16} color="var(--text-faint)" />
          </button>
        </div>

        <div className="card" style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
          <ShieldQuestion size={18} color="var(--text-muted)" style={{ flexShrink: 0, marginTop: 2 }} />
          <p className="subtle" style={{ fontSize: 12.5, lineHeight: 1.55 }}>
            Everything in this build is stored on this device only. Cloud accounts, sync and AI
            retrieval are planned for later phases.
          </p>
        </div>

        <Button variant="secondary" onClick={signOut}>
          <LogOut size={16} /> Sign out
        </Button>
      </div>
    </div>
  );
}
