import { useState, useEffect } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { PageHeader } from '@/components/page-header'
import { KeyPasteInput, type ProviderMatch } from '@/components/key-paste-input'
import { ProviderGroup } from '@/components/provider-group'
import { EmptyState } from '@/components/empty-state'
import { KeysExtrasPanel } from '@/components/keys-extras-panel'
import type { ApiKey, Platform, KeyStatus } from '../../../shared/types'
import { ExternalLink, Globe } from 'lucide-react'
import { useI18n } from '@/i18n'

// Small "Get API key" external link shown next to a provider (#137).
function GetKeyLink({ url }: { url: string }) {
  const { t } = useI18n()
  if (!url) return null
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
    >
      {t('keys.getApiKey')}
      <ExternalLink className="size-3" />
    </a>
  )
}

// `url` points to each provider's key-management / signup page so the Keys page
// can show a "Get API key" shortcut (#137). OpenCode Zen's key is free from
// opencode.ai/auth — no card needed; billing only applies to paid models (#128).
// `keyless: true` providers (Kilo's anonymous free tier) need no API key — the
// form disables the key field and submits a sentinel the backend stores so
// routing treats the platform as configured.
const PLATFORMS: { value: Platform; label: string; url: string; keyless?: boolean }[] = [
  { value: 'google', label: 'Google AI Studio', url: 'https://aistudio.google.com/apikey' },
  { value: 'groq', label: 'Groq', url: 'https://console.groq.com/keys' },
  { value: 'cerebras', label: 'Cerebras', url: 'https://cloud.cerebras.ai' },
  { value: 'nvidia', label: 'NVIDIA NIM', url: 'https://build.nvidia.com/settings/api-keys' },
  { value: 'mistral', label: 'Mistral', url: 'https://console.mistral.ai/api-keys/' },
  { value: 'openrouter', label: 'OpenRouter', url: 'https://openrouter.ai/keys' },
  { value: 'github', label: 'GitHub Models', url: 'https://github.com/settings/tokens' },
  { value: 'cohere', label: 'Cohere', url: 'https://dashboard.cohere.com/api-keys' },
  { value: 'cloudflare', label: 'Cloudflare Workers AI', url: 'https://dash.cloudflare.com' },
  { value: 'zhipu', label: 'Zhipu AI (Z.ai)', url: 'https://z.ai/manage-apikey/apikey-list' },
  { value: 'ollama', label: 'Ollama Cloud', url: 'https://ollama.com/settings/keys' },
  { value: 'kilo', label: 'Kilo Gateway (no key needed)', url: 'https://app.kilo.ai', keyless: true },
  { value: 'pollinations', label: 'Pollinations (no key needed)', url: 'https://pollinations.ai', keyless: true },
  { value: 'ovh', label: 'OVH AI Endpoints (no key needed)', url: 'https://endpoints.ai.cloud.ovh.net', keyless: true },
  { value: 'llm7', label: 'LLM7 (anon ok)', url: 'https://llm7.io' },
  { value: 'huggingface', label: 'HuggingFace Router', url: 'https://huggingface.co/settings/tokens' },
  { value: 'opencode', label: 'OpenCode Zen (free key)', url: 'https://opencode.ai/auth' },
  { value: 'agnes', label: 'Agnes AI (free key)', url: 'https://platform.agnes-ai.com' },
  { value: 'reka', label: 'Reka (free key)', url: 'https://platform.reka.ai' },
  // P-Track Tier 3 (2026-07-19)
  { value: 'novita', label: 'Novita AI (free credits)', url: 'https://novita.ai/settings' },
  { value: 'hyperbolic', label: 'Hyperbolic (free credits)', url: 'https://app.hyperbolic.xyz/settings' },
  { value: 'awanllm', label: 'AwanLLM (free tier)', url: 'https://awanllm.com' },
  { value: 'glama', label: 'Glama (free tier)', url: 'https://glama.ai' },
  { value: 'targon', label: 'Targon (free credits)', url: 'https://targon.com' },
  { value: 'featherless', label: 'Featherless (free tier)', url: 'https://featherless.ai' },
  { value: 'cometapi', label: 'CometAPI (free credits)', url: 'https://cometapi.com/dashboard' },
  { value: 'burn', label: 'Burn Cloud (free tier)', url: 'https://burn.cloud' },
  { value: 'deepbricks', label: 'DeepBricks (free credits)', url: 'https://deepbricks.ai' },
  { value: 'aimlapi', label: 'AI/ML API (free credits)', url: 'https://aimlapi.com/app' },
  // Embeddings-only providers (P-Track Tier 1.5)
  { value: 'voyage', label: 'Voyage AI (200M free/mo)', url: 'https://dash.voyageai.com' },
  { value: 'jina', label: 'Jina AI (1M free/mo)', url: 'https://jina.ai/embeddings' },
  { value: 'nomic', label: 'Nomic Atlas (1M free/mo)', url: 'https://atlas.nomic.ai' },
]

// 'custom' is configured through its own form (base URL + model), not the
// generic key dropdown — but it still appears in the grouped provider list.
const CUSTOM_GROUP: { value: Platform; label: string; url: string } = {
  value: 'custom',
  label: 'Custom (OpenAI-compatible)',
  url: '',
}

interface HealthPlatform {
  platform: string
  totalKeys: number
  healthyKeys: number
  rateLimitedKeys: number
  invalidKeys: number
  errorKeys: number
  unknownKeys: number
}

interface HealthData {
  platforms: HealthPlatform[]
  keys: { id: number; platform: string; status: string; lastCheckedAt: string | null }[]
}

function UnifiedKeySection() {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const [showKey, setShowKey] = useState(false)
  const [copied, setCopied] = useState(false)

  const { data, isError } = useQuery<{ apiKey: string }>({
    queryKey: ['unified-key'],
    queryFn: () => apiFetch('/api/settings/api-key'),
  })

  const regenerate = useMutation({
    mutationFn: () => apiFetch('/api/settings/api-key/regenerate', { method: 'POST' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['unified-key'] }),
  })

  const apiKey = data?.apiKey ?? ''
  const masked = apiKey ? apiKey.slice(0, 13) + '•'.repeat(32) : '…'
  const baseUrl = import.meta.env.DEV
    ? `http://${window.location.hostname}:${__SERVER_PORT__}/v1`
    : `${window.location.origin}/v1`

  function copy() {
    navigator.clipboard.writeText(apiKey)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  return (
    <section className="rounded-3xl border bg-card p-5">
      <div className="flex items-start justify-between gap-4 mb-3">
        <div>
          <h2 className="text-sm font-medium">{t('keys.unifiedKey')}</h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            {t('keys.unifiedKeyDescBefore')}<code className="font-mono">api_key</code>{t('keys.unifiedKeyDescAfter')}
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => regenerate.mutate()}
          disabled={regenerate.isPending || isError}
        >
          {t('keys.regenerate')}
        </Button>
      </div>

      {isError ? (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-xs text-destructive">
          {t('keys.serverUnreachableBefore')}<code className="font-mono">{baseUrl.replace('/v1', '')}</code>{t('keys.serverUnreachableAfter')}
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <code className="flex-1 font-mono text-xs bg-muted px-3 py-2 rounded-lg select-all truncate tabular-nums">
            {showKey ? apiKey : masked}
          </code>
          <Button variant="outline" size="sm" onClick={() => setShowKey(!showKey)}>
            {showKey ? t('keys.hideKey') : t('keys.showKey')}
          </Button>
          <Button variant="outline" size="sm" onClick={copy}>
            {copied ? t('keys.copiedKey') : t('keys.copyKey')}
          </Button>
        </div>
      )}

      <div className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-xs">
        <span className="text-muted-foreground">{t('keys.baseUrl')}</span>
        <code className="font-mono">{baseUrl}</code>
        <span className="text-muted-foreground">{t('keys.endpointChat')}</span>
        <code className="font-mono">/v1/chat/completions</code>
        <span className="text-muted-foreground">{t('keys.endpointResponses')}</span>
        <code className="font-mono">/v1/responses</code>
        <span className="text-muted-foreground">{t('keys.endpointEmbeddings')}</span>
        <code className="font-mono">/v1/embeddings <span className="text-muted-foreground">({t('keys.endpointEmbeddingsHint')})</span></code>
      </div>
    </section>
  )
}

function ProxySettingsSection() {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const [proxyUrl, setProxyUrl] = useState('')

  const { data, isError } = useQuery<{ proxyUrl: string; enabled: boolean; bypassPlatforms: string[]; active: boolean }>({
    queryKey: ['proxy-url'],
    queryFn: () => apiFetch('/api/settings/proxy'),
  })

  // Sync from server when the query refetches; keep the user's typed value
  // in between (controlled input).
  useEffect(() => {
    if (data) setProxyUrl(data.proxyUrl)
  }, [data?.proxyUrl])

  const saveProxy = useMutation({
    mutationFn: (body: { proxyUrl?: string; enabled?: boolean; bypassPlatforms?: string[] }) =>
      apiFetch<{ proxyUrl: string; enabled: boolean; bypassPlatforms: string[]; active: boolean }>('/api/settings/proxy', { method: 'PUT', body: JSON.stringify(body) }),
    onSuccess: (result: { proxyUrl: string; enabled: boolean; bypassPlatforms: string[]; active: boolean }) => {
      queryClient.invalidateQueries({ queryKey: ['proxy-url'] })
      setProxyUrl(result.proxyUrl)
    },
  })

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    saveProxy.mutate({ proxyUrl })
  }

  const enabled = data?.enabled ?? true
  const active = data?.active ?? false

  return (
    <section className="rounded-3xl border bg-card p-5">
      <div className="flex items-start justify-between gap-4 mb-3">
        <div>
          <h2 className="text-sm font-medium flex items-center gap-2">
            <Globe className="size-3.5 text-muted-foreground" />
            {t('keys.outboundProxy')}
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5">
            {t('keys.outboundProxyDescription')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Switch
            checked={enabled}
            onCheckedChange={(checked) => saveProxy.mutate({ enabled: checked })}
            disabled={saveProxy.isPending || !data}
          />
          {active && enabled && (
            <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 font-medium">
              {t('common.active')}
            </span>
          )}
        </div>
      </div>

      {isError ? (
        <p className="text-xs text-muted-foreground">{t('keys.proxyLoadFailed')}</p>
      ) : (
        <form onSubmit={submit} className="flex items-end gap-3">
          <div className="space-y-1.5 flex-1">
            <Label className="text-xs">{t('keys.proxyUrl')}</Label>
            <Input
              value={proxyUrl}
              onChange={e => setProxyUrl(e.target.value)}
              placeholder="socks5://127.0.0.1:1080"
              className="font-mono text-xs"
            />
          </div>
          <Button type="submit" size="sm" disabled={saveProxy.isPending}>
            {saveProxy.isPending ? t('keys.savingProxy') : t('keys.saveProxy')}
          </Button>
        </form>
      )}

      {saveProxy.isError && (
        <p className="text-destructive text-xs mt-2">{(saveProxy.error as Error).message}</p>
      )}

      <div className="mt-3 text-[11px] text-muted-foreground">
        <p>
          {t('keys.proxyEnvHintBefore')}<code className="font-mono">PROXY_URL</code>{t('keys.proxyEnvHintAfter')}
        </p>
        <ul className="list-disc list-inside mt-1 space-y-0.5">
          <li><code className="font-mono">socks5://127.0.0.1:1080</code></li>
          <li><code className="font-mono">http://proxy.corp.com:8080</code></li>
          <li><code className="font-mono">socks5://user:pass@proxy:1080</code></li>
        </ul>
      </div>
    </section>
  )
}

// Split a free-text model field on commas / newlines into a clean id list,
// dropping blanks and duplicates so one endpoint can take several models. (#281)
function parseModelList(raw: string): string[] {
  const seen = new Set<string>()
  return raw
    .split(/[\n,]+/)
    .map(s => s.trim())
    .filter(s => s.length > 0 && !seen.has(s) && seen.add(s))
}

function CustomProviderSection() {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const [baseUrl, setBaseUrl] = useState('')
  const [model, setModel] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [apiKey, setApiKey] = useState('')

  const models = parseModelList(model)
  const multiple = models.length > 1

  const addCustom = useMutation({
    mutationFn: (body: { baseUrl: string; models: string[]; displayName?: string; apiKey?: string }) =>
      apiFetch('/api/keys/custom', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['keys'] })
      queryClient.invalidateQueries({ queryKey: ['health'] })
      queryClient.invalidateQueries({ queryKey: ['fallback'] })
      queryClient.invalidateQueries({ queryKey: ['models'] })
      setModel('')
      setDisplayName('')
    },
  })

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!baseUrl || models.length === 0) return
    // A single display name only makes sense for a lone model; with several
    // ids the server names each model after its own id.
    addCustom.mutate({
      baseUrl,
      models,
      displayName: !multiple ? (displayName || undefined) : undefined,
      apiKey: apiKey || undefined,
    })
  }

  return (
    <section>
      <h2 className="text-sm font-medium mb-1">{t('keys.addCustom')}</h2>
      <p className="text-xs text-muted-foreground mb-3">
        {t('keys.addCustomDescription')}
      </p>
      <form onSubmit={submit} className="flex flex-wrap items-end gap-3 rounded-3xl border p-4 bg-card">
        <div className="space-y-1.5 flex-1 min-w-[240px]">
          <Label className="text-xs">{t('keys.customBaseUrl')}</Label>
          <Input
            value={baseUrl}
            onChange={e => setBaseUrl(e.target.value)}
            placeholder="http://127.0.0.1:11434/v1"
            className="font-mono text-xs"
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">{t('keys.customModels')}</Label>
          <Textarea
            value={model}
            onChange={e => setModel(e.target.value)}
            placeholder={'qwen3:4b\nllama3:8b'}
            rows={2}
            className="w-[200px] font-mono text-xs"
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">{t('keys.customDisplayName')}</Label>
          <Input
            value={displayName}
            onChange={e => setDisplayName(e.target.value)}
            placeholder={multiple ? t('keys.customDisplayNamePerModel') : t('keys.customDisplayNameOptional')}
            disabled={multiple}
            className="w-[150px]"
          />
        </div>
        <div className="space-y-1.5">
          <Label className="text-xs">{t('keys.customApiKey')}</Label>
          <Input
            type="password"
            value={apiKey}
            onChange={e => setApiKey(e.target.value)}
            placeholder={t('keys.customDisplayNameOptional')}
            className="w-[150px] font-mono text-xs"
          />
        </div>
        <Button type="submit" size="sm" disabled={!baseUrl || models.length === 0 || addCustom.isPending}>
          {addCustom.isPending ? t('keys.addingCustom') : multiple ? t('keys.addModels', { count: models.length }) : t('keys.addModel')}
        </Button>
      </form>
      {addCustom.isError && (
        <p className="text-destructive text-xs mt-2">{(addCustom.error as Error).message}</p>
      )}
    </section>
  )
}

export default function KeysPage() {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const [platform, setPlatform] = useState<Platform | ''>('')
  const [apiKey, setApiKey] = useState('')
  const [accountId, setAccountId] = useState('')
  const [label, setLabel] = useState('')
  // F1.5 (2026-07-21) — universal custom-key UX. When platform === 'custom',
  // these fields let the operator add ANY API key from any place: an
  // OpenAI-compat endpoint, an Anthropic-format endpoint, or a fully-
  // passthrough endpoint with a custom request path and auth header.
  const [baseUrl, setBaseUrl] = useState('')
  const [apiStyle, setApiStyle] = useState<'openai' | 'anthropic' | 'passthrough'>('openai')
  const [requestPath, setRequestPath] = useState('')
  const [extraHeaderRows, setExtraHeaderRows] = useState<Array<{ key: string; value: string }>>([])

  const { data: keys = [], isLoading } = useQuery<ApiKey[]>({
    queryKey: ['keys'],
    queryFn: () => apiFetch('/api/keys'),
  })

  const { data: healthData } = useQuery<HealthData>({
    queryKey: ['health'],
    queryFn: () => apiFetch('/api/health'),
    refetchInterval: 30000,
  })

  const { data: catalogData } = useQuery<{ platforms: { value: Platform; label: string; url: string; keyless?: boolean }[] }>({
    queryKey: ['platforms-catalog'],
    queryFn: () => apiFetch('/api/keys/platforms'),
  })

  const allPlatforms = (() => {
    const seen = new Set<string>()
    const merged: { value: Platform; label: string; url: string; keyless?: boolean }[] = []
    for (const p of PLATFORMS) {
      if (!seen.has(p.value)) { seen.add(p.value); merged.push(p) }
    }
    for (const p of catalogData?.platforms ?? []) {
      if (p.value === 'custom' || seen.has(p.value)) continue
      seen.add(p.value)
      merged.push({ value: p.value, label: p.label, url: p.url, keyless: p.keyless })
    }
    return merged
  })()

  const addKey = useMutation({
    mutationFn: (body: {
      platform: string;
      key: string;
      label?: string;
      baseUrl?: string;
      apiStyle?: 'openai' | 'anthropic' | 'passthrough';
      path?: string;
      headers?: Record<string, string>;
    }) => apiFetch('/api/keys', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['keys'] })
      queryClient.invalidateQueries({ queryKey: ['health'] })
      queryClient.invalidateQueries({ queryKey: ['fallback'] })
      setPlatform('')
      setApiKey('')
      setAccountId('')
      setLabel('')
      // Reset F1.5 fields so the next add starts fresh.
      setBaseUrl('')
      setApiStyle('openai')
      setRequestPath('')
      setExtraHeaderRows([])
    },
  })

  const deleteKey = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['keys'] })
      queryClient.invalidateQueries({ queryKey: ['health'] })
    },
  })

  const checkAll = useMutation({
    mutationFn: () => apiFetch('/api/health/check-all', { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['health'] })
      queryClient.invalidateQueries({ queryKey: ['keys'] })
    },
  })

  const checkKey = useMutation({
    mutationFn: (keyId: number) => apiFetch(`/api/health/check/${keyId}`, { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['health'] })
      queryClient.invalidateQueries({ queryKey: ['keys'] })
    },
  })

  const togglePlatform = useMutation({
    mutationFn: ({ platform, enabled }: { platform: string; enabled: boolean }) =>
      apiFetch(`/api/keys/platform/${platform}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['keys'] })
      queryClient.invalidateQueries({ queryKey: ['health'] })
      queryClient.invalidateQueries({ queryKey: ['fallback'] })
    },
  })

  const updateKey = useMutation({
    mutationFn: ({ id, label }: { id: number; label: string }) =>
      apiFetch(`/api/keys/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ label }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['keys'] })
    },
  })

  const needsAccountId = platform === 'cloudflare'
  const isKeyless = allPlatforms.find(p => p.value === platform)?.keyless ?? false
  const isCustom = platform === 'custom'

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!platform) return
    if (isCustom && !baseUrl.trim()) return
    if (!isKeyless && !apiKey) return
    if (needsAccountId && !accountId) return
    const key = isKeyless ? '' : (needsAccountId ? `${accountId}:${apiKey}` : apiKey)
    // Build the headers map from the key/value rows, dropping empties.
    const headers: Record<string, string> = {}
    for (const row of extraHeaderRows) {
      const k = row.key.trim()
      const v = row.value.trim()
      if (k && v) headers[k] = v
    }
    addKey.mutate({
      platform, key, label: label || undefined,
      ...(isCustom ? {
        baseUrl: baseUrl.trim(),
        apiStyle,
        ...(requestPath.trim() ? { path: requestPath.trim() } : {}),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
      } : {}),
    })
  }

  const healthKeyMap = new Map<number, { status: KeyStatus; lastCheckedAt: string | null; lastError?: string | null }>()
  for (const k of healthData?.keys ?? []) healthKeyMap.set(k.id, k as { status: KeyStatus; lastCheckedAt: string | null; lastError?: string | null })

  const grouped = [...allPlatforms, CUSTOM_GROUP].map(p => ({
    ...p,
    keys: keys.filter(k => k.platform === p.value),
  })).filter(p => p.keys.length > 0)

  return (
    <div>
      <PageHeader
        title={t('keys.pageTitle')}
        description={t('keys.pageDescription')}
        actions={
          keys.length > 0 && (
            <Button variant="outline" size="sm" onClick={() => checkAll.mutate()} disabled={checkAll.isPending}>
              {checkAll.isPending ? t('keys.checking') : t('keys.checkAll')}
            </Button>
          )
        }
      />

      <div className="space-y-8">
        <UnifiedKeySection />

        <ProxySettingsSection />

        <KeysExtrasPanel
          keys={keys}
          onPickPlatform={(p) => setPlatform(p)}
        />

        <section>
          <h2 className="text-sm font-medium mb-3">{t('keys.addProvider')}</h2>
          {platform === '' && (
            <div className="mb-4 rounded-3xl border bg-card p-4">
              <div className="flex items-center gap-2 mb-2">
                <h3 className="text-sm font-medium">{t('keys.pasteDetect')}</h3>
                <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/20">
                  {t('keys.smartDetectBadge')}
                </span>
              </div>
              <p className="text-xs text-muted-foreground mb-3">
                {t('keys.pasteDetectDescription')}
              </p>
              <KeyPasteInput
                onConfirm={(match: ProviderMatch, rawKey: string) => {
                  // Unknown / unsupported by the picker — drop into the
                  // manual form below without filling anything.
                  if (match.platform === 'unknown') return
                  setPlatform(match.platform)
                  setApiKey(rawKey)
                }}
                placeholder={t('keys.pasteInputPlaceholder')}
              />
            </div>
          )}
          <form onSubmit={handleSubmit} className="flex flex-wrap gap-3 rounded-3xl border p-4 bg-card">
            <div className="space-y-1.5">
              <Label className="text-xs">{t('keys.platform')}</Label>
              <Select value={platform} onValueChange={(v) => setPlatform(v as Platform)}>
                <SelectTrigger className="w-[220px]">
                  <SelectValue placeholder={t('keys.selectPlatform')} />
                </SelectTrigger>
                <SelectContent>
                  {allPlatforms.map(p => (
                    <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {(() => {
                const sel = allPlatforms.find(p => p.value === platform)
                return sel?.url ? <div className="pt-0.5"><GetKeyLink url={sel.url} /></div> : null
              })()}
            </div>
            {isCustom && (
              <>
                <div className="space-y-1.5 flex-1 min-w-[240px]">
                  <Label className="text-xs">{t('keys.customBaseUrl')}</Label>
                  <Input
                    value={baseUrl}
                    onChange={e => setBaseUrl(e.target.value)}
                    placeholder="https://api.example.com/v1"
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs">{t('keys.customApiStyle')}</Label>
                  <Select value={apiStyle} onValueChange={(v) => setApiStyle(v as 'openai' | 'anthropic' | 'passthrough')}>
                    <SelectTrigger className="w-[220px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="openai">{t('keys.customApiStyleOpenai')}</SelectItem>
                      <SelectItem value="anthropic">{t('keys.customApiStyleAnthropic')}</SelectItem>
                      <SelectItem value="passthrough">{t('keys.customApiStylePassthrough')}</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5 w-[180px]">
                  <Label className="text-xs">{t('keys.customRequestPath')}</Label>
                  <Input
                    value={requestPath}
                    onChange={e => setRequestPath(e.target.value)}
                    placeholder={apiStyle === 'anthropic' ? '/v1/messages' : '/chat/completions'}
                    className="font-mono text-xs"
                  />
                </div>
                <div className="space-y-1.5 w-full">
                  <Label className="text-xs flex items-center justify-between">
                    <span>{t('keys.customExtraHeaders')}</span>
                    <button
                      type="button"
                      className="text-[10px] text-primary hover:underline"
                      onClick={() => setExtraHeaderRows(prev => [...prev, { key: '', value: '' }])}
                    >
                      + {t('keys.customExtraHeadersAdd')}
                    </button>
                  </Label>
                  {extraHeaderRows.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground">{t('keys.customExtraHeadersEmpty')}</p>
                  ) : (
                    <div className="space-y-1.5">
                      {extraHeaderRows.map((row, i) => (
                        <div key={i} className="flex items-center gap-2">
                          <Input
                            value={row.key}
                            onChange={e => setExtraHeaderRows(prev => prev.map((r, j) => j === i ? { ...r, key: e.target.value } : r))}
                            placeholder="X-Org-Id"
                            className="font-mono text-xs w-[180px]"
                          />
                          <Input
                            value={row.value}
                            onChange={e => setExtraHeaderRows(prev => prev.map((r, j) => j === i ? { ...r, value: e.target.value } : r))}
                            placeholder="abc-123"
                            className="font-mono text-xs flex-1 min-w-[160px]"
                          />
                          <button
                            type="button"
                            className="text-[10px] text-muted-foreground hover:text-destructive"
                            onClick={() => setExtraHeaderRows(prev => prev.filter((_, j) => j !== i))}
                          >
                            ✕
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
            {needsAccountId && (
              <div className="space-y-1.5">
                <Label className="text-xs">{t('keys.accountId')}</Label>
                <Input
                  value={accountId}
                  onChange={e => setAccountId(e.target.value)}
                  placeholder="a1b2c3d4…"
                  className="w-[200px] font-mono text-xs"
                />
              </div>
            )}
            <div className="space-y-1.5 flex-1 min-w-[240px]">
              <Label className="text-xs">{needsAccountId ? t('keys.apiToken') : t('keys.customApiKey')}</Label>
              <Input
                type="password"
                value={isKeyless ? '' : apiKey}
                onChange={e => setApiKey(e.target.value)}
                placeholder={isKeyless ? t('keys.noKeyNeededPlaceholder') : (needsAccountId ? t('keys.bearerTokenPlaceholder') : t('keys.pasteKeyPlaceholder'))}
                className="font-mono text-xs"
                disabled={isKeyless}
              />
              {isKeyless && (
                <p className="text-[11px] text-muted-foreground">
                  {t('keys.keylessHint')}
                </p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">{t('keys.label')}</Label>
              <div className="flex flex-wrap items-center space-x-3">
                <Input
                  value={label}
                  onChange={e => setLabel(e.target.value)}
                  placeholder={t('keys.customDisplayNameOptional')}
                  className="w-[160px]"
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={!platform || (isCustom && !baseUrl.trim()) || (!isKeyless && !apiKey) || (needsAccountId && !accountId) || addKey.isPending}
                >
                  {addKey.isPending ? t('keys.adding') : isKeyless ? t('keys.enable') : t('keys.addKey')}
                </Button>
              </div>
            </div>
          </form>
          {addKey.isError && (
            <p className="text-destructive text-xs mt-2">{(addKey.error as Error).message}</p>
          )}
        </section>

        <CustomProviderSection />

        <section>
          <h2 className="text-sm font-medium mb-3">{t('keys.configuredProviders')}</h2>
          {isLoading ? (
            <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
          ) : keys.length === 0 ? (
            <EmptyState hasAnyPlatformConfigured={false} />
          ) : (
            <div className="space-y-6">
              {grouped.map(group => (
                <ProviderGroup
                  key={group.value}
                  platform={group.value as Platform}
                  label={group.label}
                  signupUrl={group.url}
                  keys={group.keys}
                  healthById={healthKeyMap}
                  anyEnabled={group.keys.some(k => k.enabled)}
                  onTogglePlatform={(p, enabled) => togglePlatform.mutate({ platform: p, enabled })}
                  onSaveLabel={(id, l) => updateKey.mutate({ id, label: l })}
                  onRecheck={(id) => checkKey.mutate(id)}
                  onDelete={(id) => deleteKey.mutate(id)}
                  recheckPending={checkKey.isPending}
                  deletePending={deleteKey.isPending}
                  labelSavePending={updateKey.isPending}
                />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
