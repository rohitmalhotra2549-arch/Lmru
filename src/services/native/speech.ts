/**
 * Speech recognition + synthesis bridge.
 *
 * Android: `SpeechRecognizer` for one-shot dictation and `TextToSpeech` for
 * reading a reply aloud. Both are the platform's own engines — LMRU ships no
 * model and sends nothing itself. Whether the device's recogniser runs on-device
 * or in the cloud is a property of that engine, so the capability report asks
 * Android (`isOnDeviceRecognitionAvailable`, API 31+) and states the answer
 * instead of promising privacy it cannot guarantee.
 *
 * Browser: the Web Speech API, with the same caveat the app has always shown
 * (Chrome streams audio to the vendor's speech service).
 */

import { callNative, nativeRuntime } from './bridge';
import {
  bridgeFail,
  bridgeOk,
  type SpeechCapabilityReport,
  type SpeechHandlers,
  type SpeechRecognitionBridge,
} from './types';

/* ---------------- browser fallback ---------------- */

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnySpeechRecognition = any;

interface BrowserSpeech {
  recognition?: AnySpeechRecognition;
  handlers?: SpeechHandlers;
}

const browser: BrowserSpeech = {};

function browserCapability(): SpeechCapabilityReport {
  const hasRecognition =
    typeof window !== 'undefined' &&
    Boolean(
      (window as unknown as { SpeechRecognition?: unknown }).SpeechRecognition ??
        (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition,
    );
  const hasSynthesis = typeof window !== 'undefined' && 'speechSynthesis' in window;
  return {
    recognitionAvailable: hasRecognition,
    partialResults: hasRecognition,
    synthesisAvailable: hasSynthesis,
    mayUseNetwork: hasRecognition,
    notes: [
      'Browser speech recognition is the browser vendor’s engine; Chrome and Edge send audio to their speech service.',
      'The Android build uses the device’s own SpeechRecognizer, which may also be cloud-based depending on the device.',
    ],
  };
}

export const speechBridge: SpeechRecognitionBridge = {
  async capability() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) return bridgeOk(browserCapability(), 'browser');
    return callNative<SpeechCapabilityReport>('speechCapability', undefined, (raw) => {
      const value = raw as Partial<SpeechCapabilityReport> | null;
      if (!value || typeof value.recognitionAvailable !== 'boolean') {
        throw new Error('speechCapability returned an unexpected shape');
      }
      return {
        recognitionAvailable: value.recognitionAvailable,
        partialResults: Boolean(value.partialResults),
        synthesisAvailable: Boolean(value.synthesisAvailable),
        mayUseNetwork: Boolean(value.mayUseNetwork),
        notes: value.notes ?? [],
      };
    });
  },

  async start(handlers: SpeechHandlers, options) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      const Ctor =
        (window as unknown as { SpeechRecognition?: new () => AnySpeechRecognition }).SpeechRecognition ??
        (window as unknown as { webkitSpeechRecognition?: new () => AnySpeechRecognition })
          .webkitSpeechRecognition;
      if (!Ctor) return bridgeFail('unsupported', 'This browser cannot transcribe speech.', 'browser');
      const recognition = new Ctor();
      recognition.lang = options?.language ?? navigator.language ?? 'en-US';
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.onresult = (event: AnySpeechRecognition) => {
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          const result = event.results[i];
          if (result.isFinal) handlers.onFinal?.(result[0].transcript.trim());
          else interim += result[0].transcript;
        }
        if (interim) handlers.onPartial?.(interim.trim());
      };
      recognition.onerror = (event: AnySpeechRecognition) => {
        handlers.onError?.(event.error ?? 'unknown', 'The browser speech engine reported an error.');
      };
      recognition.onend = () => handlers.onEnd?.();
      try {
        recognition.start();
      } catch {
        return bridgeFail('failed', 'The browser speech engine could not start.', 'browser');
      }
      browser.recognition = recognition;
      browser.handlers = handlers;
      return bridgeOk({ started: true as const }, 'browser');
    }

    // Native partials arrive as plugin events, so the handlers are wired to a
    // small dispatcher the plugin notifies.
    browser.handlers = handlers;
    return callNative<{ started: true }>(
      'startSpeechRecognition',
      { language: options?.language ?? null },
      (raw) => {
        const value = raw as { started?: boolean } | null;
        if (value?.started !== true) throw new Error('the recogniser did not start');
        return { started: true as const };
      },
    );
  },

  async stop() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      try {
        browser.recognition?.stop?.();
      } catch {
        /* already stopped */
      }
      return bridgeOk({ stopped: true as const }, 'browser');
    }
    return callNative<{ stopped: true }>('stopSpeechRecognition', undefined, () => ({ stopped: true as const }));
  },

  async speak(text: string, options) {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        return bridgeFail('unsupported', 'This browser cannot speak text.', 'browser');
      }
      const utterance = new SpeechSynthesisUtterance(text);
      if (options?.rate) utterance.rate = options.rate;
      window.speechSynthesis.speak(utterance);
      return bridgeOk({ spoken: true as const }, 'browser');
    }
    return callNative<{ spoken: true }>('speak', { text, rate: options?.rate ?? 1 }, () => ({
      spoken: true as const,
    }));
  },

  async stopSpeaking() {
    const runtime = await nativeRuntime();
    if (!runtime.bridgeAvailable) {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) window.speechSynthesis.cancel();
      return bridgeOk({ stopped: true as const }, 'browser');
    }
    return callNative<{ stopped: true }>('stopSpeaking', undefined, () => ({ stopped: true as const }));
  },
};

/**
 * Route a native `speech` event to the handlers registered by `start()`.
 * Called by the bridge subscription installer; the browser path never needs it.
 */
export function handleNativeSpeechEvent(payload: {
  type: string;
  text?: string;
  code?: string;
  message?: string;
}): void {
  const handlers = browser.handlers;
  if (!handlers) return;
  if (payload.type === 'partial' && payload.text) handlers.onPartial?.(payload.text);
  else if (payload.type === 'final' && payload.text) handlers.onFinal?.(payload.text);
  else if (payload.type === 'error') handlers.onError?.(payload.code ?? 'error', payload.message ?? 'Speech error');
  else if (payload.type === 'end') handlers.onEnd?.();
}
