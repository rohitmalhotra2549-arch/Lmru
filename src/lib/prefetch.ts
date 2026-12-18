/**
 * Warm the split route chunks after first paint.
 *
 * The app splits everything except the five tabs so the first load stays
 * small. A split chunk only exists in the browser's HTTP cache once it has
 * been requested, which means an unvisited screen would otherwise be
 * unreachable while offline. Warming them during idle time (never blocking
 * first paint) keeps the whole app usable without a network connection,
 * without shipping a service worker.
 */
type Loader = () => Promise<unknown>;

const WARM: Loader[] = [
  () => import('../screens/MemoryCategory'),
  () => import('../screens/MemoryDetail'),
  () => import('../screens/AddMemory'),
  () => import('../screens/Reminders'),
  () => import('../screens/ReminderDetail'),
  () => import('../screens/AddReminder'),
  () => import('../screens/Tasks'),
  () => import('../screens/Voice'),
  () => import('../screens/Notifications'),
  () => import('../screens/Settings'),
  () => import('../screens/Sources'),
  () => import('../screens/SourceDetail'),
  () => import('../screens/Intelligence'),
  () => import('../screens/KnowledgeGraph'),
  () => import('../screens/AiProviders'),
  () => import('../screens/Search'),
  () => import('../screens/NativeStatus'),
  () => import('../screens/DataHealth'),
  () => import('../screens/Gallery'),
];

let started = false;

export function prefetchRoutes(): void {
  if (started) return;
  started = true;

  const run = () => {
    // Sequential rather than parallel: background warming should never
    // compete with whatever the user is doing right now.
    void (async () => {
      for (const load of WARM) {
        try {
          await load();
        } catch {
          /* Offline or blocked — the screen will load on demand instead. */
        }
      }
    })();
  };

  const idle = (window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  }).requestIdleCallback;

  if (typeof idle === 'function') idle(run, { timeout: 2500 });
  else window.setTimeout(run, 1200);
}
