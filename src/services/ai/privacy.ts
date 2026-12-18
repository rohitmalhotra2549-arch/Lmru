/**
 * AI privacy & consent (v1.2).
 *
 * One rule governs this file: nothing is sent anywhere unless a provider is
 * configured *and* the user has switched external processing on. Today the
 * second half is impossible — the toggle is locked off and no transport exists —
 * so `canUseExternal()` is always false. The screen says exactly that.
 *
 * The settings are stored locally, like everything else.
 */

import type { AiCapabilityId, AiPrivacyFact, AiPrivacySettings } from '../../types';
import type { AiPrivacyService, AiProviderRegistryService } from '../interfaces';
import { read, write } from '../local/storage';

const KEY = 'ai.privacy';

const DEFAULTS: AiPrivacySettings = {
  externalProcessing: false,
  sendMemoryText: false,
  sendDocumentText: false,
  sendConversationHistory: false,
  disabledCapabilities: [],
  updatedAt: new Date(0).toISOString(),
};

export class LocalAiPrivacyService implements AiPrivacyService {
  private providers: AiProviderRegistryService;

  constructor(deps: { providers: AiProviderRegistryService }) {
    this.providers = deps.providers;
  }

  async get(): Promise<AiPrivacySettings> {
    const stored = read<Partial<AiPrivacySettings>>(KEY, {});
    return { ...DEFAULTS, ...stored };
  }

  async update(patch: Partial<AiPrivacySettings>): Promise<AiPrivacySettings> {
    const current = await this.get();
    // External processing can only be switched on when a provider actually
    // exists. Trying to enable it without one is refused, not ignored.
    const configured = this.providers.list().some((status) => status.descriptor.configured &&
      status.descriptor.kind === 'remote');

    /* Asserting consent on — even when it is already on — re-enables the text
     * permissions, because the switch itself is the consent for excerpts. A
     * patch that names a permission explicitly still wins. */
    const turningOn = configured && patch.externalProcessing === true;
    const turningOff = patch.externalProcessing === false;
    const externalOn = configured && (patch.externalProcessing ?? current.externalProcessing);

    /* P30: the “Use Claude AI” switch and its consent sentence are the consent
     * for retrieved excerpts: “relevant memory text and your question may be
     * sent to Anthropic”. So switching it on also switches excerpt sending on
     * (unless the same call says otherwise), and switching it off takes every
     * text permission with it — nothing stays permitted while consent is off. */
    const next: AiPrivacySettings = {
      ...current,
      ...patch,
      externalProcessing: externalOn,
      sendMemoryText: turningOff
        ? false
        : turningOn
          ? (patch.sendMemoryText ?? true)
          : (patch.sendMemoryText ?? current.sendMemoryText),
      sendDocumentText: turningOff
        ? false
        : turningOn
          ? (patch.sendDocumentText ?? true)
          : (patch.sendDocumentText ?? current.sendDocumentText),
      sendConversationHistory: turningOff ? false : (patch.sendConversationHistory ?? current.sendConversationHistory),
      updatedAt: new Date().toISOString(),
    };
    write(KEY, next);
    return next;
  }

  async explain(): Promise<AiPrivacyFact[]> {
    const settings = await this.get();
    const remote = this.providers
      .list()
      .find((status) => status.descriptor.kind === 'remote' && status.descriptor.configured);
    const consentOn = Boolean(settings.externalProcessing);

    return [
      {
        label: 'Provider connected',
        value: remote
          ? consentOn
            ? `${remote.descriptor.name} (${remote.health}) — external processing is on.`
            : `${remote.descriptor.name} (${remote.health}) — verified, but external processing is off, so no request is sent.`
          : 'None. Claude is not connected — no proxy has been verified from this device.',
        guaranteed: !remote,
      },
      {
        label: 'Where processing happens',
        value: remote
          ? 'On this device for retrieval; the provider would write the answer remotely.'
          : 'Entirely on this device. Every answer is produced by local rules reading local records.',
        guaranteed: !remote,
      },
      {
        label: 'Data that could be sent',
        value: remote
          ? 'Only the excerpts of the memories retrieved for your question — never your whole library.'
          : 'Nothing. Claude is not connected, so no request can leave this device.',
        guaranteed: !remote,
      },
      {
        label: 'Memory text',
        value: settings.sendMemoryText
          ? 'Allowed — retrieved excerpts may be included in a provider request.'
          : 'Off — memory text never leaves this device.',
        guaranteed: !settings.sendMemoryText,
      },
      {
        label: 'Documents and attachments',
        value: settings.sendDocumentText
          ? 'Allowed — document text may be included when a document is retrieved.'
          : 'Off — document and attachment text stays local.',
        guaranteed: !settings.sendDocumentText,
      },
      {
        label: 'Conversation history',
        value: settings.sendConversationHistory
          ? 'Allowed — earlier turns in this conversation may be included.'
          : 'Off — only your current question is processed.',
        guaranteed: !settings.sendConversationHistory,
      },
      {
        label: 'External processing',
        value: settings.externalProcessing
          ? 'On — a configured provider may be used for enabled capabilities.'
          : 'Off — no request can leave this device, even if a provider were added.',
        guaranteed: !settings.externalProcessing,
      },
      {
        label: 'API keys',
        // P30: the key lives on the LMRU proxy (server-side); the app never
        // asks for one, stores one, or ships one.
        value: 'The Anthropic key is held by the LMRU proxy on the server. This app never asks for it and stores none.',
        guaranteed: true,
      },
    ];
  }

  async canUseExternal(capability: AiCapabilityId): Promise<boolean> {
    const settings = await this.get();
    if (!settings.externalProcessing) return false;
    if (settings.disabledCapabilities.includes(capability)) return false;
    return this.providers
      .list()
      .some((status) => status.descriptor.kind === 'remote' && status.descriptor.configured);
  }
}
