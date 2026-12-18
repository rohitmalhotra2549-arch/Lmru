/**
 * Layer 7 — feedback and corrections.
 *
 * The user can mark an answer helpful or not, report the evidence that was wrong,
 * correct a fact, or remove a relationship. Two rules:
 *
 *   • feedback is stored locally and only ever about the answer it names;
 *   • a correction edits the record the user pointed at (a fact statement, a
 *     relationship's status) — never a memory's text, and never an unrelated
 *     record.
 */

import type { AnswerFeedbackEntry, AnswerFeedbackKind, PersonalFact } from '../../types';
import type { AnswerFeedbackService, PersonalFactsService, RelationshipEngine } from '../interfaces';
import { read, remove, uid, write } from '../local/storage';

const KEY = 'ask.feedback';
const LIMIT = 400;

export class LocalAnswerFeedbackService implements AnswerFeedbackService {
  private facts: PersonalFactsService;
  private relationships: RelationshipEngine;

  constructor(deps: { facts: PersonalFactsService; relationships: RelationshipEngine }) {
    this.facts = deps.facts;
    this.relationships = deps.relationships;
  }

  async record(input: {
    conversationId: string;
    messageId: string;
    kind: AnswerFeedbackKind;
    sourceId?: string;
    note?: string;
  }): Promise<AnswerFeedbackEntry> {
    const entry: AnswerFeedbackEntry = {
      id: uid('fb'),
      conversationId: input.conversationId,
      messageId: input.messageId,
      kind: input.kind,
      sourceId: input.sourceId,
      note: input.note?.trim().slice(0, 300) || undefined,
      createdAt: new Date().toISOString(),
    };
    const all = read<AnswerFeedbackEntry[]>(KEY, []);
    write(KEY, [entry, ...all].slice(0, LIMIT));
    return entry;
  }

  async list(): Promise<AnswerFeedbackEntry[]> {
    return read<AnswerFeedbackEntry[]>(KEY, []);
  }

  async forConversation(conversationId: string): Promise<AnswerFeedbackEntry[]> {
    return (await this.list()).filter((entry) => entry.conversationId === conversationId);
  }

  /** The latest verdict on one assistant message, if the user left one. */
  async verdictFor(messageId: string): Promise<AnswerFeedbackKind | null> {
    const entry = (await this.list()).find((e) => e.messageId === messageId);
    return entry?.kind ?? null;
  }

  async clear(): Promise<void> {
    remove(KEY);
  }

  /* ---------------- corrections ---------------- */

  /**
   * Correct a fact's wording. The fact becomes user-authored and confirmed —
   * which is exactly what editing it means.
   */
  async correctFact(factId: string, statement: string): Promise<PersonalFact | null> {
    const trimmed = statement.trim();
    if (trimmed.length < 3) return null;
    const updated = await this.facts.update(factId, { statement: trimmed });
    if (updated) await this.facts.confirm(factId);
    return updated;
  }

  /** Dismiss a fact the user says is wrong. */
  async dismissFact(factId: string): Promise<void> {
    await this.facts.reject(factId);
  }

  /** Remove a relationship the answer used. Stored as a rejection, so it stays gone. */
  async removeRelationship(relationshipId: string): Promise<void> {
    await this.relationships.reject(relationshipId);
  }
}
