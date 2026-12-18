/**
 * The contacts service: import what the user picked, link it to memories with
 * evidence, and never write to the phone's address book.
 *
 * Three invariants, each enforced here rather than trusted to a screen:
 *
 *   1. **Nothing is imported automatically.** Either the caller passes the exact
 *      contacts the user ticked, or it passes `confirmAll: true` after a
 *      confirmation sheet the user accepted. A permission grant alone imports
 *      nothing.
 *   2. **The address book is read-only.** The only native calls are capability,
 *      count and page reads; the manifest has no write permission.
 *   3. **A link is only used after the user agrees.** Auto-confirmed links need a
 *      unique strong match (§`link.ts`); everything else is a proposal, and only
 *      confirmed links are ever cited in an answer.
 */

import { contactsBridge, type ProviderContact } from '../native/contacts';
import { permissionBridge } from '../native/permissions';
import type { PermissionReport } from '../native/types';
import type { Memory } from '../../types';
import type { MemoryService } from '../interfaces';
import {
  clearContacts,
  contactsLastSyncAt,
  contactsStats,
  contactsStrategy,
  deleteContactRow,
  deleteLink,
  findDuplicateContact,
  getContact,
  initContactsRepository,
  listContacts,
  listLinks,
  linksForContact,
  recordContactsSync,
  saveContact,
  saveContacts,
  saveLink,
  saveLinks,
} from './repo';
import { planLinks, pruneLinks, resolveContactFromQuestion } from './link';
import { initialsOf, normaliseDigits, normaliseName } from './text';
import type {
  ContactImportResult,
  ContactLink,
  ContactsStats,
  ImportedContact,
  LinkStatus,
} from './types';

/** A hard ceiling so a 5,000-contact address book cannot be pulled in by accident. */
export const CONTACT_IMPORT_LIMIT = 2000;

export interface ImportProgress {
  phase: 'reading' | 'saving' | 'linking' | 'done';
  read: number;
  total: number;
  message: string;
}

export type ImportProgressListener = (progress: ImportProgress) => void;

export class LocalContactsService {
  private memoryService: MemoryService | null = null;
  private listeners = new Set<() => void>();
  private progressListeners = new Set<ImportProgressListener>();

  connect(services: { memories: MemoryService }): void {
    this.memoryService = services.memories;
  }

  async init(): Promise<void> {
    await initContactsRepository();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onProgress(listener: ImportProgressListener): () => void {
    this.progressListeners.add(listener);
    return () => this.progressListeners.delete(listener);
  }

  private notify(): void {
    for (const listener of this.listeners) listener();
  }

  private emitProgress(progress: ImportProgress): void {
    for (const listener of this.progressListeners) listener(progress);
  }

  /* ---------------- capability and permission ---------------- */

  async capability() {
    await this.init();
    const result = await contactsBridge.capability();
    return result.ok
      ? { ...result.data, reason: result.data.reason ?? null }
      : {
          available: false,
          permission: 'unsupported' as const,
          canRead: false,
          paged: true,
          pageSizeMax: 200,
          notes: [result.error.message],
          reason: result.error.message,
        };
  }

  /** Asks Android for READ_CONTACTS. Only ever called from the import screen. */
  async requestPermission(): Promise<PermissionReport | null> {
    const result = await permissionBridge.request(['READ_CONTACTS']);
    if (!result.ok) return null;
    return result.data[0] ?? null;
  }

  async remoteCount(): Promise<number | null> {
    const result = await contactsBridge.count();
    return result.ok ? result.data.count : null;
  }

  /* ---------------- reading the address book ---------------- */

  /** One page for the preview list, without storing anything. */
  async preview(options: { query?: string; limit?: number } = {}): Promise<ProviderContact[]> {
    const page = await contactsBridge.page({ limit: options.limit ?? 60, query: options.query });
    return page.ok ? page.data.contacts : [];
  }

  private toImported(contact: ProviderContact, existing: ImportedContact | null): ImportedContact {
    const now = new Date().toISOString();
    const phones = contact.phones.map((phone) => ({
      value: phone.value,
      digits: normaliseDigits(phone.value),
      label: phone.label || (phone.type === 2 ? 'mobile' : phone.type === 1 ? 'home' : phone.type === 3 ? 'work' : ''),
    }));
    const emails = contact.emails.map((email) => ({
      value: email.value,
      label: email.label || (email.type === 1 ? 'home' : email.type === 2 ? 'work' : ''),
    }));
    return {
      id: existing?.id ?? `ct_${contact.id}`,
      providerId: contact.id,
      name: contact.name || existing?.name || phones[0]?.value || emails[0]?.value || 'Unnamed contact',
      phones,
      emails,
      initials: initialsOf(contact.name || phones[0]?.value || emails[0]?.value || '?'),
      source: 'android-contacts',
      providerUpdatedAt: contact.providerUpdatedAt,
      importedAt: existing?.importedAt ?? now,
      updatedAt: now,
      excluded: existing?.excluded ?? false,
      memoryIds: existing?.memoryIds ?? [],
      notes: [
        `Imported from this phone's contacts on ${new Date(now).toLocaleDateString()}.`,
        'This app cannot change or delete a contact.',
      ],
    };
  }

  /**
   * Import the exact contacts the user ticked in the preview.
   */
  async importSelected(selected: ProviderContact[]): Promise<ContactImportResult> {
    await this.init();
    return this.storeBatch(selected, 'selected');
  }

  /**
   * Import every contact, after the user confirmed the sheet that said so.
   *
   * The `confirmAll` flag is not decoration: without it this method refuses. The
   * read is paged and capped so a huge address book cannot exhaust memory, and
   * progress is reported while it runs.
   */
  async importAll(options: { confirmAll: boolean; limit?: number }): Promise<ContactImportResult> {
    await this.init();
    if (!options.confirmAll) {
      return {
        imported: 0,
        updated: 0,
        skippedDuplicates: 0,
        failed: [{ name: '—', reason: 'Importing the whole address book needs an explicit confirmation.' }],
        unusable: 0,
        total: 0,
      };
    }
    const cap = Math.min(CONTACT_IMPORT_LIMIT, options.limit ?? CONTACT_IMPORT_LIMIT);
    const collected: ProviderContact[] = [];
    let cursor = 0;
    let hasMore = true;

    while (hasMore && collected.length < cap) {
      const page = await contactsBridge.page({ afterId: cursor, limit: 100 });
      if (!page.ok) {
        return {
          imported: 0,
          updated: 0,
          skippedDuplicates: 0,
          failed: [{ name: '—', reason: page.error.message }],
          unusable: 0,
          total: collected.length,
        };
      }
      collected.push(...page.data.contacts);
      cursor = page.data.nextCursor;
      hasMore = page.data.hasMore;
      this.emitProgress({
        phase: 'reading',
        read: collected.length,
        total: cap,
        message: `Read ${collected.length} contacts…`,
      });
    }

    return this.storeBatch(collected.slice(0, cap), 'all');
  }

  private async storeBatch(
    contacts: ProviderContact[],
    mode: 'selected' | 'all',
  ): Promise<ContactImportResult> {
    let imported = 0;
    let updated = 0;
    let skippedDuplicates = 0;
    let unusable = 0;
    const failed: { name: string; reason: string }[] = [];
    const rows: ImportedContact[] = [];

    for (const contact of contacts) {
      if (!contact.name && contact.phones.length === 0 && contact.emails.length === 0) {
        unusable += 1;
        continue;
      }
      const existing = findDuplicateContact({
        providerId: contact.id,
        name: contact.name,
        phones: contact.phones.map((phone) => ({ digits: normaliseDigits(phone.value) })),
        emails: contact.emails,
      });
      const row = this.toImported(contact, existing);
      if (existing) {
        // A duplicate is updated in place, not added again; if nothing changed the
        // caller is told it was a no-op rather than a new import.
        const unchanged =
          normaliseName(existing.name) === normaliseName(row.name) &&
          existing.phones.map((phone) => phone.digits).join(',') === row.phones.map((phone) => phone.digits).join(',') &&
          existing.emails.map((email) => email.value).join(',') === row.emails.map((email) => email.value).join(',');
        if (unchanged) {
          skippedDuplicates += 1;
          continue;
        }
        updated += 1;
      } else {
        imported += 1;
      }
      rows.push(row);
    }

    this.emitProgress({ phase: 'saving', read: rows.length, total: contacts.length, message: `Saving ${rows.length} contacts…` });
    const saved = await saveContacts(rows);
    if (!saved.ok) {
      return {
        imported: 0,
        updated: 0,
        skippedDuplicates,
        failed: [{ name: '—', reason: saved.error ?? 'These contacts could not be saved.' }],
        unusable,
        total: contacts.length,
      };
    }

    this.emitProgress({ phase: 'linking', read: rows.length, total: contacts.length, message: 'Looking for memories that name these people…' });
    await this.relinkAll();

    await recordContactsSync(`${mode === 'all' ? 'All contacts' : 'Selected contacts'} · ${imported} new, ${updated} updated`);
    this.emitProgress({ phase: 'done', read: rows.length, total: contacts.length, message: 'Import finished.' });
    this.notify();
    return { imported, updated, skippedDuplicates, failed, unusable, total: contacts.length };
  }

  /* ---------------- reading what is stored ---------------- */

  list(): ImportedContact[] {
    return listContacts();
  }

  get(id: string): ImportedContact | null {
    return getContact(id);
  }

  search(query: string): ImportedContact[] {
    const needle = normaliseName(query);
    if (!needle) return listContacts();
    return listContacts().filter((contact) => {
      if (normaliseName(contact.name).includes(needle)) return true;
      if (contact.phones.some((phone) => phone.digits.includes(needle.replace(/\D/g, '')) && needle.replace(/\D/g, '').length >= 3)) return true;
      return contact.emails.some((email) => email.value.toLowerCase().includes(needle));
    });
  }

  /* ---------------- control ---------------- */

  async setExcluded(id: string, excluded: boolean): Promise<ImportedContact | null> {
    const contact = getContact(id);
    if (!contact) return null;
    const next = { ...contact, excluded, updatedAt: new Date().toISOString() };
    await saveContact(next);
    // An excluded person produces no links and no answers, immediately.
    if (excluded) {
      const links = linksForContact(id);
      for (const link of links) await deleteLink(link.id);
    } else {
      await this.relinkAll();
    }
    this.notify();
    return next;
  }

  async remove(id: string): Promise<boolean> {
    const ok = await deleteContactRow(id);
    this.notify();
    return ok;
  }

  /** Delete every imported contact and link. The phone's address book is untouched. */
  async clearAll(): Promise<boolean> {
    const ok = await clearContacts();
    this.notify();
    return ok;
  }

  /* ---------------- linking ---------------- */

  links(status?: LinkStatus): ContactLink[] {
    return listLinks(status);
  }

  linksFor(contactId: string): ContactLink[] {
    return linksForContact(contactId);
  }

  /**
   * Recompute proposals from the current memories.
   *
   * Decisions are preserved: a rejected link is not re-proposed, a confirmed one
   * stays confirmed. Links whose memory disappeared are pruned first, so a deleted
   * memory never leaves a dangling citation.
   */
  async relinkAll(): Promise<{ confirmed: number; proposed: number }> {
    if (!this.memoryService) return { confirmed: 0, proposed: 0 };
    const memories = (await this.memoryService.list()) as Memory[];
    const existing = listLinks();
    const pruned = pruneLinks(existing, memories);
    for (const link of existing) {
      if (!pruned.some((kept) => kept.id === link.id)) await deleteLink(link.id);
    }

    const additions: ContactLink[] = [];
    let confirmed = 0;
    let proposed = 0;
    const contacts = listContacts();
    for (const contact of contacts) {
      const plan = planLinks(contact, memories, listLinks());
      for (const link of [...plan.autoLinks, ...plan.proposals]) {
        if (link.status === 'confirmed') confirmed += 1;
        else proposed += 1;
        additions.push(link);
      }
    }
    if (additions.length > 0) await saveLinks(additions);

    // Confirmed links are mirrored onto the contact for fast lookup in answers.
    for (const contact of contacts) {
      const confirmedIds = listLinks('confirmed')
        .filter((link) => link.contactId === contact.id)
        .map((link) => link.targetId);
      if (confirmedIds.join(',') !== [...contact.memoryIds].sort().join(',')) {
        await saveContact({ ...contact, memoryIds: [...new Set(confirmedIds)].sort() });
      }
    }
    this.notify();
    return { confirmed, proposed };
  }

  async decideLink(linkId: string, decision: 'confirmed' | 'rejected'): Promise<boolean> {
    const link = listLinks().find((row) => row.id === linkId);
    if (!link) return false;
    const next: ContactLink = { ...link, status: decision, decidedAt: new Date().toISOString() };
    if (!(await saveLink(next))) return false;
    const contact = getContact(link.contactId);
    if (contact) {
      const confirmedIds = listLinks('confirmed')
        .filter((row) => row.contactId === contact.id)
        .map((row) => row.targetId);
      await saveContact({ ...contact, memoryIds: [...new Set(confirmedIds)].sort() });
    }
    this.notify();
    return true;
  }

  /** "What did I discuss with Rahul?" — resolved only from confirmed links. */
  async memoriesForQuestion(question: string): Promise<{
    contact: ImportedContact | null;
    ambiguous: boolean;
    candidates: ImportedContact[];
    memories: Memory[];
  }> {
    if (!this.memoryService) return { contact: null, ambiguous: false, candidates: [], memories: [] };
    const resolved = resolveContactFromQuestion(question, listContacts().filter((row) => !row.excluded));
    if (!resolved.contact) return { ...resolved, memories: [] };

    const confirmedIso = new Set(
      listLinks('confirmed')
        .filter((link) => link.contactId === resolved.contact?.id)
        .map((link) => link.targetId),
    );
    if (confirmedIso.size === 0) return { ...resolved, memories: [] };

    const all = (await this.memoryService.list()) as Memory[];
    return {
      ...resolved,
      memories: all.filter((memory) => confirmedIso.has(memory.id)),
    };
  }

  async stats(): Promise<ContactsStats> {
    await this.init();
    const stats = await contactsStats();
    return { ...stats, lastSyncAt: stats.lastSyncAt ?? contactsLastSyncAt() };
  }

  storageStrategy(): 'indexeddb' | 'memory' {
    return contactsStrategy();
  }
}
