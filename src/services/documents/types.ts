/**
 * Document types — v1.6.
 *
 * Kept beside the service rather than in `src/types` so the document pipeline can
 * evolve without touching the shared type barrel that the rest of the app
 * imports. Every field the UI renders is here, so a screen never has to reach
 * into extraction internals.
 */

import type { FileKind, Support } from './detect';
import type { TextBlock } from './understand';

/** The fourteen document types the rules can recognise. Editable by the user. */
export type DocumentCategory =
  | 'electricity-bill'
  | 'bank-statement'
  | 'shopping-receipt'
  | 'invoice'
  | 'warranty'
  | 'id-document'
  | 'travel-ticket'
  | 'hotel-booking'
  | 'medical'
  | 'contract'
  | 'education'
  | 'work'
  | 'personal-note'
  | 'other';

export const DOCUMENT_CATEGORIES: { id: DocumentCategory; label: string }[] = [
  { id: 'electricity-bill', label: 'Electricity bill' },
  { id: 'bank-statement', label: 'Bank statement' },
  { id: 'shopping-receipt', label: 'Shopping receipt' },
  { id: 'invoice', label: 'Invoice' },
  { id: 'warranty', label: 'Warranty' },
  { id: 'id-document', label: 'ID document' },
  { id: 'travel-ticket', label: 'Travel ticket' },
  { id: 'hotel-booking', label: 'Hotel booking' },
  { id: 'medical', label: 'Medical' },
  { id: 'contract', label: 'Contract' },
  { id: 'education', label: 'Educational' },
  { id: 'work', label: 'Work' },
  { id: 'personal-note', label: 'Personal note' },
  { id: 'other', label: 'Other' },
];

/** What a field is, in the order the review screen lists them. */
export type FieldType =
  | 'amount'
  | 'invoice-number'
  | 'order-id'
  | 'booking-ref'
  | 'warranty-expiry'
  | 'date'
  | 'phone'
  | 'email'
  | 'address'
  | 'person'
  | 'organisation'
  | 'location'
  | 'instruction'
  | 'task';

export interface FieldEvidence {
  /** The exact characters matched — always verbatim from the document. */
  text: string;
  /** Offsets into `DocumentRecord.text`. */
  start: number;
  end: number;
  /** 1-based page for PDFs. */
  page: number | null;
  /** Index into `DocumentRecord.blocks`. */
  blockIndex: number | null;
}

export interface DocumentField {
  id: string;
  type: FieldType;
  /** As written in the document. */
  value: string;
  /** Normalised form for search and comparison (ISO date, digits-only phone…). */
  normalised: string;
  /** 0–100. Rules that matched a labelled line score higher than bare patterns. */
  confidence: number;
  evidence: FieldEvidence;
  /** True once the user corrected it. */
  edited: boolean;
}

/** One page's text, with where it came from. */
export interface PageText {
  page: number;
  text: string;
  /** The PDF's own text layer, or on-device text recognition (OCR). */
  source: 'text' | 'ocr';
  /** Recogniser confidence when the engine reported one, else null. */
  confidence: number | null;
}

export type DocumentStatus =
  | 'queued'
  | 'processing'
  | 'done'
  | 'partial'
  | 'unsupported'
  | 'failed'
  | 'cancelled';

export interface DocumentRecord {
  /** `doc_` + a prefix of the content hash, so the same bytes are one document. */
  id: string;
  /** Content hash of the original bytes. */
  hash: string;
  hashStrength: 'sha256' | 'fnv1a64';
  /** `sourceId|name|size` — the same identity the import layer already uses. */
  fileExternalId: string;
  fileName: string;
  sizeBytes: number;
  mime: string;
  kind: FileKind;
  support: Support;
  label: string;
  /** Human summary of what was read: "3 pages", "2m 14s", "—". */
  summary: string;
  status: DocumentStatus;
  /** Extracted text. Empty string when nothing was read — never filler. */
  text: string;
  textAvailable: boolean;
  blocks: TextBlock[];
  fields: DocumentField[];
  category: DocumentCategory;
  categoryOrigin: 'rule' | 'user';
  title: string;
  titleOrigin: 'auto' | 'user';
  /** Why text is unavailable, or why the status is partial. */
  reason?: string;
  notes: string[];
  pageCount: number | null;
  /** True when a PDF drew images but no text, or an image is awaiting OCR. */
  needsTextRecognition: boolean;
  durationSeconds: number | null;
  imageWidth: number | null;
  imageHeight: number | null;
  /** Data URI thumbnail (video only). Never a fabricated image. */
  thumbnail: string | null;
  /** Multi-line preview of the extracted text, for the review screen. */
  preview: string;
  /** User excluded this file from Ask AI / search. */
  excluded: boolean;
  /** True once the user approved saving it as a memory. */
  reviewed: boolean;
  memoryId: string | null;
  createdAt: string;
  extractedAt: string | null;
  /** Extraction time in ms — measured, not estimated. */
  durationMs: number | null;
  /** Times extraction was attempted; a retry increments it. */
  attempts: number;

  /* ---- v1.7 ---- */

  /** Page-by-page text, so an answer can cite page 3 of a 120-page PDF. */
  pages?: PageText[];
  /** Where this row's heavy payload lives. */
  storage?: 'indexeddb' | 'localstorage';
  /** True when IndexedDB holds extracted text for this row. */
  hasContent?: boolean;
  /** What on-device text recognition produced, if it ran. */
  ocr?: {
    used: boolean;
    /** 1-based page numbers that were recognised. */
    pages: number[];
    /** Mean confidence over recognised blocks, when the engine reports one. */
    confidence: number | null;
    engine: string | null;
    /** Why recognition did not run, when it was needed and unavailable. */
    reason?: string;
  };
  /** How the file reached the app: the web file chooser or the Android SAF picker. */
  origin?: 'file-input' | 'saf';
  /** SAF URI, kept so the file can be re-read (never written to a log). */
  uri?: string;
  /** True when IndexedDB holds a copy of the original bytes. */
  keepsOriginal?: boolean;
}

export interface DocumentError {
  at: string;
  documentId: string;
  /** What went wrong. Never includes document content. */
  message: string;
  code: 'read-failed' | 'extract-failed' | 'save-failed' | 'cancelled' | 'unsupported';
}

export interface QueueState {
  running: boolean;
  paused: boolean;
  cancelled: boolean;
  total: number;
  completed: number;
  failed: number;
  currentName: string | null;
}
