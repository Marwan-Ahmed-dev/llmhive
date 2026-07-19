import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { useI18n } from '@/i18n'
import { apiFetch } from '@/lib/api'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { formatSqliteUtcToLocalTime } from '@/lib/utils'
import { RefreshCw, AlertCircle, CheckCircle2, Clock, ExternalLink } from 'lucide-react'

// A.4 (2026-07-12) — per-request log viewer. Shows the most recent
// 200 requests served by this proxy, newest first. Each row reveals
// which platform served the call, which model was actually used,
// how long it took, and (if it failed) why.
//
// Backed by GET /api/analytics/requests (B1). Data is real (we log
// every request via the proxy hot path) but only kept while the
// `requests` table is alive — there is no long-term archive.

interface RequestLog {
  id: number
  platform: string
  model_id: string
  requested_model: string | null
  key_id: number | null
  status: string
  input_tokens: number
  output_tokens: number
  latency_ms: number
  ttfb_ms: number | null
  error: string | null
  created_at: string
}

const STATUS_OK = 'success'
const STATUS_TIMEOUT = 'timeout'

function statusTone(s: string) {
  if (s === STATUS_OK) return 'text-emerald-600 dark:text-emerald-400'
  if (s === STATUS_TIMEOUT) return 'text-amber-600 dark:text-amber-400'
  return 'text-rose-600 dark:text-rose-400'
}

function statusIcon(s: string) {
  if (s === STATUS_OK) return <CheckCircle2 className="size-3.5" />
  if (s === STATUS_TIMEOUT) return <Clock className="size-3.5" />
  return <AlertCircle className="size-3.5" />
}

function shortPlatform(p: string) {
  // Make raw platform ids a bit easier to scan. e.g. "chutes" -> "chutes".
  return p.replace(/_/g, ' ').toLowerCase()
}

export default function RequestInspectorPage() {
  const { t } = useI18n()
  const [limit, setLimit] = useState(100)
  const [platformFilter, setPlatformFilter] = useState('')
  const [onlyFailures, setOnlyFailures] = useState(false)
  const [expandedId, setExpandedId] = useState<number | null>(null)

  const { data, isLoading, isError, refetch, isFetching, dataUpdatedAt } = useQuery<RequestLog[]>({
    queryKey: ['request-log', limit],
    queryFn: () => apiFetch<RequestLog[]>(`/api/analytics/requests?limit=${limit}`),
    refetchInterval: 10_000, // cheap; small payload
  })

  const filtered = useMemo(() => {
    if (!data) return []
    return data.filter((r) => {
      if (onlyFailures && r.status === STATUS_OK) return false
      if (platformFilter) {
        const needle = platformFilter.toLowerCase()
        if (!r.platform.toLowerCase().includes(needle)) return false
      }
      return true
    })
  }, [data, platformFilter, onlyFailures])

  const errorCount = useMemo(() => data?.filter((r) => r.status !== STATUS_OK).length ?? 0, [data])

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('requestInspector.title')}
        description={t('requestInspector.description')}
        actions={
          <div className="flex items-center gap-2">
            {dataUpdatedAt > 0 && (
              <span className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                {t('requestInspector.updated', { time: formatSqliteUtcToLocalTime(new Date(dataUpdatedAt).toISOString()) })}
              </span>
            )}
            <Button variant="outline" size="sm" onClick={() => refetch()} disabled={isFetching}>
              <RefreshCw className={'mr-1.5 size-3.5 ' + (isFetching ? 'animate-spin' : '')} />
              {t('common.refresh')}
            </Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2 rounded-md border border-border/60 bg-muted/20 px-3 py-2 text-xs">
        <div className="flex items-center gap-1.5">
          <label htmlFor="req-limit" className="text-muted-foreground">
            {t('requestInspector.limit')}
          </label>
          <select
            id="req-limit"
            className="h-7 rounded border border-border/60 bg-background px-1.5 text-xs"
            value={limit}
            onChange={(e) => setLimit(parseInt(e.target.value, 10))}
          >
            <option value={50}>50</option>
            <option value={100}>100</option>
            <option value={200}>200</option>
            <option value={500}>500</option>
          </select>
        </div>
        <div className="flex items-center gap-1.5">
          <label htmlFor="req-platform" className="text-muted-foreground">
            {t('requestInspector.platform')}
          </label>
          <Input
            id="req-platform"
            className="h-7 w-40 text-xs"
            placeholder={t('requestInspector.platformPlaceholder')}
            value={platformFilter}
            onChange={(e) => setPlatformFilter(e.target.value)}
          />
        </div>
        <label className="flex items-center gap-1.5 text-muted-foreground">
          <input
            type="checkbox"
            className="size-3.5"
            checked={onlyFailures}
            onChange={(e) => setOnlyFailures(e.target.checked)}
          />
          {t('requestInspector.onlyFailures')}
        </label>
        <div className="ml-auto flex items-center gap-3 text-muted-foreground">
          <span>
            {t('requestInspector.showing', { shown: filtered.length, total: data?.length ?? 0 })}
          </span>
          {errorCount > 0 && (
            <span className="font-mono text-[10px] uppercase tracking-wider text-rose-600 dark:text-rose-400">
              {errorCount} {t('common.failures')}
            </span>
          )}
        </div>
      </div>

      {isLoading && (
        <div className="rounded-md border border-border/60 bg-muted/20 px-4 py-8 text-center text-sm text-muted-foreground">
          {t('common.loading')}
        </div>
      )}

      {isError && (
        <div className="rounded-md border border-rose-500/40 bg-rose-500/5 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
          {t('requestInspector.loadError')}
        </div>
      )}

      {!isLoading && !isError && filtered.length === 0 && (
        <div className="rounded-md border border-dashed border-border/60 bg-muted/10 px-4 py-10 text-center">
          <p className="text-sm font-medium">{t('requestInspector.empty')}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t('requestInspector.emptyHint')}</p>
          <Link
            to="/playground"
            className="mt-3 inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            {t('requestInspector.emptyAction')}
            <ExternalLink className="size-3" />
          </Link>
        </div>
      )}

      {filtered.length > 0 && (
        <div className="overflow-hidden rounded-md border border-border/60">
          <table className="w-full table-fixed text-xs">
            <thead>
              <tr className="border-b border-border/60 bg-muted/30 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                <th className="w-32 px-3 py-2 font-medium">{t('requestInspector.colTime')}</th>
                <th className="w-16 px-3 py-2 font-medium">{t('requestInspector.colStatus')}</th>
                <th className="w-28 px-3 py-2 font-medium">{t('requestInspector.colPlatform')}</th>
                <th className="w-44 px-3 py-2 font-medium">{t('requestInspector.colModel')}</th>
                <th className="w-20 px-3 py-2 text-right font-medium">{t('requestInspector.colTokens')}</th>
                <th className="w-16 px-3 py-2 text-right font-medium">{t('requestInspector.colLatency')}</th>
                <th className="px-3 py-2 font-medium">{t('requestInspector.colDetail')}</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => {
                const isOpen = expandedId === r.id
                return (
                  <>
                    <tr
                      key={r.id}
                      onClick={() => setExpandedId(isOpen ? null : r.id)}
                      className={
                        'cursor-pointer border-b border-border/40 last:border-b-0 hover:bg-muted/20 ' +
                        (isOpen ? 'bg-muted/30' : '')
                      }
                    >
                      <td className="px-3 py-1.5 font-mono text-[11px] text-muted-foreground">
                        {formatSqliteUtcToLocalTime(r.created_at)}
                      </td>
                      <td className={'px-3 py-1.5 ' + statusTone(r.status)}>
                        <span className="inline-flex items-center gap-1">
                          {statusIcon(r.status)}
                          <span className="font-mono text-[10px] uppercase tracking-wider">
                            {r.status}
                          </span>
                        </span>
                      </td>
                      <td className="px-3 py-1.5 text-muted-foreground">
                        {shortPlatform(r.platform)}
                      </td>
                      <td className="truncate px-3 py-1.5 font-mono text-[11px]">
                        {r.model_id}
                        {r.requested_model && r.requested_model !== r.model_id && (
                          <span className="ml-1 text-[10px] text-muted-foreground">
                            ← {r.requested_model}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono text-[11px] text-muted-foreground">
                        {r.input_tokens + r.output_tokens > 0
                          ? (r.input_tokens + r.output_tokens).toLocaleString()
                          : '—'}
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono text-[11px] text-muted-foreground">
                        {r.latency_ms ? `${r.latency_ms}ms` : '—'}
                      </td>
                      <td className="truncate px-3 py-1.5 text-[11px] text-muted-foreground">
                        {r.error ? (
                          <span className="text-rose-600 dark:text-rose-400">{r.error}</span>
                        ) : r.ttfb_ms ? (
                          `ttfb ${r.ttfb_ms}ms`
                        ) : (
                          '—'
                        )}
                      </td>
                    </tr>
                    {isOpen && (
                      <tr key={r.id + '-d'} className="border-b border-border/40 bg-muted/20">
                        <td colSpan={7} className="px-3 py-2">
                          <div className="grid grid-cols-2 gap-x-6 gap-y-1 font-mono text-[11px] text-muted-foreground md:grid-cols-4">
                            <div>
                              <div className="text-[10px] uppercase tracking-wider text-foreground/60">
                                {t('requestInspector.colTokens')}
                              </div>
                              <div>in {r.input_tokens} · out {r.output_tokens}</div>
                            </div>
                            <div>
                              <div className="text-[10px] uppercase tracking-wider text-foreground/60">
                                {t('requestInspector.colLatency')}
                              </div>
                              <div>
                                {r.latency_ms}ms{r.ttfb_ms ? ` (ttfb ${r.ttfb_ms}ms)` : ''}
                              </div>
                            </div>
                            <div>
                              <div className="text-[10px] uppercase tracking-wider text-foreground/60">
                                key_id
                              </div>
                              <div>{r.key_id ?? '—'}</div>
                            </div>
                            <div>
                              <div className="text-[10px] uppercase tracking-wider text-foreground/60">
                                request id
                              </div>
                              <div>#{r.id}</div>
                            </div>
                            {r.error && (
                              <div className="col-span-2 md:col-span-4">
                                <div className="text-[10px] uppercase tracking-wider text-rose-600">
                                  error
                                </div>
                                <div className="break-words text-rose-600 dark:text-rose-400">
                                  {r.error}
                                </div>
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                  </>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-xs text-muted-foreground">
        {t('requestInspector.analyticsHint')}{' '}
        <Link to="/analytics" className="text-primary hover:underline">
          {t('requestInspector.analyticsLink')}
        </Link>
        .
      </p>
    </div>
  )
}
