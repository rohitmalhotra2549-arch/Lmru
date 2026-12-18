/**
 * The data-health facade — v1.5.
 *
 * One object the UI can hold onto for everything about the *state of the local
 * database*: schema version and migrations, the integrity report and its
 * repairs, the quarantine of unreadable payloads, recent deletions, and the
 * estimated storage quota.
 *
 * Screens call this instead of importing five modules, which keeps the screen
 * layer decoupled from the storage implementation — the same reason every other
 * service exists.
 */

import type { BackupBundle, IntegrityRepairResult, IntegrityReport } from '../../types';
import type { DataHealthService } from '../interfaces';
import {
  clearQuarantine as clearQuarantineStore,
  estimateQuota,
  quarantined,
  releaseQuarantine as releaseQuarantineStore,
  storageHealth,
  type QuarantineEntry,
} from '../local/storage';
import { readSnapshot, runMigrations, currentSchema, type MigrationResult, type SchemaStamp } from './schema';
import { checkIntegrity, repairIntegrity } from './integrity';
import {
  clearDeletions,
  forgetDeletion,
  listDeletions,
  restoreDeletion,
} from './deletions';
import { LocalBackupService } from './backup';

export class LocalDataHealthService implements DataHealthService {
  private backup = new LocalBackupService();

  schema(): SchemaStamp {
    return currentSchema();
  }

  migrate(): MigrationResult {
    return runMigrations();
  }

  snapshot(): { at: string; schemaFrom: number } | null {
    const snapshot = readSnapshot();
    return snapshot ? { at: snapshot.at, schemaFrom: snapshot.schemaFrom } : null;
  }

  async check(): Promise<IntegrityReport> {
    return checkIntegrity();
  }

  async repair(kinds: string[]): Promise<IntegrityRepairResult> {
    return repairIntegrity(kinds);
  }

  quarantine(): QuarantineEntry[] {
    return quarantined();
  }

  releaseQuarantine(id: string): boolean {
    return releaseQuarantineStore(id);
  }

  clearQuarantine(): void {
    clearQuarantineStore();
  }

  deletions() {
    return listDeletions();
  }

  restoreDeletion(id: string) {
    return restoreDeletion(id);
  }

  forgetDeletion(id: string): boolean {
    return forgetDeletion(id);
  }

  clearDeletions(): void {
    clearDeletions();
  }

  async quota(): Promise<{ usedBytes: number; quotaBytes: number } | null> {
    return estimateQuota();
  }

  health() {
    return storageHealth();
  }

  async exportAll(): Promise<BackupBundle> {
    return this.backup.exportAll();
  }
}
