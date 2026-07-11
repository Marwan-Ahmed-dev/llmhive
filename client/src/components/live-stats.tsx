// Phase 4.3 — Live stats indicator.
//
// Polls /api/health/live every 5 seconds and renders a compact
// status row: inflight request count + cache hit rate. The component
// degrades gracefully if the endpoint returns 401 (session expired)
// or any other error — the user sees no indicator rather than a
// noisy error banner. The component is mounted once at the App
// level so it persists across route changes.

import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Activity, Database, Zap } from 'lucide-react'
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
  })

  if (!token || !data) return null

  const inflight = data.inflight
  const hitRate = data.cache?.hitRate ?? 0
  const cacheRows = data.cache?.rows ?? 0
  // Highlight when something interesting is happening:
  //   - inflight > 0 (work is being done right now)
  //   - cacheRows > 0 (the cache is being used)
  const active = inflight > 0 || cacheRows > 0

  return (
    <div
      className="hidden md:flex items-center gap-3 px-3 h-8 rounded-md border border-border bg-card/40 text-xs"
      data-testid="live-stats"
      title={`Last update ${new Date(data.timestamp).toLocaleTimeString()}`}
    >
      <span className={`inline-flex items-center gap-1.5 ${active ? 'text-foreground' : 'text-muted-foreground'}`}>
        {inflight > 0 ? <Zap className="h-3 w-3 text-amber-500" /> : <Activity className="h-3 w-3" />}
        <span className="font-mono tabular-nums">{inflight}</span>
        <span className="hidden lg:inline">in flight</span>
      </span>
      <span className="text-border">|</span>
      <span className="inline-flex items-center gap-1.5 text-muted-foreground">
        <Database className="h-3 w-3" />
        <span className="font-mono tabular-nums">{fmtPct(hitRate)}</span>
        <span className="hidden lg:inline">cache ({cacheRows})</span>
      </span>
    </div>
  )
}
