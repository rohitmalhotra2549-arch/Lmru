/**
 * "My memory" overview. Every number is derived from real local records; the
 * connected-sources figure comes from the integration service, which currently
 * reports nothing connected.
 */

import { Camera, FileText, NotebookPen, Plug, Star } from 'lucide-react';
import type { Overview } from './homeUtils';

export type OverviewTarget = 'memories' | 'documents' | 'photos' | 'important' | 'sources';

function Tile({
  icon,
  value,
  label,
  hint,
  onClick,
}: {
  icon: React.ReactNode;
  value: string;
  label: string;
  hint?: string;
  onClick: () => void;
}) {
  return (
    <button className="ov-tile" onClick={onClick}>
      <span className="ov-icon">{icon}</span>
      <strong>{value}</strong>
      <span className="ov-label">{label}</span>
      {hint && <span className="ov-hint">{hint}</span>}
    </button>
  );
}

export function OverviewCards({
  overview,
  onOpen,
}: {
  overview: Overview;
  onOpen: (target: OverviewTarget) => void;
}) {
  return (
    <section>
      <div className="section-title" style={{ marginBottom: 10 }}>
        My memory
      </div>

      <div className="ov-grid">
        <Tile
          icon={<NotebookPen size={16} />}
          value={String(overview.memories)}
          label="Memories"
          hint={overview.demoMemories > 0 ? `${overview.demoMemories} sample` : undefined}
          onClick={() => onOpen('memories')}
        />
        <Tile
          icon={<FileText size={16} />}
          value={String(overview.documents)}
          label="Documents"
          onClick={() => onOpen('documents')}
        />
        <Tile
          icon={<Camera size={16} />}
          value={String(overview.photos)}
          label="Photos"
          onClick={() => onOpen('photos')}
        />
      </div>

      <div className="ov-grid ov-grid-2">
        <Tile
          icon={<Star size={16} />}
          value={String(overview.importantDates)}
          label="Important dates"
          onClick={() => onOpen('important')}
        />
        <Tile
          icon={<Plug size={16} />}
          value={`${overview.sourcesConnected}/${overview.sourcesTotal}`}
          label="Connected sources"
          hint={overview.sourcesConnected === 0 ? 'None yet' : undefined}
          onClick={() => onOpen('sources')}
        />
      </div>
    </section>
  );
}
