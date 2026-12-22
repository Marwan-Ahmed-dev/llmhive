import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Upload, Download, Sparkles, Search, RefreshCw } from 'lucide-react'
import { apiFetch, getToken } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { useI18n } from '@/i18n'
import type { Platform } from '../../../shared/types'

interface PlatformCatalogItem {
  value: Platform
  label: string
  category: string
  url: string
  keyless: boolean
  freeTierSummary: string
}

interface EnvPreviewEntry {
  envVar: string
  platform: string | null
  maskedKey: string
  selected: boolean
}

export function KeysExtrasPanel({
  keys,
  onPickPlatform,
}: {
  keys: Array<{ id: number; platform: string; label: string; maskedKey: string; weight?: number }>
  onPickPlatform: (p: Platform) => void
}) {
  const { t } = useI18n()
  const qc = useQueryClient()
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('all')
  const [envText, setEnvText] = useState('')
  const [envPreview, setEnvPreview] = useState<EnvPreviewEntry[] | null>(null)
  const [showBulk, setShowBulk] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  async function downloadExport(format: 'env' | 'json') {
    const token = getToken()
    try {
      const res = await fetch(`/api/keys/export?format=${format}&reveal=0`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = format === 'env' ? 'llmhive-keys.env' : 'llmhive-keys.json'
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Export failed')
    }
  }

  const catalog = useQuery<{ platforms: PlatformCatalogItem[] }>({
    queryKey: ['platforms-catalog'],
    queryFn: () => apiFetch<{ platforms: PlatformCatalogItem[] }>('/api/keys/platforms'),
  })

  const enableKeyless = useMutation({
    mutationFn: () => apiFetch<{ count: number }>('/api/keys/enable-keyless', { method: 'POST', body: '{}' }),
    onSuccess: (r) => {
      setNotice(`Enabled ${r.count} keyless provider(s)`)
      qc.invalidateQueries({ queryKey: ['keys'] })
      qc.invalidateQueries({ queryKey: ['health'] })
    },
  })

  const importPreview = useMutation({
    mutationFn: (dryRun: boolean) =>
      apiFetch<{ detected?: number; importable?: number; importedCount?: number; entries?: EnvPreviewEntry[] }>('/api/keys/import-env', {
        method: 'POST',
        body: JSON.stringify({ envText, dryRun }),
      }),
    onSuccess: (data, dryRun) => {
      if (dryRun) {
        setEnvPreview(data.entries ?? [])
      } else {
        setNotice(`Imported ${data.importedCount ?? 0} key(s)`)
        setEnvPreview(null)
        setEnvText('')
        qc.invalidateQueries({ queryKey: ['keys'] })
        qc.invalidateQueries({ queryKey: ['health'] })
      }
    },
  })

  const updateWeight = useMutation({
    mutationFn: ({ id, weight }: { id: number; weight: number }) =>
      apiFetch(`/api/keys/${id}`, { method: 'PATCH', body: JSON.stringify({ weight }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['keys'] }),
  })

  const discoverModels = useMutation({
    mutationFn: (id: number) =>
      apiFetch<{ discovered?: number; added?: number; total?: number }>(`/api/keys/${id}/discover-models`, { method: 'POST', body: '{}' }),
    onSuccess: (r) => {
      setNotice(`Discovered ${r.discovered ?? r.total ?? 0} model(s), added ${r.added ?? 0}`)
      qc.invalidateQueries({ queryKey: ['fallback'] })
    },
    onError: (e: Error) => setNotice(e.message),
  })

  const allPlatforms = catalog.data?.platforms ?? []
  const filtered = allPlatforms.filter((p) => {
    if (category !== 'all' && p.category !== category) return false
    if (!search.trim()) return true
    const q = search.toLowerCase()
    return p.label.toLowerCase().includes(q) || p.value.toLowerCase().includes(q) || p.freeTierSummary.toLowerCase().includes(q)
  })

  return (
    <section className="rounded-3xl border bg-card p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-medium">{t('keys.catalogTitle')}</h2>
          <p className="text-xs text-muted-foreground">{allPlatforms.length} {t('keys.platformsAvailable')}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={enableKeyless.isPending} onClick={() => enableKeyless.mutate()}>
            <Sparkles className="size-3.5" />
            {t('keys.enableKeyless')}
          </Button>
          <Button variant="outline" size="sm" onClick={() => setShowBulk((v) => !v)}>
            <Upload className="size-3.5" />
            {t('keys.bulkImport')}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => downloadExport('env')}>
            <Download className="size-3.5" />
            .env
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => downloadExport('json')}>
            <Download className="size-3.5" />
            JSON
          </Button>
        </div>
      </div>

      {notice && <p className="text-xs text-primary">{notice}</p>}

      {showBulk && (
        <div className="rounded-2xl border p-4 space-y-2 bg-muted/30">
          <Label className="text-xs">{t('keys.pasteEnvLabel')}</Label>
          <Textarea
            value={envText}
            onChange={(e) => setEnvText(e.target.value)}
            rows={4}
            placeholder={'GROQ_API_KEY=gsk_...\nOPENROUTER_API_KEY=sk-or-v1-...'}
            className="font-mono text-xs"
          />
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={!envText.trim()} onClick={() => importPreview.mutate(true)}>
              {t('keys.previewImport')}
            </Button>
            <Button size="sm" disabled={!envText.trim()} onClick={() => importPreview.mutate(false)}>
              {t('keys.confirmImport')}
            </Button>
          </div>
          {envPreview && (
            <ul className="text-xs font-mono space-y-1 pt-2 border-t">
              {envPreview.map((e, i) => (
                <li key={i}>{e.envVar} → {e.platform ?? 'unrecognized'} ({e.maskedKey})</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="size-3.5 absolute left-2.5 top-2.5 text-muted-foreground" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('keys.searchPlatforms')} className="pl-8 h-8 text-xs" />
        </div>
        <select value={category} onChange={(e) => setCategory(e.target.value)} className="h-8 rounded-md border bg-background px-2 text-xs">
          <option value="all">All</option>
          <option value="keyless">Keyless</option>
          <option value="chat">Chat</option>
          <option value="gateway">Gateway</option>
          <option value="embeddings">Embeddings</option>
          <option value="search">Search</option>
          <option value="audio">Audio</option>
          <option value="decision">Decision</option>
        </select>
      </div>

      <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto">
        {filtered.slice(0, 80).map((p) => (
          <button
            key={p.value}
            type="button"
            onClick={() => onPickPlatform(p.value)}
            className="text-xs rounded-lg border px-2.5 py-1 hover:bg-accent transition-colors"
            title={p.freeTierSummary}
          >
            {p.label}{p.keyless ? ' ★' : ''}
          </button>
        ))}
      </div>

      {keys.length > 0 && (
        <div className="pt-3 border-t space-y-2">
          <h3 className="text-xs font-medium text-muted-foreground">{t('keys.weightsAndDiscovery')}</h3>
          <div className="space-y-1.5 max-h-48 overflow-y-auto">
            {keys.map((k) => (
              <div key={k.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs">
                <span className="font-medium">{k.platform} <span className="text-muted-foreground font-mono">({k.label || k.maskedKey})</span></span>
                <div className="flex items-center gap-2">
                  <Label className="text-[11px] text-muted-foreground">{t('keys.weightLabel')}</Label>
                  <Input
                    type="number"
                    min={1}
                    max={100}
                    defaultValue={k.weight ?? 1}
                    className="h-7 w-16 text-xs tabular-nums"
                    onBlur={(e) => {
                      const w = Math.max(1, Math.min(100, Number(e.target.value) || 1))
                      if (w !== (k.weight ?? 1)) updateWeight.mutate({ id: k.id, weight: w })
                    }}
                  />
                  <Button variant="outline" size="sm" className="h-7 text-[11px]" onClick={() => discoverModels.mutate(k.id)}>
                    <RefreshCw className="size-3" />
                    {t('keys.discoverModels')}
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}
