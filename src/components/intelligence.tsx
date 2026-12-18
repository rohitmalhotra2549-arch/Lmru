/**
 * Intelligence UI pieces.
 *
 * Shared between the Intelligence dashboard and the Knowledge Graph screen so
 * both label things identically. Every badge here reports a stored fact:
 * a pipeline status, a relationship method, an entity type. Nothing is invented
 * for display.
 */

import type { ReactNode } from 'react';
import {
  Boxes,
  Building2,
  CalendarDays,
  Check,
  Flag,
  FolderKanban,
  Hash,
  Link2,
  MapPin,
  Package,
  RotateCw,
  Tag,
  Trash2,
  User,
  X,
} from 'lucide-react';
import type {
  Entity,
  EntityType,
  MemoryIntelligence,
  PersonalFact,
  ProcessingStatus,
  Relationship,
  RelationshipMethod,
} from '../types';

/* ---------------------------------------------------------------- */
/* Entity types                                                      */
/* ---------------------------------------------------------------- */

export const ENTITY_META: Record<EntityType, { label: string; icon: ReactNode; color: string }> = {
  person: { label: 'Person', icon: <User size={13} />, color: '#7aa2ff' },
  organisation: { label: 'Organisation', icon: <Building2 size={13} />, color: '#9b8cff' },
  brand: { label: 'Brand', icon: <Tag size={13} />, color: '#c084fc' },
  place: { label: 'Place', icon: <MapPin size={13} />, color: '#34d399' },
  product: { label: 'Product', icon: <Package size={13} />, color: '#fbbf24' },
  project: { label: 'Project', icon: <FolderKanban size={13} />, color: '#4f7cff' },
  event: { label: 'Event', icon: <Flag size={13} />, color: '#f472b6' },
  date: { label: 'Date', icon: <CalendarDays size={13} />, color: '#22d3ee' },
  topic: { label: 'Topic', icon: <Hash size={13} />, color: '#94a3b8' },
};

export function EntityTypeBadge({ type }: { type: EntityType }) {
  const meta = ENTITY_META[type];
  return (
    <span className="badge intel-badge" style={{ color: meta.color, borderColor: `${meta.color}55` }}>
      {meta.icon}
      {meta.label}
    </span>
  );
}

export function EntityChip({
  entity,
  onClick,
}: {
  entity: { name: string; type: EntityType };
  onClick?: () => void;
}) {
  const meta = ENTITY_META[entity.type];
  return (
    <button
      type="button"
      className="intel-chip"
      onClick={onClick}
      disabled={!onClick}
      style={{ color: meta.color, borderColor: `${meta.color}44` }}
    >
      {meta.icon}
      <span>{entity.name}</span>
    </button>
  );
}

/* ---------------------------------------------------------------- */
/* Pipeline status                                                   */
/* ---------------------------------------------------------------- */

export const STATUS_META: Record<ProcessingStatus, { label: string; className: string; hint: string }> = {
  pending: { label: 'Pending', className: 'badge-muted', hint: 'Queued for the local pipeline' },
  processing: { label: 'Processing', className: 'badge-blue', hint: 'Currently running' },
  done: { label: 'Done', className: 'badge-success', hint: 'Text read and indexed' },
  partial: { label: 'Partial', className: 'badge-warning', hint: 'Indexed, but some content could not be read' },
  unsupported: { label: 'Unsupported', className: 'badge-muted', hint: 'No readable text in this record' },
  failed: { label: 'Failed', className: 'badge-danger', hint: 'Processing threw an error — retry available' },
};

export function StatusBadge({ status }: { status: ProcessingStatus }) {
  const meta = STATUS_META[status];
  return (
    <span className={`badge ${meta.className}`} title={meta.hint}>
      {meta.label}
    </span>
  );
}

export const METHOD_META: Record<RelationshipMethod, { label: string; className: string }> = {
  extracted: { label: 'Matched', className: 'badge-blue' },
  inferred: { label: 'Suggested', className: 'badge-warning' },
  'user-confirmed': { label: 'Confirmed', className: 'badge-success' },
  'user-rejected': { label: 'Rejected', className: 'badge-muted' },
};

export function MethodBadge({ method }: { method: RelationshipMethod }) {
  const meta = METHOD_META[method];
  return <span className={`badge ${meta.className}`}>{meta.label}</span>;
}

/* ---------------------------------------------------------------- */
/* Small building blocks                                             */
/* ---------------------------------------------------------------- */

export function ConfidenceBar({ value, label }: { value: number; label?: string }) {
  return (
    <div className="intel-conf">
      <div className="intel-conf-track">
        <div className="intel-conf-fill" style={{ width: `${Math.max(4, Math.min(100, value))}%` }} />
      </div>
      <span>
        {label ?? 'Confidence'} {value}%
      </span>
    </div>
  );
}

export function EvidenceList({ evidence }: { evidence: string[] }) {
  if (evidence.length === 0) return null;
  return (
    <ul className="intel-evidence">
      {evidence.map((line) => (
        <li key={line}>
          <span className="intel-evidence-dot" />
          {line}
        </li>
      ))}
    </ul>
  );
}

export function RuleBasedNote({ children }: { children: ReactNode }) {
  return (
    <p className="intel-rule-note">
      <Boxes size={13} />
      <span>{children}</span>
    </p>
  );
}

/* ---------------------------------------------------------------- */
/* Rows & cards                                                      */
/* ---------------------------------------------------------------- */

export function IndexedMemoryRow({
  title,
  status,
  record,
  onOpen,
  onRetry,
}: {
  title: string;
  status: ProcessingStatus;
  record?: MemoryIntelligence;
  onOpen: () => void;
  onRetry?: () => void;
}) {
  const entities = record?.entities.filter((e) => e.type !== 'topic').slice(0, 3) ?? [];
  return (
    <div className="intel-row">
      <button type="button" className="intel-row-main" onClick={onOpen}>
        <span className="intel-row-title">{title}</span>
        <span className="intel-row-meta">
          <StatusBadge status={status} />
          {record?.category && <span className="intel-dim">· {record.category}</span>}
          {record && record.dates.length > 0 && <span className="intel-dim">· {record.dates.length} date(s)</span>}
        </span>
        {entities.length > 0 && (
          <span className="intel-row-chips">
            {entities.map((entity) => (
              <EntityChip key={entity.entityId} entity={entity} />
            ))}
          </span>
        )}
        {record?.notes.length ? (
          <span className="intel-row-note">{record.notes[0]}</span>
        ) : null}
      </button>
      {status === 'failed' && onRetry && (
        <button type="button" className="icon-btn" onClick={onRetry} aria-label={`Retry ${title}`}>
          <RotateCw size={16} />
        </button>
      )}
    </div>
  );
}

export function EntityRow({
  entity,
  onOpen,
  onRename,
  onMerge,
  onDelete,
}: {
  entity: Entity;
  onOpen: () => void;
  onRename: () => void;
  onMerge: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="intel-row">
      <button type="button" className="intel-row-main" onClick={onOpen}>
        <span className="intel-entity-head">
          <span className="intel-entity-name">{entity.name}</span>
          <EntityTypeBadge type={entity.type} />
          {entity.verified && <span className="badge badge-success">Edited by you</span>}
        </span>
        <span className="intel-row-meta">
          <span className="intel-dim">
            {entity.memoryIds.length} memor{entity.memoryIds.length === 1 ? 'y' : 'ies'}
          </span>
          {entity.aliases.length > 0 && (
            <span className="intel-dim">· also seen as {entity.aliases.slice(0, 2).join(', ')}</span>
          )}
        </span>
      </button>
      <div className="intel-row-actions">
        <button type="button" className="icon-btn" onClick={onRename} aria-label={`Rename ${entity.name}`}>
          <Tag size={15} />
        </button>
        <button type="button" className="icon-btn" onClick={onMerge} aria-label={`Merge ${entity.name}`}>
          <Link2 size={15} />
        </button>
        <button type="button" className="icon-btn danger" onClick={onDelete} aria-label={`Delete ${entity.name}`}>
          <Trash2 size={15} />
        </button>
      </div>
    </div>
  );
}

export function RelationshipRow({
  relationship,
  aTitle,
  bTitle,
  onConfirm,
  onReject,
  onOpenA,
  onOpenB,
}: {
  relationship: Relationship;
  aTitle: string;
  bTitle: string;
  onConfirm: () => void;
  onReject: () => void;
  onOpenA: () => void;
  onOpenB: () => void;
}) {
  return (
    <div className="intel-rel">
      <div className="intel-rel-head">
        <MethodBadge method={relationship.method} />
        <span className="intel-dim">{relationship.type.replace('shared-', 'same ').replace('similar-text', 'similar wording')}</span>
        <span className="intel-rel-score">{relationship.score}%</span>
      </div>
      <button type="button" className="intel-rel-link" onClick={onOpenA}>
        {aTitle}
      </button>
      <button type="button" className="intel-rel-link" onClick={onOpenB}>
        {bTitle}
      </button>
      <EvidenceList evidence={relationship.evidence} />
      {relationship.method !== 'user-confirmed' && relationship.method !== 'user-rejected' && (
        <div className="intel-rel-actions">
          <button type="button" className="btn btn-secondary btn-sm" onClick={onConfirm}>
            <Check size={14} /> Confirm
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onReject}>
            <X size={14} /> Not related
          </button>
        </div>
      )}
    </div>
  );
}

export function FactCard({
  fact,
  memoriesLabel,
  onConfirm,
  onReject,
  onEdit,
  onDelete,
}: {
  fact: PersonalFact;
  memoriesLabel: string;
  onConfirm: () => void;
  onReject: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const status =
    fact.status === 'confirmed'
      ? { label: 'Confirmed by you', className: 'badge-success' }
      : fact.status === 'rejected'
        ? { label: 'Rejected', className: 'badge-muted' }
        : { label: 'Suggested', className: 'badge-warning' };

  return (
    <div className="intel-fact">
      <div className="intel-fact-head">
        <span className={`badge ${status.className}`}>{status.label}</span>
        <span className="intel-dim">{fact.kind.replace('-', ' ')}</span>
      </div>
      <p className="intel-fact-statement">{fact.statement}</p>
      <ConfidenceBar value={fact.confidence} />
      <p className="intel-fact-support">
        Based on {memoriesLabel}
        {fact.recordedAt ? ` · recorded ${new Date(fact.recordedAt).toLocaleDateString()}` : ''}
        {fact.reviewAt ? ` · review by ${new Date(fact.reviewAt).toLocaleDateString()}` : ''}
      </p>
      <div className="intel-fact-actions">
        {fact.status !== 'confirmed' && (
          <button type="button" className="btn btn-secondary btn-sm" onClick={onConfirm}>
            <Check size={14} /> Confirm
          </button>
        )}
        {fact.status === 'suggested' && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={onReject}>
            <X size={14} /> Dismiss
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={onEdit}>
          Edit
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onDelete}>
          <Trash2 size={14} />
        </button>
      </div>
    </div>
  );
}
