import { useState } from 'react'
import type { ApiKey, Platform, KeyStatus } from '@freellmapi/shared/types'
import { ChevronDown, ChevronRight, Key, ExternalLink } from 'lucide-react'
import { Switch } from '@/components/ui/switch'
import { Input } from '@/components/ui/input'
import { KeyHealthBadge, type KeyHealthCounts } from './key-health-badge'
import { KeyRow } from './key-row'
import { useI18n } from '@/i18n'

// Phase A.2 (2026-07-12) — ProviderGroup.
//
// One collapsible group per platform in the "Configured providers" list.
// Each group has:
//   - a Switch that toggles every key for the platform on/off in one click
//   - the health badge with the count breakdown
//   - a "Get API key" link to the provider's signup page
//   - the key count
//   - a per-group search filter
//   - the rows for the keys, with optional status filter from the badge
//
// Collapsed by default for groups with no errors; expanded when there's
// something to look at (a rate-limited or invalid key).

interface Props {
  platform: Platform
  label: string
  signupUrl: string
  keys: ApiKey[]
  healthById: Map<number, { status: KeyStatus; lastCheckedAt: string | null; lastError?: string | null }>
  anyEnabled: boolean
  onTogglePlatform: (platform: Platform, enabled: boolean) => void
  onSaveLabel: (id: number, label: string) => void
  onRecheck: (id: number) => void
  onDelete: (id: number) => void
  recheckPending: boolean
  deletePending: boolean
  labelSavePending: boolean
  initiallyCollapsed?: boolean
  proxyBypassEnabled?: boolean
  onToggleProxyBypass?: (platform: Platform) => void
}

function computeCounts(keys: ApiKey[], healthById: Map<number, { status: KeyStatus }>): KeyHealthCounts {
  const counts = { healthy: 0, rateLimited: 0, invalid: 0, error: 0, unknown: 0 }
  for (const k of keys) {
    const status = healthById.get(k.id)?.status ?? k.status
    switch (status) {
      case 'healthy': counts.healthy++; break
      case 'rate_limited': counts.rateLimited++; break
      case 'invalid': counts.invalid++; break
      case 'error': counts.error++; break
      case 'unknown': counts.unknown++; break
    }
  }
  return counts
}

export function ProviderGroup(props: Props) {
  const { t } = useI18n()
  const [filter, setFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState<KeyStatus | null>(null)
  const [collapsed, setCollapsed] = useState<boolean>(props.initiallyCollapsed ?? false)

  const counts = computeCounts(props.keys, props.healthById)
  const filtered = props.keys.filter((k) => {
    if (statusFilter) {
      const s = props.healthById.get(k.id)?.status ?? k.status
      if (s !== statusFilter) return false
    }
    if (filter) {
      const q = filter.toLowerCase()
      if (!k.maskedKey.toLowerCase().includes(q) && !(k.label || '').toLowerCase().includes(q)) {
        return false
      }
    }
    return true
  })

  return (
    <div>
      <div className="flex items-center justify-between mb-2 gap-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setCollapsed((c) => !c)}
            className="grid place-items-center size-5 text-muted-foreground hover:text-foreground transition-colors"
            aria-label={collapsed ? 'Expand' : 'Collapse'}
          >
            {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
          </button>
          <Switch
            checked={props.anyEnabled}
            onCheckedChange={(checked) => props.onTogglePlatform(props.platform, checked)}
            disabled={false}
            aria-label={`Toggle ${props.label} on/off`}
          />
          <Key className="size-3.5 text-muted-foreground" />
          <h3 className="text-sm font-medium truncate">{props.label}</h3>
          {props.proxyBypassEnabled && props.onToggleProxyBypass && (
            <div className="inline-flex items-center gap-1.5 ml-1">
              <span className="text-[10px] text-muted-foreground">{t('keys.proxyToggleLabel')}</span>
              <Switch
                checked={!props.proxyBypassEnabled ? false : false}
                onCheckedChange={() => props.onToggleProxyBypass?.(props.platform)}
                aria-label="Toggle proxy bypass"
              />
            </div>
          )}
          {props.signupUrl && (
            <a
              href={props.signupUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
            >
              {t('keys.getApiKey')}
              <ExternalLink className="size-3" />
            </a>
          )}
        </div>
        <KeyHealthBadge counts={counts} activeFilter={statusFilter} onFilterChange={setStatusFilter} />
        <span className="text-xs text-muted-foreground tabular-nums">
          {props.keys.length === 1 ? t('keys.keyCountOne', { count: 1 }) : t('keys.keyCountOther', { count: props.keys.length })}
        </span>
      </div>

      {!collapsed && (
        <div className="rounded-2xl border divide-y bg-card overflow-hidden">
          {props.keys.length > 1 && (
            <div className="px-4 py-2 border-b bg-muted/30">
              <Input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={t('keys.filterKeys')}
                className="h-7 text-xs"
              />
            </div>
          )}
          {filtered.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-muted-foreground">
              {filter || statusFilter ? t('keys.noMatchForFilter') : t('keys.noProviderKeys')}
            </div>
          ) : (
            filtered.map((k) => (
              <KeyRow
                key={k.id}
                apiKey={k}
                health={props.healthById.get(k.id)}
                onSaveLabel={props.onSaveLabel}
                onRecheck={props.onRecheck}
                onDelete={props.onDelete}
                recheckPending={props.recheckPending}
                deletePending={props.deletePending}
                labelSavePending={props.labelSavePending}
              />
            ))
          )}
        </div>
      )}
    </div>
  )
}
