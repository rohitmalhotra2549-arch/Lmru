/**
 * Local adapters (v1.2).
 *
 * These implement the *provider interfaces* with the code that already exists
 * on this device: the rule-based question understanding, the rule-based entity
 * extractor, and a genuinely extractive summariser that only ever quotes
 * sentences the user wrote.
 *
 * They exist for two reasons:
 *   1. the app has a real implementation behind every interface, so swapping in
 *      a model later is a registration change, not a rewrite;
 *   2. the capabilities registry can report "available locally" truthfully.
 *
 * Nothing here sends data, guesses, or invents text. `method` says
 * `rule-based` / `extractive` on every result, and the UI repeats it.
 */

import type {
  AiChatRequest,
  AiChatResult,
  AiProviderDescriptor,
  GroundedSummary,
  Memory,
  SummaryCitation,
  SummaryKind,
  SummaryRequest,
} from '../../types';
import type {
  ChatCompletionProvider,
  EntityUnderstandingProvider,
  IntentClassificationProvider,
  SummarizationProvider,
} from '../interfaces';
import { understandQuestion } from '../assistant/questionUnderstanding';
import { LocalEntityExtractionService } from '../intelligence/entities';
import { LocalMemoryService } from '../local/LocalMemoryService';
import { formatMemoryDate, memoryDateOf, sourceOf } from './helpers';

/* ------------------------------------------------------------------ */
/* descriptors                                                         */
/* ------------------------------------------------------------------ */

const LOCAL_DESCRIPTOR = (features: AiProviderDescriptor['features']): AiProviderDescriptor => ({
  id: 'local-rules',
  name: 'LMRU local rule engine',
  kind: 'local',
  features,
  processing: 'local',
  configured: true,
  transport: 'none',
  note: 'Runs on this device. Deterministic rules and quoted text — not a language model.',
});

/* ------------------------------------------------------------------ */
/* intent classification (rule-based)                                  */
/* ------------------------------------------------------------------ */

export class LocalIntentProvider implements IntentClassificationProvider {
  readonly descriptor = LOCAL_DESCRIPTOR(['intent']);
  available(): boolean {
    return true;
  }
  async classify(input: { question: string; signal?: AbortSignal }): Promise<{
    intent: string;
    confidence: number;
    method: 'rule-based' | 'model';
  }> {
    if (input.signal?.aborted) throw new Error('cancelled');
    const understood = understandQuestion(input.question, 'quick');
    // A rule match carries no probability: report a coarse confidence band that
    // reflects the rule's specificity rather than a made-up percentage.
    const confidence =
      understood.kind === 'general' ? 0.4 : understood.tokens.length > 0 ? 0.75 : 0.6;
    return { intent: understood.kind, confidence, method: 'rule-based' };
  }
}

/* ------------------------------------------------------------------ */
/* entity understanding (rule-based)                                   */
/* ------------------------------------------------------------------ */

export class LocalEntityProvider implements EntityUnderstandingProvider {
  readonly descriptor = LOCAL_DESCRIPTOR(['entity']);
  private extractor = new LocalEntityExtractionService();

  available(): boolean {
    return true;
  }

  async extract(input: { text: string; memoryId?: string; signal?: AbortSignal }): Promise<{
    entities: { type: string; name: string; phrase: string; confidence: number }[];
    model: string;
  }> {
    if (input.signal?.aborted) throw new Error('cancelled');
    const mentions = this.extractor.detect(input.text, '', []);
    return {
      entities: mentions.map((mention) => ({
        type: mention.type,
        name: mention.name,
        phrase: mention.evidence,
        confidence: mention.confidence,
      })),
      model: 'lmru-rules',
    };
  }
}

/* ------------------------------------------------------------------ */
/* extractive summariser                                               */
/* ------------------------------------------------------------------ */

const SENTENCE_SPLIT = /(?<=[.!?])\s+/;

function sentencesOf(memory: Memory): string[] {
  const body = [memory.content ?? '', memory.transcript ?? ''].filter(Boolean).join(' ');
  return body
    .split(SENTENCE_SPLIT)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 12);
}

/** Per-kind budget: how many records and how many sentences each. */
const BUDGET: Record<SummaryKind, { records: number; sentences: number }> = {
  short: { records: 2, sentences: 1 },
  detailed: { records: 4, sentences: 3 },
  project: { records: 4, sentences: 2 },
  person: { records: 4, sentences: 2 },
  timeline: { records: 6, sentences: 1 },
  'multi-memory': { records: 5, sentences: 2 },
};

/**
 * A summary that is literally a selection of the user's own sentences.
 *
 * Every sentence is quoted and attributed to the memory it came from, so a
 * reader can verify any line. There is no paraphrase step, which is exactly why
 * it cannot invent anything.
 */
export class LocalExtractiveSummarizer implements SummarizationProvider {
  readonly descriptor = LOCAL_DESCRIPTOR(['summarization']);
  private memories = new LocalMemoryService();

  available(): boolean {
    return true;
  }

  async summarize(request: SummaryRequest): Promise<GroundedSummary> {
    if (request.signal?.aborted) throw new Error('cancelled');

    const all = await this.memories.list();
    const wanted = new Set(request.memoryIds);
    const budget = BUDGET[request.kind] ?? BUDGET.short;
    const focus = request.focus?.trim().toLowerCase() ?? '';

    let pool = all.filter((memory) => wanted.has(memory.id));
    if (focus) {
      const matching = pool.filter((memory) =>
        `${memory.title} ${memory.content ?? ''} ${memory.transcript ?? ''} ${(memory.tags ?? []).join(' ')}`
          .toLowerCase()
          .includes(focus),
      );
      if (matching.length > 0) pool = matching;
    }

    pool = pool
      .sort((a, b) => memoryDateOf(b).localeCompare(memoryDateOf(a)))
      .slice(0, budget.records);

    const citations: SummaryCitation[] = [];
    const lines: string[] = [];

    for (const memory of pool) {
      const sentences = sentencesOf(memory).slice(0, budget.sentences);
      if (sentences.length === 0) continue;
      const quote = sentences.join(' ');
      citations.push({ memoryId: memory.id, title: memory.title, excerpt: quote });
      lines.push(`“${quote}” — ${memory.title} (${formatMemoryDate(memoryDateOf(memory))})`);
    }

    if (lines.length === 0) {
      return {
        text: 'There is nothing readable in the selected records to quote, so there is no summary to give.',
        kind: request.kind,
        citations: [],
        method: 'extractive',
        createdAt: new Date().toISOString(),
      };
    }

    return {
      text: lines.join('\n'),
      kind: request.kind,
      citations,
      method: 'extractive',
      createdAt: new Date().toISOString(),
    };
  }
}

/* ------------------------------------------------------------------ */
/* a chat adapter that exists only so the interface is complete        */
/* ------------------------------------------------------------------ */

/**
 * The local engine does not *generate* prose, so it cannot honestly implement
 * chat completion. This adapter says so instead of pretending, and the
 * orchestrator uses the composer path directly.
 */
export class LocalComposerChatAdapter implements ChatCompletionProvider {
  readonly descriptor: AiProviderDescriptor = {
    id: 'local-composer',
    name: 'LMRU answer composer',
    kind: 'local',
    features: ['chat'],
    processing: 'local',
    configured: true,
    transport: 'none',
    note: 'Assembles sentences from stored fields. Not a language model; refuses free-form generation.',
  };

  available(): boolean {
    return false;
  }

  async complete(request: AiChatRequest): Promise<AiChatResult> {
    void request;
    throw new Error(
      'The local composer is not a language model and does not accept free-form prompts.',
    );
  }
}

export { sourceOf };
