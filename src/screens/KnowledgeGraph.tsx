/**
 * Knowledge Graph (v1.0).
 *
 * Every node is a real memory or a real entity from the intelligence records, and
 * every edge either quotes the sentence an entity was found in or names the
 * signal two memories share. The graph is empty until the pipeline has something
 * true to draw — there are no placeholder nodes.
 *
 * Interaction: drag to pan, pinch or wheel to zoom, tap a node to inspect it, tap
 * an edge to see why two records are connected and remove it if it is wrong.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  Crosshair,
  Minus,
  Network,
  Plus,
  Search,
  Trash2,
  ZoomIn,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Header } from '../components/chrome';
import { Button, EmptyState } from '../components/ui';
import { EntityChip, EntityTypeBadge, MethodBadge, RuleBasedNote } from '../components/intelligence';
import type { EntityType, GraphData, GraphEdge, GraphNode } from '../types';

const SIZE = 1000;
const CENTER = SIZE / 2;
const MEMORY_RING = 195;
const ENTITY_RING = 395;

const FILTER_TYPES: (EntityType | 'memory')[] = [
  'memory',
  'person',
  'project',
  'product',
  'organisation',
  'place',
  'event',
  'date',
  'topic',
];

const TYPE_COLOR: Record<string, string> = {
  memory: '#4f7cff',
  person: '#7aa2ff',
  organisation: '#9b8cff',
  brand: '#c084fc',
  place: '#34d399',
  product: '#fbbf24',
  project: '#4f7cff',
  event: '#f472b6',
  date: '#22d3ee',
  topic: '#94a3b8',
};

interface Positioned extends GraphNode {
  x: number;
  y: number;
}

/**
 * Deterministic anchored layout (v1.3).
 *
 * The old picture was two fixed circles: every memory on one ring, every entity
 * on another, alphabetical — so clusters of related records looked identical to
 * unrelated ones. Now:
 *
 *   · memories sit on the inner ring, busiest first (most entities/links), so the
 *     densest part of the graph is where the eye lands;
 *   · each entity is anchored to the memory it appears in most, and parked near
 *     that memory at a radius that grows with its own degree;
 *   · a small deterministic offset (derived from the id, not Math.random) keeps
 *     neighbours from overlapping, and the same graph always looks the same.
 */
function layout(graph: GraphData): Positioned[] {
  const memoryNodes = graph.nodes.filter((n) => n.kind === 'memory');
  const entityNodes = graph.nodes.filter((n) => n.kind !== 'memory');

  const degree = new Map<string, number>();
  for (const edge of graph.edges) {
    degree.set(edge.from, (degree.get(edge.from) ?? 0) + 1);
    degree.set(edge.to, (degree.get(edge.to) ?? 0) + 1);
  }

  const memories = [...memoryNodes].sort((a, b) => {
    const byDegree = (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0);
    return byDegree !== 0 ? byDegree : a.label.localeCompare(b.label);
  });

  const memoryAngle = new Map<string, number>();
  const placed: Positioned[] = [];

  memories.forEach((node, index) => {
    const angle = (index / Math.max(1, memories.length)) * Math.PI * 2 - Math.PI / 2;
    memoryAngle.set(node.id, angle);
    placed.push({
      ...node,
      x: CENTER + Math.cos(angle) * MEMORY_RING,
      y: CENTER + Math.sin(angle) * MEMORY_RING,
    });
  });

  /** Stable pseudo-random in [0,1) from a string — no Math.random in layout. */
  const noise = (id: string, salt = 0): number => {
    let hash = 2166136261 ^ salt;
    for (let i = 0; i < id.length; i += 1) {
      hash ^= id.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return ((hash >>> 0) % 1000) / 1000;
  };

  // Which memory each entity is anchored to: the one it shares the most edges with.
  const anchorVotes = new Map<string, Map<string, number>>();
  for (const edge of graph.edges) {
    const entityId = memoryAngle.has(edge.from) ? edge.to : edge.from;
    const memoryId = memoryAngle.has(edge.from) ? edge.from : edge.to;
    if (!memoryAngle.has(memoryId) || memoryAngle.has(entityId)) continue;
    const votes = anchorVotes.get(entityId) ?? new Map<string, number>();
    votes.set(memoryId, (votes.get(memoryId) ?? 0) + 1);
    anchorVotes.set(entityId, votes);
  }

  const ringPressure = new Map<number, number>();
  const sortedEntities = [...entityNodes].sort(
    (a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) || a.label.localeCompare(b.label),
  );

  for (const node of sortedEntities) {
    const votes = anchorVotes.get(node.id);
    const anchorId = votes
      ? [...votes.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0][0]
      : null;

    // No anchor: outside the memory ring, evenly spread by type then name.
    const baseAngle = anchorId
      ? memoryAngle.get(anchorId)!
      : (sortedEntities.indexOf(node) / Math.max(1, sortedEntities.length)) * Math.PI * 2 - Math.PI / 2;

    // Entities anchored to the same memory fan out around it instead of stacking.
    const slotKey = anchorId ? hashKey(anchorId) : -1;
    const slot = ringPressure.get(slotKey) ?? 0;
    ringPressure.set(slotKey, slot + 1);

    const fan = (slot % 6) * 0.09 - 0.225;
    const layer = Math.floor(slot / 6);
    const drift = (noise(node.id, 1) - 0.5) * 0.12;
    const angle = baseAngle + fan + drift;

    const radius =
      (anchorId ? MEMORY_RING + 105 : ENTITY_RING) +
      layer * 42 +
      Math.min(45, (degree.get(node.id) ?? 1) * 4);

    placed.push({
      ...node,
      x: CENTER + Math.cos(angle) * Math.min(radius, SIZE / 2 - 34),
      y: CENTER + Math.sin(angle) * Math.min(radius, SIZE / 2 - 34),
    });
  }

  return placed;
}

/** Small integer key for a string, used only to group fan-out slots. */
function hashKey(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 997;
}

export default function KnowledgeGraph() {
  const { memories, goBack, openMemory, openIntelligence, toast } = useApp();

  const [graph, setGraph] = useState<GraphData>({ nodes: [], edges: [] });
  const [loading, setLoading] = useState(true);
  const [enabled, setEnabled] = useState<(EntityType | 'memory')[]>(FILTER_TYPES);
  const [selected, setSelected] = useState<string | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);

  const [scale, setScale] = useState(0.9);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const dragRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const pinchRef = useRef<{ dist: number; scale: number } | null>(null);

  const load = useCallback(async () => {
    setGraph(await services.graph.build());
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const nodes = useMemo(() => layout(graph), [graph]);
  const nodeById = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const titleOf = useCallback(
    (memoryId: string) => memories.find((m) => m.id === memoryId)?.title ?? 'Deleted memory',
    [memories],
  );

  const visible = useMemo(() => {
    const allowed = new Set(enabled);
    const shown = nodes.filter((n) => allowed.has(n.kind as EntityType | 'memory'));
    const ids = new Set(shown.map((n) => n.id));
    return { nodes: shown, edges: graph.edges.filter((e) => ids.has(e.from) && ids.has(e.to)) };
  }, [nodes, graph.edges, enabled]);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const node of nodes) map.set(node.kind, (map.get(node.kind) ?? 0) + 1);
    return map;
  }, [nodes]);

  const selectedNode = selected ? nodeById.get(selected) : undefined;
  const selectedEdgeObj = selectedEdge ? graph.edges.find((e) => e.id === selectedEdge) : undefined;

  const connectionsFor = useCallback(
    (nodeId: string): GraphEdge[] =>
      graph.edges.filter((edge) => edge.from === nodeId || edge.to === nodeId),
    [graph.edges],
  );

  const removeEdge = async (edge: GraphEdge) => {
    if (edge.relationshipId) {
      await services.relationships.reject(edge.relationshipId);
      toast('Connection removed and won’t be suggested again.', 'info');
    } else if (edge.entityId) {
      // A mention edge is evidence from the record itself; removing it means
      // editing the memory, which LMRU never does silently.
      toast('Entity mentions come from the memory’s own text — edit the memory to change it.', 'info');
      return;
    }
    setSelectedEdge(null);
    await load();
  };

  const removeRelationship = async (id: string) => {
    await services.relationships.reject(id);
    await load();
    toast('Connection removed.', 'info');
  };

  /* ---------------- pan & zoom ---------------- */

  const onPointerDown = (event: React.PointerEvent<SVGSVGElement>) => {
    (event.target as Element).setPointerCapture?.(event.pointerId);
    dragRef.current = { x: event.clientX, y: event.clientY, ox: offset.x, oy: offset.y };
  };

  const onPointerMove = (event: React.PointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    setOffset({ x: drag.ox + dx * 2.2, y: drag.oy + dy * 2.2 });
  };

  const endDrag = () => {
    dragRef.current = null;
    pinchRef.current = null;
  };

  const onWheel = (event: React.WheelEvent<SVGSVGElement>) => {
    event.preventDefault();
    setScale((current) => clamp(current - event.deltaY * 0.0012, 0.45, 2.6));
  };

  const onTouchStart = (event: React.TouchEvent<SVGSVGElement>) => {
    if (event.touches.length !== 2) return;
    const [a, b] = [event.touches[0], event.touches[1]];
    pinchRef.current = { dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), scale };
  };

  const onTouchMove = (event: React.TouchEvent<SVGSVGElement>) => {
    const pinch = pinchRef.current;
    if (!pinch || event.touches.length !== 2) return;
    const [a, b] = [event.touches[0], event.touches[1]];
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    setScale(clamp(pinch.scale * (dist / pinch.dist), 0.45, 2.6));
  };

  const resetView = () => {
    setScale(0.9);
    setOffset({ x: 0, y: 0 });
  };

  /* ---------------- render ---------------- */

  return (
    <div className="screen graph-screen">
      <Header title="Knowledge graph" onBack={goBack} showNotifications={false}>
        <button className="icon-btn" onClick={resetView} aria-label="Reset view">
          <Crosshair size={19} />
        </button>
      </Header>

      <div className="screen-body">
        {loading ? (
          <p className="intel-dim">Reading your records…</p>
        ) : nodes.length === 0 ? (
          <EmptyState
            icon={<Network size={22} />}
            title="Nothing to graph yet"
            body="The graph only draws connections that exist in your memories. Save a memory with a person or a project in it, then process it from the Intelligence screen."
            action={
              <Button onClick={openIntelligence}>
                <Search size={15} /> Go to Intelligence
              </Button>
            }
          />
        ) : (
          <>
            {graph.truncated && (
              <p className="intel-dim" data-testid="graph-truncated" style={{ marginBottom: 8 }}>
                Showing the {graph.truncated.memoriesShown} most-connected of{' '}
                {graph.truncated.memoriesTotal} processed memories, and{' '}
                {graph.truncated.entitiesShown} of {graph.truncated.entitiesTotal} entities. The rest
                are still in your library — this is a rendering cap, not a limit on what was saved.
              </p>
            )}
            <div className="chip-row">
              {FILTER_TYPES.filter((type) => counts.has(type)).map((type) => {
                const on = enabled.includes(type);
                return (
                  <button
                    key={type}
                    className={`chip graph-filter ${on ? 'on' : ''}`}
                    onClick={() =>
                      setEnabled((current) =>
                        current.includes(type) ? current.filter((t) => t !== type) : [...current, type],
                      )
                    }
                  >
                    {type === 'memory' ? 'Memories' : type} {counts.get(type)}
                  </button>
                );
              })}
            </div>

            <div className="graph-stage">
              <svg
                viewBox={`0 0 ${SIZE} ${SIZE}`}
                className="graph-svg"
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={endDrag}
                onPointerLeave={endDrag}
                onWheel={onWheel}
                onTouchStart={onTouchStart}
                onTouchMove={onTouchMove}
                onTouchEnd={endDrag}
                role="img"
                aria-label="Knowledge graph of memories and entities"
              >
                <g transform={`translate(${offset.x} ${offset.y}) scale(${scale})`}>
                  {visible.edges.map((edge) => {
                    const from = nodeById.get(edge.from);
                    const to = nodeById.get(edge.to);
                    if (!from || !to) return null;
                    const isMemoryLink = from.kind === 'memory' && to.kind === 'memory';
                    const active = selectedEdge === edge.id || selected === edge.from || selected === edge.to;
                    const pick = (event: React.MouseEvent) => {
                      event.stopPropagation();
                      setSelectedEdge(edge.id);
                      setSelected(null);
                    };
                    return (
                      <g key={edge.id}>
                        {/* Wide invisible stroke: a 1px line is impossible to tap on a phone. */}
                        <line
                          x1={from.x}
                          y1={from.y}
                          x2={to.x}
                          y2={to.y}
                          className="graph-edge-hit"
                          onClick={pick}
                        />
                        <line
                          x1={from.x}
                          y1={from.y}
                          x2={to.x}
                          y2={to.y}
                          className={`graph-edge ${isMemoryLink ? 'graph-edge-rel' : ''} ${active ? 'on' : ''}`}
                          strokeWidth={isMemoryLink ? 1 + edge.score / 60 : 1}
                          onClick={pick}
                        />
                      </g>
                    );
                  })}

                  {visible.nodes.map((node) => {
                    const isMemory = node.kind === 'memory';
                    const color = TYPE_COLOR[node.kind] ?? '#94a3b8';
                    const radius = isMemory ? 13 : 9 + Math.min(6, node.weight);
                    const isSelected = selected === node.id;
                    return (
                      <g
                        key={node.id}
                        transform={`translate(${node.x} ${node.y})`}
                        className={`graph-node ${isSelected ? 'on' : ''}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelected(node.id);
                          setSelectedEdge(null);
                        }}
                        role="button"
                        tabIndex={0}
                        aria-label={`${node.kind}: ${node.label}`}
                      >
                        <circle r={radius + 8} fill={color} opacity={isSelected ? 0.22 : 0.1} />
                        <circle r={radius} fill={isMemory ? '#1b2544' : '#0e1730'} stroke={color} strokeWidth={isSelected ? 2.6 : 1.6} />
                        {isMemory && <circle r={4} fill={color} />}
                        <text
                          className="graph-label"
                          y={radius + 16}
                          textAnchor="middle"
                          fill={isSelected ? '#e9edf7' : '#9aa6c4'}
                        >
                          {trim(node.label, isMemory ? 18 : 16)}
                        </text>
                      </g>
                    );
                  })}
                </g>
              </svg>

              <div className="graph-controls">
                <button className="graph-ctrl" onClick={() => setScale((s) => clamp(s + 0.18, 0.45, 2.6))} aria-label="Zoom in">
                  <Plus size={16} />
                </button>
                <button className="graph-ctrl" onClick={() => setScale((s) => clamp(s - 0.18, 0.45, 2.6))} aria-label="Zoom out">
                  <Minus size={16} />
                </button>
                <button className="graph-ctrl" onClick={resetView} aria-label="Fit graph">
                  <ZoomIn size={16} />
                </button>
              </div>
            </div>

            <p className="graph-hint">
              Drag to pan · pinch or scroll to zoom · tap a node or a line for details
            </p>

            {/* -------- selection panel -------- */}
            {selectedEdgeObj && (
              <section className="card intel-panel">
                <div className="intel-panel-head">
                  <MethodBadge method={selectedEdgeObj.method ?? 'extracted'} />
                  <span className="intel-dim">{selectedEdgeObj.label}</span>
                  {typeof selectedEdgeObj.score === 'number' && (
                    <span className="intel-rel-score">{selectedEdgeObj.score}%</span>
                  )}
                </div>
                <p className="intel-panel-title">
                  {titleOf(selectedEdgeObj.from) === 'Deleted memory'
                    ? nodeById.get(selectedEdgeObj.from)?.label
                    : titleOf(selectedEdgeObj.from)}
                  <ChevronRight size={14} />
                  {titleOf(selectedEdgeObj.to) === 'Deleted memory'
                    ? nodeById.get(selectedEdgeObj.to)?.label
                    : titleOf(selectedEdgeObj.to)}
                </p>
                <p className="intel-panel-sub">Why they’re connected</p>
                <ul className="intel-evidence">
                  {selectedEdgeObj.evidence.map((line) => (
                    <li key={line}>
                      <span className="intel-evidence-dot" />
                      {line}
                    </li>
                  ))}
                </ul>
                <div className="intel-rel-actions">
                  {selectedEdgeObj.relationshipId && nodeById.get(selectedEdgeObj.from)?.kind === 'memory' && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => openMemory(selectedEdgeObj.from)}
                    >
                      Open first memory
                    </Button>
                  )}
                  {selectedEdgeObj.relationshipId && (
                    <Button size="sm" variant="ghost" onClick={() => removeEdge(selectedEdgeObj)}>
                      <Trash2 size={14} /> Not related
                    </Button>
                  )}
                </div>
              </section>
            )}

            {selectedNode && !selectedEdgeObj && (
              <section className="card intel-panel">
                <div className="intel-panel-head">
                  {selectedNode.kind === 'memory' ? (
                    <span className="badge badge-blue">Memory</span>
                  ) : (
                    <EntityTypeBadge type={selectedNode.kind as EntityType} />
                  )}
                  <span className="intel-dim">{selectedNode.detail}</span>
                </div>
                <p className="intel-panel-title">{selectedNode.label}</p>

                {selectedNode.kind === 'memory' && (
                  <>
                    <div className="intel-panel-chips">
                      {connectionsFor(selectedNode.id)
                        .filter((edge) => nodeById.get(edge.to)?.kind !== 'memory')
                        .map((edge) => {
                          const entity = nodeById.get(edge.to);
                          if (!entity) return null;
                          return (
                            <EntityChip
                              key={edge.id}
                              entity={{ name: entity.label, type: entity.kind as EntityType }}
                              onClick={() => setSelected(entity.id)}
                            />
                          );
                        })}
                    </div>
                    <div className="intel-rel-actions">
                      <Button size="sm" onClick={() => openMemory(selectedNode.id)}>
                        Open memory
                      </Button>
                    </div>
                  </>
                )}

                {selectedNode.kind !== 'memory' && (
                  <>
                    <p className="intel-panel-sub">Memories that mention it</p>
                    <div className="intel-list">
                      {connectionsFor(selectedNode.id)
                        .filter((edge) => nodeById.get(edge.from)?.kind === 'memory')
                        .map((edge) => (
                          <button
                            key={edge.id}
                            className="intel-row-main"
                            onClick={() => openMemory(edge.from)}
                          >
                            <span className="intel-row-title">{titleOf(edge.from)}</span>
                            <span className="intel-row-note">{edge.evidence[0]}</span>
                          </button>
                        ))}
                    </div>
                  </>
                )}

                <p className="intel-panel-sub">Connections</p>
                {connectionsFor(selectedNode.id).filter((edge) => nodeById.get(edge.to)?.kind === 'memory' && nodeById.get(edge.from)?.kind === 'memory').length === 0 ? (
                  <p className="intel-dim">No memory-to-memory connections for this node yet.</p>
                ) : (
                  <div className="intel-list">
                    {connectionsFor(selectedNode.id)
                      .filter(
                        (edge) =>
                          nodeById.get(edge.from)?.kind === 'memory' &&
                          nodeById.get(edge.to)?.kind === 'memory',
                      )
                      .map((edge) => {
                        const other = edge.from === selectedNode.id ? edge.to : edge.from;
                        return (
                          <div key={edge.id} className="intel-row">
                            <button className="intel-row-main" onClick={() => setSelectedEdge(edge.id)}>
                              <span className="intel-row-title">{titleOf(other)}</span>
                              <span className="intel-row-note">
                                {edge.label} · {edge.evidence.join(' · ')}
                              </span>
                            </button>
                            {edge.relationshipId && (
                              <button
                                className="icon-btn"
                                aria-label="Remove connection"
                                onClick={() => removeRelationship(edge.relationshipId!)}
                              >
                                <Trash2 size={15} />
                              </button>
                            )}
                          </div>
                        );
                      })}
                  </div>
                )}
              </section>
            )}

            <RuleBasedNote>
              Edges come from two things only: an entity found in a memory’s own text, or a scored
              signal between two memories. Removing a connection rejects it for good.
            </RuleBasedNote>
          </>
        )}
      </div>
    </div>
  );
}

function trim(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}
