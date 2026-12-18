/**
 * Alias suggestions (v2.1).
 *
 * "Rahul", "Rahul Sharma" and "Rahul bhai" are one person. The rule this file
 * follows is the one in the brief: **propose, never merge**.
 *
 * A suggestion is only made when there is *evidence* of the same identity:
 *
 *   · one name is a full-token superset of the other ("Rahul" ⊂ "Rahul Sharma");
 *   · or they share a full name and differ only by an honorific ("Rahul bhai",
 *     "Rahul ji", "Rahul sir");
 *   · or they share a full name and differ only by an initial ("R Sharma").
 *
 * Similar spelling is never enough on its own — "Rahul" and "Rahil" score high on
 * a string metric and are different people. Nothing here compares edit distance.
 *
 * Every suggestion carries the records that made it (so the user can check), a
 * confidence, and the reason in words. The user confirms through the existing
 * `entityExtraction.merge()`, which records the decision.
 */

import type { Entity } from '../../types';

const HONORIFICS = new Set([
  'bhai',
  'bhaiya',
  'ji',
  'sir',
  'madam',
  'ji',
  'bro',
  'didi',
  'aunty',
  'uncle',
  'saab',
  'sahab',
  'mr',
  'mrs',
  'ms',
  'dr',
  'shri',
  'smt',
]);

export interface AliasSuggestion {
  /** The entity that should absorb the other. */
  intoId: string;
  fromId: string;
  intoLabel: string;
  fromLabel: string;
  /** 0–1. Only ≥ 0.6 is offered. */
  confidence: number;
  /** Why the link is plausible, in words the user can judge. */
  reason: string;
  /** Records that mention both names — the evidence for the suggestion. */
  sharedMemoryIds: string[];
}

function tokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/[.,]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .filter((token) => !HONORIFICS.has(token));
}

function initialToken(token: string): boolean {
  return token.length === 1 || /^[a-z]\.?$/.test(token);
}

/**
 * Compare two entities of the same type. Returns null unless there is concrete
 * evidence, so a caller can render "no suggestions" honestly.
 */
export function compareNames(a: Entity, b: Entity): Omit<AliasSuggestion, 'sharedMemoryIds'> | null {
  if (a.id === b.id) return null;
  if (a.type !== b.type) return null;
  if (a.type !== 'person' && a.type !== 'organisation' && a.type !== 'project') return null;

  const at = tokens(a.name);
  const bt = tokens(b.name);
  if (at.length === 0 || bt.length === 0) return null;

  // Already aliases of each other: nothing to suggest.
  if (a.aliases.some((alias) => alias.toLowerCase() === b.name.toLowerCase())) return null;
  if (b.aliases.some((alias) => alias.toLowerCase() === a.name.toLowerCase())) return null;

  const shared = at.filter((token) => bt.includes(token));
  if (shared.length === 0) return null;

  // Superset: "Rahul" and "Rahul Sharma" — every token of the shorter is in the
  // longer, and the longer adds a real word (not just an honorific).
  const [shorter, longer] = at.length <= bt.length ? [at, bt] : [bt, at];
  const extra = longer.filter((token) => !shorter.includes(token));
  const superset = shorter.every((token) => longer.includes(token)) && extra.length > 0;
  const honorificOnly = extra.length === 0 || extra.every((token) => initialToken(token));

  if (superset) {
    return {
      intoId: a.name.length >= b.name.length ? a.id : b.id,
      fromId: a.name.length >= b.name.length ? b.id : a.id,
      intoLabel: a.name.length >= b.name.length ? a.name : b.name,
      fromLabel: a.name.length >= b.name.length ? b.name : a.name,
      confidence: honorificOnly ? 0.7 : 0.65,
      reason: honorificOnly
        ? `“${a.name.length >= b.name.length ? b.name : a.name}” is “${a.name.length >= b.name.length ? a.name : b.name}” with a title or initial, and shares ${shared.join(', ')}.`
        : `Every word of “${shorter.join(' ')}” appears in “${longer.join(' ')}”, so these may be the same ${a.type}.`,
    };
  }

  // Same surname/first name plus an initial: "R Sharma" vs "Rahul Sharma".
  const initialsOverlap = at.some((token) => initialToken(token)) || bt.some((token) => initialToken(token));
  if (initialsOverlap && shared.length >= 1) {
    const into = at.length > bt.length ? a : b;
    const from = at.length > bt.length ? b : a;
    return {
      intoId: into.id,
      fromId: from.id,
      intoLabel: into.name,
      fromLabel: from.name,
      confidence: 0.6,
      reason: `“${from.name}” may be a shortened form of “${into.name}” — they share ${shared.join(', ')}.`,
    };
  }

  return null;
}

/**
 * All suggestions for a set of entities.
 *
 * `memoryIdsFor` lets the caller supply the records behind each entity so the
 * suggestion can quote its evidence; without it, the suggestion still works but
 * reports no shared records.
 */
export function aliasSuggestions(
  entities: Entity[],
  memoryIdsFor: (entity: Entity) => string[] = (entity) => entity.memoryIds,
): AliasSuggestion[] {
  const out: AliasSuggestion[] = [];
  const usable = entities.filter((entity) => entity.memoryIds.length > 0);

  for (let i = 0; i < usable.length; i += 1) {
    for (let j = i + 1; j < usable.length; j += 1) {
      const base = compareNames(usable[i], usable[j]);
      if (!base) continue;
      if (base.confidence < 0.6) continue;
      const aIds = new Set(memoryIdsFor(usable[i]));
      const shared = memoryIdsFor(usable[j]).filter((id) => aIds.has(id));
      out.push({ ...base, sharedMemoryIds: shared.slice(0, 8) });
    }
  }

  return out.sort((a, b) => b.confidence - a.confidence || b.sharedMemoryIds.length - a.sharedMemoryIds.length);
}
