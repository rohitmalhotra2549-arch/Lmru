/**
 * The local assistant: a deterministic pipeline, not an LLM.
 *
 *   understand(question)  →  retrieve(memories)  →  generateAnswer()
 *        ↑                                              ↓
 *   context(history)  ←──────────────────────────  citations()
 *
 * Every stage lives in its own module under `./assistant`, so a real model or
 * retrieval backend can replace any single layer later without touching the UI.
 * No API keys, no network calls, no fabricated personal facts.
 */

import type { AssistantService } from '../interfaces';
import type { AssistantReply, ChatMessage } from '../../types';
import { LocalMemoryService } from './LocalMemoryService';
import { LocalReminderService } from './LocalReminderService';
import { understand } from './assistant/understand';
import { retrieve, retrievePendingReminders } from './assistant/retrieve';
import { generateAnswer } from './assistant/answer';
import { memoryToSource, reminderToSource } from './assistant/citations';
import { buildContext } from './assistant/context';

export class LocalAssistantService implements AssistantService {
  private memories = new LocalMemoryService();
  private reminders = new LocalReminderService();

  async ask({
    question,
    history = [],
  }: {
    question: string;
    history?: ChatMessage[];
  }): Promise<AssistantReply> {
    const [memories, reminders] = await Promise.all([
      this.memories.list(),
      this.reminders.list(),
    ]);

    const context = buildContext(history);
    const understanding = understand(question, memories);

    const matches = retrieve(understanding, memories, context.priorMemoryIds);
    const reminderMatches =
      understanding.intent === 'pending_tasks' ? retrievePendingReminders(reminders) : [];

    const { answer, sources, status, intent } = generateAnswer(
      {
        understanding,
        matches,
        reminderMatches,
        librarySize: memories.length,
        followUp: understanding.isFollowUp && context.hasPriorResult,
      },
      memoryToSource,
      ({ reminder, reason }) => reminderToSource(reminder, reason),
    );

    return {
      answer,
      sources,
      intent,
      status,
      followUp: understanding.isFollowUp && context.hasPriorResult,
      contextIds: matches.map((m) => m.memory.id),
      isLocal: true,
    };
  }
}
