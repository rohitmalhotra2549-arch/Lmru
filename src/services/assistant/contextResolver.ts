/**
 * Layer 2 — context resolution.
 *
 * Turns the words of a question into a concrete subject: a project, a person, a
 * place, a category… or nothing at all. Two rules keep it honest:
 *
 *   • an explicit name in the question always wins, matched against the real
 *     entity table (longest name first, aliases included);
 *   • a pronoun is resolved **only** from the previous answer in this
 *     conversation. If the previous answer named two equally plausible things,
 *     the assistant asks which one instead of picking.
 */

import type {
  ClarificationOption,
  ContextResolution,
  Entity,
  EntityType,
  ResolvedSubject,
  UnderstoodQuestion,
} from '../../types';
import type { ConversationState } from './conversationContext';
import { CATEGORIES, categoryMeta } from '../../lib/categories';

const SUBJECT_TYPES: EntityType[] = ['project', 'product', 'person', 'organisation', 'place', 'event'];

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Every name and alias of an entity, longest first, for unambiguous matching. */
function namesOf(entity: Entity): string[] {
  return [entity.name, ...entity.aliases].filter(Boolean);
}

/**
 * Find entities whose name appears literally in the question.
 *
 * Only entities attached to at least one memory are candidates — an entity with
 * no memories cannot support an answer.
 */
export function matchEntitiesInQuestion(question: string, entities: Entity[]): Entity[] {
  const q = ` ${question.toLowerCase().replace(/[^a-z0-9\s'-]/g, ' ').replace(/\s+/g, ' ')} `;
  const hits: { entity: Entity; length: number }[] = [];

  for (const entity of entities) {
    if (!SUBJECT_TYPES.includes(entity.type)) continue;
    if (entity.memoryIds.length === 0) continue;
    for (const name of namesOf(entity)) {
      const needle = name.toLowerCase();
      if (needle.length < 3) continue;
      if (!q.includes(` ${needle} `) && !q.includes(` ${needle}'`)) continue;
      // Ignore the generic library names that appear in ordinary sentences.
      if (['note', 'notes', 'memory'].includes(needle)) continue;
      hits.push({ entity, length: needle.length });
      break;
    }
  }

  // Longest name wins: "Rahul Sharma" beats "Rahul" for the same span.
  return hits
    .sort((a, b) => b.length - a.length)
    .map((h) => h.entity)
    .filter((entity, index, all) => {
      const first = all.findIndex((e) => e.id === entity.id);
      return first === index;
    });
}

/**
 * First-name matches.
 *
 * "What did I save about Rahul?" carries a real name, but not the full one. If
 * exactly one entity starts with that name it can be resolved; if two people
 * share it, the assistant has to ask which one — guessing would attribute one
 * person's memories to another.
 */
function partialNameMatches(question: string, entities: Entity[]): Entity[] {
  const skip = new Set([
    'what', 'when', 'where', 'who', 'whom', 'whose', 'why', 'how', 'show', 'list', 'find',
    'tell', 'give', 'the', 'this', 'that', 'these', 'those', 'my', 'all', 'everything', 'is',
    'are', 'was', 'were', 'did', 'do', 'does', 'can', 'and', 'or', 'about', 'with', 'for',
    'saved', 'save', 'google', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
    'saturday', 'sunday', 'january', 'february', 'march', 'april', 'may', 'june', 'july',
    'august', 'september', 'october', 'november', 'december', 'i',
  ]);

  const words = question
    .replace(/[^A-Za-z0-9\s'-]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length >= 3 && /^[A-Z]/.test(word) && !skip.has(word.toLowerCase()));

  if (words.length === 0) return [];

  const hits: Entity[] = [];
  for (const entity of entities) {
    if (!SUBJECT_TYPES.includes(entity.type)) continue;
    if (entity.memoryIds.length === 0) continue;
    const first = entity.name.split(/\s+/)[0].toLowerCase();
    if (first.length < 3) continue;
    if (!words.some((word) => word.toLowerCase() === first)) continue;
    hits.push(entity);
  }
  // "Rahul" and "Rahul Menon" are the same lead-in; offering both as choices
  // would ask the user to pick between a record and its own fuller name.
  return hits.filter(
    (entity) =>
      !hits.some(
        (other) =>
          other.id !== entity.id &&
          other.name.toLowerCase() !== entity.name.toLowerCase() &&
          other.name.toLowerCase().startsWith(`${entity.name.toLowerCase()} `),
      ),
  );
}

/** A capitalised word the user typed that is not in the entity table yet. */
function looseProperNoun(question: string): string | null {
  const words = question.replace(/[^A-Za-z0-9\s'-]/g, ' ').split(/\s+/);
  const skip = new Set([
    'i', 'what', 'when', 'where', 'who', 'why', 'how', 'show', 'list', 'find', 'tell',
    'the', 'this', 'that', 'my', 'all', 'everything', 'is', 'are', 'did', 'do', 'does',
    'and', 'or', 'about', 'with', 'saved', 'google',
  ]);
  for (const word of words) {
    if (word.length < 3) continue;
    if (!/^[A-Z]/.test(word)) continue;
    if (skip.has(word.toLowerCase())) continue;
    return word;
  }
  return null;
}

/**
 * A category word ("warranty", "bill", "flight") is only the *subject* when the
 * question is asking for a shelf. In "when does my warranty expire" the word is
 * a search term, and treating it as a category would bury the exact record under
 * every other purchase.
 */
function categorySubject(understanding: UnderstoodQuestion): ResolvedSubject | null {
  if (understanding.kind !== 'category' && understanding.kind !== 'list') return null;
  const id = understanding.categoryHints[0];
  if (!id) return null;
  if (!CATEGORIES.some((c) => c.id === id)) return null;
  return { type: 'category', id, label: categoryMeta(id as never).label, source: 'question' };
}

export function resolveContext(input: {
  understanding: UnderstoodQuestion;
  entities: Entity[];
  state: ConversationState;
  /** Text of a memory, so a person candidate can be checked against the record. */
  memoryText?: (memoryId: string) => string;
}): ContextResolution {
  const { understanding, entities, state, memoryText } = input;

  /* ---------- 1. an explicit name in the question ---------- */
  const matched = matchEntitiesInQuestion(understanding.question, entities);

  if (matched.length > 1) {
    const sameType = matched.filter((e) => e.type === matched[0].type);
    // Two different people named in one question is ambiguous *only* when the
    // user meant one of them; a comparison question keeps both.
    const comparison = /\b(and|vs|versus|both|compare)\b/i.test(understanding.question);
    if (sameType.length > 1 && !comparison) {
      return {
        subject: null,
        reference: null,
        ambiguous: true,
        options: sameType.slice(0, 4).map((entity) => ({
          id: entity.id,
          label: entity.name,
          detail: `${entity.type} · ${entity.memoryIds.length} memories`,
          kind: 'entity' as const,
        })),
        usedContext: false,
      };
    }
  }

  if (matched.length > 0) {
    const best = matched[0];
    return {
      subject: {
        type: 'entity',
        id: best.id,
        label: best.name,
        entityType: best.type,
        source: 'question',
      },
      reference: null,
      ambiguous: false,
      options: [],
      usedContext: false,
    };
  }

  /* ---------- 1b. a first name shared by more than one record ---------- */
  const partial = partialNameMatches(understanding.question, entities);
  if (partial.length > 1) {
    const options: ClarificationOption[] = partial.slice(0, 4).map((entity) => ({
      id: entity.id,
      label: entity.name,
      detail: `${entity.type} · ${entity.memoryIds.length} memories`,
      kind: 'entity' as const,
    }));
    return {
      subject: null,
      reference: partial[0].name.split(/\s+/)[0],
      ambiguous: true,
      options,
      usedContext: false,
    };
  }
  if (partial.length === 1) {
    const entity = partial[0];
    return {
      subject: {
        type: 'entity',
        id: entity.id,
        label: entity.name,
        entityType: entity.type,
        source: 'question',
      },
      reference: null,
      ambiguous: false,
      options: [],
      usedContext: false,
    };
  }

  /* ---------- 2. a back-reference ---------- */
  if (understanding.reference) {
    const wanted = understanding.reference.wants;

    /**
     * The pool a pronoun may point at.
     *
     * For "that person" / "this project" the pool is every entity the previous
     * answer's records actually mention — with the names looked up, because a
     * person the record names is a real candidate. For a neutral "it" only the
     * previous *subject* counts: widening that would let any named thing in an
     * old answer hijack the next question.
     */
    const named: { id: string; label: string; type: string }[] = [];
    const add = (candidate: { id: string; label: string; type: string }) => {
      if (!candidate.label) return;
      if (named.some((n) => n.id === candidate.id)) return;
      named.push(candidate);
    };

    for (const entity of state.priorEntities) add(entity);

    if (wanted !== 'any') {
      for (const id of state.priorEntityIds) {
        const entity = entities.find((e) => e.id === id);
        if (!entity) continue;
        // A person is only a candidate when a record puts a name in a person
        // slot ("with Rahul Menon"); the extractor also creates a few
        // person-shaped rows that are not names, and those must never be
        // offered as a choice.
        if (entity.type === 'person' && memoryText) {
          const text = state.priorMemoryIds.map(memoryText).join('\n');
          const cue = new RegExp(
            `\\b(?:with|met|call|called|told|asked|spoke to|talked to|emailed|messaged|sent)\\b[ \\t]+${escapeRegex(entity.name)}`,
            'i',
          );
          if (!cue.test(text)) continue;
        }
        add({ id: entity.id, label: entity.name, type: entity.type });
      }
    }

    const sameType = named.filter((e) =>
      wanted === 'person'
        ? e.type === 'person'
        : wanted === 'project'
          ? e.type === 'project' || e.type === 'product'
          : e.type !== 'topic',
    );

    if (sameType.length > 1) {
      const options: ClarificationOption[] = sameType.slice(0, 4).map((e) => {
        const entity = entities.find((candidate) => candidate.id === e.id);
        const count = entity?.memoryIds.length ?? 0;
        return {
          id: e.id,
          label: e.label,
          detail: count ? `${e.type} · ${count} memor${count === 1 ? 'y' : 'ies'}` : e.type,
          kind: 'entity' as const,
        };
      });
      return {
        subject: null,
        reference: understanding.reference.term,
        ambiguous: true,
        options,
        usedContext: true,
      };
    }

    if (sameType.length === 1) {
      const entity = entities.find((e) => e.id === sameType[0].id);
      if (entity) {
        return {
          subject: {
            type: 'entity',
            id: entity.id,
            label: entity.name,
            entityType: entity.type,
            source: 'context',
          },
          reference: understanding.reference.term,
          ambiguous: false,
          options: [],
          usedContext: true,
        };
      }
    }

    // The previous answer was about specific records rather than a named thing.
    if (state.priorSubject) {
      return {
        subject: state.priorSubject,
        reference: understanding.reference.term,
        ambiguous: false,
        options: [],
        usedContext: true,
      };
    }

    // Nothing to resolve against: say so instead of guessing.
    return {
      subject: null,
      reference: understanding.reference.term,
      ambiguous: false,
      options: [],
      usedContext: false,
    };
  }

  /* ---------- 3. a category the question implied ---------- */
  const category = categorySubject(understanding);
  if (category) {
    return { subject: category, reference: null, ambiguous: false, options: [], usedContext: false };
  }

  /* ---------- 4. a name the entity table does not know yet ---------- */
  const loose = looseProperNoun(understanding.question);
  if (loose) {
    return {
      subject: { type: 'text', label: loose, source: 'question' },
      reference: null,
      ambiguous: false,
      options: [],
      usedContext: false,
    };
  }

  return { subject: null, reference: null, ambiguous: false, options: [], usedContext: false };
}

/** The literal words to search for, given a subject. */
export function subjectQuery(subject: ResolvedSubject | null, fallbackTokens: string[]): string {
  if (subject) {
    if (subject.type === 'entity') return subject.label;
    if (subject.type === 'text') return subject.label;
    if (subject.type === 'memory') return subject.label;
    return '';
  }
  return fallbackTokens.join(' ');
}

export { escapeRegex };
