import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { PageHeader } from '@/components/page-header'
import { useI18n } from '@/i18n'
import { Plus, AlertTriangle, RotateCcw, Trash2, CreditCard } from 'lucide-react'

// Phase A.3 (2026-07-12): Paid Keys (BYOK) — Bring Your Own Key page.
//
// The operator adds a paid key for any provider the proxy already
// supports. The proxy encrypts the key with the org-scoped master
// key, tracks spend locally against an optional monthly cap, and
// includes the key in routing when:
//   - the request pins a model on the key's platform (always), OR
//   - the request uses an auto:* strategy AND include_in_auto = 1
//
// The BYOK page lives at /keys/paid and is intentionally separate
// from the free keys page: the operator's account on the upstream
// provider is billed directly, and the proxy never caps spend
// (only the operator-set cap triggers a 402 + auto-disable).

interface PaidKey {
  id: number
  platform: string
  label: string | null
  maskedKey: string
  monthlyCapCents: number | null
  spendCents: number
  spendFraction: number | null
  spendApproaching: boolean
  spendExceeded: boolean
  includeInAuto: boolean
  status: string
  enabled: boolean
  createdAt: string
  lastUsedAt: string | null
  lastCheckedAt: string | null
  lastError: string | null
}

// Whitelist mirrors server/src/routes/paid-keys.ts
const PLATFORMS: { value: string; label: string }[] = [
  { value: 'openai', label: 'OpenAI' },
  { value: 'anthropic', label: 'Anthropic' },
  { value: 'mistral', label: 'Mistral' },
  { value: 'cohere', label: 'Cohere' },
  { value: 'google', label: 'Google AI Studio' },
  { value: 'groq', label: 'Groq' },
  { value: 'cerebras', label: 'Cerebras' },
  { value: 'together', label: 'Together AI' },
  { value: 'fireworks', label: 'Fireworks AI' },
  { value: 'deepinfra', label: 'DeepInfra' },
  { value: 'vercel', label: 'Vercel AI Gateway' },
  { value: 'perplexity', label: 'Perplexity Sonar' },
  { value: 'dashscope', label: 'DashScope (Qwen)' },
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'moonshot-cn', label: 'Moonshot (Kimi)' },
  { value: 'aihubmix', label: 'aihubmix' },
  { value: 'friendli', label: 'Friendli.ai' },
]

function spendPct(fraction: number | null): number {
  if (fraction === null) return 0
  return Math.round(fraction * 100)
}

function formatCents(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`
}

function PaidKeyRow({ k, onDelete, onReset, onToggle, deleting, resetting }: {
  k: PaidKey
  onDelete: (id: number) => void
  onReset: (id: number) => void
  onToggle: (id: number, enabled: boolean) => void
  deleting: boolean
  resetting: boolean
}) {
  const label = PLATFORMS.find(p => p.value === k.platform)?.label ?? k.platform
  const overCap = k.spendExceeded
  const nearCap = k.spendApproaching
  return (
    <div className={`rounded-2xl border p-4 space-y-2 ${overCap ? 'border-rose-500/50 bg-rose-500/5' : nearCap ? 'border-amber-500/50 bg-amber-500/5' : 'bg-card'}`}>
      <div className="flex items-start gap-3 flex-wrap">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <CreditCard className="size-4 text-muted-foreground" />
            <span className="text-sm font-medium">{label}</span>
            {k.label && <span className="text-xs text-muted-foreground">· {k.label}</span>}
            {k.includeInAuto && (
              <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/20">
                in auto:*
              </span>
            )}
            {!k.enabled && (
              <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-muted text-muted-foreground border border-border">
                disabled
              </span>
            )}
            {overCap && (
              <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-rose-500/10 text-rose-700 dark:text-rose-300 border border-rose-500/30 flex items-center gap-1">
                <AlertTriangle className="size-2.5" />
                cap exceeded
              </span>
            )}
            {nearCap && !overCap && (
              <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/30 flex items-center gap-1">
                <AlertTriangle className="size-2.5" />
                near cap
              </span>
            )}
          </div>
          <code className="text-xs font-mono text-muted-foreground block mt-1">{k.maskedKey}</code>
          {k.lastError && (
            <p className="text-[11px] text-rose-700 dark:text-rose-300 mt-1 font-mono break-all">
              {k.lastError}
            </p>
          )}
        </div>
        <div className="text-right space-y-1">
          {k.monthlyCapCents !== null ? (
            <>
              <p className="text-sm tabular-nums">
                {formatCents(k.spendCents)} <span className="text-muted-foreground">/ {formatCents(k.monthlyCapCents)}</span>
              </p>
              <p className="text-[10px] text-muted-foreground tabular-nums">{spendPct(k.spendFraction)}% of cap</p>
            </>
          ) : (
            <p className="text-sm tabular-nums">{formatCents(k.spendCents)} <span className="text-muted-foreground">spent</span></p>
          )}
        </div>
      </div>
      <div className="flex items-center gap-1.5 pt-1 border-t border-border/50">
        <Button
          variant="ghost"
          size="xs"
          onClick={() => onToggle(k.id, !k.enabled)}
          aria-label={k.enabled ? 'Disable' : 'Enable'}
        >
          {k.enabled ? 'Disable' : 'Enable'}
        </Button>
        {k.spendCents > 0 && (
          <Button
            variant="ghost"
            size="xs"
            onClick={() => onReset(k.id)}
            disabled={resetting}
            aria-label="Reset spend"
          >
            <RotateCcw className="size-3 mr-1" />
            Reset spend
          </Button>
        )}
        <Button
          variant="ghost"
          size="xs"
          className="text-muted-foreground hover:text-destructive"
          onClick={() => onDelete(k.id)}
          disabled={deleting}
          aria-label="Delete"
        >
          <Trash2 className="size-3" />
        </Button>
      </div>
    </div>
  )
}

export default function PaidKeysPage() {
  const { t } = useI18n()
  const queryClient = useQueryClient()
  const [platform, setPlatform] = useState<string>('')
  const [key, setKey] = useState('')
  const [label, setLabel] = useState('')
  const [capDollars, setCapDollars] = useState('')
  const [includeInAuto, setIncludeInAuto] = useState(false)

  const { data: keys = [], isLoading } = useQuery<PaidKey[]>({
    queryKey: ['paid-keys'],
    queryFn: () => apiFetch<PaidKey[]>('/api/paid-keys'),
  })

  const addKey = useMutation({
    mutationFn: (body: { platform: string; key: string; label?: string; monthlyCapCents?: number | null; includeInAuto?: boolean }) =>
      apiFetch('/api/paid-keys', { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['paid-keys'] })
      setPlatform('')
      setKey('')
      setLabel('')
      setCapDollars('')
      setIncludeInAuto(false)
    },
  })

  const deleteKey = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/paid-keys/${id}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['paid-keys'] }),
  })

  const resetSpend = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/paid-keys/${id}/reset-spend`, { method: 'POST' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['paid-keys'] }),
  })

  const toggleKey = useMutation({
    mutationFn: ({ id, enabled }: { id: number; enabled: boolean }) =>
      apiFetch(`/api/paid-keys/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['paid-keys'] }),
  })

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!platform || !key) return
    const capCents = capDollars && Number(capDollars) > 0
      ? Math.round(Number(capDollars) * 100)
      : null
    addKey.mutate({
      platform,
      key,
      label: label || undefined,
      monthlyCapCents: capCents,
      includeInAuto,
    })
  }

  return (
    <div>
      <PageHeader
        title={t('paidKeys.pageTitle')}
        description={t('paidKeys.pageDescription')}
      />

      <div className="space-y-6">
        <div className="rounded-3xl border bg-amber-500/5 border-amber-500/30 p-4 flex items-start gap-3">
          <AlertTriangle className="size-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" />
          <div className="text-xs space-y-1">
            <p className="font-medium text-amber-900 dark:text-amber-200">{t('paidKeys.warningTitle')}</p>
            <p className="text-amber-900/80 dark:text-amber-200/80">
              {t('paidKeys.warningBody')}
            </p>
          </div>
        </div>

        <section>
          <h2 className="text-sm font-medium mb-3">{t('paidKeys.addTitle')}</h2>
          <form onSubmit={handleSubmit} className="flex flex-wrap gap-3 rounded-3xl border p-4 bg-card">
            <div className="space-y-1.5">
              <Label className="text-xs">{t('paidKeys.platform')}</Label>
              <Select value={platform} onValueChange={(v) => setPlatform(v as string)}>
                <SelectTrigger className="w-[200px]">
                  <SelectValue placeholder={t('paidKeys.selectPlatform')} />
                </SelectTrigger>
                <SelectContent>
                  {PLATFORMS.map(p => (
                    <SelectItem key={p.value} value={p.value}>{p.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5 flex-1 min-w-[240px]">
              <Label className="text-xs">{t('paidKeys.apiKey')}</Label>
              <Input
                type="password"
                value={key}
                onChange={e => setKey(e.target.value)}
                placeholder="sk-…"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">{t('paidKeys.label')}</Label>
              <Input
                value={label}
                onChange={e => setLabel(e.target.value)}
                placeholder={t('paidKeys.labelPlaceholder')}
                className="w-[160px]"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">{t('paidKeys.capUsd')}</Label>
              <Input
                type="number"
                value={capDollars}
                onChange={e => setCapDollars(e.target.value)}
                placeholder="50"
                min={0}
                step="1"
                className="w-[100px]"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">{t('paidKeys.includeInAuto')}</Label>
              <label className="flex items-center gap-2 h-9 text-xs">
                <input
                  type="checkbox"
                  checked={includeInAuto}
                  onChange={e => setIncludeInAuto(e.target.checked)}
                  className="size-4"
                />
                <span className="text-muted-foreground">{t('paidKeys.includeInAutoHint')}</span>
              </label>
            </div>
            <div className="flex items-end">
              <Button type="submit" size="sm" disabled={!platform || !key || addKey.isPending}>
                <Plus className="size-3.5 mr-1" />
                {addKey.isPending ? t('paidKeys.adding') : t('paidKeys.add')}
              </Button>
            </div>
          </form>
          {addKey.isError && (
            <p className="text-destructive text-xs mt-2">{(addKey.error as Error).message}</p>
          )}
        </section>

        <section>
          <h2 className="text-sm font-medium mb-3">{t('paidKeys.configuredTitle')}</h2>
          {isLoading ? (
            <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
          ) : keys.length === 0 ? (
            <div className="rounded-3xl border border-dashed p-8 text-center">
              <p className="text-sm text-muted-foreground">{t('paidKeys.empty')}</p>
            </div>
          ) : (
            <div className="space-y-3">
              {keys.map(k => (
                <PaidKeyRow
                  key={k.id}
                  k={k}
                  onDelete={(id) => deleteKey.mutate(id)}
                  onReset={(id) => resetSpend.mutate(id)}
                  onToggle={(id, enabled) => toggleKey.mutate({ id, enabled })}
                  deleting={deleteKey.isPending}
                  resetting={resetSpend.isPending}
                />
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
