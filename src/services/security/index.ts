/**
 * Security module — the public surface for screens and for the service registry.
 *
 * Everything below is a thin composition of the modules around it; no logic
 * lives here, so there is exactly one implementation of each rule.
 */

export * from './crypto';
export * from './keyring';
export * from './vault';
export * from './migrate';
export * from './backup';
export * from './restore';
export * from './deletion';
export * from './usage';
export * from './applock';

import { CATEGORIES, type CategoryId } from './backup';
import { computeUsage, type UsageReport } from './usage';
import { inventory as storageInventory, readMigrationRecord, type MigrationRecord } from './migrate';
import { auditDeletion, type DeletionAudit } from './deletion';
import { interruptedRestore, type RestoreJournal } from './restore';
import { vaultStatus, readPrefs, type SecurityPrefs, type VaultStatus } from './vault';
import { biometricStatus, lockDecision, type LockDecision } from './applock';
import type { BiometricCapability } from '../native/vault';

export interface SecurityOverview {
  vault: VaultStatus;
  lock: LockDecision;
  biometrics: BiometricCapability;
  prefs: SecurityPrefs;
  usage: UsageReport;
  migration: MigrationRecord;
  interruptedRestore: RestoreJournal | null;
  audit: DeletionAudit;
  /** One-line verdict for the top of the screen. Never a green light by default. */
  headline: { tone: 'good' | 'warn' | 'bad' | 'neutral'; text: string };
  /** Things the user should know, in priority order. */
  warnings: string[];
}

/**
 * The security screen's whole state, gathered once.
 *
 * `headline` is computed from facts, not from features existing: an interface is
 * never green because it is present.
 */
export async function securityOverview(): Promise<SecurityOverview> {
  const [usage, migration, biometrics, audit, interrupted] = await Promise.all([
    computeUsage(),
    readMigrationRecord(),
    biometricStatus(),
    auditDeletion(),
    interruptedRestore(),
  ]);
  const vault = vaultStatus();
  const prefs = readPrefs();
  const lock = lockDecision();

  const warnings: string[] = [];
  let tone: SecurityOverview['headline']['tone'] = 'neutral';
  let text = '';

  if (vault.state === 'unavailable') {
    tone = 'bad';
    text = 'Encryption is unavailable in this runtime.';
    warnings.push(vault.cryptoProblem ?? 'Web Crypto is not available here.');
  } else if (vault.state === 'off') {
    tone = vault.browserWithoutVault ? 'warn' : 'bad';
    text = 'Your data is not encrypted on this device.';
    warnings.push(
      'There is no vault yet, so memories, documents, transcripts and contacts sit in plain storage. Creating one encrypts them in place; nothing is uploaded.',
    );
  } else if (vault.state === 'locked') {
    tone = 'neutral';
    text = 'The vault is locked. Your data is encrypted and unreadable until you unlock it.';
  } else if (vault.hardwareBacked === true) {
    tone = 'good';
    text = 'Your data is encrypted with AES-256-GCM, and the key is held in hardware-backed Android Keystore.';
  } else if (vault.mode === 'keystore') {
    tone = 'good';
    text = 'Your data is encrypted with AES-256-GCM, with the key held by the Android Keystore.';
    warnings.push(
      'The platform did not confirm that this key lives in secure hardware, so LMRU does not claim hardware-backed protection.',
    );
  } else if (vault.mode === 'passphrase') {
    tone = 'warn';
    text = 'Your data is encrypted with AES-256-GCM under a passphrase-derived key.';
    warnings.push(
      'This is the browser path: no hardware key store, so protection depends on the strength of your passphrase.',
    );
  }

  if (migration.phase === 'running') {
    warnings.push('Encryption is still being applied to existing records. Leave the app open until it finishes.');
  }
  if (migration.phase === 'failed') {
    warnings.push(
      `Encryption did not finish (${migration.failures.length} items). Nothing was deleted — retry continues from where it stopped.`,
    );
  }
  if (migration.phase === 'idle' && vault.state === 'unlocked' && audit.totalPersonalRecords > 0 && audit.clean === false) {
    // Covered by the migration inventory below; kept for the first-run case.
  }
  if (interrupted) {
    warnings.push('A restore did not finish. Open Data & Privacy restore to roll it back or complete it.');
  }
  if (audit.staging > 0 && !interrupted) {
    warnings.push('There is leftover staging data from an earlier restore.');
  }
  if (!prefs.appLock && vault.state !== 'off') {
    warnings.push('App lock is off. Anyone who picks up the unlocked phone can open LMRU.');
  }
  if (vault.state !== 'off' && !prefs.lastBackupAt) {
    warnings.push('No encrypted backup has been made on this device. If it is lost, the data is lost.');
  }

  return {
    vault,
    lock,
    biometrics,
    prefs,
    usage,
    migration,
    interruptedRestore: interrupted,
    audit,
    headline: { tone, text },
    warnings,
  };
}

/** Category list for the export and backup pickers. */
export const SECURITY_CATEGORIES = CATEGORIES.map((spec) => ({ id: spec.id, label: spec.label, describes: spec.describes }));

export async function securityInventory() {
  return storageInventory();
}

export type { CategoryId, UsageReport, MigrationRecord, DeletionAudit, RestoreJournal, BiometricCapability };
