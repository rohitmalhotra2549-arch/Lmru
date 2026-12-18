/**
 * Intelligence dashboard (v1.0).
 *
 * Five honest tabs over data the local pipeline really produced:
 *   Overview    — counts, what was indexed, upcoming dates, top entities
 *   Entities    — the entity table, correctable by the user
 *   Connections — scored relationships with their evidence
 *   Facts       — rule-based candidates, confirmable only by the user
 *   Queue       — pending / failed work with a retry
 *
 * No number on this screen is decorative: if there are no memories, everything
 * reads zero and the empty state says why.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BrainCircuit,
  ChevronRight,
  Network,
  Play,
  Plus,
  RotateCw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services, intelligenceEngine } from '../services';
import {
  aliasSuggestions as memoryAliases,
  stats as memoryStats,
  summaries as memorySummaries,
  sync as syncMemory,
} from '../services/memory';
import { Header } from '../components/chrome';
import { Button, EmptyState, Sheet } from '../components/ui';
import {
  ConfidenceBar,
  ENTITY_META,
  EntityRow,
  EntityTypeBadge,
  EvidenceList,
  FactCard,
  MethodBadge,
  RelationshipRow,
  RuleBasedNote,
  StatusBadge,
} from '../components/intelligence';
import type {
  Entity,
  EntityType,
  IntelligenceSearchHit,
  IntelligenceSummary,
  PersonalFact,
  Relationship,
} from '../types';
import type { ProcessingQueueItem } from '../services/interfaces';
import type { AliasSuggestion, DerivedSummary, SemanticStats } from '../services/memory';

type Tab = 'overview' | 'entities' | 'connections' | 'facts' | 'queue' | 'engine';

const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'entities', label: 'Entities' },
  { id: 'connections', label: 'Links' },
  { id: 'facts', label: 'Facts' },
  { id: 'queue', label: 'Queue' },
  // v2.1: the advanced memory engine — what the semantic model knows, the
  // summaries it can quote, and the entity matches awaiting a decision.
  { id: 'engine', label: 'Memory engine' },
];

const TYPE_ORDER: EntityType[] = [
  'person',
  'project',
  'product',
  'organisation',
  'brand',
  'place',
  'event',
  'date',
  'topic',
];

export default function Intelligence() {
  const { memories, goBack, openMemory, navigate, toast, refresh } = useApp();

  const [tab, setTab] = useState<Tab>('overview');
  const [summary, setSummary] = useState<IntelligenceSummary | null>(null);
  const [entities, setEntities] = useState<Entity[]>([]);
  /** v1.3: the entity table is paged — hundreds of rows otherwise render at once. */
  const ENTITY_PAGE = 40;
  const [entityPage, setEntityPage] = useState(1);
  const [relationships, setRelationships] = useState<Relationship[]>([]);
  const [facts, setFacts] = useState<PersonalFact[]>([]);
  const [queue, setQueue] = useState<ProcessingQueueItem[]>([]);
  const [upcoming, setUpcoming] = useState<
    { memoryId: string; iso: string; label: string; kind: string; context: string }[]
  >([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [typeFilter, setTypeFilter] = useState<EntityType | 'all'>('all');
  const [renameFor, setRenameFor] = useState<Entity | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [mergeFor, setMergeFor] = useState<Entity | null>(null);
  const [engine, setEngine] = useState<{
    stats: SemanticStats;
    summaries: DerivedSummary[];
    aliases: AliasSuggestion[];
  } | null>(null);
  const [deleteFor, setDeleteFor] = useState<Entity | null>(null);
  const [factEdit, setFactEdit] = useState<PersonalFact | null>(null);
  const [factDraft, setFactDraft] = useState('');
  const [addFactOpen, setAddFactOpen] = useState(false);
  const [newFact, setNewFact] = useState('');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<IntelligenceSearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);

  const load = useCallback(async () => {
    const [nextSummary, nextEntities, nextRelationships, nextFacts, nextQueue, nextUpcoming] =
      await Promise.all([
        services.analytics.summary(),
        services.entityExtraction.list(),
        services.relationships.list(),
        services.facts.list(),
        services.queue.list(),
        services.analytics.upcomingDates(5),
      ]);
    setSummary(nextSummary);
    setEntities(nextEntities);
    setRelationships(nextRelationships);
    setFacts(nextFacts);
    setQueue(nextQueue);
    setUpcoming(nextUpcoming);
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const titleOf = useCallback(
    (memoryId: string) => memories.find((m) => m.id === memoryId)?.title ?? 'Deleted memory',
    [memories],
  );

  /** Rebuild everything from the memory store, then say exactly what happened. */
  const runPipeline = async () => {
    setBusy(true);
    try {
      const result = await intelligenceEngine.refreshAll();
      await refresh();
      await load();
      // Say exactly what the run did — including "nothing needed doing".
      if (memories.length === 0) {
        toast('Nothing to process yet — add a memory first.', 'info');
      } else if (result.processed === 0 && result.removed === 0) {
        toast(
          `Index already up to date — ${result.relationships} connections scored, ${result.suggestedFacts} fact suggestions.`,
          'info',
        );
      } else {
        toast(
          `Processed ${result.processed} memor${result.processed === 1 ? 'y' : 'ies'}` +
            `${result.removed ? `, cleaned ${result.removed} stale` : ''}` +
            `${result.failed ? `, ${result.failed} failed` : ''}. ${result.relationships} connections scored.`,
          result.failed > 0 ? 'error' : 'success',
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const retryOne = async (memoryId: string) => {
    await services.queue.retry(memoryId);
    await load();
    toast('Retried that memory.', 'info');
  };

  const confirmRelationship = async (id: string) => {
    await services.relationships.confirm(id);
    await load();
    toast('Marked as related.', 'success');
  };

  const rejectRelationship = async (id: string) => {
    await services.relationships.reject(id);
    await load();
    toast('Won’t suggest that pair again.', 'info');
  };

  const saveRename = async () => {
    if (!renameFor) return;
    const updated = await services.entityExtraction.rename(renameFor.id, renameValue);
    setRenameFor(null);
    if (!updated) {
      toast('That name is empty — nothing changed.', 'error');
      return;
    }
    await load();
    toast(`Renamed to “${updated.name}”.`, 'success');
  };

  const doMerge = async (intoId: string) => {
    if (!mergeFor) return;
    const merged = await services.entityExtraction.merge(mergeFor.id, intoId);
    setMergeFor(null);
    if (!merged) {
      toast('Could not merge those entities.', 'error');
      return;
    }
    await intelligenceEngine.rebuildRelationships();
    await load();
    toast(`Merged into “${merged.name}”.`, 'success');
  };

  const doDeleteEntity = async () => {
    if (!deleteFor) return;
    await services.entityExtraction.remove(deleteFor.id);
    setDeleteFor(null);
    await intelligenceEngine.rebuildRelationships();
    await load();
    toast('Entity removed from every memory.', 'info');
  };

  const confirmFact = async (id: string) => {
    await services.facts.confirm(id);
    await load();
    toast('Saved as a confirmed personal fact.', 'success');
  };

  const rejectFact = async (id: string) => {
    await services.facts.reject(id);
    await load();
    toast('Dismissed — it won’t be suggested again.', 'info');
  };

  const removeFact = async (id: string) => {
    await services.facts.remove(id);
    await load();
    toast('Fact deleted.', 'info');
  };

  const saveFactEdit = async () => {
    if (!factEdit) return;
    const updated = await services.facts.update(factEdit.id, { statement: factDraft });
    setFactEdit(null);
    await load();
    toast(updated ? 'Fact updated.' : 'Fact no longer exists.', updated ? 'success' : 'error');
  };

  const saveNewFact = async () => {
    const statement = newFact.trim();
    if (statement.length < 3) {
      toast('Write a little more first.', 'error');
      return;
    }
    await services.facts.add({ statement, kind: 'fact' });
    setNewFact('');
    setAddFactOpen(false);
    await load();
    toast('Added to your personal facts.', 'success');
  };

  /** Real keyword search over the local index — no embeddings, no model. */
  const runSearch = async (term: string) => {
    setQuery(term);
    if (!term.trim()) {
      setHits(null);
      return;
    }
    setSearching(true);
    try {
      setHits(await services.index.search({ text: term.trim(), limit: 8 }, memories));
    } finally {
      setSearching(false);
    }
  };

  /**
   * v2.1: everything the memory engine can say about this library.
   *
   * `sync()` is what trains the semantic model (once) and keeps it current
   * incrementally; calling it from this screen is also the manual "rebuild the
   * index" control, so there is no second code path for that.
   */
  const loadEngine = useCallback(async () => {
    const source = await services.memories.list();
    const result = syncMemory({ memories: source });
    const all = memoryAliases(entitiesRef.current);
    setEngine({
      stats: memoryStats(),
      summaries: memorySummaries(result.corpus).slice(0, 6),
      aliases: all.slice(0, 5),
    });
  }, []);

  const entitiesRef = useRef<Entity[]>([]);
  entitiesRef.current = entities;

  useEffect(() => {
    if (tab === 'engine' && !engine) void loadEngine();
  }, [tab, engine, loadEngine]);

  const filteredEntities = useMemo(
    () => (typeFilter === 'all' ? entities : entities.filter((e) => e.type === typeFilter)),
    [entities, typeFilter],
  );

  // A new filter starts from the first page, not from where the last one ended.
  useEffect(() => {
    setEntityPage(1);
  }, [typeFilter]);

  // v1.3: page the table instead of rendering every row at once.
  const visibleEntities = filteredEntities.slice(0, entityPage * ENTITY_PAGE);
  const entityOverflow = filteredEntities.length - visibleEntities.length;

  const countedTypes = useMemo(() => {
    const map = new Map<EntityType, number>();
    for (const entity of entities) {
      if (entity.memoryIds.length === 0) continue;
      map.set(entity.type, (map.get(entity.type) ?? 0) + 1);
    }
    return map;
  }, [entities]);

  const pendingQueue = queue.filter((item) => item.status === 'pending');
  const failedQueue = queue.filter((item) => item.status === 'failed');
  const openRelationships = relationships.filter(
    (r) => r.method !== 'user-rejected' && memories.some((m) => m.id === r.a) && memories.some((m) => m.id === r.b),
  );
  const suggestedFacts = facts.filter((f) => f.status === 'suggested');
  const confirmedFacts = facts.filter((f) => f.status === 'confirmed');

  /* ---------------------------------------------------------------- */

  return (
    <div className="screen intel-screen">
      <Header title="Intelligence" onBack={goBack} showNotifications={false}>
        <button className="icon-btn" onClick={() => navigate('graph')} aria-label="Knowledge graph">
          <Network size={19} />
        </button>
      </Header>

      <div className="screen-body">
        <section className="src-hero">
          <span className="src-hero-icon">
            <BrainCircuit size={20} />
          </span>
          <div>
            <h2>What LMRU understood from your memories</h2>
            <p>
              Every item below was produced on this device from text you saved. This is rule-based
              processing — pattern matching, not an AI model. Nothing is uploaded.
            </p>
          </div>
        </section>

        <div className="src-tabs intel-tabs">
          {TABS.map((item) => (
            <button
              key={item.id}
              className={`src-tab ${tab === item.id ? 'on' : ''}`}
              onClick={() => setTab(item.id)}
            >
              {item.label}
              {item.id === 'queue' && pendingQueue.length + failedQueue.length > 0 && (
                <span className="intel-tab-dot">{pendingQueue.length + failedQueue.length}</span>
              )}
            </button>
          ))}
        </div>

        {loading ? (
          <p className="intel-dim">Reading local records…</p>
        ) : (
          <>
            {/* ------------------------------------------------ overview */}
            {tab === 'overview' && (
              <>
                <div className="intel-stats">
                  <Stat label="Indexed" value={summary?.indexed ?? 0} hint="Memories with a pipeline record" />
                  <Stat label="Completed" value={summary?.completed ?? 0} hint="Text read successfully" />
                  <Stat label="Pending" value={summary?.pending ?? 0} hint="Waiting to be processed" />
                  <Stat label="Failed" value={summary?.failed ?? 0} hint="Errors — retry from Queue" />
                  <Stat label="People" value={summary?.people ?? 0} hint="Person entities with memories" />
                  <Stat label="Projects" value={summary?.projects ?? 0} hint="Projects and products found" />
                </div>

                {!summary || (summary.indexed === 0 && summary.completed === 0) ? (
                  <p className="intel-dim" data-testid="intel-not-enough">
                    Not enough personal information yet. Everything on this screen is derived from
                    memories you saved — with none saved, there is nothing to understand, and nothing is
                    invented to fill the space.
                  </p>
                ) : null}

                <div className="intel-actions">
                  <Button onClick={runPipeline} disabled={busy}>
                    <Play size={15} /> {busy ? 'Processing…' : 'Process memories'}
                  </Button>
                  <Button variant="secondary" onClick={() => navigate('graph')}>
                    <Network size={15} /> Knowledge graph
                  </Button>
                </div>

                <RuleBasedNote>
                  Rule-based v1 — deterministic patterns over your own text. No AI model, no
                  embeddings, no cloud calls. Summaries stay empty because nothing generated them.
                </RuleBasedNote>

                <section className="intel-block">
                  <div className="intel-block-head">
                    <h3>Search the index</h3>
                    <span className="intel-dim">keyword, not semantic</span>
                  </div>
                  <input
                    className="input intel-search"
                    placeholder="Rahul, passport, TrainConnect…"
                    value={query}
                    onChange={(e) => void runSearch(e.target.value)}
                    aria-label="Search indexed memories"
                  />
                  {searching && <p className="intel-dim">Searching…</p>}
                  {hits && hits.length === 0 && (
                    <p className="intel-dim">
                      No indexed memory contains that word. LMRU matches words literally — it will
                      not guess a “similar meaning” result.
                    </p>
                  )}
                  {hits && hits.length > 0 && (
                    <div className="intel-list">
                      {hits.map((hit) => (
                        <button
                          key={hit.memoryId}
                          className="intel-row-main intel-row"
                          onClick={() => openMemory(hit.memoryId)}
                        >
                          <span className="intel-row-title">{titleOf(hit.memoryId)}</span>
                          <span className="intel-row-meta">
                            {hit.reasons.map((reason) => (
                              <span key={reason} className="intel-reason">
                                {reason}
                              </span>
                            ))}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </section>

                <section className="intel-block">
                  <div className="intel-block-head">
                    <h3>Suggested connections</h3>
                    <span className="intel-dim">{openRelationships.length} scored</span>
                  </div>
                  {openRelationships.length === 0 ? (
                    <p className="intel-dim">
                      Nothing connected yet. Add two memories that mention the same person or project
                      and they’ll be linked here with the evidence.
                    </p>
                  ) : (
                    openRelationships.slice(0, 3).map((relationship) => (
                      <RelationshipRow
                        key={relationship.id}
                        relationship={relationship}
                        aTitle={titleOf(relationship.a)}
                        bTitle={titleOf(relationship.b)}
                        onConfirm={() => confirmRelationship(relationship.id)}
                        onReject={() => rejectRelationship(relationship.id)}
                        onOpenA={() => openMemory(relationship.a)}
                        onOpenB={() => openMemory(relationship.b)}
                      />
                    ))
                  )}
                  {openRelationships.length > 3 && (
                    <button className="intel-more" onClick={() => setTab('connections')}>
                      See all {openRelationships.length} <ChevronRight size={14} />
                    </button>
                  )}
                </section>

                <section className="intel-block">
                  <div className="intel-block-head">
                    <h3>Upcoming dates found</h3>
                    <span className="intel-dim">{upcoming.length}</span>
                  </div>
                  {upcoming.length === 0 ? (
                    <p className="intel-dim">
                      No future dates in your memories yet. LMRU only lists dates it can read
                      literally — “next Friday” stays out.
                    </p>
                  ) : (
                    upcoming.map((row) => (
                      <button
                        key={`${row.memoryId}-${row.iso}-${row.label}`}
                        className="intel-date-row"
                        onClick={() => openMemory(row.memoryId)}
                      >
                        <span className="intel-date-iso">{row.iso}</span>
                        <span className="intel-date-body">
                          <strong>{row.label}</strong>
                          <span className="intel-date-context">
                            {row.context || titleOf(row.memoryId)}
                          </span>
                        </span>
                      </button>
                    ))
                  )}
                </section>

                <section className="intel-block">
                  <div className="intel-block-head">
                    <h3>Most mentioned</h3>
                    <span className="intel-dim">from your records</span>
                  </div>
                  {countedTypes.size === 0 ? (
                    <p className="intel-dim">
                      No entities detected yet. Names, projects and places appear here once a memory
                      mentions them.
                    </p>
                  ) : (
                    <div className="intel-type-row">
                      {TYPE_ORDER.filter((type) => countedTypes.has(type)).map((type) => (
                        <button
                          key={type}
                          className="intel-type-pill"
                          onClick={() => {
                            setTypeFilter(type);
                            setTab('entities');
                          }}
                        >
                          {ENTITY_META[type].icon} {countedTypes.get(type)} {ENTITY_META[type].label}
                        </button>
                      ))}
                    </div>
                  )}
                </section>

                <section className="intel-block">
                  <div className="intel-block-head">
                    <h3>Recently indexed</h3>
                    <span className="intel-dim">{memories.length} in library</span>
                  </div>
                  {memories.length === 0 ? (
                    <p className="intel-dim">Your library is empty — nothing to index yet.</p>
                  ) : (
                    memories.slice(0, 4).map((memory) => {
                      const record = services.processor.get(memory.id);
                      return (
                        <div key={memory.id} className="intel-row">
                          <button className="intel-row-main" onClick={() => openMemory(memory.id)}>
                            <span className="intel-row-title">{memory.title}</span>
                            <span className="intel-row-meta">
                              <StatusBadge status={record?.status ?? 'pending'} />
                              {record && <span className="intel-dim">· {record.entities.length} entities</span>}
                            </span>
                          </button>
                        </div>
                      );
                    })
                  )}
                </section>
              </>
            )}

            {/* ------------------------------------------------ entities */}
            {tab === 'entities' && (
              <>
                <div className="chip-row">
                  <button
                    className={`chip ${typeFilter === 'all' ? 'active' : ''}`}
                    onClick={() => setTypeFilter('all')}
                  >
                    All {entities.length}
                  </button>
                  {TYPE_ORDER.filter((type) => countedTypes.has(type)).map((type) => (
                    <button
                      key={type}
                      className={`chip ${typeFilter === type ? 'active' : ''}`}
                      onClick={() => setTypeFilter(type)}
                    >
                      {ENTITY_META[type].label} {countedTypes.get(type)}
                    </button>
                  ))}
                </div>

                {entities.length === 0 ? (
                  <EmptyState
                    icon={<Sparkles size={22} />}
                    title="No entities yet"
                    body="Names, projects, places and dates appear here only after a memory that mentions them is processed. Nothing is invented."
                    action={
                      <Button onClick={runPipeline} disabled={busy}>
                        <Play size={15} /> Process memories
                      </Button>
                    }
                  />
                ) : (
                  <div className="intel-list">
                    {visibleEntities.map((entity) => (
                      <EntityRow
                        key={entity.id}
                        entity={entity}
                        onOpen={() => {
                          const first = entity.memoryIds[0];
                          if (first) openMemory(first);
                        }}
                        onRename={() => {
                          setRenameFor(entity);
                          setRenameValue(entity.name);
                        }}
                        onMerge={() => setMergeFor(entity)}
                        onDelete={() => setDeleteFor(entity)}
                      />
                    ))}
                    {entityOverflow > 0 && (
                      <button
                        className="search-more"
                        onClick={() => setEntityPage((page) => page + 1)}
                        data-testid="entities-show-more"
                      >
                        Show {Math.min(ENTITY_PAGE, entityOverflow)} more of {entityOverflow} remaining
                      </button>
                    )}
                    {entityOverflow <= 0 && filteredEntities.length > ENTITY_PAGE && (
                      <p className="intel-dim">Showing all {filteredEntities.length} entities.</p>
                    )}
                  </div>
                )}
              </>
            )}

            {/* ------------------------------------------------ connections */}
            {tab === 'connections' && (
              <>
                <p className="intel-dim">
                  Connections come from shared names, projects, dates and tags. “Suggested” links are
                  pattern matches, not facts about your life — confirm or reject them.
                </p>
                {openRelationships.length === 0 ? (
                  <EmptyState
                    icon={<Network size={22} />}
                    title="No connections yet"
                    body="A connection needs two memories with something genuinely in common. LMRU won’t invent one to fill this screen."
                  />
                ) : (
                  <div className="intel-list">
                    {openRelationships.map((relationship) => (
                      <RelationshipRow
                        key={relationship.id}
                        relationship={relationship}
                        aTitle={titleOf(relationship.a)}
                        bTitle={titleOf(relationship.b)}
                        onConfirm={() => confirmRelationship(relationship.id)}
                        onReject={() => rejectRelationship(relationship.id)}
                        onOpenA={() => openMemory(relationship.a)}
                        onOpenB={() => openMemory(relationship.b)}
                      />
                    ))}
                  </div>
                )}
              </>
            )}

            {/* ------------------------------------------------ facts */}
            {tab === 'facts' && (
              <>
                <div className="intel-actions">
                  <Button variant="secondary" onClick={() => setAddFactOpen(true)}>
                    <Plus size={15} /> Add a fact yourself
                  </Button>
                </div>

                <section className="intel-block">
                  <div className="intel-block-head">
                    <h3>Awaiting your review</h3>
                    <span className="intel-dim">{suggestedFacts.length} suggested</span>
                  </div>
                  {suggestedFacts.length === 0 ? (
                    <p className="intel-dim">
                      No suggestions. A fact is only proposed when your own memories repeat something
                      — a project named twice, the same birthday said again, a stated preference.
                    </p>
                  ) : (
                    suggestedFacts.map((fact) => (
                      <FactCard
                        key={fact.id}
                        fact={fact}
                        memoriesLabel={`${fact.memoryIds.length} memor${fact.memoryIds.length === 1 ? 'y' : 'ies'}`}
                        onConfirm={() => confirmFact(fact.id)}
                        onReject={() => rejectFact(fact.id)}
                        onEdit={() => {
                          setFactEdit(fact);
                          setFactDraft(fact.statement);
                        }}
                        onDelete={() => removeFact(fact.id)}
                      />
                    ))
                  )}
                </section>

                <section className="intel-block">
                  <div className="intel-block-head">
                    <h3>Confirmed facts</h3>
                    <span className="intel-dim">{confirmedFacts.length}</span>
                  </div>
                  {confirmedFacts.length === 0 ? (
                    <p className="intel-dim">
                      Nothing confirmed yet. Only you can promote something to a fact.
                    </p>
                  ) : (
                    confirmedFacts.map((fact) => (
                      <FactCard
                        key={fact.id}
                        fact={fact}
                        memoriesLabel={
                          fact.memoryIds.length > 0
                            ? `${fact.memoryIds.length} memor${fact.memoryIds.length === 1 ? 'y' : 'ies'}`
                            : 'a fact you wrote'
                        }
                        onConfirm={() => confirmFact(fact.id)}
                        onReject={() => rejectFact(fact.id)}
                        onEdit={() => {
                          setFactEdit(fact);
                          setFactDraft(fact.statement);
                        }}
                        onDelete={() => removeFact(fact.id)}
                      />
                    ))
                  )}
                </section>
              </>
            )}

            {/* ------------------------------------------------ queue */}
            {/* ------------------------------------------------ v2.1 memory engine */}
            {tab === 'engine' && (
              <>
                <div className="intel-block-head">
                  <h3>Semantic model</h3>
                  <Button size="sm" variant="secondary" onClick={() => void loadEngine()} disabled={!engine}>
                    <RotateCw size={14} /> Refresh
                  </Button>
                </div>

                {!engine ? (
                  <p className="intel-dim">Training the local model on your records…</p>
                ) : (
                  <>
                    <div className="intel-stats">
                      <Stat label="Records learned" value={engine.stats.docs} hint="In the semantic index" />
                      <Stat label="Vocabulary" value={engine.stats.terms} hint="Terms with co-occurrence signal" />
                      <Stat label="Dimensions" value={engine.stats.dims} hint="Latent space size" />
                    </div>
                    <p className="intel-dim engine-note">{engine.stats.note}</p>
                    <p className="intel-dim engine-note">
                      Model <code>{engine.stats.model}</code> v{engine.stats.modelVersion}
                      {engine.stats.builtAt
                        ? ` · trained ${new Date(engine.stats.builtAt).toLocaleString()}`
                        : ' · not trained yet'}
                      {engine.stats.available
                        ? ' · semantic search is available and used in hybrid ranking.'
                        : ' · semantic search is unavailable, so ranking is keyword-only.'}
                    </p>

                    <div className="intel-block-head">
                      <h3>Summaries</h3>
                      <span className="intel-dim">Quoted from your records — never paraphrased</span>
                    </div>
                    {engine.summaries.length === 0 ? (
                      <p className="intel-dim">
                        No person or project has enough records to summarise yet.
                      </p>
                    ) : (
                      <div className="engine-list">
                        {engine.summaries.map((summary) => (
                          <article key={summary.id} className="engine-card" data-summary={summary.kind}>
                            <header>
                              <strong>{summary.label}</strong>
                              <span className="engine-tag">{summary.kind}</span>
                              <span className="engine-tag muted">
                                {summary.sourceCount} record{summary.sourceCount === 1 ? '' : 's'}
                              </span>
                              <span className="engine-tag muted">derived</span>
                            </header>
                            {summary.thin ? (
                              <p className="intel-dim">Records exist, but none carried a usable sentence.</p>
                            ) : (
                              <ul>
                                {summary.lines.map((line, index) => (
                                  <li key={`${summary.id}-${index}`}>
                                    “{line}”
                                    <em>
                                      {summary.citations[index]?.title}
                                      {summary.citations[index]?.dateIso
                                        ? ` · ${summary.citations[index].dateIso.slice(0, 10)}`
                                        : ''}
                                    </em>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </article>
                        ))}
                      </div>
                    )}

                    <div className="intel-block-head">
                      <h3>Possible duplicates</h3>
                      <span className="intel-dim">Suggested from shared words, never merged automatically</span>
                    </div>
                    {engine.aliases.length === 0 ? (
                      <p className="intel-dim">
                        No two entities look like the same person, project or organisation.
                      </p>
                    ) : (
                      <div className="engine-list">
                        {engine.aliases.map((suggestion) => (
                          <article key={`${suggestion.intoId}-${suggestion.fromId}`} className="engine-card">
                            <header>
                              <strong>{suggestion.intoLabel}</strong>
                              <span className="engine-tag muted">← {suggestion.fromLabel}</span>
                              <span className="engine-tag">
                                {Math.round(suggestion.confidence * 100)}% likely
                              </span>
                            </header>
                            <p className="intel-dim">{suggestion.reason}</p>
                            {suggestion.sharedMemoryIds.length > 0 && (
                              <p className="intel-dim">
                                {suggestion.sharedMemoryIds.length} record
                                {suggestion.sharedMemoryIds.length === 1 ? '' : 's'} name both.
                              </p>
                            )}
                            <div className="engine-actions">
                              <Button
                                size="sm"
                                onClick={async () => {
                                  await services.entityExtraction.merge(
                                    suggestion.fromId,
                                    suggestion.intoId,
                                  );
                                  setEngine(null);
                                  toast(`Merged into ${suggestion.intoLabel}.`, 'success');
                                  await load();
                                }}
                              >
                                Same entity — merge
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() =>
                                  setEngine((current) =>
                                    current
                                      ? {
                                          ...current,
                                          aliases: current.aliases.filter(
                                            (row) => row.fromId !== suggestion.fromId,
                                          ),
                                        }
                                      : current,
                                  )
                                }
                              >
                                Not the same
                              </Button>
                            </div>
                          </article>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </>
            )}

            {tab === 'queue' && (
              <>
                <div className="intel-block-head">
                  <h3>Processing queue</h3>
                  <Button size="sm" variant="secondary" onClick={runPipeline} disabled={busy}>
                    <RotateCw size={14} /> {busy ? 'Working…' : 'Retry all'}
                  </Button>
                </div>

                {queue.length === 0 ? (
                  <EmptyState
                    icon={<Search size={22} />}
                    title="Queue is clear"
                    body="Every memory has an up-to-date index record. New captures and edits appear here automatically."
                  />
                ) : (
                  <div className="intel-list">
                    {[...failedQueue, ...pendingQueue].map((item) => (
                      <div key={item.memoryId} className="intel-row">
                        <button className="intel-row-main" onClick={() => openMemory(item.memoryId)}>
                          <span className="intel-row-title">{item.title}</span>
                          <span className="intel-row-meta">
                            <StatusBadge status={item.status} />
                            <span className="intel-dim">· {item.reason}</span>
                            {item.attempts > 0 && <span className="intel-dim">· {item.attempts} attempts</span>}
                          </span>
                          {item.error && (
                            <span className="intel-row-note intel-row-error">
                              <AlertTriangle size={12} /> {item.error}
                            </span>
                          )}
                        </button>
                        <button
                          className="icon-btn"
                          onClick={() => retryOne(item.memoryId)}
                          aria-label={`Retry ${item.title}`}
                        >
                          <RotateCw size={16} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                <RuleBasedNote>
                  The queue is derived from stored records, not a fake progress bar: pending means
                  “no up-to-date record”, failed means the last run threw an error.
                </RuleBasedNote>
              </>
            )}
          </>
        )}
      </div>

      {/* ---------------------------------------------------- sheets */}
      <Sheet open={Boolean(renameFor)} onClose={() => setRenameFor(null)} title="Rename entity">
        <p className="intel-dim" style={{ marginBottom: 12 }}>
          Fixing a name keeps a note that it was edited by you, so it’s never overwritten by a later
          rule-based pass.
        </p>
        <div className="field">
          <label htmlFor="entity-name">Name</label>
          <input
            id="entity-name"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            autoFocus
          />
        </div>
        <div className="sheet-actions">
          <Button onClick={saveRename}>Save name</Button>
        </div>
      </Sheet>

      <Sheet open={Boolean(mergeFor)} onClose={() => setMergeFor(null)} title="Merge duplicate">
        <p className="intel-dim" style={{ marginBottom: 12 }}>
          Pick the entity to keep. Mentions of “{mergeFor?.name}” move across, and the duplicate is
          deleted.
        </p>
        <div className="intel-list">
          {entities
            .filter((e) => mergeFor && e.id !== mergeFor.id && e.type === mergeFor.type)
            .map((e) => (
              <button key={e.id} className="intel-row-main" onClick={() => doMerge(e.id)}>
                <span className="intel-row-title">{e.name}</span>
                <span className="intel-row-meta intel-dim">{e.memoryIds.length} memories</span>
              </button>
            ))}
          {entities.filter((e) => mergeFor && e.id !== mergeFor.id && e.type === mergeFor.type).length === 0 && (
            <p className="intel-dim">No other {mergeFor ? ENTITY_META[mergeFor.type].label.toLowerCase() : ''} entities to merge with.</p>
          )}
        </div>
      </Sheet>

      <Sheet open={Boolean(deleteFor)} onClose={() => setDeleteFor(null)} title="Delete entity">
        <p className="intel-dim" style={{ marginBottom: 14 }}>
          “{deleteFor?.name}” will be removed from every memory and from the knowledge graph. The
          memories themselves are untouched.
        </p>
        <div className="sheet-actions">
          <Button variant="danger" onClick={doDeleteEntity}>
            <Trash2 size={15} /> Delete entity
          </Button>
        </div>
      </Sheet>

      <Sheet open={Boolean(factEdit)} onClose={() => setFactEdit(null)} title="Edit fact">
        <div className="field">
          <label htmlFor="fact-statement">Statement</label>
          <textarea
            id="fact-statement"
            rows={3}
            value={factDraft}
            onChange={(e) => setFactDraft(e.target.value)}
            autoFocus
          />
        </div>
        <div className="sheet-actions">
          <Button onClick={saveFactEdit}>Save</Button>
        </div>
      </Sheet>

      <Sheet open={addFactOpen} onClose={() => setAddFactOpen(false)} title="Add a fact">
        <p className="intel-dim" style={{ marginBottom: 12 }}>
          Facts you write are marked as yours, with no supporting memory — nothing else can create
          one.
        </p>
        <div className="field">
          <label htmlFor="new-fact">Statement</label>
          <textarea
            id="new-fact"
            rows={3}
            placeholder="e.g. I work from home on Fridays"
            value={newFact}
            onChange={(e) => setNewFact(e.target.value)}
            autoFocus
          />
        </div>
        <div className="sheet-actions">
          <Button onClick={saveNewFact}>Add fact</Button>
        </div>
      </Sheet>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: number; hint: string }) {
  return (
    <div className="intel-stat" title={hint}>
      <strong>{value}</strong>
      <span>{label}</span>
    </div>
  );
}

/* Kept exported for the graph screen's entity chips. */
export { EntityTypeBadge, ConfidenceBar, EvidenceList, MethodBadge };
