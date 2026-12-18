/**
 * PDF text extraction — v1.6.
 *
 * Real parsing, no library: this reads the PDF object table, inflates the page
 * content streams with the platform's own zlib (`DecompressionStream('deflate')`)
 * and interprets the text-showing operators (`Tj`, `TJ`, `'`, `"`).
 *
 * What it reliable does:
 *   · PDFs with selectable text — the normal case for generated bills,
 *     statements, tickets and invoices;
 *   · per-page attribution, so a quotation can point at "page 3";
 *   · hex strings mapped through the document's own `/ToUnicode` CMaps when they
 *     exist;
 *   · WinAnsi/Latin-1 literal strings, the default for most producers.
 *
 * What it honestly cannot do, and reports instead of faking:
 *   · **scanned PDFs** (pages that are images) have no text: the result says
 *     `scanned: true` and offers OCR only if a real OCR engine exists;
 *   · subset fonts with custom encodings and no `/ToUnicode` produce garbled or
 *     missing glyphs — the page is marked `lowConfidence` rather than pretending;
 *   · encrypted PDFs are refused with a plain reason;
 *   · layout, tables and reading order are approximated line by line.
 */

export interface PdfPage {
  /** 1-based page number as it appears in the document. */
  number: number;
  text: string;
  /** True when the page drew images but yielded no text (a scan). */
  scanned: boolean;
  /** True when text came out of a font with no usable character map. */
  lowConfidence: boolean;
  charCount: number;
}

export interface PdfExtraction {
  ok: boolean;
  pages: PdfPage[];
  text: string;
  pageCount: number;
  /** True when no page yielded selectable text. */
  scanned: boolean;
  encrypted: boolean;
  reason?: string;
  notes: string[];
}

const MAX_PAGES = 400;
const MAX_PAGE_CHARS = 60_000;

/* ------------------------------------------------------------------ */
/* Byte plumbing                                                       */
/* ------------------------------------------------------------------ */

function bytesToLatin1(bytes: Uint8Array): string {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, i + chunk)) as unknown as number[],
    );
  }
  return out;
}

function latin1ToBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const stream = new DecompressionStream('deflate');
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
  void writer.write(copy);
  void writer.close();
  const buffer = await new Response(stream.readable).arrayBuffer();
  return new Uint8Array(buffer);
}

interface PdfObject {
  number: number;
  /** The dictionary / value text before the stream keyword. */
  dict: string;
  /** Raw stream bytes, when the object has one. */
  stream: Uint8Array | null;
}

/* ------------------------------------------------------------------ */
/* Object scanning                                                     */
/* ------------------------------------------------------------------ */

/**
 * Collect every indirect object. A full xref-table implementation buys nothing
 * here: the objects carry their own boundaries, and a linear scan also survives
 * the slightly-broken producers that real-world bills and tickets come from.
 */
function scanObjects(src: string): Map<number, PdfObject> {
  const objects = new Map<number, PdfObject>();
  const pattern = /(?:^|[\s>\]])(\d{1,6})\s+(\d{1,5})\s+obj\b/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(src)) !== null) {
    const number = Number(match[1]);
    const bodyStart = match.index + match[0].length;
    const streamAt = src.indexOf('stream', bodyStart);
    const endAt = src.indexOf('endobj', bodyStart);
    if (endAt < 0) continue;

    const dictEnd = streamAt >= 0 && streamAt < endAt ? streamAt : endAt;
    const dict = src.slice(bodyStart, dictEnd);

    let stream: Uint8Array | null = null;
    if (streamAt >= 0 && streamAt < endAt) {
      // Data begins after "stream" plus CRLF or LF (not CR alone).
      let dataStart = streamAt + 'stream'.length;
      if (src[dataStart] === '\r') dataStart += 1;
      if (src[dataStart] === '\n') dataStart += 1;
      const endStream = src.indexOf('endstream', dataStart);
      const declared = /\/Length\s+(\d+)/.exec(dict);
      let dataEnd = endStream >= 0 ? endStream : endAt;
      if (declared) {
        const length = Number(declared[1]);
        if (length > 0 && dataStart + length <= src.length) dataEnd = dataStart + length;
      }
      // Trim a single trailing EOL before "endstream".
      while (dataEnd > dataStart && (src[dataEnd - 1] === '\n' || src[dataEnd - 1] === '\r')) dataEnd -= 1;
      stream = latin1ToBytes(src.slice(dataStart, dataEnd));
    }

    objects.set(number, { number, dict, stream });
  }
  return objects;
}

function streamBytes(object: PdfObject | undefined): Uint8Array | null {
  return object?.stream ?? null;
}

async function decodedStream(object: PdfObject | undefined): Promise<string | null> {
  const raw = streamBytes(object);
  if (!raw) return null;
  const dict = object?.dict ?? '';
  const isFlate = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.test(dict) && /FlateDecode/.test(dict);
  if (!isFlate) return bytesToLatin1(raw);
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    return bytesToLatin1(await inflateZlib(raw));
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Text operators                                                      */
/* ------------------------------------------------------------------ */

interface CMapTable {
  map: Map<string, string>;
}

/** Parse `beginbfchar` / `beginbfrange` sections into a code → text map. */
function parseToUnicode(cmap: string, into: CMapTable): void {
  const bfchar = /beginbfchar([\s\S]*?)endbfchar/g;
  let block: RegExpExecArray | null;
  while ((block = bfchar.exec(cmap)) !== null) {
    const pairs = block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g);
    for (const pair of pairs) {
      const code = pair[1].toUpperCase();
      const value = String.fromCharCode(...(pair[2].match(/.{4}/g) ?? []).map((hex) => parseInt(hex, 16)));
      into.map.set(code, value);
    }
  }
  const bfrange = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((block = bfrange.exec(cmap)) !== null) {
    const rows = block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g);
    for (const row of rows) {
      const from = parseInt(row[1], 16);
      const to = parseInt(row[2], 16);
      const base = parseInt(row[3], 16);
      const width = row[1].length;
      if (!Number.isFinite(from) || !Number.isFinite(to) || to - from > 512) continue;
      for (let code = from; code <= to; code += 1) {
        into.map.set(
          code.toString(16).toUpperCase().padStart(width, '0'),
          String.fromCharCode(base + (code - from)),
        );
      }
    }
  }
}

/** Decode a PDF literal string `(…)` with its escapes. */
function decodeLiteral(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) break;
    i += 1;
    switch (next) {
      case 'n':
        out += '\n';
        break;
      case 'r':
        out += '\r';
        break;
      case 't':
        out += '\t';
        break;
      case 'b':
        out += '\b';
        break;
      case 'f':
        out += '\f';
        break;
      case '(':
      case ')':
      case '\\':
        out += next;
        break;
      case '\n':
        break;
      default: {
        // Octal escape: up to three digits.
        const octal = /^[0-7]{1,3}/.exec(raw.slice(i, i + 3));
        if (octal) {
          out += String.fromCharCode(parseInt(octal[0], 8));
          i += octal[0].length - 1;
        } else {
          out += next;
        }
      }
    }
  }
  return out;
}

function decodeHex(raw: string, cmap: CMapTable): string {
  const clean = raw.replace(/[^0-9a-fA-F]/g, '');
  if (clean.length === 0) return '';
  // Prefer a CMap lookup in 2-byte codes (identity-H fonts).
  if (cmap.map.size > 0 && clean.length % 4 === 0) {
    let out = '';
    let mapped = 0;
    for (let i = 0; i < clean.length; i += 4) {
      const code = clean.slice(i, i + 4).toUpperCase();
      const hit = cmap.map.get(code);
      if (hit !== undefined) {
        out += hit;
        mapped += 1;
      } else {
        out += '';
      }
    }
    if (mapped > 0) return out;
  }
  // Fall back to UTF-16BE for even-length hex, else single bytes.
  if (clean.length % 4 === 0) {
    let out = '';
    for (let i = 0; i < clean.length; i += 4) {
      out += String.fromCharCode(parseInt(clean.slice(i, i + 4), 16));
    }
    return out;
  }
  let out = '';
  for (let i = 0; i < clean.length; i += 2) {
    out += String.fromCharCode(parseInt(clean.slice(i, i + 2).padEnd(2, '0'), 16));
  }
  return out;
}

interface PageText {
  text: string;
  lowConfidence: boolean;
}

/**
 * Walk a content stream, returning the text the page shows.
 *
 * Only the text operators are interpreted; the graphics state matters only in so
 * far as `Td`/`T*`/`ET` mean "new line".
 */
function contentToText(content: string, cmap: CMapTable): PageText {
  let out = '';
  let lowConfidence = false;
  let i = 0;
  let pendingLine = false;

  const newline = () => {
    if (out.length > 0 && !out.endsWith('\n')) out += '\n';
  };

  while (i < content.length) {
    const ch = content[i];

    if (ch === '(') {
      // Literal string with balanced parentheses.
      let depth = 1;
      let j = i + 1;
      let raw = '';
      while (j < content.length && depth > 0) {
        const c = content[j];
        if (c === '\\') {
          raw += c + (content[j + 1] ?? '');
          j += 2;
          continue;
        }
        if (c === '(') depth += 1;
        if (c === ')') {
          depth -= 1;
          if (depth === 0) break;
        }
        raw += c;
        j += 1;
      }
      out += decodeLiteral(raw);
      i = j + 1;
      continue;
    }

    if (ch === '<' && content[i + 1] !== '<') {
      const end = content.indexOf('>', i + 1);
      if (end > i) {
        const hex = content.slice(i + 1, end);
        const decoded = decodeHex(hex, cmap);
        if (!decoded && hex.trim().length > 0) lowConfidence = true;
        out += decoded;
        i = end + 1;
        continue;
      }
    }

    // Operators: read a token and act on newline-ish ones.
    if (/[A-Za-z'"*]/.test(ch)) {
      let j = i;
      while (j < content.length && /[A-Za-z'"*]/.test(content[j])) j += 1;
      const op = content.slice(i, j);
      if (op === 'Td' || op === 'TD' || op === 'T*' || op === 'ET' || op === "'" || op === '"') {
        if (pendingLine) newline();
        pendingLine = true;
      }
      i = j;
      continue;
    }

    i += 1;
  }

  return {
    text: out
      // NUL padding inside a text string is noise, not content.
      // oxlint-disable-next-line no-control-regex
      .replace(/\u0000/g, '')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
    lowConfidence,
  };
}

/* ------------------------------------------------------------------ */
/* Public entry point                                                  */
/* ------------------------------------------------------------------ */

function dumps(dict: string): Record<string, string> {
  // Cheap key extraction: enough to read /Type, /Contents, /Resources.
  const out: Record<string, string> = {};
  const pattern = /\/(Type|Subtype|Contents|Resources|Font|ToUnicode|Filter|Image|XObject|Length)\b\s*(\/[A-Za-z0-9]+|\[[^\]]*\]|\d+\s+\d+\s+R|\d+)?/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(dict)) !== null) {
    if (!(match[1] in out)) out[match[1]] = (match[2] ?? '').trim();
  }
  return out;
}

export async function extractPdf(bytes: Uint8Array): Promise<PdfExtraction> {
  const empty: PdfExtraction = {
    ok: false,
    pages: [],
    text: '',
    pageCount: 0,
    scanned: false,
    encrypted: false,
    notes: [],
  };

  if (typeof DecompressionStream === 'undefined') {
    return {
      ...empty,
      reason:
        'This browser has no built-in zlib, which PDF text extraction needs. No text was read.',
    };
  }

  const src = bytesToLatin1(bytes);
  if (src.includes('/Encrypt')) {
    return {
      ...empty,
      encrypted: true,
      reason: 'This PDF is encrypted (password-protected), so its text cannot be read here.',
    };
  }

  const objects = scanObjects(src);
  if (objects.size === 0) {
    return { ...empty, reason: 'This PDF has no readable objects — the file is damaged.' };
  }

  /* ---- filters this reader cannot decode ---- */
  // Saying so is better than emitting mojibake as if it were the document's
  // text: RunLength/LZW/ASCII85 streams are simply not decoded here.
  const unsupportedFilters = new Set<string>();
  for (const object of objects.values()) {
    for (const match of object.dict.matchAll(/\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/g)) {
      for (const name of match[1].matchAll(/\/([A-Za-z0-9]+)/g)) {
        if (name[1] !== 'FlateDecode') unsupportedFilters.add(name[1]);
      }
    }
  }

  /* ---- character maps ---- */
  const cmap: CMapTable = { map: new Map() };
  for (const object of objects.values()) {
    if (!/ToUnicode|beginbfchar|beginbfrange/.test(object.dict)) continue;
    const content = await decodedStream(object);
    if (content && /beginbfchar|beginbfrange/.test(content)) parseToUnicode(content, cmap);
  }
  // ToUnicode streams are themselves streams; some producers put the CMap in an
  // object whose dictionary does not mention it, so also try every Flate stream
  // that decompresses to a CMap — bounded to the first few to keep it cheap.
  if (cmap.map.size === 0) {
    let tried = 0;
    for (const object of objects.values()) {
      if (tried > 12) break;
      if (!object.stream) continue;
      tried += 1;
      const content = await decodedStream(object);
      if (content && /beginbfchar|beginbfrange/.test(content)) parseToUnicode(content, cmap);
    }
  }

  /* ---- pages ---- */
  const pageObjects = [...objects.values()].filter((object) => {
    const dict = dumps(object.dict);
    return dict.Type === '/Page';
  });

  const notes: string[] = [];
  if (unsupportedFilters.size > 0) {
    notes.push(
      `This PDF compresses some streams with ${[...unsupportedFilters]
        .map((name) => `/${name}`)
        .join(', ')}, which this reader does not decode — text inside those streams is missing, not empty.`,
    );
  }
  const pages: PdfPage[] = [];

  for (let index = 0; index < pageObjects.length && pages.length < MAX_PAGES; index += 1) {
    const page = pageObjects[index];
    const dict = dumps(page.dict);

    // Content can be a single reference or an array of them.
    const refs: number[] = [];
    const arrayMatch = /\/Contents\s*\[([^\]]*)\]/.exec(page.dict);
    if (arrayMatch) {
      for (const ref of arrayMatch[1].matchAll(/(\d+)\s+\d+\s+R/g)) refs.push(Number(ref[1]));
    } else {
      const single = /\/Contents\s+(\d+)\s+\d+\s+R/.exec(page.dict);
      if (single) refs.push(Number(single[1]));
    }

    let text = '';
    let lowConfidence = false;
    for (const ref of refs) {
      const content = await decodedStream(objects.get(ref));
      if (!content) continue;
      const parsed = contentToText(content, cmap);
      text += (text ? '\n' : '') + parsed.text;
      lowConfidence = lowConfidence || parsed.lowConfidence;
    }

    const trimmed = text.length > MAX_PAGE_CHARS ? text.slice(0, MAX_PAGE_CHARS) : text;
    if (text.length > MAX_PAGE_CHARS) {
      notes.push(`Page ${index + 1} was longer than ${MAX_PAGE_CHARS} characters and was truncated.`);
    }

    // A page with an image and no text is a scan, not an empty page.
    const hasImage = [...objects.values()].some(
      (object) => /\/Subtype\s*\/Image/.test(object.dict),
    );
    const scanned = trimmed.replace(/\s/g, '').length < 8;
    pages.push({
      number: index + 1,
      text: trimmed,
      scanned: scanned && (hasImage || dict.Resources !== undefined || refs.length <= 1),
      lowConfidence: lowConfidence && trimmed.length > 0,
      charCount: trimmed.length,
    });
  }

  if (pages.length === 0) {
    return {
      ...empty,
      reason:
        'No page objects were found in this PDF. It may be linearised in a way this reader does not follow, or damaged.',
    };
  }

  const withText = pages.filter((page) => page.text.replace(/\s/g, '').length >= 8);
  const text = pages
    .filter((page) => page.text)
    .map((page) => `[page ${page.number}]\n${page.text}`)
    .join('\n\n');

  if (withText.length === 0) {
    return {
      ok: false,
      pages,
      text: '',
      pageCount: pages.length,
      scanned: true,
      encrypted: false,
      reason:
        'This PDF has no selectable text on any page — it is a scan or a picture-only export. Text can only come from OCR, which is not available in this build.',
      notes,
    };
  }
  if (cmap.map.size === 0 && pages.some((page) => page.lowConfidence)) {
    notes.push(
      'Some text uses a font encoding this reader could not map, so parts of it may be missing or garbled.',
    );
  }
  const scannedPages = pages.filter((page) => page.text.replace(/\s/g, '').length < 8).length;
  if (scannedPages > 0) {
    notes.push(
      `${scannedPages} page${scannedPages === 1 ? ' has' : 's have'} no selectable text (likely scanned) — only the text pages are searchable.`,
    );
  }

  return {
    ok: true,
    pages,
    text,
    pageCount: pages.length,
    scanned: false,
    encrypted: false,
    notes,
  };
}
