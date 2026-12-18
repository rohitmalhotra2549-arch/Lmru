/**
 * AI providers & privacy (v1.2).
 *
 * The screen that answers four questions honestly, in order:
 *   1. Is any AI provider connected?        → no, and nothing can be sent.
 *   2. Which capabilities actually work?    → eight rows, each with its real state.
 *   3. What would be sent, and can I stop it? → privacy facts and the consent switch.
 *   4. What has this device done?           → usage counters, no invented tokens or costs.
 *
 * Nothing on this screen is aspirational: every status is computed by
 * `services.aiCapabilities`, and every number by `services.aiUsage`.
 */

import { useCallback, useEffect, useState } from 'react';
import {
  BrainCircuit,
  CheckCircle2,
  Cloud,
  Cpu,
  FileText,
  Hash,
  Loader2,
  KeyRound,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useApp } from '../store/AppContext';
import { services } from '../services';
import { Header } from '../components/chrome';
import { Button, DemoNotice, Toggle } from '../components/ui';
import type {
  AiCapability,
  AiPrivacyFact,
  AiPrivacySettings,
  AiProviderStatus,
  AiUsageSummary,
  GroundedSummary,
  SummaryKind,
} from '../types';
import type { AnthropicConnectionStatus } from '../services/interfaces';

const STATUS_META: Record<
  AiCapability['status'],
  { label: string; cls: string; icon: React.ReactNode }
> = {
  local: { label: 'Works locally', cls: 'badge-success', icon: <Cpu size={12} /> },
  provider: { label: 'Via provider', cls: 'badge-violet', icon: <Cloud size={12} /> },
  unavailable: { label: 'Needs a provider', cls: 'badge-muted', icon: <XCircle size={12} /> },
  disabled: { label: 'Turned off', cls: 'badge-warning', icon: <XCircle size={12} /> },
};

const SUMMARY_KINDS: { id: SummaryKind; label: string }[] = [
  { id: 'short', label: 'Short' },
  { id: 'detailed', label: 'Detailed' },
  { id: 'timeline', label: 'Timeline' },
];

export default function AiProviders() {
  const { goBack, toast } = useApp();

  const [statuses, setStatuses] = useState<AiProviderStatus[]>([]);
  const [capabilities, setCapabilities] = useState<AiCapability[]>([]);
  const [facts, setFacts] = useState<AiPrivacyFact[]>([]);
  const [settings, setSettings] = useState<AiPrivacySettings | null>(null);
  const [usage, setUsage] = useState<AiUsageSummary | null>(null);
  const [semantic, setSemantic] = useState<{ available: boolean; reason: string; indexed: number }>({
    available: false,
    reason: '',
    indexed: 0,
  });
  const [summary, setSummary] = useState<GroundedSummary | null>(null);
  const [summaryKind, setSummaryKind] = useState<SummaryKind>('short');
  const [summaryBusy, setSummaryBusy] = useState(false);

  /* ---- P30: Claude connection (non-secret state; the key stays on the proxy) ---- */
  const [claude, setClaude] = useState<AnthropicConnectionStatus>(() => services.aiAnthropic.status());
  const [proxyDraft, setProxyDraft] = useState('');
  const [checkBusy, setCheckBusy] = useState(false);
  const [proxyBusy, setProxyBusy] = useState(false);
  const [proxyAccessDraft, setProxyAccessDraft] = useState('');
  const [proxyAccessSaved, setProxyAccessSaved] = useState(false);
  const [proxyAccessBusy, setProxyAccessBusy] = useState(false);

  const load = useCallback(async () => {
    const [nextStatuses, nextCaps, nextFacts, nextSettings, nextUsage] = await Promise.all([
      services.aiProviders.list(),
      services.aiCapabilities.list(),
      services.aiPrivacy.explain(),
      services.aiPrivacy.get(),
      services.aiUsage.summary(),
    ]);
    setStatuses(nextStatuses);
    setCapabilities(nextCaps);
    setFacts(nextFacts);
    setSettings(nextSettings);
    setUsage(nextUsage);
    const nextClaude = services.aiAnthropic.status();
    setClaude(nextClaude);
    setProxyAccessSaved(await services.aiAnthropic.hasClientAccessCode());
    setProxyDraft((draft) => draft || (nextClaude.proxyUrl === '/api' ? '' : nextClaude.proxyUrl));
    setSemantic({
      available: services.embeddings.available(),
      reason: services.embeddings.reason(),
      indexed: services.vectorIndex.size(),
    });
  }, []);

  /** One live GET /health against the proxy — flips `configured` only on success. */
  const checkClaude = async () => {
    setCheckBusy(true);
    try {
      const next = await services.aiAnthropic.verify();
      setClaude(next);
      await load();
      toast(
        next.verified
          ? 'Claude is connected. The proxy answered with its model list.'
          : next.lastError ?? 'Claude is not reachable.',
        next.verified ? 'success' : 'error',
      );
    } catch {
      toast('The connection check failed.', 'error');
    } finally {
      setCheckBusy(false);
    }
  };

  const saveProxyUrl = async () => {
    setProxyBusy(true);
    try {
      const next = await services.aiAnthropic.setProxyUrl(proxyDraft);
      setClaude(next);
      toast(
        proxyDraft.trim()
          ? 'Proxy URL saved. Run “Check connection” to verify it.'
          : 'Using the same-origin /api proxy.',
        'info',
      );
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : 'That URL was not accepted.', 'error');
    } finally {
      setProxyBusy(false);
    }
  };

  const saveProxyAccessCode = async () => {
    setProxyAccessBusy(true);
    try {
      await services.aiAnthropic.setClientAccessCode(proxyAccessDraft);
      setProxyAccessSaved(true);
      setProxyAccessDraft('');
      toast('Proxy access code saved in Android secure storage.', 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : 'The access code could not be saved.', 'error');
    } finally {
      setProxyAccessBusy(false);
    }
  };

  const clearProxyAccessCode = async () => {
    setProxyAccessBusy(true);
    try {
      await services.aiAnthropic.clearClientAccessCode();
      setProxyAccessSaved(false);
      setProxyAccessDraft('');
      toast('Proxy access code removed from this device.', 'info');
    } catch (error) {
      toast(error instanceof Error ? error.message : 'The access code could not be removed.', 'error');
    } finally {
      setProxyAccessBusy(false);
    }
  };

  /** The consent switch the prompt calls “Use Claude AI”. */
  const setClaudeConsent = async (on: boolean) => {
    if (on && !proxyAccessSaved) {
      toast('Save the proxy access code first. It is separate from the Anthropic API key.', 'error');
      return;
    }
    if (on && !claude.verified) {
      const checked = await services.aiAnthropic.verify();
      setClaude(checked);
      if (!checked.verified) {
        toast(checked.lastError ?? 'Claude is not reachable, so it cannot be enabled.', 'error');
        await load();
        return;
      }
    }
    await patch({ externalProcessing: on });
    await load();
  };

  useEffect(() => {
    void load();
  }, [load]);

  const patch = async (next: Partial<AiPrivacySettings>) => {
    const saved = await services.aiPrivacy.update(next);
    setSettings(saved);
    setFacts(await services.aiPrivacy.explain());
    setCapabilities(await services.aiCapabilities.list());
  };

  const toggleCapability = async (capability: AiCapability) => {
    if (!settings) return;
    const off = settings.disabledCapabilities.includes(capability.id);
    const disabledCapabilities = off
      ? settings.disabledCapabilities.filter((id) => id !== capability.id)
      : [...settings.disabledCapabilities, capability.id];
    await patch({ disabledCapabilities });
  };

  const runSummary = async () => {
    setSummaryBusy(true);
    try {
      const memories = (await services.memories.list())
        .slice()
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 6);
      if (memories.length === 0) {
        toast('Save a memory first — there is nothing to summarise.', 'info');
        return;
      }
      const result = await services.summaries.summarize({
        kind: summaryKind,
        memoryIds: memories.map((memory) => memory.id),
      });
      setSummary(result);
      await load();
    } catch {
      toast('That summary could not be produced.', 'error');
    } finally {
      setSummaryBusy(false);
    }
  };

  const clearUsage = async () => {
    await services.aiUsage.clear();
    await load();
    toast('Usage counters cleared.', 'success');
  };

  const provider = statuses.find((s) => s.descriptor.kind === 'remote' && s.descriptor.configured);
  const localCount = capabilities.filter((c) => c.status === 'local').length;
  const awaiting = capabilities.filter((c) => c.status === 'unavailable').length;

  /* P30: what the Claude section says, computed from the real connection state. */
  const claudeConsentOn = Boolean(settings?.externalProcessing) && !(settings?.disabledCapabilities ?? []).includes('complex-qa');
  // Consent alone does not send anything: at least one excerpt permission must be on.
  const claudeCanSend = claudeConsentOn && Boolean(settings?.sendMemoryText || settings?.sendDocumentText);
  const claudeState: { label: string; cls: string } = claude.verified
    ? claudeCanSend
      ? { label: 'Connected', cls: 'badge-success' }
      : claudeConsentOn
        ? { label: 'Available — text sending off', cls: 'badge-warning' }
        : { label: 'Available — consent off', cls: 'badge-warning' }
    : claude.lastError
      ? { label: 'Unavailable', cls: 'badge-danger' }
      : { label: 'Not configured', cls: 'badge-muted' };
  const lastCheck = claude.verifiedAt
    ? new Date(claude.verifiedAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : 'never';
  const lastOk = claude.lastOkAt
    ? new Date(claude.lastOkAt).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
    : 'never';
  const consentExplanation =
    'When enabled, relevant memory text and your question may be sent to Anthropic to generate an answer. Your complete memory library, gallery and encrypted vault are not uploaded.';

  return (
    <div className="screen ai-settings">
      <Header title="AI providers" onBack={goBack} showNotifications={false} />

      <div className="screen-body">
        {/* ---- 0. P30: Claude — the one provider that can actually be connected ---- */}
        <p className="section-title">Use Claude AI</p>
        <div className="card claude-card" data-claude-state={claudeState.label}>
          <div className="row-between">
            <span className="ai-provider-name">
              <BrainCircuit size={16} color="var(--violet)" />
              Anthropic Claude
            </span>
            <span className={`badge ${claudeState.cls}`}>{claudeState.label}</span>
          </div>

          <p className="subtle" style={{ marginTop: 6, lineHeight: 1.55 }}>
            {claude.verified
              ? `Claude can write answers from the records retrieved for your question. The question and those excerpts go through the LMRU proxy to Anthropic; the API key stays on the server and is never stored in this app.`
              : claude.lastError
                ? claude.lastError
                : 'Claude is not configured yet. Set the proxy URL below and run a connection check — until that succeeds, nothing can be sent anywhere.'}
          </p>

          <div className="claude-facts">
            <div className="claude-fact">
              <span>Provider</span>
              <strong>Anthropic Claude</strong>
            </div>
            <div className="claude-fact">
              <span>Model (quick)</span>
              <strong>{claude.models.quick ?? '—'}</strong>
            </div>
            <div className="claude-fact">
              <span>Model (detailed / explore)</span>
              <strong>{claude.models.detailed ?? '—'}</strong>
            </div>
            <div className="claude-fact">
              <span>Connection status</span>
              <strong>{claudeState.label}</strong>
            </div>
            <div className="claude-fact">
              <span>Last successful check</span>
              <strong>{lastCheck}</strong>
            </div>
            <div className="claude-fact">
              <span>Last answer from Claude</span>
              <strong>{lastOk}</strong>
            </div>
            <div className="claude-fact">
              <span>External processing</span>
              <strong>{claudeConsentOn ? 'Enabled' : 'Disabled'}</strong>
            </div>
          </div>

          <div className="list-item static claude-consent" style={{ alignItems: 'flex-start' }}>
            <ShieldCheck size={17} color={claudeConsentOn ? 'var(--green)' : 'var(--text-faint)'} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <span className="li-label">Use Claude AI</span>
              <p className="subtle" style={{ fontSize: 12, marginTop: 3, lineHeight: 1.5 }}>
                {consentExplanation}
              </p>
            </div>
            <Toggle
              on={claudeConsentOn}
              onChange={(value) => void setClaudeConsent(value)}
              label="Use Claude AI"
              disabled={(!claude.verified || !proxyAccessSaved) && !claudeConsentOn}
            />
          </div>
          {!claude.verified && !claudeConsentOn && (
            <p className="subtle" style={{ fontSize: 11, paddingLeft: 2 }}>
              The switch becomes usable once a connection check succeeds. It stays locked rather
              than pretending Claude is reachable.
            </p>
          )}

          <div className="claude-proxy">
            <label className="li-label" htmlFor="claude-proxy-url">
              Proxy URL
            </label>
            <p className="subtle" style={{ fontSize: 11, marginTop: 2, lineHeight: 1.5 }}>
              Where the LMRU Anthropic proxy runs. Empty uses the same-origin <code>/api</code>{' '}
              (the dev server forwards it). A phone build needs the deployed https:// URL.
              {claude.pinned ? ' This build pins the URL, so it cannot be changed here.' : ''}
            </p>
            <div className="claude-proxy-row">
              <input
                id="claude-proxy-url"
                className="text-input"
                type="url"
                inputMode="url"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder="/api  or  https://your-proxy.example.com"
                value={proxyDraft}
                onChange={(event) => setProxyDraft(event.target.value)}
                disabled={claude.pinned}
              />
              <Button variant="secondary" onClick={() => void saveProxyUrl()} disabled={claude.pinned || proxyBusy}>
                {proxyBusy ? <Loader2 size={14} className="spin" /> : <PlugZap size={14} />}
                Save
              </Button>
            </div>
            <div className="claude-proxy-access" style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
              <label className="li-label" htmlFor="claude-proxy-access-code">
                Proxy access code
              </label>
              <p className="subtle" style={{ fontSize: 11, marginTop: 2, lineHeight: 1.5 }}>
                This is a revocable passcode for your proxy, not your Anthropic API key. On Android it is stored in the device Keystore and is never bundled in the APK. Create a 32–128 character code in Vercel and set the same value as <code>CLIENT_TOKEN</code>.
              </p>
              <div className="claude-proxy-row">
                <input
                  id="claude-proxy-access-code"
                  className="text-input"
                  type="password"
                  autoComplete="off"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder={proxyAccessSaved ? 'Access code saved on this device' : 'Paste the Vercel CLIENT_TOKEN here'}
                  value={proxyAccessDraft}
                  onChange={(event) => setProxyAccessDraft(event.target.value)}
                />
                <Button variant="secondary" onClick={() => void saveProxyAccessCode()} disabled={proxyAccessBusy || proxyAccessDraft.trim().length < 32}>
                  {proxyAccessBusy ? <Loader2 size={14} className="spin" /> : <KeyRound size={14} />}
                  Save code
                </Button>
                {proxyAccessSaved && (
                  <Button variant="secondary" onClick={() => void clearProxyAccessCode()} disabled={proxyAccessBusy} aria-label="Remove proxy access code">
                    <Trash2 size={14} />
                  </Button>
                )}
              </div>
              {proxyAccessSaved && <span className="claude-ok"><CheckCircle2 size={13} /> Access code stored by Android Keystore</span>}
            </div>
            <div className="claude-proxy-actions">
              <Button variant="secondary" onClick={() => void checkClaude()} disabled={checkBusy}>
                {checkBusy ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
                {checkBusy ? 'Checking…' : 'Check connection'}
              </Button>
              {claude.verified && (
                <span className="claude-ok">
                  <CheckCircle2 size={13} /> Proxy answered · key on server · models listed
                </span>
              )}
            </div>
          </div>
        </div>

        {/* ---- 1. provider status ---- */}
        <div className="card ai-provider-card">
          <div className="row-between">
            <span className="ai-provider-name">
              <BrainCircuit size={16} color="var(--violet)" />
              {provider ? provider.descriptor.name : 'No AI provider connected'}
            </span>
            <span className={`badge ${provider ? 'badge-success' : 'badge-muted'}`}>
              {provider ? 'Configured' : 'Not configured'}
            </span>
          </div>
          <p className="subtle" style={{ marginTop: 6, lineHeight: 1.55 }}>
            {provider
              ? 'A remote provider is configured and you have turned external processing on: Claude writes answers from the records retrieved for your question, and every claim is verified against those records before it is shown. The API key lives on the proxy, not on this device.'
              : settings?.externalProcessing === false && claude.verified
                ? 'Claude is configured but external processing is off, so every answer comes from the LMRU local rule engine: deterministic rules reading the records on this device.'
                : 'Answers come from the LMRU local rule engine: deterministic rules reading the records on this device. No model is called and no request leaves this device.'}
          </p>
          <p className="subtle" style={{ marginTop: 6, lineHeight: 1.55 }}>
            {localCount} of {capabilities.length} capabilities work locally · {awaiting} need a
            provider.
          </p>
        </div>

        <p className="section-title">Registered adapters</p>
        <div className="list">
          {statuses.map((status) => (
            <div key={status.descriptor.id} className="list-item static" style={{ alignItems: 'flex-start' }}>
              <span style={{ marginTop: 2 }}>
                {status.descriptor.kind === 'local' ? (
                  <Cpu size={16} color="var(--blue)" />
                ) : (
                  <Cloud size={16} color="var(--text-faint)" />
                )}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="row-between">
                  <span className="li-label">{status.descriptor.name}</span>
                  <span className={`badge ${status.health === 'ready' ? 'badge-success' : 'badge-muted'}`}>
                    {status.health === 'ready' ? 'Ready' : 'Not configured'}
                  </span>
                </div>
                <p className="subtle" style={{ fontSize: 12, marginTop: 3, lineHeight: 1.5 }}>
                  {status.descriptor.note}
                </p>
                <p className="subtle" style={{ fontSize: 11, marginTop: 2 }}>
                  {status.descriptor.features.join(' · ')} · transport: {status.descriptor.transport}
                </p>
              </div>
            </div>
          ))}
        </div>

        {/* ---- 2. capabilities ---- */}
        <p className="section-title">Capabilities</p>
        <div className="ai-cap-list">
          {capabilities.map((capability) => {
            const meta = STATUS_META[capability.status];
            return (
              <div key={capability.id} className="ai-cap" data-capability={capability.id}>
                <div className="row-between">
                  <span className="ai-cap-label">{capability.label}</span>
                  <span className={`badge ${meta.cls}`}>
                    {meta.icon}
                    {meta.label}
                  </span>
                </div>
                <p className="subtle ai-cap-reason">{capability.reason}</p>
                <div className="ai-cap-foot">
                  <span className="subtle" style={{ fontSize: 11 }}>
                    {capability.source} · {capability.quality}
                  </span>
                  <button
                    className="ai-cap-toggle"
                    onClick={() => void toggleCapability(capability)}
                    aria-label={`${capability.status === 'disabled' ? 'Enable' : 'Disable'} ${capability.label}`}
                  >
                    {capability.status === 'disabled' ? 'Enable' : 'Disable'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* ---- 3. privacy ---- */}
        <p className="section-title">AI privacy</p>
        <div className="list">
          <div className="list-item static">
            <ShieldCheck size={17} color="var(--green)" />
            <span className="li-label">External processing</span>
            <Toggle
              on={settings?.externalProcessing ?? false}
              onChange={(value) => void patch({ externalProcessing: value })}
              label="External processing"
              disabled={!provider}
            />
          </div>
          {!provider && (
            <div className="list-item static" style={{ alignItems: 'flex-start' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <span className="li-label">External AI cannot be enabled</span>
                <p className="subtle" style={{ fontSize: 12, marginTop: 3, lineHeight: 1.5 }}>
                  {claude.verified
                    ? 'Claude answered its connection check, but verification had not finished when this screen opened. Use “Check connection” above, then turn the switch on.'
                    : 'No provider is configured, so there is nothing to enable. This switch stays locked rather than pretending remote AI is available.'}
                </p>
              </div>
            </div>
          )}
          <div className="list-item static">
            <FileText size={17} color="var(--text-faint)" />
            <div style={{ flex: 1 }}>
              <span className="li-label">Memory text</span>
              <p className="subtle" style={{ fontSize: 11 }}>
                Retrieved excerpts only — never the whole library.
              </p>
            </div>
            <Toggle
              on={settings?.sendMemoryText ?? false}
              onChange={(value) => void patch({ sendMemoryText: value })}
              label="Send memory text"
              disabled={!provider}
            />
          </div>
          <div className="list-item static">
            <FileText size={17} color="var(--text-faint)" />
            <div style={{ flex: 1 }}>
              <span className="li-label">Document text</span>
              <p className="subtle" style={{ fontSize: 11 }}>
                Attached documents and transcripts.
              </p>
            </div>
            <Toggle
              on={settings?.sendDocumentText ?? false}
              onChange={(value) => void patch({ sendDocumentText: value })}
              label="Send document text"
              disabled={!provider}
            />
          </div>
          <div className="list-item static">
            <Hash size={17} color="var(--text-faint)" />
            <div style={{ flex: 1 }}>
              <span className="li-label">Conversation history</span>
              <p className="subtle" style={{ fontSize: 11 }}>
                Earlier turns in the current conversation.
              </p>
            </div>
            <Toggle
              on={settings?.sendConversationHistory ?? false}
              onChange={(value) => void patch({ sendConversationHistory: value })}
              label="Send conversation history"
              disabled={!provider}
            />
          </div>
        </div>

        <div className="ai-facts">
          {facts.map((fact) => (
            <div key={fact.label} className="ai-fact">
              <span className="ai-fact-label">{fact.label}</span>
              <span className="ai-fact-value">{fact.value}</span>
            </div>
          ))}
        </div>

        {/* ---- 4. semantic search ---- */}
        <p className="section-title">Semantic search</p>
        <div className="ai-note">
          <XCircle size={15} color="var(--amber)" />
          <div>
            <strong>Not available</strong>
            <p>{semantic.reason}</p>
            <p className="subtle" style={{ fontSize: 11 }}>
              Vector index: {semantic.indexed} stored vectors. Similarity maths and chunking are
              implemented and tested; they stay empty until a model can produce real vectors.
            </p>
          </div>
        </div>

        {/* ---- 5. summaries ---- */}
        <p className="section-title">Summaries you can get today</p>
        <div className="card">
          <p className="subtle" style={{ fontSize: 12, lineHeight: 1.55 }}>
            Extractive only: each line is a sentence you wrote, quoted and attributed. It never
            paraphrases, so it cannot invent anything.
          </p>
          <div className="chip-row" style={{ marginTop: 10 }}>
            {SUMMARY_KINDS.map((kind) => (
              <button
                key={kind.id}
                className={`chip ${summaryKind === kind.id ? 'active' : ''}`}
                onClick={() => setSummaryKind(kind.id)}
              >
                {kind.label}
              </button>
            ))}
          </div>
          <Button variant="secondary" onClick={() => void runSummary()} disabled={summaryBusy}>
            {summaryBusy ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
            {summaryBusy ? 'Summarising…' : 'Summarise my latest memories'}
          </Button>
          {summary && (
            <div className="ai-summary" data-summary-kind={summary.kind}>
              <p className="ai-summary-method">
                Method: {summary.method} · {summary.citations.length} reference
                {summary.citations.length === 1 ? '' : 's'}
              </p>
              {summary.text.split('\n').map((line, position) => (
                <p key={position} className="ai-summary-line">
                  {line}
                </p>
              ))}
            </div>
          )}
        </div>

        {/* ---- 6. usage ---- */}
        <p className="section-title">Usage</p>
        <div className="ai-usage">
          <div className="ai-usage-row">
            <span>Answer requests</span>
            <strong>{usage?.requests ?? 0}</strong>
          </div>
          <div className="ai-usage-row">
            <span>Answered by the local engine</span>
            <strong>{usage?.localRequests ?? 0}</strong>
          </div>
          <div className="ai-usage-row">
            <span>Provider requests</span>
            <strong>{usage ? usage.requests - usage.localRequests : 0}</strong>
          </div>
          <div className="ai-usage-row">
            <span>Average latency</span>
            <strong>{usage && usage.requests > 0 ? `${usage.averageLatencyMs} ms` : '—'}</strong>
          </div>
          <div className="ai-usage-row">
            <span>Input / output tokens</span>
            <strong>{usage?.tokensKnown ? `${usage.inputTokens} / ${usage.outputTokens}` : 'not known'}</strong>
          </div>
          <div className="ai-usage-row">
            <span>Estimated cost</span>
            <strong>
              {usage?.costKnown && usage.estimatedCost
                ? `${usage.estimatedCost.amount.toFixed(4)} ${usage.estimatedCost.currency}`
                : 'not known'}
            </strong>
          </div>
          <div className="ai-usage-row">
            <span>Errors · timeouts · fallbacks</span>
            <strong>
              {usage?.errors ?? 0} · {usage?.timeouts ?? 0} · {usage?.fallbacks ?? 0}
            </strong>
          </div>
        </div>
        <p className="subtle" style={{ fontSize: 11, paddingLeft: 2 }}>
          Tokens and cost stay “not known” until a provider reports them. No figure on this screen is
          estimated.
        </p>
        {(usage?.requests ?? 0) > 0 && (
          <Button variant="ghost" onClick={() => void clearUsage()}>
            <Trash2 size={14} /> Clear usage counters
          </Button>
        )}

        {/* ---- 7. grounding contract ---- */}
        <p className="section-title">Evidence-grounded answers</p>
        <div className="card">
          <p className="subtle" style={{ fontSize: 12, lineHeight: 1.55 }}>
            Any future provider answer must satisfy this contract, or it is rejected and the local
            answer is shown instead — with a line saying so.
          </p>
          <ul className="ai-contract">
            {[
              'Every factual line cites a memory id, with the memory’s excerpt quoted verbatim.',
              'A claim whose quote is not found in the cited record is rejected, not softened.',
              'Records that were not retrieved for the question cannot be cited.',
              'Names, dates, amounts and events may not be added from outside your records.',
            ].map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
        </div>

        <DemoNotice>
          This screen manages architecture, not intelligence. The only capability that produces new
          text on this device is the extractive summariser, and it only quotes you.
        </DemoNotice>

        <Button variant="secondary" onClick={goBack} style={{ alignSelf: 'center' }}>
          Back to settings
        </Button>
      </div>
    </div>
  );
}
