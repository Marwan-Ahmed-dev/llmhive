import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { PageHeader } from '@/components/page-header'
import { useI18n } from '@/i18n'
import { Sparkles, Loader2, ArrowRight } from 'lucide-react'

// A.4 (2026-07-12) — Embedding Visualizer.
//
// Type one or two snippets of text, get a vector for each, and see
// the cosine similarity between them. Uses the same /v1/embeddings
// endpoint your apps would, so the dims and the family match the
// catalog your Embeddings tab is configured for.

interface EmbeddingResponse {
  object: 'list'
  data: { index: number; embedding: number[]; object: 'embedding' }[]
  model: string
  usage?: { prompt_tokens: number; total_tokens: number }
}

function cosine(a: number[], b: number[]): number {
  if (a.length !== b.length) return NaN
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  const den = Math.sqrt(na) * Math.sqrt(nb)
  return den === 0 ? 0 : dot / den
}

const FAMILY_OPTIONS = [
  { value: 'auto', label: 'auto (default family)' },
  // Common defaults — server may have more; we let the user type a name too.
  { value: 'text-embedding-3-small', label: 'text-embedding-3-small' },
  { value: 'text-embedding-3-large', label: 'text-embedding-3-large' },
  { value: 'voyage-3', label: 'voyage-3' },
  { value: 'jina-embeddings-v3', label: 'jina-embeddings-v3' },
]

export default function EmbeddingVisualizerPage() {
  const { t } = useI18n()
  const [textA, setTextA] = useState('The quick brown fox jumps over the lazy dog.')
  const [textB, setTextB] = useState('A fast auburn fox leaps above a sleepy hound.')
  const [model, setModel] = useState('auto')
  const [respA, setRespA] = useState<EmbeddingResponse | null>(null)
  const [respB, setRespB] = useState<EmbeddingResponse | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const { data: keyData } = useQuery<{ apiKey: string }>({
    queryKey: ['settings', 'api-key'],
    queryFn: () => apiFetch<{ apiKey: string }>('/api/settings/api-key'),
  })

  const dims = respA?.data[0]?.embedding.length ?? 0
  const sim = useMemo(() => {
    if (!respA || !respB) return null
    const a = respA.data[0]?.embedding
    const b = respB.data[0]?.embedding
    if (!a || !b) return null
    return cosine(a, b)
  }, [respA, respB])

  // Snapshot the first 24 dims of A as a tiny bar chart. We don't try
  // to do PCA/t-SNE — the page is for eyeballing "is it working",
  // not for visualizing high-d geometry.
  const preview = useMemo(() => {
    if (!respA) return [] as number[]
    return respA.data[0].embedding.slice(0, 24)
  }, [respA])
  const maxAbs = useMemo(
    () => preview.reduce((m, v) => Math.max(m, Math.abs(v)), 0) || 1,
    [preview],
  )

  const embed = async () => {
    if (!keyData?.apiKey) {
      setErr(t('embedVisualizer.noKey'))
      return
    }
    setBusy(true)
    setErr(null)
    try {
      const base = import.meta.env.BASE_URL.replace(/\/$/, '')
      const body = JSON.stringify({ model, input: [textA, textB] })
      const r = await fetch(`${base}/v1/embeddings`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${keyData.apiKey}`,
        },
        body,
      })
      if (!r.ok) {
        const msg = await r.text()
        throw new Error(`HTTP ${r.status}: ${msg}`)
      }
      const data: EmbeddingResponse = await r.json()
      if (data.data.length >= 2) {
        setRespA({ ...data, data: [data.data[0]] })
        setRespB({ ...data, data: [data.data[1]] })
      } else {
        setRespA(data)
        setRespB(null)
      }
    } catch (e: any) {
      setErr(e?.message ?? t('common.error'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('embedVisualizer.title')}
        description={t('embedVisualizer.description')}
      />

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="space-y-1.5">
          <label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {t('embedVisualizer.textA')}
          </label>
          <Textarea
            value={textA}
            onChange={(e) => setTextA(e.target.value)}
            rows={5}
            className="resize-y text-sm"
            placeholder={t('embedVisualizer.placeholder')}
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {t('embedVisualizer.textB')}
          </label>
          <Textarea
            value={textB}
            onChange={(e) => setTextB(e.target.value)}
            rows={5}
            className="resize-y text-sm"
            placeholder={t('embedVisualizer.placeholder')}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-1.5">
          <label className="text-xs text-muted-foreground">{t('embedVisualizer.model')}</label>
          <Select value={model} onValueChange={(v) => v && setModel(v)}>
            <SelectTrigger className="h-8 w-56 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {FAMILY_OPTIONS.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button onClick={embed} disabled={busy || !textA.trim() || !textB.trim()}>
          {busy ? (
            <Loader2 className="mr-1.5 size-3.5 animate-spin" />
          ) : (
            <Sparkles className="mr-1.5 size-3.5" />
          )}
          {busy ? t('embedVisualizer.embedding') : t('embedVisualizer.embed')}
        </Button>
        {err && <span className="text-xs text-rose-600">{err}</span>}
      </div>

      {respA && (
        <div className="rounded-md border border-border/60 bg-muted/20 p-4">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
            {t('embedVisualizer.results')}
          </h2>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">A</div>
              <div className="font-mono text-xs">dims {dims}</div>
              <div className="font-mono text-[10px] text-muted-foreground">
                {respA.model}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">B</div>
              <div className="font-mono text-xs">dims {respB?.data[0]?.embedding.length ?? '—'}</div>
              <div className="font-mono text-[10px] text-muted-foreground">
                {respB?.model ?? '—'}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
                {t('embedVisualizer.similarity')}
              </div>
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-2xl font-semibold tabular-nums">
                  {sim === null ? '—' : sim.toFixed(4)}
                </span>
                <ArrowRight className="size-3 text-muted-foreground" />
                <span className="text-[10px] text-muted-foreground">cosine</span>
              </div>
            </div>
          </div>

          <div className="mt-4">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
              {t('embedVisualizer.previewA')}
            </div>
            <div className="mt-1 flex h-16 items-end gap-px">
              {preview.map((v, i) => {
                const h = Math.round((Math.abs(v) / maxAbs) * 100)
                return (
                  <div
                    key={i}
                    className={v >= 0 ? 'flex-1 bg-emerald-500/60' : 'flex-1 bg-rose-500/60'}
                    style={{ height: `${Math.max(2, h)}%` }}
                    title={`dim ${i}: ${v.toFixed(4)}`}
                  />
                )
              })}
            </div>
            <div className="mt-1 font-mono text-[10px] text-muted-foreground">
              dims 0..{preview.length - 1} of {dims}
            </div>
          </div>
        </div>
      )}

      <p className="text-xs text-muted-foreground">{t('embedVisualizer.privacy')}</p>
    </div>
  )
}
