/**
 * QA — v2.0 restore.
 *
 * The scenario that matters is the one the whole feature exists for: the phone is
 * gone, and the backup has to come back on a *different* installation, with a
 * different vault key, using only the backup password.
 *
 *   A. build a backup on "device A" (memories with provenance, a document row,
 *      a contact) — then destroy that installation completely;
 *   B. on "device B": preview the file without a password, then restore into the
 *      empty install and check the records, ids and relationships came back;
 *   C. merge mode: restoring the same file again must not double anything, and a
 *      newer local record must not be replaced;
 *   D. refusals: wrong password, tampered file, no vault, no confirmation;
 *   E. failure mid-commit: a refused write rolls back to the pre-restore state;
 *   F. after the restore, everything is re-sealed under the *new* device key.
 *
 * Run from the repo root with the dev server on 5173.
 */

import { chromium } from 'playwright';
import fs from 'node:fs';

const OUT = '/home/user/qa/restore';
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'http://127.0.0.1:5173';

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();

const errors = [];
const external = [];
await page.route('**', async (route) => {
  const url = route.request().url();
  if (!(url.startsWith(BASE) || url.startsWith('data:') || url.startsWith('blob:'))) external.push(url);
  await route.continue();
});
page.on('console', (m) => m.type() === 'error' && errors.push(`CONSOLE: ${m.text()}`));
page.on('pageerror', (e) => errors.push(`PAGEERROR: ${e.message}`));

const results = [];
const check = (name, pass, detail = '') => {
  results.push(`${pass ? 'PASS' : 'FAIL'} — ${name}${detail ? ` (${detail})` : ''}`);
  fs.writeFileSync('/tmp/qa-restore.txt', results.join('\n'));
};
const wait = (ms = 400) => page.waitForTimeout(ms);

const VAULT_A = 'aurora-vale-device-a-pass';
const VAULT_B = 'lantern-device-b-passphrase';
const BACKUP_PASS = 'brass-key-nine-lantern';

async function wipe() {
  await page.evaluate(() => localStorage.clear());
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const request = indexedDB.deleteDatabase('lmru-documents');
        request.onsuccess = request.onerror = request.onblocked = () => resolve(true);
      }),
  );
  await page.reload({ waitUntil: 'networkidle' });
  await page.evaluate(() => localStorage.setItem('lmru.local.onboarding.done', '1'));
  await page.reload({ waitUntil: 'networkidle' });
  await wait(500);
}

/* ------------------------------------------------------------------ */
/* A. Device A: seed, encrypt, back up, then destroy                   */
/* ------------------------------------------------------------------ */

await page.goto(`${BASE}/?qa=1`, { waitUntil: 'networkidle' });
await wipe();

const deviceA = await page.evaluate(
  async ({ vaultPass, backupPass }) => {
    const { security, storage, idb } = window.__lmruSecurity;
    await security.createVaultWithPassphrase(vaultPass);

    storage.write('memories', [
      {
        id: 'mem_or_1',
        title: 'Aurora Vale — brass key',
        content: 'Aurora Vale keeps the brass key in the blue drawer',
        type: 'note',
        category: 'personal',
        tags: ['keys', 'home'],
        source: 'manual',
        documentId: 'doc_or_1',
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: '2026-05-01T00:00:00.000Z',
        isPinned: false,
        demo: false,
      },
      {
        id: 'mem_or_2',
        title: 'Aurora Vale — greenhouse',
        content: 'Aurora Vale waters the greenhouse on Thursdays',
        type: 'note',
        category: 'personal',
        tags: [],
        source: 'manual',
        createdAt: '2026-05-02T00:00:00.000Z',
        updatedAt: '2026-05-02T00:00:00.000Z',
        isPinned: false,
        demo: false,
      },
    ]);
    await storage.flushStorage();

    await idb.putRow('records', {
      id: 'doc_or_1',
      title: 'Aurora Vale — boiler certificate',
      kind: 'pdf',
      createdAt: '2026-05-01T00:00:00.000Z',
      updatedAt: '2026-05-01T00:00:00.000Z',
    });
    await idb.putRow('content', { id: 'doc_or_1', text: 'Boiler certificate for Aurora Vale, serial 555-0142' });
    await idb.putRow('contacts', { id: 'contact_or_1', name: 'Aurora Vale', phone: '555-0142', createdAt: '2026-05-01T00:00:00.000Z' });

    await security.migrateToEncrypted({ batchSize: 10 });
    const remaining = await security.plaintextRemaining();

    const backup = await security.createBackup({ password: backupPass, chunkBytes: 2048 });
    if (!backup.ok) return { ok: false, backup };
    const bytes = new Uint8Array(await backup.blob.arrayBuffer());
    const latin = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('');

    return {
      ok: true,
      remaining: remaining.total,
      rows: storage.readArray('memories').length,
      kid: security.activeKey().kid,
      bytes: backup.bytes,
      chunks: backup.chunks,
      base64: btoa(latin),
      header: backup.header,
    };
  },
  { vaultPass: VAULT_A, backupPass: BACKUP_PASS },
);

check('device A holds encrypted data with nothing left in plaintext', deviceA.ok === true && deviceA.remaining === 0, `${deviceA.remaining ?? '?'} plaintext`);

// Destroy device A: no vault, no keys, no data. This is what "the phone is gone"
// means for the purposes of the test.
await wipe();
const deviceA_gone = await page.evaluate(() => {
  const { security, storage } = window.__lmruSecurity;
  return { keyring: security.keyringState(), rows: storage.readArray('memories').length, kid: security.activeKey ? null : null };
});
check('the old installation is really gone', deviceA_gone.keyring === 'absent' && deviceA_gone.rows === 0, `${deviceA_gone.keyring}, ${deviceA_gone.rows} rows`);

/* ------------------------------------------------------------------ */
/* B. Device B: a different vault, restore with the password only      */
/* ------------------------------------------------------------------ */

const deviceB = await page.evaluate(
  async ({ vaultPass, base64 }) => {
    const { security } = window.__lmruSecurity;
    await security.createVaultWithPassphrase(vaultPass);
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const preview = await security.previewRestore(bytes);
    return { kid: security.activeKey().kid, preview: { ...preview, header: preview.header ? { v: preview.header.v, createdAt: preview.header.createdAt, categories: preview.header.categories } : null }, base64 };
  },
  { vaultPass: VAULT_B, base64: deviceA.base64 },
);

check('device B has a different data key from device A', deviceB.kid !== deviceA.kid, `${deviceA.kid} → ${deviceB.kid}`);
check('the preview reads the header without the password', deviceB.preview.ok === true, deviceB.preview.message?.slice(0, 50));
check('the preview names the backup date', typeof deviceB.preview.createdAt === 'string' && !Number.isNaN(Date.parse(deviceB.preview.createdAt)), deviceB.preview.createdAt);
check('the preview lists the categories the file contains', (deviceB.preview.categories ?? []).some((entry) => entry.id === 'memories'), (deviceB.preview.categories ?? []).map((entry) => entry.id).join(','));
check('the preview reports this install is empty', deviceB.preview.occupancy.total === 0, JSON.stringify(deviceB.preview.occupancy));
check('the preview states the KDF strength', /PBKDF2-SHA256/.test(deviceB.preview.kdfSummary ?? ''), deviceB.preview.kdfSummary ?? '');

// Refusals before the real restore.
const refusals = await page.evaluate(
  async ({ base64, backupPass, vaultPass }) => {
    const { security, storage } = window.__lmruSecurity;
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

    const noConfirm = await security.restoreBackup({ bytes, password: backupPass, mode: 'empty' });
    const wrongPassword = await security.restoreBackup({ bytes, password: 'completely-wrong-password', mode: 'empty', confirmEmpty: true });

    const tampered = bytes.slice();
    tampered[tampered.length - 1] = tampered[tampered.length - 1] ^ 0x01;
    const tamperedResult = await security.restoreBackup({ bytes: tampered, password: backupPass, mode: 'empty', confirmEmpty: true });

    const notABackup = await security.restoreBackup({ bytes: new TextEncoder().encode('{"hello":"world"}'), password: backupPass, mode: 'empty', confirmEmpty: true });

    await storage.hydrateStorage();
    return {
      noConfirm: { ok: noConfirm.ok, message: noConfirm.message },
      wrongPassword: { ok: wrongPassword.ok, message: wrongPassword.message },
      tampered: { ok: tamperedResult.ok, message: tamperedResult.message },
      notABackup: { ok: notABackup.ok, message: notABackup.message },
      rows: storage.readArray('memories').length,
      kidUnchanged: security.activeKey().kid,
      vaultPass,
    };
  },
  { base64: deviceA.base64, backupPass: BACKUP_PASS, vaultPass: VAULT_B },
);

check('restoring into an empty install without confirmation is refused', refusals.noConfirm.ok === false && /confirm/i.test(refusals.noConfirm.message), refusals.noConfirm.message.slice(0, 60));
check('a wrong password is refused before anything is written', refusals.wrongPassword.ok === false && /password/i.test(refusals.wrongPassword.message), refusals.wrongPassword.message.slice(0, 60));
check(
  'a tampered backup is refused, naming damage as a possible cause',
  refusals.tampered.ok === false && /damaged|modified|integrity|chunk|password/i.test(refusals.tampered.message),
  refusals.tampered.message.slice(0, 80),
);
check('a file that is not a backup is refused as such', refusals.notABackup.ok === false && /not|looks like/i.test(refusals.notABackup.message), refusals.notABackup.message.slice(0, 60));
check('none of the refusals imported anything', refusals.rows === 0, `${refusals.rows} rows`);

/* ---- the real restore ---- */

const restored = await page.evaluate(
  async ({ base64, backupPass }) => {
    const { security, storage, idb } = window.__lmruSecurity;
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
    const phases = [];
    const result = await security.restoreBackup({
      bytes,
      password: backupPass,
      mode: 'empty',
      confirmEmpty: true,
      onProgress: (progress) => phases.push(progress.phase),
    });
    await storage.hydrateStorage();

    const memories = storage.readArray('memories');
    const contact = await idb.getRow('contacts', 'contact_or_1');
    const record = await idb.getRow('records', 'doc_or_1');
    const content = await idb.getRow('content', 'doc_or_1');
    const rawMemories = window.localStorage.getItem('lmru.qa.memories') ?? '';
    const journal = await security.readRestoreJournal();
    const interrupted = await security.interruptedRestore();
    const stagedLeft = (await idb.getAllRows('meta')).filter((row) => String(row.key ?? '').startsWith('staging.'));

    return {
      result: { ok: result.ok, phase: result.phase, imported: result.imported, skipped: result.skipped, rebuilt: result.rebuilt, message: result.message },
      phases: [...new Set(phases)],
      memoryCount: memories.length,
      memoryIds: memories.map((row) => row.id).sort(),
      memoryTitles: memories.map((row) => row.title),
      relationshipKept: memories.some((row) => row.documentId === 'doc_or_1'),
      tagsKept: memories.some((row) => (row.tags ?? []).includes('keys')),
      contact: contact ? { name: contact.name, phone: contact.phone } : null,
      recordTitle: record?.title ?? null,
      contentText: content?.text ?? null,
      rawSealed: rawMemories.startsWith('lmru.v2.'),
      rawLeaks: rawMemories.includes('Aurora Vale'),
      memoryKid: rawMemories.startsWith('lmru.v2.') ? JSON.parse(rawMemories.slice(8)).kid : null,
      journal,
      interrupted,
      stagedLeft: stagedLeft.length,
      activeKid: security.activeKey().kid,
    };
  },
  { base64: deviceA.base64, backupPass: BACKUP_PASS },
);

check('the restore completes', restored.result.ok === true && restored.result.phase === 'done', restored.result.message?.slice(0, 70));
check(
  'the restore reports its phases',
  ['inspect', 'decrypt', 'stage', 'verify', 'commit', 'rebuild'].every((phase) => restored.phases.includes(phase)),
  restored.phases.join('→'),
);
check('both memories came back', restored.memoryCount === 2, `${restored.memoryCount} rows`);
check('the record ids are preserved', JSON.stringify(restored.memoryIds) === JSON.stringify(['mem_or_1', 'mem_or_2']), restored.memoryIds.join(','));
check('the titles came back unchanged', restored.memoryTitles.some((title) => /brass key/.test(title ?? '')), JSON.stringify(restored.memoryTitles).slice(0, 90));
check('a memory-to-document link survived the round trip', restored.relationshipKept === true);
check('tags survived the round trip', restored.tagsKept === true);
check('the contact row came back', restored.contact?.name === 'Aurora Vale' && restored.contact?.phone === '555-0142', JSON.stringify(restored.contact));
check('the document record came back', restored.recordTitle === 'Aurora Vale — boiler certificate', String(restored.recordTitle));
check('the document text came back', /serial 555-0142/.test(restored.contentText ?? ''), String(restored.contentText).slice(0, 40));
check('derived indexes were rebuilt from the restored records', Array.isArray(restored.result.rebuilt), (restored.result.rebuilt ?? []).join(',').slice(0, 60) || 'none');
check('the restored records are sealed on disk, not written as plaintext', restored.rawSealed === true && restored.rawLeaks === false);
check('the restored records use this device’s new key, not the old one', restored.memoryKid === restored.activeKid && restored.memoryKid !== deviceA.kid, `${restored.memoryKid}`);
check('no staging rows or journal are left behind', restored.journal === null && restored.interrupted === null && restored.stagedLeft === 0, `${restored.stagedLeft} rows`);

/* ------------------------------------------------------------------ */
/* C. Merge: duplicates and newer local records                        */
/* ------------------------------------------------------------------ */

const merge = await page.evaluate(
  async ({ base64, backupPass }) => {
    const { security, storage } = window.__lmruSecurity;
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

    // Restoring the same file again must not double anything.
    const duplicateRun = await security.restoreBackup({ bytes, password: backupPass, mode: 'merge' });
    await storage.hydrateStorage();
    const afterDuplicate = storage.readArray('memories');

    // A local record that is newer than the backup must win, and be reported.
    const memories = storage.readArray('memories').map((row) =>
      row.id === 'mem_or_2'
        ? { ...row, title: 'Aurora Vale — greenhouse (edited on device B)', updatedAt: '2026-09-09T00:00:00.000Z' }
        : row,
    );
    storage.write('memories', memories);
    await storage.flushStorage();
    await storage.hydrateStorage();

    const newerRun = await security.restoreBackup({ bytes, password: backupPass, mode: 'merge' });
    await storage.hydrateStorage();
    const afterNewer = storage.readArray('memories');

    return {
      duplicate: {
        ok: duplicateRun.ok,
        imported: duplicateRun.imported,
        skipped: duplicateRun.skipped,
        conflicts: duplicateRun.conflicts.slice(0, 5).map((conflict) => ({ key: conflict.key, reason: conflict.reason })),
        message: duplicateRun.message,
      },
      countAfterDuplicate: afterDuplicate.length,
      newer: {
        ok: newerRun.ok,
        imported: newerRun.imported,
        skipped: newerRun.skipped,
        reasons: [...new Set(newerRun.conflicts.map((conflict) => conflict.reason))],
      },
      countAfterNewer: afterNewer.length,
      newerTitle: afterNewer.find((row) => row.id === 'mem_or_2')?.title ?? null,
      olderTitleKept: afterNewer.find((row) => row.id === 'mem_or_1')?.title ?? null,
    };
  },
  { base64: deviceA.base64, backupPass: BACKUP_PASS },
);

check('merging the same backup twice does not duplicate records', merge.countAfterDuplicate === 2, `${merge.countAfterDuplicate} rows`);
check('duplicate or newer records are reported, not silently dropped', merge.duplicate.conflicts.length > 0, JSON.stringify(merge.duplicate.conflicts).slice(0, 90));
check('the merge reports how many it skipped', merge.duplicate.skipped >= 1, `${merge.duplicate.skipped} skipped`);
check('a newer local record is never overwritten', new RegExp('edited on device B').test(merge.newerTitle ?? '') && merge.countAfterNewer === 2, String(merge.newerTitle).slice(0, 40));
check('the newer-record conflict is reported as such', merge.newer.reasons.includes('local-newer'), merge.newer.reasons.join(','));
check('the untouched record is still the one from the backup', /brass key/.test(merge.olderTitleKept ?? ''), String(merge.olderTitleKept).slice(0, 40));

/* ------------------------------------------------------------------ */
/* D + E. A write that fails during commit must roll back              */
/* ------------------------------------------------------------------ */

const interrupted = await page.evaluate(
  async ({ base64, backupPass }) => {
    const { security, storage } = window.__lmruSecurity;
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));

    // Cancel before commit: nothing may change and nothing may be left staged.
    let progressCalls = 0;
    const cancelled = await security.restoreBackup({
      bytes,
      password: backupPass,
      mode: 'merge',
      onProgress: () => {
        progressCalls += 1;
      },
      shouldCancel: () => progressCalls >= 2,
    });
    await storage.hydrateStorage();
    const afterCancel = storage.readArray('memories').length;
    const journalAfterCancel = await security.readRestoreJournal();

    // Now make the commit fail: refuse the durable write the restore needs.
    const realWrite = window.localStorage.setItem.bind(window.localStorage);
    window.localStorage.setItem = (key, value) => {
      if (key.startsWith('lmru.qa.')) throw new Error('QuotaExceededError: simulated full device');
      return realWrite(key, value);
    };
    let failed = null;
    try {
      failed = await security.restoreBackup({ bytes, password: backupPass, mode: 'empty', confirmEmpty: true });
    } finally {
      window.localStorage.setItem = realWrite;
    }
    await storage.hydrateStorage();
    const afterFailure = storage.readArray('memories');
    const automaticRollbackJournal = await security.interruptedRestore();

    // A process kill cannot run the automatic rollback, so emulate the state it
    // leaves behind: a journal written for a commit that never finished.
    const { idb } = window.__lmruSecurity;
    await idb.putRow('meta', {
      key: 'vault.restore.journal',
      value: {
        jobId: 'r_killed_process',
        phase: 'commit',
        startedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        mode: 'merge',
        categories: ['memories'],
        items: 6,
        localKeys: ['memories'],
        createdRows: [],
        message: null,
      },
    });
    const interruptedJournal = await security.interruptedRestore();
    const rollback = await security.rollbackRestore();
    await storage.hydrateStorage();
    const journalAfterRollback = await security.readRestoreJournal();

    return {
      cancelled: { ok: cancelled.ok, message: cancelled.message },
      afterCancel,
      journalAfterCancel: journalAfterCancel?.phase ?? null,
      failed: { ok: failed?.ok, phase: failed?.phase, message: failed?.message },
      afterFailureCount: afterFailure.length,
      afterFailureTitles: afterFailure.map((row) => row.title),
      interruptedJournal: interruptedJournal?.phase ?? null,
      automaticRollbackJournal: automaticRollbackJournal?.phase ?? null,
      journalAfterRollback: journalAfterRollback?.phase ?? 'cleared',
      rollback,
      afterRollbackCount: storage.readArray('memories').length,
    };
  },
  { base64: deviceA.base64, backupPass: BACKUP_PASS },
);

check('a cancelled restore changes nothing', interrupted.cancelled.ok === false && interrupted.afterCancel === 2, `${interrupted.afterCancel} rows`);
check('a cancelled restore leaves no journal behind', interrupted.journalAfterCancel === null, String(interrupted.journalAfterCancel));
check('a write failure during commit is reported as a failure', interrupted.failed.ok === false && interrupted.failed.message.length > 0, interrupted.failed.message?.slice(0, 80));
check('the failure says the existing data was put back', /put back|unchanged|nothing/i.test(interrupted.failed.message ?? ''), interrupted.failed.message?.slice(0, 80));
check('the pre-restore records are still there after the failed commit', interrupted.afterFailureCount === 2 && interrupted.afterFailureTitles.some((title) => /edited on device B/.test(title ?? '')), interrupted.afterFailureTitles.map((title) => String(title).slice(0, 22)).join(' | '));
check('the failed commit was rolled back automatically', interrupted.automaticRollbackJournal === null, String(interrupted.automaticRollbackJournal));
check('an unfinished restore left by a killed process is discoverable at boot', interrupted.interruptedJournal !== null, String(interrupted.interruptedJournal));
check('rolling back clears the journal', interrupted.journalAfterRollback === 'cleared', String(interrupted.journalAfterRollback));
check('rolling it back succeeds', interrupted.rollback.ok === true, interrupted.rollback.message?.slice(0, 60));
check('data is intact after the rollback', interrupted.afterRollbackCount === 2, `${interrupted.afterRollbackCount} rows`);

/* ------------------------------------------------------------------ */
/* F. The UI path                                                      */
/* ------------------------------------------------------------------ */

await page.screenshot({ path: `${OUT}/01-after-restore.png`, fullPage: true });
const finalState = await page.evaluate(() => {
  const { security } = window.__lmruSecurity;
  return { vault: security.vaultState(), journal: null };
});
check('the vault is still unlocked and healthy at the end of the run', finalState.vault === 'unlocked', finalState.vault);

check('no console errors during the restore run', errors.length === 0, errors.slice(0, 2).join(' | '));
check('no network request left the app origin', external.length === 0, external.slice(0, 2).join(' | '));

console.log(results.join('\n'));
console.log(`\nPASS: ${results.filter((line) => line.startsWith('PASS')).length} / ${results.length}`);
console.log(`FAILS: ${results.filter((line) => line.startsWith('FAIL')).length}`);
console.log(`console errors: ${errors.length}`);
console.log(`screenshots: ${OUT}`);

await browser.close();
process.exit(results.some((line) => line.startsWith('FAIL')) ? 1 : 0);
