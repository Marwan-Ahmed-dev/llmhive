import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { apiFetch } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n'
import { Sparkles, KeyRound, PlayCircle, CheckCircle2, X, ArrowRight, ArrowLeft } from 'lucide-react'

// A.4 (2026-07-12) — Onboarding wizard.
//
// Shown the FIRST time a user lands on the dashboard with no
// provider keys configured. Three steps: explain what this thing
// is, point at the Keys page, send a one-click test request from
// the Playground. Dismissible: a "skip" button in the corner
// stores a "I have been onboarded" flag in localStorage so the
// wizard never shows again unless the user clears it.
//
// The wizard is intentionally NOT a full-screen modal — it's a
// card pinned under the page header, so the rest of the dashboard
// is still visible / usable behind it. New users can poke around
// while they get their bearings.

const DISMISS_KEY = 'freellmapi.onboarding.dismissed.v1'

interface StepProps {
  step: 1 | 2 | 3
  total: 3
}

function StepDots({ step, total }: StepProps) {
  return (
    <div className="flex items-center gap-1.5">
      {Array.from({ length: total }, (_, i) => i + 1).map((n) => (
        <span
          key={n}
          className={
            'h-1.5 rounded-full transition-all ' +
            (n === step ? 'w-6 bg-primary' : n < step ? 'w-1.5 bg-primary/60' : 'w-1.5 bg-muted')
          }
        />
      ))}
    </div>
  )
}

export default function OnboardingWizard() {
  const { t } = useI18n()
  const navigate = useNavigate()
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISS_KEY) === '1'
    } catch {
      return false
    }
  })
  const [step, setStep] = useState<1 | 2 | 3>(1)

  // Only show the wizard when the user has no provider keys. We
  // also re-check on focus so a freshly added key dismisses it
  // automatically.
  const { data: keys } = useQuery<{ keys?: unknown[] } | unknown[]>({
    queryKey: ['keys', 'list-for-onboarding'],
    queryFn: () => apiFetch('/api/keys'),
    refetchOnWindowFocus: true,
  })

  if (dismissed) return null

  const hasKeys = Array.isArray(keys) ? keys.length > 0 : (keys as any)?.keys?.length > 0
  if (hasKeys) return null

  const dismiss = () => {
    try {
      localStorage.setItem(DISMISS_KEY, '1')
    } catch {
      /* ignore */
    }
    setDismissed(true)
  }

  return (
    <div className="relative mb-6 overflow-hidden rounded-xl border border-primary/30 bg-gradient-to-br from-primary/5 via-background to-background p-5 shadow-sm">
      <button
        type="button"
        onClick={dismiss}
        className="absolute right-2 top-2 rounded p-1 text-muted-foreground hover:bg-muted/40 hover:text-foreground"
        aria-label="dismiss"
        title="dismiss"
      >
        <X className="size-3.5" />
      </button>

      <div className="flex flex-wrap items-center gap-3 pb-3">
        <div className="flex size-9 items-center justify-center rounded-md bg-primary/10 text-primary">
          <Sparkles className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold tracking-tight">{t('onboarding.title')}</h2>
          <p className="text-xs text-muted-foreground">{t('onboarding.subtitle')}</p>
        </div>
        <StepDots step={step} total={3} />
      </div>

      <div className="mt-3 min-h-[110px]">
        {step === 1 && (
          <div>
            <p className="text-sm">{t('onboarding.step1Body')}</p>
            <ul className="mt-2 grid grid-cols-1 gap-1.5 text-xs text-muted-foreground md:grid-cols-2">
              <li className="flex items-start gap-1.5">
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                {t('onboarding.bullet1')}
              </li>
              <li className="flex items-start gap-1.5">
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                {t('onboarding.bullet2')}
              </li>
              <li className="flex items-start gap-1.5">
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                {t('onboarding.bullet3')}
              </li>
              <li className="flex items-start gap-1.5">
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-emerald-500" />
                {t('onboarding.bullet4')}
              </li>
            </ul>
          </div>
        )}

        {step === 2 && (
          <div>
            <p className="text-sm">{t('onboarding.step2Body')}</p>
            <div className="mt-2 flex items-start gap-2 rounded-md border border-border/60 bg-muted/30 p-2 text-xs">
              <KeyRound className="mt-0.5 size-3.5 text-amber-500" />
              <p className="text-muted-foreground">{t('onboarding.step2Hint')}</p>
            </div>
          </div>
        )}

        {step === 3 && (
          <div>
            <p className="text-sm">{t('onboarding.step3Body')}</p>
            <div className="mt-2 flex items-start gap-2 rounded-md border border-border/60 bg-muted/30 p-2 text-xs">
              <PlayCircle className="mt-0.5 size-3.5 text-emerald-500" />
              <p className="text-muted-foreground">{t('onboarding.step3Hint')}</p>
            </div>
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          {step > 1 && (
            <Button size="sm" variant="ghost" onClick={() => setStep((s) => (s - 1) as 1 | 2 | 3)}>
              <ArrowLeft className="mr-1 size-3" />
              {t('onboarding.back')}
            </Button>
          )}
        </div>
        <div className="flex items-center gap-1">
          {step < 3 ? (
            <>
              <Button size="sm" variant="ghost" onClick={dismiss}>
                {t('onboarding.skip')}
              </Button>
              {step === 1 ? (
                <Button size="sm" onClick={() => setStep(2)}>
                  {t('onboarding.next')}
                  <ArrowRight className="ml-1 size-3" />
                </Button>
              ) : (
                <Button size="sm" onClick={() => setStep(3)}>
                  {t('onboarding.next')}
                  <ArrowRight className="ml-1 size-3" />
                </Button>
              )}
            </>
          ) : (
            <>
              <Button size="sm" variant="outline" onClick={dismiss}>
                {t('onboarding.dismiss')}
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  dismiss()
                  navigate('/playground')
                }}
              >
                <PlayCircle className="mr-1 size-3" />
                {t('onboarding.openPlayground')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  dismiss()
                  navigate('/keys')
                }}
              >
                <KeyRound className="mr-1 size-3" />
                {t('onboarding.openKeys')}
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
