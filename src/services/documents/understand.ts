/**
 * One entry point from bytes to understanding — v1.6, extended in v1.7.
 *
 * `understandFile(source)` detects the type, runs the extractor that really
 * exists for it, and — when the device has an on-device recogniser — fills the
 * gaps with OCR: pictures, and only the pages of a PDF that have no text layer.
 *
 * The shape is built so that "no text" can never be confused with "empty":
 *   · `textAvailable: false` always carries a `reason` the user can read;
 *   · `blocks` carries offsets (page number, block index, character range) so an
 *     answer can quote the exact place the words came from;
 *   · `pages` keeps page-by-page text with its source (`text` or `ocr`) and the
 *     recogniser's confidence, so an OCR'd page says so;
 *   · `support: 'reference'` means the file is kept and described, but its
 *     contents are explicitly *not* claimed to have been understood.
 */

import { detectFile, type Detection, type FileKind, type Support } from './detect';
import { extractDocx } from './extract/docx';
import { extractPdf } from './extract/pdf';
import { extractText } from './extract/text';
import {
  formatDuration,
  inspectAudio,
  inspectImage,
  inspectVideo,
  type ImageInfo,
  type MediaInfo,
} from './extract/media';
import { documentCapabilities } from './capabilities';
import { ocrBridge, OCR_LIMITS, type OcrPdfResult } from '../native/ocr';
import type { PageText } from './types';

/**
 * The bytes-and-metadata shape every source provides.
 *
 * A `File` from the web chooser satisfies this, and so does a file read through
 * the Android SAF picker — which is what makes the parser independent of where
 * the bytes came from.
 */
export interface DocumentSource {
  name: string;
  size: number;
  type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
  origin?: 'file-input' | 'saf';
  /** SAF URI, when the bytes came through Android's picker. */
  uri?: string;
}

export type BlockKind = 'heading' | 'paragraph' | 'table-row' | 'page' | 'line';

export interface TextBlock {
  kind: BlockKind;
  /** 1-based page for PDFs, otherwise null. */
  page: number | null;
  /** Position in the document, 0-based. */
  index: number;
  /** Character offsets into `Extraction.text`, for exact excerpts. */
  start: number;
  end: number;
  text: string;
  /** Table cells, when `kind === 'table-row'`. */
  cells?: string[];
}

export interface OcrSummary {
  used: boolean;
  pages: number[];
  confidence: number | null;
  engine: string | null;
  /** Why OCR did not run, when it was needed and unavailable. */
  reason?: string;
}

export interface Extraction {
  detection: Detection;
  kind: FileKind;
  support: Support;
  /** Full text, '' when unavailable. Never a placeholder or a guess. */
  text: string;
  blocks: TextBlock[];
  /** Page-level text, with its source and confidence. */
  pages: PageText[];
  textAvailable: boolean;
  /** Readable explanation whenever text is unavailable, or extra context. */
  reason?: string;
  notes: string[];
  pageCount: number | null;
  /** True when a PDF drew images but gave no text, or an image is awaiting OCR. */
  needsTextRecognition: boolean;
  image: ImageInfo | null;
  media: MediaInfo | null;
  /** "2 min 14 s", "3 pages", "—" */
  summary: string;
  /** Milliseconds spent extracting; shown in the review sheet and the report. */
  durationMs: number;
  /** What on-device text recognition did, if anything. */
  ocr: OcrSummary;
}

const EMPTY_TEXT_REASON = 'Content extraction unavailable for this file type.';

const NO_OCR: OcrSummary = { used: false, pages: [], confidence: null, engine: null };

function blocksFromText(text: string, kind: 'plain' | 'markdown'): TextBlock[] {
  const blocks: TextBlock[] = [];
  let cursor = 0;
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    const start = cursor;
    cursor += rawLine.length + 1;
    if (!line) continue;
    const heading = kind === 'markdown' ? /^(#{1,6})\s+/.test(line) : false;
    blocks.push({
      kind: heading ? 'heading' : 'line',
      page: null,
      index: blocks.length,
      start,
      end: start + rawLine.length,
      text: line,
    });
  }
  return blocks;
}

/** Combine per-page text into the document text, with `[page N]` markers. */
function assemblePages(pages: PageText[]): { text: string; blocks: TextBlock[] } {
  const blocks: TextBlock[] = [];
  let text = '';
  for (const page of pages) {
    if (!page.text.trim()) continue;
    text += `${text ? '\n\n' : ''}[page ${page.page}]\n${page.text}`;
    let cursor = text.length - page.text.length;
    for (const line of page.text.split('\n')) {
      const trimmed = line.trim();
      const start = cursor;
      cursor += line.length + 1;
      if (!trimmed) continue;
      blocks.push({
        kind: 'line',
        page: page.page,
        index: blocks.length,
        start,
        end: start + line.length,
        text: trimmed,
      });
    }
    text += '\n';
  }
  return { text: text.replace(/\n+$/, ''), blocks };
}

/** ML Kit blocks → plain lines, keeping the recogniser's own reading order. */
function ocrLines(result: { blocks: { text: string }[]; text: string }): string {
  const lines = result.blocks
    .map((block) => block.text.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  return (lines.length > 0 ? lines.join('\n') : result.text).trim();
}

export async function understandFile(source: DocumentSource): Promise<Extraction> {
  const started = performance.now();
  const bytes = new Uint8Array(await source.arrayBuffer());
  const detection = detectFile({ name: source.name, mime: source.type, bytes });
  const notes: string[] = [];
  const base = {
    detection,
    kind: detection.kind,
    support: detection.support,
    pageCount: null as number | null,
    image: null as ImageInfo | null,
    media: null as MediaInfo | null,
    needsTextRecognition: false,
    pages: [] as PageText[],
    ocr: NO_OCR,
  };

  const finish = (partial: Partial<Extraction> & { text: string; blocks: TextBlock[] }): Extraction => ({
    ...base,
    textAvailable: partial.text.length > 0,
    reason: partial.reason,
    notes: [...notes, ...(partial.notes ?? [])],
    summary: partial.summary ?? '—',
    durationMs: Math.round(performance.now() - started),
    ...partial,
  } as Extraction);

  /* ---------------- PDF ---------------- */
  if (detection.kind === 'pdf') {
    const result = await extractPdf(bytes);
    const pageTexts: PageText[] = result.pages.map((page) => ({
      page: page.number,
      text: page.text,
      source: 'text',
      confidence: null,
    }));

    // OCR only the pages that have no text layer — never the whole document.
    const blankPages = pageTexts.filter((page) => page.text.replace(/\s/g, '').length < 8);
    const capabilities = await documentCapabilities();
    let ocr: OcrSummary = NO_OCR;
    if (blankPages.length > 0) {
      if (capabilities.ocr.available) {
        const pageNumbers = blankPages.map((page) => page.page).slice(0, OCR_LIMITS.MAX_PAGES_PER_CALL);
        const recognized = await ocrBridge.recognizePdfPages(bytes, pageNumbers);
        if (recognized.ok) {
          const applied = applyOcrPages(pageTexts, recognized.data);
          ocr = {
            used: applied.appliedPages.length > 0,
            pages: applied.appliedPages,
            confidence: applied.confidence,
            engine: recognized.data.engine,
          };
          if (applied.appliedPages.length > 0) {
            notes.push(
              `${applied.appliedPages.length} page${applied.appliedPages.length === 1 ? ' had' : 's had'} no text layer and ${applied.appliedPages.length === 1 ? 'was' : 'were'} read with on-device text recognition — those words are recognised, not exact.`,
            );
          }
          if (recognized.data.failed.length > 0) {
            notes.push(
              `Page${recognized.data.failed.length === 1 ? '' : 's'} ${recognized.data.failed.join(', ')} could not be recognised.`,
            );
          }
        } else {
          ocr = { ...NO_OCR, reason: recognized.error.message };
          notes.push(`Text recognition did not run: ${recognized.error.message}`);
        }
      } else {
        ocr = { ...NO_OCR, reason: capabilities.ocr.reason };
      }
    }

    const assembled = assemblePages(pageTexts);
    const pageLabel = `${result.pageCount} page${result.pageCount === 1 ? '' : 's'}`;
    const ocrPages = ocr.used ? ocr.pages.length : 0;
    return finish({
      text: assembled.text,
      blocks: assembled.blocks,
      pages: pageTexts,
      pageCount: result.pageCount,
      needsTextRecognition: (result.scanned || blankPages.length > 0) && !ocr.used,
      ocr,
      reason:
        assembled.text.trim()
          ? undefined
          : result.encrypted
            ? 'This PDF is password-protected, so its text cannot be read.'
            : ocr.reason
              ? `This PDF has no selectable text — it looks like a scan or a picture-only export. ${ocr.reason}`
              : (result.reason ?? EMPTY_TEXT_REASON),
      notes: [...result.notes, ...notes],
      summary: assembled.text.trim()
        ? `${pageLabel}${ocrPages > 0 ? `, ${ocrPages} page${ocrPages === 1 ? '' : 's'} recognised` : ''}`
        : `${pageLabel}, no text`,
    });
  }

  /* ---------------- DOCX ---------------- */
  if (detection.kind === 'docx') {
    const result = await extractDocx(bytes);
    const blocks: TextBlock[] = [];
    let cursor = 0;
    for (const block of result.blocks) {
      const start = cursor;
      cursor += block.text.length + 1;
      blocks.push({
        kind: block.kind,
        page: null,
        index: blocks.length,
        start,
        end: start + block.text.length,
        text: block.text,
        cells: block.cells,
      });
    }
    const words = result.text ? result.text.trim().split(/\s+/).length : 0;
    return finish({
      text: result.text,
      blocks,
      reason: result.ok && result.text.trim() ? undefined : (result.reason ?? EMPTY_TEXT_REASON),
      notes: result.notes,
      summary: result.text.trim() ? `${words.toLocaleString()} words` : 'no text',
    });
  }

  /* ---------------- Text / Markdown ---------------- */
  if (detection.kind === 'text' || detection.kind === 'markdown') {
    const result = extractText(bytes, detection.kind);
    return finish({
      text: result.text,
      blocks: blocksFromText(result.text, detection.kind === 'markdown' ? 'markdown' : 'plain'),
      reason: result.ok ? undefined : (result.reason ?? EMPTY_TEXT_REASON),
      notes: result.notes,
      summary: result.ok ? `${result.lineCount.toLocaleString()} lines` : 'no text',
    });
  }

  /* ---------------- Image ---------------- */
  if (detection.kind === 'image') {
    const capabilities = await documentCapabilities();
    const image = await inspectImage(source as unknown as File);
    const dims = image.width && image.height ? `${image.width} × ${image.height}` : 'size unknown';

    if (capabilities.ocr.available) {
      const recognized = await ocrBridge.recognizeImage(bytes, source.type || 'image/*');
      if (recognized.ok && recognized.data.text.trim()) {
        const text = ocrLines(recognized.data);
        const page: PageText = { page: 1, text, source: 'ocr', confidence: recognized.data.confidence };
        const assembled = assemblePages([page]);
        return finish({
          text: assembled.text,
          blocks: assembled.blocks,
          pages: [page],
          image,
          needsTextRecognition: false,
          ocr: {
            used: true,
            pages: [1],
            confidence: recognized.data.confidence,
            engine: recognized.data.engine,
          },
          notes: [
            'The words come from on-device text recognition, so spelling and layout can differ from the picture.',
            ...(image.width === 0 ? ['This browser could not decode the picture, so its dimensions are unknown.'] : []),
          ],
          summary: `${text.split(/\s+/).length.toLocaleString()} words recognised`,
        });
      }
      return finish({
        text: '',
        blocks: [],
        image,
        needsTextRecognition: true,
        ocr: {
          used: false,
          pages: [],
          confidence: null,
          engine: recognized.ok ? recognized.data.engine : null,
          reason: recognized.ok
            ? 'No text was recognised in this picture.'
            : recognized.error.message,
        },
        reason: recognized.ok
          ? 'Text recognition found no readable text in this picture.'
          : `This picture could not be recognised: ${recognized.error.message}`,
        notes: ['The picture is stored as a document and stays openable at its original file.'],
        summary: dims,
      });
    }

    return finish({
      text: '',
      blocks: [],
      image,
      needsTextRecognition: true,
      ocr: { ...NO_OCR, reason: capabilities.ocr.reason },
      reason: capabilities.ocr.reason,
      notes: [
        'The picture is stored as a document and stays openable at its original file.',
        ...(image.width === 0 ? ['This browser could not decode the picture, so its dimensions are unknown.'] : []),
      ],
      summary: dims,
    });
  }

  /* ---------------- Audio ---------------- */
  if (detection.kind === 'audio') {
    const capabilities = await documentCapabilities();
    const media = await inspectAudio(source as unknown as File);
    return finish({
      text: '',
      blocks: [],
      media,
      reason: capabilities.transcription.reason,
      notes: [media.reason ?? 'Duration was read from the file itself.'].filter(Boolean) as string[],
      summary: formatDuration(media.durationSeconds),
    });
  }

  /* ---------------- Video ---------------- */
  if (detection.kind === 'video') {
    const capabilities = await documentCapabilities();
    const media = await inspectVideo(source as unknown as File);
    const dims =
      media.width && media.height
        ? `${media.width} × ${media.height} · ${formatDuration(media.durationSeconds)}`
        : formatDuration(media.durationSeconds);
    return finish({
      text: '',
      blocks: [],
      media,
      reason: capabilities.transcription.reason,
      notes: [
        media.reason ?? 'Metadata was read from the file itself.',
        'Frame analysis and video transcription are not implemented; only the file’s own metadata is shown.',
      ],
      summary: dims,
    });
  }

  /* ---------------- Everything else ---------------- */
  return finish({
    text: '',
    blocks: [],
    reason: detection.reason || EMPTY_TEXT_REASON,
    notes: ['The file itself can still be referenced from the memory, but its contents were not read.'],
    summary: detection.label,
  });
}

/** Put recognised text where the page had none. Original page numbers are kept. */
function applyOcrPages(
  pageTexts: PageText[],
  result: OcrPdfResult,
): { appliedPages: number[]; confidence: number | null } {
  const applied: number[] = [];
  let confidenceSum = 0;
  let confidenceCount = 0;
  for (const ocrPage of result.pages) {
    const index = pageTexts.findIndex((page) => page.page === ocrPage.page);
    if (index < 0) continue;
    const text = ocrLines(ocrPage).trim();
    if (!text) continue;
    pageTexts[index] = { page: ocrPage.page, text, source: 'ocr', confidence: ocrPage.confidence };
    applied.push(ocrPage.page);
    if (typeof ocrPage.confidence === 'number') {
      confidenceSum += ocrPage.confidence;
      confidenceCount += 1;
    }
  }
  return {
    appliedPages: applied.sort((a, b) => a - b),
    confidence: confidenceCount > 0 ? Math.round(confidenceSum / confidenceCount) : null,
  };
}

/** The excerpt around a character offset — used by Ask AI evidence and review. */
export function excerptAround(
  text: string,
  start: number,
  end: number,
  radius = 120,
): { excerpt: string; start: number; end: number } {
  const from = Math.max(0, start - radius);
  const to = Math.min(text.length, end + radius);
  const prefix = from > 0 ? '…' : '';
  const suffix = to < text.length ? '…' : '';
  return {
    excerpt: `${prefix}${text.slice(from, to).replace(/\s+/g, ' ').trim()}${suffix}`,
    start: from,
    end: to,
  };
}

/** The block that contains an offset, so a citation can name a page or heading. */
export function blockAt(blocks: TextBlock[], offset: number): TextBlock | null {
  let low = 0;
  let high = blocks.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const block = blocks[mid];
    if (offset < block.start) high = mid - 1;
    else if (offset > block.end) low = mid + 1;
    else return block;
  }
  return null;
}
