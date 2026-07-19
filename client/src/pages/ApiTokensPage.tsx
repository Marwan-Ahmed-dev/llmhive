import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { PageHeader } from '@/components/page-header'
import { useI18n } from '@/i18n'
import { KeyRound, Plus, Trash2, Copy, AlertTriangle, CheckCircle2, X } from 'lucide-react'

// A.4 (2026-07-12) — API Tokens page.
//
// These are org-scoped, non-unified API tokens (the kind you'd use
// to authenticate from a CI job or a service account). The unified
// "Bearer" key on the dashboard is the main one your apps use; these
// are for restricted scopes + expiry.
//
// Server: GET/POST/DELETE /api/api-tokens. Plain token is returned
// ONCE on create — the page surfaces that in a "copy now or lose it"
// banner, then discards it.

interface ApiToken {
  id: number
  userId: number
  orgId: number
  label: string
  scope: string
  createdAt: string
  expiresAt: string | null
}

const SCOPES = [
  { value: 'chat', label: 'chat — completions only' },
  { value: 'embeddings', label: 'embeddings — embed only' },
  { value: 'analytics', label: 'analytics — read only' },
  { value: 'admin', label: 'admin — full access' },
]

const EXPIRY_OPTIONS: { value: string; label: string; days?: number }[] = [
  { value: 'never', label: 'never' },
  { value: '30', label: '30 days', days: 30 },
  { value: '90', label: '90 days', days: 90 },
  { value: '365', label: '1 year', days: 365 },
]

export default function ApiTokensPage() {
  const { t } = useI18n()
  const qc = useQueryClient()
  const [label, setLabel] = useState('')
  const [scope, setScope] = useState<string>('chat')
  const [expiry, setExpiry] = useState<string>('never')
  const [revealedToken, setRevealedToken] = useState<{ token: string; label: string } | null>(null)
  const [copied, setCopied] = useState(false)

  const { data, isLoading } = useQuery<{ tokens: ApiToken[] }>({
    queryKey: ['api-tokens'],
    queryFn: () => apiFetch('/api/api-tokens'),
  })

  const create = useMutation({
    mutationFn: async () => {
      const expiryOpt = EXPIRY_OPTIONS.find((o) => o.value === expiry)
      const res = await apiFetch<{ token: string; apiToken: ApiToken }>('/api/api-tokens', {
        method: 'POST',
        body: JSON.stringify({
          label: label.trim() || 'token',
          scope,
          ...(expiryOpt?.days ? { expiresInDays: expiryOpt.days } : {}),
        }),
      })
      return res
    },
    onSuccess: (r) => {
      setRevealedToken({ token: r.token, label: r.apiToken.label })
      setLabel('')
      qc.invalidateQueries({ queryKey: ['api-tokens'] })
    },
  })

  const revoke = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/api-tokens/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['api-tokens'] }),
  })

  const handleCopy = async () => {
    if (!revealedToken) return
    try {
      await navigator.clipboard.writeText(revealedToken.token)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      /* ignore — user can still select the text */
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t('apiTokens.title')}
        description={t('apiTokens.description')}
      />

      {/* New-token banner — only shown right after a successful create. */}
      {revealedToken && (
        <div className="rounded-md border border-emerald-500/40 bg-emerald-500/5 p-4 text-sm">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              <CheckCircle2 className="mt-0.5 size-4 text-emerald-600" />
              <div className="min-w-0 flex-1">
                <p className="font-medium text-emerald-700 dark:text-emerald-400">
                  {t('apiTokens.created', { label: revealedToken.label })}
                </p>
                <p className="mt-1 text-xs text-emerald-700/80 dark:text-emerald-300/80">
                  {t('apiTokens.copyWarning')}
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <code className="flex-1 break-all rounded border border-emerald-500/30 bg-background px-2 py-1 font-mono text-xs">
                    {revealedToken.token}
                  </code>
                  <Button size="sm" variant="outline" onClick={handleCopy}>
                    <Copy className="mr-1.5 size-3.5" />
                    {copied ? t('common.copied') : t('common.copy')}
                  </Button>
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setRevealedToken(null)}
              className="text-emerald-700 hover:text-emerald-900"
              aria-label="dismiss"
            >
              <X className="size-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Create form */}
      <div className="rounded-md border border-border/60 bg-muted/20 p-4">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
          {t('apiTokens.createTitle')}
        </h2>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-[1fr_180px_180px_auto]">
          <div className="space-y-1">
            <Label htmlFor="t-label" className="text-xs">{t('apiTokens.label')}</Label>
            <Input
              id="t-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder={t('apiTokens.labelPlaceholder')}
              className="h-8 text-sm"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">{t('apiTokens.scope')}</Label>
            <Select value={scope} onValueChange={(v) => v && setScope(v)}>
              <SelectTrigger className="h-8 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {SCOPES.map((s) => (
                  <SelectItem key={s.value} value={s.value}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">{t('apiTokens.expiry')}</Label>
            <Select value={expiry} onValueChange={(v) => v && setExpiry(v)}>
              <SelectTrigger className="h-8 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EXPIRY_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-end">
            <Button
              onClick={() => create.mutate()}
              disabled={create.isPending}
              size="sm"
              className="h-8 w-full md:w-auto"
            >
              <Plus className="mr-1.5 size-3.5" />
              {create.isPending ? t('apiTokens.creating') : t('apiTokens.create')}
            </Button>
          </div>
        </div>
        {create.error && (
          <p className="mt-2 text-xs text-rose-600">
            {(create.error as Error).message ?? t('common.error')}
          </p>
        )}
      </div>

      {/* List */}
      <div className="overflow-hidden rounded-md border border-border/60">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border/60 bg-muted/30 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
              <th className="px-3 py-2 font-medium">{t('apiTokens.colLabel')}</th>
              <th className="px-3 py-2 font-medium">{t('apiTokens.colScope')}</th>
              <th className="px-3 py-2 font-medium">{t('apiTokens.colCreated')}</th>
              <th className="px-3 py-2 font-medium">{t('apiTokens.colExpires')}</th>
              <th className="px-3 py-2 text-right font-medium">{t('apiTokens.colActions')}</th>
            </tr>
          </thead>
          <tbody>
            {isLoading && (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-xs text-muted-foreground">
                  {t('common.loading')}
                </td>
              </tr>
            )}
            {!isLoading && (data?.tokens.length ?? 0) === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-8 text-center">
                  <KeyRound className="mx-auto mb-2 size-6 text-muted-foreground/40" />
                  <p className="text-sm font-medium">{t('apiTokens.empty')}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{t('apiTokens.emptyHint')}</p>
                </td>
              </tr>
            )}
            {data?.tokens.map((tk) => {
              const exp = tk.expiresAt ? new Date(tk.expiresAt) : null
              const expired = exp && exp < new Date()
              return (
                <tr key={tk.id} className="border-b border-border/40 last:border-b-0">
                  <td className="px-3 py-2 font-medium">{tk.label}</td>
                  <td className="px-3 py-2">
                    <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider">
                      {tk.scope}
                    </span>
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-muted-foreground">
                    {new Date(tk.createdAt).toISOString().slice(0, 10)}
                  </td>
                  <td className={'px-3 py-2 font-mono text-[11px] ' + (expired ? 'text-rose-600' : 'text-muted-foreground')}>
                    {exp ? exp.toISOString().slice(0, 10) : t('common.never')}
                    {expired && <AlertTriangle className="ml-1 inline size-3" />}
                  </td>
                  <td className="px-3 py-2 text-right">
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => {
                        if (confirm(t('apiTokens.revokeConfirm'))) revoke.mutate(tk.id)
                      }}
                      title={t('apiTokens.revoke')}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}
