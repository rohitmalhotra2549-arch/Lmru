/**
 * Native (Kotlin/Android) voice bridge — a prepared contract, NOT an
 * implementation.
 *
 * Nothing in this file runs in the web build. It exists so the native phase has
 * an agreed shape to implement, and so the app can be honest about the gap:
 * microphone permission, recording, speech recognition, text-to-speech and the
 * voice-session state machine all live behind these methods on Android.
 *
 * The web equivalent is `LocalVoiceService`, which implements the same
 * `VoiceService` interface using Web Speech APIs.
 */

import type { SpeechCapability, SpeechResult, VoiceSessionHandlers } from '../../types';

/** Recording controls a native build would expose to the web layer. */
export interface NativeAudioRecorderBridge {
  /** RECORD_AUDIO permission state, read without prompting. */
  permission(): Promise<'granted' | 'denied' | 'prompt'>;
  /**
   * Ask for permission. The native side MUST call this only after an explicit
   * user tap and MUST show a persistent recording indicator while active.
   */
  requestPermission(): Promise<'granted' | 'denied' | 'prompt'>;
  /** Start capturing audio to a local file. Returns a session id. */
  startRecording(): Promise<{ sessionId: string }>;
  /** Stop and return the file path plus its duration in ms. */
  stopRecording(sessionId: string): Promise<{ filePath: string | null; durationMs: number }>;
  /** Discard a recording without saving it anywhere. */
  discardRecording(sessionId: string): Promise<void>;
  /** Delete a saved recording when the user removes the memory. */
  deleteRecording(filePath: string): Promise<void>;
}

/** Speech recognition + synthesis a native build would expose. */
export interface NativeSpeechBridge {
  /** One-shot recognition; no continuous listening is offered. */
  startRecognition(
    handlers: VoiceSessionHandlers,
    options?: { language?: string; onDeviceOnly?: boolean },
  ): Promise<{ stop: () => void; cancel: () => void }>;
  speak(text: string, options?: { rate?: number; pitch?: number }): Promise<SpeechResult>;
  stopSpeaking(): Promise<void>;
  capability(): Promise<SpeechCapability>;
}

/**
 * The session state machine both platforms must share, so the UI never has to
 * branch on which implementation is running.
 */
export type NativeVoiceSessionEvent =
  | { type: 'permission'; state: 'granted' | 'denied' | 'prompt' }
  | { type: 'listening'; active: boolean }
  | { type: 'partial'; text: string }
  | { type: 'final'; text: string }
  | { type: 'speaking'; active: boolean }
  | { type: 'error'; code: string; message: string };

/** What the Android build still has to provide. */
export const NATIVE_VOICE_REQUIREMENTS: string[] = [
  'Android project with a WebView host or a native rewrite of the voice screens.',
  'RECORD_AUDIO permission declared in the manifest and requested at runtime from a user tap.',
  'Foreground service + persistent notification only if continuous listening is ever added (it is not in this build).',
  'Android SpeechRecognizer (or an on-device model) for transcription, with locale selection.',
  'android.speech.tts.TextToSpeech initialised on demand, plus a stop control and a language check.',
  'Audio files stored in app-private storage, deleted with the memory, never uploaded.',
  'A VoiceService implementation registered in ServiceRegistry so no screen changes.',
];
