/**
 * DOCX text extraction — v1.6.
 *
 * A DOCX stores its body as XML in `word/document.xml`. This walks that XML with
 * the platform's own parser and pulls out what a reader would see: headings,
 * paragraphs and table rows — preserving the order they appear in.
 *
 * What it does NOT do, and says so:
 *   · no styling, images, footnotes, comments, headers/footers or tracked changes;
 *   · no OCR of embedded images;
 *   · text inside text boxes and drawings is skipped (they are not in the body
 *     flow, and guessing at them would mean inventing reading order).
 *
 * Every paragraph is attributed to a block index so a quotation can point back
 * to where in the document it came from.
 */

import { capabilities, readEntryByName } from '../zip';

export interface DocxBlock {
  kind: 'heading' | 'paragraph' | 'table-row';
  /** 1–6 for headings, absent otherwise. */
  level?: number;
  text: string;
  /** Cell texts for a table row. */
  cells?: string[];
}

export interface DocxExtraction {
  ok: boolean;
  blocks: DocxBlock[];
  text: string;
  /** Why it failed, in plain language. */
  reason?: string;
  /** Things worth telling the user (e.g. "tables flattened"). */
  notes: string[];
}

const MAX_CHARS = 400_000;

function textOf(node: Element): string {
  // `w:t` holds the run text; tabs and breaks are structural.
  let out = '';
  const walker = node.ownerDocument.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let current = walker.currentNode as Node | null;
  while (current) {
    if (current.nodeType === Node.TEXT_NODE) {
      const parent = current.parentElement;
      if (parent && parent.tagName.toLowerCase().endsWith('t')) {
        out += current.nodeValue ?? '';
      }
    } else if (current.nodeType === Node.ELEMENT_NODE) {
      const tag = (current as Element).tagName.toLowerCase();
      if (tag.endsWith('tab')) out += '\t';
      if (tag.endsWith('br') || tag.endsWith('cr')) out += '\n';
    }
    current = walker.nextNode();
  }
  return out.replace(/\u00a0/g, ' ');
}

function localName(el: Element): string {
  return el.tagName.includes(':') ? el.tagName.split(':').pop()!.toLowerCase() : el.tagName.toLowerCase();
}

function headingLevel(paragraph: Element): number | null {
  const style = paragraph.getElementsByTagName('w:pStyle')[0] ?? null;
  const value = style?.getAttribute('w:val') ?? '';
  const match = /^heading\s*([1-6])$/i.exec(value);
  if (match) return Number(match[1]);
  if (/^title$/i.test(value)) return 1;
  if (/^subtitle$/i.test(value)) return 2;
  return null;
}

export async function extractDocx(bytes: Uint8Array): Promise<DocxExtraction> {
  const caps = capabilities();
  let xmlBytes: Uint8Array | null;
  try {
    xmlBytes = await readEntryByName(bytes, 'word/document.xml');
  } catch (error) {
    return {
      ok: false,
      blocks: [],
      text: '',
      reason:
        error instanceof Error
          ? error.message
          : 'This Word document could not be opened.',
      notes: [],
    };
  }
  if (!xmlBytes) {
    return {
      ok: false,
      blocks: [],
      text: '',
      reason:
        'This file is a ZIP container but it has no Word document body inside it, so it is not a readable DOCX.',
      notes: [],
    };
  }
  if (!caps.deflate) {
    // readEntryByName has already thrown in that case for deflated entries;
    // this is the belt-and-braces path for a future stored-but-huge file.
    return {
      ok: false,
      blocks: [],
      text: '',
      reason: 'This browser cannot decompress the document body.',
      notes: [],
    };
  }

  const xml = new TextDecoder('utf-8').decode(xmlBytes);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) {
    return {
      ok: false,
      blocks: [],
      text: '',
      reason: 'The Word document body is not valid XML, so it could not be read.',
      notes: [],
    };
  }

  const body = doc.getElementsByTagName('w:body')[0] ?? doc.documentElement;
  const blocks: DocxBlock[] = [];
  let text = '';
  const notes: string[] = [];
  let tableCount = 0;

  const push = (block: DocxBlock) => {
    if (!block.text.trim() && !(block.cells && block.cells.length)) return;
    blocks.push(block);
    if (block.kind === 'table-row' && block.cells) {
      text += `${block.cells.join(' | ')}\n`;
    } else {
      const prefix = block.kind === 'heading' ? `${'#'.repeat(block.level ?? 1)} ` : '';
      text += `${prefix}${block.text.trim()}\n`;
    }
    if (text.length > MAX_CHARS) throw new Error('too-long');
  };

  try {
    for (const child of Array.from(body.children)) {
      const name = localName(child);
      if (name === 'p') {
        const level = headingLevel(child);
        push({
          kind: level ? 'heading' : 'paragraph',
          level: level ?? undefined,
          text: textOf(child),
        });
      } else if (name === 'tbl') {
        tableCount += 1;
        for (const row of Array.from(child.getElementsByTagName('w:tr'))) {
          const cells: string[] = [];
          for (const cell of Array.from(row.getElementsByTagName('w:tc'))) {
            cells.push(textOf(cell).replace(/\s+/g, ' ').trim());
          }
          push({ kind: 'table-row', text: cells.join(' | '), cells });
        }
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message === 'too-long') {
      notes.push(
        `Only the first ${Math.round(MAX_CHARS / 1000)}k characters were read — this document is very long.`,
      );
    } else {
      return {
        ok: false,
        blocks,
        text,
        reason: 'The Word document body could not be walked to the end.',
        notes,
      };
    }
  }

  if (blocks.length === 0) {
    return {
      ok: false,
      blocks: [],
      text: '',
      reason: 'This Word document has no text in its body — it may contain only images.',
      notes,
    };
  }
  if (tableCount > 0) {
    notes.push(`${tableCount} table${tableCount === 1 ? '' : 's'} read row by row; cell borders and merges are not reproduced.`);
  }

  return { ok: true, blocks, text: text.trim(), notes };
}
