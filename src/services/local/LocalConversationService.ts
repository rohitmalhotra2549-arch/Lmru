/**
 * Conversations are stored separately from personal memories: clearing a chat
 * never touches the library, and deleting a memory never rewrites history —
 * citations hold the title they were answered with, so old answers stay honest
 * about what they referred to at the time.
 */

import type { ConversationService } from '../interfaces';
import type { Conversation, ChatMessage } from '../../types';
import { nowISO, read, remove, uid, write } from './storage';

const KEY = 'conversations';
const ACTIVE_KEY = 'ask.activeConversation';
const TITLE_MAX = 46;

export class LocalConversationService implements ConversationService {
  async list(): Promise<Conversation[]> {
    return read<Conversation[]>(KEY, []).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async get(id: string): Promise<Conversation | null> {
    return read<Conversation[]>(KEY, []).find((c) => c.id === id) ?? null;
  }

  async create(firstQuestion?: string): Promise<Conversation> {
    const ts = nowISO();
    const conversation: Conversation = {
      id: uid('conv'),
      title: firstQuestion ? titleFrom(firstQuestion) : 'New conversation',
      createdAt: ts,
      updatedAt: ts,
      messages: [],
    };
    write(KEY, [conversation, ...read<Conversation[]>(KEY, [])]);
    write(ACTIVE_KEY, conversation.id);
    return conversation;
  }

  async append(id: string, message: ChatMessage): Promise<Conversation> {
    const all = read<Conversation[]>(KEY, []);
    const idx = all.findIndex((c) => c.id === id);
    if (idx === -1) throw new Error('Conversation not found.');
    const updated: Conversation = {
      ...all[idx],
      messages: [...all[idx].messages, message],
      updatedAt: nowISO(),
      // The first user message names the conversation.
      title:
        all[idx].messages.every((m) => m.role === 'assistant') && message.role === 'user'
          ? titleFrom(message.text)
          : all[idx].title,
    };
    all[idx] = updated;
    write(KEY, all);
    return updated;
  }

  async rename(id: string, title: string): Promise<Conversation> {
    const all = read<Conversation[]>(KEY, []);
    const idx = all.findIndex((c) => c.id === id);
    if (idx === -1) throw new Error('Conversation not found.');
    const clean = title.trim() || 'Untitled conversation';
    all[idx] = { ...all[idx], title: clean.slice(0, TITLE_MAX), updatedAt: nowISO() };
    write(KEY, all);
    return all[idx];
  }

  async remove(id: string): Promise<void> {
    write(KEY, read<Conversation[]>(KEY, []).filter((c) => c.id !== id));
    if (read<string | null>(ACTIVE_KEY, null) === id) remove(ACTIVE_KEY);
  }

  async clear(id: string): Promise<Conversation> {
    const all = read<Conversation[]>(KEY, []);
    const idx = all.findIndex((c) => c.id === id);
    if (idx === -1) throw new Error('Conversation not found.');
    all[idx] = {
      ...all[idx],
      messages: [],
      title: 'New conversation',
      updatedAt: nowISO(),
    };
    write(KEY, all);
    return all[idx];
  }

  async activeId(): Promise<string | null> {
    return read<string | null>(ACTIVE_KEY, null);
  }

  async setActive(id: string | null): Promise<void> {
    if (id) write(ACTIVE_KEY, id);
    else remove(ACTIVE_KEY);
  }
}

function titleFrom(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= TITLE_MAX) return clean;
  return `${clean.slice(0, TITLE_MAX - 1).trimEnd()}…`;
}
