/**
 * User corrections (v2.1).
 *
 * A correction is a *decision the user made*, stored as its own record. It never
 * edits the source document and never rewrites an extracted value in place:
 * the original evidence keeps saying what it said, and the correction sits
 * beside it carrying the user's authority. That separation is what lets the app
 * show "the receipt says 45,000; you said the real total was 47,500" instead of
 * quietly replacing one with the other.
 *
 * Corrections do two things downstream:
 *   1. they raise a record's retrieval weight, so a corrected record outranks a
 *      plausible-looking wrong one;
 *   2. they are read by the reasoner as the highest-authority value when two
 *      records disagree.
 *
 * Stored under `memory.corrections`, which the vault seals and the encrypted
 * backup carries with the rest of the intelligence category.
 */

import { read, uid, write } from '../local/storage';

export type CorrectionKind =
  | 'person' // this record is about this person
  | 'project' // this record belongs to this project
  | 'event-date' // the thing happened on this date
  | 'amount' // the real amount is this
  | 'important' // this record matters
  | 'relationship-reject' // these two records are not related
  | 'fact-confirm'
  | 'fact-reject'
  | 'answer-wrong' // this answer was wrong
  | 'summary-correction'; // this summary should say this

export interface Correction {
  id: string;
  kind: CorrectionKind;
  /** The record the correction is about. */
  recordId: string;
  /** What the user said. Free text for person/project, ISO for dates, digits for amounts. */
  value: string;
  /** What LMRU had said, kept for the audit trail. */
  previous?: string;
  note?: string;
  createdAt: string;
}

const KEY = 'memory.corrections';
const LIMIT = 800;

export function listCorrections(): Correction[] {
  return read<Correction[]>(KEY, []);
}

export function addCorrection(input: {
  kind: CorrectionKind;
  recordId: string;
  value: string;
  previous?: string;
  note?: string;
}): Correction {
  const entry: Correction = {
    id: uid('cor'),
    kind: input.kind,
    recordId: input.recordId,
    value: input.value.trim(),
    previous: input.previous,
    note: input.note?.trim() || undefined,
    createdAt: new Date().toISOString(),
  };
  const all = listCorrections();
  // One correction per (kind, record): the newest decision wins, and the old one
  // is not kept as a competing claim.
  const filtered = all.filter(
    (row) => !(row.kind === entry.kind && row.recordId === entry.recordId),
  );
  write(KEY, [entry, ...filtered].slice(0, LIMIT));
  return entry;
}

export function removeCorrection(id: string): boolean {
  const all = listCorrections();
  const next = all.filter((row) => row.id !== id);
  if (next.length === all.length) return false;
  write(KEY, next);
  return true;
}

export function correctionsFor(recordId: string, kind?: CorrectionKind): Correction[] {
  return listCorrections().filter(
    (row) => row.recordId === recordId && (!kind || row.kind === kind),
  );
}

/**
 * Retrieval multiplier per record. A record the user corrected is more likely to
 * be the one they mean; a record they marked important more so again. Capped, so
 * a heavily-corrected record can never drown out a better textual match.
 */
export function correctionWeights(): Map<string, { boost: number; reasons: string[] }> {
  const map = new Map<string, { boost: number; reasons: string[] }>();
  for (const correction of listCorrections()) {
    const current = map.get(correction.recordId) ?? { boost: 1, reasons: [] };
    const increment =
      correction.kind === 'important'
        ? 0.5
        : correction.kind === 'answer-wrong'
          ? 0
          : correction.kind === 'relationship-reject'
            ? 0
            : 0.25;
    current.boost = Math.min(2, current.boost + increment);
    if (increment > 0) current.reasons.push(labelOf(correction));
    map.set(correction.recordId, current);
  }
  return map;
}

export function labelOf(correction: Correction): string {
  switch (correction.kind) {
    case 'person':
      return `you said this is about ${correction.value}`;
    case 'project':
      return `you assigned this to ${correction.value}`;
    case 'event-date':
      return `you corrected the date to ${correction.value}`;
    case 'amount':
      return `you corrected the amount to ${correction.value}`;
    case 'important':
      return 'you marked this important';
    case 'relationship-reject':
      return 'you rejected a connection here';
    case 'fact-confirm':
      return 'you confirmed a fact';
    case 'fact-reject':
      return 'you rejected a fact';
    case 'answer-wrong':
      return 'you marked an answer as wrong';
    case 'summary-correction':
      return 'you corrected a summary';
    default:
      return 'you corrected this';
  }
}

/** The user's amount for a record, when they gave one. */
export function correctedAmount(recordId: string): { value: number; currency: string } | null {
  const correction = correctionsFor(recordId, 'amount')[0];
  if (!correction) return null;
  const numeric = Number(correction.value.replace(/[^\d.]/g, ''));
  if (!Number.isFinite(numeric) || numeric <= 0) return null;
  const currency = /₹|\brs\b|\binr\b/i.test(correction.value)
    ? 'INR'
    : /\$|\busd\b/i.test(correction.value)
      ? 'USD'
      : /€/.test(correction.value)
        ? 'EUR'
        : /£/.test(correction.value)
          ? 'GBP'
          : 'UNKNOWN';
  return { value: numeric, currency };
}

export function clearCorrections(): void {
  write(KEY, []);
}
