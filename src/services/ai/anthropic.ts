/**
 * Anthropic Claude provider (P30).
 *
 * A real `ChatCompletionProvider` that talks to LMRU's own proxy
 * (`proxy/anthropic-proxy.mjs`) — never to api.anthropic.com directly. The
 * proxy holds the API key server-side; nothing in this file, in the bundle,
 * in localStorage or in the APK contains a key.
 *
 * What this file owns:
 *   · the non-secret provider state (`ai.anthropic`): proxy URL, the last
 *     verification result, the model ids the proxy reported, the last
 *     successful check — written through the storage layer, sealed when a
 *     vault exists;
 *   · `verify()` — one `GET /health` to decide whether Claude is really
 *     reachable. `configured: true` is set only after that check succeeds;
 *   · `AnthropicChatProvider` — one `POST /v1/chat` per request under the
 *     shared `runWithPolicy` (timeout, bounded retry for transient errors,
 *     cancellation). Auth failures are never retried.
 *
 * The prompt it receives is built by `buildGroundedPrompt()` from retrieved
 * evidence only. This file never reads the memory store.
 */

import type { AiChatRequest, AiChatResult, AiProviderDescriptor } from '../../types';
import type { ChatCompletionProvider } from '../interfaces';
import { AiProviderError } from './providers';
import { read, write } from '../local/storage';
import { secureStorageBridge } from '../native/secureStorage';

export const ANTHROPIC_STATE_KEY = 'ai.anthropic';
const CLIENT_ACCESS_KEY = 'lmru.ai.proxy-client-token';

/** Timeout and retry for a provider answer. Slower than a local rule answer, still bounded. */
export const ANTHROPIC_RUN = { timeoutMs: 28_000, maxAttempts: 2, backoffMs: 400 };

/** A released build can pin the proxy URL so a user cannot be tricked into pointing elsewhere. */
const BUILD_PROXY_URL = (import.meta.env.VITE_AI_PROXY_URL ?? '').trim();

export interface AnthropicState {
  /** Base URL of the LMRU proxy. Empty = same-origin `/api` (dev server proxy). */
  proxyUrl: string;
  /** Pinned from the build when VITE_AI_PROXY_URL was set. */
  pinned: boolean;
  /** True only after a real `/health` check reported key + models ready. */
  verified: boolean;
  /** When the last successful check happened (shown on the settings screen). */
  verifiedAt: string | null;
  /** When Claude last answered successfully. */
  lastOkAt: string | null;
  models: { quick: string | null; detailed: string | null; explore: string | null };
  model: string | null;
  lastError: string | null;
}

const EMPTY_STATE: AnthropicState = {
  proxyUrl: '',
  pinned: false,
  verified: false,
  verifiedAt: null,
  lastOkAt: null,
  models: { quick: null, detailed: null, explore: null },
  model: null,
  lastError: null,
};

export function readAnthropicState(): AnthropicState {
  const stored = read<Partial<AnthropicState>>(ANTHROPIC_STATE_KEY, {});
  const state: AnthropicState = {
    ...EMPTY_STATE,
    ...stored,
    models: { ...EMPTY_STATE.models, ...(stored.models ?? {}) },
    pinned: Boolean(BUILD_PROXY_URL),
    proxyUrl: BUILD_PROXY_URL || (stored.proxyUrl ?? ''),
  };
  return state;
}

function writeAnthropicState(state: AnthropicState): void {
  // `pinned` is derived from the build, not stored.
  const { pinned: _pinned, ...rest } = state;
  write(ANTHROPIC_STATE_KEY, rest);
}

/** Base URL a request goes to: an absolute URL, or `/api` on the same origin. */
export function proxyBase(state: AnthropicState = readAnthropicState()): string {
  const raw = (state.proxyUrl || '/api').trim();
  return raw.endsWith('/') ? raw.slice(0, -1) : raw;
}

/** Plain-language availability for the screens. */
export type AnthropicAvailability = 'ready' | 'not-configured' | 'unverified' | 'unreachable';

export interface AnthropicStatus {
  availability: AnthropicAvailability;
  configured: boolean;
  verified: boolean;
  verifiedAt: string | null;
  lastOkAt: string | null;
  model: string | null;
  models: AnthropicState['models'];
  proxyUrl: string;
  pinned: boolean;
  lastError: string | null;
}

export class AnthropicConnectionService {
  /** Always read from storage: the vault may hydrate after this module loads. */
  get(): AnthropicState {
    const s = readAnthropicState();
    return { ...s, models: { ...s.models } };
  }

  status(): AnthropicStatus {
    const s = this.get();
    const availability: AnthropicAvailability = s.verified
      ? 'ready'
      : s.lastError
        ? 'unreachable'
        : 'not-configured';
    return {
      availability,
      configured: s.verified,
      verified: s.verified,
      verifiedAt: s.verifiedAt,
      lastOkAt: s.lastOkAt,
      model: s.model,
      models: { ...s.models },
      proxyUrl: proxyBase(s),
      pinned: s.pinned,
      lastError: s.lastError,
    };
  }

  /**
   * Store the revocable proxy access code in Android Keystore-backed storage.
   * It is never written to localStorage or bundled in the APK. Browser builds
   * refuse storage rather than pretending a browser can protect a secret.
   */
  async setClientAccessCode(value: string): Promise<boolean> {
    const token = value.trim();
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
      throw new AiProviderError('rejected', 'Use a 32–128 character access code made of letters, numbers, _ or -.', false);
    }
    const result = await secureStorageBridge.set(CLIENT_ACCESS_KEY, token);
    if (!result.ok) throw new AiProviderError('unavailable', result.error.message, false);
    return true;
  }

  async clearClientAccessCode(): Promise<void> {
    const result = await secureStorageBridge.remove(CLIENT_ACCESS_KEY);
    if (!result.ok && result.error.code !== 'not-found') {
      throw new AiProviderError('unavailable', result.error.message, false);
    }
  }

  async hasClientAccessCode(): Promise<boolean> {
    const result = await secureStorageBridge.get(CLIENT_ACCESS_KEY);
    if (!result.ok) return false;
    return Boolean(result.data?.trim());
  }

  async requireClientAccessCode(): Promise<string> {
    const result = await secureStorageBridge.get(CLIENT_ACCESS_KEY);
    if (!result.ok || !result.data?.trim()) {
      throw new AiProviderError(
        'unavailable',
        'Add the proxy access code in AI Providers before enabling Claude.',
        false,
      );
    }
    return result.data.trim();
  }

  /** Change the proxy URL (non-secret). Clears the previous verification. */
  async setProxyUrl(url: string): Promise<AnthropicStatus> {
    const current = this.get();
    if (current.pinned) return this.status();
    const cleaned = url.trim().replace(/\/+$/, '');
    if (cleaned && !/^https?:\/\//i.test(cleaned) && !cleaned.startsWith('/')) {
      throw new AiProviderError('rejected', 'The proxy URL must start with https:// (or be a path like /api).', false);
    }
    if (/^http:\/\//i.test(cleaned)) {
      // HTTPS only, except loopback for local testing.
      if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(cleaned)) {
        throw new AiProviderError('rejected', 'The proxy URL must use https://.', false);
      }
    }
    writeAnthropicState({
      ...EMPTY_STATE,
      proxyUrl: cleaned,
      verified: false,
      verifiedAt: null,
      lastOkAt: null,
    });
    return this.status();
  }

  /**
   * One real `GET /health` to the proxy. This is what flips `configured` to
   * true — never a guess, never a default.
   */
  async verify(): Promise<AnthropicStatus> {
    const current = this.get();
    const base = proxyBase(current);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8_000);
    let next: AnthropicState;
    try {
      const response = await fetch(`${base}/health`, {
        method: 'GET',
        signal: controller.signal,
        headers: { accept: 'application/json' },
      });
      if (!response.ok) {
        next = { ...current, verified: false, lastError: `The proxy answered ${response.status}.` };
      } else {
        const data = (await response.json()) as {
          ok?: boolean;
          keyConfigured?: boolean;
          clientTokenRequired?: boolean;
          clientTokenConfigured?: boolean;
          models?: { quick?: string | null; detailed?: string | null; explore?: string | null };
          modelsError?: string | null;
        };
        if (!data.ok) {
          const reason =
            data.keyConfigured === false
              ? 'The proxy is running but has no Anthropic key configured.'
              : data.clientTokenRequired && !data.clientTokenConfigured
                ? 'The proxy is missing its required access-code configuration.'
                : data.modelsError === 'client_auth_not_configured'
                  ? 'The proxy is missing its required access-code configuration.'
                  : data.modelsError === 'key_rejected'
                    ? 'The proxy’s Anthropic key was rejected.'
                    : 'The proxy could not reach Anthropic.';
          next = { ...current, verified: false, lastError: reason };
        } else {
          const models = {
            quick: data.models?.quick ?? null,
            detailed: data.models?.detailed ?? null,
            explore: data.models?.explore ?? null,
          };
          next = {
            ...current,
            verified: true,
            verifiedAt: new Date().toISOString(),
            models,
            model: models.quick,
            lastError: null,
          };
        }
      }
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'AbortError';
      next = {
        ...current,
        verified: false,
        lastError: timedOut ? 'The proxy did not answer in time.' : 'The proxy could not be reached.',
      };
    } finally {
      clearTimeout(timer);
    }
    writeAnthropicState(next);
    return this.status();
  }

  /** A successful answer: the connection is healthy as of now. */
  markOk(): AnthropicStatus {
    const current = this.get();
    writeAnthropicState({ ...current, verified: true, lastOkAt: new Date().toISOString(), lastError: null });
    return this.status();
  }

  /** A transient failure (timeout, rate limit, unreachable): keep `verified`, record the reason. */
  noteError(reason: string): AnthropicStatus {
    const current = this.get();
    writeAnthropicState({ ...current, lastError: reason });
    return this.status();
  }

  /** The proxy refused the request (auth / not configured): no longer verified. */
  markUnverified(reason: string): AnthropicStatus {
    const current = this.get();
    writeAnthropicState({ ...current, verified: false, lastError: reason });
    return this.status();
  }
}

/* ------------------------------------------------------------------ */
/* the adapter                                                         */
/* ------------------------------------------------------------------ */

export class AnthropicChatProvider implements ChatCompletionProvider {
  private connection: AnthropicConnectionService;

  constructor(deps: { connection: AnthropicConnectionService }) {
    this.connection = deps.connection;
  }

  get descriptor(): AiProviderDescriptor {
    const s = this.connection.status();
    return {
      id: 'anthropic',
      name: 'Anthropic Claude',
      kind: 'remote',
      features: ['chat'],
      processing: 'remote',
      configured: s.configured,
      transport: 'adapter',
      note: s.configured
        ? `Claude writes answers from the records retrieved for your question. Requests go through the LMRU proxy; the API key stays on the server. Models: ${s.models.quick ?? '—'} (quick), ${s.models.detailed ?? '—'} (detailed).`
        : 'Claude is not configured. No proxy is verified, so nothing can be sent anywhere.',
    };
  }

  available(): boolean {
    return this.connection.status().configured;
  }

  async complete(request: AiChatRequest): Promise<AiChatResult> {
    const state = this.connection.get();
    if (!state.verified) {
      throw new AiProviderError('unavailable', 'Claude is not configured. Nothing was sent anywhere.', false);
    }
    const base = proxyBase(state);
    const clientAccessCode = await this.connection.requireClientAccessCode();
    const system = request.messages
      .filter((m) => m.role === 'system')
      .map((m) => m.content)
      .join('\n\n');
    const messages = request.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }));
    const mode = request.context.mode ?? 'quick';

    let response: Response;
    try {
      response = await fetch(`${base}/v1/chat`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'x-lmru-client': clientAccessCode,
        },
        body: JSON.stringify({
          system,
          messages,
          mode,
          // No sampling knobs: current Claude models reject `temperature`
          // (deprecated upstream). Grounding relies on the citation checker,
          // plus one repair round, not on decoding settings.
          max_tokens: request.maxOutputTokens ?? (mode === 'quick' ? 500 : 900),
        }),
        signal: request.signal,
      });
    } catch {
      if (request.signal?.aborted) {
        throw new AiProviderError('cancelled', 'The request was cancelled.', false);
      }
      this.connection.noteError('The Claude proxy could not be reached.');
      throw new AiProviderError('transport', 'The Claude proxy could not be reached.', true);
    }

    if (!response.ok) {
      let code = '';
      let message = '';
      try {
        const body = (await response.json()) as { error?: { code?: string; message?: string } };
        code = body.error?.code ?? '';
        message = body.error?.message ?? '';
      } catch {
        /* structured error bodies are the contract; a non-JSON body gets the generic text */
      }
      if (response.status === 401 || response.status === 403 || code === 'upstream_auth' || code === 'not_configured') {
        this.connection.markUnverified(message || 'The proxy refused the request.');
        throw new AiProviderError('rejected', message || 'Claude is not configured correctly and stopped answering.', false);
      }
      if (response.status === 429) {
        this.connection.noteError('Claude is rate-limited right now.');
        throw new AiProviderError('transport', message || 'Claude is rate-limited right now. Try again shortly.', true);
      }
      if (response.status === 400) {
        throw new AiProviderError('rejected', message || 'Claude could not answer that request.', false);
      }
      this.connection.noteError('Claude is temporarily unavailable.');
      throw new AiProviderError('transport', message || 'Claude is temporarily unavailable. Try again.', true);
    }

    let data: {
      text?: string;
      model?: string;
      finishReason?: string | null;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    try {
      data = (await response.json()) as typeof data;
    } catch {
      throw new AiProviderError('invalid-response', 'Claude returned an unreadable response.', true);
    }
    const text = (data.text ?? '').trim();
    if (!text) {
      this.connection.noteError('Claude returned an empty answer.');
      throw new AiProviderError('invalid-response', 'Claude returned an empty answer, so nothing was shown from it.', true);
    }
    this.connection.markOk();
    return {
      text,
      model: data.model ?? state.model ?? 'claude',
      usage: {
        inputTokens: data.usage?.input_tokens ?? 0,
        outputTokens: data.usage?.output_tokens ?? 0,
      },
      finishReason: data.finishReason ?? undefined,
    };
  }
}
