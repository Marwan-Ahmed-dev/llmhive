import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpCircle, Check, Copy, ExternalLink, X } from 'lucide-react'
import { useI18n } from '@/i18n'
import { apiFetch, getToken } from '@/lib/api'

export const UPDATE_DISMISS_KEY = 'llmhive.update.dismissedVersion'

export interface UpdateCheckResponse {
  currentVersion: string
  latestVersion: string | null
  updateAvailable: boolean
  releaseUrl: string | null
  releaseName: string | null
  releaseNotes: string | null
  publishedAt: string | null
  checkedAt: string
  source: 'release' | 'tag' | 'disabled' | 'cache' | 'error'
  updateCommand: string
  disabled: boolean
  error?: string
}

function readDismissedVersion(): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(UPDATE_DISMISS_KEY) : null
  } catch {
    return null
  }
}

export function UpdateBanner() {
  const { t } = useI18n()
  const token = getToken()
  const [dismissedVersion, setDismissedVersion] = useState<string | null>(() => readDismissedVersion())
  const [copied, setCopied] = useState(false)

  const { data } = useQuery<UpdateCheckResponse>({
    queryKey: ['update-check'],
    queryFn: () => apiFetch<UpdateCheckResponse>('/api/updates/check'),
    enabled: !!token,
    staleTime: 6 * 60 * 60 * 1000,
    retry: false,
    // Lives above <RouteBoundary>, so opt out of global throwOnError: true.
    throwOnError: false,
  })

  if (!token || !data?.updateAvailable || !data.latestVersion) return null
  if (dismissedVersion === data.latestVersion) return null

  const latestVersion = data.latestVersion

  async function handleCopy() {
    if (!data?.updateCommand) return
    try {
      await navigator.clipboard.writeText(data.updateCommand)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  }

  function handleDismiss() {
    setDismissedVersion(latestVersion)
    try {
      localStorage.setItem(UPDATE_DISMISS_KEY, latestVersion)
    } catch {
      // Ignore storage errors (private mode, quota).
    }
  }

  return (
    <div
      role="status"
      data-testid="update-banner"
      className="border-b border-primary/25 bg-primary/10 text-foreground px-4 sm:px-6 py-2 text-xs sm:text-sm"
    >
      <div className="mx-auto max-w-6xl flex flex-wrap items-center gap-2">
        <ArrowUpCircle className="size-4 shrink-0 text-primary" aria-hidden />
        <span className="font-medium">
          {t('updates.available', {
            latest: latestVersion,
            current: data.currentVersion,
          })}
        </span>
        <div className="ms-auto flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-md border border-primary/30 bg-background/80 px-2.5 py-1 text-xs font-medium hover:bg-accent transition-colors"
            title={data.updateCommand}
          >
            {copied ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
            <span>{copied ? t('updates.copied') : t('updates.copyCommand')}</span>
          </button>
          {data.releaseUrl && (
            <a
              href={data.releaseUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-background/80 px-2.5 py-1 text-xs font-medium hover:bg-accent transition-colors"
            >
              <span>{t('updates.viewRelease')}</span>
              <ExternalLink className="size-3" />
            </a>
          )}
          <button
            type="button"
            onClick={handleDismiss}
            aria-label={t('updates.dismiss')}
            className="grid place-items-center size-7 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent transition-colors"
          >
            <X className="size-3.5" />
          </button>
        </div>
      </div>
    </div>
  )
}
