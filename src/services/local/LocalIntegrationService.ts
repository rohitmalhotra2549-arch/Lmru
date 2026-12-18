/**
 * Honest integration status report.
 *
 * In the local-development phase, NOTHING is connected. This service exists so
 * the UI can render truthful states ("Not connected — arrives with the
 * Supabase phase") instead of fabricating successful connections.
 */

import type { IntegrationService } from '../interfaces';
import type { IntegrationStatus } from '../../types';

export class LocalIntegrationService implements IntegrationService {
  async listStatuses(): Promise<IntegrationStatus[]> {
    return [
      {
        kind: 'supabase-auth',
        label: 'Account & sign-in',
        connected: false,
        detail: 'Local demo sign-in only. Supabase Auth connects in a later phase.',
      },
      {
        kind: 'supabase-db',
        label: 'Cloud sync',
        connected: false,
        detail: 'Data is stored in this browser only. Supabase Database connects in a later phase.',
      },
      {
        kind: 'ai-retrieval',
        label: 'AI memory retrieval',
        connected: false,
        detail: 'Search uses local keyword matching. AI retrieval connects in a later phase.',
      },
      {
        kind: 'native',
        label: 'Phone permissions & background scanning',
        connected: false,
        detail: 'No device permissions have been requested. Native Android integration comes later.',
      },
      {
        kind: 'external-api',
        label: 'Google connection',
        connected: false,
        detail: 'Google Calendar/Photos are not connected. External APIs come later.',
      },
    ];
  }
}
