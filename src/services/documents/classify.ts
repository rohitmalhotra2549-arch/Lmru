/**
 * Rule-based document classification — v1.6.
 *
 * Fourteen types, decided by cue words, layout signals and field hints. There is
 * no model here and the UI labels the result "rule-based (editable)" wherever it
 * shows it.
 *
 * The rules deliberately require *two* independent signals for a confident
 * verdict — "invoice" appearing once, in a footer, is not an invoice. When only
 * one weak signal exists the result is `other` with low confidence, and the user
 * can change it in one tap.
 */

import type { DocumentCategory } from './types';

export interface Classification {
  category: DocumentCategory;
  confidence: number;
  /** The cue words that decided it, quoted for the review screen. */
  cues: string[];
  /** Always 'rule' — a model would add 'model'. */
  method: 'rule';
}

interface Rule {
  category: DocumentCategory;
  /** Each cue is a regex; the label is shown to the user. */
  cues: { label: string; pattern: RegExp; weight: number }[];
}

const RULES: Rule[] = [
  {
    category: 'electricity-bill',
    cues: [
      { label: 'electricity', pattern: /\belectricity\b/i, weight: 32 },
      { label: 'units consumed', pattern: /\bunits?\s+consumed\b/i, weight: 26 },
      { label: 'meter reading', pattern: /\bmeter\s+(reading|no\.?|number)\b/i, weight: 24 },
      { label: 'kwh', pattern: /\bkwh\b/i, weight: 20 },
      { label: 'bill amount / due date', pattern: /\b(due\s+date|bill\s+amount|amount\s+payable)\b/i, weight: 12 },
      { label: 'board / utility name', pattern: /\b(board|electricity\s+company|power\s+corporation)\b/i, weight: 10 },
    ],
  },
  {
    category: 'bank-statement',
    cues: [
      { label: 'statement', pattern: /\b(account|bank)\s+statement\b/i, weight: 30 },
      { label: 'opening / closing balance', pattern: /\b(opening|closing)\s+balance\b/i, weight: 28 },
      { label: 'debit / credit', pattern: /\b(debit|credit)\b/i, weight: 14 },
      { label: 'ifsc / account number', pattern: /\b(ifsc|account\s+number|a\/c\s+no)\b/i, weight: 22 },
      { label: 'transaction date', pattern: /\b(value\s+date|transaction\s+date|withdrawal|deposit)\b/i, weight: 14 },
    ],
  },
  {
    category: 'shopping-receipt',
    cues: [
      { label: 'receipt', pattern: /\b(receipt|tax\s+invoice|cash\s+memo)\b/i, weight: 26 },
      { label: 'cashier / counter', pattern: /\b(cashier|counter|till|pos)\b/i, weight: 16 },
      { label: 'subtotal / total', pattern: /\b(sub\s*total|grand\s+total|total\s+amount)\b/i, weight: 14 },
      { label: 'thank you for shopping', pattern: /\bthank\s+you\s+for\s+(shopping|visiting)\b/i, weight: 18 },
      { label: 'item count', pattern: /\b(items?|qty|quantity)\b/i, weight: 8 },
    ],
  },
  {
    category: 'invoice',
    cues: [
      { label: 'invoice', pattern: /\binvoice\b/i, weight: 26 },
      { label: 'invoice number', pattern: /\binvoice\s*(no|number|#|date)\b/i, weight: 22 },
      { label: 'bill to', pattern: /\b(bill|billed)\s+to\b/i, weight: 20 },
      { label: 'gst / tax id', pattern: /\b(gst|gstin|vat|tax\s+id)\b/i, weight: 16 },
      { label: 'amount due', pattern: /\bamount\s+(due|payable)\b/i, weight: 12 },
    ],
  },
  {
    category: 'warranty',
    cues: [
      { label: 'warranty', pattern: /\bwarrant(y|ies)\b/i, weight: 30 },
      { label: 'guarantee', pattern: /\bguarantee\b/i, weight: 18 },
      { label: 'valid till / expires', pattern: /\b(valid\s+(till|until)|expir(y|es))\b/i, weight: 16 },
      { label: 'serial number', pattern: /\bserial\s*(no|number|#)?\b/i, weight: 16 },
      { label: 'model number', pattern: /\bmodel\s*(no|number)?\b/i, weight: 10 },
    ],
  },
  {
    category: 'id-document',
    cues: [
      { label: 'aadhaar / pan / passport', pattern: /\b(aadhaar|aadhar|pan\s+card|passport|driving\s+licen[cs]e|voter\s+id)\b/i, weight: 34 },
      { label: 'date of birth', pattern: /\bdate\s+of\s+birth|dob\b/i, weight: 20 },
      { label: 'government of india', pattern: /\bgovernment\s+of\s+india\b/i, weight: 22 },
      { label: 'id number pattern', pattern: /\b\d{4}\s?\d{4}\s?\d{4}\b|\b[A-Z]{5}\d{4}[A-Z]\b/i, weight: 16 },
    ],
  },
  {
    category: 'travel-ticket',
    cues: [
      { label: 'boarding pass', pattern: /\bboarding\s+pass\b/i, weight: 32 },
      { label: 'pnr', pattern: /\bpnr\b/i, weight: 26 },
      { label: 'flight / train', pattern: /\b(flight|train|coach|seat\s+no|platform)\b/i, weight: 16 },
      { label: 'departure / arrival', pattern: /\b(departure|arrival|departs|arrives)\b/i, weight: 12 },
      { label: 'gate / terminal', pattern: /\b(gate|terminal|boarding\s+time)\b/i, weight: 14 },
    ],
  },
  {
    category: 'hotel-booking',
    cues: [
      { label: 'hotel / reservation', pattern: /\b(hotel|resort|guest\s+house)\b/i, weight: 26 },
      { label: 'check-in / check-out', pattern: /\bcheck[-\s]?(in|out)\b/i, weight: 24 },
      { label: 'confirmation number', pattern: /\b(confirmation|booking)\s*(no|number|id|#)\b/i, weight: 20 },
      { label: 'nights / rooms', pattern: /\b(\d+\s+nights?|rooms?\s+booked)\b/i, weight: 14 },
    ],
  },
  {
    category: 'medical',
    cues: [
      { label: 'prescription', pattern: /\bprescription|rx\b/i, weight: 30 },
      { label: 'diagnosis', pattern: /\b(diagnosis|diagnosed|symptoms?)\b/i, weight: 22 },
      { label: 'lab report', pattern: /\b(lab\s+report|pathology|haemoglobin|hemoglobin|reference\s+range|blood\s+test)\b/i, weight: 24 },
      { label: 'doctor / clinic', pattern: /\b(dr\.|doctor|clinic|hospital)\b/i, weight: 12 },
      { label: 'dosage', pattern: /\b(\d+\s?mg|tablet|capsule|dosage|twice\s+daily)\b/i, weight: 12 },
    ],
  },
  {
    category: 'contract',
    cues: [
      { label: 'agreement / contract', pattern: /\b(agreement|contract)\b/i, weight: 26 },
      { label: 'party / parties', pattern: /\b(herein|party\s+of\s+the\s+first\s+part|between)\b/i, weight: 14 },
      { label: 'terms and conditions', pattern: /\bterms\s+and\s+conditions\b/i, weight: 20 },
      { label: 'signature', pattern: /\b(signature|signed\s+(by|at)|witness)\b/i, weight: 14 },
      { label: 'effective date', pattern: /\beffective\s+(date|from)\b/i, weight: 12 },
    ],
  },
  {
    category: 'education',
    cues: [
      { label: 'certificate / marksheet', pattern: /\b(certificate|marksheet|mark\s+sheet|transcript)\b/i, weight: 30 },
      { label: 'university / board', pattern: /\b(university|school|college|board\s+of)\b/i, weight: 16 },
      { label: 'semester / grade', pattern: /\b(semester|grade|percentage|cgpa)\b/i, weight: 16 },
      { label: 'roll number', pattern: /\broll\s*(no|number)\b/i, weight: 12 },
    ],
  },
  {
    category: 'work',
    cues: [
      { label: 'offer letter / payslip', pattern: /\b(offer\s+letter|payslip|pay\s+slip|appointment\s+letter)\b/i, weight: 30 },
      { label: 'salary / ctc', pattern: /\b(salary|ctc|gross|net\s+pay|basic\s+pay)\b/i, weight: 20 },
      { label: 'employee id', pattern: /\bemployee\s+(id|code|number)\b/i, weight: 18 },
      { label: 'job description', pattern: /\b(designation|department|reporting\s+to)\b/i, weight: 16 },
      { label: 'meeting notes', pattern: /\b(agenda|minutes\s+of\s+the\s+meeting|action\s+items?)\b/i, weight: 12 },
    ],
  },
  {
    category: 'personal-note',
    cues: [
      { label: 'reminder / note', pattern: /\b(remember\s+to|note\s+to\s+self|don'?t\s+forget)\b/i, weight: 22 },
      { label: 'first person', pattern: /\b(i\s+(need|want|should|will|have\s+to))\b/i, weight: 12 },
      { label: 'short, unlabelled text', pattern: /^.{0,400}$/s, weight: 6 },
    ],
  },
];

/** Words that must never appear in a notification or a home-screen preview. */
export const SENSITIVE_CUES =
  /\b(password|passcode|pin|otp|aadhaar|aadhar|pan\s+card|account\s+number|card\s+number|cvv|ssn|salary|payslip|prescription|diagnosis|medical|insurance\s+policy)\b/i;

export function isSensitiveText(text: string): boolean {
  return SENSITIVE_CUES.test(text);
}

/**
 * Classify extracted text. `fileName` is used only as a weak tie-breaker — a
 * file called "bill.pdf" is a hint, not evidence.
 */
export function classifyDocument(input: { text: string; fileName: string; fieldTypes?: string[] }): Classification {
  const text = input.text.slice(0, 60_000);
  const scored: { category: DocumentCategory; score: number; cues: string[] }[] = [];

  if (!text.trim()) {
    return {
      category: 'other',
      confidence: 0,
      cues: [],
      method: 'rule',
    };
  }

  for (const rule of RULES) {
    let score = 0;
    const cues: string[] = [];
    for (const cue of rule.cues) {
      const match = cue.pattern.exec(text);
      if (!match) continue;
      // A cue that appears more than once is slightly stronger, but with a cap
      // so one repeated word cannot dominate the total.
      const occurrences = Math.min(3, text.match(new RegExp(cue.pattern.source, 'gi'))?.length ?? 1);
      score += cue.weight + (occurrences - 1) * 2;
      cues.push(match[0].trim().slice(0, 40));
    }
    if (cues.length === 0) continue;
    // Reward a second, independent signal; punish a lone weak word.
    if (cues.length === 1) score = Math.round(score * 0.7);
    scored.push({ category: rule.category, score, cues: cues.slice(0, 4) });
  }

  // Field hints from the entity pass nudge the verdict without overriding it.
  const hints = new Set(input.fieldTypes ?? []);
  const nudge = (category: DocumentCategory, field: string, weight: number) => {
    if (!hints.has(field)) return;
    const entry = scored.find((s) => s.category === category);
    if (entry) entry.score += weight;
  };
  nudge('invoice', 'invoice-number', 10);
  nudge('shopping-receipt', 'order-id', 6);
  nudge('travel-ticket', 'booking-ref', 8);
  nudge('hotel-booking', 'booking-ref', 8);
  nudge('warranty', 'warranty-expiry', 12);
  nudge('id-document', 'address', 4);

  scored.sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!best || best.score < 24) {
    const weak = best?.cues ?? [];
    return { category: 'other', confidence: Math.min(30, best?.score ?? 0), cues: weak, method: 'rule' };
  }

  // Confidence is a statement about the evidence, not a probability: one strong
  // cue plus a second signal is 60-ish; three independent cues reach the 80s.
  const confidence = Math.min(92, 38 + best.cues.length * 12 + Math.min(18, Math.round(best.score / 10)));
  const runnerUp = scored[1];
  const ambiguity = runnerUp && runnerUp.score > best.score * 0.75;
  return {
    category: best.category,
    confidence: ambiguity ? Math.max(35, confidence - 18) : confidence,
    cues: best.cues,
    method: 'rule',
  };
}

/** A short, honest title: the first real heading, else the first meaningful line. */
export function suggestTitle(record: {
  fileName: string;
  text: string;
  category: DocumentCategory;
  fields: { type: string; value: string; normalised: string }[];
}): string {
  const categoryLabel = categoryLabelFor(record.category);

  const firstLines = record.text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length >= 3 && /[a-z]/i.test(line))
    // "[page 1]" is the extractor's own marker, not the document's title.
    .filter((line) => !/^\[page \d+\]$/i.test(line));

  // A date in the document usually makes the best disambiguator:
  // "Electricity bill — 12 Mar 2026" beats four bills all called "Bill".
  const date =
    record.fields.find((field) => field.type === 'date' && /^\d{4}-\d{2}-\d{2}$/.test(field.normalised))?.normalised ??
    record.fields.find((field) => field.type === 'warranty-expiry')?.normalised ??
    null;

  const heading = firstLines[0];
  const useHeading =
    heading && heading.length <= 60 && !/^[\d\s.,:/-]+$/.test(heading) && /[a-z]{3}/i.test(heading);

  const base = useHeading ? heading.replace(/\s+/g, ' ') : (firstLines.slice(0, 2).join(' ').slice(0, 60) || record.fileName);
  const withCategory = head(record.category) === 'other' ? base : `${categoryLabel} — ${date ? formatDocDate(date) : base}`;

  return withCategory.replace(/\s+/g, ' ').trim().slice(0, 90);
}

function head(category: DocumentCategory): DocumentCategory {
  return category;
}

function formatDocDate(iso: string): string {
  const date = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function categoryLabelFor(category: DocumentCategory): string {
  const labels: Record<DocumentCategory, string> = {
    'electricity-bill': 'Electricity bill',
    'bank-statement': 'Bank statement',
    'shopping-receipt': 'Shopping receipt',
    invoice: 'Invoice',
    warranty: 'Warranty',
    'id-document': 'ID document',
    'travel-ticket': 'Travel ticket',
    'hotel-booking': 'Hotel booking',
    medical: 'Medical',
    contract: 'Contract',
    education: 'Educational',
    work: 'Work',
    'personal-note': 'Personal note',
    other: 'Other',
  };
  return labels[category];
}
