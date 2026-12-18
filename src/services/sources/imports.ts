/**
 * Importing real items into memories.
 *
 * Everything here works on things the user actually handed over: `File` objects
 * from the system picker, or a link they pasted. Nothing is scanned, guessed or
 * generated.
 *
 * Duplicate prevention is a hard index, not a heuristic: every imported item gets
 * an `externalId` (source + name + size + last-modified, or source + normalised
 * URL). If that id already exists, the file is skipped and reported as a
 * duplicate — importing the same PDF twice can never create two memories.
 *
 * What is stored is stated plainly in the memory body: the file's name, type,
 * size and import date. For plain-text files the text itself is read (that is a
 * real read, not a guess); for every other format LMRU keeps a reference and
 * says it has not parsed the contents.
 */

import type {
  ImportCapability,
  ImportHistoryService,
  ImportManager,
  ImportResult,
  MemoryService,
  SourceConnectionManager,
  SourceDataRepository,
  SourceRegistry,
} from '../interfaces';
import type { MemoryCategory, MemoryType, SourceDefinition, SourceId } from '../../types';
import { nowISO } from '../local/storage';

const TEXT_LIMIT_BYTES = 200_000;
const STORED_TEXT_CHARS = 4000;

interface Classification {
  type: MemoryType;
  category: MemoryCategory;
}

export function classifyFile(sourceId: SourceId, file: { name: string; type: string }): Classification {
  const mime = (file.type || '').toLowerCase();
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  const isText = mime.startsWith('text/') || ['txt', 'md', 'markdown', 'rtf'].includes(ext);

  // `MemoryType` is how a record was captured (note/photo/voice/link/event), so
  // documents and videos are stored as notes carrying a real file reference —
  // exactly how the Add-memory composer stores them.
  if (sourceId === 'photos' || mime.startsWith('image/')) return { type: 'photo', category: 'photos' };
  if (sourceId === 'videos' || mime.startsWith('video/')) return { type: 'note', category: 'videos' };
  if (sourceId === 'audio' || mime.startsWith('audio/')) return { type: 'voice', category: 'audio' };
  if (sourceId === 'notes') return { type: 'note', category: 'notes' };
  if (isText) return { type: 'note', category: 'notes' };
  return { type: 'note', category: 'documents' };
}

/**
 * Stable identity of an original item — the duplicate index.
 *
 * Deliberately name + size only: some platforms hand a fresh `lastModified` to
 * the same file on every pick, which would defeat the whole point. Two files
 * with the same name and byte size are treated as the same item, and the app
 * says so instead of silently importing a second copy.
 */
export function fileExternalId(sourceId: SourceId, file: { name: string; size: number }): string {
  return `${sourceId}|${file.name}|${file.size}`;
}

export function normaliseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(withScheme);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    // Browsers percent-encode spaces in a host instead of rejecting the input,
    // which would accept "not a url at all". Require a real hostname shape.
    const host = url.hostname;
    const looksLikeHost =
      /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(host) ||
      host === 'localhost' ||
      /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
    if (!looksLikeHost) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function prettyName(fileName: string): string {
  const base = fileName.replace(/\.[a-z0-9]{1,8}$/i, '').replace(/[_-]+/g, ' ').trim();
  return base || fileName;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function todayLine(): string {
  return new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export interface ImportDeps {
  registry: SourceRegistry;
  memories: MemoryService;
  data: SourceDataRepository;
  history: ImportHistoryService;
  connections: SourceConnectionManager;
}

export class LocalImportManager implements ImportManager {
  private deps: ImportDeps;

  constructor(deps: ImportDeps) {
    this.deps = deps;
  }

  async capability(id: SourceId): Promise<ImportCapability> {
    const def = await this.deps.registry.get(id);
    if (!def) return { mode: 'none', reason: 'Unknown source.' };
    if (def.access === 'internal') {
      return { mode: 'none', reason: 'These records already live in LMRU — nothing to import.' };
    }
    if (def.access === 'native-permission' && !def.accept) {
      return { mode: 'none', reason: 'Needs the Android build; there is no file-picker fallback for this source.' };
    }
    if (def.access === 'share') return { mode: 'link' };
    if (def.accept) return { mode: 'files', accept: def.accept, multiple: def.multiple !== false };
    return { mode: 'none', reason: def.statusNote ?? 'Importing is not available for this source yet.' };
  }

  async importFiles(id: SourceId, files: File[]): Promise<ImportResult> {
    const def = await this.deps.registry.get(id);
    if (!def) return this.empty('Unknown source.');
    if (files.length === 0) return this.empty('No files selected.');

    const blocked = await this.importBlockReason(id);
    if (blocked) {
      await this.deps.history.record({
        sourceId: id,
        type: 'import-failed',
        message: `${def.name}: import blocked — ${blocked}`,
      });
      return { ok: false, imported: 0, skipped: 0, failed: files.length, memoryIds: [], message: `Import blocked — ${blocked}` };
    }

    await this.deps.history.record({
      sourceId: id,
      type: 'import-started',
      message: `Import started — ${files.length} ${files.length === 1 ? 'file' : 'files'} from ${def.name}.`,
      count: files.length,
    });

    const before = await this.deps.data.listBySource(id);

    /*
     * File identity, independent of the source it arrived from.
     * The per-source duplicate index catches the same file picked twice from
     * one place, but the picker offers Photos, Videos and Documents as
     * separate entries — so the same file handed over from two of them used to
     * become two identical memories. A record is identified by the original
     * file name plus its byte size, which is exactly what the source-side
     * index uses.
     */
    const knownFiles = new Map<string, string>();
    for (const memory of await this.deps.memories.list()) {
      if (!memory.fileName || typeof memory.fileSize !== 'number') continue;
      knownFiles.set(`${memory.fileName}|${memory.fileSize}`, memory.id);
    }

    let imported = 0;
    let skipped = 0;
    let failed = 0;
    const memoryIds: string[] = [];

    for (const file of files) {
      const externalId = fileExternalId(id, file);
      try {
        const existing = await this.deps.data.find(externalId);
        if (existing) {
          skipped += 1;
          continue;
        }
        const fileKey = `${file.name}|${file.size}`;
        const twinId = knownFiles.get(fileKey);
        if (twinId) {
          // Already in the library from another source: record the second
          // provenance link instead of a second copy of the same file.
          await this.deps.data.link({
            memoryId: twinId,
            sourceId: id,
            externalId,
            originalName: file.name,
            importedAt: nowISO(),
            kind: 'file',
            bytes: file.size,
          });
          memoryIds.push(twinId);
          skipped += 1;
          continue;
        }
        const memory = await this.createFromFile(def, file);
        knownFiles.set(fileKey, memory.id);
        await this.deps.data.link({
          memoryId: memory.id,
          sourceId: id,
          externalId,
          originalName: file.name,
          importedAt: nowISO(),
          kind: 'file',
          bytes: file.size,
        });
        memoryIds.push(memory.id);
        imported += 1;
      } catch (error) {
        failed += 1;
        // One bad file must not discard the rest. The file name is NOT logged:
        // it is user data, and the console is not a private place. A failure
        // counter and a plain message go back to the UI instead.
        if (import.meta.env.DEV) {
          console.warn('Import failed', error instanceof Error ? error.message : 'unknown error');
        }
      }
    }

    const message =
      imported === 0 && skipped > 0
        ? 'That file is already in your library — the duplicate was skipped.'
        : `Imported ${imported} ${imported === 1 ? 'item' : 'items'}${skipped ? `, skipped ${skipped} duplicate${skipped === 1 ? '' : 's'}` : ''}${failed ? `, ${failed} failed` : ''}.`;

    await this.deps.history.record({
      sourceId: id,
      type: imported > 0 ? 'import-completed' : failed > 0 ? 'import-failed' : 'import-completed',
      message: `${def.name}: ${message}`,
      count: imported,
    });
    if (imported > 0 && before.length === 0) {
      // The source genuinely became connected, because real records now exist.
      await this.deps.history.record({
        sourceId: id,
        type: 'connected',
        message: `${def.name} connected — ${imported} ${imported === 1 ? 'file you picked is' : 'files you picked are'} now in your library.`,
        count: imported,
      });
    }
    await this.deps.connections.touch(id);

    return { ok: imported > 0, imported, skipped, failed, memoryIds, message };
  }

  async importLink(id: SourceId, rawUrl: string): Promise<ImportResult> {
    const def = await this.deps.registry.get(id);
    if (!def) return this.empty('Unknown source.');
    const url = normaliseUrl(rawUrl);
    if (!url) return this.empty('That does not look like a web address.');

    const blocked = await this.importBlockReason(id);
    if (blocked) {
      await this.deps.history.record({
        sourceId: id,
        type: 'import-failed',
        message: `${def.name}: import blocked — ${blocked}`,
      });
      return { ok: false, imported: 0, skipped: 0, failed: 1, memoryIds: [], message: `Import blocked — ${blocked}` };
    }

    const externalId = `${id}|${url}`;
    const existing = await this.deps.data.find(externalId);
    if (existing) {
      await this.deps.history.record({
        sourceId: id,
        type: 'import-completed',
        message: `${def.name}: that link is already saved — the duplicate was skipped.`,
        count: 0,
      });
      return { ok: false, imported: 0, skipped: 1, failed: 0, memoryIds: [], message: 'That link is already saved.' };
    }

    await this.deps.history.record({
      sourceId: id,
      type: 'import-started',
      message: `Import started — 1 link from ${def.name}.`,
      count: 1,
    });

    try {
      const parsed = new URL(url);
      const label = `${parsed.hostname.replace(/^www\./, '')}${parsed.pathname === '/' ? '' : parsed.pathname}`;
      const memory = await this.deps.memories.create({
        title: label.slice(0, 120),
        content: `Link saved ${todayLine()}. LMRU stored the address only — the page itself was not fetched or read.`,
        type: 'link',
        category: 'documents',
        url,
      });
      await this.deps.data.link({
        memoryId: memory.id,
        sourceId: id,
        externalId,
        originalName: url,
        importedAt: nowISO(),
        kind: 'link',
      });
      await this.deps.history.record({
        sourceId: id,
        type: 'import-completed',
        message: `${def.name}: 1 link saved.`,
        count: 1,
      });
      await this.deps.connections.touch(id);
      return { ok: true, imported: 1, skipped: 0, failed: 0, memoryIds: [memory.id], message: 'Link saved as a memory.' };
    } catch (error) {
      await this.deps.history.record({
        sourceId: id,
        type: 'import-failed',
        message: `${def.name}: link could not be saved — ${(error as Error).message}`,
      });
      return { ok: false, imported: 0, skipped: 0, failed: 1, memoryIds: [], message: 'The link could not be saved.' };
    }
  }

  /* ---------------- helpers ---------------- */

  private async importBlockReason(id: SourceId): Promise<string | null> {
    if (await this.deps.connections.isGloballyPaused()) {
      return 'all future imports are paused in Privacy.';
    }
    const state = await this.deps.connections.get(id);
    if (state?.paused) return 'this source is paused.';
    return null;
  }

  private async createFromFile(def: SourceDefinition, file: File) {
    const { type, category } = classifyFile(def.id, file);
    const text = await readSmallTextFile(file);
    const details = [
      `Imported from ${def.name} on ${todayLine()}.`,
      `Original file: ${file.name} (${file.type || 'unknown type'}, ${formatBytes(file.size)}).`,
      'LMRU stores this reference only — the original file stays where it is on your device.',
    ];
    const content = text
      ? `${text}\n\n— ${details.join(' ')}`
      : details.join(' ');

    const isDocument = category === 'documents' || category === 'videos';

    const created = await this.deps.memories.create({
      title: prettyName(file.name),
      content,
      type,
      category,
      fileName: file.name,
      fileType: file.type || undefined,
      fileSize: file.size,
      documentName: isDocument ? file.name : undefined,
      tags: ['imported', def.name.toLowerCase().replace(/[^a-z]+/g, '-')],
      // v1.3: provenance travels with the record, so the source, the graph and
      // search can all say where it came from without a second table.
      sourceId: def.id,
      sourceLabel: def.name,
      importedAt: nowISO(),
    });
    return created;
  }

  private empty(message: string): ImportResult {
    return { ok: false, imported: 0, skipped: 0, failed: 0, memoryIds: [], message };
  }
}

/**
 * Read a small plain-text file's contents. Anything else (or anything too big)
 * is left unread and reported as unread — no invented text, ever.
 */
async function readSmallTextFile(file: File): Promise<string | null> {
  const mime = (file.type || '').toLowerCase();
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  const isText = mime.startsWith('text/') || ['txt', 'md', 'markdown'].includes(ext);
  if (!isText || file.size > TEXT_LIMIT_BYTES) return null;
  try {
    const raw = await file.text();
    return raw.trim().slice(0, STORED_TEXT_CHARS) || null;
  } catch {
    return null;
  }
}
