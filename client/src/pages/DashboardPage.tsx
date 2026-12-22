// Dashboard — the home page of llmhive.
//
// One screen that answers the three questions a new operator asks
// first: "is it running?", "are my keys healthy?", and "what do I do
// next?". Pulls the 24h analytics summary, the key health roll-up,
// and the live in-flight/cache stats into a single column so the
// page is scannable in under 5 seconds.

import { useQuery } from '@tanstack/react-query'
import {
  Activity,
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Database,
  FlaskConical,
  KeyRound,
  KeySquare,
  Plus,
  ServerCog,
  Users,
  Zap,
} from 'lucide-react'
import { Link } from 'react-router-dom'
import { apiFetch } from '@/lib/api'
import { buttonVariants } from '@/components/ui/button'
import OnboardingWizard from '@/components/onboarding-wizard'
import { useI18n } from '@/i18n'

interface Summary {
  totalRequests: number
  successRate: number
  totalInputTokens: number
  totalOutputTokens: number
  avgLatencyMs: number
  estimatedCostSavings: number
  pinnedRequests: number
  pinHonoredRequests: number
  firstRequestAt: number | null
}

interface KeyRollup {
  platforms: Array<{
    platform: string
    totalKeys?: number
    healthyKeys?: number
    rateLimitedKeys?: number
    invalidKeys?: number
    errorKeys?: number
    unknownKeys?: number
    enabledKeys?: number
    total_keys?: number
    healthy_keys?: number
    rate_limited_keys?: number
    invalid_keys?: number
    error_keys?: number
    unknown_keys?: number
    enabled_keys?: number
  }>
}

interface ByModelRow {
  platform: string
  model_id: string
  display_name: string
  requests: number
  success_rate: number
  avg_latency_ms: number | null
  total_input_tokens: number
  total_output_tokens: number
}

interface LiveStats {
  inflight: number
  cache: { rows: number; hits: number; misses: number; hitRate: number }
  timestamp: string
}

function formatNumber(n: number): string {
  if (!n) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}

function formatPct(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0%'
  if (n >= 99.95) return '100%'
  return `${Math.round(n * 10) / 10}%`
}

export default function DashboardPage() {
  const { t } = useI18n()

  const summary = useQuery<Summary>({
    queryKey: ['analytics', 'summary', '24h'],
    queryFn: () => apiFetch<Summary>('/api/analytics/summary?range=24h'),
    refetchInterval: 30_000,
  })

  const byModel = useQuery<ByModelRow[]>({
    queryKey: ['analytics', 'by-model', '24h'],
    queryFn: () => apiFetch<ByModelRow[]>('/api/analytics/by-model?range=24h'),
    refetchInterval: 30_000,
  })

  const health = useQuery<KeyRollup>({
    queryKey: ['health'],
    queryFn: () => apiFetch<KeyRollup>('/api/health'),
  })

  const live = useQuery<LiveStats>({
    queryKey: ['live'],
    queryFn: () => apiFetch<LiveStats>('/api/health/live'),
    refetchInterval: 5_000,
  })

  const freeTier = useQuery<{ activePlatforms: number; totalUsableKeys: number; totalDailyTokens: number; totalMonthlyTokens: number }>({
    queryKey: ['free-tier'],
    queryFn: () => apiFetch('/api/free-tier'),
    refetchInterval: 60_000,
  })

  const forecast = useQuery<{ lowBalanceCount: number; entries: Array<{ platform: string; keyId: number; remaining_pct: number | null; low_balance: boolean; tokens_per_min: number | null }> }>({
    queryKey: ['quota-forecast'],
    queryFn: () => apiFetch('/api/analytics/quota-forecast'),
    refetchInterval: 60_000,
  })

  const totalKeys = health.data?.platforms.reduce((acc, p) => acc + (p.enabledKeys ?? p.enabled_keys ?? p.totalKeys ?? p.total_keys ?? 0), 0) ?? 0
  const healthyKeys = health.data?.platforms.reduce((acc, p) => acc + (p.healthyKeys ?? p.healthy_keys ?? 0), 0) ?? 0
  const unhealthyKeys = totalKeys - healthyKeys
  const hasKeys = totalKeys > 0

  return (
    <div className="space-y-8">
      <OnboardingWizard />
      {/* Hero. Aurora background, three quick actions, a single
          sentence describing the install. The brand voice is "fast,
          free, multi-provider" — the hero copy should match. */}
      <section className="aurora-bg rounded-3xl border bg-card p-6 sm:p-8">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-6">
          <div className="min-w-0">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-primary mb-3">
              <span className="llm-pulse-dot inline-block size-1.5 rounded-full bg-primary" />
              {t('dashboard.subtitle')}
            </div>
            <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight">llmhive</h1>
            <p className="mt-2 text-sm text-muted-foreground max-w-lg">
              {t('dashboard.heroBefore')}
              <span dir="ltr" className="mx-1 px-1.5 py-0.5 rounded bg-muted font-mono text-[12px]">/v1/chat/completions</span>
              {t('dashboard.heroAfter')}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 shrink-0">
            <Link to="/keys" className={buttonVariants()}>
              <Plus />
              {t('dashboard.addKey')}
            </Link>
            <Link to="/playground" className={buttonVariants({ variant: 'outline' })}>
              <FlaskConical />
              {t('dashboard.openPlayground')}
            </Link>
            <Link to="/analytics" className={buttonVariants({ variant: 'ghost' })}>
              {t('dashboard.viewAnalytics')}
              <ArrowRight />
            </Link>
          </div>
        </div>
      </section>

      {/* First-run state. If the operator has no keys yet, the rest of
          the page is wasted ink — collapse to a single empty-state
          with a clear path forward. */}
      {!hasKeys && !health.isLoading && (
        <section className="rounded-3xl border bg-card p-8 text-center">
          <div className="mx-auto size-12 grid place-items-center rounded-2xl bg-accent text-accent-foreground mb-4">
            <KeySquare className="size-6" />
          </div>
          <h2 className="text-lg font-semibold">{t('dashboard.noKeysTitle')}</h2>
          <p className="text-sm text-muted-foreground mt-1 max-w-md mx-auto">{t('dashboard.noKeysBody')}</p>
          <Link to="/keys" className={buttonVariants({ className: 'mt-5' })}>
            <Plus />
            {t('dashboard.addFirstKey')}
          </Link>
        </section>
      )}

      {/* 24h stat grid. Four cards: requests, tokens, errors, cache.
          Each card has a label, a value, and a one-line context. The
          error card turns destructive when the rate is high. */}
      {hasKeys && (
        <section>
          <h2 className="text-sm font-medium mb-3 text-muted-foreground">{t('dashboard.trafficTitle')}</h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard
              icon={<Activity className="size-4" />}
              label={t('dashboard.requests')}
              value={formatNumber(summary.data?.totalRequests ?? 0)}
              hint={summary.data ? `${formatPct(summary.data.successRate)} success` : '—'}
              loading={summary.isLoading}
            />
            <StatCard
              icon={<Zap className="size-4" />}
              label={t('dashboard.tokens')}
              value={formatNumber((summary.data?.totalInputTokens ?? 0) + (summary.data?.totalOutputTokens ?? 0))}
              hint={summary.data ? `${formatNumber(summary.data.avgLatencyMs)} ms avg` : '—'}
              loading={summary.isLoading}
            />
            <StatCard
              icon={<AlertCircle className="size-4" />}
              label={t('dashboard.errors')}
              value={formatNumber((summary.data?.totalRequests ?? 0) - Math.round(((summary.data?.successRate ?? 0) / 100) * (summary.data?.totalRequests ?? 0)))}
              hint={
                summary.data
                  ? formatPct(100 - summary.data.successRate) + ' rate'
                  : '—'
              }
              tone={(summary.data && summary.data.successRate < 95) ? 'destructive' : 'default'}
              loading={summary.isLoading}
            />
            <StatCard
              icon={<Database className="size-4" />}
              label={t('dashboard.cacheHits')}
              value={`${formatPct(live.data?.cache.hitRate ?? 0)}`}
              hint={live.data ? `${live.data.cache.hits} hits` : '—'}
              loading={live.isLoading}
            />
          </div>
        </section>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Key health. One row per platform with the green/yellow/red
            status. Click any row to go to the Keys page for that
            platform. If everything is healthy, show a positive
            all-clear message. */}
        <section className="lg:col-span-2 rounded-3xl border bg-card p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-semibold">{t('dashboard.keyHealthTitle')}</h2>
            <Link to="/keys" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
              {t('dashboard.viewAllKeys')}
              <ArrowRight />
            </Link>
          </div>
          {health.isLoading && <p className="text-sm text-muted-foreground">—</p>}
          {!health.isLoading && (!health.data || health.data.platforms.length === 0) && (
            <p className="text-sm text-muted-foreground">
              {t('dashboard.noKeysTitle')}
            </p>
          )}
          {!health.isLoading && health.data && health.data.platforms.length > 0 && unhealthyKeys === 0 && (
            <div className="flex items-center gap-3 text-sm">
              <span className="grid place-items-center size-8 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                <CheckCircle2 className="size-4" />
              </span>
              <span className="text-foreground">{t('dashboard.allHealthy')}</span>
              <span className="text-muted-foreground">· {totalKeys} keys</span>
            </div>
          )}
          {!health.isLoading && health.data && health.data.platforms.length > 0 && (
            <ul className="space-y-2">
              {health.data.platforms.map((p) => {
                const healthy = p.healthyKeys ?? p.healthy_keys ?? 0
                const total = p.totalKeys ?? p.total_keys ?? 0
                const rateLimited = p.rateLimitedKeys ?? p.rate_limited_keys ?? 0
                const invalid = p.invalidKeys ?? p.invalid_keys ?? 0
                const tone =
                  healthy === total
                    ? 'good'
                    : rateLimited > 0 || invalid > 0
                      ? 'warn'
                      : 'unknown'
                return (
                  <li
                    key={p.platform}
                    className="flex items-center gap-3 rounded-xl border bg-background/40 px-3 py-2.5"
                  >
                    <span
                      className={
                        tone === 'good'
                          ? 'size-2 rounded-full bg-emerald-500'
                          : tone === 'warn'
                            ? 'size-2 rounded-full bg-amber-500'
                            : 'size-2 rounded-full bg-slate-400'
                      }
                    />
                    <span className="text-sm font-medium capitalize">{p.platform}</span>
                    <span className="ms-auto text-xs text-muted-foreground tabular-nums">
                      {healthy}/{total} {t('common.healthy')}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        {/* Live status. Three compact numbers: in-flight, cache hit
            rate, active keys. Pulled from /api/health/live which is
            already polled by the navbar. */}
        <section className="rounded-3xl border bg-card p-5">
          <h2 className="font-semibold mb-4">{t('dashboard.liveStatusTitle')}</h2>
          <ul className="space-y-3 text-sm">
            <li className="flex items-center justify-between">
              <span className="text-muted-foreground">{t('dashboard.inflight')}</span>
              <span className="font-mono tabular-nums font-semibold">
                {live.data?.inflight ?? 0}
              </span>
            </li>
            <li className="flex items-center justify-between">
              <span className="text-muted-foreground">{t('dashboard.cacheHitRate')}</span>
              <span className="font-mono tabular-nums font-semibold">
                {formatPct(live.data?.cache.hitRate ?? 0)}
              </span>
            </li>
            <li className="flex items-center justify-between">
              <span className="text-muted-foreground">{t('dashboard.activeKeys')}</span>
              <span className="font-mono tabular-nums font-semibold">
                {totalKeys}
              </span>
            </li>
          </ul>
        </section>
      </div>

      {/* Top models. Sorted by request count. Only the top 5 so the
          page doesn't scroll forever on a busy install. Each row
          shows display name, success rate, request count. */}
      {hasKeys && (
        <section className="rounded-3xl border bg-card p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-semibold">{t('dashboard.topModelsTitle')}</h2>
            <Link to="/analytics" className={buttonVariants({ variant: 'ghost', size: 'sm' })}>
              {t('dashboard.viewAnalytics')}
              <ArrowRight />
            </Link>
          </div>
          {byModel.isLoading && <p className="text-sm text-muted-foreground">—</p>}
          {byModel.data && byModel.data.length === 0 && (
            <p className="text-sm text-muted-foreground">{t('dashboard.noTraffic')}</p>
          )}
          {byModel.data && byModel.data.length > 0 && (
            <ul className="divide-y">
              {byModel.data.slice(0, 5).map((m, idx) => (
                <li key={`${m.platform}-${m.model_id}`} className="flex items-center gap-3 py-2.5 first:pt-0 last:pb-0">
                  <span className="text-xs text-muted-foreground w-5 tabular-nums">{idx + 1}</span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-medium truncate">{m.display_name}</span>
                    <span className="block text-xs text-muted-foreground capitalize truncate">{m.platform}</span>
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums hidden sm:inline">
                    {formatPct(m.success_rate)}
                  </span>
                  <span className="text-sm font-semibold tabular-nums">{formatNumber(m.requests)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Quick links. Three short cuts for the things a new user
          always wants: org setup, custom providers, analytics. Keeps
          the discovery loop short. */}
      <section className="grid gap-3 sm:grid-cols-3">
        <QuickLink
          to="/orgs"
          icon={<Users className="size-4" />}
          title={t('dashboard.manageOrg')}
          description="Invite teammates, assign roles, audit activity."
        />
      </section>

      {(freeTier.data || (forecast.data?.entries?.length ?? 0) > 0) && (
        <section className="rounded-3xl border bg-card p-5 grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <p className="text-xs text-muted-foreground">{t('dashboard.freePoolMonthly')}</p>
            <p className="text-xl font-semibold tabular-nums mt-1">{formatNumber(freeTier.data?.totalMonthlyTokens ?? 0)} tok</p>
            <p className="text-[11px] text-muted-foreground">{freeTier.data?.activePlatforms ?? 0} platforms · {freeTier.data?.totalUsableKeys ?? 0} keys</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{t('dashboard.freePoolDaily')}</p>
            <p className="text-xl font-semibold tabular-nums mt-1">{formatNumber(freeTier.data?.totalDailyTokens ?? 0)} tok</p>
          </div>
          <div>
            <p className="text-xs text-muted-foreground">{t('dashboard.lowBalanceAlerts')}</p>
            <p className={`text-xl font-semibold tabular-nums mt-1 ${(forecast.data?.lowBalanceCount ?? 0) > 0 ? 'text-amber-500' : ''}`}>
              {forecast.data?.lowBalanceCount ?? 0}
            </p>
          </div>
        </section>
      )}

      <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <QuickLink
          to="/custom-providers"
          icon={<ServerCog className="size-4" />}
          title={t('nav.customProviders')}
          description="Plug in your own OpenAI-compatible endpoints."
        />
        <QuickLink
          to="/keys"
          icon={<KeyRound className="size-4" />}
          title={t('nav.keys')}
          description="Manage your provider API keys and per-key health."
        />
      </section>
    </div>
  )
}

function StatCard({
  icon,
  label,
  value,
  hint,
  tone = 'default',
  loading,
}: {
  icon: React.ReactNode
  label: string
  value: string
  hint?: string
  tone?: 'default' | 'destructive'
  loading?: boolean
}) {
  return (
    <div className="rounded-3xl border bg-card p-4 sm:p-5 transition-shadow hover:shadow-sm">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {icon}
        <span>{label}</span>
      </div>
      <p
        className={
          'mt-2 text-2xl font-semibold tabular-nums ' +
          (tone === 'destructive' ? 'text-destructive' : '')
        }
      >
        {loading ? '…' : value}
      </p>
      {hint && <p className="text-xs text-muted-foreground mt-1">{hint}</p>}
    </div>
  )
}

function QuickLink({
  to,
  icon,
  title,
  description,
}: {
  to: string
  icon: React.ReactNode
  title: string
  description: string
}) {
  return (
    <Link
      to={to}
      className="group rounded-3xl border bg-card p-4 sm:p-5 transition-colors hover:border-primary/30 hover:bg-accent/40"
    >
      <div className="flex items-center gap-2 text-sm font-medium">
        <span className="grid place-items-center size-7 rounded-lg bg-accent text-accent-foreground group-hover:bg-primary/15 group-hover:text-primary transition-colors">
          {icon}
        </span>
        {title}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{description}</p>
    </Link>
  )
}
