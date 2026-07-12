import { useNavigate } from 'react-router-dom'
import { Sparkles, Key } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n'

// Phase A.2 (2026-07-12) — EmptyState.
//
// Shown when there are zero configured provider keys. Replaces the previous
// dashed-border "No provider keys yet" placeholder. Three CTAs:
//   - Open Command-K (the keyboard shortcut hint) to discover
//   - Try the Playground (skip the key setup, see what auto-routing does
//     against the free tier with no operator-supplied keys)
//   - Add a key (the primary action)
//
// This replaces the dead-end empty state. Past behavior was a small line
// of muted text — easy to miss, no call to action.

interface Props {
  hasAnyPlatformConfigured: boolean
}

export function EmptyState({ hasAnyPlatformConfigured }: Props) {
  const { t } = useI18n()
  const navigate = useNavigate()

  return (
    <div className="rounded-3xl border border-dashed bg-gradient-to-br from-card to-muted/30 p-8 text-center">
      <div className="mx-auto size-12 rounded-2xl bg-primary/10 grid place-items-center text-primary">
        <Sparkles className="size-6" />
      </div>
      <h3 className="mt-4 text-base font-semibold">{t('keys.emptyTitle')}</h3>
      <p className="mt-1 max-w-md mx-auto text-sm text-muted-foreground">
        {t('keys.emptyBody')}
      </p>
      <div className="mt-5 flex items-center justify-center gap-2 flex-wrap">
        <Button
          onClick={() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
          }}
        >
          <Sparkles className="mr-2 size-4" />
          {t('keys.emptyCmdK')}
        </Button>
        {!hasAnyPlatformConfigured && (
          <Button variant="outline" onClick={() => navigate('/playground')}>
            <Key className="mr-2 size-4" />
            {t('keys.emptyTryPlayground')}
          </Button>
        )}
      </div>
      <p className="mt-4 text-[11px] text-muted-foreground">
        {t('keys.emptyHint')}
      </p>
    </div>
  )
}
