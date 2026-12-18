/**
 * The home-screen slice of the proactive assistant.
 *
 * One card, three lines of content at most: what may need attention, what was
 * noticed in your notes, and a way into the full screen. It is deliberately short
 * — Home already carries a briefing, and a second dashboard under the first one
 * would bury the thing it is trying to surface.
 *
 * Nothing is rendered when there is nothing to say. An empty "needs attention"
 * card would train the user to ignore it.
 */

import { ArrowRight, Bell, Sparkles } from 'lucide-react';
import type { ProactiveAlert } from '../../services/proactive';

export interface NeedsAttentionProps {
  alerts: ProactiveAlert[];
  suggestions: number;
  /** The briefing's own headline, so Home and the briefing never disagree. */
  briefingLine?: string;
  /** Set when proactive analysis is switched off, so the card can say so. */
  disabled?: boolean;
  onOpen: () => void;
  onOpenAlert: (alert: ProactiveAlert) => void;
}

export function NeedsAttention({ alerts, suggestions, briefingLine, disabled, onOpen, onOpenAlert }: NeedsAttentionProps) {
  if (disabled) return null;
  if (alerts.length === 0 && suggestions === 0) return null;

  const top = alerts.slice(0, 2);

  return (
    <section className="card needs-attention">
      <div className="na-head">
        <div className="na-title">
          <span className="na-orb">
            <Sparkles size={14} />
          </span>
          <div>
            <h2>Needs attention</h2>
            <p className="na-line">{briefingLine}</p>
            <p>
              {alerts.length > 0
                ? `${alerts.length} thing${alerts.length === 1 ? '' : 's'} from your saved records`
                : 'Nothing dated is due'}
              {suggestions > 0 ? ` · ${suggestions} suggestion${suggestions === 1 ? '' : 's'} waiting` : ''}
            </p>
          </div>
        </div>
        <button className="na-more" onClick={onOpen}>
          See all <ArrowRight size={13} />
        </button>
      </div>

      {top.length > 0 && (
        <ul className="na-list">
          {top.map((alert) => (
            <li key={alert.key}>
              <button className="na-item" onClick={() => onOpenAlert(alert)}>
                <Bell size={13} className={alert.priority === 'high' ? 'na-bell high' : 'na-bell'} />
                <span>
                  <strong>{alert.title}</strong>
                  <em>{alert.body}</em>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {top.length === 0 && suggestions > 0 && (
        <p className="na-note">
          {suggestions} sentence{suggestions === 1 ? '' : 's'} in your notes read like commitments. None of them is a task
          until you approve it.
        </p>
      )}
    </section>
  );
}
