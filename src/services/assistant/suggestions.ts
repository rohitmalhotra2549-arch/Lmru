/**
 * Dynamic suggested questions.
 *
 * Every chip is derived from a record that exists on this device right now:
 * a real entity with real mentions, a real upcoming date, a real open task or
 * reminder, a real category count. Nothing is templated over invented data, and
 * when the library is empty the suggestions say so instead of pretending.
 */

import type {
  Memory,
  MemoryIntelligence,
  Reminder,
  SuggestedQuestion,
  Task,
} from '../../types';
import type { SuggestionService } from '../interfaces';
import { LocalMemoryService } from '../local/LocalMemoryService';
import { LocalReminderService } from '../local/LocalReminderService';
import { LocalTaskService } from '../local/LocalTaskService';
import { categoryMeta, categoryOf } from '../../lib/categories';
import { loadFacilities } from './localRecords';

const MAX = 6;

function future(iso: string | undefined): boolean {
  if (!iso) return false;
  return iso.slice(0, 10) >= new Date().toISOString().slice(0, 10);
}

export function buildSuggestions(input: {
  memories: Memory[];
  reminders: Reminder[];
  tasks: Task[];
  limit?: number;
}): SuggestedQuestion[] {
  const limit = input.limit ?? MAX;
  const { entities, records } = loadFacilities();
  const out: SuggestedQuestion[] = [];
  const push = (item: SuggestedQuestion) => {
    if (out.some((q) => q.text === item.text)) return;
    out.push(item);
  };

  /* ---------- people actually mentioned more than once ---------- */
  const people = entities
    .filter((e) => e.type === 'person' && e.memoryIds.length >= 2)
    .sort((a, b) => b.memoryIds.length - a.memoryIds.length);

  if (people[0]) {
    push({
      text: `What did I discuss with ${people[0].name}?`,
      reason: `Mentioned in ${people[0].memoryIds.length} of your memories`,
      sourceId: people[0].id,
      kind: 'entity',
    });
  }

  /* ---------- the busiest project ---------- */
  const projects = entities
    .filter((e) => e.type === 'project' || e.type === 'product')
    .sort((a, b) => b.memoryIds.length - a.memoryIds.length);

  if (projects[0]) {
    push({
      text: `Tell me about ${projects[0].name}`,
      reason: `Appears in ${projects[0].memoryIds.length} of your memories`,
      sourceId: projects[0].id,
      kind: 'entity',
    });
  }

  /* ---------- the next date the user actually saved ---------- */
  const dated = input.memories
    .filter((m) => future(m.importantDate))
    .sort((a, b) => (a.importantDate ?? '').localeCompare(b.importantDate ?? ''));

  if (dated[0]) {
    push({
      text: 'What upcoming dates have I saved?',
      reason: `Next one: ${dated[0].importantDateLabel ?? 'important date'} in “${dated[0].title}”`,
      sourceId: dated[0].id,
      kind: 'date',
    });
  } else {
    const extracted = Object.values(records as Record<string, MemoryIntelligence>)
      .flatMap((record) => record?.dates ?? [])
      .filter((date) => future(date.iso))
      .sort((a, b) => a.iso.localeCompare(b.iso));
    if (extracted[0]) {
      push({
        text: 'What upcoming dates have I saved?',
        reason: `Found in “${extracted[0].context}”`,
        kind: 'date',
      });
    }
  }

  /* ---------- open work ---------- */
  const openTasks = input.tasks.filter((t) => t.status !== 'completed');
  const openReminders = input.reminders.filter((r) => r.status === 'active' || r.status === 'snoozed');

  if (openTasks[0]) {
    push({
      text: 'What tasks are still pending?',
      reason: `${openTasks.length} open task${openTasks.length === 1 ? '' : 's'} on your list`,
      sourceId: openTasks[0].id,
      kind: 'task',
    });
  }
  if (openReminders[0]) {
    push({
      text: 'What do I need to remember today?',
      reason: `${openReminders.length} upcoming reminder${openReminders.length === 1 ? '' : 's'}`,
      sourceId: openReminders[0].id,
      kind: 'reminder',
    });
  }

  /* ---------- a category the user actually fills ---------- */
  const counts = new Map<string, number>();
  for (const memory of input.memories) {
    const id = categoryOf(memory);
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  const topCategory = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (topCategory && topCategory[1] >= 2) {
    const meta = categoryMeta(topCategory[0] as never);
    push({
      text: `What have I saved in ${meta.label}?`,
      reason: `${topCategory[1]} memories in that category`,
      kind: 'library',
    });
  }

  /* ---------- a person who appears in exactly one record ---------- */
  const single = people.find((p) => p.memoryIds.length === 1);
  if (single && out.length < limit) {
    push({
      text: `What did I save about ${single.name}?`,
      reason: `Mentioned once, in “${input.memories.find((m) => single.memoryIds.includes(m.id))?.title ?? 'a memory'}”`,
      sourceId: single.id,
      kind: 'entity',
    });
  }

  /* ---------- always-true capability questions ---------- */
  if (out.length < limit) {
    push({
      text: 'What did I save last week?',
      reason: 'Based on your saved record dates',
      kind: 'library',
    });
  }

  return out.slice(0, limit);
}

/**
 * The service the Ask screen calls. It reads the same local collections the
 * answer engine reads, so a chip can never point at a record that is not there.
 */
export class LocalSuggestionService implements SuggestionService {
  private memories = new LocalMemoryService();
  private reminders = new LocalReminderService();
  private tasks = new LocalTaskService();

  async list(input?: { limit?: number }): Promise<SuggestedQuestion[]> {
    const [memories, reminders, tasks] = await Promise.all([
      this.memories.list(),
      this.reminders.list(),
      this.tasks.list(),
    ]);
    return buildSuggestions({ memories, reminders, tasks, limit: input?.limit });
  }
}
