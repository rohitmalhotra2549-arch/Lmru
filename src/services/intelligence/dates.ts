/**
 * Stage 6: date and event detection.
 *
 * Deliberately conservative. Only dates that are actually written in the text
 * are extracted:
 *
 **  "12 December", "12 Dec 2025", "December 12", "12th of March", "2025-03-14",
 *   "14/03/2025" (and "03/14/2025" when the first number cannot be a day).
 *
 * Relative phrases ("tomorrow", "next Friday") are NOT resolved here: the result
 * would depend on when the note is read rather than when it was written, which
 * would invent information. A missing year is filled with the current year and
 * flagged `yearInferred` so the UI can say so.
 */

import type { ExtractedDate, ExtractedDateKind } from '../../types';

const MONTHS: Record<string, number> = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
};

const MONTH_PATTERN = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');

const RECURRING_CUE = /\b(birthday|anniversary|every year|annual|each year|yearly)\b/i;

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/** Build a validated ISO day, or null when the components are impossible. */
function toIso(year: number, month: number, day: number): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${date.getUTCFullYear()}-${pad(month)}-${pad(day)}`;
}

function contextAround(text: string, index: number, length: number): string {
  const start = Math.max(0, index - 28);
  const end = Math.min(text.length, index + length + 28);
  const snippet = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${snippet}${end < text.length ? '…' : ''}`;
}

interface RawMatch {
  label: string;
  iso: string;
  yearInferred: boolean;
  index: number;
  length: number;
}

/**
 * Extract every explicit date in a block of text.
 */
export function extractDates(
  text: string,
  field: 'title' | 'content',
  now = new Date(),
): ExtractedDate[] {
  const currentYear = now.getFullYear();
  const found: RawMatch[] = [];

  /* 12 December / 12 Dec 2025 / 12th of March */
  const dayFirst = new RegExp(
    `\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_PATTERN})\\b(?:,?\\s+(\\d{4}))?`,
    'gi',
  );
  for (const match of text.matchAll(dayFirst)) {
    const day = Number(match[1]);
    const month = MONTHS[match[2].toLowerCase()];
    const year = match[3] ? Number(match[3]) : currentYear;
    const iso = toIso(year, month, day);
    if (!iso) continue;
    found.push({
      label: match[0].trim(),
      iso,
      yearInferred: !match[3],
      index: match.index ?? 0,
      length: match[0].length,
    });
  }

  /* December 12 / December 12, 2025 */
  const monthFirst = new RegExp(
    `\\b(${MONTH_PATTERN})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`,
    'gi',
  );
  for (const match of text.matchAll(monthFirst)) {
    const month = MONTHS[match[1].toLowerCase()];
    const day = Number(match[2]);
    const year = match[3] ? Number(match[3]) : currentYear;
    const iso = toIso(year, month, day);
    if (!iso) continue;
    found.push({
      label: match[0].trim(),
      iso,
      yearInferred: !match[3],
      index: match.index ?? 0,
      length: match[0].length,
    });
  }

  /* 2025-03-14 */
  for (const match of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    const iso = toIso(Number(match[1]), Number(match[2]), Number(match[3]));
    if (!iso) continue;
    found.push({
      label: match[0],
      iso,
      yearInferred: false,
      index: match.index ?? 0,
      length: match[0].length,
    });
  }

  /* 14/03/2025 or 03/14/2025 */
  for (const match of text.matchAll(/\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/g)) {
    const first = Number(match[1]);
    const second = Number(match[2]);
    let year = Number(match[3]);
    if (year < 100) year += year < 70 ? 2000 : 1900;
    // Only accept an unambiguous reading; 05/06/2025 is skipped rather than guessed.
    let day: number | null = null;
    let month: number | null = null;
    if (first > 12 && second <= 12) {
      day = first;
      month = second;
    } else if (second > 12 && first <= 12) {
      month = first;
      day = second;
    }
    if (day === null || month === null) continue;
    const iso = toIso(year, month, day);
    if (!iso) continue;
    found.push({
      label: match[0],
      iso,
      yearInferred: false,
      index: match.index ?? 0,
      length: match[0].length,
    });
  }

  /* Jun 2025 (month + year, no day) is intentionally not a date we pretend to know. */

  const seen = new Set<string>();
  const results: ExtractedDate[] = [];
  for (const raw of found.sort((a, b) => a.index - b.index)) {
    const key = `${raw.iso}|${raw.label.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const context = contextAround(text, raw.index, raw.length);
    const kind: ExtractedDateKind = RECURRING_CUE.test(text) ? 'recurring' : 'explicit';
    let confidence = 88;
    if (raw.yearInferred) confidence -= 12;
    if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}$/.test(raw.label)) confidence -= 10;
    if (kind === 'recurring') confidence -= 5;
    results.push({
      id: `dt_${raw.iso}_${field}_${raw.index}`,
      iso: raw.iso,
      label: raw.label,
      kind,
      yearInferred: raw.yearInferred,
      confidence: Math.max(35, confidence),
      field,
      context,
    });
  }
  return results;
}

/** Event nouns the pipeline may turn into an event entity when a date or entity supports it. */
export const EVENT_NOUNS = [
  'discussion', 'meeting', 'interview', 'appointment', 'wedding', 'birthday',
  'trip', 'flight', 'delivery', 'renewal', 'exam', 'deadline', 'checkup',
  'check-up', 'party', 'call', 'presentation', 'demo', 'review', 'visit',
];

/** The first event noun that literally appears, with the sentence it came from. */
export function findEventNoun(text: string): { noun: string; sentence: string } | null {
  const lower = text.toLowerCase();
  for (const noun of EVENT_NOUNS) {
    const index = lower.indexOf(noun);
    if (index === -1) continue;
    const start = Math.max(0, text.lastIndexOf('.', index) + 1);
    const end = text.indexOf('.', index);
    const sentence = text.slice(start, end === -1 ? Math.min(text.length, index + 90) : end).trim();
    return { noun, sentence: sentence.slice(0, 140) };
  }
  return null;
}

export function formatExtractedDate(d: ExtractedDate): string {
  const date = new Date(`${d.iso}T00:00:00`);
  const label = date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  return d.yearInferred ? `${label} (no year in text)` : `${label} ${date.getFullYear()}`;
}
