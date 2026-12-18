/**
 * AI usage tracking (v1.2).
 *
 * Counts what actually happened, and nothing else:
 *   · local answer/summary runs are counted with their real latency;
 *   · tokens and cost are recorded only when a provider reports them — with no
 *     provider, those fields stay absent and the summary says "not known"
 *     instead of showing a plausible-looking zero.
 */

import type { AiUsageRecord, AiUsageSummary } from '../../types';
import type { AiUsageService } from '../interfaces';
import { read, remove, uid, write } from '../local/storage';

const KEY = 'ai.usage';
const LIMIT = 500;

const EMPTY_SUMMARY: AiUsageSummary = {
  requests: 0,
  successes: 0,
  errors: 0,
  timeouts: 0,
  cancelled: 0,
  fallbacks: 0,
  localRequests: 0,
  inputTokens: 0,
  outputTokens: 0,
  tokensKnown: false,
  costKnown: false,
  averageLatencyMs: 0,
};

export class LocalAiUsageService implements AiUsageService {
  async record(input: Omit<AiUsageRecord, 'id' | 'at'>): Promise<AiUsageRecord> {
    const entry: AiUsageRecord = {
      ...input,
      id: uid('usage'),
      at: new Date().toISOString(),
      latencyMs: Math.max(0, Math.round(input.latencyMs)),
    };
    const all = read<AiUsageRecord[]>(KEY, []);
    write(KEY, [entry, ...all].slice(0, LIMIT));
    return entry;
  }

  async list(): Promise<AiUsageRecord[]> {
    return read<AiUsageRecord[]>(KEY, []);
  }

  async summary(): Promise<AiUsageSummary> {
    const all = await this.list();
    if (all.length === 0) return { ...EMPTY_SUMMARY };

    const provider = all.filter((entry) => entry.engine === 'provider');
    const tokensReported = provider.some(
      (entry) => entry.inputTokens !== undefined || entry.outputTokens !== undefined,
    );
    const costs = provider
      .map((entry) => entry.estimatedCost)
      .filter((cost): cost is { amount: number; currency: string } => Boolean(cost));

    return {
      requests: all.length,
      successes: all.filter((entry) => entry.outcome === 'success').length,
      errors: all.filter((entry) => entry.outcome === 'error').length,
      timeouts: all.filter((entry) => entry.outcome === 'timeout').length,
      cancelled: all.filter((entry) => entry.outcome === 'cancelled').length,
      fallbacks: all.filter((entry) => entry.outcome === 'fallback').length,
      localRequests: all.filter((entry) => entry.engine === 'local').length,
      inputTokens: provider.reduce((sum, entry) => sum + (entry.inputTokens ?? 0), 0),
      outputTokens: provider.reduce((sum, entry) => sum + (entry.outputTokens ?? 0), 0),
      tokensKnown: tokensReported,
      costKnown: costs.length > 0,
      estimatedCost: costs.length
        ? {
            amount: costs.reduce((sum, cost) => sum + cost.amount, 0),
            currency: costs[0].currency,
          }
        : undefined,
      averageLatencyMs: Math.round(
        all.reduce((sum, entry) => sum + entry.latencyMs, 0) / all.length,
      ),
    };
  }

  async clear(): Promise<void> {
    remove(KEY);
  }
}
