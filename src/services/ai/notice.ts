/**
 * P30 — the one place the Ask AI screen's provider notice is worded.
 *
 * Four honest states, plus the local layer that always runs:
 *   1. not-configured → "Claude AI is not configured."
 *   2. available      → "Claude is available but external processing is turned off."
 *   3. connected      → "Connected to Anthropic Claude."
 *   4. unavailable    → "Claude is temporarily unavailable. Try again."
 *
 * The sentence about the local engine is always true and always shown: every
 * question is retrieved locally first, whether or not Claude writes the answer.
 */

import type { AiPrivacySettings } from '../../types';
import type { AnthropicConnectionStatus } from '../interfaces';

export type AskNoticeState = 'not-configured' | 'available' | 'restricted' | 'connected' | 'unavailable';

export interface AskNotice {
  state: AskNoticeState;
  headline: string;
  detail: string;
  /** The local retrieval layer that runs for every question. */
  local: string;
  model: string | null;
}

const LOCAL_LINE =
  'Your question is always matched against memories stored on this device first; Claude only sees the few records retrieved for it, and its answer is checked against those records before it is shown.';

export function askNotice(
  status: AnthropicConnectionStatus,
  privacy: AiPrivacySettings,
  lastAnswerWasLocal = true,
): AskNotice {
  const capabilityOff = privacy.disabledCapabilities.includes('complex-qa');
  const consentOn = privacy.externalProcessing && !capabilityOff;

  if (status.lastError && !status.verified) {
    return {
      state: 'unavailable',
      headline: 'Claude is temporarily unavailable. Try again.',
      detail: status.lastError,
      local: LOCAL_LINE,
      model: null,
    };
  }

  if (!status.verified) {
    return {
      state: 'not-configured',
      headline: 'Claude AI is not configured.',
      detail:
        'No Claude proxy is connected, so answers come from the LMRU local rule-based retrieval engine only — no language model, nothing sent anywhere.',
      local: LOCAL_LINE,
      model: null,
    };
  }

  if (!consentOn) {
    return {
      state: 'available',
      headline: 'Claude is available but external processing is turned off.',
      detail:
        'Answers come from the LMRU local rule-based retrieval engine. Turn on “Use Claude AI” in AI providers to let Claude write answers from retrieved records.',
      local: LOCAL_LINE,
      model: status.model,
    };
  }

  if (!privacy.sendMemoryText && !privacy.sendDocumentText) {
    // Consent is on, but both excerpt permissions are off: nothing may be
    // sent, so the honest state is the local engine — and say why.
    return {
      state: 'restricted',
      headline: 'Claude is connected, but sending memory text is turned off.',
      detail:
        'Turn on “Memory text” in AI privacy to let Claude write answers from retrieved records. Until then, answers come from the LMRU local rule-based retrieval engine.',
      local: LOCAL_LINE,
      model: status.model,
    };
  }

  if (status.lastError && lastAnswerWasLocal) {
    return {
      state: 'unavailable',
      headline: 'Claude is temporarily unavailable. Try again.',
      detail: `${status.lastError} The last answer came from the local engine instead.`,
      local: LOCAL_LINE,
      model: status.model,
    };
  }

  return {
    state: 'connected',
    headline: 'Connected to Anthropic Claude.',
    detail: `Claude writes answers from the records retrieved for your question${status.model ? ` (model ${status.model})` : ''}. The question and the retrieved excerpts are sent through the LMRU proxy to Anthropic; your full library, gallery and vault are not.`,
    local: LOCAL_LINE,
    model: status.model,
  };
}
