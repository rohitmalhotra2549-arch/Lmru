/**
 * Provider plumbing (v1.2).
 *
 * Everything a remote provider would need to be safe is here — and none of it
 * can send anything today, because no adapter that talks to the network exists.
 *
 *   · a hard timeout per request (AbortController);
 *   · a bounded retry policy with backoff, for transport-shaped failures only;
 *   · cancellation that propagates to the adapter;
 *   · plain-language error types the UI can show;
 *   · an explicit "unavailable" adapter for every feature, so a missing provider
 *     is a state, never a crash and never a silent switch to somewhere else.
 *
 * There is deliberately no `fetch`, no URL, no key handling in this file.
 */

import type {
  AiChatRequest,
  AiChatResult,
  AiEmbeddingRequest,
  AiEmbeddingResult,
  AiProviderDescriptor,
  GroundedSummary,
  SummaryRequest,
} from '../../types';
import type {
  AIProvider,
  ChatCompletionProvider,
  EmbeddingProvider,
  EntityUnderstandingProvider,
  IntentClassificationProvider,
  SummarizationProvider,
} from '../interfaces';

/* ------------------------------------------------------------------ */
/* errors                                                              */
/* ------------------------------------------------------------------ */

export type AiProviderErrorKind =
  | 'unavailable'
  | 'timeout'
  | 'cancelled'
  | 'transport'
  | 'rejected'
  | 'invalid-response';

export class AiProviderError extends Error {
  kind: AiProviderErrorKind;
  /** Message safe to show a user — no stack, no payload. */
  userMessage: string;
  retryable: boolean;

  constructor(kind: AiProviderErrorKind, userMessage: string, retryable = false) {
    super(userMessage);
    this.name = 'AiProviderError';
    this.kind = kind;
    this.userMessage = userMessage;
    this.retryable = retryable;
  }
}

export function unavailableError(what: string): AiProviderError {
  return new AiProviderError(
    'unavailable',
    `${what} needs an AI provider and none is configured. Nothing was sent anywhere.`,
    false,
  );
}

/* ------------------------------------------------------------------ */
/* host: timeout · retry · cancellation                                */
/* ------------------------------------------------------------------ */

export interface ProviderRunOptions {
  /** Hard ceiling for one attempt. */
  timeoutMs: number;
  /** Total attempts, including the first. 1 = no retry. */
  maxAttempts: number;
  /** Base backoff, doubled per attempt. */
  backoffMs: number;
  /** Caller cancellation. */
  signal?: AbortSignal;
}

export const DEFAULT_RUN_OPTIONS: ProviderRunOptions = {
  timeoutMs: 8_000,
  maxAttempts: 2,
  backoffMs: 250,
};

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AiProviderError('cancelled', 'The request was cancelled.'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AiProviderError('cancelled', 'The request was cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Run one adapter call under a timeout, with retries for retryable failures.
 *
 * A cancelled caller is never retried, and an unavailable provider is never
 * retried — retrying something that does not exist would only hide the state.
 */
export async function runWithPolicy<T>(
  label: string,
  run: (signal: AbortSignal) => Promise<T>,
  options: Partial<ProviderRunOptions> = {},
): Promise<T> {
  const { timeoutMs, maxAttempts, backoffMs, signal } = { ...DEFAULT_RUN_OPTIONS, ...options };

  let lastError: AiProviderError | null = null;

  for (let attempt = 1; attempt <= Math.max(1, maxAttempts); attempt += 1) {
    if (signal?.aborted) throw new AiProviderError('cancelled', 'The request was cancelled.');

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const result = await run(controller.signal);
      return result;
    } catch (error) {
      const wrapped =
        error instanceof AiProviderError
          ? error
          : new AiProviderError('transport', `${label} failed and returned no usable answer.`, true);

      // A timeout is only a timeout if *we* aborted it.
      const normalised =
        controller.signal.aborted && !signal?.aborted && wrapped.kind !== 'unavailable'
          ? new AiProviderError(
              'timeout',
              `${label} took longer than ${Math.round(timeoutMs / 1000)}s and was stopped.`,
              true,
            )
          : wrapped;

      if (signal?.aborted) {
        throw new AiProviderError('cancelled', 'The request was cancelled.');
      }

      lastError = normalised;
      const canRetry = normalised.retryable && attempt < Math.max(1, maxAttempts);
      if (!canRetry) break;
      await sleep(backoffMs * attempt, signal);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  throw lastError ?? new AiProviderError('transport', `${label} failed.`, true);
}

/* ------------------------------------------------------------------ */
/* unconfigured adapters                                               */
/* ------------------------------------------------------------------ */

const NONE_DESCRIPTOR: AiProviderDescriptor = {
  id: 'none',
  name: 'No AI provider',
  kind: 'none',
  features: [],
  processing: 'local',
  configured: false,
  transport: 'none',
  note: 'No provider is configured. There is no code path in this build that could send your data anywhere.',
};

export class UnconfiguredChatProvider implements ChatCompletionProvider {
  readonly descriptor = { ...NONE_DESCRIPTOR, features: ['chat' as const] };
  available(): boolean {
    return false;
  }
  async complete(request: AiChatRequest): Promise<AiChatResult> {
    void request;
    throw unavailableError('Answer generation by a language model');
  }
}

export class UnconfiguredEmbeddingProvider implements EmbeddingProvider {
  readonly descriptor = { ...NONE_DESCRIPTOR, features: ['embeddings' as const] };
  readonly model = 'none';
  readonly modelVersion = 'none';
  readonly dimensions = 0;
  available(): boolean {
    return false;
  }
  async embed(request: AiEmbeddingRequest): Promise<AiEmbeddingResult> {
    void request;
    throw unavailableError('Semantic search');
  }
}

export class UnconfiguredSummarizationProvider implements SummarizationProvider {
  readonly descriptor = { ...NONE_DESCRIPTOR, features: ['summarization' as const] };
  available(): boolean {
    return false;
  }
  async summarize(request: SummaryRequest): Promise<GroundedSummary> {
    void request;
    throw unavailableError('Model-written summaries');
  }
}

export class UnconfiguredEntityProvider implements EntityUnderstandingProvider {
  readonly descriptor = { ...NONE_DESCRIPTOR, features: ['entity' as const] };
  available(): boolean {
    return false;
  }
  async extract(): Promise<{
    entities: { type: string; name: string; phrase: string; confidence: number }[];
    model: string;
  }> {
    throw unavailableError('Advanced entity extraction');
  }
}

export class UnconfiguredIntentProvider implements IntentClassificationProvider {
  readonly descriptor = { ...NONE_DESCRIPTOR, features: ['intent' as const] };
  available(): boolean {
    return false;
  }
  async classify(): Promise<{ intent: string; confidence: number; method: 'rule-based' | 'model' }> {
    throw unavailableError('Model-based intent classification');
  }
}

/** Type guard used by the registry when a caller registers an adapter. */
export function isProvider(value: unknown): value is AIProvider {
  return Boolean(
    value &&
      typeof value === 'object' &&
      'descriptor' in value &&
      'available' in value &&
      typeof (value as AIProvider).available === 'function',
  );
}
