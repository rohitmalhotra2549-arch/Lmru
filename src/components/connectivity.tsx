/**
 * Connectivity & storage notices (v1.3).
 *
 * Two things a memory app must never hide:
 *   · the browser is offline — everything local still works, and nothing is being
 *     synced (there is no backend to sync to);
 *   · a write was refused — the change the user just made was not saved, and the
 *     recovery path (export / free space / retry) is one tap away.
 */

import { DatabaseZap, WifiOff, X } from 'lucide-react';
import { useApp } from '../store/AppContext';

export function ConnectivityBanner() {
  const { online, storageHint, dismissStorageHint, navigate } = useApp();

  if (storageHint) {
    return (
      <div className="offline-banner is-error" role="alert" data-banner="storage-error">
        <DatabaseZap size={15} />
        <span style={{ flex: 1 }}>{storageHint}</span>
        <button
          className="icon-btn"
          style={{ width: 26, height: 26 }}
          onClick={() => navigate('settings')}
          aria-label="Open backup and storage settings"
        >
          <span style={{ fontSize: 11, fontWeight: 700 }}>Fix</span>
        </button>
        <button
          className="icon-btn"
          style={{ width: 26, height: 26 }}
          onClick={dismissStorageHint}
          aria-label="Dismiss storage warning"
        >
          <X size={13} />
        </button>
      </div>
    );
  }

  if (!online) {
    return (
      <div className="offline-banner" role="status" data-banner="offline">
        <WifiOff size={15} />
        <span>
          You are offline. Everything on this device still works — memories, reminders, tasks, Ask AI
          and search. Nothing is being synced, because no backend is connected.
        </span>
      </div>
    );
  }

  return null;
}
