/**
 * Contacts repository, on the shared IndexedDB database (v3).
 *
 * Reads are synchronous from an in-memory cache, like every other repository in
 * this app, so a screen never waits on a transaction to render a name. Writes go
 * to IndexedDB in the same call, and the caller is told when a write did not land.
 *
 * Phone numbers and addresses are stored here and nowhere else: not in
 * `localStorage`, not in a log, not in an export unless the user asks for one.
 */

import {
  clearStore,
  deleteRow,
  getAllRows,
  getRow,
  indexedDbAvailable,
  indexedDbUnavailableReason,
  openDb,
  putRow,
  putRows,
} from '../documents/idb';
import { normaliseDigits } from './text';
import type { ContactLink, ContactsStats, ImportedContact } from './types';

interface SyncStateRow {
  source: string;
  lastSyncAt: string | null;
  lastError: string | null;
  detail: string | null;
}

const contacts = new Map<string, ImportedContact>();
const links = new Map<string, ContactLink>();
let strategy: 'indexeddb' | 'memory' = 'memory';
let unavailableReason: string | null = null;
let lastError: string | null = null;
let lastSyncAt: string | null = null;
let initialized = false;
let initPromise: Promise<void> | null = null;

export function contactsStrategy(): 'indexeddb' | 'memory' {
  return strategy;
}

export function contactsLastError(): string | null {
  return lastError;
}

export async function initContactsRepository(): Promise<void> {
  if (initialized) return;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    if (!indexedDbAvailable()) {
      strategy = 'memory';
      unavailableReason = indexedDbUnavailableReason();
      initialized = true;
      return;
    }
    try {
      await openDb();
      strategy = 'indexeddb';
    } catch (error) {
      strategy = 'memory';
      unavailableReason = error instanceof Error ? error.message : 'The contacts store could not be opened.';
      initialized = true;
      return;
    }
    try {
      const [contactRows, linkRows, syncRows] = await Promise.all([
        getAllRows<ImportedContact>('contacts'),
        getAllRows<ContactLink>('contactLinks'),
        getAllRows<SyncStateRow>('syncState'),
      ]);
      for (const row of contactRows) contacts.set(row.id, row);
      for (const row of linkRows) links.set(row.id, row);
      lastSyncAt = syncRows.find((row) => row.source === 'contacts')?.lastSyncAt ?? null;
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'Stored contacts could not be read.';
    }
    initialized = true;
  })();
  return initPromise;
}

export function listContacts(): ImportedContact[] {
  return [...contacts.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function getContact(id: string): ImportedContact | null {
  return contacts.get(id) ?? null;
}

export function findContactByProviderId(providerId: string): ImportedContact | null {
  for (const row of contacts.values()) if (row.providerId === providerId) return row;
  return null;
}

/**
 * Does this contact duplicate one we already hold?
 *
 * Two signatures, in order of strength:
 *   · the same provider id — the address book's own identity;
 *   · the same normalised name **and** an overlapping number or address — two
 *     entries for one person, which Android does create when a contact is stored
 *     in two accounts.
 *
 * A name alone is never enough: two different people can share a name.
 */
export function findDuplicateContact(candidate: {
  providerId: string;
  name: string;
  phones: { digits: string }[];
  emails: { value: string }[];
}): ImportedContact | null {
  const byProvider = findContactByProviderId(candidate.providerId);
  if (byProvider) return byProvider;

  const name = candidate.name.trim().toLowerCase();
  if (!name) return null;
  const phoneSet = new Set(candidate.phones.map((phone) => phone.digits).filter(Boolean));
  const emailSet = new Set(candidate.emails.map((email) => email.value.trim().toLowerCase()).filter(Boolean));

  for (const row of contacts.values()) {
    if (row.name.trim().toLowerCase() !== name) continue;
    const sharedPhone = row.phones.some((phone) => phoneSet.has(phone.digits) && phone.digits.length >= 7);
    const sharedEmail = row.emails.some((email) => emailSet.has(email.value.trim().toLowerCase()));
    if (sharedPhone || sharedEmail) return row;
  }
  return null;
}

export async function saveContact(contact: ImportedContact): Promise<{ ok: boolean; error: string | null }> {
  contacts.set(contact.id, contact);
  if (strategy !== 'indexeddb') return { ok: true, error: null };
  try {
    await putRow('contacts', contact);
    return { ok: true, error: null };
  } catch (error) {
    lastError = error instanceof Error ? error.message : 'This contact could not be saved.';
    return { ok: false, error: lastError };
  }
}

export async function saveContacts(rows: ImportedContact[]): Promise<{ ok: boolean; error: string | null }> {
  if (rows.length === 0) return { ok: true, error: null };
  for (const row of rows) contacts.set(row.id, row);
  if (strategy !== 'indexeddb') return { ok: true, error: null };
  try {
    await putRows('contacts', rows);
    return { ok: true, error: null };
  } catch (error) {
    lastError = error instanceof Error ? error.message : 'These contacts could not be saved.';
    return { ok: false, error: lastError };
  }
}

export async function deleteContactRow(id: string): Promise<boolean> {
  contacts.delete(id);
  const removedLinks = [...links.values()].filter((link) => link.contactId === id);
  for (const link of removedLinks) links.delete(link.id);
  if (strategy !== 'indexeddb') return true;
  try {
    await deleteRow('contacts', id);
    for (const link of removedLinks) await deleteRow('contactLinks', link.id);
    return true;
  } catch (error) {
    lastError = error instanceof Error ? error.message : 'That contact could not be removed.';
    return false;
  }
}

export async function clearContacts(): Promise<boolean> {
  contacts.clear();
  links.clear();
  if (strategy !== 'indexeddb') return true;
  try {
    await clearStore('contacts');
    await clearStore('contactLinks');
    return true;
  } catch (error) {
    lastError = error instanceof Error ? error.message : 'The imported contacts could not be cleared.';
    return false;
  }
}

/* ---------------- links ---------------- */

export function listLinks(status?: ContactLink['status']): ContactLink[] {
  const all = [...links.values()];
  return (status ? all.filter((link) => link.status === status) : all).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt),
  );
}

export function linksForContact(contactId: string): ContactLink[] {
  return [...links.values()].filter((link) => link.contactId === contactId);
}

export function linkKey(contactId: string, memoryId: string): string {
  return `lnk_${contactId}_${memoryId}`;
}

export async function saveLink(link: ContactLink): Promise<boolean> {
  links.set(link.id, link);
  if (strategy !== 'indexeddb') return true;
  try {
    await putRow('contactLinks', link);
    return true;
  } catch (error) {
    lastError = error instanceof Error ? error.message : 'That link could not be saved.';
    return false;
  }
}

export async function saveLinks(rows: ContactLink[]): Promise<boolean> {
  if (rows.length === 0) return true;
  for (const row of rows) links.set(row.id, row);
  if (strategy !== 'indexeddb') return true;
  try {
    await putRows('contactLinks', rows);
    return true;
  } catch (error) {
    lastError = error instanceof Error ? error.message : 'Those links could not be saved.';
    return false;
  }
}

export async function deleteLink(id: string): Promise<boolean> {
  links.delete(id);
  if (strategy !== 'indexeddb') return true;
  try {
    await deleteRow('contactLinks', id);
    return true;
  } catch (error) {
    lastError = error instanceof Error ? error.message : 'That link could not be removed.';
    return false;
  }
}

/* ---------------- sync state ---------------- */

export async function recordContactsSync(detail: string): Promise<void> {
  lastSyncAt = new Date().toISOString();
  if (strategy !== 'indexeddb') return;
  try {
    await putRow('syncState', {
      source: 'contacts',
      lastSyncAt,
      lastError: null,
      detail,
    } satisfies SyncStateRow);
  } catch (error) {
    lastError = error instanceof Error ? error.message : 'The sync time could not be saved.';
  }
}

export function contactsLastSyncAt(): string | null {
  return lastSyncAt;
}

export async function contactsStats(): Promise<ContactsStats> {
  const all = listContacts();
  return {
    strategy,
    contacts: all.length,
    excluded: all.filter((row) => row.excluded).length,
    proposedLinks: listLinks('proposed').length,
    confirmedLinks: listLinks('confirmed').length,
    lastSyncAt,
    unavailableReason,
    lastError,
  };
}

/** Normalising here keeps the repository the only place digits are derived. */
export function contactWithDigits(contact: ImportedContact): ImportedContact {
  return {
    ...contact,
    phones: contact.phones.map((phone) => ({ ...phone, digits: phone.digits || normaliseDigits(phone.value) })),
  };
}

export async function readStoredContact(id: string): Promise<ImportedContact | undefined> {
  if (strategy !== 'indexeddb') return contacts.get(id);
  return getRow<ImportedContact>('contacts', id);
}
