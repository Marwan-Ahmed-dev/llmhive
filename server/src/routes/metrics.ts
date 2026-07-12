import { Router } from 'express'
import { getDb } from '../db/index.js'

// Phase B3 (2026-07-12): Prometheus /metrics endpoint.
//
// A small, dependency-free implementation. We don't pull in prom-client
// just to expose counters — the prom text format is simple enough to
// generate by hand, and we get full control over what we expose
// (no surprise cardinality).
//
// Metric families:
//   - llmhive_requests_total{platform,status}      counter
//   - llmhive_input_tokens_total{platform}          counter
//   - llmhive_output_tokens_total{platform}         counter
//   - llmhive_request_latency_ms_sum{platform}      counter
//   - llmhive_request_count{platform}               counter
//   - llmhive_up                                    gauge (1)
//
// The /metrics endpoint is unauthenticated by design — that's the
// Prometheus norm. It is bound to the same /v1 prefix as the proxy
// so it doesn't expose org-scoped data. Operators who want network
// isolation should firewall the /metrics path.

export const metricsRouter = Router()

metricsRouter.get('/', (_req, res) => {
  const db = getDb()

  // Roll up over the last 24h window — enough for a useful operator
  // dashboard without scanning the entire history table. The full
  // history stays in the `requests` table for ad-hoc queries.
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')

  // Status + token + latency by platform
  const rollup = db.prepare(`
    SELECT platform, status,
           COUNT(*) AS n,
           SUM(input_tokens) AS in_tok,
           SUM(output_tokens) AS out_tok,
           SUM(latency_ms) AS lat_sum
      FROM requests
     WHERE created_at >= ?
     GROUP BY platform, status
  `).all(since) as { platform: string; status: string; n: number; in_tok: number; out_tok: number; lat_sum: number }[]

  // Per-platform aggregates (across statuses)
  const perPlatform = new Map<string, { n: number; in_tok: number; out_tok: number; lat_sum: number }>()
  for (const r of rollup) {
    const cur = perPlatform.get(r.platform) ?? { n: 0, in_tok: 0, out_tok: 0, lat_sum: 0 }
    cur.n += r.n
    cur.in_tok += r.in_tok
    cur.out_tok += r.out_tok
    cur.lat_sum += r.lat_sum
    perPlatform.set(r.platform, cur)
  }

  // Org-level counters from the settings table
  const orgCount = (db.prepare("SELECT COUNT(*) AS n FROM organizations").get() as { n: number }).n
  const keyCount = (db.prepare("SELECT COUNT(*) AS n FROM api_keys WHERE archived = 0 AND enabled = 1").get() as { n: number }).n

  const lines: string[] = []
  // # HELP / # TYPE for each metric family
  lines.push('# HELP llmhive_up 1 if the metrics endpoint is responding.')
  lines.push('# TYPE llmhive_up gauge')
  lines.push('llmhive_up 1')
  lines.push('')

  lines.push('# HELP llmhive_requests_total Total requests in the last 24h, by platform and status.')
  lines.push('# TYPE llmhive_requests_total counter')
  for (const r of rollup) {
    lines.push(`llmhive_requests_total{platform="${escape(r.platform)}",status="${escape(r.status)}"} ${r.n}`)
  }
  lines.push('')

  lines.push('# HELP llmhive_input_tokens_total Total input tokens in the last 24h, by platform.')
  lines.push('# TYPE llmhive_input_tokens_total counter')
  for (const [platform, agg] of perPlatform) {
    lines.push(`llmhive_input_tokens_total{platform="${escape(platform)}"} ${agg.in_tok}`)
  }
  lines.push('')

  lines.push('# HELP llmhive_output_tokens_total Total output tokens in the last 24h, by platform.')
  lines.push('# TYPE llmhive_output_tokens_total counter')
  for (const [platform, agg] of perPlatform) {
    lines.push(`llmhive_output_tokens_total{platform="${escape(platform)}"} ${agg.out_tok}`)
  }
  lines.push('')

  lines.push('# HELP llmhive_request_latency_ms_sum Cumulative request latency in the last 24h, by platform.')
  lines.push('# TYPE llmhive_request_latency_ms_sum counter')
  for (const [platform, agg] of perPlatform) {
    lines.push(`llmhive_request_latency_ms_sum{platform="${escape(platform)}"} ${agg.lat_sum}`)
  }
  lines.push('')

  lines.push('# HELP llmhive_request_count Total requests in the last 24h, by platform (across statuses).')
  lines.push('# TYPE llmhive_request_count counter')
  for (const [platform, agg] of perPlatform) {
    lines.push(`llmhive_request_count{platform="${escape(platform)}"} ${agg.n}`)
  }
  lines.push('')

  lines.push('# HELP llmhive_organizations Total organizations in the install.')
  lines.push('# TYPE llmhive_organizations gauge')
  lines.push(`llmhive_organizations ${orgCount}`)
  lines.push('')

  lines.push('# HELP llmhive_active_api_keys Total enabled, non-archived api keys.')
  lines.push('# TYPE llmhive_active_api_keys gauge')
  lines.push(`llmhive_active_api_keys ${keyCount}`)
  lines.push('')

  res.set('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  res.send(lines.join('\n'))
})

function escape(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')
}
