/**
 * Linking a phone contact to a memory — carefully.
 *
 * The question a user asks is "what did I discuss with Rahul?", and the failure
 * mode that would destroy trust is answering it with somebody else's notes. So the
 * rules here are conservative and every one of them is visible to the user:
 *
 *   · **A full name is evidence.** Two or more name tokens, all present as whole
 *     words in the memory, links strongly.
 *   · **A first name alone is not.** "Rahul" appears in thousands of sentences;
 *     a single-token match is only *medium* evidence and is never auto-confirmed.
 *   · **A number or an address is strong evidence**, because it is specific. The
 *     stored digits are compared, not a formatted string.
 *   · **A unique strong candidate is confirmed; anything else is proposed.** Two
 *     plausible people means the app asks, it does not guess.
 *   · **Excluded contacts produce no links at all.**
 *
 * Everything is recomputed from the current memories and contacts, so deleting a
 * memory removes the link with it (`pruneLinks`).
 */

import type { Memory } from '../../types';
import { containsDigits, containsWholeWords, nameTokens, normaliseName } from './text';
import type { ContactLink, ImportedContact, LinkEvidence } from './types';

export interface LinkCandidate {
  memoryId: string;
  title: string;
  evidence: LinkEvidence[];
  strength: 'strong' | 'medium';
  score: number;
}

/** Score one contact against one memory, or return null when nothing matches. */
export function scoreContactAgainstMemory(contact: ImportedContact, memory: Memory): LinkCandidate | null {
  if (contact.excluded) return null;

  const haystack = [memory.title, memory.content, memory.location, memory.documentName, ...(memory.tags ?? [])]
    .filter(Boolean)
    .join(' \n ');

  const tokens = nameTokens(contact.name);
  const normalisedName = normaliseName(contact.name);
  const evidence: LinkEvidence[] = [];
  let score = 0;

  if (tokens.length >= 2 && containsWholeWords(haystack, contact.name)) {
    evidence.push({ kind: 'name', detail: contact.name, strength: 'strong' });
    score += 60;
  } else if (tokens.length === 1 && containsWholeWords(haystack, tokens[0])) {
    // A single token is a weak signal by design: it needs corroboration to count.
    evidence.push({ kind: 'name', detail: tokens[0], strength: 'medium' });
    score += 18;
  } else if (tokens.length >= 2) {
    // Every token present but not adjacent ("Rahul … Sharma"): still a real signal,
    // just weaker than the phrase itself.
    const allPresent = tokens.every((token) => containsWholeWords(haystack, token));
    if (allPresent) {
      evidence.push({ kind: 'name', detail: tokens.join(' … '), strength: 'medium' });
      score += 34;
    } else if (tokens[0].length >= 3 && containsWholeWords(haystack, tokens[0])) {
      // Only the first name is there. That is exactly the case that must never be
      // treated as a match on its own: it is offered as a *proposal* with the first
      // name quoted, and the user decides whether it is the same Rahul.
      evidence.push({ kind: 'name', detail: tokens[0], strength: 'medium' });
      score += 18;
    }
  }

  for (const phone of contact.phones) {
    if (phone.digits.length >= 7 && containsDigits(haystack, phone.digits)) {
      evidence.push({
        kind: 'phone',
        detail: `…${phone.digits.slice(-4)}`,
        strength: 'strong',
      });
      score += 70;
      break;
    }
  }

  for (const email of contact.emails) {
    const value = email.value.trim().toLowerCase();
    if (value.length > 4 && haystack.toLowerCase().includes(value)) {
      evidence.push({ kind: 'email', detail: value, strength: 'strong' });
      score += 70;
      break;
    }
  }

  if (evidence.length === 0) return null;
  // A memory that literally names the entity in its title is the strongest form of
  // the same evidence: "Call with Rahul Sharma" beats a passing mention.
  if (normalisedName.length > 2 && normaliseName(memory.title).includes(normalisedName)) score += 15;

  const strong = evidence.some((entry) => entry.strength === 'strong');
  return {
    memoryId: memory.id,
    title: memory.title,
    evidence,
    strength: strong ? 'strong' : 'medium',
    score: Math.min(100, score),
  };
}

export interface LinkPlan {
  /** Links that are safe to treat as true without asking. */
  autoLinks: ContactLink[];
  /** Links that need the user to say yes or no. */
  proposals: ContactLink[];
}

/**
 * Build the links for one contact.
 *
 * `existing` keeps every decision the user has already made: a rejected link is
 * never re-proposed, and a confirmed one is not re-scored.
 */
export function planLinks(
  contact: ImportedContact,
  memories: Memory[],
  existing: ContactLink[],
  now = new Date().toISOString(),
): LinkPlan {
  const decided = new Map(existing.map((link) => [link.targetId, link]));
  const candidates = memories
    .map((memory) => scoreContactAgainstMemory(contact, memory))
    .filter((candidate): candidate is LinkCandidate => candidate !== null)
    .sort((a, b) => b.score - a.score);

  const autoLinks: ContactLink[] = [];
  const proposals: ContactLink[] = [];
  if (candidates.length === 0) return { autoLinks, proposals };

  const top = candidates[0];
  const runnerUp = candidates[1];
  const unambiguous =
    top.strength === 'strong' && (!runnerUp || top.score - runnerUp.score >= 20);

  for (const candidate of candidates) {
    const already = decided.get(candidate.memoryId);
    if (already) {
      // A decision is final until the user changes it in the UI.
      if (already.status === 'confirmed' && !(contact.memoryIds ?? []).includes(candidate.memoryId)) {
        autoLinks.push(already);
      }
      continue;
    }
    const confirmNow = unambiguous && candidate.memoryId === top.memoryId;
    const link: ContactLink = {
      id: `lnk_${contact.id}_${candidate.memoryId}`,
      contactId: contact.id,
      targetType: 'memory',
      targetId: candidate.memoryId,
      targetTitle: candidate.title,
      status: confirmNow ? 'confirmed' : 'proposed',
      evidence: candidate.evidence,
      reason: confirmNow
        ? `Only this memory matches ${contact.name}, and it does so by ${
            candidate.evidence.some((entry) => entry.kind === 'phone' || entry.kind === 'email')
              ? 'a number or address'
              : 'the full name'
          }.`
        : `This memory mentions ${
            candidate.evidence.map((entry) => `“${entry.detail}”`).join(', ')
          } — confirm only if it is the same person.`,
      createdAt: now,
      decidedAt: confirmNow ? now : null,
    };
    if (confirmNow) autoLinks.push(link);
    else proposals.push(link);
  }

  return { autoLinks, proposals };
}

/** Drop links whose memory no longer exists. Called after any memory deletion. */
export function pruneLinks(links: ContactLink[], memories: Memory[]): ContactLink[] {
  const alive = new Set(memories.map((memory) => memory.id));
  return links.filter((link) => alive.has(link.targetId));
}

/**
 * Which contact does a question name?
 *
 * Returns `null` when nobody is named, `{ ambiguous: true }` when more than one
 * imported contact matches (so the app can ask), and the single contact otherwise.
 * A single-token question only matches a contact when it is that contact's only
 * name token or part of a multi-token name — never by a common first name shared
 * with somebody else.
 */
export function resolveContactFromQuestion(
  question: string,
  contacts: ImportedContact[],
): { contact: ImportedContact | null; ambiguous: boolean; candidates: ImportedContact[] } {
  const text = question.trim();
  if (!text) return { contact: null, ambiguous: false, candidates: [] };
  const matches: { contact: ImportedContact; weight: number }[] = [];

  for (const contact of contacts) {
    if (contact.excluded) continue;
    const tokens = nameTokens(contact.name);
    if (tokens.length === 0) continue;
    if (containsWholeWords(text, contact.name)) {
      matches.push({ contact, weight: 100 });
      continue;
    }
    // First name only: allowed as a match, but only if exactly one imported
    // contact could be meant — the caller treats two matches as ambiguous.
    const first = tokens[0];
    if (first.length >= 3 && containsWholeWords(text, first)) {
      matches.push({ contact, weight: 40 });
    }
  }

  if (matches.length === 0) return { contact: null, ambiguous: false, candidates: [] };
  const top = Math.max(...matches.map((match) => match.weight));
  const best = matches.filter((match) => match.weight === top).map((match) => match.contact);
  if (best.length > 1) return { contact: null, ambiguous: true, candidates: best };
  return { contact: best[0], ambiguous: false, candidates: best };
}
