/**
 * The bridge runtime: one place that knows whether real native code exists.
 *
 * Rules enforced here, not in the screens:
 *   1. `@capacitor/core` is imported lazily, so the browser build pays nothing
 *      until a native call is actually made.
 *   2. A call only goes to Kotlin when the platform is Android inside the app
 *      shell *and* the plugin answers a probe. Otherwise the caller is told the
 *      bridge is unavailable — it never gets a fabricated success.
 *   3. Every call is bounded by a timeout, and every throw is converted into a
 *      `BridgeResult`. Nothing crosses this boundary as an exception.
 *   4. Results are validated: a method that returns the wrong shape is reported
 *      as `failed`, not passed through.
 */

import {
  bridgeFail,
  bridgeOk,
  type BridgeResult,
  type NativeRuntimeInfo,
} from './types';

export const NATIVE_PLUGIN_NAME = 'LmruNative';

/** How long a native call may take before it is treated as failed. */
const CALL_TIMEOUT_MS = 15_000;
/**
 * Long jobs get their own budget instead of raising the global timeout: a 40 MB
 * model download or a 30-second PCM chunk must not make every other call — a
 * permission probe, a URI read — wait as long as they do.
 */
export const LONG_CALL_TIMEOUT_MS = 10 * 60_000;

interface CapacitorLike {
  isNativePlatform?: () => boolean;
  getPlatform?: () => string;
  registerPlugin?: (name: string) => Record<string, (...args: unknown[]) => unknown>;
  Plugins?: Record<string, Record<string, (...args: unknown[]) => unknown>>;
  PluginHeaders?: Array<{ name?: string }>;
}

interface LoadedBridge {
  plugin: Record<string, (...args: unknown[]) => unknown>;
  platform: 'android' | 'ios' | 'web';
  version: string | null;
}

let cached: LoadedBridge | null | undefined;
let bridgeLoadError: string | null = null;

/** Clear the cached miss so Native capabilities can perform a real re-check. */
export function resetNativeBridgeCache(): void {
  cached = undefined;
  bridgeLoadError = null;
}

function errorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/[\\r\\n]+/g, ' ').slice(0, 220);
}

/** Cheap, synchronous answer for UI that must render immediately. */
export function isAndroidShell(): boolean {
  if (typeof window === 'undefined') return false;
  const cap = (window as unknown as { Capacitor?: CapacitorLike }).Capacitor;
  try {
    return Boolean(cap?.isNativePlatform?.() && cap?.getPlatform?.() === 'android');
  } catch {
    return false;
  }
}

function withTimeout<T>(promise: Promise<T>, ms = CALL_TIMEOUT_MS): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Load the Capacitor plugin once. Resolves to `null` in a browser, or in a
 * native shell where the plugin was not registered (a build problem worth
 * surfacing rather than hiding).
 */
async function loadBridge(): Promise<LoadedBridge | null> {
  if (cached !== undefined) return cached;

  const cap = (window as unknown as { Capacitor?: CapacitorLike }).Capacitor;
  if (!cap?.isNativePlatform?.() || !cap?.registerPlugin) {
    bridgeLoadError = 'Capacitor native runtime was not detected.';
    cached = null;
    return cached;
  }

  const headers = Array.isArray(cap.PluginHeaders)
    ? cap.PluginHeaders.map((header) => header.name).filter(Boolean).join(', ').slice(0, 120)
    : 'none reported';
  const failures: string[] = [];
  try {
    const module = await import('@capacitor/core');
    const proxy = module.registerPlugin(NATIVE_PLUGIN_NAME) as unknown as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    const exported = cap.Plugins?.[NATIVE_PLUGIN_NAME];
    const candidates = [
      { label: 'Capacitor registered proxy', plugin: proxy },
      ...(exported && exported !== proxy ? [{ label: 'native plugin export', plugin: exported }] : []),
    ];

    for (const candidate of candidates) {
      try {
        if (typeof candidate.plugin?.bridgeInfo !== 'function') {
          throw new Error('bridgeInfo method is missing');
        }
        const probe = (await withTimeout(
          Promise.resolve(candidate.plugin.bridgeInfo()) as Promise<{ pluginVersion?: string }>,
        )) as { pluginVersion?: string };
        if (!probe || typeof probe !== 'object') throw new Error('bridgeInfo returned no data');
        cached = {
          plugin: candidate.plugin,
          platform: (module.Capacitor.getPlatform() as 'android' | 'ios' | 'web') ?? 'web',
          version: probe.pluginVersion ?? null,
        };
        bridgeLoadError = null;
        return cached;
      } catch (error) {
        failures.push(`${candidate.label}: ${errorText(error)}`);
      }
    }
    bridgeLoadError = `${failures.join(' | ')}. Plugin headers: ${headers}`.slice(0, 420);
  } catch (error) {
    bridgeLoadError = `${errorText(error)}. Plugin headers: ${headers}`.slice(0, 420);
  }

  cached = null;
  return cached;
}

/** Runtime facts for the diagnostics screen. Never throws. */
export async function nativeRuntime(): Promise<NativeRuntimeInfo> {
  const bridge = await loadBridge();
  const userAgent = typeof navigator === 'undefined' ? 'unknown' : navigator.userAgent;
  if (!bridge) {
    const inShell = isAndroidShell();
    return {
      isNative: inShell,
      platform: inShell ? 'android' : 'web',
      bridgeAvailable: false,
      pluginVersion: null,
      userAgent,
      reason: inShell
        ? `The ${NATIVE_PLUGIN_NAME} plugin did not register. ${bridgeLoadError ?? 'No diagnostic detail was returned.'}`
        : 'Running in a browser, so only the web fallbacks are available.',
    };
  }
  return {
    isNative: bridge.platform !== 'web',
    platform: bridge.platform,
    bridgeAvailable: true,
    pluginVersion: bridge.version,
    userAgent,
  };
}

/**
 * Call a native method with full safety: lazy bridge, timeout, result
 * validation and a structured failure for every other outcome.
 *
 * `validate` runs only on success and may throw — a bad shape becomes
 * `code: 'failed'` with the reason attached.
 */
export async function callNative<T>(
  method: string,
  args: Record<string, unknown> | undefined,
  validate?: (data: unknown) => T,
  options?: { timeoutMs?: number },
): Promise<BridgeResult<T>> {
  const bridge = await loadBridge();
  if (!bridge) {
    return bridgeFail(
      'unavailable',
      isAndroidShell()
        ? 'The native bridge is not registered in this build.'
        : 'Native features need the Android app. The browser fallback is used instead.',
    );
  }

  const fn = bridge.plugin[method];
  if (typeof fn !== 'function') {
    return bridgeFail(
      'unsupported',
      `This build of the app does not implement ${method}.`,
      bridge.platform === 'android' ? 'android' : 'browser',
    );
  }

  try {
    const raw = await withTimeout(
      Promise.resolve(fn.call(bridge.plugin, args ?? {})),
      options?.timeoutMs ?? CALL_TIMEOUT_MS,
    );
    // Capacitor unwraps a plugin's returned object, so `raw` is the payload.
    const data = validate ? validate(raw) : (raw as T);
    return bridgeOk(data, bridge.platform === 'android' ? 'android' : 'browser');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = /denied|permission/i.test(message)
      ? 'permission-denied'
      : /cancel/i.test(message)
        ? 'cancelled'
        : /timed out/i.test(message)
          ? 'timeout'
          : /not implemented|unsupported/i.test(message)
            ? 'unsupported'
            : 'failed';
    return bridgeFail(code, message, bridge.platform === 'android' ? 'android' : 'browser');
  }
}

/**
 * Call a native method only when the bridge exists, without any fallback.
 * Used by bridges whose web behaviour is "unavailable" rather than "do it
 * another way" — permissions and secure storage, for example.
 */
export async function nativeOnly<T>(
  method: string,
  args: Record<string, unknown> | undefined,
  validate?: (data: unknown) => T,
  unavailableMessage = 'This feature needs the Android app.',
): Promise<BridgeResult<T>> {
  if (!isAndroidShell()) {
    return bridgeFail('unsupported', unavailableMessage, 'browser');
  }
  return callNative(method, args, validate);
}

/**
 * Subscribe to a plugin event (`addListener`) and get a disposer back.
 *
 * Kotlin delivers speech recognition results this way — the alternative would be
 * polling a method that returns "nothing yet", which is how a listener gets
 * leaked. Returns `null` when there is no bridge or no listener support, so the
 * caller can say "events are not wired in this build" instead of assuming.
 */
export async function subscribeNativeEvent(
  eventName: string,
  handler: (payload: unknown) => void,
): Promise<(() => void) | null> {
  const bridge = await loadBridge();
  if (!bridge) return null;

  const withListener = bridge.plugin as unknown as {
    addListener?: (event: string, cb: (payload: unknown) => void) => Promise<{ remove?: () => Promise<void> } | void>;
  };
  if (typeof withListener.addListener !== 'function') return null;

  try {
    const handle = await withListener.addListener(eventName, handler);
    return () => {
      // Removing a listener the plugin already dropped must not throw into the
      // screen that is unmounting.
      void Promise.resolve(handle && 'remove' in handle ? handle.remove?.() : undefined).catch(() => {});
    };
  } catch {
    return null;
  }
}

/** Test hook: forget the cached bridge (used by the QA suite). */
export function __resetBridgeCache(): void {
  cached = undefined;
}
