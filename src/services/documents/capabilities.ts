/**
 * What this build can genuinely do with a document — v1.6.
 *
 * Every feature that needs a capability the app does not have (text recognition
 * for images/scans, transcription for audio/video files) is answered from here,
 * so the UI can say *"not available in this build"* once, in one place, instead
 * of four slightly different ways.
 *
 * Nothing in this file guesses. A capability is `available` only when the code
 * path that performs it exists:
 *   · **OCR** needs a native `recognizeText` method (Android ML Kit
 *     `TextRecognition`) — not present in this build, so it reports unavailable
 *     and names the exact dependency that would add it.
 *   · **Transcription** needs a recogniser that accepts a *file*. Android's
 *     `SpeechRecognizer` (which the voice screen uses) listens to the
 *     microphone, not to a byte array, so a recorded or imported audio file
 *     cannot be transcribed here. Reporting otherwise would be inventing a
 *     transcript.
 *   · **Thumbnails** are produced by the browser's own video decoder; they are
 *     available wherever `<video>` can decode the file.
 */

import { nativeRuntime } from '../native/bridge';
import { ocrBridge } from '../native/ocr';

/** Native plugin methods that exist in `LmruNativePlugin.kt`, verified by
 * `scripts/verify-native-contract.mjs`. Keeping the list here means a missing
 * method is reported as "unavailable" instead of throwing at call time. */
const NATIVE_METHODS = new Set([
  'bridgeInfo',
  'deviceInfo',
  'permissionState',
  'requestPermission',
  'canOpenAppSettings',
  'openAppSettings',
  'pickMedia',
  'pickDocuments',
  'pickFolder',
  'releaseUri',
  'notificationCapability',
  'requestNotificationPermission',
  'postNotification',
  'cancelNotifications',
  'backgroundCapability',
  'scheduleBackgroundTask',
  'cancelBackgroundTask',
  'cancelAllBackgroundTasks',
  'listBackgroundTasks',
  'audioCapability',
  'requestAudioPermission',
  'startAudioRecording',
  'stopAudioRecording',
  'discardAudioRecording',
  'deleteAudioRecording',
  'speechCapability',
  'startSpeechRecognition',
  'stopSpeechRecognition',
  'speak',
  'stopSpeaking',
  'secureCapability',
  'secureGet',
  'secureSet',
  'secureRemove',
  'secureKeys',
  // v1.7 — native file bytes and on-device text recognition.
  'documentInfo',
  'readDocumentChunk',
  'readDocumentBytes',
  'ocrCapability',
  'recognizeTextImage',
  'ocrPdfPages',
]);

export type CapabilityId = 'ocr' | 'transcription' | 'thumbnail' | 'pdfText' | 'docxText' | 'safBytes';

export interface Capability {
  id: CapabilityId;
  available: boolean;
  /** What performs it, in the user's language. */
  engine: string;
  /** Shown in the review sheet when `available` is false. */
  reason: string;
  /** What would be needed to make it available — for the report, not the user. */
  requires?: string;
}

export interface DocumentCapabilities {
  platform: 'android' | 'browser';
  /** v1.7: can the app read bytes of a file the Android picker returned? */
  safBytes: Capability;
  ocr: Capability;
  transcription: Capability;
  thumbnail: Capability;
  pdfText: Capability;
  docxText: Capability;
  notes: string[];
}

function hasNativeMethod(name: string): boolean {
  return NATIVE_METHODS.has(name);
}

export async function documentCapabilities(): Promise<DocumentCapabilities> {
  const runtime = await nativeRuntime();
  const onDevice = runtime.bridgeAvailable;

  // The OCR answer comes from the bridge itself: ML Kit is only "available" when
  // the native side says the recogniser exists on this device.
  const ocrReport = await ocrBridge.capability().catch(() => null);
  const ocrAvailable = Boolean(ocrReport?.ok && ocrReport.data.available);
  const ocr: Capability = {
    id: 'ocr',
    available: ocrAvailable,
    engine: ocrAvailable ? (ocrReport?.ok ? ocrReport.data.engine : 'ML Kit') : 'none',
    reason: ocrAvailable
      ? 'Text is read on the device by ML Kit text recognition; nothing is uploaded.'
      : onDevice
        ? 'This device did not report a working text recogniser, so pictures and scans are kept without extracted text.'
        : 'Text recognition runs through Android ML Kit and is not part of the browser build, so pictures and scans are kept as documents without extracted text.',
    requires: 'com.google.mlkit:text-recognition (bundled in the Android APK)',
  };

  const safAvailable = onDevice && hasNativeMethod('readDocumentChunk') && hasNativeMethod('readDocumentBytes');
  const safBytes: Capability = {
    id: 'safBytes',
    available: safAvailable,
    engine: safAvailable ? 'Android Storage Access Framework + ContentResolver' : 'the browser file chooser',
    reason: safAvailable
      ? 'Files chosen in the system picker are read in 1 MB chunks, with no storage permission.'
      : 'In a browser, the file chooser hands the bytes over directly. On Android, the SAF picker plus readDocumentBytes does the same job.',
    requires: 'Nothing — implemented in this build for Android.',
  };

  const transcription: Capability = {
    id: 'transcription',
    available: false,
    engine: 'none for files',
    reason: onDevice
      ? 'This build can dictate with the device’s speech recogniser, but it cannot transcribe an audio or video file, so no transcript is shown.'
      : 'This browser cannot transcribe an audio or video file, so no transcript is shown.',
    requires: 'A file-capable recogniser (e.g. Android SpeechRecognizer with an audio source, or a bundled STT model)',
  };

  const thumbnail: Capability = {
    id: 'thumbnail',
    available: typeof document !== 'undefined',
    engine: 'the browser/media element decoder',
    reason: 'A frame is grabbed from the video only when the browser can decode it.',
  };

  const pdfText: Capability = {
    id: 'pdfText',
    available: typeof DecompressionStream === 'function',
    engine: 'built-in PDF parser (this app)',
    reason:
      typeof DecompressionStream === 'function'
        ? 'Selectable text is read from the PDF locally.'
        : 'This browser lacks DecompressionStream, so compressed PDF text cannot be read.',
  };

  const docxText: Capability = {
    id: 'docxText',
    available: typeof DOMParser !== 'undefined',
    engine: 'built-in DOCX reader (this app)',
    reason:
      typeof DOMParser !== 'undefined'
        ? 'Paragraphs, headings and tables are read from the DOCX locally.'
        : 'This browser cannot parse DOCX XML.',
  };

  return {
    platform: onDevice ? 'android' : 'browser',
    safBytes,
    ocr,
    transcription,
    thumbnail,
    pdfText,
    docxText,
    notes: [
      'Everything here runs on this device. No document bytes leave the app.',
      'Text recognition and file transcription are separate capabilities from dictation and are reported separately.',
    ],
  };
}
