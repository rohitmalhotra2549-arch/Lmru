/**
 * File type detection by content — v1.6.
 *
 * A file's name is a claim, not a fact: a `.pdf` can be an HTML page, a `.jpg`
 * can be a text file, and a scanner can hand over `.zip` for a `.docx`. This
 * module reads the first bytes and decides what the file actually is, then
 * cross-checks the name and MIME type.
 *
 * Verdicts are deliberately three-way:
 *   · `supported`   — a real extractor exists in `extract/`;
 *   · `reference`   — a real format the app cannot read locally (audio, video,
 *                     unknown images): metadata only, contents untouched;
 *   · `unsupported` — nothing useful can be done; the reason is returned and
 *                     shown to the user verbatim.
 *
 * No guess is ever presented as certainty: `confidence` says how sure the
 * sniffing is, and `reason` says why.
 */

export type FileKind =
  | 'pdf'
  | 'docx'
  | 'text'
  | 'markdown'
  | 'image'
  | 'audio'
  | 'video'
  | 'zip'
  | 'unknown';

export type Support = 'supported' | 'reference' | 'unsupported';

export interface Detection {
  kind: FileKind;
  support: Support;
  /** Best label for the UI ("PDF document", "JPEG image"). */
  label: string;
  mime: string;
  /** 0–1: how sure the sniffing is (content > header > extension > name). */
  confidence: number;
  /** Why this verdict was reached — shown to the user. */
  reason: string;
  /** How the verdict was reached, for the report and the review screen. */
  source: 'content' | 'mime' | 'extension' | 'name';
  /** True when the bytes disagree with the file name. */
  mismatch: boolean;
}

const IMAGE_LABEL: Record<string, string> = {
  jpeg: 'JPEG image',
  png: 'PNG image',
  webp: 'WebP image',
  gif: 'GIF image',
  bmp: 'BMP image',
  heic: 'HEIC image',
};

const AUDIO_LABEL: Record<string, string> = {
  wav: 'WAV audio',
  mp3: 'MP3 audio',
  m4a: 'M4A audio',
  ogg: 'OGG audio',
  flac: 'FLAC audio',
  webm: 'WebM audio',
};

const TEXT_EXTENSIONS = new Set(['txt', 'text', 'md', 'markdown', 'log', 'csv', 'json', 'rtf']);

function extensionOf(name: string): string {
  const parts = name.toLowerCase().split('.');
  return parts.length > 1 ? parts.pop() ?? '' : '';
}

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  let out = '';
  for (let i = start; i < Math.min(bytes.length, start + length); i += 1) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function looksLikeText(bytes: Uint8Array): boolean {
  // A text file has no NUL bytes and decodes cleanly as UTF-8 (or is plain
  // ASCII). A single accidental high byte in a binary file is not enough.
  const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
  for (const byte of sample) {
    if (byte === 0) return false;
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(sample);
    return true;
  } catch {
    return false;
  }
}

/**
 * Classify a file from its bytes, with the name/MIME as corroboration rather
 * than authority.
 */
export function detectFile(input: {
  name: string;
  mime?: string;
  bytes: Uint8Array;
}): Detection {
  const { name, bytes } = input;
  const mime = (input.mime ?? '').toLowerCase();
  const ext = extensionOf(name);
  const ascii = readAscii(bytes, 0, 8);

  const make = (
    kind: FileKind,
    support: Support,
    label: string,
    resolvedMime: string,
    confidence: number,
    reason: string,
    from: Detection['source'],
    nameAgrees: boolean,
  ): Detection => ({
    kind,
    support,
    label,
    mime: resolvedMime,
    confidence,
    reason,
    source: from,
    mismatch: from === 'content' && !nameAgrees,
  });

  /* ---------------- content sniffing ---------------- */

  if (bytes.length === 0) {
    return make('unknown', 'unsupported', 'Empty file', mime, 1, 'This file has no content at all (0 bytes).', 'content', false);
  }

  // PDF: the header may be preceded by junk in some writers, so search the
  // first kilobyte rather than only offset 0.
  const head = readAscii(bytes, 0, Math.min(bytes.length, 1024));
  const pdfAt = head.indexOf('%PDF-');
  if (pdfAt >= 0) {
    return make(
      'pdf',
      'supported',
      'PDF document',
      'application/pdf',
      1,
      'Read the PDF header from the file contents.',
      'content',
      ext === 'pdf',
    );
  }

  if (bytes[0] === 0x89 && ascii.startsWith('\x89PNG')) {
    return make('image', 'supported', IMAGE_LABEL.png, 'image/png', 1, 'PNG signature found in the file header.', 'content', ext === 'png');
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return make(
      'image',
      'supported',
      IMAGE_LABEL.jpeg,
      'image/jpeg',
      1,
      'JPEG start-of-image marker found in the file header.',
      'content',
      ext === 'jpg' || ext === 'jpeg',
    );
  }
  // WebP: "RIFF" .... "WEBP"
  if (ascii.startsWith('RIFF') && readAscii(bytes, 8, 4) === 'WEBP') {
    return make('image', 'supported', IMAGE_LABEL.webp, 'image/webp', 1, 'RIFF/WEBP container header found.', 'content', ext === 'webp');
  }
  if (ascii.startsWith('GIF8')) {
    return make('image', 'reference', IMAGE_LABEL.gif, 'image/gif', 1, 'GIF 87a/89a header found.', 'content', ext === 'gif');
  }
  if (ascii.startsWith('%!PS')) {
    return make('unknown', 'unsupported', 'PostScript file', 'application/postscript', 1, 'PostScript is not a format this app can read. Convert it to PDF first.', 'content', ext === 'ps');
  }
  if (ascii.startsWith('{\\rtf')) {
    return make('unknown', 'unsupported', 'Rich Text (RTF) file', 'application/rtf', 1, 'RTF stores its text with embedded control codes that this app does not decode; save it as TXT or DOCX instead.', 'content', ext === 'rtf');
  }

  // ZIP family — DOCX is a ZIP with a specific first entry / [Content_Types].xml
  if (bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07)) {
    // Look for the DOCX signature entry near the start of the file.
    const window = readAscii(bytes, 0, Math.min(bytes.length, 4096));
    if (window.includes('[Content_Types].xml') || window.includes('word/')) {
      return make(
        'docx',
        'supported',
        'Word document (DOCX)',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        0.95,
        'ZIP container with Word document parts found.',
        'content',
        ext === 'docx',
      );
    }
    return make('zip', 'unsupported', 'ZIP archive', 'application/zip', 0.9, 'This is a ZIP archive, not a document. Extract it first.', 'content', ext === 'zip');
  }

  // Audio containers with a reliable header.
  if (ascii.startsWith('RIFF') && readAscii(bytes, 8, 4) === 'WAVE') {
    return make('audio', 'reference', AUDIO_LABEL.wav, 'audio/wav', 1, 'RIFF/WAVE header found.', 'content', ext === 'wav');
  }
  if (ascii.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0 && ext === 'mp3')) {
    return make('audio', 'reference', AUDIO_LABEL.mp3, 'audio/mpeg', 0.9, 'MPEG audio frame header found.', 'content', ext === 'mp3');
  }
  if (ascii.startsWith('OggS')) {
    return make('audio', 'reference', AUDIO_LABEL.ogg, 'audio/ogg', 1, 'Ogg container header found.', 'content', ext === 'ogg');
  }
  if (ascii.startsWith('fLaC')) {
    return make('audio', 'reference', AUDIO_LABEL.flac, 'audio/flac', 1, 'FLAC stream marker found.', 'content', ext === 'flac');
  }
  // MP4/M4A/MOV share the ISO base-media container: ....ftyp
  if (readAscii(bytes, 4, 4) === 'ftyp') {
    const brand = readAscii(bytes, 8, 4).toLowerCase();
    const isAudio = brand.startsWith('m4a') || brand === 'm4b';
    if (isAudio) {
      return make('audio', 'reference', AUDIO_LABEL.m4a, 'audio/mp4', 0.95, 'MP4 container with an audio brand found.', 'content', ext === 'm4a');
    }
    return make('video', 'reference', 'Video (MP4)', 'video/mp4', 0.95, 'MP4/MOV container header found.', 'content', ['mp4', 'mov', 'm4v'].includes(ext));
  }
  if (ascii.startsWith('\x1aE\xdf\xa3')) {
    return make('video', 'reference', 'Video (WebM/Matroska)', 'video/webm', 0.9, 'Matroska/WebM container header found.', 'content', ['webm', 'mkv'].includes(ext));
  }

  /* ---------------- name / MIME corroboration ---------------- */

  if (mime.includes('pdf') || ext === 'pdf') {
    // Plain text that claims to be a PDF is text. Content beats the name, and
    // the disagreement is reported rather than silently trusted either way.
    if (looksLikeText(bytes)) {
      return make(
        'text',
        'supported',
        'Text file (named as a PDF)',
        'text/plain',
        0.7,
        'The name says PDF, but the contents are plain text — the name does not match what is inside.',
        'content',
        false,
      );
    }
    return make(
      'pdf',
      'unsupported',
      'Damaged PDF',
      'application/pdf',
      0.4,
      'The file is named or typed as a PDF but does not start with a PDF header, so it is damaged or mislabelled.',
      mime.includes('pdf') ? 'mime' : 'extension',
      true,
    );
  }
  if (mime.startsWith('image/')) {
    return make('image', 'reference', 'Image (format not recognised)', mime, 0.5, `This image format (${mime}) cannot be decoded locally, so only its file details are kept.`, 'mime', false);
  }
  if (mime.startsWith('audio/')) {
    return make('audio', 'reference', 'Audio (format not recognised)', mime, 0.5, `This audio format (${mime}) has no local decoder, so only its file details are kept.`, 'mime', false);
  }
  if (mime.startsWith('video/')) {
    return make('video', 'reference', 'Video (format not recognised)', mime, 0.5, `This video format (${mime}) has no local decoder, so only its file details are kept.`, 'mime', false);
  }
  if (TEXT_EXTENSIONS.has(ext) || mime.startsWith('text/')) {
    if (!looksLikeText(bytes)) {
      return make('unknown', 'unsupported', 'Binary file with a text extension', mime, 0.6, 'The name says text, but the bytes are not valid UTF-8 text.', 'extension', true);
    }
    const markdown = ext === 'md' || ext === 'markdown' || mime === 'text/markdown';
    return make(
      markdown ? 'markdown' : 'text',
      'supported',
      markdown ? 'Markdown file' : 'Text file',
      markdown ? 'text/markdown' : mime || 'text/plain',
      0.9,
      'The contents decode as UTF-8 text.',
      'extension',
      false,
    );
  }

  if (looksLikeText(bytes)) {
    return make('text', 'supported', 'Text file', 'text/plain', 0.6, 'The contents decode as UTF-8 text, whatever the file is called.', 'content', false);
  }

  return make(
    'unknown',
    'unsupported',
    'Unrecognised file',
    mime || 'application/octet-stream',
    0,
    `The file contents do not match any format this app can read${ext ? ` (name suggests “.${ext}”)` : ''}. Nothing was extracted.`,
    'content',
    false,
  );
}

/** Short sentence the UI shows for a file that cannot be processed. */
export function unsupportedExplanation(detection: Detection): string {
  switch (detection.kind) {
    case 'zip':
      return 'ZIP archives are containers, not documents. Extract the file you need and add that instead.';
    case 'unknown':
      return detection.reason;
    default:
      return detection.reason;
  }
}
