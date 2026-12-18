/**
 * On-device text recognition (OCR) — v1.7.
 *
 * Android uses **ML Kit text recognition**, which ships its Latin model inside
 * the APK and runs entirely on the device. Nothing is uploaded, and there is no
 * key or account involved.
 *
 * The browser has no such engine. Rather than pretend, `capability()` reports
 * `available: false` with a reason, and the pipeline falls back to the v1.6
 * behaviour: the file is kept and described, and the review screen says text
 * recognition is not available here.
 *
 * Transports:
 *   · `recognizeImage(bytes)` — base64 → Kotlin → ML Kit → text blocks;
 *   · `recognizePdfPages(bytes, pages)` — Kotlin renders exactly those pages with
 *     `PdfRenderer` (never the whole document), runs OCR on each, and returns
 *     text per page so the original page numbers survive.
 *
 * Both are capped: an image over 12 MB, or more than 40 rendered pages per call,
 * is refused with a reason instead of being attempted and failing deep inside.
 */

import { callNative, isAndroidShell, nativeRuntime } from './bridge';
import { bridgeFail, bridgeOk, type BridgeResult } from './types';
import { bytesToBase64 } from './documentBytes';

export interface OcrCapabilityReport {
  available: boolean;
  /** What performs the recognition ("ML Kit text recognition, on device"). */
  engine: string;
  /** True only when the model is bundled in the APK — no download at runtime. */
  bundled: boolean;
  /** Always true: this integration never calls a network service. */
  onDeviceOnly: true;
  /** Scripts the bundled model covers. */
  languages: string[];
  /** True when the device can render PDF pages for OCR (API 21+). */
  pdfPages: boolean;
  notes: string[];
  reason?: string;
}

export interface OcrBox {
  /** Pixels, in the rendered image's own coordinate space. */
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface OcrBlock {
  text: string;
  /** 0–100 when the engine reports one, else null. */
  confidence: number | null;
  box: OcrBox | null;
}

export interface OcrImageResult {
  text: string;
  blocks: OcrBlock[];
  width: number | null;
  height: number | null;
  /** Mean confidence across blocks that carried one, or null. */
  confidence: number | null;
  engine: string;
  durationMs: number;
}

export interface OcrPageResult {
  page: number;
  text: string;
  blocks: OcrBlock[];
  confidence: number | null;
  /** Set when this page failed while others succeeded. */
  error?: string;
}

export interface OcrPdfResult {
  pages: OcrPageResult[];
  /** Pages that were asked for but could not be rendered or recognised. */
  failed: number[];
  engine: string;
  durationMs: number;
}

const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_PAGES_PER_CALL = 40;

function validateCapability(raw: unknown): OcrCapabilityReport {
  const value = raw as Partial<OcrCapabilityReport> | null;
  if (!value || typeof value.available !== 'boolean') {
    throw new Error('ocrCapability returned an unexpected shape');
  }
  return {
    available: value.available,
    engine: typeof value.engine === 'string' ? value.engine : 'unknown',
    bundled: value.bundled === true,
    onDeviceOnly: true,
    languages: Array.isArray(value.languages) ? value.languages : [],
    pdfPages: value.pdfPages === true,
    notes: Array.isArray(value.notes) ? value.notes : [],
    reason: value.reason,
  };
}

function validateImage(raw: unknown): OcrImageResult {
  const value = raw as Partial<OcrImageResult> | null;
  if (!value || typeof value.text !== 'string') {
    throw new Error('recognizeText returned an unexpected shape');
  }
  return {
    text: value.text,
    blocks: Array.isArray(value.blocks) ? value.blocks : [],
    width: typeof value.width === 'number' ? value.width : null,
    height: typeof value.height === 'number' ? value.height : null,
    confidence: typeof value.confidence === 'number' ? value.confidence : null,
    engine: typeof value.engine === 'string' ? value.engine : 'ML Kit',
    durationMs: typeof value.durationMs === 'number' ? value.durationMs : 0,
  };
}

function validatePdf(raw: unknown): OcrPdfResult {
  const value = raw as Partial<OcrPdfResult> | null;
  if (!value || !Array.isArray(value.pages)) {
    throw new Error('ocrPdfPages returned an unexpected shape');
  }
  return {
    pages: value.pages.map((page) => ({
      page: Number(page.page) || 0,
      text: typeof page.text === 'string' ? page.text : '',
      blocks: Array.isArray(page.blocks) ? page.blocks : [],
      confidence: typeof page.confidence === 'number' ? page.confidence : null,
      error: page.error,
    })),
    failed: Array.isArray(value.failed) ? value.failed : [],
    engine: typeof value.engine === 'string' ? value.engine : 'ML Kit',
    durationMs: typeof value.durationMs === 'number' ? value.durationMs : 0,
  };
}

type NativeOcr = {
  capability(): Promise<BridgeResult<OcrCapabilityReport>>;
  recognizeImage(bytes: Uint8Array, mime?: string): Promise<BridgeResult<OcrImageResult>>;
  recognizePdfPages(
    bytes: Uint8Array,
    pages: number[],
  ): Promise<BridgeResult<OcrPdfResult>>;
};

let cachedCapability: OcrCapabilityReport | null = null;

const browserCapability: OcrCapabilityReport = {
  available: false,
  engine: 'none',
  bundled: false,
  onDeviceOnly: true,
  languages: [],
  pdfPages: false,
  notes: [
    'Text recognition runs through Android ML Kit, which is not part of the browser build.',
    'Nothing is uploaded: the browser simply has no on-device recogniser for the app to use.',
  ],
  reason:
    'Text recognition (OCR) is available in the Android app only. In a browser, pictures and scans are kept as documents without extracted text.',
};

export const ocrBridge: NativeOcr & {
  resetCache(): void;
} = {
  async capability() {
    if (!isAndroidShell()) return bridgeOk(browserCapability, 'browser');
    if (cachedCapability) return bridgeOk(cachedCapability, 'android');
    const result = await callNative<OcrCapabilityReport>('ocrCapability', undefined, validateCapability);
    if (result.ok) cachedCapability = result.data;
    return result;
  },

  async recognizeImage(bytes, mime = 'image/*') {
    if (!isAndroidShell()) {
      return bridgeFail('unsupported', browserCapability.reason ?? 'OCR needs Android.', 'browser');
    }
    if (bytes.length === 0) return bridgeFail('failed', 'There is no image to read.', 'android');
    if (bytes.length > MAX_IMAGE_BYTES) {
      return bridgeFail(
        'unsupported',
        `This image is ${(bytes.length / (1024 * 1024)).toFixed(1)} MB. Images over 12 MB are not recognised on this device.`,
        'android',
      );
    }
    return callNative<OcrImageResult>(
      'recognizeTextImage',
      { base64: bytesToBase64(bytes), mimeType: mime },
      validateImage,
    );
  },

  async recognizePdfPages(bytes, pages) {
    if (!isAndroidShell()) {
      return bridgeFail('unsupported', 'Reading a scanned PDF needs the Android app.', 'browser');
    }
    if (bytes.length === 0) return bridgeFail('failed', 'There is no PDF to read.', 'android');
    if (pages.length === 0) return bridgeFail('failed', 'No pages were selected for recognition.', 'android');
    if (pages.length > MAX_PAGES_PER_CALL) {
      return bridgeFail(
        'unsupported',
        `This document has ${pages.length} pages without text. At most ${MAX_PAGES_PER_CALL} are recognised at once — the first ${MAX_PAGES_PER_CALL} were used.`,
        'android',
      );
    }
    return callNative<OcrPdfResult>(
      'ocrPdfPages',
      { base64: bytesToBase64(bytes), pages },
      validatePdf,
    );
  },

  resetCache() {
    cachedCapability = null;
  },
};

/** True when this build can actually recognise text on this device. */
export async function ocrAvailable(): Promise<boolean> {
  const runtime = await nativeRuntime();
  if (!runtime.bridgeAvailable) return false;
  const result = await ocrBridge.capability();
  return result.ok && result.data.available;
}

export const OCR_LIMITS = { MAX_IMAGE_BYTES, MAX_PAGES_PER_CALL };
