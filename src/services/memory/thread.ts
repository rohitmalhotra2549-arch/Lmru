/**
 * Conversation thread memory (v2.1).
 *
 * v1.x could resolve a pronoun only against the *immediately preceding* answer.
 * That is one turn of memory. A conversation like
 *
 *   "Tell me about my last meeting."
 *   "Who attended it?"
 *   "What did I need to do afterwards?"
 *   "Did I complete them?"
 *
 * needs four, and the fourth has to know that "them" means the tasks attached to
 * the meeting two turns back.
 *
 * So a thread keeps:
 *   · `active`  — the subject the conversation is currently about;
 *   · `stack`   — subjects it was about before, so "back to the project" works;
 *   · `turns`   — a bounded log of what was asked and what it cited.
 *
 * Three rules keep it from becoming a source of invented history:
 *   1. a thread only ever contains subjects that a real answer cited;
 *   2. switching subject is detected, not assumed — a new named subject pushes
 *      the old one down the stack instead of overwriting it;
 *   3. it is bounded, and it is exported here so the vault lock can clear every
 *      thread from memory at once.
 */

import { read, write } from '../local/storage';

export interface ThreadSubject {
  /** Entity id, memory id, or undefined when only a label was resolved. */
  id?: string;
  label: string;
  type: 'project' | 'person' | 'event' | 'memory' | 'document' | 'unknown';
  /** Records the answer cited about this subject. */
  memoryIds: string[];
  /** Turn index at which this became active, so the UI can say "two turns ago". */
  turn: number;
}

export interface ThreadTurn {
  question: string;
  kind: string | null;
  subjectLabel: string | null;
  cited: string[];
  at: string;
}

export interface Thread {
  id: string;
  active: ThreadSubject | null;
  stack: ThreadSubject[];
  turns: ThreadTurn[];
  updatedAt: string;
}

const KEY = 'memory.threads';
const MAX_THREADS = 8;
const MAX_TURNS = 10;
const MAX_STACK = 4;

type Store = Record<string, Thread>;

/** Live threads. Cleared on lock; the sealed copy on disk is untouched. */
let cache: Store | null = null;

function load(): Store {
  if (cache) return cache;
  cache = read<Store>(KEY, {});
  return cache;
}

function persist(store: Store): void {
  cache = store;
  write(KEY, store);
}

export function getThread(conversationId: string): Thread {
  const store = load();
  return (
    store[conversationId] ?? {
      id: conversationId,
      active: null,
      stack: [],
      turns: [],
      updatedAt: new Date().toISOString(),
    }
  );
}

/**
 * Record one answered turn.
 *
 * `subject` is what the answer was actually about — passed only when the answer
 * cited something, so a "I couldn't find that" turn never becomes the thing a
 * pronoun points at.
 */
export function recordTurn(
  conversationId: string,
  turn: { question: string; kind: string | null; subject: ThreadSubject | null; cited: string[] },
): Thread {
  const store = load();
  const thread = getThread(conversationId);
  const nextTurn = thread.turns.length;

  let active = thread.active;
  let stack = [...thread.stack];

  if (turn.subject && turn.subject.label) {
    const sameAsActive =
      active &&
      ((turn.subject.id && active.id === turn.subject.id) ||
        active.label.toLowerCase() === turn.subject.label.toLowerCase());

    if (sameAsActive && active) {
      // Same subject: refresh its citations without disturbing the stack.
      active = { ...active, memoryIds: [...new Set([...active.memoryIds, ...turn.cited])].slice(0, 24) };
    } else {
      if (active) {
        stack = [{ ...active }, ...stack].slice(0, MAX_STACK);
      }
      active = {
        ...turn.subject,
        memoryIds: [...new Set(turn.cited)].slice(0, 24),
        turn: nextTurn,
      };
    }
  } else if (active && turn.cited.length > 0) {
    // No new subject named, but the answer cited records: the conversation is
    // still about the same thing, with more evidence.
    active = { ...active, memoryIds: [...new Set([...active.memoryIds, ...turn.cited])].slice(0, 24) };
  }

  const updated: Thread = {
    id: conversationId,
    active,
    stack,
    turns: [
      ...thread.turns,
      {
        question: turn.question,
        kind: turn.kind,
        subjectLabel: turn.subject?.label ?? null,
        cited: turn.cited,
        at: new Date().toISOString(),
      },
    ].slice(-MAX_TURNS),
    updatedAt: new Date().toISOString(),
  };

  const entries = Object.entries({ ...store, [conversationId]: updated }).sort(
    (a, b) => b[1].updatedAt.localeCompare(a[1].updatedAt),
  );
  persist(Object.fromEntries(entries.slice(0, MAX_THREADS)));
  return updated;
}

/**
 * What a pronoun should resolve to.
 *
 * `wants` lets a question ask for a different kind of thing than the active
 * subject — "who attended it?" wants the meeting (active), while "what about the
 * person?" may want the stack.
 */
export function resolveReference(
  thread: Thread,
  wants: 'any' | 'project' | 'person' | 'event' | 'memory',
): ThreadSubject | null {
  if (!thread.active) return thread.stack[0] ?? null;
  if (wants === 'any') return thread.active;
  const matches = (subject: ThreadSubject | null) =>
    Boolean(subject && (subject.type === wants || (wants === 'event' && subject.type === 'memory')));
  if (matches(thread.active)) return thread.active;
  return thread.stack.find(matches) ?? thread.active;
}

/** "Back to the previous subject" — the newest entry on the stack. */
export function previousSubject(thread: Thread, current: ThreadSubject | null): ThreadSubject | null {
  if (!current) return thread.stack[0] ?? null;
  const index = thread.stack.findIndex(
    (subject) => subject.id === current.id && subject.label === current.label,
  );
  if (index >= 0) return thread.stack[index];
  return thread.stack[0] ?? null;
}

/** Called when the vault locks: decrypted conversation context must not survive. */
export function clearThreads(): void {
  cache = {};
}

export function dropThread(conversationId: string): void {
  const store = { ...load() };
  delete store[conversationId];
  persist(store);
}

/** A one-line description for the "what this conversation is about" hint. */
export function describeThread(thread: Thread): string {
  if (!thread.active) return '';
  const turns = thread.turns.length;
  return turns <= 1
    ? `About ${thread.active.label}.`
    : `About ${thread.active.label} · ${turns} turns${thread.stack.length > 0 ? ` · earlier: ${thread.stack.map((subject) => subject.label).slice(0, 2).join(', ')}` : ''}`;
}
