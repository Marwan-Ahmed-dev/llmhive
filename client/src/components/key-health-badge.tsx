import { cn } from '@/lib/utils'
import type { KeyStatus } from '@freellmapi/shared/types'

// Phase A.2 (2026-07-12) — KeyHealthBadge.
//
// A small chip that shows the count breakdown for a provider group:
// "3 healthy · 1 rate-limited · 1 invalid". Each status pill is clickable
// to filter the group's keys down to that status. The "all" pill is the
// default (no filter).
//
// The status dot color is shared with the row (see statusDot in KeysPage
// for the canonical list). We keep the canonical list here too because
// this component is the only thing the ProviderGroup uses to render the
// health summary; the per-row statusDot is for the row visual.

const STATUS_COLORS: Record<KeyStatus, string> = {
  healthy: 'bg-emerald-500',
  rate_limited: 'bg-amber-500',
  invalid: 'bg-rose-500',
  error: 'bg-rose-500',
  unknown: 'bg-muted-foreground/40',
}

export interface KeyHealthCounts {
  healthy: number
  rateLimited: number
  invalid: number
  error: number
  unknown: number
}

interface Props {
  counts: KeyHealthCounts
  activeFilter?: KeyStatus | null
  onFilterChange?: (filter: KeyStatus | null) => void
  className?: string
}

export function KeyHealthBadge({ counts, activeFilter, onFilterChange, className }: Props) {
  const total = counts.healthy + counts.rateLimited + counts.invalid + counts.error + counts.unknown
  if (total === 0) {
    return <span className={cn('text-xs text-muted-foreground', className)}>no keys</span>
  }

  const segments: { status: KeyStatus; count: number; label: string }[] = ([
    { status: 'healthy', count: counts.healthy, label: 'healthy' },
    { status: 'rate_limited', count: counts.rateLimited, label: 'rate-limited' },
    { status: 'invalid', count: counts.invalid, label: 'invalid' },
    { status: 'error', count: counts.error, label: 'error' },
    { status: 'unknown', count: counts.unknown, label: 'unchecked' },
  ] as { status: KeyStatus; count: number; label: string }[]).filter((s) => s.count > 0)

  return (
    <div className={cn('flex items-center gap-1.5 flex-wrap', className)}>
      {segments.map((s) => {
        const active = activeFilter === s.status
        return (
          <button
            key={s.status}
            type="button"
            onClick={() => onFilterChange?.(active ? null : s.status)}
            className={cn(
              'inline-flex items-center gap-1 text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded border transition-colors',
              active
                ? 'border-primary/40 bg-primary/10 text-foreground'
                : 'border-border bg-card text-muted-foreground hover:text-foreground',
            )}
            aria-pressed={active}
            aria-label={`${s.count} ${s.label}`}
          >
            <span className={cn('size-1.5 rounded-full', STATUS_COLORS[s.status])} />
            <span className="tabular-nums">{s.count}</span>
            <span>{s.label}</span>
          </button>
        )
      })}
    </div>
  )
}

export const KEY_STATUS_DOT = STATUS_COLORS
