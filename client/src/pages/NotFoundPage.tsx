import { Link } from 'react-router-dom'
import { useI18n } from '@/i18n'
import { buttonVariants } from '@/components/ui/button'
import { ArrowLeft, Search } from 'lucide-react'

// R5 (2026-07-12): a friendly 404 page for unmatched routes. Replaces the
// previous silent `<Navigate to="/" replace />` redirects on old paths. Lives
// at `path="*"` in App.tsx, after all the real routes.

export default function NotFoundPage() {
  const { t } = useI18n()
  return (
    <div className="min-h-[60vh] flex flex-col items-center justify-center text-center px-4">
      <p className="font-mono text-xs uppercase tracking-[0.2em] text-muted-foreground">
        404
      </p>
      <h1 className="mt-3 text-2xl font-semibold tracking-tight">
        {t('notFound.title')}
      </h1>
      <p className="mt-2 max-w-md text-sm text-muted-foreground">
        {t('notFound.body')}
      </p>
      <div className="mt-6 flex items-center gap-2">
        <Link to="/" className={buttonVariants()}>
          <ArrowLeft className="mr-2 size-4" />
          {t('notFound.backHome')}
        </Link>
        <button
          type="button"
          className={buttonVariants({ variant: 'outline' })}
          onClick={() => {
            // The CommandPalette listens for Cmd/Ctrl+K — dispatch a synthetic
            // event so users can immediately search.
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
          }}
        >
          <Search className="mr-2 size-4" />
          {t('notFound.search')}
        </button>
      </div>
    </div>
  )
}
