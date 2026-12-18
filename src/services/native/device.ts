/**
 * Device info bridge.
 *
 * Android: a reduced `Build`/`PackageManager` snapshot from Kotlin.
 * Browser: a reduced `navigator` snapshot.
 *
 * What is deliberately absent on both sides: IMEI, serial number, phone
 * number, Google account, MAC address, advertising id and any stable hardware
 * identifier. LMRU has no feature that needs them, and the Kotlin side has no
 * code that could return them.
 */

import { callNative, nativeRuntime } from './bridge';
import {
  bridgeOk,
  type BridgeResult,
  type DeviceInfoBridge,
  type DeviceSnapshot,
} from './types';

function browserSnapshot(): DeviceSnapshot {
  const nav = typeof navigator === 'undefined' ? null : navigator;
  return {
    platform: 'web',
    osVersion: 'not exposed by the browser',
    sdkInt: null,
    manufacturer: 'unknown',
    model: 'unknown',
    appVersionName: 'web build',
    appVersionCode: null,
    deviceName: null,
    emulatorLikely: false,
    locale: nav?.language ?? 'unknown',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'unknown',
    screenWidthDp: typeof window === 'undefined' ? null : Math.round(window.innerWidth),
    screenHeightDp: typeof window === 'undefined' ? null : Math.round(window.innerHeight),
    freeStorageBytes: null,
    withheld: [
      'device identifiers (IMEI, serial, advertising id)',
      'phone number and accounts',
      'installed apps',
      'precise location',
    ],
  };
}

export const deviceInfoBridge: DeviceInfoBridge = {
  async info(): Promise<BridgeResult<DeviceSnapshot>> {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      return bridgeOk(browserSnapshot(), 'browser');
    }
    return callNative<DeviceSnapshot>('deviceInfo', undefined, (raw) => {
      const value = raw as Partial<DeviceSnapshot> | null;
      if (!value || typeof value !== 'object' || typeof value.model !== 'string') {
        throw new Error('deviceInfo returned an unexpected shape');
      }
      return {
        ...browserSnapshot(),
        ...value,
        platform: 'android',
        withheld: value.withheld ?? browserSnapshot().withheld,
      } as DeviceSnapshot;
    });
  },
};
