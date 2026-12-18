/**
 * Recently remembered — latest memories with category filters.
 * Cards show category, date, source and a short description, and open the
 * memory detail screen.
 */

import { ChevronRight, FileText, NotebookPen } from 'lucide-react';
import type { Memory } from '../../types';
import { EmptyState } from '../ui';
import {
  MEMORY_FILTERS,
  memorySource,
  memoryTypeLabel,
  relativeDay,
  type MemoryFilter,
} from './homeUtils';

function RememberedCard({ memory, onOpen }: { memory: Memory; onOpen: (id: string) => void }) {
  return (
    <button className="rr-card" onClick={() => onOpen(memory.id)}>
      <div className="rr-top">
        <span className="badge badge-blue">{memoryTypeLabel(memory.type)}</span>
        {memory.isDemo && <span className="badge badge-demo">Demo</span>}
        <span className="rr-when">{relativeDay(memory.createdAt)}</span>
      </div>

      <h3>{memory.title}</h3>
      {memory.content && <p>{memory.content}</p>}

      <div className="rr-foot">
        <span className="rr-source">
          {memory.documentName ? <FileText size={12} /> : <NotebookPen size={12} />}
          {memorySource(memory)}
          {memory.documentName && <em>· {memory.documentName}</em>}
        </span>
        <ChevronRight size={16} color="var(--text-faint)" />
      </div>
    </button>
  );
}

export function RecentlyRemembered({
  memories,
  filter,
  onFilter,
  onOpen,
  onSeeAll,
  onAdd,
}: {
  memories: Memory[];
  filter: MemoryFilter;
  onFilter: (filter: MemoryFilter) => void;
  onOpen: (id: string) => void;
  onSeeAll: () => void;
  onAdd: () => void;
}) {
  return (
    <section>
      <div className="section-title" style={{ marginBottom: 10 }}>
        Recently remembered
        <button onClick={onSeeAll}>View all</button>
      </div>

      <div className="chip-row" style={{ marginBottom: 12 }}>
        {MEMORY_FILTERS.map((f) => (
          <button
            key={f.id}
            className={`chip ${filter === f.id ? 'active' : ''}`}
            onClick={() => onFilter(f.id)}
          >
            {f.label}
          </button>
        ))}
      </div>

      {memories.length === 0 ? (
        <EmptyState
          icon={<NotebookPen size={26} />}
          title={filter === 'all' ? 'Nothing saved yet' : 'Nothing in this category'}
          body={
            filter === 'all'
              ? 'Your first memory will appear here. Notes, links, events — anything you want to keep.'
              : 'Try another filter, or save something in this category.'
          }
          action={
            <button className="btn btn-secondary btn-sm" onClick={onAdd}>
              Add a memory
            </button>
          }
        />
      ) : (
        <div className="rr-list">
          {memories.map((m) => (
            <RememberedCard key={m.id} memory={m} onOpen={onOpen} />
          ))}
        </div>
      )}
    </section>
  );
}
