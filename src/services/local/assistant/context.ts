/**
 * Layer 3 — conversation context.
 *
 * Follow-up questions ("When is it due?") are resolved against the record set
 * the previous answer cited. If there is no previous result, nothing is
 * invented: the assistant simply searches the whole library instead.
 */

import type { ChatMessage } from '../../../types';

export interface ConversationContext {
  /** Memory ids cited by the most recent answer. */
  priorMemoryIds: string[];
  /** The question that produced them. */
  priorQuestion: string;
  /** Human-readable label of the last subject, for the UI hint. */
  priorSubject?: string;
  hasPriorResult: boolean;
}

export function buildContext(history: ChatMessage[]): ConversationContext {
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i];
    if (message.role !== 'assistant' || !message.sources?.length) continue;
    const memorySources = message.sources.filter((s) => s.kind === 'memory');
    const question = [...history.slice(0, i)].reverse().find((m) => m.role === 'user');
    return {
      priorMemoryIds: memorySources.map((s) => s.id),
      priorQuestion: question?.text ?? '',
      priorSubject: memorySources[0]?.title,
      hasPriorResult: memorySources.length > 0,
    };
  }
  return { priorMemoryIds: [], priorQuestion: '', hasPriorResult: false };
}
