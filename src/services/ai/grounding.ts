/**
 * Evidence grounding (v1.2).
 *
 * The contract a future model must satisfy, implemented and tested today:
 *
 *   every factual claim → memory id + verbatim excerpt + source + date +
 *   retrieval reason.
 *
 * `validateClaims()` checks a claim against the records it cites. A claim whose
 * excerpt is not literally in that record is *rejected*. `extractClaims()` reads
 * a model-shaped answer (one claim per line/bullet, each annotated with a
 * `[memory:<id>]` marker) and validates it — so the validation path can be
 * proven without any provider existing.
 *
 * Nothing here writes to the store, and nothing here is used to generate text.
 */

import type {
  AnswerEvidence,
  ClaimValidation,
  EvidenceMemoryRef,
  GroundedClaim,
  Memory,
} from '../../types';

/**
 * Citation markers a provider answer may carry. `[memory:<id>]` is the v1.2
 * form; P30 adds `[doc:<documentId>]` and `[transcript:<transcriptId>]` so a
 * claim may cite an imported document page or a transcript passage — still
 * only when its quoted words are verbatim inside that retrieved evidence.
 */
const MARKER = /\[(memory|doc|transcript):([a-z0-9_-]+)\]/gi;

type MarkerKind = 'memory' | 'document' | 'transcript';

function markerKind(kind: string): MarkerKind {
  return kind === 'doc' ? 'document' : kind === 'transcript' ? 'transcript' : 'memory';
}

function normalise(text: string): string {
  return text
    .toLowerCase()
    .replace(/[“”"'’]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every citation marker in a line, in order. */
function readMarkers(line: string): { kind: MarkerKind; id: string }[] {
  return [...line.matchAll(MARKER)].map((m) => ({ kind: markerKind(m[1]), id: m[2] }));
}

/** Remove every citation marker from a line, whatever its kind. */
function stripMarkers(line: string): string {
  return line.replace(MARKER, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * The answer as it is shown to the user: citation markers are validation
 * metadata, not prose. Each retained sentence becomes a source card instead.
 * Newlines are kept so a multi-line answer stays readable.
 */
export function stripCitationMarkers(answer: string): string {
  return answer
    .split('\n')
    .map((line) =>
      line
        // The space before a marker goes with it, so “rupees" [memory:x].” → “rupees".”
        .replace(/(^|[ \t]+)\[(memory|doc|transcript):[a-z0-9_-]+\]/gi, '')
        .replace(/[ \t]{2,}/g, ' ')
        .trim(),
    )
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Split an answer into candidate claims (one per bullet or sentence block). */
export function splitClaims(answer: string): string[] {
  return answer
    .split(/\n+/)
    .map((line) => line.replace(/^\s*[-•*]\s*/, '').trim())
    .filter((line) => line.length > 0);
}

const QUOTED = /[“"]([^”"]{3,})[”"]/;

/**
 * A claim is supported only when words it *carries* are in the cited memory:
 *
 *   · the quoted span it presents as evidence, or
 *   · its whole sentence, verbatim.
 *
 * The cited record's own excerpt is deliberately NOT used as a fallback — that
 * would make every claim about a retrieved record pass, including invented ones.
 */
function verifyClaim(
  text: string,
  explicitQuote: string | undefined,
  memory: Memory | undefined,
  retrieved: EvidenceMemoryRef | undefined,
): { verified: boolean; note?: string } {
  if (!retrieved) {
    return { verified: false, note: 'That record was not retrieved for this question.' };
  }
  if (!memory) {
    return { verified: false, note: 'That record no longer exists on this device.' };
  }

  const haystack = normalise(
    `${memory.title} ${memory.content ?? ''} ${memory.transcript ?? ''} ${(memory.tags ?? []).join(' ')}`,
  );

  const quote = explicitQuote ?? QUOTED.exec(text)?.[1] ?? '';
  const claimText = normalise(stripMarkers(text).replace(/[“”"]/g, ' '));

  if (quote && haystack.includes(normalise(quote))) return { verified: true };
  if (claimText.length >= 3 && haystack.includes(claimText)) return { verified: true };

  if (!quote && claimText.length < 3) {
    return { verified: false, note: 'The claim carried no quotable text from the record.' };
  }
  return { verified: false, note: 'The quoted text is not in that record.' };
}

/**
 * Validate a claim list against retrieved evidence.
 *
 * Used for provider output (never shown unvalidated) and exposed so the
 * rejection path is testable without a provider.
 */
export function validateClaims(
  claims: { text: string; memoryId: string; quote?: string; kind?: MarkerKind }[],
  evidence: AnswerEvidence,
  memories: Memory[],
): ClaimValidation {
  const byId = new Map(memories.map((memory) => [memory.id, memory]));
  const retrieved = new Map(evidence.memories.map((row) => [row.memoryId, row]));
  const documents = new Map(evidence.documents.map((row) => [row.documentId, row]));
  const transcripts = new Map(evidence.transcripts.map((row) => [row.transcriptId, row]));

  const validated: GroundedClaim[] = [];
  const rejected: { text: string; reason: string }[] = [];

  for (const [index, claim] of claims.entries()) {
    const kind = claim.kind ?? 'memory';

    /* ---- document or transcript evidence: the quote must be verbatim inside it ---- */
    if (kind === 'document' || kind === 'transcript') {
      const doc = kind === 'document' ? documents.get(claim.memoryId) : undefined;
      const transcript = kind === 'transcript' ? transcripts.get(claim.memoryId) : undefined;
      const haystackRaw = kind === 'document' ? doc?.excerpt ?? '' : transcript?.excerpt ?? '';
      if (!doc && !transcript) {
        rejected.push({ text: claim.text, reason: 'That record was not retrieved for this question.' });
        continue;
      }
      const haystack = normalise(haystackRaw);
      const quoted = claim.quote ?? QUOTED.exec(claim.text)?.[1] ?? '';
      const claimText = normalise(stripMarkers(claim.text).replace(/[“”"]/g, ' '));
      const verified =
        (quoted.length >= 3 && haystack.includes(normalise(quoted))) ||
        (claimText.length >= 3 && haystack.includes(claimText));
      if (!verified) {
        rejected.push({ text: claim.text, reason: 'The quoted text is not in that record.' });
        continue;
      }
      validated.push({
        id: `claim_${index}`,
        text: claim.text,
        memoryId: claim.memoryId,
        docKind: kind,
        excerpt: quoted || transcript?.excerpt || doc?.excerpt || '',
        source:
          kind === 'document'
            ? doc?.fileName ?? 'document'
            : transcript?.fileName ?? 'transcript',
        date: (kind === 'document' ? doc?.date : transcript?.date) ?? undefined,
        retrievalReason:
          (kind === 'document' ? doc?.reason : transcript?.reason) ?? 'Matched your question',
        verified: true,
      });
      continue;
    }

    const row = retrieved.get(claim.memoryId);
    const memory = byId.get(claim.memoryId);
    const result = verifyClaim(claim.text, claim.quote, memory, row);
    // What the claim is shown with: its own quote when it carried one,
    // otherwise the record's excerpt (display only, never the test).
    const shown = claim.quote ?? row?.excerpt ?? '';

    if (!result.verified) {
      rejected.push({ text: claim.text, reason: result.note ?? 'Not supported by a record.' });
      continue;
    }

    validated.push({
      id: `claim_${index}`,
      text: claim.text,
      memoryId: claim.memoryId,
      docKind: 'memory',
      excerpt: shown,
      source: row?.source ?? memory?.type ?? 'record',
      date: row?.date,
      retrievalReason: row?.matchReason ?? 'Matched your question',
      verified: true,
    });
  }

  const total = validated.length + rejected.length;
  return {
    claims: validated,
    rejected,
    coverage: total === 0 ? 0 : validated.length / total,
    grounded: validated.length > 0 && rejected.length === 0,
  };
}

/**
 * Read `[memory:<id>]` markers out of a model-shaped answer.
 * A line without a marker becomes a claim with an empty memory id, which the
 * validator rejects — that is the point.
 */
export function extractClaims(
  answer: string,
): { text: string; memoryId: string; quote?: string; kind?: MarkerKind }[] {
  return splitClaims(answer).map((line) => {
    const markers = readMarkers(line);
    const first = markers[0];
    const text = stripMarkers(line);
    // A quoted span inside the line is the claim's verbatim evidence.
    const quoted = /[“"]([^”"]{3,})[”"]/.exec(text);
    return { text, memoryId: first?.id ?? '', quote: quoted?.[1], kind: first?.kind ?? 'memory' };
  });
}

/** Validate a complete model-shaped answer. */
export function validateAnswer(
  answer: string,
  evidence: AnswerEvidence,
  memories: Memory[],
): ClaimValidation {
  return validateClaims(extractClaims(answer), evidence, memories);
}

/** The prompt-side contract, shown in the settings screen and used later. */
export const GROUNDING_CONTRACT = [
  'Every factual line must cite a record in the form [memory:<id>], [doc:<documentId>] or [transcript:<transcriptId>].',
  'The quoted text must appear verbatim in that record.',
  'Lines without a valid citation are rejected and never shown as fact.',
  'The model may not add names, dates, amounts or events that are not in a record.',
];
