/**
 * Stage 2 & 3 of the pipeline: content extraction and text normalisation.
 *
 * "Extraction" here means exactly one honest thing: deciding what text LMRU
 * actually has for a memory. Notes and text have all of it. A saved link has
 * only what the user typed plus the address — LMRU never fetches the page. A
 * document has text only when the file was a plain-text file that was really
 * read at import time. Photos and audio have none unless OCR or transcription
 * genuinely produced it, which this build cannot do.
 *
 * When there is no text, the pipeline says so (`readable: false`) and the UI
 * shows "not analysed" rather than an empty-looking analysis.
 */

import type { ContentKind, Memory } from '../../types';

export interface ExtractedContent {
  kind: ContentKind;
  /** The text the later stages may read. Empty when nothing was readable. */
  text: string;
  title: string;
  readable: boolean;
  /** Honest one-liners about what could not be read. */
  notes: string[];
}

const MAX_TEXT = 20_000;

/** Collapse whitespace and strip control characters — original text is kept elsewhere. */
export function normaliseText(input: string): string {
  return input
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_TEXT);
}

/** Lowercase, accent-free, punctuation-free form used only for matching. */
export function matchKey(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function slug(input: string): string {
  return matchKey(input).replace(/\s+/g, '-').slice(0, 60) || 'x';
}

function isImportedFile(memory: Memory): boolean {
  return Boolean(memory.fileName);
}

/**
 * Decide what text exists for this memory and what could not be read.
 */
export function extractContent(memory: Memory): ExtractedContent {
  const title = normaliseText(memory.title);
  const body = normaliseText(memory.content ?? '');
  const notes: string[] = [];

  const hasFile = isImportedFile(memory);
  const fileType = (memory.fileType ?? '').toLowerCase();
  const fileName = (memory.fileName ?? '').toLowerCase();
  const isTextFile =
    fileType.startsWith('text/') || /\.(txt|md|markdown|rtf|csv)$/.test(fileName);

  /* ---------- photos ---------- */
  if (memory.type === 'photo') {
    notes.push(
      'Image contents were not read: this build has no OCR or image understanding. Only the text you saved with the photo is analysed.',
    );
    const text = normaliseText([title, body].filter(Boolean).join('\n'));
    return {
      kind: 'photo',
      text,
      title,
      readable: text.length > 0,
      notes,
    };
  }

  /* ---------- audio / voice ---------- */
  if (memory.type === 'voice') {
    const transcript = normaliseText(memory.transcript ?? '');
    if (transcript) {
      const text = normaliseText([title, body, transcript].filter(Boolean).join('\n'));
      return { kind: 'audio-transcript', text, title, readable: true, notes };
    }
    if (hasFile) {
      notes.push(
        'The recording was not transcribed automatically — only the text you added is analysed. Real transcription needs the native build or a speech service.',
      );
    }
    const text = normaliseText([title, body].filter(Boolean).join('\n'));
    return { kind: 'audio', text, title, readable: text.length > 0, notes };
  }

  /* ---------- imported documents ---------- */
  if (hasFile && !isTextFile) {
    notes.push(
      `“${memory.fileName}” is a binary document: LMRU stored a reference to it, not its text, and this build has no PDF/DOCX parser. Nothing inside the file was read.`,
    );
    const text = normaliseText([title, body].filter(Boolean).join('\n'));
    return {
      kind: 'document-binary',
      text,
      title,
      readable: text.length > 0,
      notes,
    };
  }

  if (hasFile && isTextFile) {
    const text = normaliseText([title, body].filter(Boolean).join('\n'));
    return { kind: 'document-text', text, title, readable: text.length > 0, notes };
  }

  /* ---------- links ---------- */
  if (memory.type === 'link') {
    notes.push(
      'Only the address and the text you saved were analysed — LMRU does not fetch or scrape the page.',
    );
    const text = normaliseText([title, body, memory.url ?? ''].filter(Boolean).join('\n'));
    return { kind: 'link', text, title, readable: text.length > 0, notes };
  }

  /* ---------- dates / events / notes ---------- */
  const kind: ContentKind = memory.type === 'event' ? 'event' : 'note';
  const text = normaliseText(
    [
      title,
      body,
      memory.importantDateLabel ?? '',
      memory.location ?? '',
      (memory.tags ?? []).join(', '),
      memory.url ?? '',
    ]
      .filter(Boolean)
      .join('\n'),
  );
  return { kind, text, title, readable: text.length > 0, notes };
}

export function wordCount(text: string): number {
  const words = text.split(/\s+/).filter(Boolean);
  return words.length;
}

/** Cheap stable hash — used to notice when a memory's text changed. */
export function fingerprint(text: string): string {
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return `${text.length.toString(36)}-${(hash >>> 0).toString(36)}`;
}
