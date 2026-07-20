import { useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { apiFetch } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/page-header'
import { useI18n } from '@/i18n'
import { useToast } from '@/components/toast'
import { CreditCard, RotateCcw, AlertTriangle, TrendingUp, ExternalLink } from 'lucide-react'

// A.4 (2026-07-12) — Spending Dashboard.
//
// One screen for "how much am I spending on paid inference, and
// which key is the worst offender". Pulls from /api/paid-keys and
// derives totals + per-key progress + approaching-cap warnings.
//
// Note: the local spend tracker is a safety rail, not a billing
// statement. The provider's dashboard is the source of truth.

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
  enabled: boolean
  status: string
  createdAt: string
  lastUsedAt: string | null
}

function fmtCents(c: number): string {
  return `$${(c / 100).toFixed(2)}`
}

export default function SpendingPage() {
  const { t } = useI18n()
  const toast = useToast()
  const qc = useQueryClient()

  const { data, isLoading, isError } = useQuery<PaidKey[]>({
    queryKey: ['paid-keys'],
    queryFn: () => apiFetch('/api/paid-keys'),
  })

  const reset = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/paid-keys/${id}/reset-spend`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['paid-keys'] })
      toast.success(t('spending.resetDone'))
    },
    onError: (e: any) => toast.error(e?.message ?? t('common.error')),
  })

  const summary = useMemo(() => {
    if (!data) return { total: 0, approaching: 0, exceeded: 0, cappedTotal: 0, active: 0 }
    let total = 0
    let approaching = 0
    let exceeded = 0
    let cappedTotal = 0
    let active = 0
    for (const k of data) {
      total += k.spendCents
      if (k.spendApproaching) approaching++
      if (k.spendExceeded) exceeded++
      if (k.monthlyCapCents) cappedTotal += k.monthlyCapCents
      if (k.enabled && !k.spendExceeded) active++
    }
    return { total, approaching, exceeded, cappedTotal, active }
  }, [data])

  const sorted = useMemo(() => {
    if (!data) return []
    // Spend descending so the worst-offender sits at the top
    return [...data].sort((a, b) => b.spendCents - a.spendCents)
  }, [data])

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('spending.title')}
        description={t('spending.description')}
        actions={
          <Link
            to="/keys/paid"
            className="inline-flex items-center gap-1.5 rounded-md border border-border/60 bg-background px-3 py-1.5 text-xs font-medium hover:bg-muted/30"
          >
            <CreditCard className="size-3.5" />
            {t('spending.manageKeys')}
            <ExternalLink className="size-3" />
          </Link>
        }
      />

      {/* Summary cards */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <SummaryCard
          icon={<TrendingUp className="size-4" />}
          label={t('spending.totalMonth')}
          value={fmtCents(summary.total)}
          tone="default"
        />
        <SummaryCard
          icon={<CreditCard className="size-4" />}
          label={t('spending.activeKeys')}
          value={String(summary.active)}
          tone="default"
        />
        <SummaryCard
          icon={<AlertTriangle className="size-4" />}
          label={t('spending.approaching')}
          value={String(summary.approaching)}
          tone={summary.approaching > 0 ? 'warn' : 'default'}
        />
        <SummaryCard
          icon={<AlertTriangle className="size-4" />}
          label={t('spending.exceeded')}
          value={String(summary.exceeded)}
          tone={summary.exceeded > 0 ? 'danger' : 'default'}
        />
      </div>

      <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-700 dark:text-amber-300">
        <p>
          <strong>{t('spending.caveatTitle')}</strong> {t('spending.caveatBody')}
        </p>
      </div>

      {isLoading && (
        <div className="rounded-md border border-border/60 bg-muted/20 px-4 py-8 text-center text-sm text-muted-foreground">
          {t('common.loading')}
        </div>
      )}

      {isError && (
        <div className="rounded-md border border-rose-500/40 bg-rose-500/5 px-4 py-3 text-sm text-rose-700">
          {t('spending.loadError')}
        </div>
      )}

      {!isLoading && !isError && (data?.length ?? 0) === 0 && (
        <div className="rounded-md border border-dashed border-border/60 bg-muted/10 px-4 py-10 text-center">
          <p className="text-sm font-medium">{t('spending.empty')}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t('spending.emptyHint')}</p>
          <Link
            to="/keys/paid"
            className="mt-3 inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            {t('spending.manageKeys')}
            <ExternalLink className="size-3" />
          </Link>
        </div>
      )}

      {sorted.length > 0 && (
        <div className="overflow-hidden rounded-md border border-border/60">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border/60 bg-muted/30 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                <th className="px-3 py-2 font-medium">{t('spending.colKey')}</th>
                <th className="px-3 py-2 font-medium">{t('spending.colStatus')}</th>
                <th className="px-3 py-2 text-right font-medium">{t('spending.colSpend')}</th>
                <th className="w-1/3 px-3 py-2 font-medium">{t('spending.colCap')}</th>
                <th className="px-3 py-2 text-right font-medium">{t('spending.colActions')}</th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((k) => {
                const pct = k.spendFraction ?? 0
                const barTone =
                  k.spendExceeded
                    ? 'bg-rose-500'
                    : k.spendApproaching
                      ? 'bg-amber-500'
                      : 'bg-emerald-500'
                return (
                  <tr key={k.id} className="border-b border-border/40 last:border-b-0">
                    <td className="px-3 py-2">
                      <div className="font-medium">{k.label ?? k.platform}</div>
                      <div className="font-mono text-[10px] text-muted-foreground">
                        {k.platform} · {k.maskedKey}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-[10px]">
                      {k.spendExceeded ? (
                        <span className="rounded bg-rose-500/10 px-1.5 py-0.5 font-mono uppercase tracking-wider text-rose-600">
                          {t('spending.statusCapped')}
                        </span>
                      ) : k.spendApproaching ? (
                        <span className="rounded bg-amber-500/10 px-1.5 py-0.5 font-mono uppercase tracking-wider text-amber-700">
                          {t('spending.statusApproaching')}
                        </span>
                      ) : k.enabled ? (
                        <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 font-mono uppercase tracking-wider text-emerald-700">
                          {t('spending.statusActive')}
                        </span>
                      ) : (
                        <span className="rounded bg-muted px-1.5 py-0.5 font-mono uppercase tracking-wider text-muted-foreground">
                          {t('spending.statusDisabled')}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right font-mono text-xs tabular-nums">
                      {fmtCents(k.spendCents)}
                    </td>
                    <td className="px-3 py-2">
                      {k.monthlyCapCents ? (
                        <div className="flex items-center gap-2">
                          <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                            <div
                              className={'h-full transition-all ' + barTone}
                              style={{ width: `${Math.min(100, pct * 100)}%` }}
                            />
                          </div>
                          <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                            {(pct * 100).toFixed(0)}% / {fmtCents(k.monthlyCapCents)}
                          </span>
                        </div>
                      ) : (
                        <span className="text-[10px] text-muted-foreground">{t('common.never')}</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => {
                          if (confirm(t('spending.resetConfirm'))) reset.mutate(k.id)
                        }}
                        title={t('spending.reset')}
                      >
                        <RotateCcw className="size-3.5" />
                      </Button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {summary.cappedTotal > 0 && (
        <p className="text-xs text-muted-foreground">
          {t('spending.totalCapped', { total: fmtCents(summary.cappedTotal) })}
        </p>
      )}
    </div>
  )
}

function SummaryCard({
  icon,
  label,
  value,
  tone,
}: {
  icon: React.ReactNode
  label: string
  value: string
  tone: 'default' | 'warn' | 'danger'
}) {
  const toneClass =
    tone === 'danger'
      ? 'border-rose-500/30 bg-rose-500/5 text-rose-700 dark:text-rose-300'
      : tone === 'warn'
        ? 'border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-300'
        : 'border-border/60 bg-muted/20 text-foreground'
  return (
    <div className={'rounded-md border p-3 ' + toneClass}>
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
        {icon}
        {label}
      </div>
      <div className="mt-1 font-mono text-2xl font-semibold tabular-nums">{value}</div>
    </div>
  )
}
