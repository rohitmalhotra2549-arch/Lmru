import { LogoMark } from '../components/chrome';
import { DemoBadge } from '../components/ui';

export default function Splash() {
  return (
    <div className="splash">
      <LogoMark />
      <h1>
        Let Me <span className="grad">Remind You</span>
      </h1>
      <p className="subtle" style={{ maxWidth: 280 }}>
        Your personal memory companion — capture anything, and be reminded at exactly the right moment.
      </p>
      <DemoBadge />
      <p style={{ fontSize: 12, color: 'var(--text-faint)' }}>Local demo build · no server connected</p>
    </div>
  );
}
