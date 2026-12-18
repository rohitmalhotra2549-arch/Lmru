/**
 * Contacts bridge (v1.9).
 *
 * Android: `ContactsBridge.kt` reads the contacts provider **read-only**, in pages,
 * only after `READ_CONTACTS` was granted from a tap on the import screen.
 *
 * Browser: there is no address book to read, and this module says so with a
 * capability report rather than an empty list — an empty list would look like
 * "your phone has no contacts", which is a different and false statement.
 *
 * Nothing here logs a name, a number or an address, and nothing here can write to
 * the phone's address book: the Kotlin side has no write call and the manifest
 * requests no write permission.
 */

import { callNative, isAndroidShell } from './bridge';
import { bridgeFail, bridgeOk, type BridgeResult } from './types';

export interface ContactPhone {
  value: string;
  /** Android's TYPE_* constant; 0 when the provider did not say. */
  type: number;
  /** Free-form label the provider stored ("mobile", "work"), when present. */
  label: string;
}

export interface ContactEmail {
  value: string;
  type: number;
  label: string;
}

export interface ProviderContact {
  /** The provider's stable id. Used to avoid importing the same person twice. */
  id: string;
  name: string;
  phones: ContactPhone[];
  emails: ContactEmail[];
  /** When the address book itself last changed this row, if it reports it. */
  providerUpdatedAt: string | null;
}

export interface ContactsCapability {
  available: boolean;
  permission: 'granted' | 'denied' | 'prompt' | 'unsupported';
  canRead: boolean;
  paged: boolean;
  pageSizeMax: number;
  notes: string[];
  reason?: string;
}

export interface ContactsPage {
  contacts: ProviderContact[];
  nextCursor: number;
  hasMore: boolean;
  scanned: number;
}

export const CONTACTS_PAGE_SIZE = 100;
const CONTACTS_PAGE_MAX = 200;

const BROWSER_CAPABILITY: ContactsCapability = {
  available: false,
  permission: 'unsupported',
  canRead: false,
  paged: true,
  pageSizeMax: CONTACTS_PAGE_MAX,
  notes: [
    'A browser has no address book to read.',
    'The Android app reads contacts through the contacts provider, read-only, and only the ones you choose.',
  ],
  reason: 'Reading contacts needs the Android app, where the phone has an address book.',
};

function cleanPhone(row: unknown): ContactPhone | null {
  const value = row as Partial<ContactPhone> | null;
  if (!value || typeof value.value !== 'string' || !value.value.trim()) return null;
  return {
    value: value.value.trim(),
    type: typeof value.type === 'number' ? value.type : 0,
    label: typeof value.label === 'string' ? value.label : '',
  };
}

function cleanEmail(row: unknown): ContactEmail | null {
  const value = row as Partial<ContactEmail> | null;
  if (!value || typeof value.value !== 'string' || !value.value.trim()) return null;
  return {
    value: value.value.trim(),
    type: typeof value.type === 'number' ? value.type : 0,
    label: typeof value.label === 'string' ? value.label : '',
  };
}

function cleanContact(row: unknown): ProviderContact | null {
  const value = row as Partial<ProviderContact> | null;
  if (!value || typeof value.id !== 'string' || !value.id) return null;
  const name = typeof value.name === 'string' ? value.name.trim() : '';
  const phones = Array.isArray(value.phones)
    ? value.phones.map(cleanPhone).filter((entry): entry is ContactPhone => entry !== null)
    : [];
  const emails = Array.isArray(value.emails)
    ? value.emails.map(cleanEmail).filter((entry): entry is ContactEmail => entry !== null)
    : [];
  if (!name && phones.length === 0 && emails.length === 0) return null;
  return {
    id: value.id,
    name,
    phones,
    emails,
    providerUpdatedAt: typeof value.providerUpdatedAt === 'string' ? value.providerUpdatedAt : null,
  };
}

export const contactsBridge = {
  async capability(): Promise<BridgeResult<ContactsCapability>> {
    if (!isAndroidShell()) {
      return bridgeOk<ContactsCapability>(BROWSER_CAPABILITY, 'browser');
    }
    return callNative<ContactsCapability>('contactsCapability', undefined, (raw) => {
      const value = raw as Partial<ContactsCapability> | null;
      if (!value || typeof value.available !== 'boolean') {
        throw new Error('contactsCapability returned an unexpected shape');
      }
      const permission = value.permission;
      return {
        available: value.available,
        permission:
          permission === 'granted' || permission === 'denied' || permission === 'prompt'
            ? permission
            : 'unsupported',
        canRead: value.canRead === true,
        paged: value.paged !== false,
        pageSizeMax:
          typeof value.pageSizeMax === 'number'
            ? Math.min(CONTACTS_PAGE_MAX, Math.max(1, value.pageSizeMax))
            : CONTACTS_PAGE_MAX,
        notes: Array.isArray(value.notes) ? value.notes.filter((note) => typeof note === 'string') : [],
        reason: typeof value.reason === 'string' ? value.reason : undefined,
      };
    });
  },

  /** How many contacts the phone holds. Requires permission; changes nothing. */
  async count(): Promise<BridgeResult<{ count: number }>> {
    if (!isAndroidShell()) {
      return bridgeFail('unsupported', BROWSER_CAPABILITY.reason ?? 'Contacts need Android.', 'browser');
    }
    return callNative<{ count: number }>('contactsCount', undefined, (raw) => {
      const value = raw as { ok?: boolean; count?: number; message?: string } | null;
      if (!value?.ok) throw new Error(value?.message ?? 'The contacts provider could not be counted.');
      return { count: typeof value.count === 'number' ? value.count : 0 };
    });
  },

  /**
   * One page of contacts, ordered by provider id.
   *
   * `afterId` is the cursor from the previous page (0 for the first). The caller
   * keeps asking only while `hasMore` is true and the user wants more, so a large
   * address book is never read in one go.
   */
  async page(options: {
    afterId?: number;
    limit?: number;
    query?: string;
  } = {}): Promise<BridgeResult<ContactsPage>> {
    if (!isAndroidShell()) {
      return bridgeFail('unsupported', BROWSER_CAPABILITY.reason ?? 'Contacts need Android.', 'browser');
    }
    const limit = Math.min(CONTACTS_PAGE_MAX, Math.max(1, options.limit ?? CONTACTS_PAGE_SIZE));
    return callNative<ContactsPage>(
      'contactsPage',
      {
        afterId: String(Math.max(0, Math.floor(options.afterId ?? 0))),
        limit,
        query: options.query?.trim() || undefined,
      },
      (raw) => {
        const value = raw as {
          ok?: boolean;
          contacts?: unknown[];
          nextCursor?: number | string;
          hasMore?: boolean;
          scanned?: number;
          message?: string;
          code?: string;
        } | null;
        if (!value?.ok) throw new Error(value?.message ?? 'The contacts provider could not be read.');
        const contacts = Array.isArray(value.contacts)
          ? value.contacts.map(cleanContact).filter((entry): entry is ProviderContact => entry !== null)
          : [];
        return {
          contacts,
          nextCursor: Number(value.nextCursor ?? 0) || 0,
          hasMore: value.hasMore === true,
          scanned: typeof value.scanned === 'number' ? value.scanned : contacts.length,
        };
      },
    );
  },
};
