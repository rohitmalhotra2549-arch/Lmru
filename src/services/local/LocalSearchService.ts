/**
 * Local keyword search + a deliberately simple "ask" implementation.
 *
 * The ask() method performs basic keyword matching over local memories and
 * ALWAYS returns `isDemo: true`. It is not AI retrieval — the UI labels it as
 * local demo search. Replaced by real AI memory retrieval in a later phase.
 */

import type { SearchService } from '../interfaces';
import type { AIAnswer, Memory } from '../../types';
import { LocalMemoryService } from './LocalMemoryService';
import { read, remove, write } from './storage';
import { matchesQuery } from '../../lib/memoryUtils';
import { loadRecords } from '../intelligence/store';

const RECENT_KEY = 'search.recentQuestions';
const RECENT_LIMIT = 6;
const RECENT_SEARCH_KEY = 'search.recentSearches';
const RECENT_SEARCH_LIMIT = 8;

const memoryService = new LocalMemoryService();

/**
 * Entity hits per memory, derived from the intelligence records. Returns an empty
 * map when nothing has been processed yet, so search behaves exactly as before.
 */
function entityBoosts(query: string): Map<string, number> {
  const boosts = new Map<string, number>();
  const records = loadRecords();
  for (const record of Object.values(records)) {
    let hits = 0;
    for (const entity of record.entities) {
      if (entity.type === 'topic') continue;
      const name = entity.name.toLowerCase();
      if (name.length < 3) continue;
      if (query.includes(name)) hits += 1;
    }
    if (hits > 0) boosts.set(record.memoryId, Math.min(6, hits * 2));
  }
  return boosts;
}

const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'what', 'when', 'where', 'who',
  'my', 'me', 'i', 'it', 'to', 'of', 'for', 'in', 'on', 'at', 'do', 'did', 'can',
  'could', 'please', 'tell', 'about', 'that', 'this', 'and', 'or', 'with', 'from',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

function score(memory: Memory, tokens: string[]): number {
  const haystack = `${memory.title} ${memory.content} ${memory.tags.join(' ')}`.toLowerCase();
  let s = 0;
  for (const token of tokens) {
    if (memory.title.toLowerCase().includes(token)) s += 3;
    if (memory.tags.some((t) => t.toLowerCase().includes(token))) s += 2;
    if (memory.content.toLowerCase().includes(token)) s += 1;
    if (haystack.includes(token)) s += 0.5;
  }
  return s;
}

export class LocalSearchService implements SearchService {
  /**
   * Case-insensitive partial matching over title, description, tags, category,
   * saved links and attachments — the same matcher the Memories screen uses, so
   * Ask and the library never disagree.
   */
  async searchMemories(query: string): Promise<Memory[]> {
    const q = query.trim();
    if (!q) return [];
    const all = await memoryService.list();
    // Library-style queries ("passport renewal") must match every word, while
    // natural-language questions ("what did I save about passport") are
    // reduced to their significant words and matched any-of.
    const tokens = tokenize(q);
    const phrase = q.split(/\s+/).filter(Boolean);
    const matches = all.filter((m) =>
      phrase.every((word) => matchesQuery(m, word)) || (tokens.length > 0 && tokens.some((t) => matchesQuery(m, t))),
    );
    // Rank simple exact-ish hits above fuzzy ones. Memories whose *extracted*
    // entities match the query words rank higher, so "what did Rahul send me"
    // finds the note where Rahul was detected even if the wording differs.
    // Retrieval itself is unchanged: this only reorders the same results.
    const entityBoost = entityBoosts(q.toLowerCase());
    return matches
      .map((m) => ({ m, s: score(m, tokenize(q)) + (entityBoost.get(m.id) ?? 0) }))
      .sort((a, b) => b.s - a.s)
      .map((x) => x.m);
  }

  async listRecentSearches(): Promise<string[]> {
    return read<string[]>(RECENT_SEARCH_KEY, []);
  }

  async recordSearch(term: string): Promise<void> {
    const q = term.trim();
    if (q.length < 2) return;
    const existing = read<string[]>(RECENT_SEARCH_KEY, []);
    const next = [q, ...existing.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(
      0,
      RECENT_SEARCH_LIMIT,
    );
    write(RECENT_SEARCH_KEY, next);
  }

  async clearRecentSearches(): Promise<void> {
    remove(RECENT_SEARCH_KEY);
  }

  async listRecentQuestions(): Promise<string[]> {
    return read<string[]>(RECENT_KEY, []);
  }

  async recordQuestion(question: string): Promise<void> {
    const q = question.trim();
    if (!q) return;
    const existing = read<string[]>(RECENT_KEY, []);
    const next = [q, ...existing.filter((x) => x.toLowerCase() !== q.toLowerCase())].slice(
      0,
      RECENT_LIMIT,
    );
    write(RECENT_KEY, next);
  }

  async clearRecentQuestions(): Promise<void> {
    remove(RECENT_KEY);
  }

  async askAI(question: string): Promise<AIAnswer> {
    const lower = question.toLowerCase();

    // Questions about the user's own activity are answered from what this
    // device genuinely stores (the recent-question list) — never invented.
    if (/what did i (search|ask)|my (recent )?(searches|questions)|search history/.test(lower)) {
      const recent = await this.listRecentQuestions();
      if (recent.length === 0) {
        return {
          answer:
            'There is no history on this device yet. This build only keeps a short list of the questions you ask me — searches themselves are not logged.',
          sources: [],
          isDemo: true,
        };
      }
      return {
        answer: `This device keeps a short list of your recent questions. So far you have asked me: ${recent
          .map((q) => `“${q}”`)
          .join(', ')}. Full search history is not stored in this build.`,
        sources: [],
        isDemo: true,
      };
    }

    const tokens = tokenize(question);
    const sources = await this.searchMemories(question);
    if (sources.length === 0 || tokens.length === 0) {
      return {
        answer:
          'I could not find anything matching that in your local memories. Try different keywords — for example "passport", "birthday", or "dentist".',
        sources: [],
        isDemo: true,
      };
    }
    const top = sources[0];
    const snippet = top.content.length > 180 ? `${top.content.slice(0, 180)}…` : top.content;
    return {
      answer: `Based on your memories, the closest match is “${top.title}”: ${snippet}`,
      sources: sources.slice(0, 3),
      isDemo: true,
    };
  }
}
