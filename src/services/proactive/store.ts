/**
 * Storage for what the assistant noticed.
 *
 * Four local collections, all sealed by the P22 vault like everything else:
 *
 *   `proactive.settings`   — what the user allows, and when the briefing runs
 *   `proactive.detections` — one row per commitment, with its evidence
 *   `proactive.alerts`     — per-alert state: snoozed, dismissed, when notified
 *   `proactive.scan`       — when a scan last ran, and over what
 *
 * Two rules are enforced here rather than in the UI:
 *
 *   1. **A user decision is never overwritten by a re-scan.** When a detection
 *      is dismissed or approved and the same obligation is found again, the
 *      stored row keeps its status and only its evidence is refreshed.
 *   2. **Deleting a source deletes what was derived from it.** `purgeMemory()`
 *      removes the detections and alerts that quote a memory, so nothing can
 *      keep nagging about a record that no longer exists.
 */

import { nowISO, read, write } from '../local/storage';
import type { CommitmentDetection } from './detect';

const DETECTIONS_KEY = 'proactive.detections';
const SETTINGS_KEY = 'proactive.settings';
const ALERTS_KEY = 'proactive.alerts';
const SCAN_KEY = 'proactive.scan';
const TOMBSTONES_KEY = 'proactive.tombstones';

export type NotificationDetail = 'private' | 'summary';

export interface ProactiveSettings {
  /** Master switch for proactive analysis. Off means: no scans, no briefing. */
  enabled: boolean;
  /** In-app daily briefing. */
  briefingEnabled: boolean;
  /** `HH:MM`, local time. */
  briefingTime: string;
  /** Which briefing sections the user wants to see. */
  briefingSections: ('today' | 'remember' | 'recently')[];
  /** Proactive alerts in the app. */
  alertsEnabled: boolean;
  /** Send notifications for alerts and the briefing (permission still required). */
  notifications: boolean;
  /** How much a notification says on a locked screen. */
  notificationDetail: NotificationDetail;
  /** Sources the user has excluded from all proactive analysis. */
  excludedSourceIds: string[];
  /** Alert kinds the user has switched off ("disable similar alerts"). */
  mutedAlertKinds: string[];
  updatedAt: string;
}

export const DEFAULT_SETTINGS: ProactiveSettings = {
  enabled: true,
  briefingEnabled: true,
  briefingTime: '08:00',
  briefingSections: ['today', 'remember', 'recently'],
  alertsEnabled: true,
  notifications: false,
  notificationDetail: 'private',
  excludedSourceIds: [],
  mutedAlertKinds: [],
  updatedAt: new Date(0).toISOString(),
};

export interface AlertState {
  /** Alert identity: kind + the thing it is about. */
  key: string;
  snoozedUntil: string | null;
  dismissedAt: string | null;
  lastNotifiedAt: string | null;
  notifiedCount: number;
  /** `high` floats to the top of the list. */
  priority: 'low' | 'normal' | 'high';
  updatedAt: string;
}

export interface ScanRecord {
  lastScanAt: string | null;
  recordsScanned: number;
  detectionsFound: number;
  /** Ids of memories that were in the corpus during the last scan. */
  scannedMemoryIds: string[];
}

const EMPTY_SCAN: ScanRecord = {
  lastScanAt: null,
  recordsScanned: 0,
  detectionsFound: 0,
  scannedMemoryIds: [],
};

/* ---------------- settings ---------------- */

export function getSettings(): ProactiveSettings {
  const stored = read<Partial<ProactiveSettings>>(SETTINGS_KEY, {});
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    briefingSections: stored.briefingSections?.length
      ? stored.briefingSections
      : DEFAULT_SETTINGS.briefingSections,
    excludedSourceIds: stored.excludedSourceIds ?? [],
    mutedAlertKinds: stored.mutedAlertKinds ?? [],
  };
}

export function saveSettings(patch: Partial<ProactiveSettings>): ProactiveSettings {
  const next: ProactiveSettings = { ...getSettings(), ...patch, updatedAt: nowISO() };
  // A briefing time that is not a time is not a time. Keep the old one.
  if (!/^\d{2}:\d{2}$/.test(next.briefingTime)) next.briefingTime = getSettings().briefingTime;
  write(SETTINGS_KEY, next);
  return next;
}

/* ---------------- detections ---------------- */

export function loadDetections(): CommitmentDetection[] {
  const raw = read<CommitmentDetection[]>(DETECTIONS_KEY, []);
  return Array.isArray(raw) ? raw : [];
}

function saveDetections(rows: CommitmentDetection[]): void {
  write(DETECTIONS_KEY, rows);
}

function identityOf(detection: CommitmentDetection): string {
  return [
    detection.person ?? detection.project ?? 'general',
    detection.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 60),
    detection.when?.iso ?? 'undated',
  ].join('|');
}

/**
 * Merge a fresh scan into what is stored.
 *
 * Matching is on (subject, title, resolved day) — not on the memory id, because
 * the same promise often appears in a meeting note and in a follow-up note. The
 * stored status always wins; only the evidence and confidence are refreshed.
 */
export function mergeDetections(
  fresh: CommitmentDetection[],
  existing = loadDetections(),
): { rows: CommitmentDetection[]; added: number; updated: number; keptDecisions: number } {
  const byIdentity = new Map<string, CommitmentDetection>();
  for (const row of existing) byIdentity.set(identityOf(row), row);

  let added = 0;
  let updated = 0;
  let keptDecisions = 0;

  for (const detection of fresh) {
    if (detection.duplicateOf) continue; // recorded in the scan, not as a second row
    const identity = identityOf(detection);
    const previous = byIdentity.get(identity);
    if (!previous) {
      byIdentity.set(identity, detection);
      added += 1;
      continue;
    }
    updated += 1;
    if (previous.status !== 'suggested') keptDecisions += 1;
    byIdentity.set(identity, {
      ...previous,
      // Evidence is refreshed; the user's decision is not.
      excerpt: detection.excerpt,
      memoryId: detection.memoryId,
      source: detection.source,
      when: detection.when ?? previous.when,
      project: detection.project ?? previous.project,
      person: detection.person ?? previous.person,
      personEntityId: detection.personEntityId ?? previous.personEntityId,
      confidence: Math.max(previous.confidence, detection.confidence),
      reason: detection.reason,
      className: previous.status === 'suggested' ? detection.className : previous.className,
      kind: detection.kind,
    });
  }

  const rows = [...byIdentity.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  saveDetections(rows);
  return { rows, added, updated, keptDecisions };
}

export function upsertDetection(detection: CommitmentDetection): CommitmentDetection {
  const rows = loadDetections();
  const index = rows.findIndex((row) => row.id === detection.id);
  if (index === -1) rows.unshift(detection);
  else rows[index] = detection;
  saveDetections(rows);
  return detection;
}

export function findDetection(id: string): CommitmentDetection | null {
  return loadDetections().find((row) => row.id === id) ?? null;
}

export function markDetection(
  id: string,
  patch: Partial<CommitmentDetection>,
): CommitmentDetection | null {
  const rows = loadDetections();
  const index = rows.findIndex((row) => row.id === id);
  if (index === -1) return null;
  rows[index] = { ...rows[index], ...patch };
  saveDetections(rows);
  return rows[index];
}

/**
 * A stable fingerprint for one detected sentence.
 *
 * Deliberately not the detection id: a deleted suggestion must stay deleted when
 * the same sentence is scanned again, and the id would be regenerated.
 */
export function detectionFingerprint(detection: Pick<CommitmentDetection, 'memoryId' | 'excerpt'>): string {
  return `${detection.memoryId}|${detection.excerpt.trim().toLowerCase()}`;
}

export interface DetectionTombstone {
  fingerprint: string;
  atIso: string;
}

export function loadTombstones(): DetectionTombstone[] {
  const raw = read<DetectionTombstone[]>(TOMBSTONES_KEY, []);
  return Array.isArray(raw) ? raw : [];
}

function saveTombstones(rows: DetectionTombstone[]): void {
  write(TOMBSTONES_KEY, rows);
}

/** Remember that this sentence was deleted, so a rescan does not bring it back. */
export function addTombstone(fingerprint: string): void {
  const rows = loadTombstones().filter((row) => row.fingerprint !== fingerprint);
  rows.push({ fingerprint, atIso: new Date().toISOString() });
  saveTombstones(rows);
}

export function isTombstoned(fingerprint: string): boolean {
  return loadTombstones().some((row) => row.fingerprint === fingerprint);
}

export function deleteDetection(id: string): boolean {
  const rows = loadDetections();
  const target = rows.find((row) => row.id === id);
  const next = rows.filter((row) => row.id !== id);
  if (next.length === rows.length) return false;
  saveDetections(next);
  if (target) addTombstone(detectionFingerprint(target));
  return true;
}

/** Delete every detection, tombstoning each one so a rescan cannot undo it. */
export function deleteAllDetections(): number {
  const rows = loadDetections();
  for (const row of rows) addTombstone(detectionFingerprint(row));
  saveDetections([]);
  saveAlertStates([]);
  return rows.length;
}

/** Remove everything derived from one memory. Called when a memory is deleted. */
export function purgeMemory(memoryId: string): { detections: number; alerts: number } {
  // A deleted record takes its tombstones with it: there is nothing left to
  // rescan, so the tombstones would never be consulted again.
  const rows = loadDetections();
  const kept = rows.filter((row) => row.memoryId !== memoryId);
  const removed = rows.length - kept.length;
  if (removed > 0) saveDetections(kept);

  const tombstones = loadTombstones();
  const keptTombstones = tombstones.filter((row) => !row.fingerprint.startsWith(`${memoryId}|`));
  if (keptTombstones.length !== tombstones.length) saveTombstones(keptTombstones);

  const alerts = loadAlertStates();
  const keptAlerts = alerts.filter((alert) => !alert.key.includes(`memory:${memoryId}`));
  if (keptAlerts.length !== alerts.length) saveAlertStates(keptAlerts);
  return { detections: removed, alerts: alerts.length - keptAlerts.length };
}

/* ---------------- alert state ---------------- */

export function loadAlertStates(): AlertState[] {
  const raw = read<AlertState[]>(ALERTS_KEY, []);
  return Array.isArray(raw) ? raw : [];
}

function saveAlertStates(rows: AlertState[]): void {
  write(ALERTS_KEY, rows);
}

export function alertState(key: string): AlertState | null {
  return loadAlertStates().find((row) => row.key === key) ?? null;
}

export function setAlertState(key: string, patch: Partial<AlertState>): AlertState {
  const rows = loadAlertStates();
  const index = rows.findIndex((row) => row.key === key);
  const base: AlertState =
    index === -1
      ? {
          key,
          snoozedUntil: null,
          dismissedAt: null,
          lastNotifiedAt: null,
          notifiedCount: 0,
          priority: 'normal',
          updatedAt: nowISO(),
        }
      : rows[index];
  const next: AlertState = { ...base, ...patch, updatedAt: nowISO() };
  if (index === -1) rows.push(next);
  else rows[index] = next;
  saveAlertStates(rows);
  return next;
}

/* ---------------- scan record ---------------- */

export function getScan(): ScanRecord {
  return { ...EMPTY_SCAN, ...read<Partial<ScanRecord>>(SCAN_KEY, {}) };
}

export function saveScan(record: ScanRecord): ScanRecord {
  write(SCAN_KEY, record);
  return record;
}

/* ---------------- lifecycle ---------------- */

/** Clear in-memory nothing (there is no cache to clear) and every derived row. */
export function clearAll(): void {
  saveDetections([]);
  saveAlertStates([]);
  write(SCAN_KEY, EMPTY_SCAN);
}

export { DETECTIONS_KEY, SETTINGS_KEY, ALERTS_KEY, SCAN_KEY };
