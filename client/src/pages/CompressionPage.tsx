import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Sparkles, Trash2, Database } from 'lucide-react'
import { apiFetch } from '@/lib/api'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n'

type CompressionMode = 'off' | 'safe' | 'aggressive'

interface CompressionConfig {
  mode: CompressionMode
  engines: Record<string, boolean>
  minFidelity: number
  minSavingsChars: number
  maxToolOutputChars: number
}

interface CompressionStats {
  requestsInspected: number
  requestsCompressed: number
  discardedFidelity: number
  discardedMinSavings: number
  totalCharsBefore: number
  totalCharsAfter: number
  totalTokensSaved: number
}

interface PreviewResult {
  applied: boolean
  discardedReason?: string
  charsBefore: number
  charsAfter: number
  charsSaved: number
  estimatedTokensSaved: number
  fidelityScore: number
  messages: Array<{ role: string; content: unknown }>
}

interface CacheStats {
  entries: number
  totalHits: number
  estimatedTokensSaved: number
  config: { enabled: boolean; ttlSeconds: number; maxEntries: number }
}

const ENGINES = [
  'whitespace-normalizer',
  'message-dedup',
  'json-compactor',
  'tool-output-trimmer',
  'boilerplate-stripper',
]

export default function CompressionPage() {
  const { t } = useI18n()
  const qc = useQueryClient()
  const [samplePrompt, setSamplePrompt] = useState('You are a helpful coding assistant.   \n\n\n\nSure! I would be happy to help.\n\n{"alpha": 1, "beta": [1, 2, 3]}')
  const [previewMode, setPreviewMode] = useState<CompressionMode>('safe')
  const [preview, setPreview] = useState<PreviewResult | null>(null)

  const cfgQuery = useQuery<CompressionConfig>({
    queryKey: ['compression-config'],
    queryFn: () => apiFetch<CompressionConfig>('/api/settings/compression'),
  })

  const statsQuery = useQuery<CompressionStats>({
    queryKey: ['compression-stats'],
    queryFn: () => apiFetch<CompressionStats>('/api/compression/stats'),
    refetchInterval: 15_000,
  })

  const cacheQuery = useQuery<CacheStats>({
    queryKey: ['cache-stats'],
    queryFn: () => apiFetch<CacheStats>('/api/cache/stats'),
    refetchInterval: 15_000,
  })

  const saveCfg = useMutation({
    mutationFn: (patch: Partial<CompressionConfig>) =>
      apiFetch<CompressionConfig>('/api/settings/compression', { method: 'PUT', body: JSON.stringify(patch) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['compression-config'] }),
  })

  const runPreview = useMutation({
    mutationFn: () =>
      apiFetch<PreviewResult>('/api/compression/preview', {
        method: 'POST',
        body: JSON.stringify({
          mode: previewMode,
          messages: [{ role: 'user', content: samplePrompt }],
        }),
      }),
    onSuccess: (res) => setPreview(res),
  })

  const saveCacheCfg = useMutation({
    mutationFn: (patch: Partial<CacheStats['config']>) =>
      apiFetch('/api/settings/cache', { method: 'PUT', body: JSON.stringify(patch) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['cache-stats'] }),
  })

  const clearCache = useMutation({
    mutationFn: () => apiFetch('/api/cache', { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['cache-stats'] }),
  })

  const cfg = cfgQuery.data
  const stats = statsQuery.data
  const cache = cacheQuery.data

  return (
    <div className="space-y-6">
      <PageHeader title={t('compression.title')} description={t('compression.description')} />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-2xl border bg-card p-4">
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{t('compression.tokensSaved')}</p>
          <p className="text-2xl font-semibold tabular-nums mt-1">{stats?.totalTokensSaved ?? 0}</p>
        </div>
        <div className="rounded-2xl border bg-card p-4">
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{t('compression.compressedReqs')}</p>
          <p className="text-2xl font-semibold tabular-nums mt-1">{stats?.requestsCompressed ?? 0} / {stats?.requestsInspected ?? 0}</p>
        </div>
        <div className="rounded-2xl border bg-card p-4">
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{t('compression.cacheEntries')}</p>
          <p className="text-2xl font-semibold tabular-nums mt-1">{cache?.entries ?? 0}</p>
        </div>
        <div className="rounded-2xl border bg-card p-4">
          <p className="text-[11px] uppercase tracking-wider text-muted-foreground">{t('compression.cacheTokensSaved')}</p>
          <p className="text-2xl font-semibold tabular-nums mt-1">{cache?.estimatedTokensSaved ?? 0}</p>
        </div>
      </div>

      <section className="rounded-3xl border bg-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-primary" />
            <h2 className="text-sm font-medium">{t('compression.settingsTitle')}</h2>
          </div>
          <div className="inline-flex rounded-xl border p-1 gap-1">
            {(['off', 'safe', 'aggressive'] as CompressionMode[]).map((m) => (
              <button
                key={m}
                onClick={() => saveCfg.mutate({ mode: m })}
                className={`px-3 py-1 text-xs rounded-lg ${cfg?.mode === m ? 'bg-foreground text-background font-medium' : 'text-muted-foreground hover:bg-muted'}`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
          {ENGINES.map((id) => (
            <label key={id} className="flex items-center justify-between rounded-xl border px-3 py-2 text-xs">
              <span className="font-mono">{id}</span>
              <Switch
                checked={cfg?.engines?.[id] ?? true}
                onCheckedChange={(checked) => saveCfg.mutate({ engines: { ...(cfg?.engines ?? {}), [id]: checked } })}
              />
            </label>
          ))}
        </div>

        <div className="flex flex-wrap gap-4 pt-2">
          <div className="space-y-1">
            <Label className="text-xs">{t('compression.minFidelity')}</Label>
            <Input
              type="number"
              step="0.05"
              min="0"
              max="1"
              className="w-28"
              defaultValue={cfg?.minFidelity ?? 0.9}
              onBlur={(e) => saveCfg.mutate({ minFidelity: Number(e.target.value) })}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">{t('compression.minSavingsChars')}</Label>
            <Input
              type="number"
              min="0"
              className="w-28"
              defaultValue={cfg?.minSavingsChars ?? 24}
              onBlur={(e) => saveCfg.mutate({ minSavingsChars: Number(e.target.value) })}
            />
          </div>
        </div>
      </section>

      <section className="rounded-3xl border bg-card p-5 space-y-3">
        <h2 className="text-sm font-medium">{t('compression.previewTitle')}</h2>
        <Textarea value={samplePrompt} onChange={(e) => setSamplePrompt(e.target.value)} rows={4} className="font-mono text-xs" />
        <div className="flex flex-wrap items-center gap-2">
          {(['safe', 'aggressive'] as CompressionMode[]).map((m) => (
            <Button key={m} variant={previewMode === m ? 'default' : 'outline'} size="sm" onClick={() => setPreviewMode(m)}>
              {m}
            </Button>
          ))}
          <Button size="sm" disabled={runPreview.isPending} onClick={() => runPreview.mutate()}>
            {t('compression.runPreview')}
          </Button>
        </div>
        {preview && (
          <div className="rounded-2xl bg-muted/50 p-4 text-xs space-y-2">
            <div className="flex flex-wrap gap-4 tabular-nums">
              <span>{preview.charsBefore} → {preview.charsAfter} chars</span>
              <span>-{preview.charsSaved} ({preview.estimatedTokensSaved} est. tokens)</span>
              <span>fidelity: {preview.fidelityScore.toFixed(2)}</span>
              <span>{preview.applied ? 'applied' : `skipped (${preview.discardedReason})`}</span>
            </div>
            <pre className="whitespace-pre-wrap font-mono">{String(preview.messages[0]?.content ?? '')}</pre>
          </div>
        )}
      </section>

      <section className="rounded-3xl border bg-card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Database className="size-4 text-primary" />
            <h2 className="text-sm font-medium">{t('compression.cacheTitle')}</h2>
          </div>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2 text-xs">
              <span>{t('compression.cacheEnabled')}</span>
              <Switch
                checked={cache?.config.enabled ?? false}
                onCheckedChange={(enabled) => saveCacheCfg.mutate({ enabled })}
              />
            </label>
            <Button variant="outline" size="sm" disabled={clearCache.isPending} onClick={() => clearCache.mutate()}>
              <Trash2 className="size-3.5" />
              {t('compression.clearCache')}
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap gap-4 text-xs text-muted-foreground tabular-nums">
          <span>TTL: {cache?.config.ttlSeconds ?? 3600}s</span>
          <span>Hits: {cache?.totalHits ?? 0}</span>
          <span>Max entries: {cache?.config.maxEntries ?? 1000}</span>
        </div>
      </section>
    </div>
  )
}
