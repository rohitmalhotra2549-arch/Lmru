/**
 * Dedicated view for one memory category: its own search, sort, layout and
 * empty state. Google Activity deliberately renders an honest "connection not
 * configured" panel and never fabricates search history.
 */

import { useMemo, useState } from 'react';
import { CalendarDays, Check, Grid2X2, Lock, Plug, Search, SlidersHorizontal, Star, X } from 'lucide-react';
import { useApp } from '../store/AppContext';
import { Header } from '../components/chrome';
import { Button, EmptyState, Sheet } from '../components/ui';
import { MemoryGridCard, MemoryListCard } from '../components/memoryCards';
import { categoryMeta, categoryOf } from '../lib/categories';
import {
  activeFilterCount,
  applyFilters,
  EMPTY_FILTERS,
  groupByRecency,
  isImportant,
  searchMemories,
  SORT_OPTIONS,
  sortMemories,
  type Layout,
  type SortKey,
} from '../lib/memoryUtils';

export default function MemoryCategoryScreen() {
  const { memories, selectedCategory, goBack, openAddMemory } = useApp();
  const meta = categoryMeta(selectedCategory ?? 'other');

  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('recent');
  const [layout, setLayout] = useState<Layout>('list');
  const [starredOnly, setStarredOnly] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);

  const inCategory = useMemo(
    () => memories.filter((m) => categoryOf(m) === meta.id),
    [memories, meta.id],
  );

  const filters = useMemo(
    () => ({ ...EMPTY_FILTERS, importantOnly: starredOnly }),
    [starredOnly],
  );

  const filtered = useMemo(
    () => sortMemories(applyFilters(inCategory, filters, query), sort),
    [inCategory, filters, query, sort],
  );

  const hintById = useMemo(() => {
    const map = new Map<string, string>();
    for (const hit of searchMemories(filtered, query)) {
      if (query.trim() && hit.field !== 'title') map.set(hit.memory.id, hit.field);
    }
    return map;
  }, [filtered, query]);

  const groups = useMemo(() => groupByRecency(filtered), [filtered]);
  const starredCount = inCategory.filter(isImportant).length;
  const sortLabel = SORT_OPTIONS.find((s) => s.key === sort)?.label ?? 'Recently added';
  const filterCount = activeFilterCount(filters);

  return (
    <div className="screen">
      <Header title={meta.short} onBack={goBack} showNotifications={false} />
      <div className="screen-body cat-screen">
        <div className="cat-hero">
          <span className="cat-hero-icon" style={{ background: meta.tint, color: meta.accent }}>
            {meta.icon}
          </span>
          <div>
            <h1 className="cat-hero-title">{meta.label}</h1>
            <p className="cat-hero-sub">{meta.description}</p>
            <p className="cat-hero-count">
              {inCategory.length} {inCategory.length === 1 ? 'memory' : 'memories'}
              {starredCount > 0 && ` · ${starredCount} important`}
            </p>
          </div>
        </div>

        {meta.requiresConnection && (
          <div className="conn-card">
            <div className="conn-head">
              <Lock size={15} color="var(--warning)" />
              <strong>Connection not configured.</strong>
            </div>
            <p>
              Google Activity needs an OAuth connection that does not exist in this build. Nothing from
              Google is imported, and no searches are invented to fill this shelf.
            </p>
            <div className="conn-foot">
              <Plug size={13} /> Available after the Google integration is connected.
            </div>
          </div>
        )}

        {inCategory.length > 0 && (
          <>
            <form className="lib-search" onSubmit={(e) => e.preventDefault()}>
              <Search size={17} color="var(--text-faint)" />
              <input
                className="lib-search-input"
                placeholder={`Search in ${meta.short}…`}
                value={query}
                aria-label={`Search ${meta.label}`}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button type="button" className="lib-clear" onClick={() => setQuery('')} aria-label="Clear search">
                  <X size={15} />
                </button>
              )}
            </form>

            <div className="lib-toolbar">
              <div className="lib-toolbar-label">
                {query.trim() ? 'Results' : 'All'} <span className="lib-num">{filtered.length}</span>
              </div>
              <div className="lib-tools">
                <button className="tool-btn" onClick={() => setSortOpen(true)} aria-label="Sort memories">
                  <SlidersHorizontal size={15} />
                  <span className="tool-label">{sortLabel}</span>
                </button>
                <button
                  className={`tool-btn ${starredOnly ? 'active' : ''}`}
                  onClick={() => setStarredOnly((v) => !v)}
                  aria-pressed={starredOnly}
                  aria-label="Important only"
                >
                  <Star size={15} fill={starredOnly ? 'currentColor' : 'none'} />
                  {filterCount > 0 && <em className="tool-badge">{filterCount}</em>}
                </button>
                <div className="seg" role="group" aria-label="Layout">
                  <button
                    className={layout === 'grid' ? 'on' : ''}
                    onClick={() => setLayout('grid')}
                    aria-label="Grid layout"
                    aria-pressed={layout === 'grid'}
                  >
                    <Grid2X2 size={15} />
                  </button>
                  <button
                    className={layout === 'list' ? 'on' : ''}
                    onClick={() => setLayout('list')}
                    aria-label="List layout"
                    aria-pressed={layout === 'list'}
                  >
                    <CalendarDays size={15} />
                  </button>
                </div>
              </div>
            </div>
          </>
        )}

        {inCategory.length === 0 ? (
          <EmptyState
            icon={meta.icon}
            title={meta.emptyTitle}
            body={meta.emptyBody}
            action={
              <div className="empty-actions">
                {meta.requiresConnection ? (
                  <Button onClick={goBack}>Back to library</Button>
                ) : (
                  <>
                    <Button onClick={() => openAddMemory('choose')}>Add a memory</Button>
                    <Button variant="secondary" onClick={goBack}>
                      Back to library
                    </Button>
                  </>
                )}
              </div>
            }
          />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<Search size={26} />}
            title="Nothing here matches"
            body="Try another keyword or turn off the important filter."
            action={
              <div className="empty-actions">
                <Button
                  variant="secondary"
                  onClick={() => {
                    setQuery('');
                    setStarredOnly(false);
                  }}
                >
                  Reset this view
                </Button>
              </div>
            }
          />
        ) : layout === 'grid' ? (
          <div className="lib-grid">
            {filtered.map((m) => (
              <MemoryGridCard key={m.id} memory={m} />
            ))}
          </div>
        ) : (
          <div className="lib-timeline">
            {groups.map((g) => (
              <section key={g.key} className="tl-group">
                <div className="tl-head">
                  <span className="tl-dot" />
                  <h3>{g.label}</h3>
                  <span className="tl-count">{g.items.length}</span>
                </div>
                <div className="tl-items">
                  {g.items.map((m) => (
                    <MemoryListCard key={m.id} memory={m} hint={hintById.get(m.id)} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>

      <Sheet open={sortOpen} onClose={() => setSortOpen(false)} title="Sort memories">
        <div className="sheet-list">
          {SORT_OPTIONS.map((opt) => (
            <button
              key={opt.key}
              className={`sheet-option ${sort === opt.key ? 'on' : ''}`}
              onClick={() => {
                setSort(opt.key);
                setSortOpen(false);
              }}
            >
              <span>{opt.label}</span>
              {sort === opt.key && <Check size={16} color="var(--blue)" />}
            </button>
          ))}
        </div>
      </Sheet>
    </div>
  );
}
