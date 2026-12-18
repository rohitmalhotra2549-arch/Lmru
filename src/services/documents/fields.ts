/**
 * Smart field extraction from document text — v1.6.
 *
 * Every field carries three things, and all three are shown to the user:
 *   · the **value** as written;
 *   · a **confidence** that reflects whether a label backed it up;
 *   · **verbatim evidence** — the exact characters, their offsets, and the page
 *     or block they sit in, so the review screen can highlight them in place.
 *
 * Rules are conservative on purpose. A bare 6-digit number is not an invoice
 * number; "₹1,240" in a table of line items is not the total. Anything that
 * cannot be tied to a label keeps a low score and is presented as a suggestion.
 */

import { extractDates } from '../intelligence/dates';
import { detectEntities } from '../intelligence/entities';
import type { DocumentField, FieldType } from './types';
import { blockAt, type TextBlock } from './understand';

interface RawMatch {
  type: FieldType;
  value: string;
  normalised: string;
  confidence: number;
  start: number;
  end: number;
}

const LABELLED = 78; // matched after an explicit label
const PATTERN_ONLY = 52; // matched by shape alone

const AMOUNT_PATTERNS: { pattern: RegExp; weight: number; label: string }[] = [
  { pattern: /\b(?:grand\s+total|total\s+amount|amount\s+(?:payable|due)|total\s+due|bill\s+amount)\b[^0-9₹$€£\n]{0,20}(₹|rs\.?|inr|\$|€|£)?\s?([\d][\d,.\s]{1,15})/gi, weight: LABELLED + 8, label: 'total' },
  { pattern: /\b(?:sub\s*total|net\s+amount|balance\s+due)\b[^0-9₹$€£\n]{0,20}(₹|rs\.?|inr|\$|€|£)?\s?([\d][\d,.\s]{1,15})/gi, weight: LABELLED, label: 'subtotal' },
  { pattern: /(₹|rs\.?|inr|\$|€|£)\s?([\d][\d,.\s]{1,15})/gi, weight: PATTERN_ONLY, label: 'money' },
];

const ID_PATTERNS: { type: FieldType; pattern: RegExp; weight: number }[] = [
  { type: 'invoice-number', pattern: /\binvoice\s*(?:no\.?|number|#|id|date)?\s*[:-–]?\s*([A-Z0-9][A-Z0-9/-]{3,24})/gi, weight: LABELLED + 6 },
  { type: 'invoice-number', pattern: /\binv[./\s-]?([A-Z0-9][A-Z0-9/-]{3,20})/gi, weight: PATTERN_ONLY },
  { type: 'order-id', pattern: /\border\s*(?:no\.?|number|id|#)?\s*[:-–]?\s*([A-Z0-9][A-Z0-9/-]{3,24})/gi, weight: LABELLED + 8 },
  { type: 'order-id', pattern: /\b(?:order|ord)[\s#:-]*(\d{6,14})\b/gi, weight: LABELLED },
  { type: 'booking-ref', pattern: /\b(?:booking|reservation|confirmation|pnr|reference)\s*(?:no\.?|number|id|code|#)?\s*[:-–]?\s*([A-Z0-9]{4,16})\b/gi, weight: LABELLED + 8 },
  { type: 'booking-ref', pattern: /\bpnr\s*[:-–]?\s*([A-Z0-9]{5,10})\b/gi, weight: LABELLED + 4 },
];

const EMAIL_PATTERN = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;
const PHONE_PATTERN = /(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{2,5}\)?[\s-]?)?\d{6,10}\b/g;

const ADDRESS_PATTERN =
  /\b(?:\d{1,4}[A-Za-z]?[,\s]+)?(?:[A-Z][A-Za-z.]+\s){1,3}(?:Road|Rd|Street|St|Lane|Ln|Avenue|Ave|Nagar|Colony|Sector|Block|Apartments?|Flats?|Society|Vihar|Enclave|Chowk|Bazar|Bazaar|Market)\b[^\n]{0,70}/g;

const WARRANTY_PATTERN =
  /\b(?:warranty|guarantee)\b[^\n]{0,40}?\b(?:until|till|upto|up\s+to|expires?\s+on|valid\s+(?:till|until))\b[^\n]{0,20}?(\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{4}|[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4})/gi;

const INSTRUCTION_PATTERN =
  /\b(?:please|kindly|note\s+that|important|must|should|do\s+not|remember\s+to)\b[^.!?\n]{12,160}[.!?]?/gi;

const TASK_PATTERN =
  /^\s*(?:[-*•]\s*)?(?:todo|to-do|task)\b[:\s-]*(.{4,140})$/gim;

function toNumber(raw: string): number | null {
  const cleaned = raw.replace(/[^\d.,]/g, '');
  if (!cleaned) return null;
  // Indian/Western grouping: drop separators, keep a decimal point at the end.
  const lastDot = cleaned.lastIndexOf('.');
  const lastComma = cleaned.lastIndexOf(',');
  let normalised = cleaned;
  if (lastDot > -1 && lastComma > lastDot) normalised = cleaned.replace(/\./g, '').replace(',', '.');
  else normalised = cleaned.replace(/,/g, '');
  const value = Number(normalised);
  return Number.isFinite(value) ? value : null;
}

function pushField(list: RawMatch[], match: RawMatch): void {
  // Same type + same position is one field; keep the higher confidence.
  const existing = list.find((item) => item.type === match.type && Math.abs(item.start - match.start) < 3);
  if (existing) {
    if (match.confidence > existing.confidence) Object.assign(existing, match);
    return;
  }
  list.push(match);
}

export function extractFields(text: string, blocks: TextBlock[]): DocumentField[] {
  const matches: RawMatch[] = [];
  if (!text.trim()) return [];

  /* ---------- amounts ---------- */
  for (const { pattern, weight } of AMOUNT_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const digits = match[2] ?? match[1];
      const value = toNumber(digits);
      if (value === null || value <= 0 || value > 10_000_000) continue;
      // A bare currency figure of 0 or a suspiciously short run is noise.
      const start = (match.index ?? 0) + match[0].lastIndexOf(digits);
      pushField(matches, {
        type: 'amount',
        value: (match[0].includes('₹') ? '₹' : '') + digits.trim(),
        normalised: String(value),
        confidence: weight,
        start,
        end: start + digits.length,
      });
    }
  }

  /* ---------- identifiers ---------- */
  for (const { type, pattern, weight } of ID_PATTERNS) {
    for (const match of text.matchAll(pattern)) {
      const captured = match[1];
      if (!captured) continue;
      // Reject captures that are really just the label word repeated.
      if (/^(no|number|id|date|code|ref)$/i.test(captured)) continue;
      const start = (match.index ?? 0) + match[0].lastIndexOf(captured);
      pushField(matches, {
        type,
        value: captured.trim(),
        normalised: captured.trim().toUpperCase(),
        confidence: weight,
        start,
        end: start + captured.length,
      });
    }
  }

  /* ---------- numeric dates (05/01/2027, 2027-01-05) ---------- */
  for (const match of text.matchAll(/\b(\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{4}-\d{2}-\d{2})\b/g)) {
    const iso = toIsoDate(match[1]);
    if (!iso) continue;
    const label = /^(\d{4})-/.test(match[1]) ? 'after' : 'before';
    pushField(matches, {
      type: 'date',
      value: match[1],
      normalised: iso,
      // A bare numeric date is ambiguous (05/01 is January in India, May in the
      // US), so it is offered at a lower confidence than a written month.
      confidence: label === 'before' ? 64 : 70,
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[1].length,
    });
  }

  /* ---------- warranty expiry ---------- */
  for (const match of text.matchAll(WARRANTY_PATTERN)) {
    const raw = match[1];
    const start = (match.index ?? 0) + match[0].lastIndexOf(raw);
    const iso = toIsoDate(raw);
    if (!iso) continue;
    pushField(matches, {
      type: 'warranty-expiry',
      value: raw,
      normalised: iso,
      confidence: LABELLED + 4,
      start,
      end: start + raw.length,
    });
  }

  /* ---------- contact details ---------- */
  for (const match of text.matchAll(EMAIL_PATTERN)) {
    pushField(matches, {
      type: 'email',
      value: match[0],
      normalised: match[0].toLowerCase(),
      confidence: 90,
      start: match.index ?? 0,
      end: (match.index ?? 0) + match[0].length,
    });
  }

  for (const match of text.matchAll(PHONE_PATTERN)) {
    const digits = match[0].replace(/\D/g, '');
    // Indian mobile numbers are 10 digits; landlines include a 2–4 digit STD code.
    if (digits.length < 10 || digits.length > 13) continue;
    const start = match.index ?? 0;
    // Skip things that are clearly ids: an invoice like 9876543210 is not a phone.
    const lineStart = text.lastIndexOf('\n', start) + 1;
    const line = text.slice(lineStart, start + match[0].length);
    if (/\b(invoice|order|account|a\/c|pnr|ref|no\.)\b/i.test(line)) continue;
    pushField(matches, {
      type: 'phone',
      value: match[0].trim(),
      normalised: digits,
      confidence: digits.length === 10 ? 74 : 62,
      start,
      end: start + match[0].length,
    });
  }

  /* ---------- addresses ---------- */
  for (const match of text.matchAll(ADDRESS_PATTERN)) {
    const value = match[0].trim();
    if (value.length < 12) continue;
    pushField(matches, {
      type: 'address',
      value,
      normalised: value.toLowerCase().replace(/\s+/g, ' '),
      confidence: 66,
      start: match.index ?? 0,
      end: (match.index ?? 0) + value.length,
    });
  }

  /* ---------- instructions and tasks ---------- */
  for (const match of text.matchAll(INSTRUCTION_PATTERN)) {
    const value = match[0].trim();
    pushField(matches, {
      type: 'instruction',
      value,
      normalised: value.toLowerCase(),
      confidence: 58,
      start: match.index ?? 0,
      end: (match.index ?? 0) + value.length,
    });
  }

  for (const match of text.matchAll(TASK_PATTERN)) {
    const value = match[1]?.trim();
    if (!value) continue;
    const start = (match.index ?? 0) + match[0].lastIndexOf(value);
    pushField(matches, {
      type: 'task',
      value,
      normalised: value.toLowerCase(),
      confidence: 70,
      start,
      end: start + value.length,
    });
  }

  /* ---------- dates (reusing the app's existing date rules) ---------- */
  for (const date of extractDates(text, 'content')) {
    const index = text.toLowerCase().indexOf(date.label.toLowerCase());
    if (index < 0) continue;
    pushField(matches, {
      type: 'date',
      value: date.label,
      normalised: date.iso,
      confidence: date.yearInferred ? Math.min(70, date.confidence - 10) : date.confidence,
      start: index,
      end: index + date.label.length,
    });
  }

  /* ---------- people and organisations, from the existing entity rules ---------- */
  // The intelligence layer already knows how to find these; asking it keeps one
  // set of name rules in the app instead of two that drift apart.
  try {
    const entities = detectEntities(text, '', extractDates(text, 'content')).filter(
      (entity) => entity.type === 'person' || entity.type === 'organisation' || entity.type === 'place',
    );
    for (const entity of entities) {
      const index = text.indexOf(entity.name);
      if (index < 0) continue;
      pushField(matches, {
        type: entity.type === 'person' ? 'person' : entity.type === 'place' ? 'location' : 'organisation',
        value: entity.name,
        normalised: entity.name.toLowerCase(),
        confidence: entity.confidence,
        start: index,
        end: index + entity.name.length,
      });
    }
  } catch {
    /* entity rules are an enrichment; their failure must not fail extraction */
  }

  // Sort by confidence, then document order, then de-duplicate identical values.
  const seen = new Set<string>();
  const fields: DocumentField[] = [];
  for (const match of matches.sort((a, b) => b.confidence - a.confidence || a.start - b.start)) {
    const key = `${match.type}:${match.normalised}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const block = blockAt(blocks, match.start);
    fields.push({
      id: `fld_${match.type}_${fields.length}_${match.start}`,
      type: match.type,
      value: match.value,
      normalised: match.normalised,
      confidence: Math.min(96, match.confidence),
      evidence: {
        text: text.slice(match.start, match.end).trim() || match.value,
        start: match.start,
        end: match.end,
        page: block?.page ?? null,
        blockIndex: block?.index ?? null,
      },
      edited: false,
    });
  }
  return fields.slice(0, 40);
}

function toIsoDate(raw: string): string | null {
  const trimmed = raw.trim();
  // dd/mm/yyyy, dd-mm-yyyy, dd.mm.yy
  const numeric = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/.exec(trimmed);
  if (numeric) {
    const day = Number(numeric[1]);
    const month = Number(numeric[2]);
    let year = Number(numeric[3]);
    if (year < 100) year += 2000;
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, '0')}-${String(parsed.getDate()).padStart(2, '0')}`;
}
