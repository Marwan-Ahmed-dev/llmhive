import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Terminal, ShieldCheck, Link2, Trash2, Download, Plus, RefreshCw } from 'lucide-react'
import { apiFetch, getToken } from '@/lib/api'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/i18n'

interface LogEntry {
  id: number
  level: 'info' | 'warn' | 'error'
  source: string
  message: string
  createdAt: string
}

interface BackupMeta {
  id: string
  filename: string
  sizeBytes: number
  createdAt: string
}

interface UrlTokenRecord {
  id: number
  label: string
  tokenPrefix: string
  revoked: boolean
  createdAt: string
  lastUsedAt: string | null
}

export default function LogsBackupsPage() {
  const { t } = useI18n()
  const qc = useQueryClient()
  const [level, setLevel] = useState('')
  const [search, setSearch] = useState('')
  const [tokenLabel, setTokenLabel] = useState('')
  const [freshToken, setFreshToken] = useState<{ token: string; urlPrefix: string } | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)

  const logsQuery = useQuery<{ entries: LogEntry[] }>({
    queryKey: ['server-logs', level, search],
    queryFn: () => {
      const qs = new URLSearchParams()
      if (level) qs.set('level', level)
      if (search.trim()) qs.set('search', search.trim())
      return apiFetch<{ entries: LogEntry[] }>(`/api/logs?${qs.toString()}`)
    },
    refetchInterval: 10_000,
  })

  const backupsQuery = useQuery<{ backups: BackupMeta[] }>({
    queryKey: ['backups'],
    queryFn: () => apiFetch<{ backups: BackupMeta[] }>('/api/backups'),
  })

  const urlTokensQuery = useQuery<{ tokens: UrlTokenRecord[] }>({
    queryKey: ['url-tokens'],
    queryFn: () => apiFetch<{ tokens: UrlTokenRecord[] }>('/api/url-tokens'),
  })

  const createBk = useMutation({
    mutationFn: () => apiFetch<BackupMeta>('/api/backups', { method: 'POST', body: '{}' }),
    onSuccess: () => {
      setFeedback(t('logs.backupCreated'))
      qc.invalidateQueries({ queryKey: ['backups'] })
    },
  })

  const restoreBk = useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ restoredKeys: number; restoredSettings: number }>('/api/backups/restore', {
        method: 'POST',
        body: JSON.stringify({ id }),
      }),
    onSuccess: (r) => {
      setFeedback(`Restored ${r.restoredKeys} keys / ${r.restoredSettings} settings`)
      qc.invalidateQueries({ queryKey: ['keys'] })
    },
  })

  const mintToken = useMutation({
    mutationFn: () =>
      apiFetch<{ token: string; urlPrefix: string }>('/api/url-tokens', {
        method: 'POST',
        body: JSON.stringify({ label: tokenLabel.trim() || 'client' }),
      }),
    onSuccess: (data) => {
      setFreshToken({ token: data.token, urlPrefix: data.urlPrefix })
      setTokenLabel('')
      qc.invalidateQueries({ queryKey: ['url-tokens'] })
    },
  })

  const revokeToken = useMutation({
    mutationFn: (id: number) => apiFetch(`/api/url-tokens/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['url-tokens'] }),
  })

  async function downloadBackup(id: string) {
    const token = getToken()
    try {
      const res = await fetch(`/api/backups/${encodeURIComponent(id)}/download`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${id}.enc.json`
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Download failed')
    }
  }

  const logs = logsQuery.data?.entries ?? []
  const backups = backupsQuery.data?.backups ?? []
  const tokens = urlTokensQuery.data?.tokens ?? []

  return (
    <div className="space-y-6">
      <PageHeader title={t('logs.title')} description={t('logs.description')} />
      {feedback && (
        <div className="rounded-xl border border-primary/30 bg-primary/5 px-4 py-2 text-xs">{feedback}</div>
      )}

      <section className="rounded-3xl border bg-card p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Terminal className="size-4 text-primary" />
            <h2 className="text-sm font-medium">{t('logs.serverLogsTitle')}</h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={level}
              onChange={(e) => setLevel(e.target.value)}
              className="h-8 rounded-md border bg-background px-2 text-xs"
            >
              <option value="">All</option>
              <option value="info">info</option>
              <option value="warn">warn</option>
              <option value="error">error</option>
            </select>
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('logs.searchPlaceholder')}
              className="h-8 w-44 text-xs"
            />
            <Button variant="outline" size="sm" onClick={() => logsQuery.refetch()}>
              <RefreshCw className="size-3.5" />
            </Button>
          </div>
        </div>
        <div className="max-h-72 overflow-y-auto rounded-xl border divide-y text-xs font-mono">
          {logs.length === 0 ? (
            <p className="p-4 text-muted-foreground font-sans">{t('logs.emptyLogs')}</p>
          ) : (
            logs.map((entry) => (
              <div key={entry.id} className="px-3 py-2 flex flex-wrap gap-2">
                <span className="text-muted-foreground tabular-nums">{entry.createdAt.slice(11, 19)}</span>
                <span className={entry.level === 'error' ? 'text-destructive font-semibold' : entry.level === 'warn' ? 'text-amber-500' : 'text-primary'}>
                  [{entry.level}]
                </span>
                <span className="text-muted-foreground">{entry.source}:</span>
                <span className="break-all flex-1">{entry.message}</span>
              </div>
            ))
          )}
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-3xl border bg-card p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="size-4 text-primary" />
              <h2 className="text-sm font-medium">{t('logs.backupsTitle')}</h2>
            </div>
            <Button size="sm" disabled={createBk.isPending} onClick={() => createBk.mutate()}>
              <Plus className="size-3.5" />
              {t('logs.createBackup')}
            </Button>
          </div>
          {backups.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t('logs.emptyBackups')}</p>
          ) : (
            <ul className="space-y-2 text-xs">
              {backups.map((b) => (
                <li key={b.id} className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2">
                  <div className="min-w-0">
                    <p className="font-mono truncate">{b.id}</p>
                    <p className="text-muted-foreground tabular-nums">{(b.sizeBytes / 1024).toFixed(1)} KB</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t('logs.downloadBackup')}
                      onClick={() => downloadBackup(b.id)}
                    >
                      <Download className="size-3.5" />
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => restoreBk.mutate(b.id)}>
                      {t('logs.restoreBackup')}
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="rounded-3xl border bg-card p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Link2 className="size-4 text-primary" />
            <h2 className="text-sm font-medium">{t('logs.urlTokensTitle')}</h2>
          </div>
          <div className="flex gap-2">
            <Input
              value={tokenLabel}
              onChange={(e) => setTokenLabel(e.target.value)}
              placeholder={t('logs.tokenLabelPlaceholder')}
              className="text-xs"
            />
            <Button size="sm" disabled={mintToken.isPending} onClick={() => mintToken.mutate()}>
              {t('logs.mintToken')}
            </Button>
          </div>
          {freshToken && (
            <div className="rounded-xl border border-primary/30 bg-primary/5 p-3 text-xs font-mono break-all">
              {window.location.origin}{freshToken.urlPrefix}
            </div>
          )}
          <ul className="space-y-1.5 text-xs">
            {tokens.map((tok) => (
              <li key={tok.id} className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2">
                <div>
                  <p className="font-medium">{tok.label || 'token'} {tok.revoked && <span className="text-destructive">({t('logs.revoked')})</span>}</p>
                  <p className="font-mono text-muted-foreground">{tok.tokenPrefix}…</p>
                </div>
                {!tok.revoked && (
                  <Button variant="ghost" size="icon" aria-label={t('logs.revokeToken')} onClick={() => revokeToken.mutate(tok.id)}>
                    <Trash2 className="size-3.5" />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  )
}
