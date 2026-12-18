import { Bell, CheckCheck, Info, NotebookPen } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { Header } from '../components/chrome';
import { Button, DemoBadge, EmptyState, formatRelative } from '../components/ui';

export default function Notifications() {
  const { notifications, markNotificationRead, markAllNotificationsRead, unreadCount, goBack, navigate } =
    useApp();

  const iconFor = (type: string) => {
    if (type === 'reminder') return <Bell size={16} color="var(--blue)" />;
    if (type === 'memory') return <NotebookPen size={16} color="var(--violet)" />;
    return <Info size={16} color="var(--text-muted)" />;
  };

  return (
    <div className="screen">
      <Header
        title="Notifications"
        onBack={goBack}
        showNotifications={false}
        children={
          unreadCount > 0 ? (
            <button className="icon-btn" onClick={markAllNotificationsRead} aria-label="Mark all read">
              <CheckCheck size={18} />
            </button>
          ) : undefined
        }
      />
      <div className="screen-body">
        <p className="subtle" style={{ fontSize: 12 }}>
          In-app inbox only — no push notifications are delivered in this build.
        </p>

        {notifications.length === 0 ? (
          <EmptyState
            icon={<Bell size={28} />}
            title="No notifications"
            body="Reminder and system messages will appear here."
            action={
              <Button size="sm" variant="secondary" onClick={() => navigate('reminders')}>
                Go to reminders
              </Button>
            }
          />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {notifications.map((n) => (
              <button
                key={n.id}
                className={`card card-hover notif ${n.read ? '' : 'unread'}`}
                style={{ textAlign: 'left', display: 'flex', gap: 12, alignItems: 'flex-start' }}
                onClick={() => markNotificationRead(n.id)}
              >
                <div className="notif-icon">{iconFor(n.type)}</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="row-between">
                    <h3 style={{ fontSize: 14.5, fontWeight: 650 }}>
                      {n.title}
                      {n.isDemo && <DemoBadge />}
                    </h3>
                    <span className="notif-time">{formatRelative(n.createdAt)}</span>
                  </div>
                  <p className="subtle" style={{ fontSize: 13, marginTop: 4 }}>
                    {n.body}
                  </p>
                </div>
                {!n.read && <span className="unread-dot" />}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
