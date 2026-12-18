/**
 * Plain text and Markdown extraction — v1.6.
 *
 * The simplest real extractor in the pipeline: decode the bytes as UTF-8 and
 * keep them. Markdown structure is preserved well enough to be useful (headings
 * stay headings, list markers stay list markers) because the text is stored
 * verbatim rather than reformatted.
 *
 * Two honesty rules:
 *   · a file that cannot be decoded as UTF-8 is not "empty" — it is reported as
 *     unreadable text, with the encoding guess that was tried;
 *   · a file that decodes to nothing but whitespace is reported as empty, which
 *     is a real, separate outcome.
 */

export interface TextExtraction {
  ok: boolean;
  text: string;
  /** Markdown headings found, in order (used for the suggested title). */
  headings: string[];
  lineCount: number;
  charCount: number;
  reason?: string;
  notes: string[];
}

const MAX_CHARS = 500_000;

export function extractText(bytes: Uint8Array, kind: 'text' | 'markdown'): TextExtraction {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Not UTF-8: fall back to a lossless single-byte decode rather than
    // mangling the file, and say which fallback was used.
    text = new TextDecoder('windows-1252').decode(bytes);
    const trimmed = text.trim();
    return {
      ok: trimmed.length > 0,
      text: trimmed.slice(0, MAX_CHARS),
      headings: [],
      lineCount: trimmed ? trimmed.split('\n').length : 0,
      charCount: trimmed.length,
      reason: trimmed
        ? undefined
        : 'The file decoded as text but contained no characters.',
      notes: ['This file is not UTF-8, so it was read as Windows-1252. Accented characters may differ.'],
    };
  }

  // Strip a UTF-8 BOM so it does not become the first character of the title.
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const trimmed = text.replace(/\r\n/g, '\n').trim();
  const lineCount = trimmed ? trimmed.split('\n').length : 0;

  if (trimmed.length === 0) {
    return {
      ok: false,
      text: '',
      headings: [],
      lineCount: 0,
      charCount: 0,
      reason: 'This file is empty — it contains no text at all.',
      notes: [],
    };
  }

  const notes: string[] = [];
  let body = trimmed;
  if (trimmed.length > MAX_CHARS) {
    body = trimmed.slice(0, MAX_CHARS);
    notes.push(`Only the first ${Math.round(MAX_CHARS / 1000)}k characters were kept.`);
  }

  const headings =
    kind === 'markdown'
      ? [...body.matchAll(/^(#{1,6})\s+(.+)$/gm)].map((match) => match[2].trim()).slice(0, 20)
      : [];

  return {
    ok: true,
    text: body,
    headings,
    lineCount,
    charCount: trimmed.length,
    notes,
  };
}
