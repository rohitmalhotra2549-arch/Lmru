/**
 * Money extraction (v2.1).
 *
 * "How much did I spend on my last two website projects?" cannot be answered by
 * a keyword index; it needs the numbers. Until now nothing in LMRU could read an
 * amount, so the honest answer to that question was always "I couldn't find
 * enough information" — even when the receipts were sitting in the library.
 *
 * This module reads amounts the way a careful person would:
 *
 *   · several currency forms, including Indian grouping (₹1,20,000) and short
 *     forms (45k, 1.2L, 3 cr) — parsed, never guessed;
 *   · a *label* from the words immediately before the number, so "invoice total
 *     45,000" and "advance 45,000" are not the same claim;
 *   · confidence, because "₹45,000" with a currency symbol and a money word is a
 *     different kind of evidence from a bare "45000" in a note about 1970s cars;
 *   · exclusions: years, times, phone numbers, dates, percentages, counts.
 *
 * A mention is evidence, not a fact: a record can contain "quote 50,000" and
 * "paid 45,000", and the reasoner must see both.
 */

export type Currency = 'INR' | 'USD' | 'EUR' | 'GBP' | 'AED' | 'UNKNOWN';

export interface MoneyMention {
  /** The number as read. */
  value: number;
  currency: Currency;
  /** Exactly what was written, for the citation. */
  raw: string;
  /** The nearby words that say what the number is: total, paid, invoice, quote… */
  label: string;
  labelKind: MoneyLabelKind;
  start: number;
  end: number;
  confidence: 'high' | 'medium' | 'low';
}

export type MoneyLabelKind =
  | 'total'
  | 'paid'
  | 'due'
  | 'quote'
  | 'advance'
  | 'fee'
  | 'price'
  | 'salary'
  | 'unknown';

const LABEL_WORDS: { words: string[]; kind: MoneyLabelKind }[] = [
  { words: ['total', 'grand total', 'sum', 'altogether', 'combined'], kind: 'total' },
  { words: ['paid', 'payment', 'pay', 'received', 'spent', 'cost', 'expense', 'purchase'], kind: 'paid' },
  { words: ['due', 'balance', 'pending', 'remaining', 'owed', 'outstanding'], kind: 'due' },
  { words: ['quote', 'quotation', 'estimate', 'proposal', 'bid'], kind: 'quote' },
  { words: ['advance', 'deposit', 'token'], kind: 'advance' },
  { words: ['fee', 'fees', 'charges', 'charge', 'fare', 'rent', 'bill'], kind: 'fee' },
  { words: ['price', 'rate', 'amount', 'invoice', 'receipt'], kind: 'price' },
  { words: ['salary', 'wage', 'stipend', 'income', 'earned', 'refund'], kind: 'salary' },
];

const CURRENCY_TOKENS: { pattern: RegExp; currency: Currency }[] = [
  { pattern: /₹/, currency: 'INR' },
  { pattern: /(?:\brs\.?|\binr\b|\brupees?\b)/i, currency: 'INR' },
  { pattern: /(?:\$|\busd\b|\bdollars?\b)/i, currency: 'USD' },
  { pattern: /(?:€|\beur\b|\beuros?\b)/i, currency: 'EUR' },
  { pattern: /(?:£|\bgbp\b|\bpounds?\b)/i, currency: 'GBP' },
  { pattern: /(?:\baed\b|\bdirhams?\b)/i, currency: 'AED' },
];

/** A word that only makes sense next to an amount of money. */
const MONEY_CONTEXT =
  /\b(invoice|receipt|bill|paid|payment|amount|total|price|cost|quote|charge|fee|fees|advance|deposit|balance|due|budget|salary|expense|spent|spend|bought|buy|purchase|refund|renewal|membership|subscription|rent|emi|installment|instalment|rupees?|rs|inr|usd)\b/i;

/**
 * A number, with the shapes people actually type:
 *   1,20,000 · 45,000.50 · 1200 · 1.2L · 3 lakh · 45k · 2.5 cr
 * The group pattern allows both Indian and Western grouping; the digits are then
 * stripped and parsed, so grouping never changes the value.
 */
const NUMBER = /(?:^|[^\w.])(\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)(\s?(?:k|l|lakh|lakhs|lac|lacs|cr|crore|crores)\b)?/gi;

function scaleOf(suffix: string | undefined): number {
  if (!suffix) return 1;
  const token = suffix.trim().toLowerCase();
  if (token === 'k') return 1_000;
  if (token.startsWith('l')) return 100_000;
  if (token.startsWith('cr')) return 10_000_000;
  return 1;
}

/** Words before the number that say what it is. Returns '' when there are none. */
function labelBefore(text: string, start: number, after: string = ''): { label: string; kind: MoneyLabelKind } {
  // A payment verb *after* the number still describes it: "balance Rs 30,000
  // paid on delivery" is money that moved, not money owed.
  const tail = after.slice(0, 24).toLowerCase();
  const paidAfter = /\b(paid|pay|received|settled|cleared|transferred)\b/.exec(tail);
  const window = text.slice(Math.max(0, start - 42), start).replace(/[₹$€£]/g, ' ').trim();
  if (!window) {
    return paidAfter ? { label: paidAfter[1], kind: 'paid' } : { label: '', kind: 'unknown' };
  }
  const lower = window.toLowerCase();
  let best: { label: string; kind: MoneyLabelKind; at: number } | null = null;
  for (const group of LABEL_WORDS) {
    for (const word of group.words) {
      // v2.1: "balance Rs 30,000 paid on delivery" is a payment, not a balance.
      // A payment verb anywhere in the same clause outranks a nearer noun like
      // "balance", because the verb is what happened.
      const at = lower.lastIndexOf(word);
      if (at === -1) continue;
      // Must end near the number to describe it, not the previous sentence.
      const gap = lower.length - (at + word.length);
      const allowance = group.kind === 'paid' ? 26 : 14;
      if (gap > allowance) continue;
      if (!best || gap < best.at) best = { label: word, kind: group.kind, at: gap };
    }
  }
  if (!best) return paidAfter ? { label: paidAfter[1], kind: 'paid' } : { label: '', kind: 'unknown' };
  if (paidAfter && best.kind !== 'paid') return { label: paidAfter[1], kind: 'paid' };
  return { label: best.label, kind: best.kind };
}

/**
 * A currency marker belongs to this number only when it is attached to it:
 * immediately before ("Rs 45,000", "₹1,20,000") or immediately after
 * ("45,000 rupees"). A ₹ twenty characters earlier belongs to a different
 * number, and inheriting it would invent a currency.
 */
function currencyNear(text: string, start: number, end: number): Currency {
  const before = text.slice(Math.max(0, start - 6), start);
  const afterMatch = /^\s*(?:rupees?|rs\.?|inr|usd|dollars?|eur|euros?|gbp|pounds?|aed|dirhams?)/i.exec(
    text.slice(end, Math.min(text.length, end + 12)),
  );
  const attachedBefore = /[₹$€£]\s*$|(?:\brs\.?|\binr|\busd|\b€|\b£)\s*$/i.test(before);
  for (const token of CURRENCY_TOKENS) {
    if (attachedBefore && token.pattern.test(before)) return token.currency;
  }
  if (afterMatch) {
    for (const token of CURRENCY_TOKENS) {
      if (token.pattern.test(afterMatch[0])) return token.currency;
    }
  }
  return 'UNKNOWN';
}

/** Things that look like numbers but are not amounts of money. */
function looksLikeSomethingElse(raw: string, start: number, text: string, value: number): boolean {
  const after = text.slice(start + raw.length, start + raw.length + 6);
  if (
    /^\s?(%|st|nd|rd|th|am|pm|:|\.\d{4}|people|person|km|kg|days?|hours?|hrs?|years?|months?|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(
      after,
    )
  ) {
    // ".2024" is a sentence end followed by a year, not a decimal.
    if (!/^\s?\.\d{4}/.test(after)) return true;
  }
  // A bare four-digit number in the years range is a date until something says
  // otherwise. A price of ₹2024 carries its currency marker and survives.
  if (Number.isInteger(value) && value >= 1900 && value <= 2100) {
    const gluedCurrency = /[₹$€£]/.test(text.slice(Math.max(0, start - 2), start)) ||
      /^(?:\s?(?:rupees?|rs\.?|inr|usd|dollars?))/i.test(text.slice(start + raw.length, start + raw.length + 9));
    if (!gluedCurrency) return true;
  }
  // Long digit strings are phone numbers, account numbers, reference ids.
  const digits = raw.replace(/[^\d]/g, '');
  if (digits.length > 7 && !/,/.test(raw) && !/\./.test(raw)) return true;

  // A number glued to a date or an identifier is not money: 12/11/2024,
  // INV-2024-087, 2024-11-12, 10:30. Check the character immediately before.
  const before = text.slice(Math.max(0, start - 1), start);
  if (/[/\-:.+\d\w]/.test(before)) return true;
  return false;
}

/**
 * Every amount in the text, in order, with the label and confidence it deserves.
 * A number with neither a currency marker nor a money word is not returned —
 * silence is better than a confident wrong sum.
 */
export function extractAmounts(text: string): MoneyMention[] {
  if (!text || text.length < 2) return [];
  const out: MoneyMention[] = [];
  NUMBER.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = NUMBER.exec(text)) !== null) {
    const [whole, digits, suffix] = match;
    const start = match.index + whole.length - digits.length - (suffix?.length ?? 0);
    const rawEnd = start + digits.length + (suffix?.length ?? 0);
    const raw = text.slice(start, rawEnd).trim();
    const numeric = Number(digits.replace(/,/g, ''));
    if (!Number.isFinite(numeric) || numeric <= 0) continue;
    const value = numeric * scaleOf(suffix);
    if (looksLikeSomethingElse(raw, start, text, numeric)) continue;

    const currency = currencyNear(text, start, rawEnd);
    const { label, kind } = labelBefore(text, start, text.slice(rawEnd, rawEnd + 26));
    const hasSymbol = currency !== 'UNKNOWN';
    const hasContext = MONEY_CONTEXT.test(text.slice(Math.max(0, start - 48), Math.min(text.length, rawEnd + 24)));

    // Confidence is a statement about the evidence, not about how much we want
    // this number to count.
    let confidence: MoneyMention['confidence'];
    if (hasSymbol && (label || hasContext)) confidence = 'high';
    else if (hasSymbol || label) confidence = 'medium';
    else if (hasContext) confidence = 'medium';
    else continue;

    out.push({ value, currency, raw, label, labelKind: kind, start, end: rawEnd, confidence });
  }
  return out;
}

/** The currency a record is really expressed in, when it says one. */
export function dominantCurrency(mentions: MoneyMention[]): Currency | null {
  const counts = new Map<Currency, number>();
  for (const mention of mentions) {
    if (mention.currency === 'UNKNOWN') continue;
    counts.set(mention.currency, (counts.get(mention.currency) ?? 0) + 1);
  }
  if (counts.size === 0) return null;
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

/** Formatting that never hides precision: 45000 → "45,000". */
export function formatAmount(value: number, currency: Currency): string {
  const digits = Math.abs(value % 1) < 0.005 ? 0 : 2;
  const formatted = value.toLocaleString('en-IN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  const symbol =
    currency === 'INR' ? '₹' : currency === 'USD' ? '$' : currency === 'EUR' ? '€' : currency === 'GBP' ? '£' : currency === 'AED' ? 'AED ' : '';
  return `${symbol}${formatted}`;
}
