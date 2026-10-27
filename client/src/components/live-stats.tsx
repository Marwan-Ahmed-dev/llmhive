// Phase 4.3 — Live stats indicator.
//
// Polls /api/health/live every 5 seconds and renders a compact
// status row: inflight request count + cache hit rate. The component
// degrades gracefully if the endpoint returns 401 (session expired)
// or any other error — the user sees no indicator rather than a
// noisy error banner. The component is mounted once at the App
// level (in the top bar) so it persists across route changes.

import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Activity, Database } from 'lucide-react'
import { apiFetch, getToken } from '@/lib/api'

interface LiveStats {
  inflight: number
  cache: {
    rows: number
    hits: number
    misses: number
    hitRate: number
  }
  timestamp: string
}

function fmtPct(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0%'
  if (n >= 0.999) return '100%'
  return `${Math.round(n * 100)}%`
}

export function LiveStats() {
  const token = getToken()
  const [tick, setTick] = useState(0)

  // Manual re-fetch trigger every 5s. The query key includes the tick
  // so it refetches when the tick changes.
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 5000)
    return () => clearInterval(id)
  }, [])

  const { data } = useQuery<LiveStats>({
    queryKey: ['live-stats', tick],
    queryFn: () => apiFetch<LiveStats>('/api/health/live'),
    enabled: !!token,
    refetchInterval: false, // we drive it via the tick
    staleTime: 4500,
    retry: false,
    // R6 (2026-07-28): the app sets `throwOnError: true` globally so the
    // per-route boundary can catch failed queries. This one must opt OUT:
    // the indicator lives in the top bar, ABOVE the route boundary, and
    // its documented contract is to degrade to "no indicator" on error.
    // Throwing here would blank the whole app on a transient 502.
    throwOnError: false,
  })

  if (!token || !data) return null

  const inflight = data.inflight
  const hitRate = data.cache?.hitRate ?? 0
  const cacheRows = data.cache?.rows ?? 0
  // Pulse the dot only when work is happening.
  const active = inflight > 0

  return (
    <div
      className="hidden md:inline-flex items-center gap-1 h-7 px-2 rounded-md border bg-card/40 text-[11px]"
      data-testid="live-stats"
      title={`Last update ${new Date(data.timestamp).toLocaleTimeString()}`}
    >
      <span className="inline-flex items-center gap-1 text-foreground">
        <span
          className={`size-1.5 rounded-full ${active ? 'bg-emerald-500 llm-pulse-dot' : 'bg-muted-foreground/50'}`}
          aria-hidden
        />
        <Activity className="size-3" />
        <span className="font-mono tabular-nums">{inflight}</span>
      </span>
      <span className="text-border mx-0.5">·</span>
      <span className="inline-flex items-center gap-1 text-muted-foreground">
        <Database className="size-3" />
        <span className="font-mono tabular-nums">{fmtPct(hitRate)}</span>
        <span className="hidden xl:inline">({cacheRows})</span>
      </span>
    </div>
  )
}
