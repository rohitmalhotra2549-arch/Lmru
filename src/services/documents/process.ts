/**
 * Turning one file into one record — v1.6.
 *
 * `processFile` does the reading (via `understand.ts`); `finishRecord` turns the
 * result into the record the review screen and the search index use.
 *
 * No step here saves anything as a memory. Importing a document is a *proposal*:
 * the user sees the original, the extracted text, the fields and the suggested
 * reminders, then decides. That is why `finishRecord` never touches the memory
 * store.
 */

import { classifyDocument, isSensitiveText, suggestTitle } from './classify';
import { extractFields } from './fields';
import type { DocumentRecord } from './types';
import { understandFile, type DocumentSource, type Extraction } from './understand';

export interface ProcessingDeps {
  /** Injected clock, so tests are not time-dependent. */
  now?: () => number;
}

const PREVIEW_CHARS = 700;
/**
 * How much extracted text is stored per document.
 *
 * A phone's localStorage is a few megabytes in total; a 400-page PDF can exceed
 * that on its own. The cap keeps one document from evicting the user's memories,
 * and the record says plainly when text was cut.
 */
const MAX_STORED_CHARS = 200_000;

export async function processFile(source: DocumentSource, _deps: ProcessingDeps = {}): Promise<Extraction> {
  return understandFile(source);
}

function cleanPreview(text: string): string {
  return text
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, PREVIEW_CHARS);
}

export function finishRecord(
  base: DocumentRecord,
  extraction: Extraction,
  file: DocumentSource,
  deps: ProcessingDeps = {},
): DocumentRecord {
  const now = new Date(deps.now ? deps.now() : Date.now()).toISOString();

  // Truncate before anything else looks at the text, so field offsets stay
  // inside the text that is actually stored.
  let text = extraction.text;
  let blocks = extraction.blocks;
  const notes = [...extraction.notes];
  if (text.length > MAX_STORED_CHARS) {
    text = text.slice(0, MAX_STORED_CHARS);
    blocks = blocks.filter((block) => block.start < text.length);
    notes.push(
      `Only the first ${Math.round(MAX_STORED_CHARS / 1000)}k characters are stored, so one file cannot fill the device.`,
    );
  }

  const fields = text.trim() ? extractFields(text, blocks) : [];
  const classification = classifyDocument({
    text,
    fileName: file.name,
    fieldTypes: fields.map((field) => field.type),
  });

  const status: DocumentRecord['status'] = !text.trim()
    ? extraction.support === 'unsupported' || extraction.support === 'reference'
      ? 'unsupported'
      : 'partial'
    : classification.confidence < 25
      ? 'partial'
      : 'done';

  const title = suggestTitle({
    fileName: file.name,
    text,
    category: classification.category,
    fields,
  });

  const record: DocumentRecord = {
    ...base,
    kind: extraction.kind,
    support: extraction.support,
    label: extraction.detection.label,
    summary: extraction.summary,
    status,
    text,
    textAvailable: text.trim().length > 0,
    blocks,
    fields,
    category: classification.category,
    categoryOrigin: 'rule',
    title,
    titleOrigin: 'auto',
    reason: extraction.reason,
    notes: [...notes, ...(extraction.detection.mismatch ? [extraction.detection.reason] : [])],
    pageCount: extraction.pageCount,
    pages: extraction.pages,
    ocr: extraction.ocr,
    needsTextRecognition: extraction.needsTextRecognition,
    origin: file.origin ?? 'file-input',
    uri: file.uri,
    durationSeconds: extraction.media?.durationSeconds ?? null,
    imageWidth: extraction.image?.width ?? extraction.media?.width ?? null,
    imageHeight: extraction.image?.height ?? extraction.media?.height ?? null,
    thumbnail: extraction.media?.thumbnail ?? null,
    preview: cleanPreview(text),
    extractedAt: now,
    durationMs: extraction.durationMs,
    attempts: base.attempts,
  };

  // A classification on a photo, or on text the pipeline could not read, is a
  // guess about a file name — say so rather than presenting it as a finding.
  if (!text.trim()) {
    record.category = extraction.kind === 'image' ? 'other' : record.category;
    record.notes.push('No text was read, so the type was not classified from content.');
  }

  return record;
}

/**
 * What a notification, a lock-screen preview or a list subtitle may show.
 * Sensitive documents report their type and nothing else.
 */
export function safePreview(record: DocumentRecord): string {
  if (record.excluded) return 'Excluded from search';
  if (!record.textAvailable) return record.reason ?? 'Content extraction unavailable';
  const sample = record.preview || record.text.slice(0, 200);
  if (isSensitiveText(sample) || isSensitiveText(record.title)) {
    return 'Hidden — this document looks sensitive';
  }
  return record.preview.split('\n').slice(0, 2).join(' · ').slice(0, 140);
}
