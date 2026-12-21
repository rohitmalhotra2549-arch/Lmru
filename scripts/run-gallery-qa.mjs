#!/usr/bin/env node
/** Start/reuse local Vite and execute Playwright gallery suites one at a time. */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.LMRU_QA_PORT ?? 5173);
const base = process.env.LMRU_QA_BASE ?? `http://127.0.0.1:${port}`;
const perSuiteTimeoutMs = Number(process.env.LMRU_QA_TIMEOUT_MS ?? 180_000);
const coreSuites = [
  'qa-gallery-bridge.mjs',
  'qa-gallery-permissions.mjs',
  'qa-gallery-pagination.mjs',
  'qa-gallery-scanner.mjs',
  'qa-gallery-dedupe.mjs',
  'qa-gallery-privacy.mjs',
];
const uiSuites = ['qa-gallery-ui.mjs'];
const selectedSuite = ['scanner', 'dedupe', 'privacy', 'permissions', 'pagination', 'bridge']
  .find((name) => process.argv.includes(`--${name}`));
const suites = selectedSuite
  ? [`qa-gallery-${selectedSuite}.mjs`]
  : process.argv.includes('--ui')
    ? uiSuites
    : process.argv.includes('--all')
      ? [...coreSuites, ...uiSuites]
      : coreSuites;
let server = null;

async function isAppReady() {
  try {
    const response = await fetch(base, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

async function ensureServer() {
  if (await isAppReady()) {
    console.log(`Using existing Vite server at ${base}`);
    return;
  }
  const viteBin = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  server = spawn(process.execPath, [viteBin, '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
    cwd: root,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: process.env,
  });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`Vite exited before ready (code ${server.exitCode}).`);
    if (await isAppReady()) {
      console.log(`Started Vite server at ${base}`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Vite did not become ready at ${base} within 30 seconds.`);
}

function stopProcessGroup(child, signal) {
  if (child.pid) {
    try {
      // Each test runs detached so a timeout also reaps Chromium descendants.
      process.kill(-child.pid, signal);
      return;
    } catch { /* fall through for a process that already exited */ }
  }
  try { child.kill(signal); } catch { /* already gone */ }
}

function runSuite(suite, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [suite], {
      cwd: root,
      detached: true,
      stdio: 'inherit',
      env,
    });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(result);
    };
    const timeout = setTimeout(() => {
      console.error(`TIMEOUT — ${suite} exceeded ${perSuiteTimeoutMs} ms; stopping its process group.`);
      stopProcessGroup(child, 'SIGTERM');
      setTimeout(() => stopProcessGroup(child, 'SIGKILL'), 1500).unref();
      finish({ ok: false, reason: 'timeout' });
    }, perSuiteTimeoutMs);
    child.once('error', (error) => finish({ ok: false, reason: error.message }));
    child.once('exit', (code, signal) => finish({ ok: code === 0, reason: `exit ${code ?? 'unknown'}${signal ? ` (${signal})` : ''}` }));
  });
}

async function stopServer() {
  if (!server || server.exitCode !== null) return;
  server.kill('SIGTERM');
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (server.exitCode === null) server.kill('SIGKILL');
      resolve();
    }, 2500);
    server.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

let failed = 0;
try {
  await ensureServer();
  const env = { ...process.env, LMRU_QA_BASE: base };
  for (const suite of suites) {
    console.log(`\n=== ${suite} (serial, timeout ${perSuiteTimeoutMs} ms) ===`);
    const result = await runSuite(suite, env);
    if (!result.ok) {
      failed += 1;
      console.error(`FAIL/BLOCKED — ${suite}: ${result.reason}`);
    } else {
      console.log(`PASS — ${suite}`);
    }
  }
  console.log(`\nGALLERY QA: ${suites.length - failed}/${suites.length} suites passed; ${failed} failed or blocked.`);
} catch (error) {
  failed += 1;
  console.error(`GALLERY QA BLOCKED: ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await stopServer();
}

process.exitCode = failed === 0 ? 0 : 1;
