/**
 * Multi-memory reasoning (v2.1).
 *
 * The questions this answers are the ones a keyword index cannot: they need
 * *several* records, arithmetic over them, and a defensible statement of what is
 * missing. "How much did I spend on my last two website projects?" is not a
 * search — it is a selection, an extraction, a sum, and a caveat.
 *
 * The rules, in code:
 *
 *   1. Retrieve first. Nothing is written before the evidence is in hand.
 *   2. Every number in the answer comes from a record, and every record that
 *      contributed is listed in `used` with the span it came from.
 *   3. Never total across currencies, never guess a missing amount, never treat
 *      a quotation as money spent. Ambiguity is reported, not resolved by
 *      preference.
 *   4. Two records that disagree are both shown; the user's correction, if any,
 *      is shown as theirs.
 *   5. A record's *own* date and the date it was *saved* are different facts and
 *      are worded differently.
 *
 * Output is structured (`verdict`, `used`, `conflicts`, `unknowns`) so the UI can
 * show the working, not just the sentence.
 */

import type { Reminder, Task } from '../../types';
import { formatAmount, type Currency } from './amounts';
import type { CorpusRecord, ResolvedAmount } from './normalize';
import { semanticModel } from './semantic';
import { correctedAmount, listCorrections } from './corrections';

export type ReasoningKind =
  | 'spend-total'
  | 'amount-lookup'
  | 'compare'
  | 'pending-tasks'
  | 'sequence';

export interface ReasoningSubject {
  label: string;
  type: 'project' | 'person' | 'memory' | 'entity' | 'unknown';
  id?: string;
}

export interface UsedRecord {
  recordId: string;
  title: string;
  kindLabel: string;
  /** The date the answer relies on, and which kind it is. */
  dateIso: string | null;
  dateKind: 'event' | 'saved' | 'none';
  excerpt: string;
  /** What this record contributed to the answer. */
  contribution: string;
  amount?: { value: number; currency: Currency; raw: string; label: string };
}

export interface ReasoningConflict {
  recordId: string;
  title: string;
  values: string[];
  note: string;
}

export interface ReasoningResult {
  kind: ReasoningKind;
  /** 'answered' | 'partial' — the UI treats both as answers; 'refused' shows the reason. */
  verdict: 'answered' | 'partial' | 'refused';
  text: string;
  used: UsedRecord[];
  conflicts: ReasoningConflict[];
  unknowns: string[];
  /** 0…1. The share of the subject's records that actually carried evidence. */
  confidence: number;
  subjectLabel: string | null;
  /** Numbers the answer is built on, for tests and for the UI's "working" panel. */
  arithmetic?: { total: number; currency: Currency; count: number };
}

export interface ReasonInput {
  question: string;
  records: CorpusRecord[];
  tasks: Task[];
  /** v2.1: reminders are pending work too, and the user thinks of both as "tasks". */
  reminders?: Reminder[];
  subject: ReasoningSubject | null;
  now?: Date;
  /** How many recent records the question asked for ("last two projects"). */
  requestedCount?: number | null;
}

/* ------------------------------------------------------------------ */
/* detection                                                          */
/* ------------------------------------------------------------------ */

const SPEND = /\b(how much|total|totals|altogether|in total|spent|spend|spending|cost|costs|paid|pay|price|amount)\b/i;
const MONEY_ASK = /\bhow much\b|\bwhat did .* (cost|pay)\b|\btotal\b|\bspent\b|\bspend\b/i;
const LOOKUP = /\b(what|which)\b.*\b(price|amount|total|cost|figure)\b|\bhow much (was|is|were)\b/i;
const COMPARE = /\bcompare\b|\bcomparison\b|\bdifference between\b|\bversus\b|\bvs\.?\b/i;
const PENDING =
  /\b(pending|outstanding|left|remaining|still to do|to[- ]?do|not done|unfinished|need to do|needed to do|have to do|had to do|afterwards|after that)\b/i;
const SEQUENCE = /\b(before|after|first|last time|last discussed|when did .* last|history of|timeline of|happened (before|after))\b/i;

/** "last two", "the two most recent", "both" */
export function requestedCountOf(question: string): number | null {
  const words: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, both: 2, couple: 2 };
  const match = /\b(?:last|recent|latest|previous|past)\s+(two|three|four|five)\b/i.exec(question);
  if (match) return words[match[1].toLowerCase()] ?? null;
  const numeric = /\b(?:last|recent|latest|previous|past)\s+(\d)\b/i.exec(question);
  if (numeric) return Math.max(1, Math.min(9, Number(numeric[1])));
  if (/\b(both)\b/i.test(question)) return 2;
  return null;
}

export function detectReasoningKind(question: string): ReasoningKind | null {
  const text = question.trim();
  if (!text) return null;
  if (
    PENDING.test(text) &&
    (/\b(task|tasks|follow[- ]?ups?|action items?)\b/i.test(text) ||
      // "What did I need to do afterwards?" is a tasks question without the word
      // "task" — it must still reach the task audit rather than the record search.
      /\b(need|needed|have|had) to do\b|\bafterwards\b|\bafter that\b/i.test(text))
  ) {
    return 'pending-tasks';
  }
  if (COMPARE.test(text) && /\b(proposal|proposals|quote|quotes|invoice|invoices|option|options|version|versions|document|documents)\b/i.test(text)) {
    return 'compare';
  }
  if (MONEY_ASK.test(text) || (SPEND.test(text) && /\b(project|projects|invoice|invoices|receipt|receipts|bill|bills|spend|spent|cost)\b/i.test(text))) {
    if (LOOKUP.test(text) && /\b(invoice|receipt|bill|document|that)\b/i.test(text) && !/\b(projects?|everything|all)\b/i.test(text)) {
      return 'amount-lookup';
    }
    return 'spend-total';
  }
  if (SEQUENCE.test(text)) return 'sequence';
  // "Show me everything about X" is deliberately *not* handled here: the
  // detailed answer mode already groups the evidence with quotes and cards, and
  // a second implementation would only be a worse copy of it.
  return null;
}

/* ------------------------------------------------------------------ */
/* selection helpers                                                  */
/* ------------------------------------------------------------------ */

function dateOf(record: CorpusRecord): { iso: string | null; kind: 'event' | 'saved' | 'none' } {
  if (record.eventDate) return { iso: record.eventDate, kind: 'event' };
  if (record.createdAt) return { iso: record.createdAt, kind: 'saved' };
  return { iso: null, kind: 'none' };
}

function dayLabel(iso: string | null): string {
  if (!iso) return 'undated';
  const date = new Date(`${iso.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return 'undated';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function excerptOf(record: CorpusRecord, needle?: string): string {
  const text = record.text.replace(/\s+/g, ' ').trim();
  if (!text) return record.title;
  if (needle) {
    const at = text.toLowerCase().indexOf(needle.toLowerCase());
    if (at > 40) return `…${text.slice(Math.max(0, at - 40), at + 110).trim()}`;
  }
  return text.length > 160 ? `${text.slice(0, 160).trim()}…` : text;
}

/** Records that share the subject's label, by name or by entity assignment. */
/** Record ids the user explicitly tied to a subject label. */
function correctionsForSubject(needle: string): Set<string> {
  const ids = new Set<string>();
  for (const correction of listCorrections()) {
    if (correction.kind !== 'project' && correction.kind !== 'person') continue;
    if (correction.value.toLowerCase().trim() === needle) ids.add(correction.recordId);
  }
  return ids;
}

function recordsForSubject(records: CorpusRecord[], subject: ReasoningSubject | null): CorpusRecord[] {
  if (!subject || !subject.label) return records;
  const needle = subject.label.toLowerCase().trim();
  if (needle.length < 2) return records;
  const corrected = correctionsForSubject(needle);
  return records.filter((record) => {
    if (subject.id && record.entityIds.includes(subject.id)) return true;
    if (record.projects.some((project) => project.toLowerCase() === needle)) return true;
    if (record.people.some((person) => person.toLowerCase() === needle)) return true;
    // A record the user assigned to this subject by hand belongs to it, even
    // when the name never appears in its text.
    if (corrected.has(record.id)) return true;
    return `${record.title} ${record.text}`.toLowerCase().includes(needle);
  });
}

const LABEL_PRIORITY: Record<ResolvedAmount['labelKind'], number> = {
  total: 6,
  paid: 5,
  price: 4,
  fee: 3,
  due: 2,
  advance: 2,
  quote: 1,
  salary: 3,
  unknown: 0,
};

const CONFIDENCE_VALUE = { high: 3, medium: 2, low: 1 } as const;

/**
 * The one amount a record is really asserting, plus the ones it also contains.
 *
 * A quotation is not money spent, so it is only used when nothing better exists —
 * and when it is used, the answer says so.
 */
export function primaryAmount(record: CorpusRecord): {
  chosen: ResolvedAmount | null;
  others: ResolvedAmount[];
  corrected: { value: number; currency: string } | null;
} {
  const corrected = correctedAmount(record.id);
  if (record.amounts.length === 0) return { chosen: null, others: [], corrected };
  const scored = [...record.amounts].sort((a, b) => {
    const label = LABEL_PRIORITY[b.labelKind] - LABEL_PRIORITY[a.labelKind];
    if (label !== 0) return label;
    const confidence = CONFIDENCE_VALUE[b.confidence] - CONFIDENCE_VALUE[a.confidence];
    if (confidence !== 0) return confidence;
    return a.raw.localeCompare(b.raw);
  });
  const [chosen, ...others] = scored;
  // Two mentions with the same weight and different values are a genuine
  // conflict inside one record; keep both so the caller can report it.
  return { chosen, others, corrected };
}

function currencyOf(chosen: ResolvedAmount | null, corrected: { currency: string } | null): Currency {
  if (corrected && corrected.currency !== 'UNKNOWN') return corrected.currency as Currency;
  return chosen?.currency ?? 'UNKNOWN';
}

/* ------------------------------------------------------------------ */
/* the reasoner                                                       */
/* ------------------------------------------------------------------ */

export function reasonOver(input: ReasonInput): ReasoningResult | null {
  const kind = detectReasoningKind(input.question);
  if (!kind) return null;
  const subject = input.subject;
  let scoped = recordsForSubject(input.records, subject);

  // Hybrid scoping: when a name-match finds almost nothing, the semantic model
  // is asked what else is about this subject. Anything it brings in is real
  // (a record that scored), so the answer can still say where it came from.
  if (subject && scoped.length < 2 && semanticModel.available()) {
    const hits = semanticModel.search(subject.label, { limit: 4, minScore: 0.25 });
    const have = new Set(scoped.map((record) => record.id));
    for (const hit of hits) {
      if (have.has(hit.id)) continue;
      const record = input.records.find((entry) => entry.id === hit.id);
      if (record) scoped = [...scoped, record];
    }
  }
  const subjectLabel = subject?.label ?? null;

  switch (kind) {
    case 'spend-total':
    case 'amount-lookup':
      return moneyTotals({
        kind,
        records: scoped,
        subjectLabel,
        requested: input.requestedCount ?? requestedCountOf(input.question),
        lookup: kind === 'amount-lookup',
        question: input.question,
      });
    case 'pending-tasks':
      return pendingTasks(input.tasks, input.reminders ?? [], subjectLabel, scoped);
    case 'compare':
      // Not pre-scoped to a subject: "compare X and Y" names two things, and
      // filtering to one of them first would guarantee a comparison of the wrong
      // pair. The question's own words choose here.
      return compareRecords(input.records, subjectLabel, input.question);
    case 'sequence':
      return sequence(scoped, subjectLabel, input.question);
    default:
      return null;
  }
}

/** Labels that mean money actually moved. A quotation and an agreed total are
 *  claims about a price; neither is a payment, and adding them to payments is how
 *  a summary starts lying. */
const PAYMENT_LABELS: ResolvedAmount['labelKind'][] = ['paid', 'advance', 'salary'];
/** Labels that describe a price rather than a payment. */
const PRICE_LABELS: ResolvedAmount['labelKind'][] = ['total', 'price', 'quote'];
/**
 * "₹2,000 consultation fee" is a real figure whose direction is genuinely
 * unknown: the same words describe a fee quoted and a fee already paid. Putting
 * it in both lists (the earlier placeholder) would quietly count it as money
 * spent *and* as a price. It is therefore counted in neither total and named in
 * the answer instead — the user decides which it was.
 */
const AMBIGUOUS_LABELS: ResolvedAmount['labelKind'][] = ['fee'];

function moneyTotals(args: {
  kind: ReasoningKind;
  records: CorpusRecord[];
  subjectLabel: string | null;
  requested: number | null;
  lookup: boolean;
  question: string;
}): ReasoningResult {
  const { records, subjectLabel, requested, lookup, question } = args;
  // "How much did I spend" asks about payments. "What was the total/price"
  // asks about the figure on the record. They are different questions and they
  // get different arithmetic.
  const wantsPayments = /\b(spen[dt]|spending|paid|pay|payments?)\b/i.test(question) && !/\b(quoted|quote|price|total)\b/i.test(question);
  const eligible = wantsPayments ? PAYMENT_LABELS : PRICE_LABELS;

  if (records.length === 0) {
    return {
      kind: args.kind,
      verdict: 'refused',
      text: subjectLabel
        ? `I have no records that mention ${subjectLabel}, so there is nothing to add up.`
        : 'I could not tell which records to add up — name a project, a person or a date range and I will total those.',
      used: [],
      conflicts: [],
      unknowns: [subjectLabel ? `no records mention ${subjectLabel}` : 'no subject identified'],
      confidence: 0,
      subjectLabel,
    };
  }

  type Candidate = { record: CorpusRecord; amount: ResolvedAmount; value: number; corrected: boolean };
  const candidates: Candidate[] = [];
  const excluded: { record: CorpusRecord; amount: ResolvedAmount }[] = [];
  const noAmount: CorpusRecord[] = [];
  // Ambiguous figures (a "fee") found anywhere on a record, whether or not the
  // record also has a figure that belongs in this total.
  const fees: { record: CorpusRecord; amount: ResolvedAmount }[] = [];

  for (const record of records) {
    const corrected = correctedAmount(record.id);
    if (record.amounts.length === 0 && !corrected) {
      noAmount.push(record);
      continue;
    }
    // The record's own primary figure, then any others that belong in this mode.
    const sorted = [...record.amounts].sort((a, b) => {
      const label = LABEL_PRIORITY[b.labelKind] - LABEL_PRIORITY[a.labelKind];
      if (label !== 0) return label;
      return CONFIDENCE_VALUE[b.confidence] - CONFIDENCE_VALUE[a.confidence];
    });
    const best = sorted.find((amount) => eligible.includes(amount.labelKind));
    if (corrected) {
      candidates.push({
        record,
        amount:
          best ?? {
            value: corrected.value,
            currency: corrected.currency as Currency,
            raw: String(corrected.value),
            label: 'corrected',
            labelKind: 'unknown',
            confidence: 'high',
            origin: 'text',
          },
        value: corrected.value,
        corrected: true,
      });
      continue;
    }
    if (!best) {
      const other = sorted[0];
      if (other) excluded.push({ record, amount: other });
      continue;
    }
    for (const amount of record.amounts) {
      if (amount !== best && AMBIGUOUS_LABELS.includes(amount.labelKind)) fees.push({ record, amount });
    }
    candidates.push({ record, amount: best, value: best.value, corrected: false });
  }

  const describeFees = (items: { record: CorpusRecord; amount: ResolvedAmount }[]) =>
    `${items.length === 1 ? 'One amount is' : `${items.length} amounts are`} labelled a fee (${items
      .slice(0, 3)
      .map(({ record, amount }) => `${formatAmount(amount.value, amount.currency)} on ${record.title}`)
      .join('; ')}). A fee could have been quoted or already paid, so ${items.length === 1 ? 'it is' : 'they are'} left out of this total — open the record to decide.`;

  const describeExcluded = () =>
    excluded.length === 0
      ? ''
      : ` ${wantsPayments ? 'Other amounts on these records are not payments' : 'Other amounts on these records describe payments, not the price'}: ${excluded
          .slice(0, 3)
          .map(
            ({ record, amount }) =>
              `${formatAmount(amount.value, amount.currency)} (${amount.labelKind === 'unknown' ? 'unlabelled' : amount.labelKind}) on ${record.title}`,
          )
          .join('; ')}${excluded.length > 3 ? `, and ${excluded.length - 3} more` : ''} — ${wantsPayments ? 'they are quoted or owed, not spent' : 'they were paid, so they are a different question'}.`;

  if (candidates.length === 0) {
    const anyAmount = excluded.length > 0;
    return {
      kind: args.kind,
      verdict: 'refused',
      text: anyAmount
        ? `I found no ${wantsPayments ? 'payment' : 'price'}${subjectLabel ? ` for ${subjectLabel}` : ''} — only figures that describe a quote or a balance, which would not be an honest answer to this question.${describeExcluded()}`
        : `None of the ${records.length} record${records.length === 1 ? '' : 's'}${subjectLabel ? ` about ${subjectLabel}` : ''} contains a readable amount, so I cannot add anything up without inventing a number.`,
      used: [],
      conflicts: [],
      unknowns: [
        anyAmount ? 'only quotes or balances were found' : 'no readable amounts',
        ...(excluded.some((item) => AMBIGUOUS_LABELS.includes(item.amount.labelKind))
          ? [describeFees(excluded.filter((item) => AMBIGUOUS_LABELS.includes(item.amount.labelKind)))]
          : []),
      ],
      confidence: 0,
      subjectLabel,
    };
  }

  // Newest first, so "last two" means the last two by the date the answer uses.
  const ordered = [...candidates].sort((a, b) =>
    (dateOf(b.record).iso ?? '').localeCompare(dateOf(a.record).iso ?? ''),
  );
  const selected = requested ? ordered.slice(0, requested) : ordered;

  const used: UsedRecord[] = [];
  const conflicts: ReasoningConflict[] = [];
  const buckets = new Map<Currency, number>();
  const contributionsByCurrency = new Map<Currency, string[]>();

  for (const candidate of selected) {
    const { record, amount } = candidate;
    const currency = amount.currency;
    buckets.set(currency, (buckets.get(currency) ?? 0) + candidate.value);
    const line = `${formatAmount(candidate.value, currency)} (${amount.labelKind === 'unknown' ? (candidate.corrected ? 'your correction' : 'amount') : amount.labelKind}) — ${record.title}`;
    contributionsByCurrency.set(currency, [...(contributionsByCurrency.get(currency) ?? []), line]);

    const previous = record.amounts.find(
      (other) =>
        other !== amount &&
        other.labelKind === amount.labelKind &&
        Math.abs(other.value - amount.value) > 0.5,
    );
    if (previous) {
      conflicts.push({
        recordId: record.id,
        title: record.title,
        values: [formatAmount(amount.value, currency), formatAmount(previous.value, previous.currency)],
        note: `this record states two different ${amount.labelKind === 'unknown' ? 'amounts' : `${amount.labelKind} amounts`}`,
      });
    }
    if (candidate.corrected) {
      conflicts.push({
        recordId: record.id,
        title: record.title,
        values: [formatAmount(amount.value, currency), String(record.amounts[0]?.raw ?? 'no readable amount')],
        note: 'you corrected this figure, so yours is the one used',
      });
    }

    const date = dateOf(record);
    used.push({
      recordId: record.id,
      title: record.title,
      kindLabel: record.kindLabel,
      dateIso: date.iso,
      dateKind: date.kind,
      excerpt: excerptOf(record, amount.raw),
      contribution: `${formatAmount(candidate.value, currency)}${amount.labelKind === 'unknown' ? '' : ` (${amount.labelKind})`}${candidate.corrected ? ' — your correction' : ''}`,
      amount: { value: candidate.value, currency, raw: amount.raw, label: amount.label },
    });
  }

  // Two currencies cannot be added. Neither can "₹45,000" and "45,000" — one of
  // them is a currency we know and the other we do not, so they are kept apart.
  const known = [...buckets.keys()];
  if (known.length > 1) {
    const parts = known.map(
      (currency) =>
        `${currency === 'UNKNOWN' ? 'currency not named' : currency}: ${(contributionsByCurrency.get(currency) ?? []).join('; ')}`,
    );
    return {
      kind: args.kind,
      verdict: 'refused',
      text: `${subjectLabel ? `${subjectLabel} has` : 'These records have'} amounts that cannot be added together — ${known.length > 1 ? 'they are not in a single currency' : 'they use different units'}. ${parts.join('. ')}. A single total would be a number I made up, so here they are separately.`,
      used,
      conflicts,
      unknowns: ['amounts in different currencies, or with no currency, cannot be summed'],
      confidence: 0.3,
      subjectLabel,
    };
  }

  const currency = known[0] ?? 'UNKNOWN';
  const total = buckets.get(currency) ?? 0;
  const lines = contributionsByCurrency.get(currency) ?? [];
  const count = used.length;

  let text: string;
  if (lookup) {
    const first = used[0];
    text = `${formatAmount(total, currency)} — from ${first.title}${first.dateIso ? ` dated ${dayLabel(first.dateIso)}` : ''}. ${first.excerpt ? `The record reads “${first.excerpt}”.` : ''}`;
  } else {
    text = `${formatAmount(total, currency)} ${wantsPayments ? 'paid' : 'on record'} across ${count} record${count === 1 ? '' : 's'}${subjectLabel ? ` for ${subjectLabel}` : ''}: ${lines.join('; ')}.`;
    if (currency === 'UNKNOWN') {
      text += ' None of these records names a currency, so the total carries none.';
    }
  }

  const unknowns: string[] = [];
  if (excluded.length > 0 && !lookup) unknowns.push(describeExcluded().trim());
  if (noAmount.length > 0) {
    unknowns.push(
      `${noAmount.length} related record${noAmount.length === 1 ? '' : 's'} had no readable amount (${noAmount
        .slice(0, 3)
        .map((record) => record.title)
        .join(', ')}${noAmount.length > 3 ? ', …' : ''}), so this total covers ${count}.`,
    );
  }
  if (requested && ordered.length > selected.length) {
    unknowns.push(
      `There ${ordered.length === 1 ? 'is' : 'are'} ${ordered.length} record${ordered.length === 1 ? '' : 's'} with amounts here; you asked about the last ${requested}.`,
    );
  }
  if (fees.length > 0) unknowns.push(describeFees(fees));
  if (unknowns.length > 0) text += ` ${unknowns.join(' ')}`;
  // A disagreement inside a record is never resolved by preference: both figures
  // are named in the answer, not just in the panel behind it.
  if (conflicts.length > 0) {
    text += ` ${conflicts
      .slice(0, 2)
      .map(
        (conflict) =>
          `“${conflict.title}” states ${conflict.values.join(' and ')}, so I used one of them and kept the other here — open the record to decide.`,
      )
      .join(' ')}`;
  }

  return {
    kind: args.kind,
    verdict: without(excluded, noAmount, conflicts) ? 'partial' : 'answered',
    text,
    used,
    conflicts,
    unknowns,
    confidence: Math.max(
      0.2,
      Math.min(1, (count / Math.max(1, records.length)) * (conflicts.length > 0 ? 0.7 : 0.95)),
    ),
    subjectLabel,
    arithmetic: { total, currency, count },
  };
}

function without(
  excluded: { record: CorpusRecord }[],
  noAmount: CorpusRecord[],
  conflicts: ReasoningConflict[],
): boolean {
  return excluded.length > 0 || noAmount.length > 0 || conflicts.length > 0;
}

function pendingTasks(
  tasks: Task[],
  reminders: Reminder[],
  subjectLabel: string | null,
  records: CorpusRecord[],
): ReasoningResult {
  // Filtering only happens when the question named something. Without a subject
  // every open item is "pending", and borrowing project names from the whole
  // library would silently hide all of them.
  const needles = new Set<string>();
  if (subjectLabel) {
    needles.add(subjectLabel.toLowerCase());
    for (const record of records) {
      for (const project of record.projects) needles.add(project.toLowerCase());
    }
  }

  const matches = (text: string): boolean => {
    if (needles.size === 0) return true;
    const haystack = text.toLowerCase();
    return [...needles].some((needle) => haystack.includes(needle));
  };

  // A reminder is pending work; a dismissed or paused one is not.
  const openReminders = reminders.filter(
    (reminder) =>
      (reminder.status === 'active' || reminder.status === 'snoozed') &&
      matches(`${reminder.title} ${reminder.description ?? ''}`),
  );
  const doneReminders = reminders.filter(
    (reminder) =>
      reminder.status === 'completed' &&
      needles.size > 0 &&
      matches(`${reminder.title} ${reminder.description ?? ''}`),
  );
  const openTasks = tasks.filter(
    (task) => task.status !== 'completed' && matches(`${task.title} ${task.description ?? ''}`),
  );
  const doneTasks = tasks.filter(
    (task) =>
      task.status === 'completed' &&
      needles.size > 0 &&
      matches(`${task.title} ${task.description ?? ''}`),
  );

  const used: UsedRecord[] = [
    ...openReminders.map((reminder) => ({
      recordId: reminder.id,
      title: reminder.title,
      kindLabel: 'Reminder',
      dateIso: reminder.dueAt ?? null,
      dateKind: (reminder.dueAt ? 'event' : 'none') as UsedRecord['dateKind'],
      excerpt: reminder.description ?? reminder.title,
      contribution: `still ${reminder.status}, due`,
    })),
    ...openTasks.map((task) => ({
      recordId: task.id,
      title: task.title,
      kindLabel: 'Task',
      dateIso: task.deadline ?? null,
      dateKind: (task.deadline ? 'event' : 'none') as UsedRecord['dateKind'],
      excerpt: task.description ?? task.title,
      contribution: `still ${task.status}`,
    })),
  ];

  const openCount = used.length;
  const doneCount = doneReminders.length + doneTasks.length;

  if (openCount === 0) {
    return {
      kind: 'pending-tasks',
      verdict: 'answered',
      text:
        doneCount > 0
          ? `Nothing is pending${subjectLabel ? ` for ${subjectLabel}` : ''}. ${doneCount} related item${doneCount === 1 ? ' is' : 's are'} marked complete.`
          : `No reminders or tasks are pending${subjectLabel ? ` for ${subjectLabel}` : ''}. That is an absence of records, not proof that nothing was agreed.`,
      used: [],
      conflicts: [],
      unknowns: ['absence of pending items is not evidence that nothing was agreed'],
      confidence: 0.5,
      subjectLabel,
    };
  }

  const listed = used
    .slice(0, 6)
    .map(
      (entry) =>
        `${entry.title}${entry.dateIso ? ` (due ${dayLabel(entry.dateIso)})` : ' (no deadline)'}`,
    );

  return {
    kind: 'pending-tasks',
    verdict: 'answered',
    text:
      `${openCount} item${openCount === 1 ? ' is' : 's are'} still open${subjectLabel ? ` for ${subjectLabel}` : ''}: ${listed.join('; ')}` +
      `${used.length > 6 ? `, and ${used.length - 6} more` : ''}. ` +
      (openReminders.length > 0
        ? `${openReminders.length} of them ${openReminders.length === 1 ? 'is a reminder' : 'are reminders'}. `
        : '') +
      (doneCount > 0
        ? `${doneCount} related item${doneCount === 1 ? ' is' : 's are'} recorded as complete.`
        : 'None of them is marked complete.'),
    used,
    conflicts: [],
    unknowns: [],
    confidence: 0.9,
    subjectLabel,
  };
}

function compareRecords(
  records: CorpusRecord[],
  subjectLabel: string | null,
  question: string,
): ReasoningResult {
  // Two records is the smallest honest comparison; one record compared with
  // itself would be a paragraph pretending to be an analysis.
  const words = question
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 3 && !['compare', 'difference', 'between', 'versus', 'with', 'that', 'this', 'what', 'which'].includes(word));
  // Order by how much of the question each record actually mentions, so
  // "the TrainConnect invoice and the shop renovation invoice" compares those
  // two rather than whichever rows happen to come first.
  const scoreOf = (record: CorpusRecord): number => {
    const haystack = `${record.title} ${record.text}`.toLowerCase();
    return words.reduce((sum, word) => sum + (haystack.includes(word) ? 1 : 0), 0);
  };
  const pool = records.filter((record) => record.text.trim().length > 0);
  // Greedy coverage: take the best record, then the one that covers the most of
  // the question's words the first did not — so two *different* invoices are
  // compared instead of two rows that share one name.
  const chosen: CorpusRecord[] = [];
  const covered = new Set<string>();
  while (chosen.length < 2 && pool.length > chosen.length) {
    let bestRecord: CorpusRecord | null = null;
    let bestGain = -1;
    for (const record of pool) {
      if (chosen.includes(record)) continue;
      const haystack = `${record.title} ${record.text}`.toLowerCase();
      const gain = words.reduce(
        (sum, word) => sum + (haystack.includes(word) && !covered.has(word) ? 1 : 0),
        0,
      );
      const total = scoreOf(record);
      const weighted = gain * 2 + total;
      if (weighted > bestGain) {
        bestGain = weighted;
        bestRecord = record;
      }
    }
    if (!bestRecord) break;
    chosen.push(bestRecord);
    const haystack = `${bestRecord.title} ${bestRecord.text}`.toLowerCase();
    for (const word of words) if (haystack.includes(word)) covered.add(word);
  }
  const candidates = chosen.length > 0 ? chosen : pool;
  if (candidates.length < 2) {
    return {
      kind: 'compare',
      verdict: 'refused',
      text: `I found ${candidates.length === 0 ? 'no' : 'only one'} record${candidates.length === 1 ? '' : 's'}${subjectLabel ? ` for ${subjectLabel}` : ''} to compare, so there is nothing to put side by side.`,
      used: [],
      conflicts: [],
      unknowns: ['fewer than two comparable records'],
      confidence: 0,
      subjectLabel,
    };
  }

  const picked = candidates.slice(0, 2);
  const used: UsedRecord[] = picked.map((record) => {
    const { chosen, corrected } = primaryAmount(record);
    const value = corrected?.value ?? chosen?.value ?? null;
    const currency = currencyOf(chosen, corrected);
    return {
      recordId: record.id,
      title: record.title,
      kindLabel: record.kindLabel,
      dateIso: dateOf(record).iso,
      dateKind: dateOf(record).kind,
      excerpt: excerptOf(record),
      contribution: value === null ? 'no readable amount' : formatAmount(value, currency),
      amount: value === null ? undefined : { value, currency, raw: chosen?.raw ?? String(value), label: chosen?.label ?? '' },
    };
  });

  const [a, b] = used;
  const parts: string[] = [];
  if (a.amount && b.amount && a.amount.currency === b.amount.currency) {
    const diff = b.amount.value - a.amount.value;
    parts.push(
      `${a.title} is ${formatAmount(a.amount.value, a.amount.currency)} and ${b.title} is ${formatAmount(b.amount.value, b.amount.currency)} — a difference of ${formatAmount(Math.abs(diff), a.amount.currency)}${diff === 0 ? ' (they agree)' : `, ${diff > 0 ? 'higher' : 'lower'} on ${b.title}`}.`,
    );
  } else if (a.amount && b.amount) {
    parts.push(
      `The two records use different currencies (${a.amount.currency} and ${b.amount.currency}), so they cannot be subtracted from each other.`,
    );
  } else {
    parts.push('At least one of the two records has no readable amount, so the figures cannot be compared.');
  }
  parts.push(`${a.title} is dated ${dayLabel(a.dateIso)}; ${b.title} is dated ${dayLabel(b.dateIso)}.`);

  return {
    kind: 'compare',
    verdict: a.amount && b.amount && a.amount.currency === b.amount.currency ? 'answered' : 'partial',
    text: parts.join(' '),
    used,
    conflicts: [],
    unknowns: a.amount && b.amount ? [] : ['one record has no readable amount'],
    confidence: a.amount && b.amount ? 0.8 : 0.4,
    subjectLabel,
  };
}

function sequence(
  records: CorpusRecord[],
  subjectLabel: string | null,
  question: string,
): ReasoningResult {
  const pivot = /\bbefore\b/i.test(question) ? 'before' : /\bafter\b/i.test(question) ? 'after' : 'history';
  const dated = records
    .map((record) => ({ record, date: dateOf(record) }))
    .filter((entry) => entry.date.iso)
    .sort((a, b) => (a.date.iso ?? '').localeCompare(b.date.iso ?? ''));

  if (dated.length === 0) {
    return {
      kind: 'sequence',
      verdict: 'refused',
      text: `None of the ${records.length} record${records.length === 1 ? '' : 's'}${subjectLabel ? ` about ${subjectLabel}` : ''} carries a usable date, so I cannot put them in order without inventing one.`,
      used: [],
      conflicts: [],
      unknowns: ['no dated records'],
      confidence: 0,
      subjectLabel,
    };
  }

  const listed = dated.slice(0, 8).map((entry) => ({
    recordId: entry.record.id,
    title: entry.record.title,
    kindLabel: entry.record.kindLabel,
    dateIso: entry.date.iso,
    dateKind: entry.date.kind,
    excerpt: excerptOf(entry.record),
    contribution: entry.date.kind === 'event' ? 'happened' : 'saved',
  }));

  const text =
    `${dated.length} dated record${dated.length === 1 ? '' : 's'}${subjectLabel ? ` for ${subjectLabel}` : ''}, oldest first: ` +
    listed
      .map(
        (entry) =>
          `${dayLabel(entry.dateIso)} — ${entry.title} (${entry.dateKind === 'event' ? 'date on the record' : 'saved on this date'})`,
      )
      .join('; ') +
    `. Nothing here is ordered by guesswork: undated records are left out rather than placed.`;

  return {
    kind: 'sequence',
    verdict: pivot === 'history' ? 'answered' : 'answered',
    text,
    used: listed,
    conflicts: [],
    unknowns: records.length > dated.length
      ? [`${records.length - dated.length} related record${records.length - dated.length === 1 ? '' : 's'} had no usable date and ${records.length - dated.length === 1 ? 'is' : 'are'} not in this order`]
      : [],
    confidence: dated.length / Math.max(1, records.length),
    subjectLabel,
  };
}
