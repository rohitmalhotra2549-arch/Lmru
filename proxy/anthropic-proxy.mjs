#!/usr/bin/env node
/**
 * LMRU Anthropic proxy (P30) — the only place the Anthropic API key exists.
 *
 * A dependency-free Node server. It is deliberately small so it can be
 * deployed to any host that runs Node (a VPS, a container, a function host
 * with a request entry point): the key is read from this process's own
 * environment (`ANTHROPIC_API_KEY`) and is never written anywhere else.
 *
 *   · the app never sees the key — it only knows this proxy's URL;
 *   · the proxy never logs a prompt, a memory excerpt or the key;
 *   · model ids are resolved at run time from Anthropic's own /v1/models
 *     (an id from a report or an old build is never assumed to exist);
 *   · requests are bounded: body size, message count, characters, max_tokens,
 *     allow-listed model, per-IP rate limit, optional shared client token;
 *   · errors are structured ({ error: { code, message } }) and contain no
 *     secret, no upstream body dump and no stack.
 *
 * Endpoints
 *   GET  /health      → { ok, service, keyConfigured, models:{quick,detailed,explore} }
 *   GET  /v1/models   → the allow-listed model ids the proxy will accept
 *   POST /v1/chat     → { system?, messages:[{role:'user'|'assistant',content}], mode?, model?, max_tokens?, stream? }
 *
 * Environment
 *   ANTHROPIC_API_KEY     required for real answers (server-side secret)
 *   PORT                  default 8787
 *   HOST                  default 0.0.0.0
 *   MODEL_QUICK           optional override (must exist in Anthropic's list)
 *   MODEL_DETAILED        optional override
 *   MODEL_EXPLORE         optional override
 *   ALLOWED_ORIGINS       comma-separated browser origins, or * (default *)
 *   CLIENT_TOKEN          optional shared token; when set, /v1/chat requires
 *                         header  x-lmru-client: <token>
 *   RATE_LIMIT_MAX        requests per window per IP, default 30
 *   RATE_LIMIT_WINDOW_MS  default 60000
 *   MAX_TOKENS_CAP        default 1024
 *   UPSTREAM_TIMEOUT_MS   default 25000
 */

import http from 'node:http';

const VERSION = '1.0.0';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const ANTHROPIC_MODELS_URL = 'https://api.anthropic.com/v1/models?limit=100';
const ANTHROPIC_VERSION = '2023-06-01';

const API_KEY = (process.env.ANTHROPIC_API_KEY ?? '').trim();
const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '0.0.0.0';
const CLIENT_TOKEN = (process.env.CLIENT_TOKEN ?? '').trim();
// Vercel production functions must never become an unauthenticated paid proxy.
const CLIENT_TOKEN_REQUIRED = Boolean(process.env.VERCEL) || Boolean(CLIENT_TOKEN);
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? '*')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const RATE_LIMIT_MAX = Number(process.env.RATE_LIMIT_MAX ?? 30);
const RATE_LIMIT_WINDOW_MS = Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60_000);
const MAX_TOKENS_CAP = Number(process.env.MAX_TOKENS_CAP ?? 1024);
const UPSTREAM_TIMEOUT_MS = Number(process.env.UPSTREAM_TIMEOUT_MS ?? 25_000);

const LIMITS = {
  bodyBytes: 64 * 1024,
  messages: 8,
  charsPerMessage: 12_000,
  totalChars: 28_000,
  defaultMaxTokens: 500,
};

/* ------------------------------------------------------------------ */
/* model resolution — always from Anthropic's list, cached 10 minutes  */
/* ------------------------------------------------------------------ */

let modelCache = { at: 0, ids: [] };
const MODEL_TTL_MS = 10 * 60 * 1000;

async function listModels() {
  if (Date.now() - modelCache.at < MODEL_TTL_MS && modelCache.ids.length > 0) {
    return modelCache.ids;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(ANTHROPIC_MODELS_URL, {
      headers: { 'x-api-key': API_KEY, 'anthropic-version': ANTHROPIC_VERSION },
      signal: controller.signal,
    });
    if (!response.ok) {
      const error = new Error('models_unavailable');
      error.status = response.status;
      throw error;
    }
    const data = await response.json();
    const ids = Array.isArray(data?.data)
      ? data.data.map((m) => m?.id).filter((id) => typeof id === 'string' && id.length > 0)
      : [];
    if (ids.length > 0) modelCache = { at: Date.now(), ids };
    return ids;
  } finally {
    clearTimeout(timer);
  }
}

/** Parse a Claude id like `claude-haiku-5-5` or `claude-haiku-4-5-20251001`. */
function versionOf(id, family) {
  const rest = id.slice(`claude-${family}-`.length);
  const parts = rest.split('-').map((p) => Number(p));
  // A trailing 8-digit date is a snapshot stamp, not a version component.
  const version = parts.filter((n) => Number.isFinite(n) && n < 10_000);
  const dated = /\d{8}$/.test(rest) ? 0 : 1; // prefer the moving alias on a tie
  return { version, dated, length: id.length };
}

function bestOfFamily(ids, family) {
  const familyIds = ids.filter((id) => id.startsWith(`claude-${family}-`));
  if (familyIds.length === 0) return null;
  familyIds.sort((a, b) => {
    const va = versionOf(a, family);
    const vb = versionOf(b, family);
    const len = Math.max(va.version.length, vb.version.length);
    for (let i = 0; i < len; i += 1) {
      const d = (vb.version[i] ?? 0) - (va.version[i] ?? 0);
      if (d !== 0) return d;
    }
    if (va.dated !== vb.dated) return vb.dated - va.dated;
    return va.length - vb.length;
  });
  return familyIds[0];
}

function resolveModels(ids) {
  const pick = (envName, family) => {
    const override = (process.env[envName] ?? '').trim();
    if (override && ids.includes(override)) return override;
    return bestOfFamily(ids, family);
  };
  return {
    quick: pick('MODEL_QUICK', 'haiku'),
    detailed: pick('MODEL_DETAILED', 'sonnet'),
    explore: pick('MODEL_EXPLORE', 'sonnet'),
  };
}

/* ------------------------------------------------------------------ */
/* rate limit — per IP, in memory, fixed window                        */
/* ------------------------------------------------------------------ */

const hits = new Map();

function rateLimited(ip) {
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || now - entry.start >= RATE_LIMIT_WINDOW_MS) {
    hits.set(ip, { start: now, count: 1 });
    if (hits.size > 5000) hits.clear();
    return false;
  }
  entry.count += 1;
  return entry.count > RATE_LIMIT_MAX;
}

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

function corsHeaders(origin) {
  const allowAll = ALLOWED_ORIGINS.includes('*');
  const allowed = allowAll || (origin && ALLOWED_ORIGINS.includes(origin));
  return {
    'access-control-allow-origin': allowAll ? '*' : allowed ? origin : 'null',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type, x-lmru-client',
    'access-control-max-age': '600',
    vary: 'Origin',
  };
}

function send(res, status, body, origin) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    // An oversized upload may still be streaming in: answer, then close, so the
    // client reads the structured error instead of a dropped socket.
    ...(status === 413 ? { connection: 'close' } : {}),
    ...corsHeaders(origin),
  });
  res.end(payload);
}

function fail(res, status, code, message, origin) {
  send(res, status, { error: { code, message } }, origin);
}

function readBody(req) {
  // Vercel's Node functions may expose an already-parsed body; the standalone
  // Node server instead provides a readable request stream.
  if (req.body !== undefined) {
    try {
      const raw = typeof req.body === 'string' || Buffer.isBuffer(req.body)
        ? String(req.body)
        : JSON.stringify(req.body);
      if (Buffer.byteLength(raw, 'utf8') > LIMITS.bodyBytes) {
        return Promise.reject(Object.assign(new Error('payload_too_large'), { code: 'payload_too_large' }));
      }
      return Promise.resolve(raw);
    } catch {
      return Promise.reject(Object.assign(new Error('read_failed'), { code: 'bad_request' }));
    }
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    req.on('data', (chunk) => {
      if (settled) return; // draining an oversized body; the 413 is already on its way
      size += chunk.length;
      if (size > LIMITS.bodyBytes) {
        settled = true;
        chunks.length = 0;
        reject(Object.assign(new Error('payload_too_large'), { code: 'payload_too_large' }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!settled) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', () => {
      if (!settled) reject(Object.assign(new Error('read_failed'), { code: 'bad_request' }));
    });
  });
}

function textOf(message) {
  if (!message || !Array.isArray(message.content)) return '';
  return message.content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('');
}

/* ------------------------------------------------------------------ */
/* upstream call with one retry for transient statuses                 */
/* ------------------------------------------------------------------ */

async function callAnthropic(payload, { stream = false } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), UPSTREAM_TIMEOUT_MS);
    try {
      const response = await fetch(ANTHROPIC_URL, {
        method: 'POST',
        headers: {
          'x-api-key': API_KEY,
          'anthropic-version': ANTHROPIC_VERSION,
          'content-type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      if (response.ok) {
        clearTimeout(timer);
        return { ok: true, response };
      }
      const status = response.status;
      let upstreamType = '';
      let upstreamMessage = '';
      try {
        const body = await response.json();
        upstreamType = body?.error?.type ?? '';
        // The upstream message is about the request shape (e.g. a deprecated
        // parameter); it never contains the key. Keep it short and single-line.
        upstreamMessage = typeof body?.error?.message === 'string'
          ? body.error.message.replace(/\s+/g, ' ').slice(0, 200)
          : '';
      } catch {
        /* a non-JSON error body is not worth echoing */
      }
      lastError = { status, upstreamType, upstreamMessage };
      const transient = status === 429 || status === 529 || status >= 500;
      if (!transient || attempt === 2) break;
      const retryAfter = Number(response.headers.get('retry-after'));
      await new Promise((r) => setTimeout(r, Number.isFinite(retryAfter) ? Math.min(retryAfter * 1000, 2500) : 700));
    } catch (error) {
      lastError = { status: 0, timeout: error?.name === 'AbortError' };
      if (attempt === 2) break;
      await new Promise((r) => setTimeout(r, 500));
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, stream, ...lastError };
}

/* ------------------------------------------------------------------ */
/* routes                                                              */
/* ------------------------------------------------------------------ */

async function handleHealth(res, origin) {
  let ids = [];
  let modelsError = null;
  let models = resolveModels(ids);
  if (!API_KEY) {
    modelsError = 'key_not_configured';
  } else if (CLIENT_TOKEN_REQUIRED && !CLIENT_TOKEN) {
    modelsError = 'client_auth_not_configured';
  } else {
    try {
      ids = await listModels();
      models = resolveModels(ids);
    } catch (error) {
      modelsError = error?.status === 401 || error?.status === 403 ? 'key_rejected' : 'models_unreachable';
    }
  }
  send(
    res,
    200,
    {
      ok: Boolean(API_KEY) && modelsError === null && Boolean(models.quick),
      service: 'lmru-anthropic-proxy',
      version: VERSION,
      keyConfigured: Boolean(API_KEY),
      clientTokenRequired: CLIENT_TOKEN_REQUIRED,
      clientTokenConfigured: Boolean(CLIENT_TOKEN),
      modelsError,
      models,
      time: new Date().toISOString(),
    },
    origin,
  );
}

async function handleModels(res, origin) {
  if (!API_KEY) return fail(res, 503, 'not_configured', 'The proxy has no Anthropic key configured.', origin);
  try {
    const ids = await listModels();
    const models = resolveModels(ids);
    send(res, 200, { models, allowed: [...new Set(Object.values(models).filter(Boolean))] }, origin);
  } catch {
    fail(res, 502, 'upstream_unavailable', 'The model list could not be read from Anthropic.', origin);
  }
}

function validateChat(body) {
  if (!body || typeof body !== 'object') return 'The request body must be a JSON object.';
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) return 'messages must be a non-empty array.';
  if (messages.length > LIMITS.messages) return `Too many messages (max ${LIMITS.messages}).`;
  let total = 0;
  for (const message of messages) {
    if (!message || (message.role !== 'user' && message.role !== 'assistant')) {
      return 'Each message needs role user or assistant.';
    }
    if (typeof message.content !== 'string' || message.content.length === 0) {
      return 'Each message needs non-empty string content.';
    }
    if (message.content.length > LIMITS.charsPerMessage) return 'A message is too long.';
    total += message.content.length;
  }
  if (typeof body.system === 'string') {
    if (body.system.length > LIMITS.charsPerMessage) return 'The system prompt is too long.';
    total += body.system.length;
  }
  if (total > LIMITS.totalChars) return 'The request is too large.';
  if (body.max_tokens !== undefined) {
    const n = Number(body.max_tokens);
    if (!Number.isFinite(n) || n < 1 || n > MAX_TOKENS_CAP) return 'max_tokens is out of range.';
  }
  return null;
}

async function handleChat(req, res, origin, started) {
  if (CLIENT_TOKEN_REQUIRED && !CLIENT_TOKEN) {
    return fail(res, 503, 'client_auth_not_configured', 'The proxy is missing its required client access code.', origin);
  }
  if (CLIENT_TOKEN_REQUIRED) {
    const given = req.headers['x-lmru-client'];
    if (typeof given !== 'string' || given !== CLIENT_TOKEN) {
      return fail(res, 401, 'client_unauthorized', 'A valid proxy access code is required.', origin);
    }
  }
  if (!API_KEY) {
    return fail(res, 503, 'not_configured', 'The proxy has no Anthropic key configured.', origin);
  }

  let raw;
  try {
    raw = await readBody(req);
  } catch (error) {
    const code = error?.code ?? 'bad_request';
    return fail(
      res,
      code === 'payload_too_large' ? 413 : 400,
      code,
      code === 'payload_too_large' ? 'The request body is too large.' : 'The request could not be read.',
      origin,
    );
  }

  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(res, 400, 'bad_request', 'The request body is not valid JSON.', origin);
  }

  const problem = validateChat(body);
  if (problem) return fail(res, 400, 'bad_request', problem, origin);

  let ids;
  try {
    ids = await listModels();
  } catch (error) {
    const status = error?.status;
    if (status === 401 || status === 403) {
      return fail(res, 502, 'upstream_auth', 'The proxy could not authenticate with Anthropic.', origin);
    }
    return fail(res, 502, 'upstream_unavailable', 'The Anthropic model list is unreachable.', origin);
  }

  const models = resolveModels(ids);
  const allowed = new Set(Object.values(models).filter(Boolean));
  const mode = body.mode === 'detailed' || body.mode === 'explore' ? body.mode : 'quick';
  const requested = typeof body.model === 'string' && body.model.length > 0 ? body.model : models[mode];
  if (!requested || !allowed.has(requested)) {
    return fail(res, 400, 'model_not_allowed', 'That model is not allowed by this proxy.', origin);
  }

  const maxTokens = Math.min(
    MAX_TOKENS_CAP,
    Number.isFinite(Number(body.max_tokens)) ? Number(body.max_tokens) : LIMITS.defaultMaxTokens,
  );

  const payload = {
    model: requested,
    max_tokens: maxTokens,
    messages: body.messages.map((m) => ({ role: m.role, content: m.content })),
  };
  if (typeof body.system === 'string' && body.system.length > 0) payload.system = body.system;
  if (typeof body.temperature === 'number' && body.temperature >= 0 && body.temperature <= 1) {
    payload.temperature = body.temperature;
  }
  if (body.stream === true) payload.stream = true;

  if (payload.stream) {
    const outcome = await callAnthropic(payload, { stream: true });
    if (!outcome.ok) {
      const status = outcome.status;
      if (status === 401 || status === 403) {
        return fail(res, 502, 'upstream_auth', 'The proxy could not authenticate with Anthropic.', origin);
      }
      if (status === 429) return fail(res, 429, 'upstream_rate_limit', 'Anthropic is rate limiting. Try again shortly.', origin);
      if (status >= 500 || status === 0) {
        return fail(res, 502, 'upstream_unavailable', 'Anthropic is unavailable right now.', origin);
      }
      return fail(res, 400, 'bad_request', 'Anthropic rejected the request.', origin);
    }
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
      ...corsHeaders(origin),
    });
    const reader = outcome.response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        res.write(Buffer.from(value));
      }
    } catch {
      /* the client went away mid-stream; nothing to clean up */
    }
    res.end();
    log('POST /v1/chat(stream)', 200, started, `model=${requested} mode=${mode}`);
    return;
  }

  const outcome = await callAnthropic(payload);
  if (!outcome.ok) {
    const status = outcome.status;
    if (outcome.timeout) return fail(res, 504, 'timeout', 'Anthropic took too long to answer.', origin);
    if (status === 401 || status === 403) {
      return fail(res, 502, 'upstream_auth', 'The proxy could not authenticate with Anthropic.', origin);
    }
    if (status === 429) return fail(res, 429, 'upstream_rate_limit', 'Anthropic is rate limiting. Try again shortly.', origin);
    if (status === 400) {
      const detail = outcome.upstreamMessage ? `Anthropic rejected the request: ${outcome.upstreamMessage}` : 'Anthropic rejected the request.';
      return fail(res, 400, 'bad_request', detail, origin);
    }
    return fail(res, 502, 'upstream_unavailable', 'Anthropic is unavailable right now.', origin);
  }

  let data;
  try {
    data = await outcome.response.json();
  } catch {
    return fail(res, 502, 'upstream_unavailable', 'Anthropic returned an unreadable response.', origin);
  }

  const text = textOf(data);
  log(
    'POST /v1/chat',
    200,
    started,
    `model=${data?.model ?? requested} mode=${mode} in=${data?.usage?.input_tokens ?? '?'} out=${data?.usage?.output_tokens ?? '?'}`,
  );
  send(
    res,
    200,
    {
      text,
      model: data?.model ?? requested,
      finishReason: data?.stop_reason ?? null,
      usage: {
        input_tokens: data?.usage?.input_tokens ?? 0,
        output_tokens: data?.usage?.output_tokens ?? 0,
      },
      requestId: data?.id ?? null,
    },
    origin,
  );
}

/** One log line per request. Method, path, status, duration, sizes — never content. */
function log(route, status, started, extra = '') {
  const ms = Date.now() - started;
  process.stdout.write(`[lmru-proxy] ${route} ${status} ${ms}ms ${extra}\n`.trimEnd() + '\n');
}

/* ------------------------------------------------------------------ */
/* server                                                              */
/* ------------------------------------------------------------------ */

async function handleRequest(req, res) {
  const started = Date.now();
  const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const forwarded = req.headers['x-forwarded-for'];
  const ip = (typeof forwarded === 'string' ? forwarded.split(',')[0].trim() : '')
    || req.headers['x-real-ip']
    || req.socket?.remoteAddress
    || 'unknown';
  const url = new URL(req.url ?? '/', 'http://localhost');

  if (req.method === 'OPTIONS') {
    res.writeHead(204, corsHeaders(origin));
    res.end();
    return;
  }

  try {
    if (req.method === 'GET' && url.pathname === '/health') return await handleHealth(res, origin);
    if (req.method === 'GET' && (url.pathname === '/v1/models' || url.pathname === '/models')) {
      return await handleModels(res, origin);
    }
    if (req.method === 'POST' && (url.pathname === '/v1/chat' || url.pathname === '/chat')) {
      if (rateLimited(ip)) {
        return fail(res, 429, 'rate_limited', 'Too many requests. Wait a moment and try again.', origin);
      }
      return await handleChat(req, res, origin, started);
    }
    return fail(res, 404, 'not_found', 'Unknown route.', origin);
  } catch {
    // Never leak a stack, a key or a body.
    try {
      fail(res, 500, 'proxy_error', 'The proxy failed to handle this request.', origin);
    } catch {
      res.destroy();
    }
  }
}

const server = http.createServer(handleRequest);

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  server.listen(PORT, HOST, () => {
    process.stdout.write(
      `[lmru-proxy] listening on http://${HOST}:${PORT} · key ${API_KEY ? 'configured' : 'MISSING'} · client token ${CLIENT_TOKEN ? 'required' : 'not set'}\n`,
    );
  });
}

export { server, handleRequest, resolveModels, bestOfFamily, validateChat };
