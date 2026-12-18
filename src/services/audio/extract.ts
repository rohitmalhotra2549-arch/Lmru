/**
 * Voice → memory proposals.
 *
 * A transcript is not a memory. This module reads *approved* transcript segments
 * and proposes things a person would have written down — a task, a commitment, a
 * decision, a meeting, a project, a date, a phone number, a person — **each with
 * the exact words that support it and the moment they were said**.
 *
 * Three rules, and they are the reason this is rule-based rather than clever:
 *
 *   1. **A proposal is quoted, never paraphrased.** The quote is a literal
 *      substring of the segment text (or the user's correction), so the review
 *      screen can show it in place and Ask AI can cite it.
 *   2. **Uncertainty is visible.** Speech recognition drops names, mangles dates
 *      and mishears "two" and "to". Anything that depends on a shaky word is
 *      marked `needsReview` with the reason, instead of being asserted.
 *   3. **No invented confidence.** Where a rule cannot score itself honestly the
 *      score is `null`, and the UI says "rule match, not scored".
 */

import type { TranscriptSegment, VoiceProposal, VoiceProposalKind } from './types';
import { formatClock } from './pipeline';

interface Rule {
  kind: VoiceProposalKind;
  method: string;
  pattern: RegExp;
  /** 0–100 when the rule genuinely implies the thing, else null. */
  confidence: number | null;
  needsReview?: boolean;
  reviewReason?: string;
  /** Optional cleaner: drop the greeting, keep the actionable half. */
  shape?: (match: RegExpMatchArray) => string;
}

const MONTHS =
  'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec';
const WEEKDAYS = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday';

const RULES: Rule[] = [
  {
    kind: 'commitment',
    method: 'first-person-commitment',
    pattern: /\b(?:i(?:'| a)?ll|i will|i'm going to|i promise|let me)\s+([^.!?]{6,140})/i,
    confidence: 80,
  },
  {
    kind: 'task',
    method: 'modal-task',
    pattern: /\b(?:we|you|he|she|they)\s+(?:need to|have to|must|should|will)\s+([^.!?]{6,140})/i,
    confidence: 70,
  },
  {
    kind: 'task',
    method: 'imperative-assignment',
    pattern: /\b(?:please|kindly)\s+([^.!?]{6,140})/i,
    confidence: 62,
  },
  {
    kind: 'decision',
    method: 'decision-verb',
    pattern: /\b(?:we|they|the team|everyone)\s+(?:decided|agreed|settled on|approved|chose)\s+(?:to\s+)?([^.!?]{4,140})/i,
    confidence: 78,
  },
  {
    kind: 'meeting',
    method: 'meeting-noun',
    pattern: /\b(meeting|call|standup|stand-up|sync|review|interview|demo)\b[^.!?]{0,80}/i,
    confidence: 60,
  },
  {
    kind: 'project',
    method: 'project-mention',
    pattern: /\b(?:project|launch|release|migration|rollout|deck|proposal|budget)\s+([A-Za-z0-9][\w-]{2,30})/i,
    confidence: null,
  },
  {
    kind: 'date',
    method: 'explicit-date',
    pattern: new RegExp(
      `\\b(\\d{1,2}\\s+(?:${MONTHS})\\s+\\d{4}|(?:${MONTHS})\\s+\\d{1,2}(?:,?\\s+\\d{4})?|(?:${WEEKDAYS})|tomorrow|tonight|next week|next month|end of (?:the )?(?:day|week|month)|\\d{1,2}[/-]\\d{1,2}[/-]\\d{2,4})\\b`,
      'i',
    ),
    confidence: 65,
    needsReview: true,
    reviewReason:
      'Recognised dates are the least reliable part of a transcript: check the date against the audio before it becomes a reminder.',
  },
  {
    kind: 'contact',
    method: 'phone-number',
    pattern: /(\+?\d[\d\s-]{7,15}\d)/,
    confidence: 55,
    needsReview: true,
    reviewReason: 'Spoken digits are easily misheard — confirm this number.',
  },
  {
    kind: 'person',
    method: 'name-token',
    pattern:
      /\b([A-Z][a-z]{2,15})\s+(?:said|asked|told|mentioned|will|is going to|agreed|wants|needs)\b/,
    confidence: null,
    needsReview: true,
    reviewReason:
      'A capitalised word may be a name, or may be a mis-recognised ordinary word. Confirm before saving it as a person.',
  },
  {
    kind: 'important-statement',
    method: 'statement-flag',
    pattern: /\b(?:important|remember|don't forget|do not forget|note that|keep in mind)\b[^.!?]{0,140}/i,
    confidence: 68,
  } as unknown as Rule,
];

/** Words that make a whole segment worth reviewing even without a rule match. */
const RISKY = /\b(?:maybe|probably|i think|not sure|somewhere|sometime|around|roughly)\b/i;

/** Quotes must be literal, so the proposal can be highlighted in place. */
function literalQuote(text: string, match: RegExpMatchArray): string {
  const start = match.index ?? 0;
  return text.slice(start, Math.min(text.length, start + match[0].length)).trim();
}

function sentenceAround(text: string, start: number, end: number): string {
  const before = text.lastIndexOf('.', start);
  const after = text.indexOf('.', end);
  const from = before === -1 ? 0 : before + 1;
  const to = after === -1 ? text.length : after + 1;
  return text.slice(from, to).trim();
}

/**
 * Extract proposals from a set of segments.
 *
 * `segments` should already be filtered to what the user approved. Deleted and
 * failed segments are skipped, and a corrected segment uses the user's words —
 * the recognition is kept in the record, but a memory must not be built on text
 * the user has fixed.
 */
export function extractProposals(
  audioId: string,
  segments: TranscriptSegment[],
): VoiceProposal[] {
  const proposals: VoiceProposal[] = [];
  const seen = new Set<string>();

  for (const segment of segments) {
    if (segment.status === 'deleted' || segment.status === 'failed') continue;
    const text = (segment.correctedText ?? segment.text).trim();
    if (!text) continue;

    for (const rule of RULES) {
      const match = text.match(rule.pattern);
      if (!match) continue;
      const quote = literalQuote(text, match);
      if (quote.length < 4) continue;

      const kind = rule.kind === ('important-statement' as VoiceProposalKind) ? 'statement' : rule.kind;
      const key = `${kind}:${quote.toLowerCase().slice(0, 60)}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const sentence = sentenceAround(text, match.index ?? 0, (match.index ?? 0) + match[0].length);
      const needsReview =
        rule.needsReview === true ||
        RISKY.test(sentence) ||
        // A quote that leans on "he/she/they" without a name needs a human.
        (/(?:^|\s)(?:he|she|they)\s/i.test(sentence) && kind !== 'meeting');

      proposals.push({
        id: `prop_${audioId}_${segment.index}_${kind}_${proposals.length}`,
        kind,
        text: rule.shape ? rule.shape(match) : sentence || quote,
        quote,
        segmentIds: [segment.id],
        startMs: segment.startMs,
        endMs: segment.endMs,
        method: rule.method,
        confidence: rule.confidence,
        needsReview,
        reviewReason: needsReview
          ? (rule.reviewReason ??
            'The wording around this is uncertain, so check it against the audio before saving.')
          : undefined,
        people: kind === 'person' ? [match[1]] : undefined,
        selected: !needsReview && (rule.confidence ?? 0) >= 70,
      });
    }
  }

  // Newest first is wrong for a transcript: keep the order things were said, so
  // the review screen reads like the conversation.
  return proposals.sort((a, b) => a.startMs - b.startMs || a.kind.localeCompare(b.kind));
}

export function proposalClock(proposal: VoiceProposal): string {
  return `${formatClock(proposal.startMs)}–${formatClock(proposal.endMs)}`;
}

/** One-paragraph summary built only from what the transcript actually contains. */
export function summariseTranscript(segments: TranscriptSegment[]): string {
  const usable = segments.filter((row) => row.status !== 'deleted' && (row.correctedText ?? row.text).trim());
  if (usable.length === 0) return 'There is no recognised speech in this recording yet.';
  const words = usable.reduce(
    (sum, row) => sum + (row.correctedText ?? row.text).trim().split(/\s+/).length,
    0,
  );
  const span = `${formatClock(usable[0].startMs)} to ${formatClock(usable[usable.length - 1].endMs)}`;
  const proposals = extractProposals(usable[0].audioId, usable);
  const tasks = proposals.filter((p) => p.kind === 'task' || p.kind === 'commitment').length;
  const decisions = proposals.filter((p) => p.kind === 'decision').length;
  return [
    `${usable.length} transcript part${usable.length === 1 ? '' : 's'}, about ${words.toLocaleString()} words, spanning ${span}.`,
    tasks > 0 ? `${tasks} task${tasks === 1 ? '' : 's'} or commitment${tasks === 1 ? '' : 's'} were detected.` : null,
    decisions > 0 ? `${decisions} decision${decisions === 1 ? '' : 's'} were recorded.` : null,
    'This summary is built from the transcript text itself, not from an AI model.',
  ]
    .filter(Boolean)
    .join(' ');
}
