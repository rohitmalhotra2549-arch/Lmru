/**
 * Memory library cards.
 *
 * Three presentations of the same record — grid tile, list row and compact
 * "recently added" card — plus the category tile used by the library and
 * category screens. All of them read from the view-model helpers so a card can
 * never disagree with the detail screen about category, source or dates.
 */

import { Clock3, Link2, Paperclip, Star } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import type { Memory } from '../types';
import { categoryMeta, categoryOf, sourceLabel } from '../lib/categories';
import {
  formatAddedDate,
  formatMemoryDate,
  isImportant,
  memoryDateOf,
  type RelatedMemory,
} from '../lib/memoryUtils';
import { DemoBadge } from './ui';

/* ---------------- star control ---------------- */

export function StarButton({
  memory,
  size = 16,
  className = 'mem-star',
}: {
  memory: Memory;
  size?: number;
  className?: string;
}) {
  const { refresh, toast } = useApp();
  const starred = isImportant(memory);

  return (
    <button
      className={`${className} ${starred ? 'on' : ''}`}
      aria-label={starred ? `Remove ${memory.title} from important` : `Mark ${memory.title} as important`}
      aria-pressed={starred}
      onClick={async (e) => {
        e.stopPropagation();
        await services.memories.update(memory.id, { isImportant: !starred, isFavorite: !starred });
        await refresh();
        toast(starred ? 'Removed from important.' : 'Marked as important.');
      }}
    >
      <Star size={size} fill={starred ? 'currentColor' : 'none'} strokeWidth={2} />
    </button>
  );
}

/* ---------------- category tile ---------------- */

export function CategoryTile({
  category,
  count,
  onOpen,
}: {
  category: ReturnType<typeof categoryMeta>;
  count: number;
  onOpen: () => void;
}) {
  return (
    <button className="cat-tile" onClick={onOpen} aria-label={`Open ${category.label}`}>
      <span className="cat-icon" style={{ background: category.tint, color: category.accent }}>
        {category.icon}
      </span>
      <span className="cat-text">
        <span className="cat-name">{category.short}</span>
        <span className="cat-count">
          {category.requiresConnection && count === 0 ? 'Not configured' : `${count} ${count === 1 ? 'memory' : 'memories'}`}
        </span>
      </span>
    </button>
  );
}

/* ---------------- grid tile ---------------- */

export function MemoryGridCard({ memory }: { memory: Memory }) {
  const { openMemory } = useApp();
  const meta = categoryMeta(categoryOf(memory));
  const starred = isImportant(memory);

  return (
    <article
      className="mem-tile card-hover"
      onClick={() => openMemory(memory.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openMemory(memory.id);
        }
      }}
      aria-label={memory.title}
    >
      <div className="tile-media">
        {memory.imageUrl ? (
          <img src={memory.imageUrl} alt="" loading="lazy" />
        ) : (
          <span className="tile-watermark" style={{ color: meta.accent }}>
            {meta.icon}
          </span>
        )}
        <span className="tile-cat" style={{ background: meta.tint, color: meta.accent }}>
          {meta.short}
        </span>
        {starred && (
          <span className="tile-star">
            <Star size={12} fill="currentColor" />
          </span>
        )}
      </div>
      <div className="tile-body">
        <h3>{memory.title}</h3>
        <div className="tile-meta">
          <span>{formatMemoryDate(memoryDateOf(memory), false)}</span>
          {memory.isDemo && <DemoBadge />}
        </div>
      </div>
    </article>
  );
}

/* ---------------- list row ---------------- */

export function MemoryListCard({ memory, hint }: { memory: Memory; hint?: string }) {
  const { openMemory } = useApp();
  const meta = categoryMeta(categoryOf(memory));
  const starred = isImportant(memory);

  return (
    <article
      className="card card-hover mem-row"
      onClick={() => openMemory(memory.id)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openMemory(memory.id);
        }
      }}
      aria-label={memory.title}
    >
      <div className="mem-row-top">
        <span className="mem-row-icon" style={{ background: meta.tint, color: meta.accent }}>
          {memory.imageUrl ? <img src={memory.imageUrl} alt="" /> : meta.icon}
        </span>
        <div className="mem-row-head">
          <div className="mem-row-title">
            <h3>{memory.title}</h3>
            {starred && <Star size={13} className="mem-row-star" fill="currentColor" />}
          </div>
          {memory.content && <p className="mem-row-desc">{memory.content}</p>}
        </div>
        {memory.isDemo && <DemoBadge />}
      </div>

      <div className="mem-row-meta">
        <span className="badge" style={{ background: meta.tint, color: meta.accent, border: `1px solid ${meta.tint}` }}>
          {meta.label}
        </span>
        <span className="meta-item">
          <Clock3 size={12} /> {formatMemoryDate(memoryDateOf(memory), false)}
        </span>
        {memory.url && (
          <span className="meta-item">
            <Link2 size={12} /> Link
          </span>
        )}
        {(memory.fileName || memory.documentName) && (
          <span className="meta-item">
            <Paperclip size={12} /> File
          </span>
        )}
        <span className="meta-item meta-faint">{sourceLabel(memory)}</span>
      </div>

      {(memory.tags.length > 0 || hint) && (
        <div className="mem-row-tags">
          {memory.tags.slice(0, 4).map((t) => (
            <span key={t} className="tag">
              #{t}
            </span>
          ))}
          {hint && <span className="match-hint">matched {hint}</span>}
        </div>
      )}
    </article>
  );
}

/* ---------------- compact "recently added" ---------------- */

export function MemoryRecentCard({ memory }: { memory: Memory }) {
  const { openMemory } = useApp();
  const meta = categoryMeta(categoryOf(memory));

  return (
    <button className="recent-card" onClick={() => openMemory(memory.id)} aria-label={memory.title}>
      <span className="recent-icon" style={{ background: meta.tint, color: meta.accent }}>
        {memory.imageUrl ? <img src={memory.imageUrl} alt="" /> : meta.icon}
      </span>
      <span className="recent-body">
        <span className="recent-title">{memory.title}</span>
        <span className="recent-meta">
          {meta.short} · Added {formatAddedDate(memory.createdAt)}
        </span>
      </span>
      {memory.isDemo && <DemoBadge />}
    </button>
  );
}

/* ---------------- related record ---------------- */

export function RelatedMemoryRow({ item }: { item: RelatedMemory }) {
  const { openMemory } = useApp();
  const meta = categoryMeta(categoryOf(item.memory));
  return (
    <button className="rel-row" onClick={() => openMemory(item.memory.id)}>
      <span className="rel-icon" style={{ background: meta.tint, color: meta.accent }}>
        {meta.icon}
      </span>
      <span className="rel-body">
        <span className="rel-title">{item.memory.title}</span>
        <span className="rel-reason">{item.reason}</span>
      </span>
    </button>
  );
}
