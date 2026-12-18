/**
 * Dates inside documents that will matter later.
 *
 * A saved invoice says "Payment due 20/12/2026"; a warranty card says "valid till
 * 12 March 2027". Those are the dates a proactive assistant should surface — and
 * the ones it is easiest to get wrong, because a document also carries its own
 * issue date, a reference number that looks like a date, and a delivery window.
 *
 * So this module extracts **only labelled dates**, keeps the label it matched and
 * the surrounding line as evidence, and refuses to promote an unlabelled date to
 * an expiry. Every row it returns can be quoted back to the user.
 */

import type { DocumentRecord } from '../documents/types';
import { extractDates } from '../intelligence/dates';

export type DocDateKind =
  | 'payment-due'
  | 'expiry'
  | 'warranty'
  | 'renewal'
  | 'return-by'
  | 'validity'
  | 'booking'
  | 'appointment';

export interface DocDate {
  documentId: string;
  memoryId: string | null;
  documentTitle: string;
  fileName: string;
  kind: DocDateKind;
  /** The words that made this a date worth surfacing. */
  label: string;
  /** `YYYY-MM-DD`. */
  iso: string;
  yearInferred: boolean;
  /** The line the date was on, quoted. */
  evidence: string;
  confidence: number;
  daysAway: number | null;
  inPast: boolean;
}

interface Rule {
  kind: DocDateKind;
  words: RegExp;
  /** How the label reads in a sentence ("payment due", "warranty expiry"). */
  noun: string;
}

const RULES: Rule[] = [
  { kind: 'payment-due', words: /\b(payment due|due date|due on|pay(?:able)? by|amount due)\b/i, noun: 'payment due' },
  { kind: 'warranty', words: /\b(warranty|guarantee)\b/i, noun: 'warranty expiry' },
  { kind: 'expiry', words: /\b(expir(?:y|es|ing)|expiration|valid (?:until|till|through)|last date)\b/i, noun: 'expiry date' },
  { kind: 'renewal', words: /\b(renewal|renew(?:s|al)? (?:on|by|date)|next renewal)\b/i, noun: 'renewal date' },
  { kind: 'return-by', words: /\b(return (?:by|within|before)|returns? (?:due|deadline))\b/i, noun: 'return deadline' },
  { kind: 'validity', words: /\b(validity|valid from|issued on|issue date)\b/i, noun: 'validity' },
  { kind: 'booking', words: /\b(booking date|check-?in|departure|arrival|flight on)\b/i, noun: 'booking date' },
  { kind: 'appointment', words: /\b(appointment (?:on|at)|scheduled (?:on|for)|consultation on)\b/i, noun: 'appointment' },
];

/** An issue date is a fact about the document, not a deadline for the user. */
const NOT_A_DEADLINE: DocDateKind[] = ['validity', 'booking', 'appointment'];

function linesOf(text: string): { line: string; index: number }[] {
  const lines: { line: string; index: number }[] = [];
  let offset = 0;
  for (const raw of text.split(/\n/)) {
    lines.push({ line: raw.trim(), index: offset });
    offset += raw.length + 1;
  }
  return lines.filter((entry) => entry.line.length > 0);
}

function daysBetween(iso: string, now: Date): number | null {
  const target = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(target.getTime())) return null;
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((target.getTime() - today.getTime()) / 86_400_000);
}

/**
 * All labelled dates in one document, de-duplicated by (kind, day).
 *
 * A line that matches a rule is the unit of evidence: the date must be on that
 * line or in the two lines after it, which is how deadlines are actually laid out
 * ("Payment due:" / "20 December 2026").
 */
export function documentDates(document: DocumentRecord, now = new Date()): DocDate[] {
  const text = [document.text, ...(document.pages ?? []).map((page) => page.text)]
    .filter(Boolean)
    .join('\n');
  if (!text.trim()) return [];

  const lines = linesOf(text);
  const results: DocDate[] = [];
  const seen = new Set<string>();

  for (let index = 0; index < lines.length; index += 1) {
    const { line } = lines[index];
    const rule = RULES.find((entry) => entry.words.test(line));
    if (!rule) continue;

    // The date may be on this line or on one of the next two.
    const window = [line, lines[index + 1]?.line ?? '', lines[index + 2]?.line ?? ''].join('\n');
    const [date] = extractDates(window, 'content', now);
    if (!date) continue;

    const key = `${rule.kind}|${date.iso}`;
    if (seen.has(key)) continue;
    seen.add(key);

    results.push({
      documentId: document.id,
      memoryId: document.memoryId ?? null,
      documentTitle: document.title || document.fileName,
      fileName: document.fileName,
      kind: rule.kind,
      label: date.label,
      iso: date.iso,
      yearInferred: date.yearInferred,
      evidence: `${line}${lines[index + 1] && !line.includes(date.label) ? ` / ${lines[index + 1].line}` : ''}`.slice(0, 200),
      confidence: Math.min(0.9, Math.round((date.confidence / 100) * 0.6 * 100) / 100 + 0.25),
      daysAway: daysBetween(date.iso, now),
      inPast: (daysBetween(date.iso, now) ?? 0) < 0,
    });
  }

  return results;
}

/** Every date worth watching across a set of documents. */
export function documentDatesFor(documents: DocumentRecord[], now = new Date()): DocDate[] {
  return documents
    .filter((document) => !document.excluded && document.textAvailable)
    .flatMap((document) => documentDates(document, now))
    .sort((a, b) => a.iso.localeCompare(b.iso));
}

/** True when a date is a deadline the user could miss (not an issue date). */
export function isDeadline(date: DocDate): boolean {
  return !NOT_A_DEADLINE.includes(date.kind);
}

/** The noun for a kind, for a sentence that names what the date is. */
export function docDateNoun(kind: DocDateKind): string {
  return RULES.find((rule) => rule.kind === kind)?.noun ?? 'date';
}
