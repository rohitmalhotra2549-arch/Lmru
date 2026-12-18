/**
 * Stage 4: metadata extraction.
 *
 * Only what the record already contains: length, word count, the library
 * category and any dates the app itself stores (important date, memory date).
 * Nothing here is inferred.
 */

import type { ExtractedMetadata, MetadataExtractionService } from '../interfaces';
import type { Memory, MemoryCategory } from '../../types';
import type { ExtractedContent } from '../interfaces';
import { extractContent, wordCount } from './text';

const CATEGORY_FALLBACK: Record<string, MemoryCategory> = {
  photo: 'photos',
  voice: 'audio',
  link: 'documents',
  event: 'dates',
};

export class LocalMetadataExtractionService implements MetadataExtractionService {
  extract(memory: Memory, content: ExtractedContent): ExtractedMetadata {
    const category: MemoryCategory =
      memory.category ??
      (memory.fileName ? 'documents' : (CATEGORY_FALLBACK[memory.type] ?? 'notes'));

    const knownDates = [memory.importantDate, memory.memoryDate, memory.createdAt].filter(
      Boolean,
    ) as string[];

    return withDerived(content.text, category, knownDates);
  }
}

function withDerived(text: string, category: MemoryCategory, knownDates: string[]): ExtractedMetadata {
  return {
    charCount: text.length,
    wordCount: wordCount(text),
    category,
    knownDates,
  };
}

/**
 * Thin wrapper so the pipeline can be injected with a ContentExtractionService
 * (stage 2) without every caller importing the pure function directly.
 */
export class LocalContentExtractionService {
  extract(memory: Memory) {
    return extractContent(memory);
  }
}
