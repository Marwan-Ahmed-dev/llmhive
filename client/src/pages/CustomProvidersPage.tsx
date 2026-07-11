// Phase 4.2 — Custom providers page.
//
// Renders the new Phase 2.1-2.3 endpoints (`/api/custom-providers`).
// Operator can create a named custom provider with per-provider rate
// limits, list existing providers, patch rate limits, and archive
// (soft delete) them.

import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2, Pencil, X, Server, Gauge } from 'lucide-react'
import { apiFetch, getToken } from '@/lib/api'
import { useToast } from '@/components/toast'

interface CustomProvider {
  id: number
  slug: string
  displayName: string
  baseUrl: string
  maxParallel: number | null
  rpmLimit: number | null
  rpdLimit: number | null
  tpmLimit: number | null
  tpdLimit: number | null
  archived: boolean
  createdAt: string
}

export default function CustomProvidersPage() {
  const queryClient = useQueryClient()
  const toast = useToast()
  const token = getToken()
  const [editingId, setEditingId] = useState<number | null>(null)

  const listQ = useQuery({
    queryKey: ['custom-providers'],
    queryFn: () => apiFetch<{ providers: CustomProvider[] }>('/api/custom-providers'),
    enabled: !!token,
  })

  const createM = useMutation({
    mutationFn: (body: {
      slug: string; displayName: string; baseUrl: string
      maxParallel?: number | null; rpmLimit?: number | null
      rpdLimit?: number | null; tpmLimit?: number | null; tpdLimit?: number | null
    }) => apiFetch<{ provider: CustomProvider }>('/api/custom-providers', {
      method: 'POST', body: JSON.stringify(body),
    }),
    onSuccess: () => {
      toast.success('Custom provider created')
      queryClient.invalidateQueries({ queryKey: ['custom-providers'] })
    },
    onError: (e) => toast.error('Failed to create', (e as Error).message),
  })

  const patchM = useMutation({
    mutationFn: ({ id, body }: { id: number; body: Partial<CustomProvider> }) =>
      apiFetch<{ provider: CustomProvider }>(`/api/custom-providers/${id}`, {
        method: 'PATCH', body: JSON.stringify(body),
      }),
    onSuccess: () => {
      toast.success('Provider updated')
      queryClient.invalidateQueries({ queryKey: ['custom-providers'] })
      setEditingId(null)
    },
    onError: (e) => toast.error('Failed to update', (e as Error).message),
  })

  const archiveM = useMutation({
    mutationFn: (id: number) =>
      apiFetch(`/api/custom-providers/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Provider archived')
      queryClient.invalidateQueries({ queryKey: ['custom-providers'] })
    },
    onError: (e) => toast.error('Failed to archive', (e as Error).message),
  })

  if (!token) {
    return <div className="text-muted-foreground">Sign in to view custom providers.</div>
  }

  const providers = listQ.data?.providers ?? []

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Custom providers</h1>
          <p className="text-sm text-muted-foreground">
            Named OpenAI-compatible endpoints with per-provider rate limits.
          </p>
        </div>
      </header>

      <CreateForm onCreate={(body) => createM.mutate(body)} isSubmitting={createM.isPending} />

      {listQ.isLoading ? (
        <div className="text-muted-foreground text-sm">Loading…</div>
      ) : listQ.error ? (
        <div className="text-red-500 text-sm">{(listQ.error as Error).message}</div>
      ) : providers.length === 0 ? (
        <div className="text-sm text-muted-foreground">No custom providers yet. Add one above.</div>
      ) : (
        <ul className="space-y-2">
          {providers.map((p) => (
            <li key={p.id} className="p-4 rounded-md border border-border bg-card">
              {editingId === p.id ? (
                <EditForm
                  provider={p}
                  onSave={(body) => patchM.mutate({ id: p.id, body })}
                  onCancel={() => setEditingId(null)}
                  isSubmitting={patchM.isPending}
                />
              ) : (
                <div className="flex items-start gap-4">
                  <Server className="h-5 w-5 text-muted-foreground mt-0.5 shrink-0" />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium">{p.displayName}</span>
                      <code className="font-mono text-xs text-muted-foreground">{p.slug}</code>
                    </div>
                    <div className="text-xs text-muted-foreground font-mono mt-0.5 break-all">{p.baseUrl}</div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {p.maxParallel ? <LimitChip label="max parallel" value={p.maxParallel} /> : null}
                      {p.rpmLimit ? <LimitChip label="rpm" value={p.rpmLimit} /> : null}
                      {p.rpdLimit ? <LimitChip label="rpd" value={p.rpdLimit} /> : null}
                      {p.tpmLimit ? <LimitChip label="tpm" value={p.tpmLimit} /> : null}
                      {p.tpdLimit ? <LimitChip label="tpd" value={p.tpdLimit} /> : null}
                      {!p.maxParallel && !p.rpmLimit && !p.rpdLimit && !p.tpmLimit && !p.tpdLimit ? (
                        <span className="text-xs text-muted-foreground italic">no rate limits set</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setEditingId(p.id)}
                      className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted"
                      aria-label={`Edit ${p.displayName}`}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (confirm(`Archive ${p.displayName}?`)) archiveM.mutate(p.id)
                      }}
                      className="p-1.5 rounded-md text-muted-foreground hover:text-red-500 hover:bg-muted"
                      aria-label={`Archive ${p.displayName}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function CreateForm({ onCreate, isSubmitting }: {
  onCreate: (body: any) => void
  isSubmitting: boolean
}) {
  const [open, setOpen] = useState(false)
  const [slug, setSlug] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [maxParallel, setMaxParallel] = useState('')

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 px-3 h-9 rounded-md border border-dashed border-border text-sm text-muted-foreground hover:text-foreground hover:border-foreground"
        data-testid="add-custom-provider"
      >
        <Plus className="h-3.5 w-3.5" /> Add custom provider
      </button>
    )
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!slug || !displayName || !baseUrl) return
        onCreate({
          slug, displayName, baseUrl,
          maxParallel: maxParallel ? Number(maxParallel) : null,
        })
        setSlug(''); setDisplayName(''); setBaseUrl(''); setMaxParallel('')
        setOpen(false)
      }}
      className="p-4 rounded-md border border-border bg-muted/30 space-y-3"
      data-testid="custom-provider-form"
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Slug" required>
          <input
            value={slug}
            onChange={(e) => setSlug(e.target.value)}
            placeholder="my-vllm"
            pattern="^[a-z0-9][a-z0-9_-]*$"
            required
            className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm font-mono"
            data-testid="custom-slug"
          />
        </Field>
        <Field label="Display name" required>
          <input
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="My vLLM Box"
            required
            className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm"
          />
        </Field>
        <Field label="Base URL" required wide>
          <input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://localhost:8000"
            type="url"
            required
            className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm font-mono"
            data-testid="custom-baseurl"
          />
        </Field>
        <Field label="Max parallel (optional)">
          <input
            value={maxParallel}
            onChange={(e) => setMaxParallel(e.target.value)}
            placeholder="e.g. 4"
            type="number"
            min="1"
            className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm"
          />
        </Field>
      </div>
      <div className="flex items-center gap-2">
        <button
          type="submit"
          disabled={isSubmitting}
          className="h-9 inline-flex items-center gap-1.5 rounded-md bg-foreground text-background px-3 text-sm font-medium disabled:opacity-50"
        >
          {isSubmitting ? 'Creating…' : 'Create'}
        </button>
        <button
          type="button"
          onClick={() => setOpen(false)}
          className="h-9 inline-flex items-center gap-1.5 rounded-md border border-border px-3 text-sm"
        >
          <X className="h-3.5 w-3.5" /> Cancel
        </button>
      </div>
    </form>
  )
}

function EditForm({ provider, onSave, onCancel, isSubmitting }: {
  provider: CustomProvider
  onSave: (body: any) => void
  onCancel: () => void
  isSubmitting: boolean
}) {
  const [displayName, setDisplayName] = useState(provider.displayName)
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl)
  const [rpm, setRpm] = useState(provider.rpmLimit?.toString() ?? '')
  const [rpd, setRpd] = useState(provider.rpdLimit?.toString() ?? '')
  const [tpm, setTpm] = useState(provider.tpmLimit?.toString() ?? '')
  const [tpd, setTpd] = useState(provider.tpdLimit?.toString() ?? '')
  const [maxPar, setMaxPar] = useState(provider.maxParallel?.toString() ?? '')

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onSave({
          displayName,
          baseUrl,
          rpmLimit: rpm ? Number(rpm) : null,
          rpdLimit: rpd ? Number(rpd) : null,
          tpmLimit: tpm ? Number(tpm) : null,
          tpdLimit: tpd ? Number(tpd) : null,
          maxParallel: maxPar ? Number(maxPar) : null,
        })
      }}
      className="space-y-3"
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Display name" required>
          <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} required className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm" />
        </Field>
        <Field label="Base URL" required>
          <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} required type="url" className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm font-mono" />
        </Field>
        <Field label="RPM">
          <input value={rpm} onChange={(e) => setRpm(e.target.value)} type="number" min="1" className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm" />
        </Field>
        <Field label="RPD">
          <input value={rpd} onChange={(e) => setRpd(e.target.value)} type="number" min="1" className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm" />
        </Field>
        <Field label="TPM">
          <input value={tpm} onChange={(e) => setTpm(e.target.value)} type="number" min="1" className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm" />
        </Field>
        <Field label="TPD">
          <input value={tpd} onChange={(e) => setTpd(e.target.value)} type="number" min="1" className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm" />
        </Field>
        <Field label="Max parallel">
          <input value={maxPar} onChange={(e) => setMaxPar(e.target.value)} type="number" min="1" className="w-full h-9 rounded-md border border-border bg-background px-3 text-sm" />
        </Field>
      </div>
      <div className="flex items-center gap-2">
        <button type="submit" disabled={isSubmitting} className="h-9 inline-flex items-center gap-1.5 rounded-md bg-foreground text-background px-3 text-sm font-medium disabled:opacity-50">
          {isSubmitting ? 'Saving…' : 'Save'}
        </button>
        <button type="button" onClick={onCancel} className="h-9 inline-flex items-center gap-1.5 rounded-md border border-border px-3 text-sm">
          Cancel
        </button>
      </div>
    </form>
  )
}

function Field({ label, required, wide, children }: { label: string; required?: boolean; wide?: boolean; children: React.ReactNode }) {
  return (
    <div className={wide ? 'sm:col-span-2' : ''}>
      <label className="block text-xs text-muted-foreground mb-1">
        {label}{required ? <span className="text-red-500 ml-0.5">*</span> : null}
      </label>
      {children}
    </div>
  )
}

function LimitChip({ label, value }: { label: string; value: number | string }) {
  return (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-mono bg-muted text-muted-foreground">
      <Gauge className="h-2.5 w-2.5" />
      {label} <span className="text-foreground">{value}</span>
    </span>
  )
}
