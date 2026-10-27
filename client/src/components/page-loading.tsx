import { Loader2 } from 'lucide-react'
import { useI18n } from '@/i18n'

/**
 * R6 (2026-07-28) — PageLoading.
 *
 * The route-level loading state. React Router has no file-based routing
 * here, so instead of a `loading.tsx` per directory we render one shared
 * skeleton inside a `Suspense` boundary (see `RouteBoundary`).
 *
 * Accessibility: the region is `role="status"` with `aria-live="polite"`
 * so a screen reader announces the wait without interrupting whatever
 * the user is doing. The label is visually hidden but present in the
 * DOM — a spinner alone tells a screen-reader user nothing.
 */
export function PageLoading({ label }: { label?: string }) {
  const { t } = useI18n()
  const text = label ?? t('errors.loading')

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-[40vh] flex-col items-center justify-center gap-3 text-muted-foreground"
    >
      <Loader2 className="size-6 animate-spin" aria-hidden />
      <span className="sr-only">{text}</span>
    </div>
  )
}
