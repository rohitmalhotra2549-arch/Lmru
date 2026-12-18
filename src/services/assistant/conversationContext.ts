/**
 * Layer 3 — conversation context.
 *
 * The only thing the assistant is allowed to remember between turns is what the
 * *previous answer in this conversation* actually cited. A pronoun is resolved
 * from that, never from older unrelated chats, and never from a guess.
 */

import type {
  ChatMessage,
  ClarificationOption,
  ConversationState,
  QuestionKind,
} from '../../types';

export type { ConversationState };

const EMPTY: ConversationState = {
  priorSubject: null,
  priorEntities: [],
  priorMemoryIds: [],
  priorEntityIds: [],
  priorQuestion: '',
  priorKind: null,
  hasPriorAnswer: false,
};

/**
 * Build the context the next question may use.
 *
 * Walks back from the newest message to the newest *answer* — a question that
 * was never answered contributes nothing.
 */
export function buildConversationState(history: ChatMessage[]): ConversationState {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const message = history[i];
    if (message.role !== 'assistant') continue;
    if (message.status !== 'answered' && message.status !== 'partial') continue;

    const question = [...history.slice(0, i)].reverse().find((m) => m.role === 'user');
    const evidence = message.evidence;
    const memorySources = (message.sources ?? []).filter((s) => s.kind === 'memory');

    const priorMemoryIds = evidence
      ? evidence.memories.map((m) => m.memoryId)
      : memorySources.map((s) => s.id);

    if (priorMemoryIds.length === 0 && !evidence?.subject) {
      // An answer that cited nothing cannot be pointed back at.
      continue;
    }

    const priorEntityIds: string[] = [];
    for (const memory of evidence?.memories ?? []) {
      for (const id of memory.entityIds) {
        if (!priorEntityIds.includes(id)) priorEntityIds.push(id);
      }
    }

    const priorEntities: ConversationState['priorEntities'] = [];
    if (evidence?.subject && evidence.subject.type === 'entity') {
      priorEntities.push({
        id: evidence.subject.id,
        label: evidence.subject.label,
        type: evidence.subject.entityType,
      });
    }
    for (const memory of evidence?.memories ?? []) {
      for (const id of memory.entityIds) {
        if (!priorEntities.some((e) => e.id === id)) {
          priorEntities.push({ id, label: '', type: '' });
        }
      }
    }

    return {
      priorSubject: evidence?.subject ?? null,
      priorEntities,
      priorMemoryIds,
      priorEntityIds,
      priorQuestion: question?.text ?? '',
      priorKind: (message.intent as QuestionKind | undefined) ?? null,
      hasPriorAnswer: priorMemoryIds.length > 0 || Boolean(evidence?.subject),
    };
  }
  return { ...EMPTY };
}

/**
 * When a pronoun could point at more than one thing from the previous answer,
 * the assistant asks instead of choosing.
 */
export function disambiguationOptions(
  state: ConversationState,
  wants: 'project' | 'person' | 'memory' | 'any',
): ClarificationOption[] {
  if (!state.hasPriorAnswer) return [];

  const named = state.priorEntities.filter((e) => e.label);
  const wantType =
    wants === 'person' ? 'person' : wants === 'project' ? ['project', 'product'] : null;

  const candidates = wantType
    ? named.filter((e) => (Array.isArray(wantType) ? wantType.includes(e.type) : e.type === wantType))
    : named.filter((e) => e.type !== 'topic');

  const options: ClarificationOption[] = candidates.slice(0, 4).map((e) => ({
    id: e.id,
    label: e.label,
    detail: e.type,
    kind: 'entity',
  }));

  // No typed entity (e.g. two plain memories): offer the cited records instead.
  if (options.length === 0 && wants === 'any') {
    for (const source of state.priorMemoryIds.slice(0, 4)) {
      options.push({ id: source, label: source, detail: 'memory', kind: 'memory' });
    }
  }
  return options;
}

/** A one-line hint for the UI: what this conversation is currently about. */
export function describeState(state: ConversationState): string {
  if (!state.hasPriorAnswer) return '';
  if (state.priorSubject && 'label' in state.priorSubject) {
    return `Following “${state.priorSubject.label}” from your last answer.`;
  }
  if (state.priorMemoryIds.length === 1 && state.priorQuestion) {
    return `Following your last answer about “${state.priorQuestion}”.`;
  }
  return '';
}
