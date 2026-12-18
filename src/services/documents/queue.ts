/**
 * The document processing queue — v1.6.
 *
 * Sequential by design. A phone decoding a 40-page PDF and a 90 MB video at the
 * same time is how tabs die, so exactly one file is read at a time and its bytes
 * are dropped before the next begins.
 *
 * What this queue honestly is, and is not:
 *   · it runs **inside the page**; `visibilitychange` pauses it when the app is
 *     backgrounded and resumes it when the user returns;
 *   · it does **not** claim OS-level background processing. Android scheduling
 *     (`scheduleBackgroundTask`) exists for notifications and is not used here,
 *     so the UI says "paused while the app is in the background" rather than
 *     "processing in the background".
 *
 * Each item is idempotent: the content hash is computed before any work, so the
 * same bytes twice is one document and a re-run of a finished document is a
 * no-op unless the user explicitly retries it.
 */

import { finishRecord, processFile, type ProcessingDeps } from './process';
import type { DocumentSource } from './understand';
import {
  findByFileExternalId,
  findByHash,
  loadDocuments,
  logError,
  loadSettings,
  upsertDocument,
} from './store';
import { saveOriginal, saveThumbnail } from './repo';
import type { DocumentRecord, QueueState } from './types';
import { hashBytes } from './hash';

export interface QueueItem {
  /** Bytes plus metadata — a `File`, or a file read through the Android picker. */
  source: DocumentSource;
  /** Stable identity from the import layer: `sourceId|name|size`. */
  fileExternalId: string;
  sourceId?: string;
}

export type QueueListener = (state: QueueState, records: DocumentRecord[]) => void;

const LARGE_FILE_BYTES = 25 * 1024 * 1024; // 25 MB: read, but warn
const HARD_LIMIT_BYTES = 120 * 1024 * 1024; // 120 MB: refused with an explanation
/** A kept original must stay small enough for IndexedDB to be a reasonable home. */
const KEEP_ORIGINAL_MAX_BYTES = 12 * 1024 * 1024;

export class DocumentQueue {
  private items: QueueItem[] = [];
  private running = false;
  private cancelled = false;
  private paused = false;
  private currentName: string | null = null;
  private completed = 0;
  private failed = 0;
  private listeners = new Set<QueueListener>();
  private visibilityHandler: (() => void) | null = null;
  private deps: ProcessingDeps;

  constructor(deps: ProcessingDeps = {}) {
    this.deps = deps;
  }

  subscribe(listener: QueueListener): () => void {
    this.listeners.add(listener);
    listener(this.state(), loadDocuments());
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    const records = loadDocuments();
    for (const listener of this.listeners) listener(this.state(), records);
  }

  state(): QueueState {
    return {
      running: this.running,
      paused: this.paused,
      cancelled: this.cancelled,
      total: this.items.length + this.completed + this.failed,
      completed: this.completed,
      failed: this.failed,
      currentName: this.currentName,
    };
  }

  enqueue(items: QueueItem[]): void {
    this.cancelled = false;
    this.items.push(...items);
    this.emit();
    if (!this.running) void this.drain();
  }

  pause(): void {
    this.paused = true;
    this.emit();
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.emit();
    if (!this.running) void this.drain();
  }

  cancel(): void {
    this.cancelled = true;
    this.items = [];
    this.emit();
  }

  /** Processing paused because the app is not visible; not the user's choice. */
  pauseForVisibility(): void {
    if (this.running) this.pausedByVisibility = true;
  }

  private pausedByVisibility = false;

  private async waitWhilePaused(): Promise<boolean> {
    while (this.paused || this.pausedByVisibility) {
      if (this.cancelled) return false;
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (this.pausedByVisibility && typeof document !== 'undefined' && document.visibilityState === 'visible') {
        this.pausedByVisibility = false;
      }
    }
    return !this.cancelled;
  }

  private attachVisibilityListener(): void {
    if (this.visibilityHandler || typeof document === 'undefined') return;
    this.visibilityHandler = () => {
      if (document.visibilityState === 'hidden') this.pauseForVisibility();
    };
    document.addEventListener('visibilitychange', this.visibilityHandler);
  }

  private detachVisibilityListener(): void {
    if (!this.visibilityHandler || typeof document === 'undefined') return;
    document.removeEventListener('visibilitychange', this.visibilityHandler);
    this.visibilityHandler = null;
  }

  /** Records are emitted after every state change, including each file's result. */
  private async drain(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.attachVisibilityListener();
    this.emit();

    try {
      while (this.items.length > 0) {
        const go = await this.waitWhilePaused();
        if (!go) break;
        const item = this.items.shift()!;
        this.currentName = item.source.name;
        this.emit();
        const outcome = await this.processOne(item);
        if (outcome === 'done') this.completed += 1;
        else if (outcome === 'failed') this.failed += 1;
        this.currentName = null;
        this.emit();
        // Give the UI thread a turn between files so progress paints.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    } finally {
      this.running = false;
      this.currentName = null;
      this.detachVisibilityListener();
      this.emit();
    }
  }

  private async processOne(item: QueueItem): Promise<'done' | 'failed' | 'skipped'> {
    const { source, fileExternalId } = item;
    const file = source;

    if (this.cancelled) return 'skipped';

    // Duplicate by identity (same name + size from the same source) is skipped
    // before reading, so re-importing a whole folder costs nothing.
    const byId = findByFileExternalId(fileExternalId);
    if (byId && byId.status !== 'failed') {
      return 'skipped';
    }

    if (file.size > HARD_LIMIT_BYTES) {
      const record: DocumentRecord = this.placeholder(file, fileExternalId, 'unsupported');
      record.status = 'unsupported';
      record.reason = `This file is ${formatBytes(file.size)}. Files larger than ${formatBytes(
        HARD_LIMIT_BYTES,
      )} are not processed on this device.`;
      record.label = 'Too large to process';
      await upsertDocument(record);
      logError({
        at: new Date().toISOString(),
        documentId: record.id,
        message: 'file-too-large',
        code: 'unsupported',
      });
      return 'failed';
    }

    // Hash first: identical bytes are one document no matter what they are called.
    let hash: { hash: string; strength: 'sha256' | 'fnv1a64' };
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      hash = await hashBytes(bytes);
    } catch {
      const record = this.placeholder(file, fileExternalId, 'failed');
      record.status = 'failed';
      record.reason = 'The file could not be read. It may have been moved, or access may have been revoked.';
      await upsertDocument(record);
      logError({
        at: new Date().toISOString(),
        documentId: record.id,
        message: 'read-failed',
        code: 'read-failed',
      });
      return 'failed';
    }

    const byHash = findByHash(hash.hash);
    if (byHash) return 'skipped';

    const provisional = this.placeholder(file, fileExternalId, 'processing');
    provisional.hash = hash.hash;
    provisional.hashStrength = hash.strength;
    provisional.status = 'processing';
    await upsertDocument(provisional);
    this.emit();

    try {
      const extraction = await processFile(file, this.deps);
      const record = finishRecord(provisional, extraction, file, this.deps);

      // Thumbnails and originals go to IndexedDB, which is the only store that
      // can hold them; the record itself only carries a flag.
      if (record.thumbnail) {
        const saved = await saveThumbnail(record.id, record.thumbnail);
        if (saved) record.thumbnail = null; // the data URI lives in IndexedDB now
        else record.notes.push('The thumbnail could not be stored, so it is not shown.');
      }

      const settings = loadSettings();
      if (settings.keepOriginals && file.size <= KEEP_ORIGINAL_MAX_BYTES) {
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const stored = await saveOriginal(record.id, new Blob([bytes], { type: file.type || 'application/octet-stream' }));
          record.keepsOriginal = stored;
          if (!stored) record.notes.push('A copy of the original could not be kept, so a retry will ask for the file again.');
        } catch {
          record.notes.push('A copy of the original could not be kept.');
        }
      }

      await upsertDocument(record);

      if (file.size > LARGE_FILE_BYTES) {
        record.notes.push(
          `Large file (${formatBytes(file.size)}) — only the first part of its text is kept so the device stays responsive.`,
        );
        await upsertDocument(record);
      }
      if (record.status === 'failed') {
        logError({
          at: new Date().toISOString(),
          documentId: record.id,
          message: record.reason ?? 'extract-failed',
          code: 'extract-failed',
        });
        return 'failed';
      }
      return 'done';
    } catch {
      const record = { ...provisional };
      record.status = 'failed';
      record.reason = 'Processing stopped unexpectedly. Nothing was saved from this file.';
      await upsertDocument(record);
      logError({
        at: new Date().toISOString(),
        documentId: record.id,
        message: 'extract-failed',
        code: 'extract-failed',
      });
      return 'failed';
    }
  }

  private placeholder(file: DocumentSource, fileExternalId: string, status: DocumentRecord['status']): DocumentRecord {
    const now = new Date().toISOString();
    return {
      id: `doc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      hash: '',
      hashStrength: 'fnv1a64',
      fileExternalId,
      fileName: file.name,
      sizeBytes: file.size,
      mime: file.type || 'application/octet-stream',
      kind: 'unknown',
      support: 'supported',
      label: 'Reading…',
      summary: '—',
      status,
      text: '',
      textAvailable: false,
      blocks: [],
      fields: [],
      category: 'other',
      categoryOrigin: 'rule',
      title: file.name.replace(/\.[^.]+$/, ''),
      titleOrigin: 'auto',
      notes: [],
      pageCount: null,
      needsTextRecognition: false,
      durationSeconds: null,
      imageWidth: null,
      imageHeight: null,
      thumbnail: null,
      preview: '',
      excluded: false,
      reviewed: false,
      memoryId: null,
      createdAt: now,
      extractedAt: null,
      durationMs: null,
      attempts: 1,
      pages: [],
      origin: file.origin ?? 'file-input',
      uri: file.uri,
      ocr: { used: false, pages: [], confidence: null, engine: null },
    };
  }
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
