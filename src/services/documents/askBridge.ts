/**
 * Documents inside Ask AI — v1.6.
 *
 * The assistant searches **extracted document text**, not file names. "How much
 * was the electricity bill last month?" has to find the number on page 1 of the
 * bill, quote the line it came from, and link back to the file — otherwise the
 * answer is a guess dressed as a citation.
 *
 * So every match carries:
 *   · the document it came from (id, title, file name, type);
 *   · the **verbatim excerpt** and the page / block it sits on;
 *   · a field, when the question asked for one (an amount, an invoice number,
 *     a warranty expiry), with the same excerpt discipline.
 *
 * Nothing here reads a document that is excluded, lacks text, or was deleted.
 * When no document matches, the caller says so rather than inventing evidence.
 */

import { loadDocuments } from './store';
import { categoryLabelFor } from './classify';
import type { DocumentField, DocumentRecord, FieldType } from './types';
import type { TextBlock } from './understand';

export interface DocumentMatch {
  documentId: string;
  memoryId: string | null;
  title: string;
  fileName: string;
  categoryLabel: string;
  /** 0–1 within this answer; comparable only to other matches here. */
  score: number;
  reasons: string[];
  /** Verbatim text from the document. */
  excerpt: string;
  page: number | null;
  blockIndex: number | null;
  /** Offsets into the document's text, for highlighting the excerpt in place. */
  start: number;
  end: number;
  field?: { type: FieldType; value: string; normalised: string };
  fieldLabel?: string;
  fieldValue?: string;
  fieldNormalised?: string;
  /** Document date (from its own text), or the import date when it has none. */
  date: string | null;
  dateLabel: string;
  /** True when the cited page was read by on-device text recognition. */
  ocrPage?: boolean;
  ocrConfidence?: number | null;
}

/** Which field a question is really after. */
function fieldIntent(question: string): FieldType | null {
  const q = question.toLowerCase();
  if (/\b(how\s+much|amount|total|cost|price|paid|bill|charges?)\b/.test(q)) return 'amount';
  if (/\b(invoice|bill\s+number|inv\b)/.test(q)) return 'invoice-number';
  if (/\b(order\s+(number|no|id|#)|order\s+id)\b/.test(q)) return 'order-id';
  if (/\b(booking|reservation|pnr|confirmation)\b/.test(q)) return 'booking-ref';
  if (/\b(warranty|guarantee|expires?|expiry|valid\s+(till|until))\b/.test(q)) return 'warranty-expiry';
  if (/\b(phone|mobile|contact\s+number|call)\b/.test(q)) return 'phone';
  if (/\b(email|mail\s+id|e-mail)\b/.test(q)) return 'email';
  if (/\b(address|located|where\s+is)\b/.test(q)) return 'address';
  if (/\b(when|date|deadline|due)\b/.test(q)) return 'date';
  return null;
}

const FIELD_LABEL: Record<FieldType, string> = {
  amount: 'Amount',
  'invoice-number': 'Invoice number',
  'order-id': 'Order ID',
  'booking-ref': 'Booking reference',
  'warranty-expiry': 'Warranty expires',
  date: 'Date',
  phone: 'Phone',
  email: 'Email',
  address: 'Address',
  person: 'Person',
  organisation: 'Organisation',
  location: 'Location',
  instruction: 'Instruction',
  task: 'Task',
};

export function fieldLabel(type: FieldType): string {
  return FIELD_LABEL[type];
}

function blockFor(record: DocumentRecord, offset: number): TextBlock | null {
  for (const block of record.blocks) {
    if (offset >= block.start && offset <= block.end) return block;
  }
  return null;
}

function excerptFrom(record: DocumentRecord, offset: number, needle: string | null): {
  excerpt: string;
  start: number;
  end: number;
  block: TextBlock | null;
} {
  const block = blockFor(record, offset);
  if (block) {
    return { excerpt: block.text.trim(), start: block.start, end: block.end, block };
  }
  const lineStart = record.text.lastIndexOf('\n', offset) + 1;
  const lineEndRaw = record.text.indexOf('\n', offset);
  const lineEnd = lineEndRaw === -1 ? record.text.length : lineEndRaw;
  const line = record.text.slice(Math.max(0, lineStart - 0), lineEnd).trim();
  if (line) return { excerpt: line.slice(0, 300), start: lineStart, end: lineEnd, block: null };
  if (needle) {
    const index = record.text.toLowerCase().indexOf(needle.toLowerCase());
    if (index >= 0) {
      return {
        excerpt: record.text.slice(Math.max(0, index - 80), index + 160).replace(/\s+/g, ' ').trim(),
        start: Math.max(0, index - 80),
        end: index + 160,
        block: null,
      };
    }
  }
  return { excerpt: record.preview, start: 0, end: record.preview.length, block: null };
}

function documentDate(record: DocumentRecord): { date: string | null; label: string } {
  const dateField = record.fields
    .filter((field) => field.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(field.normalised))
    .sort((a, b) => b.confidence - a.confidence)[0];
  if (dateField) return { date: dateField.normalised, label: 'Document date' };
  const expiry = record.fields.find((field) => field.type === 'warranty-expiry');
  if (expiry) return { date: expiry.normalised, label: 'Warranty expires' };
  return { date: record.extractedAt ?? record.createdAt, label: 'Imported' };
}

/**
 * Search the documents the user has kept. `tokens` come from the question
 * understanding step, so stop words have already been removed.
 */
export function searchDocuments(input: {
  question: string;
  tokens: string[];
  limit?: number;
}): DocumentMatch[] {
  const limit = input.limit ?? 4;
  const question = input.question.toLowerCase();
  const intent = fieldIntent(question);
  const tokens = input.tokens.filter((token) => token.length > 2);

  const records = loadDocuments().filter(
    (record) => !record.excluded && record.textAvailable && record.text.trim().length > 0,
  );
  if (records.length === 0) return [];

  const matches: DocumentMatch[] = [];

  for (const record of records) {
    const haystack = record.text.slice(0, 80_000);
    const lower = haystack.toLowerCase();
    let score = 0;
    const reasons: string[] = [];
    let bestOffset = -1;
    let bestNeedle: string | null = null;

    for (const token of tokens) {
      const index = lower.indexOf(token);
      if (index === -1) continue;
      const occurrences = lower.split(token).length - 1;
      score += 14 + Math.min(10, occurrences * 2);
      reasons.push(`“${token}” appears ${occurrences === 1 ? 'once' : `${occurrences}×`} in the document`);
      if (bestOffset === -1 || index < bestOffset) {
        bestOffset = index;
        bestNeedle = token;
      }
    }

    // The document's own type is evidence: a bill question favours bills.
    if (intent === 'amount' && /bill|receipt|invoice/.test(record.category)) score += 8;
    if (intent === 'invoice-number' && record.category === 'invoice') score += 10;
    if (intent === 'warranty-expiry' && record.category === 'warranty') score += 10;
    if ((intent === 'booking-ref') && (record.category === 'travel-ticket' || record.category === 'hotel-booking')) {
      score += 10;
    }

    // A matching field is the strongest signal there is: it is the exact value
    // the question is after, with its own evidence.
    let fieldHit: DocumentField | null = null;
    if (intent) {
      const candidates = record.fields.filter((field) => field.type === intent);
      fieldHit = candidates.sort((a, b) => b.confidence - a.confidence)[0] ?? null;
      if (fieldHit) {
        score += 26 + Math.round(fieldHit.confidence / 10);
        reasons.unshift(`${fieldLabel(fieldHit.type)} recorded in this document`);
      }
    }

    // Question mentions a month/year that the document carries.
    for (const month of [
      'january', 'february', 'march', 'april', 'may', 'june',
      'july', 'august', 'september', 'october', 'november', 'december',
    ]) {
      if (question.includes(month) && lower.includes(month.slice(0, 3))) {
        score += 8;
        reasons.push(`Mentions ${month}`);
      }
    }

    if (score <= 0) continue;

    // Choose the excerpt: the field's own evidence wins, then the earliest
    // matched block, then the document's opening lines.
    let excerpt: { excerpt: string; start: number; end: number; block: TextBlock | null } | null = null;
    if (fieldHit) {
      excerpt = excerptFrom(record, fieldHit.evidence.start, fieldHit.value);
    } else if (bestOffset >= 0) {
      excerpt = excerptFrom(record, bestOffset, bestNeedle);
    } else {
      const block = record.blocks[0];
      excerpt = block
        ? { excerpt: block.text.trim(), start: block.start, end: block.end, block }
        : { excerpt: record.preview, start: 0, end: record.preview.length, block: null };
    }
    if (!excerpt.excerpt) continue;

    const { date, label } = documentDate(record);
    const page = excerpt.block?.page ?? fieldHit?.evidence.page ?? null;
    // Provenance of the words: a recognised page must never be quoted as if it
    // were a text layer, and a weak confidence has to reach the answer.
    const ocrPage = page !== null && Boolean(record.ocr?.used && record.ocr.pages.includes(page));
    const ocrConfidence = ocrPage ? (record.ocr?.confidence ?? null) : null;
    matches.push({
      documentId: record.id,
      memoryId: record.memoryId,
      title: record.title,
      fileName: record.fileName,
      categoryLabel: categoryLabelFor(record.category),
      score: Math.min(100, score),
      reasons: [...new Set(reasons)].slice(0, 4),
      excerpt: excerpt.excerpt.slice(0, 400),
      page,
      ocrPage,
      ocrConfidence,
      blockIndex: excerpt.block?.index ?? fieldHit?.evidence.blockIndex ?? null,
      start: excerpt.start,
      end: excerpt.end,
      field: fieldHit
        ? { type: fieldHit.type, value: fieldHit.value, normalised: fieldHit.normalised }
        : undefined,
      fieldLabel: fieldHit ? fieldLabel(fieldHit.type) : undefined,
      fieldValue: fieldHit?.value,
      fieldNormalised: fieldHit?.normalised,
      date,
      dateLabel: label,
    });
  }

  return matches.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * The sentence Ask AI adds when a document answers the question. It quotes the
 * value and says where it came from — it never paraphrases a number.
 */
/** The shape an answer sentence needs — satisfied by both a search match and a
 * citation ref, so the assistant can compose from either. */
export interface AnswerableDocument {
  title: string;
  categoryLabel: string;
  excerpt: string;
  page: number | null;
  blockIndex: number | null;
  fieldLabel?: string;
  fieldValue?: string;
  fieldNormalised?: string;
  /** v1.7: set when the quoted words were recognised from a scan or a picture. */
  ocrPage?: boolean;
  ocrConfidence?: number | null;
}

/**
 * The sentence Ask AI adds when a document answers the question. It quotes the
 * value and says where it came from — it never paraphrases a number.
 */
export function composeDocumentAnswer(input: {
  question: string;
  matches: AnswerableDocument[];
}): string | null {
  const { question, matches } = input;
  if (matches.length === 0) return null;

  const intent = fieldIntent(question.toLowerCase());
  const wants = intent ? FIELD_LABEL[intent] : null;
  const first = matches[0];
  const parts: string[] = [];

  if (wants && first.fieldLabel === wants && first.fieldValue) {
    const value =
      wants === 'Amount' && first.fieldNormalised && /^\d+(\.\d+)?$/.test(first.fieldNormalised)
        ? formatMoney(Number(first.fieldNormalised))
        : first.fieldValue;
    parts.push(`${wants} found in “${first.title}”: ${value} — quoted from ${whereRef(first)}.`);
  } else {
    parts.push(
      `“${first.title}” contains: “${first.excerpt.slice(0, 180)}” — quoted from ${whereRef(first)}.`,
    );
  }

  // A recognised page is never quoted as if it were a text layer, and a weak
  // confidence is said out loud rather than buried in the source card.
  const recognised = matches.filter((match) => match.ocrPage).slice(0, 2);
  if (recognised.length > 0) {
    const confidences = recognised.map((match) => match.ocrConfidence).filter((value): value is number => typeof value === 'number');
    const weakest = confidences.length > 0 ? Math.min(...confidences) : null;
    parts.push(
      `That text was read from ${recognised.length === 1 ? 'a scan or picture' : 'scans or pictures'} with on-device text recognition${weakest !== null ? ` (${weakest}% confidence)` : ''}${weakest !== null && weakest < 70 ? ' — low, so check the wording against the original' : ', so check anything that matters against the original'}.`,
    );
  }

  if (matches.length > 1) {
    const others = matches
      .slice(1, 3)
      .map((match) => `“${match.title}” (${match.categoryLabel})`)
      .join(' and ');
    parts.push(`It also appears in ${others}.`);
  }

  return parts.join(' ');
}

function whereRef(match: { page: number | null; blockIndex: number | null }): string {
  if (match.page !== null) return `page ${match.page}`;
  if (match.blockIndex !== null) return `section ${match.blockIndex + 1}`;
  return 'the document text';
}

export function formatMoney(value: number): string {
  try {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(
      value,
    );
  } catch {
    return `₹${value}`;
  }
}

/** Why no document answered — shown instead of a fabricated excerpt. */
export function documentSearchNotice(): string | null {
  const documents = loadDocuments();
  if (documents.length === 0) return null;
  const searchable = documents.filter((record) => !record.excluded && record.textAvailable);
  if (searchable.length > 0) return null;
  const withoutText = documents.filter((record) => !record.textAvailable).length;
  if (withoutText === 0) return null;
  return `No document text could be searched: ${withoutText} imported document${
    withoutText === 1 ? ' has' : 's have'
  } no readable text (a picture with nothing recognisable, or a scan the on-device recogniser could not read).`;
}
