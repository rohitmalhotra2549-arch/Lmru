/**
 * Summarisation pipeline (v1.2).
 *
 * The pipeline lives here; the writer is pluggable:
 *
 *   request → pick provider (model first, extractive always available)
 *           → validate that every citation's excerpt really is in its record
 *           → return a summary that carries its references
 *
 * Today the only writer is the extractive one, which quotes the user's own
 * sentences. A model-backed summary would be refused if any citation failed
 * validation, and the summary screen says which method produced what it shows.
 */

import type { GroundedSummary, Memory, SummaryRequest } from '../../types';
import type { SummarizationProvider, SummarizationService } from '../interfaces';
import { LocalMemoryService } from '../local/LocalMemoryService';

function normalise(text: string): string {
  return text.toLowerCase().replace(/[“”"'’]/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * Remove any citation whose excerpt is not literally in its memory.
 * A summary that loses all citations is not returned as a summary at all.
 */
export function validateSummary(summary: GroundedSummary, memories: Memory[]): GroundedSummary {
  const byId = new Map(memories.map((memory) => [memory.id, memory]));
  const citations = summary.citations.filter((citation) => {
    const memory = byId.get(citation.memoryId);
    if (!memory) return false;
    const haystack = normalise(
      `${memory.title} ${memory.content ?? ''} ${memory.transcript ?? ''}`,
    );
    const needle = normalise(citation.excerpt);
    return needle.length > 3 && haystack.includes(needle);
  });

  return {
    ...summary,
    citations,
    text:
      citations.length === 0
        ? 'This summary could not be tied to your records, so it is not shown.'
        : summary.text,
  };
}

export class LocalSummarizationService implements SummarizationService {
  private providerRef: () => SummarizationProvider | null;
  private memories = new LocalMemoryService();

  constructor(deps: { provider: () => SummarizationProvider | null }) {
    this.providerRef = deps.provider;
  }

  available(): boolean {
    return Boolean(this.providerRef()?.available());
  }

  reason(): string {
    const provider = this.providerRef();
    if (!provider || !provider.available()) return 'No summarisation provider is available.';
    return `${provider.descriptor.name} — ${provider.descriptor.note}`;
  }

  async summarize(request: SummaryRequest): Promise<GroundedSummary> {
    const provider = this.providerRef();
    if (!provider || !provider.available()) {
      throw new Error('No summarisation provider is available.');
    }
    const raw = await provider.summarize(request);
    const memories = await this.memories.list();
    return validateSummary(raw, memories);
  }
}
