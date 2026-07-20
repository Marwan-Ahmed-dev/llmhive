import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n'
import { useToast } from '@/components/toast'
import { KeyRound, ShieldCheck, AlertTriangle, CheckCircle2 } from 'lucide-react'

// Phase 12 SaaS gate (2026-07-20) -- License page.
//
// Operator pastes a license key (`llmhive_<tier>_<payload>_<hmac>`)
// and the server flips their org's tier. The page also surfaces:
//   - Current tier + features + limits
//   - Active license metadata (label, activated, expires)
//   - A "request a key" call-out pointing at the operator portal
//
// The actual key issuance lives in a separate operator-run script
// (issueLicenseKey in services/license.ts); the dashboard never
// mints keys -- that would defeat the audit log.

interface LicenseStatus {
  tier: 'free' | 'starter' | 'pro' | 'enterprise'
  isDevSecret: boolean
  license: { tier: string; label: string; activatedAt: string; expiresAt: string | null } | null
  features: { imageGeneration: boolean; rag: boolean; eval: boolean; prioritySupport: boolean }
  limits: { maxApiKeys: number; maxRagDocuments: number; maxEvalCasesPerRun: number }
}

const TIER_ORDER: LicenseStatus['tier'][] = ['free', 'starter', 'pro', 'enterprise']
const TIER_PRICE: Record<LicenseStatus['tier'], string> = {
  free: '$0',
  starter: '$9',
  pro: '$29',
  enterprise: 'Talk to us',
}

export default function LicensePage() {
  const { t } = useI18n()
  const toast = useToast()
  const qc = useQueryClient()
  const [key, setKey] = useState('')

  const { data, isLoading } = useQuery<LicenseStatus>({
    queryKey: ['license', 'status'],
    queryFn: () => apiFetch('/v1/license/status'),
  })

  const activate = useMutation({
    mutationFn: (k: string) => apiFetch<{ tier: string; label: string; daysUntilExpiry: number }>('/v1/license/activate', {
      method: 'POST',
      body: JSON.stringify({ key: k }),
    }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['license', 'status'] })
      toast.success(t('license.activated', { tier: r.tier, label: r.label }))
      setKey('')
    },
    onError: (e: any) => toast.error(e?.message ?? t('common.error')),
  })

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('license.title')}
        description={t('license.description')}
      />

      {isLoading && (
        <div className="rounded-md border border-border/60 bg-muted/20 px-4 py-8 text-center text-sm text-muted-foreground">
          {t('common.loading')}
        </div>
      )}

      {data && (
        <>
          {/* Current tier card */}
          <div className="rounded-md border border-border/60 bg-muted/20 p-4">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex size-10 items-center justify-center rounded-md bg-primary/10 text-primary">
                <ShieldCheck className="size-5" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="text-base font-semibold capitalize">{data.tier}</h2>
                  <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                    {TIER_PRICE[data.tier]}{data.tier !== 'enterprise' && data.tier !== 'free' ? '/mo' : ''}
                  </span>
                </div>
                {data.license ? (
                  <p className="text-xs text-muted-foreground">
                    {t('license.activatedOn', {
                      label: data.license.label,
                      date: new Date(data.license.activatedAt).toISOString().slice(0, 10),
                    })}
                    {data.license.expiresAt ? ` · ${t('license.expiresOn', { date: new Date(data.license.expiresAt).toISOString().slice(0, 10) })}` : ` · ${t('license.neverExpires')}`}
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">{t('license.noLicense')}</p>
                )}
              </div>
              {data.isDevSecret && (
                <span className="rounded bg-amber-500/10 px-2 py-1 text-[10px] font-mono uppercase tracking-wider text-amber-700 dark:text-amber-400">
                  {t('license.devSecret')}
                </span>
              )}
            </div>
          </div>

          {/* Activate form */}
          <div className="rounded-md border border-border/60 p-4">
            <h3 className="mb-3 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
              {t('license.activateTitle')}
            </h3>
            <div className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                value={key}
                onChange={(e) => setKey(e.target.value)}
                placeholder={t('license.keyPlaceholder')}
                className="flex-1 rounded-md border border-border/60 bg-background px-3 py-2 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-ring/50"
              />
              <Button
                onClick={() => key.trim() && activate.mutate(key.trim())}
                disabled={!key.trim() || activate.isPending}
                size="default"
              >
                <KeyRound className="mr-1.5 size-3.5" />
                {activate.isPending ? t('license.activating') : t('license.activate')}
              </Button>
            </div>
            {activate.error && (
              <p className="mt-2 text-xs text-rose-600">
                {(activate.error as any)?.message ?? t('common.error')}
              </p>
            )}
            <p className="mt-3 text-xs text-muted-foreground">{t('license.howToGet')}</p>
          </div>

          {/* Tier comparison */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {TIER_ORDER.map((tier) => {
              const isCurrent = data.tier === tier
              return (
                <div
                  key={tier}
                  className={
                    'rounded-md border p-3 ' +
                    (isCurrent
                      ? 'border-primary/40 bg-primary/5'
                      : 'border-border/60 bg-muted/10')
                  }
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-semibold capitalize">{tier}</span>
                    {isCurrent && <CheckCircle2 className="size-4 text-primary" />}
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold">
                    {TIER_PRICE[tier]}{tier !== 'free' && tier !== 'enterprise' ? '/mo' : ''}
                  </div>
                  <ul className="mt-2 space-y-1 text-[11px] text-muted-foreground">
                    <li>• {data.limits.maxApiKeys} API keys</li>
                    <li>• {data.limits.maxRagDocuments} RAG docs</li>
                    <li>• {data.limits.maxEvalCasesPerRun} eval/run</li>
                    <li>• {tier !== 'free' ? t('license.featureAll') : t('license.featureImageOnly')}</li>
                  </ul>
                </div>
              )
            })}
          </div>

          {data.tier === 'free' && (
            <div className="rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-xs text-amber-700 dark:text-amber-300">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <div>
                  <strong>{t('license.headsUp')}</strong> {t('license.freeNote')}
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}
