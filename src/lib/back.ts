/**
 * Back navigation — v1.5.
 *
 * The app has always navigated with React state, which means the OS back
 * gesture had nothing to talk to: on Android, pressing Back on a memory detail
 * screen closed the app. On the web, the browser's Back button left the app
 * entirely.
 *
 * This module gives both a real handler, with one shared order of precedence:
 *
 *   1. **an open sheet or dialog** closes first (it registered itself here);
 *   2. otherwise the **in-app history** steps back one screen;
 *   3. otherwise a **non-Home tab** returns to Home;
 *   4. only then does the app exit (native) — and only from the home tab.
 *
 * Two transports feed it:
 *   · **native** — Capacitor's `App` plugin `backButton` event, which Android
 *     fires for the hardware/gesture back. `App.exitApp()` is called explicitly
 *     because registering a listener suppresses Capacitor's own exit.
 *   · **web** — a single sentinel history entry plus `popstate`, so the browser
 *     Back button performs an in-app step and the sentinel is restored.
 *
 * Nothing here is claimed to work on Android until it has been run on a device:
 * see docs/ANDROID-TESTING-CHECKLIST.md.
 */

type Interceptor = () => void;

const interceptors: Interceptor[] = [];

/**
 * Register something that should close on Back (a sheet, a dialog).
 * Returns an unregister function — call it when the sheet closes or unmounts.
 */
export function registerBackInterceptor(close: Interceptor): () => void {
  interceptors.push(close);
  return () => {
    const index = interceptors.lastIndexOf(close);
    if (index >= 0) interceptors.splice(index, 1);
  };
}

/** How many closable overlays are currently on screen. */
export function backInterceptorCount(): number {
  return interceptors.length;
}

/** Close the top-most overlay. Returns true when one was closed. */
export function closeTopOverlay(): boolean {
  const close = interceptors[interceptors.length - 1];
  if (!close) return false;
  try {
    close();
  } finally {
    interceptors.pop();
  }
  return true;
}

export interface BackDecision {
  /** What the app should do for this Back press. */
  action: 'close-overlay' | 'go-back' | 'go-home' | 'exit';
}

/**
 * The single place that decides what Back means. Pure, so the priority order
 * can be tested without a browser or a device.
 */
export function decideBack(input: {
  overlays: number;
  canGoBack: boolean;
  tab: string;
  route: string;
}): BackDecision {
  if (input.overlays > 0) return { action: 'close-overlay' };
  if (input.canGoBack) return { action: 'go-back' };
  if (input.tab !== 'home' || input.route !== 'home') return { action: 'go-home' };
  return { action: 'exit' };
}
