/**
 * Contacts, as LMRU keeps them.
 *
 * The phone's address book is the source; this is a *copy of what the user chose*,
 * and every field says where it came from. Nothing here can write back to the
 * phone, and nothing here exists for a contact the user did not import.
 */

export interface ContactNumber {
  /** As the address book stores it — formatting is not "cleaned up". */
  value: string;
  /** Digits only, used for matching and never shown. */
  digits: string;
  label: string;
}

export interface ContactAddress {
  value: string;
  label: string;
}

export interface ImportedContact {
  /** `ct_<providerId>` — stable while the address book keeps the same row. */
  id: string;
  /** The provider's own id, kept so a re-sync can match the same person. */
  providerId: string;
  name: string;
  phones: ContactNumber[];
  emails: ContactAddress[];
  /** Two initials for the avatar; derived, never typed by the user. */
  initials: string;
  source: 'android-contacts';
  /** What the address book reported the last time this row changed. */
  providerUpdatedAt: string | null;
  importedAt: string;
  updatedAt: string;
  /** Excluded contacts stay imported but are never linked, cited or asked about. */
  excluded: boolean;
  /** Memories the user confirmed belong to this person. */
  memoryIds: string[];
  /** Provenance line shown in the UI. */
  notes: string[];
}

export type LinkStatus = 'proposed' | 'confirmed' | 'rejected';

export type LinkEvidenceKind = 'name' | 'alias' | 'phone' | 'email';

export interface LinkEvidence {
  kind: LinkEvidenceKind;
  /** What matched, quoted — a name, the last four digits, the address. */
  detail: string;
  strength: 'strong' | 'medium';
}

/**
 * A proposed or confirmed connection between a contact and something LMRU holds.
 *
 * Only `confirmed` links are used to answer a question. A proposal is shown to the
 * user with the evidence that produced it, because "Rahul" in a note and "Rahul
 * Sharma" in the address book are not necessarily the same person.
 */
export interface ContactLink {
  id: string;
  contactId: string;
  targetType: 'memory';
  targetId: string;
  targetTitle: string;
  status: LinkStatus;
  evidence: LinkEvidence[];
  /** Why this link was proposed, in one sentence the user can judge. */
  reason: string;
  createdAt: string;
  decidedAt: string | null;
}

export interface ContactsStats {
  strategy: 'indexeddb' | 'memory';
  contacts: number;
  excluded: number;
  proposedLinks: number;
  confirmedLinks: number;
  lastSyncAt: string | null;
  unavailableReason: string | null;
  lastError: string | null;
}

export interface ContactImportResult {
  imported: number;
  updated: number;
  skippedDuplicates: number;
  failed: { name: string; reason: string }[];
  /** Contacts that arrived with neither a number nor an address. */
  unusable: number;
  total: number;
}
