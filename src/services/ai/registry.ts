/**
 * Provider registry + capability truth table (v1.2).
 *
 * The registry is the only place that knows which adapters exist. Screens ask
 * the capabilities service for a status; that status is *computed* from:
 *
 *   the adapter actually registered for the feature,
 *   whether it says it is available,
 *   the user's consent settings,
 *   and whether the capability has a local implementation at all.
 *
 * A capability is never shown as active because it could be active.
 */

import type {
  AiAvailability,
  AiCapability,
  AiCapabilityId,
  AiProviderDescriptor,
  AiProviderFeature,
  AiProviderStatus,
  AiQuality,
} from '../../types';
import type {
  AIProvider,
  AiCapabilitiesService,
  AiPrivacyService,
  AiProviderRegistryService,
  ChatCompletionProvider,
  EmbeddingProvider,
  EntityUnderstandingProvider,
  IntentClassificationProvider,
  SummarizationProvider,
} from '../interfaces';
import {
  UnconfiguredChatProvider,
  UnconfiguredEmbeddingProvider,
  UnconfiguredEntityProvider,
  UnconfiguredIntentProvider,
  UnconfiguredSummarizationProvider,
  isProvider,
} from './providers';

/* ------------------------------------------------------------------ */
/* registry                                                            */
/* ------------------------------------------------------------------ */

type ProviderMap = {
  chat: ChatCompletionProvider[];
  embeddings: EmbeddingProvider[];
  summarization: SummarizationProvider[];
  entities: EntityUnderstandingProvider[];
  intent: IntentClassificationProvider[];
};

const FEATURE_KEY: Record<AiProviderFeature, keyof ProviderMap> = {
  chat: 'chat',
  embeddings: 'embeddings',
  summarization: 'summarization',
  entity: 'entities',
  intent: 'intent',
};

function featureOf(provider: AIProvider): AiProviderFeature[] {
  const candidate = provider as unknown as Record<string, unknown>;
  const features: AiProviderFeature[] = [];
  if (typeof candidate.complete === 'function') features.push('chat');
  if (typeof candidate.embed === 'function') features.push('embeddings');
  if (typeof candidate.summarize === 'function') features.push('summarization');
  if (typeof candidate.extract === 'function') features.push('entity');
  if (typeof candidate.classify === 'function') features.push('intent');
  return features;
}

export class AiProviderRegistry implements AiProviderRegistryService {
  private map: ProviderMap = {
    chat: [],
    embeddings: [],
    summarization: [],
    entities: [],
    intent: [],
  };

  private order: string[] = [];

  register(provider: AIProvider): void {
    if (!isProvider(provider)) return;
    const features = featureOf(provider);
    const id = provider.descriptor.id;

    // Replace any previous adapter for the same feature set; registration is
    // how a real provider would be swapped in.
    for (const feature of features) {
      const list = this.map[FEATURE_KEY[feature]] as AIProvider[];
      const index = list.findIndex((entry) => entry.descriptor.id === id);
      if (index >= 0) list.splice(index, 1);
    }
    if (features.includes('chat')) this.map.chat.push(provider as ChatCompletionProvider);
    if (features.includes('embeddings')) this.map.embeddings.push(provider as EmbeddingProvider);
    if (features.includes('summarization')) {
      this.map.summarization.push(provider as SummarizationProvider);
    }
    if (features.includes('entity')) this.map.entities.push(provider as EntityUnderstandingProvider);
    if (features.includes('intent')) this.map.intent.push(provider as IntentClassificationProvider);

    if (!this.order.includes(id)) this.order.push(id);
  }

  unregister(id: string): void {
    for (const key of Object.keys(this.map) as (keyof ProviderMap)[]) {
      this.map[key] = (this.map[key] as AIProvider[]).filter(
        (entry) => entry.descriptor.id !== id,
      ) as never;
    }
    this.order = this.order.filter((entry) => entry !== id);
    if (this.map.chat.length === 0) this.map.chat.push(new UnconfiguredChatProvider());
    if (this.map.embeddings.length === 0) {
      this.map.embeddings.push(new UnconfiguredEmbeddingProvider());
    }
    if (this.map.summarization.length === 0) {
      this.map.summarization.push(new UnconfiguredSummarizationProvider());
    }
    if (this.map.entities.length === 0) this.map.entities.push(new UnconfiguredEntityProvider());
    if (this.map.intent.length === 0) this.map.intent.push(new UnconfiguredIntentProvider());
  }

  /** The adapter that would be used for a feature — best available first. */
  private pick<T extends AIProvider>(list: T[]): T | null {
    const ready = list.find((entry) => entry.descriptor.configured && entry.available());
    if (ready) return ready;
    // A local engine that is honest about not being a model is still a valid
    // adapter for the interfaces it implements.
    return (
      list.find((entry) => entry.descriptor.kind !== 'none' && entry.available()) ??
      list[0] ??
      null
    );
  }

  chat(): ChatCompletionProvider | null {
    return this.pick(this.map.chat);
  }
  embeddings(): EmbeddingProvider | null {
    return this.pick(this.map.embeddings);
  }
  summarization(): SummarizationProvider | null {
    return this.pick(this.map.summarization);
  }
  entities(): EntityUnderstandingProvider | null {
    return this.pick(this.map.entities);
  }
  intent(): IntentClassificationProvider | null {
    return this.pick(this.map.intent);
  }

  /** The configured remote provider, if one exists. Always null today. */
  active(): AiProviderDescriptor | null {
    const all = [
      ...this.map.chat,
      ...this.map.embeddings,
      ...this.map.summarization,
      ...this.map.entities,
      ...this.map.intent,
    ] as AIProvider[];
    const remote = all.find(
      (entry) => entry.descriptor.kind === 'remote' && entry.descriptor.configured,
    );
    return remote ? remote.descriptor : null;
  }

  list(): AiProviderStatus[] {
    const all = [
      ...this.map.chat,
      ...this.map.embeddings,
      ...this.map.summarization,
      ...this.map.entities,
      ...this.map.intent,
    ] as AIProvider[];

    const seen = new Map<string, AiProviderStatus>();
    for (const provider of all) {
      const { descriptor } = provider;
      if (seen.has(descriptor.id)) {
        const existing = seen.get(descriptor.id)!;
        existing.descriptor.features = [
          ...new Set([...existing.descriptor.features, ...descriptor.features]),
        ];
        continue;
      }
      const ready = descriptor.configured && provider.available();
      seen.set(descriptor.id, {
        descriptor,
        health: ready ? 'ready' : 'not-configured',
      });
    }

    // Ordered: the active provider, then configured adapters, then "none".
    return [...seen.values()].sort((a, b) => {
      if (a.descriptor.kind === b.descriptor.kind) return a.descriptor.name.localeCompare(b.descriptor.name);
      const order: Record<string, number> = { remote: 0, local: 1, none: 2 };
      return order[a.descriptor.kind] - order[b.descriptor.kind];
    });
  }
}

/* ------------------------------------------------------------------ */
/* capability definitions                                              */
/* ------------------------------------------------------------------ */

interface CapabilityDef {
  id: AiCapabilityId;
  label: string;
  description: string;
  requires: AiProviderFeature | null;
  /** What exists on this device today, if anything. */
  local: { source: string; quality: AiQuality; reason: string } | null;
}

const DEFS: CapabilityDef[] = [
  {
    id: 'nlu',
    label: 'Natural-language understanding',
    description: 'Reading a question and working out what it is asking for.',
    requires: 'intent',
    local: {
      source: 'LMRU rule engine',
      quality: 'rule-based',
      reason:
        'Questions are classified by rules (who/what/when, project, person, date, task…). Paraphrases and idioms are not understood.',
    },
  },
  {
    id: 'entity-extraction',
    label: 'Advanced entity extraction',
    description: 'Finding people, projects, places and events in your text.',
    requires: 'entity',
    local: {
      source: 'LMRU rule extractor',
      quality: 'rule-based',
      reason:
        'Capitalisation and cue-word patterns are used. Unusual names and implied entities are missed; a model would do better.',
    },
  },
  {
    id: 'relationship-understanding',
    label: 'Relationship understanding',
    description: 'Linking records that share a person, project or place.',
    requires: null,
    local: {
      source: 'LMRU relationship engine',
      quality: 'rule-based',
      reason:
        'Links are scored from shared entities and dates. Semantic similarity between differently-worded records is not detected.',
    },
  },
  {
    id: 'conversation-context',
    label: 'Conversation context',
    description: 'Remembering what a conversation is about between turns.',
    requires: null,
    local: {
      source: 'LMRU conversation context',
      quality: 'rule-based',
      reason:
        'Only the last answered turn is used, and only for pronouns. Multi-turn topic memory needs a provider.',
    },
  },
  {
    id: 'summarization',
    label: 'Memory summarization',
    description: 'Condensing several memories into a shorter account.',
    requires: 'summarization',
    local: {
      source: 'LMRU extractive summariser',
      quality: 'extractive',
      reason:
        'Quotes your own sentences with references. It never paraphrases — a written summary needs a model.',
    },
  },
  {
    id: 'semantic-search',
    label: 'Semantic search',
    description: 'Finding records by meaning rather than by matching words.',
    requires: 'embeddings',
    // v2.1: a local embedding model now exists, so this row is resolved from the
    // registered adapter at read time (see `localSemantic` below) instead of
    // being hard-coded to null.
    local: {
      source: 'LMRU local semantic model',
      quality: 'rule-based',
      reason:
        'A latent-semantic model learned on this device from your own records. It finds records that use words in similar company; it has no world knowledge.',
    },
  },
  {
    id: 'complex-qa',
    label: 'Complex question answering',
    description: 'Reasoning across many records, comparing and synthesising.',
    requires: 'chat',
    local: null,
  },
  {
    id: 'recommendations',
    label: 'Personal recommendations',
    description: 'Suggesting what to act on next based on your records.',
    requires: 'chat',
    local: null,
  },
];

/* ------------------------------------------------------------------ */
/* capabilities service                                                */
/* ------------------------------------------------------------------ */

export class LocalAiCapabilitiesService implements AiCapabilitiesService {
  private providers: AiProviderRegistryService;
  private privacy: AiPrivacyService;

  constructor(deps: { providers: AiProviderRegistryService; privacy: AiPrivacyService }) {
    this.providers = deps.providers;
    this.privacy = deps.privacy;
  }

  /**
   * v2.1: semantic search is only "local" when a model has actually been trained.
   * Before that, the row must read unavailable — with the reason — because a
   * capability that has never run is not a capability.
   */
  private localSemanticReason(): string | null {
    const provider = this.providers.embeddings();
    if (!provider) return 'No embedding adapter is registered.';
    if (provider.available()) return null;
    return provider.descriptor.note;
  }

  private async compute(def: CapabilityDef): Promise<AiCapability> {
    const settings = await this.privacy.get();
    const disabled = settings.disabledCapabilities.includes(def.id);
    const remote = this.providers
      .list()
      .find((status) => status.descriptor.kind === 'remote' && status.descriptor.configured);
    const providedByRemote = Boolean(
      remote && def.requires && remote.descriptor.features.includes(def.requires) &&
        settings.externalProcessing,
    );

    let status: AiAvailability;
    let source: string;
    let quality: AiQuality;
    let reason: string;

    // A local semantic model that has not been trained yet cannot serve the
    // capability, however present the adapter is.
    const semanticBlocked = def.id === 'semantic-search' ? this.localSemanticReason() : null;

    if (disabled) {
      status = 'disabled';
      source = 'Turned off by you';
      quality = 'none';
      reason = 'You disabled this capability. Nothing runs for it, locally or remotely.';
    } else if (def.local && semanticBlocked) {
      status = 'unavailable';
      source = 'Local model not trained';
      quality = 'none';
      reason = `${semanticBlocked} Keyword search still works and is used for every question.`;
    } else if (def.local) {
      status = providedByRemote ? 'provider' : 'local';
      source = providedByRemote && remote ? remote.descriptor.name : def.local.source;
      quality = providedByRemote ? 'model' : def.local.quality;
      reason = providedByRemote
        ? `Handled by ${remote?.descriptor.name}. Its answers are validated against your records before they are shown.`
        : def.local.reason;
    } else if (providedByRemote && remote) {
      status = 'provider';
      source = remote.descriptor.name;
      quality = 'model';
      reason = `Available through ${remote.descriptor.name}.`;
    } else {
      status = 'unavailable';
      source = 'Nothing available';
      quality = 'none';
      reason =
        def.id === 'semantic-search'
          ? 'Needs an embedding model. None is configured, and this build never fabricates vectors or similarity scores.'
          : def.id === 'recommendations'
            ? 'Needs a language model to weigh your records and suggest what matters next. Nothing on this device produces recommendations, so none are shown.'
            : def.requires === 'chat'
              ? 'Needs a language model. None is configured, so these questions fall back to the local rule engine, which cannot reason across records.'
              : 'No implementation exists for this capability yet.';
    }

    return {
      id: def.id,
      label: def.label,
      description: def.description,
      status,
      source,
      quality,
      reason,
      requires: def.requires,
      userToggle: true,
    };
  }

  async list(): Promise<AiCapability[]> {
    return Promise.all(DEFS.map((def) => this.compute(def)));
  }

  async get(id: AiCapabilityId): Promise<AiCapability | null> {
    const def = DEFS.find((entry) => entry.id === id);
    return def ? this.compute(def) : null;
  }

  async summary(): Promise<{
    availableLocally: number;
    availableViaProvider: number;
    awaitingProvider: number;
    unavailable: number;
    disabled: number;
  }> {
    const all = await this.list();
    return {
      availableLocally: all.filter((capability) => capability.status === 'local').length,
      availableViaProvider: all.filter((capability) => capability.status === 'provider').length,
      awaitingProvider: all.filter(
        (capability) => capability.status === 'unavailable' && capability.requires !== null,
      ).length,
      unavailable: all.filter(
        (capability) => capability.status === 'unavailable' && capability.requires === null,
      ).length,
      disabled: all.filter((capability) => capability.status === 'disabled').length,
    };
  }
}
