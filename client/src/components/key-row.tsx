import { useState } from 'react'
import type { ApiKey, KeyStatus } from '@freellmapi/shared/types'
import { Pencil, RotateCw, X, AlertCircle, Eye, EyeOff } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { KEY_STATUS_DOT } from './key-health-badge'
import { formatSqliteUtcToLocalTime } from '@/lib/utils'
import { cn } from '@/lib/utils'

// Phase A.2 (2026-07-12) — KeyRow.
//
// Renders one api_keys row. Holds the per-row state for:
//   - inline label editing (Enter saves, Esc cancels, blur saves)
//   - inline re-check (the rotate icon, fires checkKey.mutate)
//   - inline delete (two-click confirm, with 3s auto-cancel)
//   - click the status dot to expand the last error / last-checked detail
//   - click the masked key to reveal/hide the prefix (does NOT reveal the
//     full key — only the prefix length, which the server already exposes)

interface Props {
  apiKey: ApiKey
  health?: { status: KeyStatus; lastCheckedAt: string | null; lastError?: string | null }
  onSaveLabel: (id: number, label: string) => void
  onRecheck: (id: number) => void
  onDelete: (id: number) => void
  recheckPending: boolean
  deletePending: boolean
  labelSavePending: boolean
}

export function KeyRow({ apiKey, health, onSaveLabel, onRecheck, onDelete, recheckPending, deletePending, labelSavePending }: Props) {
  const [isEditing, setIsEditing] = useState(false)
  const [labelDraft, setLabelDraft] = useState(apiKey.label || '')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [showError, setShowError] = useState(false)
  const [revealKey, setRevealKey] = useState(false)

  const status = health?.status ?? apiKey.status
  const lastChecked = health?.lastCheckedAt
  const lastError = health?.lastError

  const startEditing = () => {
    setLabelDraft(apiKey.label || '')
    setIsEditing(true)
  }
  const cancelEditing = () => {
    setLabelDraft(apiKey.label || '')
    setIsEditing(false)
  }
  const saveEditing = () => {
    onSaveLabel(apiKey.id, labelDraft)
    setIsEditing(false)
  }
  const handleDelete = () => {
    if (confirmDelete) {
      onDelete(apiKey.id)
      setConfirmDelete(false)
    } else {
      setConfirmDelete(true)
      setTimeout(() => setConfirmDelete((c) => c === true ? false : c), 3000)
    }
  }

  const masked = apiKey.maskedKey
  // The masked key is `sk-…a3b` or similar. We don't have the underlying
  // token to "show" — the server has already trimmed it. The reveal toggle
  // is therefore more of an "emphasize" affordance (full mask emphasis vs.
  // dim). If we ever want a real reveal, the server would need to send the
  // raw key back, which it deliberately doesn't.
  return (
    <div className="flex flex-col gap-1.5 px-4 py-2.5 hover:bg-muted/40 transition-colors group">
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => setShowError((s) => !s)}
          className="flex-shrink-0 grid place-items-center size-3"
          aria-label={lastError ? `Toggle error details (${status})` : `Status: ${status}`}
          title={lastError ? `Last error: ${lastError}` : `Status: ${status}`}
        >
          <span className={cn('size-1.5 rounded-full', KEY_STATUS_DOT[status] ?? KEY_STATUS_DOT.unknown)} />
        </button>

        <code
          className={cn(
            'text-xs font-mono flex-shrink-0 max-w-[200px] truncate transition-colors',
            revealKey ? 'text-foreground' : 'text-muted-foreground',
          )}
          title={masked}
        >
          {masked}
        </code>
        <button
          type="button"
          onClick={() => setRevealKey((r) => !r)}
          className="text-muted-foreground hover:text-foreground transition-colors"
          aria-label={revealKey ? 'Dim key' : 'Emphasize key'}
        >
          {revealKey ? <Eye className="size-3" /> : <EyeOff className="size-3" />}
        </button>

        {isEditing ? (
          <Input
            value={labelDraft}
            onChange={(e) => setLabelDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveEditing()
              if (e.key === 'Escape') cancelEditing()
            }}
            onBlur={saveEditing}
            disabled={labelSavePending}
            className="h-6 w-[160px] text-xs"
            autoFocus
          />
        ) : (
          <span className="text-xs text-muted-foreground truncate max-w-[200px]" title={apiKey.label}>
            {apiKey.label || <span className="italic opacity-60">no label</span>}
          </span>
        )}

        <span className="text-xs text-muted-foreground capitalize">
          {status === 'rate_limited' ? 'rate-limited' : status}
        </span>

        <div className="flex-1" />

        {lastChecked && (
          <span className="text-[11px] text-muted-foreground tabular-nums" title={`Last checked ${lastChecked}`}>
            {formatSqliteUtcToLocalTime(lastChecked, { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}

        {!isEditing && (
          <Button variant="ghost" size="xs" onClick={startEditing} aria-label="Edit label">
            <Pencil className="size-3" />
          </Button>
        )}
        <Button variant="ghost" size="xs" onClick={() => onRecheck(apiKey.id)} disabled={recheckPending} aria-label="Re-check">
          <RotateCw className={cn('size-3', recheckPending && 'animate-spin')} />
        </Button>
        <Button
          variant="ghost"
          size="xs"
          className={cn(confirmDelete ? 'text-destructive' : 'text-muted-foreground hover:text-destructive')}
          onClick={handleDelete}
          disabled={deletePending}
          aria-label={confirmDelete ? 'Confirm delete' : 'Delete'}
        >
          {confirmDelete ? 'Confirm' : <X className="size-3" />}
        </Button>
      </div>

      {showError && lastError && (
        <div className="ml-6 flex items-start gap-1.5 text-[11px] text-rose-700 dark:text-rose-300 bg-rose-500/5 border border-rose-500/20 rounded px-2 py-1.5">
          <AlertCircle className="size-3 mt-0.5 flex-shrink-0" />
          <span className="font-mono break-all">{lastError}</span>
        </div>
      )}
    </div>
  )
}
