import { AlertTriangle, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n'

/**
 * R6 (2026-07-28) — PageError.
 *
 * The route-level error state. Shown by `ErrorBoundary` (render-time
 * crashes) and by React Query's `QueryErrorBoundary` (failed requests).
 *
 * Two things matter here for a self-hosted proxy that operators reach
 * over the internet:
 *
 *   1. The error must never be the only thing on screen. A blank page
 *      looks like a dead server; an error card with a retry button does
 *      not.
 *   2. The underlying message is surfaced verbatim, because the most
 *      common real failure is "the API returned 502" and the operator
 *      needs that to tell a rate-limit apart from a bad key.
 */
interface Props {
  /** The error to surface. Optional so the component can be reused for
   *  non-Error failures. */
  error?: unknown
  /** Called when the operator clicks "Try again". Omit to hide the
   *  button (e.g. when there is nothing to retry). */
  onRetry?: () => void
  /** Overrides for the default copy. */
  title?: string
  body?: string
}

function messageOf(error: unknown): string | null {
  if (!error) return null
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && 'message' in error) {
    const m = (error as { message?: unknown }).message
    if (typeof m === 'string') return m
  }
  return null
}

export function PageError({ error, onRetry, title, body }: Props) {
  const { t } = useI18n()
  const message = messageOf(error)

  return (
    <div
      role="alert"
      className="mx-auto flex min-h-[40vh] max-w-lg flex-col items-center justify-center gap-3 text-center"
    >
      <div className="grid size-11 place-items-center rounded-2xl bg-destructive/10 text-destructive">
        <AlertTriangle className="size-5" aria-hidden />
      </div>
      <h2 className="text-base font-semibold">{title ?? t('errors.title')}</h2>
      <p className="text-sm text-muted-foreground">{body ?? t('errors.body')}</p>
      {message ? (
        <pre className="max-w-full overflow-x-auto rounded-lg bg-muted px-3 py-2 text-left text-xs text-muted-foreground">
          {message}
        </pre>
      ) : null}
      {onRetry ? (
        <Button onClick={onRetry} className="mt-1">
          <RefreshCw className="mr-2 size-4" aria-hidden />
          {t('errors.retry')}
        </Button>
      ) : null}
    </div>
  )
}
