/**
 * Memories — the user's personal information library.
 *
 * Everything on this screen reads from the already-loaded memory list through
 * the pure helpers in `src/lib/memoryUtils.ts`; persistence goes through the
 * service registry. Search is local keyword matching and says so — no AI or
 * semantic retrieval is claimed.
 */

import { useEffect, useMemo, useState } from 'react';
import {
  ArrowDownWideNarrow,
  CalendarDays,
  Check,
  LayoutGrid,
  ListChecks,
  Plus,
  Rows3,
  Search,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { storageKey } from '../services/local/storage';
import { services } from '../services';
import { captureDeletion } from '../services/data/deletions';
import { Header } from '../components/chrome';
import { Button, EmptyState, Sheet, Toggle } from '../components/ui';
import { CategoryTile, MemoryGridCard, MemoryListCard, MemoryRecentCard } from '../components/memoryCards';
import { CATEGORIES, categoryMeta, isCategory, SOURCE_LABELS } from '../lib/categories';
import {
  activeFilterCount,
  applyFilters,
  countByCategory,
  DATE_RANGE_OPTIONS,
  EMPTY_FILTERS,
  groupByRecency,
  isImportant,
  searchMemories,
  SORT_OPTIONS,
  sortMemories,
  type FilterState,
  type Layout,
  type SortKey,
} from '../lib/memoryUtils';
import type { MemorySource } from '../types';

const LAYOUT_KEY = 'memories.layout';

/** Turns a shortcut id ("favorites", "important", a category) into filters. */
function filterSeedToState(seed: string): FilterState {
  if (isCategory(seed)) return { ...EMPTY_FILTERS, categories: [seed] };
  if (seed === 'important' || seed === 'favorites') return { ...EMPTY_FILTERS, importantOnly: true };
  return EMPTY_FILTERS;
}
const SOURCE_IDS = Object.keys(SOURCE_LABELS) as MemorySource[];

export default function Memories() {
  const {
    memories,
    reminders,
    memoryFilterSeed,
    openCategory,
    openAddMemory,
    refresh,
    toast,
    undoDelete,
  } = useApp();

  const [query, setQuery] = useState(memoryFilterSeed.query);
  const [filters, setFilters] = useState<FilterState>(() => filterSeedToState(memoryFilterSeed.filter));
  const [sort, setSort] = useState<SortKey>('recent');
  const [layout, setLayout] = useState<Layout>(() => {
    const saved = window.localStorage.getItem(storageKey(LAYOUT_KEY));
    return saved === 'grid' || saved === 'timeline' ? saved : 'list';
  });
  const [recentSearches, setRecentSearches] = useState<string[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);
  /* ---- v1.3: bulk selection ---- */
  const [selectMode, setSelectMode] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmBulk, setConfirmBulk] = useState<'delete' | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  /* ---- v1.3: windowing. 1,000 cards rendered at once froze the list view. ---- */
  const PAGE = 60;
  const [visibleCount, setVisibleCount] = useState(PAGE);

  // Shortcuts elsewhere (Home tiles, Profile, tags) can seed the screen.
  const [seedKey, setSeedKey] = useState(memoryFilterSeed.key);
  if (memoryFilterSeed.key !== seedKey) {
    setSeedKey(memoryFilterSeed.key);
    setQuery(memoryFilterSeed.query);
    setFilters(filterSeedToState(memoryFilterSeed.filter));
  }

  useEffect(() => {
    let alive = true;
    services.search.listRecentSearches().then((list) => {
      if (alive) setRecentSearches(list);
    });
    return () => {
      alive = false;
    };
  }, [memories.length]);

  const changeLayout = (next: Layout) => {
    setLayout(next);
    window.localStorage.setItem(storageKey(LAYOUT_KEY), next);
  };

  const counts = useMemo(() => countByCategory(memories), [memories]);
  const importantCount = useMemo(() => memories.filter(isImportant).length, [memories]);

  const filtered = useMemo(
    () => sortMemories(applyFilters(memories, filters, query), sort),
    [memories, filters, query, sort],
  );

  const hintById = useMemo(() => {
    const map = new Map<string, string>();
    for (const hit of searchMemories(filtered, query)) {
      if (query.trim() && hit.field !== 'title') map.set(hit.memory.id, hit.field);
    }
    return map;
  }, [filtered, query]);

  // Only the first page of rows is mounted; "show more" extends the window.
  const windowed = useMemo(() => filtered.slice(0, visibleCount), [filtered, visibleCount]);
  const groups = useMemo(() => groupByRecency(windowed), [windowed]);
  const remaining = filtered.length - windowed.length;

  // A new search, filter or sort starts from the first page again.
  useEffect(() => {
    setVisibleCount(PAGE);
  }, [query, filters, sort]);
  const recentlyAdded = useMemo(
    () => sortMemories(memories, 'recent').slice(0, 5),
    [memories],
  );

  const filterCount = activeFilterCount(filters);
  const sortLabel = SORT_OPTIONS.find((s) => s.key === sort)?.label ?? 'Recently added';
  const browsingMode = !query.trim() && filterCount === 0;

  /* ---- v1.3: bulk operations, always confirmed and always reversible-by-export ---- */

  const toggleSelected = (id: string) =>
    setSelected((current) =>
      current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id],
    );

  const exitSelection = () => {
    setSelectMode(false);
    setSelected([]);
  };

  const runBulkDelete = async () => {
    if (selected.length === 0) return;
    setBulkBusy(true);
    try {
      // v1.5: one recovery point for the whole batch, captured before anything
      // is removed, so a mis-tap can bring all of them back.
      const targets = memories.filter((memory) => selected.includes(memory.id));
      const linked = reminders.filter(
        (reminder) => reminder.memoryId && selected.includes(reminder.memoryId),
      );
      const snapshot = captureDeletion({ kind: 'memory', memories: targets, reminders: linked });
      let removed = 0;
      for (const id of selected) {
        try {
          await services.memories.remove(id);
          removed += 1;
        } catch {
          // Keep going: one failed delete must not abandon the rest.
        }
      }
      await refresh();
      setConfirmBulk(null);
      exitSelection();
      toast(
        removed === selected.length
          ? `Deleted ${removed} memor${removed === 1 ? 'y' : 'ies'}.`
          : `Deleted ${removed} of ${selected.length} — the rest could not be written.`,
        removed === selected.length ? 'success' : 'error',
        removed > 0
          ? { label: 'Undo', run: () => void undoDelete(snapshot.id) }
          : undefined,
      );
    } finally {
      setBulkBusy(false);
    }
  };

  const runBulkStar = async (on: boolean) => {
    setBulkBusy(true);
    try {
      for (const id of selected) {
        await services.memories.update(id, { isImportant: on, isFavorite: on });
      }
      await refresh();
      toast(`${on ? 'Starred' : 'Unstarred'} ${selected.length} memor${selected.length === 1 ? 'y' : 'ies'}.`, 'success');
      exitSelection();
    } catch {
      toast('Only some records could be updated.', 'error');
    } finally {
      setBulkBusy(false);
    }
  };

  const commitSearch = async () => {
    if (query.trim().length >= 2) {
      await services.search.recordSearch(query);
      setRecentSearches(await services.search.listRecentSearches());
    }
  };

  const clearSearch = () => setQuery('');

  const runRecent = async (term: string) => {
    setQuery(term);
    await services.search.recordSearch(term);
    setRecentSearches(await services.search.listRecentSearches());
  };

  const clearRecents = async () => {
    await services.search.clearRecentSearches();
    setRecentSearches([]);
  };

  const resetAll = () => {
    setQuery('');
    setFilters(EMPTY_FILTERS);
  };

  return (
    <div className="screen">
      <Header title="Memories" />
      <div className="screen-body lib-body">
        {/* Hero */}
        <div className="lib-hero">
          <h2 className="lib-title">My Memories</h2>
          <p className="lib-sub">Everything worth remembering.</p>
          <div className="lib-hero-row">
            <div className="lib-stats">
              <span className="lib-count">
                <strong>{memories.length}</strong> {memories.length === 1 ? 'memory' : 'memories'}
              </span>
              {importantCount > 0 && (
                <span className="lib-count lib-count-sub">
                  <Sparkles size={12} /> {importantCount} important
                </span>
              )}
            </div>
            <Button className="lib-add" onClick={() => openAddMemory('choose')}>
              <Plus size={17} strokeWidth={2.6} /> Add memory
            </Button>
          </div>
        </div>

        {/* Search */}
        <form
          className="lib-search"
          onSubmit={(e) => {
            e.preventDefault();
            commitSearch();
          }}
        >
          <Search size={17} color="var(--text-faint)" />
          <input
            className="lib-search-input"
            placeholder="Search titles, notes, tags, links…"
            value={query}
            aria-label="Search memories"
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button type="button" className="lib-clear" onClick={clearSearch} aria-label="Clear search">
              <X size={15} />
            </button>
          )}
        </form>
        {query.trim() ? (
          <p className="lib-search-note">
            Local keyword search over the memories on this device — not AI or semantic search.
          </p>
        ) : null}

        {/* Recent searches */}
        {!query.trim() && recentSearches.length > 0 && (
          <div className="recent-searches">
            <div className="section-head">
              <h2>Recent searches</h2>
              <button onClick={clearRecents}>Clear</button>
            </div>
            <div className="chip-row">
              {recentSearches.map((term) => (
                <button key={term} className="chip" onClick={() => runRecent(term)}>
                  {term}
                </button>
              ))}
            </div>
          </div>
        )}

        {memories.length === 0 && (
          <EmptyState
            icon={<Sparkles size={28} />}
            title="Your library is empty"
            body="Save a note, a link, a document or an important date — then search, filter and organise it all here."
            action={
              <div className="empty-actions">
                <Button onClick={() => openAddMemory('choose')}>
                  <Plus size={16} /> Add your first memory
                </Button>
              </div>
            }
          />
        )}

        {/* Categories */}
        <section>
          <div className="section-head">
            <h2>Categories</h2>
            <span className="section-count">{CATEGORIES.length} shelves</span>
          </div>
          <div className="cat-grid">
            {CATEGORIES.map((c) => (
              <CategoryTile
                key={c.id}
                category={c}
                count={counts[c.id] ?? 0}
                onOpen={() => openCategory(c.id)}
              />
            ))}
          </div>
        </section>

        {/* Recently added */}
        {browsingMode && recentlyAdded.length > 0 && (
          <section>
            <div className="section-head">
              <h2>Recently added</h2>
              <button onClick={() => changeLayout('timeline')}>Timeline</button>
            </div>
            <div className="recent-row">
              {recentlyAdded.map((m) => (
                <MemoryRecentCard key={m.id} memory={m} />
              ))}
            </div>
          </section>
        )}

        {/* Toolbar */}
        {memories.length > 0 && (
        <div className="lib-toolbar">
          <div className="lib-toolbar-label">
            {query.trim() ? (
              <>
                Results <span className="lib-num">{filtered.length}</span>
              </>
            ) : (
              <>
                All memories <span className="lib-num">{filtered.length}</span>
              </>
            )}
          </div>
          <div className="lib-tools">
            <button
              className={`tool-btn ${selectMode ? 'is-on' : ''}`}
              onClick={() => (selectMode ? exitSelection() : setSelectMode(true))}
              aria-label={selectMode ? 'Exit selection' : 'Select memories'}
              aria-pressed={selectMode}
              data-testid="bulk-select-toggle"
            >
              <ListChecks size={15} />
              <span className="tool-label">{selectMode ? 'Done' : 'Select'}</span>
            </button>
            <button className="tool-btn" onClick={() => setSortOpen(true)} aria-label="Sort memories">
              <ArrowDownWideNarrow size={15} />
              <span className="tool-label">{sortLabel}</span>
            </button>
            <div className="seg" role="group" aria-label="Layout">
              <button
                className={layout === 'grid' ? 'on' : ''}
                onClick={() => changeLayout('grid')}
                aria-pressed={layout === 'grid'}
                aria-label="Grid layout"
              >
                <LayoutGrid size={15} />
              </button>
              <button
                className={layout === 'list' ? 'on' : ''}
                onClick={() => changeLayout('list')}
                aria-pressed={layout === 'list'}
                aria-label="List layout"
              >
                <Rows3 size={15} />
              </button>
              <button
                className={layout === 'timeline' ? 'on' : ''}
                onClick={() => changeLayout('timeline')}
                aria-pressed={layout === 'timeline'}
                aria-label="Timeline layout"
              >
                <CalendarDays size={15} />
              </button>
            </div>
            <button
              className={`tool-btn ${filterCount ? 'active' : ''}`}
              onClick={() => setFiltersOpen(true)}
              aria-label="Filter memories"
            >
              <SlidersHorizontal size={15} />
              {filterCount > 0 && <em className="tool-badge">{filterCount}</em>}
            </button>
          </div>
        </div>
        )}

        {/* Active filter summary */}
        {filterCount > 0 && (
          <div className="active-filters">
            {filters.categories.map((c) => (
              <button
                key={c}
                className="filter-pill"
                onClick={() =>
                  setFilters((f) => ({ ...f, categories: f.categories.filter((x) => x !== c) }))
                }
              >
                {categoryMeta(c).short} <X size={11} />
              </button>
            ))}
            {filters.sources.map((s) => (
              <button
                key={s}
                className="filter-pill"
                onClick={() => setFilters((f) => ({ ...f, sources: f.sources.filter((x) => x !== s) }))}
              >
                {SOURCE_LABELS[s]} <X size={11} />
              </button>
            ))}
            {filters.dateRange !== 'any' && (
              <button
                className="filter-pill"
                onClick={() => setFilters((f) => ({ ...f, dateRange: 'any' }))}
              >
                {DATE_RANGE_OPTIONS.find((d) => d.key === filters.dateRange)?.label} <X size={11} />
              </button>
            )}
            {filters.importantOnly && (
              <button
                className="filter-pill"
                onClick={() => setFilters((f) => ({ ...f, importantOnly: false }))}
              >
                Important <X size={11} />
              </button>
            )}
            {filters.withAttachmentsOnly && (
              <button
                className="filter-pill"
                onClick={() => setFilters((f) => ({ ...f, withAttachmentsOnly: false }))}
              >
                With attachments <X size={11} />
              </button>
            )}
            <button className="filter-pill ghost" onClick={() => setFilters(EMPTY_FILTERS)}>
              Clear filters
            </button>
          </div>
        )}

        {/* Results */}
        {memories.length === 0 ? null : filtered.length === 0 ? (
          <EmptyState
            icon={<Search size={28} />}
            title="No memories match"
            body="Try a different keyword, or clear the search and filters to see everything again."
            action={
              <div className="empty-actions">
                {query.trim() && (
                  <Button variant="secondary" onClick={clearSearch}>
                    Clear search
                  </Button>
                )}
                {filterCount > 0 && (
                  <Button variant="secondary" onClick={() => setFilters(EMPTY_FILTERS)}>
                    Clear filters
                  </Button>
                )}
                <Button variant="ghost" onClick={resetAll}>
                  Show all memories
                </Button>
              </div>
            }
          />
        ) : selectMode ? (
          <div className="bulk-list" data-testid="bulk-list">
            <div className="bulk-head">
              <span>
                {selected.length} of {filtered.length} selected
              </span>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  className="bulk-link"
                  onClick={() => setSelected(filtered.map((m) => m.id))}
                  data-testid="bulk-select-all"
                >
                  Select all
                </button>
                <button className="bulk-link" onClick={() => setSelected([])}>
                  Clear
                </button>
              </div>
            </div>
            {filtered.map((m) => {
              const on = selected.includes(m.id);
              return (
                <label key={m.id} className={`bulk-row ${on ? 'is-on' : ''}`}>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => toggleSelected(m.id)}
                    aria-label={`Select ${m.title}`}
                  />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span className="li-label">{m.title}</span>
                    <span className="search-sub">
                      {categoryMeta(m.category).short} ·{' '}
                      {new Date(m.createdAt).toLocaleDateString(undefined, {
                        day: 'numeric',
                        month: 'short',
                      })}
                      {m.isDemo ? ' · DEMO' : ''}
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        ) : layout === 'grid' ? (
          <div className="lib-grid">
            {windowed.map((m) => (
              <MemoryGridCard key={m.id} memory={m} />
            ))}
          </div>
        ) : layout === 'list' ? (
          <div className="lib-list">
            {windowed.map((m) => (
              <MemoryListCard key={m.id} memory={m} hint={hintById.get(m.id)} />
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

        {!selectMode && remaining > 0 && (
          <button
            className="search-more lib-more"
            onClick={() => setVisibleCount((count) => count + PAGE)}
            data-testid="memories-show-more"
          >
            Show {Math.min(PAGE, remaining)} more of {remaining} remaining
          </button>
        )}
        {!selectMode && remaining <= 0 && filtered.length > PAGE && (
          <p className="subtle lib-more-note">
            Showing all {filtered.length} memories.
          </p>
        )}
      </div>

      {/* Sort sheet */}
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

      {/* Filters sheet */}
      <Sheet open={filtersOpen} onClose={() => setFiltersOpen(false)} title="Filter memories">
        <div className="filter-sheet">
          <div className="filter-group">
            <h4>Category</h4>
            <div className="chip-wrap">
              {CATEGORIES.map((c) => (
                <button
                  key={c.id}
                  className={`chip ${filters.categories.includes(c.id) ? 'active' : ''}`}
                  onClick={() =>
                    setFilters((f) => ({
                      ...f,
                      categories: f.categories.includes(c.id)
                        ? f.categories.filter((x) => x !== c.id)
                        : [...f.categories, c.id],
                    }))
                  }
                >
                  {c.short}
                </button>
              ))}
            </div>
          </div>

          <div className="filter-group">
            <h4>Source</h4>
            <div className="chip-wrap">
              {SOURCE_IDS.map((s) => (
                <button
                  key={s}
                  className={`chip ${filters.sources.includes(s) ? 'active' : ''}`}
                  onClick={() =>
                    setFilters((f) => ({
                      ...f,
                      sources: f.sources.includes(s)
                        ? f.sources.filter((x) => x !== s)
                        : [...f.sources, s],
                    }))
                  }
                >
                  {SOURCE_LABELS[s]}
                </button>
              ))}
            </div>
          </div>

          <div className="filter-group">
            <h4>Date range</h4>
            <div className="chip-wrap">
              {DATE_RANGE_OPTIONS.map((d) => (
                <button
                  key={d.key}
                  className={`chip ${filters.dateRange === d.key ? 'active' : ''}`}
                  onClick={() => setFilters((f) => ({ ...f, dateRange: d.key }))}
                >
                  {d.label}
                </button>
              ))}
            </div>
          </div>

          <div className="filter-group">
            <div className="setting-row">
              <div className="sr-text">
                <h4>Important only</h4>
                <p>Only memories you starred.</p>
              </div>
              <Toggle
                on={filters.importantOnly}
                onChange={(v) => setFilters((f) => ({ ...f, importantOnly: v }))}
                label="Important only"
              />
            </div>
            <div className="setting-row">
              <div className="sr-text">
                <h4>With attachments</h4>
                <p>Photos, files or saved links.</p>
              </div>
              <Toggle
                on={filters.withAttachmentsOnly}
                onChange={(v) => setFilters((f) => ({ ...f, withAttachmentsOnly: v }))}
                label="With attachments"
              />
            </div>
          </div>

          <div className="sheet-actions">
            <Button variant="secondary" style={{ flex: 1 }} onClick={() => setFilters(EMPTY_FILTERS)}>
              Reset
            </Button>
            <Button style={{ flex: 1 }} onClick={() => setFiltersOpen(false)}>
              Show {filtered.length} {filtered.length === 1 ? 'memory' : 'memories'}
            </Button>
          </div>
        </div>
      </Sheet>

      {/* v1.3: bulk action bar — only while selecting, never destructive without a confirm */}
      {selectMode && (
        <div className="bulk-bar" role="toolbar" aria-label="Bulk actions">
          <span className="bulk-count">
            {selected.length} selected
          </span>
          <div className="bulk-actions">
            <button
              className="bulk-action"
              disabled={selected.length === 0 || bulkBusy}
              onClick={() => void runBulkStar(true)}
            >
              <Star size={14} /> Star
            </button>
            <button
              className="bulk-action"
              disabled={selected.length === 0 || bulkBusy}
              onClick={() => void runBulkStar(false)}
            >
              <Star size={14} /> Unstar
            </button>
            <button
              className="bulk-action is-danger"
              disabled={selected.length === 0 || bulkBusy}
              onClick={() => setConfirmBulk('delete')}
              data-testid="bulk-delete"
            >
              <Trash2 size={14} /> Delete
            </button>
          </div>
        </div>
      )}

      <Sheet
        open={confirmBulk === 'delete'}
        onClose={() => setConfirmBulk(null)}
        title={`Delete ${selected.length} memor${selected.length === 1 ? 'y' : 'ies'}?`}
      >
        <p className="subtle" style={{ marginBottom: 12 }}>
          This removes the selected records from this device, together with the entities, links and
          suggested facts that depended on them. Ask AI will stop citing them. It cannot be undone —
          export a backup first from Settings if you are unsure.
        </p>
        <div style={{ display: 'flex', gap: 10 }}>
          <Button variant="secondary" style={{ flex: 1 }} onClick={() => setConfirmBulk(null)}>
            Cancel
          </Button>
          <Button
            variant="danger"
            style={{ flex: 1 }}
            disabled={bulkBusy}
            onClick={() => void runBulkDelete()}
            data-testid="bulk-delete-confirm"
          >
            {bulkBusy ? 'Deleting…' : `Delete ${selected.length}`}
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
