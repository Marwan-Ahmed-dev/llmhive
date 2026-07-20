import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n'
import { useToast } from '@/components/toast'
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  Database,
  RefreshCw,
  ServerCog,
  Zap,
} from 'lucide-react'

// A.4 (2026-07-12) — Status page (operator view).
//
// One screen that answers "is this proxy healthy RIGHT NOW":
//   - per-platform key rollup (healthy / rate-limited / invalid / error)
//   - live in-flight + cache stats
//   - the Prometheus /metrics endpoint link
//   - "check all keys" action that triggers a parallel sweep
//
// Backed by GET /api/health + GET /api/health/live + POST /api/health/check-all.
// Everything is read-only here — the page does NOT surface per-key
// destructive actions; that's the Keys page.

interface PlatformHealth {
  platform: string
  hasProvider: boolean
  totalKeys: number
  healthyKeys: number
  rateLimitedKeys: number
  invalidKeys: number
  errorKeys: number
  unknownKeys: number
  enabledKeys: number
}

interface KeyHealth {
  id: number
  platform: string
  label: string | null
  status: string
  enabled: boolean
  createdAt: string
  lastCheckedAt: string | null
}

interface HealthResp {
  platforms: PlatformHealth[]
  keys: KeyHealth[]
}

interface LiveStats {
  inflight: number
  cache: { rows: number; hits: number; misses: number; hitRate: number }
  timestamp: string
}

function platformTone(p: PlatformHealth): 'ok' | 'warn' | 'danger' {
  if (p.errorKeys > 0 || p.invalidKeys > 0) return 'danger'
  if (p.rateLimitedKeys > 0) return 'warn'
  if (p.totalKeys === 0) return 'ok'
  if (p.healthyKeys === 0 && p.enabledKeys > 0) return 'warn'
  return 'ok'
}

export default function StatusPage() {
  const { t } = useI18n()
  const toast = useToast()

  const health = useQuery<HealthResp>({
    queryKey: ['health'],
    queryFn: () => apiFetch('/api/health'),
    refetchInterval: 15_000,
  })

  const live = useQuery<LiveStats>({
    queryKey: ['health', 'live'],
    queryFn: () => apiFetch('/api/health/live'),
    refetchInterval: 5_000,
  })

  const checkAll = async () => {
    try {
      await apiFetch('/api/health/check-all', { method: 'POST' })
      health.refetch()
      toast.success(t('status.checkDone'))
    } catch (e: any) {
      toast.error(e?.message ?? t('common.error'))
    }
  }

  const platforms = health.data?.platforms ?? []
  const healthy = platforms.reduce((s, p) => s + p.healthyKeys, 0)
  const rateLimited = platforms.reduce((s, p) => s + p.rateLimitedKeys, 0)
  const broken = platforms.reduce((s, p) => s + p.invalidKeys + p.errorKeys, 0)
  const enabledKeys = platforms.reduce((s, p) => s + p.enabledKeys, 0)

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('status.title')}
        description={t('status.description')}
        actions={
          <Button variant="outline" size="sm" onClick={checkAll}>
            <RefreshCw className="mr-1.5 size-3.5" />
            {t('status.checkAll')}
          </Button>
        }
      />

      {/* Top summary cards */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <SummaryCard
          icon={<ServerCog className="size-4" />}
          label={t('status.platformsTotal')}
          value={String(platforms.length)}
          tone="default"
        />
        <SummaryCard
          icon={<CheckCircle2 className="size-4" />}
          label={t('status.healthyKeys')}
          value={`${healthy} / ${enabledKeys}`}
          tone={healthy === enabledKeys && enabledKeys > 0 ? 'ok' : 'warn'}
        />
        <SummaryCard
          icon={<Clock className="size-4" />}
          label={t('status.rateLimited')}
          value={String(rateLimited)}
          tone={rateLimited > 0 ? 'warn' : 'default'}
        />
        <SummaryCard
          icon={<AlertCircle className="size-4" />}
          label={t('status.broken')}
          value={String(broken)}
          tone={broken > 0 ? 'danger' : 'default'}
        />
      </div>

      {/* Live stats — in-flight + cache */}
      <div className="rounded-md border border-border/60 bg-muted/20 p-4">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          {t('status.liveTitle')}
        </h2>
        <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <LiveStat
            icon={<Zap className="size-3.5" />}
            label={t('status.inflight')}
            value={String(live.data?.inflight ?? 0)}
            sub={live.data?.timestamp ? `as of ${new Date(live.data.timestamp).toISOString().slice(11, 19)}Z` : '—'}
          />
          <LiveStat
            icon={<Database className="size-3.5" />}
            label={t('status.cacheRows')}
            value={(live.data?.cache.rows ?? 0).toLocaleString()}
            sub={live.data ? `hit rate ${(live.data.cache.hitRate * 100).toFixed(1)}%` : '—'}
          />
          <LiveStat
            icon={<Activity className="size-3.5" />}
            label={t('status.cacheHits')}
            value={(live.data?.cache.hits ?? 0).toLocaleString()}
            sub={live.data ? `misses ${live.data.cache.misses.toLocaleString()}` : '—'}
          />
          <LiveStat
            icon={<Clock className="size-3.5" />}
            label={t('status.lastBeat')}
            value={live.data?.timestamp ? new Date(live.data.timestamp).toISOString().slice(11, 19) + 'Z' : '—'}
            sub={live.data ? `every 5s` : '—'}
          />
        </div>
      </div>

      {/* Per-platform breakdown */}
      <div className="overflow-hidden rounded-md border border-border/60">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border/60 bg-muted/30 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
              <th className="px-3 py-2 font-medium">{t('status.colPlatform')}</th>
              <th className="px-3 py-2 text-right font-medium">{t('status.colTotal')}</th>
              <th className="px-3 py-2 text-right font-medium">{t('status.colHealthy')}</th>
              <th className="px-3 py-2 text-right font-medium">{t('status.colLimited')}</th>
              <th className="px-3 py-2 text-right font-medium">{t('status.colBroken')}</th>
              <th className="px-3 py-2 font-medium">{t('status.colStatus')}</th>
            </tr>
          </thead>
          <tbody>
            {platforms.length === 0 && (
              <tr>
                <td colSpan={6} className="px-3 py-8 text-center text-xs text-muted-foreground">
                  {t('status.empty')}
                </td>
              </tr>
            )}
            {platforms.map((p) => {
              const tone = platformTone(p)
              return (
                <tr key={p.platform} className="border-b border-border/40 last:border-b-0">
                  <td className="px-3 py-2 font-mono text-xs">{p.platform}</td>
                  <td className="px-3 py-2 text-right font-mono text-xs tabular-nums">{p.totalKeys}</td>
                  <td className="px-3 py-2 text-right font-mono text-xs tabular-nums text-emerald-600">
                    {p.healthyKeys}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-xs tabular-nums text-amber-600">
                    {p.rateLimitedKeys}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-xs tabular-nums text-rose-600">
                    {p.invalidKeys + p.errorKeys}
                  </td>
                  <td className="px-3 py-2">
                    <StatusPill tone={tone}>
                      {tone === 'ok' ? t('status.toneOk') : tone === 'warn' ? t('status.toneWarn') : t('status.toneDanger')}
                    </StatusPill>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-muted-foreground">
        {t('status.metricsHint')}{' '}
        <a className="text-primary hover:underline" href="/metrics" target="_blank" rel="noreferrer">
          /metrics
        </a>{' '}
        {t('status.metricsAfter')}{' '}
        <code className="rounded bg-muted px-1 font-mono text-[10px]">/api/health</code>.
      </p>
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
  tone: 'default' | 'ok' | 'warn' | 'danger'
}) {
  const toneClass =
    tone === 'danger'
      ? 'border-rose-500/30 bg-rose-500/5 text-rose-700 dark:text-rose-300'
      : tone === 'warn'
        ? 'border-amber-500/30 bg-amber-500/5 text-amber-700 dark:text-amber-300'
        : tone === 'ok'
          ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300'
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

function LiveStat({
  icon,
  label,
  value,
  sub,
}: {
  icon: React.ReactNode
  label: string
  value: string
  sub?: string
}) {
  return (
    <div>
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">
        {icon}
        {label}
      </div>
      <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">{value}</div>
      {sub && <div className="font-mono text-[10px] text-muted-foreground">{sub}</div>}
    </div>
  )
}

function StatusPill({
  tone,
  children,
}: {
  tone: 'ok' | 'warn' | 'danger'
  children: React.ReactNode
}) {
  const cls =
    tone === 'ok'
      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
      : tone === 'warn'
        ? 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
        : 'bg-rose-500/10 text-rose-700 dark:text-rose-400'
  return (
    <span className={'rounded px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider ' + cls}>
      {children}
    </span>
  )
}
