/**
 * The document service — v1.6, extended in v1.7.
 *
 * The single object the screens talk to. It owns the queue, the review step and
 * the one place a document becomes a memory.
 *
 * The rule that shapes every method here: **extraction is not approval.** A file
 * is read, classified and measured, and then it waits. `approve()` is the only
 * path that writes a memory, and it is only called by the review screen after
 * the user has seen the original, the extracted text and the suggested fields.
 *
 * v1.7 adds three things without changing that rule:
 *   · files can arrive through the Android SAF picker, with their real bytes read
 *     by `documentBytesBridge` (chunked) instead of a browser file input;
 *   · records and text live in IndexedDB (`repo.ts`), with a verified migration
 *     from the v1.6 localStorage rows;
 *   · on-device text recognition fills the gap for pictures and scanned pages.
 */

import { documentCapabilities, type DocumentCapabilities } from './capabilities';
import { categoryLabelFor } from './classify';
import { DocumentQueue, formatBytes, type QueueListener } from './queue';
import { finishRecord, safePreview } from './process';
import {
  clearAllDocuments,
  clearErrors,
  clearExtractedText,
  loadContent,
  loadDocuments,
  loadDocument,
  loadErrors,
  loadSettings,
  migration,
  ready,
  removeDocument,
  retryMigrate,
  saveSettings,
  setExcluded,
  type DocumentContent,
  type DocumentSettings,
  type MigrationState,
} from './store';
import {
  loadOriginal,
  loadThumbnail,
  repositoryReady,
  saveRecord,
  stats,
  type RepositoryStats,
} from './repo';
import type { DocumentCategory, DocumentError, DocumentField, DocumentRecord, QueueState } from './types';
import { hashBytes } from './hash';
import { understandFile, type DocumentSource } from './understand';
import { documentAccessBridge } from '../native/documents';
import { documentBytesBridge } from '../native/documentBytes';
import { isAndroidShell } from '../native/bridge';
import type { CreateMemoryInput, Memory, MemoryType } from '../../types';
import type { MemoryService, ReminderService } from '../interfaces';

export interface ApprovalOptions {
  title: string;
  category: DocumentCategory;
  /** Fields the user actually accepted (edited or confirmed). */
  fields: DocumentField[];
  /** Create a memory at all. When false the document is kept as a file only. */
  createMemory: boolean;
  /** Reminder the user ticked, if any. Never created without being ticked. */
  reminder?: { title: string; dueAt: string } | null;
  /** Important date the user chose (e.g. warranty expiry). */
  importantDate?: { iso: string; label: string } | null;
  tags?: string[];
  /** Text the user corrected in the review screen (OCR is not gospel). */
  editedText?: string;
}

export interface ApprovalResult {
  record: DocumentRecord;
  memory: Memory | null;
  /** True when an identical memory already existed and nothing new was made. */
  duplicate: boolean;
}

export interface AddFilesResult {
  queued: number;
  skipped: number;
  reasons: string[];
  /** Files that could not even be read (permission revoked, provider error). */
  failed: { name: string; reason: string }[];
}

export interface PickerImportResult extends AddFilesResult {
  /** True when the Android SAF picker was used (the browser uses a file input). */
  viaPicker: boolean;
}

export class LocalDocumentService {
  private queue: DocumentQueue;
  private memoryService: MemoryService | null = null;
  private reminderService: ReminderService | null = null;

  constructor(deps: { memories?: MemoryService; reminders?: ReminderService } = {}) {
    this.memoryService = deps.memories ?? null;
    this.reminderService = deps.reminders ?? null;
    this.queue = new DocumentQueue();
  }

  /** Wired after the registry is built, to avoid a circular import. */
  connect(services: { memories: MemoryService; reminders: ReminderService }): void {
    this.memoryService = services.memories;
    this.reminderService = services.reminders;
  }

  /**
   * Load the repository and run the IndexedDB migration once.
   * Screens await this before their first read; every other method tolerates it
   * having already finished.
   */
  init(): Promise<MigrationState> {
    return repositoryReady() ? Promise.resolve(migration()) : ready();
  }

  list(): DocumentRecord[] {
    return loadDocuments();
  }

  get(id: string): DocumentRecord | null {
    return loadDocument(id);
  }

  capabilities(): Promise<DocumentCapabilities> {
    return documentCapabilities();
  }

  settings(): DocumentSettings {
    return loadSettings();
  }

  saveSettings(patch: Partial<DocumentSettings>): DocumentSettings {
    return saveSettings(patch);
  }

  /* ---------------- intake ---------------- */

  /** Files from the browser's file input (or a native chooser that yields Files). */
  addFiles(files: File[], sourceId = 'documents'): Promise<AddFilesResult> {
    return this.addSources(files.map((file) => this.fileSource(file)), sourceId);
  }

  async addSources(sources: DocumentSource[], sourceId = 'documents'): Promise<AddFilesResult> {
    // The library must be loaded before duplicates can be recognised.
    await ready().catch(() => undefined);
    const items = sources.map((source) => ({
      source,
      fileExternalId: `${sourceId}|${source.name}|${source.size}`,
      sourceId,
    }));
    const existing = loadDocuments();
    let skipped = 0;
    const reasons: string[] = [];

    const fresh = items.filter((item) => {
      const twin = existing.find((record) => record.fileExternalId === item.fileExternalId);
      if (twin) {
        skipped += 1;
        reasons.push(`${item.source.name} was already imported.`);
        return false;
      }
      return true;
    });

    if (fresh.length === 0) return { queued: 0, skipped, reasons, failed: [] };
    this.queue.enqueue(fresh);
    return { queued: fresh.length, skipped, reasons, failed: [] };
  }

  /**
   * Ask Android's SAF picker for files and read their real bytes.
   *
   * The browser cannot open a picker without a user gesture, so there this
   * returns `viaPicker: false` and the screen keeps using its file input.
   */
  async importViaPicker(options: { mimeTypes?: string[] } = {}): Promise<PickerImportResult> {
    if (!isAndroidShell()) {
      return { queued: 0, skipped: 0, reasons: [], failed: [], viaPicker: false };
    }

    const picked = await documentAccessBridge.pick({
      mimeTypes: options.mimeTypes ?? ['*/*'],
      multiple: true,
      readText: false,
    });
    if (!picked.ok) {
      const message =
        picked.error.code === 'cancelled' ? 'No files were chosen.' : picked.error.message;
      return { queued: 0, skipped: 0, reasons: [message], failed: [], viaPicker: true };
    }

    const sources: DocumentSource[] = [];
    const failed: { name: string; reason: string }[] = [];

    for (const document of picked.data) {
      const read = await documentBytesBridge.read(document.uri);
      if (!read.ok) {
        failed.push({ name: document.displayName, reason: read.error.message });
        continue;
      }
      const bytes = read.data.bytes;
      sources.push({
        name: read.data.displayName || document.displayName,
        size: bytes.length,
        type: read.data.mimeType || document.mimeType,
        origin: 'saf',
        uri: document.uri,
        arrayBuffer: () => Promise.resolve(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer),
      });
    }

    const added = await this.addSources(sources);
    return { ...added, failed, viaPicker: true };
  }

  /**
   * A browser `File` already *is* the source: name, size, type and real bytes.
   * Passing it through (rather than wrapping it) keeps it decodable by the image
   * and audio inspectors, which need a Blob and not a lookalike object.
   */
  private fileSource(file: File): DocumentSource {
    return file;
  }

  /* ---------------- queue control ---------------- */

  onQueue(listener: QueueListener): () => void {
    return this.queue.subscribe(listener);
  }

  queueState(): QueueState {
    return this.queue.state();
  }

  pause(): void {
    this.queue.pause();
    saveSettings({ paused: true });
  }

  resume(): void {
    this.queue.resume();
    saveSettings({ paused: false });
  }

  cancel(): void {
    this.queue.cancel();
  }

  /* ---------------- records ---------------- */

  /**
   * Re-run extraction for one document.
   *
   * The bytes come from wherever they still exist: a copy kept in IndexedDB, the
   * SAF URI the picker granted, or — if neither survives — the user is told the
   * file has to be chosen again. Nothing is guessed.
   */
  async retryRecord(id: string): Promise<{ ok: boolean; record?: DocumentRecord; reason?: string }> {
    const existing = this.get(id);
    if (!existing) return { ok: false, reason: 'This document is no longer in the library.' };

    let source: DocumentSource | null = null;

    const stored = await loadOriginal(id);
    if (stored) {
      source = {
        name: existing.fileName,
        size: stored.size,
        type: existing.mime,
        origin: existing.origin ?? 'file-input',
        uri: existing.uri,
        arrayBuffer: () => stored.arrayBuffer(),
      };
    } else if (existing.uri && isAndroidShell()) {
      const read = await documentBytesBridge.read(existing.uri);
      if (read.ok) {
        const bytes = read.data.bytes;
        source = {
          name: read.data.displayName || existing.fileName,
          size: bytes.length,
          type: read.data.mimeType || existing.mime,
          origin: 'saf',
          uri: existing.uri,
          arrayBuffer: () =>
            Promise.resolve(
              bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
            ),
        };
      } else {
        return {
          ok: false,
          reason: `The file could not be read again: ${read.error.message}`,
        };
      }
    }

    if (!source) {
      return {
        ok: false,
        reason:
          'The original file is not stored in the app (that is the default), so a retry needs the file choosing again. Import it once more to reprocess it.',
      };
    }

    const extraction = await understandFile(source);
    const base = { ...existing, attempts: existing.attempts + 1 };
    const record = finishRecord(base, extraction, source);
    await saveRecord(record);
    return { ok: record.status !== 'failed', record };
  }

  /** Delete the document record and (optionally) the memory it created. */
  async remove(id: string, options: { deleteMemory?: boolean } = {}): Promise<boolean> {
    const record = this.get(id);
    if (!record) return false;
    if (options.deleteMemory && record.memoryId && this.memoryService) {
      await this.memoryService.remove(record.memoryId).catch(() => undefined);
    }
    await removeDocument(id);
    return true;
  }

  /** Delete only the extracted text; the file reference and memory stay. */
  deleteText(id: string): Promise<DocumentRecord | null> {
    return clearExtractedText(id);
  }

  exclude(id: string, excluded: boolean): Promise<DocumentRecord | null> {
    return setExcluded(id, excluded);
  }

  errors(): DocumentError[] {
    return loadErrors();
  }

  clearErrors(): void {
    clearErrors();
  }

  async clearAll(): Promise<boolean> {
    return clearAllDocuments();
  }

  /** The one-line description a row or a notification may show. */
  previewFor(record: DocumentRecord): string {
    return safePreview(record);
  }

  /** Where the bytes are and how much room they take. */
  storageInfo(): Promise<RepositoryStats> {
    return stats();
  }

  migrationState(): MigrationState {
    return migration();
  }

  retryMigration(): Promise<MigrationState> {
    return retryMigrate();
  }

  /** Thumbnails live in IndexedDB; this reads one back for the review screen. */
  thumbnail(id: string): Promise<string | null> {
    return loadThumbnail(id);
  }

  /** The stored original, when the user asked for one to be kept. */
  original(id: string): Promise<Blob | null> {
    return loadOriginal(id);
  }

  /** Extracted text and page text for one document (IndexedDB-backed). */
  content(id: string): DocumentContent | null {
    return loadContent(id);
  }

  /**
   * Everything the pipeline holds, as JSON — the "export document memories"
   * control. It is the same data the backup bundle carries, in a file a person
   * can open, and it never includes the original bytes.
   */
  async exportBundle(): Promise<{ filename: string; json: string; documents: number }> {
    await this.init();
    const documents = loadDocuments().map((record) => ({
      ...record,
      pages: record.pages ?? [],
    }));
    const payload = {
      app: 'lmru',
      kind: 'documents',
      exportedAt: new Date().toISOString(),
      storage: migration().strategy,
      counts: { documents: documents.length, characters: documents.reduce((sum, row) => sum + (row.text?.length ?? 0), 0) },
      documents,
    };
    const stamp = new Date().toISOString().slice(0, 10);
    return {
      filename: `lmru-documents-${stamp}.json`,
      json: JSON.stringify(payload, null, 2),
      documents: documents.length,
    };
  }

  /* ---------------- approval ---------------- */

  /**
   * Turn a reviewed document into a memory.
   *
   * Duplicate protection has two layers: the document's own content hash (one
   * document record per byte-identical file) and the memory layer's existing
   * twin detection (same file name + size), so approving twice cannot produce
   * two memories.
   */
  async approve(id: string, options: ApprovalOptions): Promise<ApprovalResult | null> {
    const record = this.get(id);
    if (!record) return null;

    const updated: DocumentRecord = {
      ...record,
      title: options.title.trim() || record.title,
      titleOrigin: options.title.trim() && options.title.trim() !== record.title ? 'user' : record.titleOrigin,
      category: options.category,
      categoryOrigin: options.category !== record.category ? 'user' : 'rule',
      fields: options.fields,
      reviewed: true,
      // A corrected transcript is the user's text, not the recogniser's.
      text: options.editedText && options.editedText.trim() ? options.editedText : record.text,
      preview:
        options.editedText && options.editedText.trim()
          ? options.editedText.trim().slice(0, 700)
          : record.preview,
    };

    if (!options.createMemory || !this.memoryService) {
      await saveRecord(updated);
      return { record: updated, memory: null, duplicate: false };
    }

    const content = this.memoryContentFor(updated, options);
    const existing = await this.memoryService
      .findDuplicate?.({ title: updated.title, content })
      .catch(() => null);
    if (existing) {
      updated.memoryId = existing.id;
      await saveRecord(updated);
      return { record: updated, memory: existing, duplicate: true };
    }

    const input: CreateMemoryInput = {
      title: updated.title,
      content,
      type: this.memoryTypeFor(updated),
      category: 'documents',
      tags: options.tags?.length ? options.tags : [categoryLabelFor(updated.category)],
      fileName: updated.fileName,
      documentName: updated.fileName,
      fileType: updated.mime,
      fileSize: updated.sizeBytes,
      sourceId: 'documents',
      sourceLabel: 'Imported document',
      importedAt: updated.extractedAt ?? new Date().toISOString(),
      importantDate: options.importantDate?.iso,
      importantDateLabel: options.importantDate?.label,
    };

    let memory: Memory;
    try {
      memory = await this.memoryService.create(input);
    } catch {
      // The memory was not created, so the document must not claim it was.
      return { record: updated, memory: null, duplicate: false };
    }
    updated.memoryId = memory.id;

    if (options.reminder) {
      try {
        await this.reminderService?.create({
          title: options.reminder.title,
          dueAt: options.reminder.dueAt,
          memoryId: memory.id,
          description: `From ${updated.fileName}`,
        });
      } catch {
        /* the memory stands; the reminder failure is reported by the UI */
      }
    }

    await saveRecord(updated);
    return { record: updated, memory, duplicate: false };
  }

  private memoryTypeFor(record: DocumentRecord): MemoryType {
    if (record.kind === 'image') return 'photo';
    if (record.kind === 'audio' || record.kind === 'video') return 'voice';
    return 'note';
  }

  /** The memory body: the user's own extracted text, plus a provenance line. */
  private memoryContentFor(record: DocumentRecord, options: ApprovalOptions): string {
    const text = options.editedText && options.editedText.trim() ? options.editedText : record.text;
    const lines: string[] = [];
    if (text.trim()) {
      // The page markers are the extractor's map, not the user's text; the
      // memory keeps the words and the document keeps the page offsets.
      const body = text
        .split('\n')
        .filter((line) => !/^\[page \d+\]$/i.test(line.trim()))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      lines.push(body.slice(0, 8000));
    } else if (record.reason) {
      lines.push(`Saved document: ${record.fileName}. ${record.reason}`);
    } else {
      lines.push(`Saved document: ${record.fileName}.`);
    }

    const kept = options.fields.filter((field) => field.value).slice(0, 12);
    if (kept.length > 0) {
      lines.push('');
      lines.push('Details:');
      for (const field of kept) {
        lines.push(`• ${labelFor(field)}: ${field.value}`);
      }
    }
    lines.push('');
    lines.push(`Source: ${record.fileName} (${record.label}, ${formatBytes(record.sizeBytes)}).`);
    if (record.ocr?.used) {
      lines.push(
        `Text on ${record.ocr.pages.length === 1 ? 'page' : 'pages'} ${record.ocr.pages.join(', ')} was read with on-device text recognition${record.ocr.confidence !== null ? ` (${record.ocr.confidence}% mean confidence)` : ''}; check the wording against the original.`,
      );
    }
    return lines.join('\n').slice(0, 20_000);
  }

  /** Re-hash a file to tell the user whether it is already in the library. */
  async isDuplicate(file: File): Promise<DocumentRecord | null> {
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const hash = await hashBytes(bytes);
      return loadDocuments().find((record) => record.hash === hash.hash) ?? null;
    } catch {
      return null;
    }
  }
}

function labelFor(field: DocumentField): string {
  const labels: Record<string, string> = {
    amount: 'Amount',
    'invoice-number': 'Invoice number',
    'order-id': 'Order ID',
    'booking-ref': 'Booking reference',
    'warranty-expiry': 'Warranty expires',
    date: 'Date',
    phone: 'Phone',
    email: 'Email',
    address: 'Address',
    person: 'Person',
    organisation: 'Organisation',
    location: 'Location',
    instruction: 'Instruction',
    task: 'Task',
  };
  return labels[field.type] ?? field.type;
}

export { formatBytes };
export type { DocumentCategory, DocumentField, DocumentRecord, QueueState };
