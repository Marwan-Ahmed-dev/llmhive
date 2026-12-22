import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Zap, Trash2, Plus } from 'lucide-react'
import { apiFetch } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useI18n } from '@/i18n'

type KeySelectionStrategy = 'auto' | 'weighted' | 'least-remaining' | 'round-robin'

interface ProfileItem { id: number; name: string }
interface RuleItem { id: number; pattern: string; isRegex: boolean; priority: number }

export function RoutingExtrasPanel({ keySelectionStrategy }: { keySelectionStrategy: KeySelectionStrategy }) {
  const { t } = useI18n()
  const qc = useQueryClient()
  const [selectedProfileId, setSelectedProfileId] = useState<number | null>(null)
  const [pattern, setPattern] = useState('')
  const [isRegex, setIsRegex] = useState(false)

  const headroom = useQuery<{ rampStart: number; floor: number }>({
    queryKey: ['headroom-settings'],
    queryFn: () => apiFetch('/api/settings/headroom'),
  })

  const profiles = useQuery<ProfileItem[]>({
    queryKey: ['profiles'],
    queryFn: () => apiFetch('/api/profiles'),
  })

  const activeProfileId = selectedProfileId ?? profiles.data?.[0]?.id ?? null

  const rules = useQuery<{ rules: RuleItem[] }>({
    queryKey: ['profile-rules', activeProfileId],
    enabled: activeProfileId != null,
    queryFn: () => apiFetch(`/api/profiles/${activeProfileId}/rules`),
  })

  const setKeyStrat = useMutation({
    mutationFn: (ks: KeySelectionStrategy) =>
      apiFetch('/api/fallback/routing', { method: 'PUT', body: JSON.stringify({ keySelectionStrategy: ks }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['routing'] }),
  })

  const saveHeadroom = useMutation({
    mutationFn: (patch: { rampStart?: number; floor?: number }) =>
      apiFetch('/api/settings/headroom', { method: 'PUT', body: JSON.stringify(patch) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['headroom-settings'] }),
  })

  const addRule = useMutation({
    mutationFn: () =>
      apiFetch(`/api/profiles/${activeProfileId}/rules`, {
        method: 'POST',
        body: JSON.stringify({ pattern: pattern.trim(), isRegex }),
      }),
    onSuccess: () => {
      setPattern('')
      qc.invalidateQueries({ queryKey: ['profile-rules', activeProfileId] })
    },
  })

  const delRule = useMutation({
    mutationFn: (ruleId: number) =>
      apiFetch(`/api/profiles/${activeProfileId}/rules/${ruleId}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['profile-rules', activeProfileId] }),
  })

  return (
    <section className="rounded-3xl border bg-card p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-medium">{t('strategies.keyStrategyTitle')}</h2>
          <p className="text-xs text-muted-foreground mt-0.5 flex items-center gap-1.5">
            <Zap className="size-3.5 text-primary" />
            <span>{t('strategies.raceHint')}</span>
            <code className="px-1.5 py-0.5 rounded bg-muted font-mono text-[11px]">auto:race</code>
          </p>
        </div>
        <div className="inline-flex flex-wrap gap-1 rounded-xl border p-1">
          {(['auto', 'weighted', 'least-remaining', 'round-robin'] as KeySelectionStrategy[]).map((s) => (
            <button
              key={s}
              onClick={() => setKeyStrat.mutate(s)}
              className={`px-2.5 py-1 text-xs rounded-lg ${keySelectionStrategy === s ? 'bg-foreground text-background font-medium' : 'text-muted-foreground hover:bg-muted'}`}
            >
              {s}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap gap-4 pt-3 border-t items-end">
        <div className="space-y-1">
          <Label className="text-xs">{t('strategies.headroomRamp')}</Label>
          <Input
            type="number"
            step="0.05"
            min="0.05"
            max="1"
            className="w-24 h-8 text-xs"
            defaultValue={headroom.data?.rampStart ?? 0.2}
            onBlur={(e) => saveHeadroom.mutate({ rampStart: Number(e.target.value) })}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">{t('strategies.headroomFloor')}</Label>
          <Input
            type="number"
            step="0.05"
            min="0"
            max="1"
            className="w-24 h-8 text-xs"
            defaultValue={headroom.data?.floor ?? 0.1}
            onBlur={(e) => saveHeadroom.mutate({ floor: Number(e.target.value) })}
          />
        </div>
      </div>

      {(profiles.data?.length ?? 0) > 0 && (
        <div className="pt-3 border-t space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-xs font-medium">{t('strategies.keywordRulesTitle')}</h3>
            <select
              value={activeProfileId ?? ''}
              onChange={(e) => setSelectedProfileId(Number(e.target.value))}
              className="h-7 rounded-md border bg-background px-2 text-xs"
            >
              {profiles.data!.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="typescript / ^sql:" className="h-8 text-xs w-56" />
            <label className="text-xs flex items-center gap-1">
              <input type="checkbox" checked={isRegex} onChange={(e) => setIsRegex(e.target.checked)} />
              regex
            </label>
            <Button size="sm" className="h-8 text-xs" disabled={!pattern.trim() || activeProfileId == null} onClick={() => addRule.mutate()}>
              <Plus className="size-3" />
              {t('strategies.addRule')}
            </Button>
          </div>
          <ul className="space-y-1 text-xs">
            {(rules.data?.rules ?? []).map((r) => (
              <li key={r.id} className="flex items-center justify-between rounded-lg border px-2.5 py-1.5 font-mono">
                <span>{r.pattern} {r.isRegex && <span className="text-muted-foreground">(regex)</span>}</span>
                <button type="button" onClick={() => delRule.mutate(r.id)} className="text-muted-foreground hover:text-destructive">
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
