import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { apiFetch } from '@/lib/api'
import { Sparkles, AlertCircle, Check, ChevronRight, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { Platform } from '@freellmapi/shared/types'

// Phase A.1 (2026-07-12) — Smart Key Detection input.
//
// The user pastes an API key here. We POST to /api/keys/detect, render the
// top match with a confidence badge, and let the user either confirm it
// (one click → onConfirm fires with the chosen ProviderMatch) or pick a
// different one from the alternatives.
//
// Why a paste-then-confirm flow instead of a Select dropdown:
//  - Faster: one action instead of three (open, find, click).
//  - Smarter: a Groq key pasted into a "Select provider" dropdown is
//    friction; the dropdown doesn't know what to suggest.
//  - Safer: a wrong prefix (e.g. "sk-…") that would have hit "OpenAI"
//    by default now gets a confidence badge and the user can override.
//
// Why not pure /detect: the route returns matches; the UI consumes them.
// All I/O is in this component; the parent just gets the final pick.

export interface ProviderMatch {
  platform: Platform | 'unknown'
  label: string
  confidence: 'high' | 'medium' | 'low'
  reason: string
  signupUrl: string
  keyless?: boolean
  requiresAccountId?: boolean
  baseUrl?: string
}

interface DetectResponse {
  matches: ProviderMatch[]
  probed: boolean
  probeError?: string
}

const confidenceBadge: Record<ProviderMatch['confidence'], string> = {
  high: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  medium: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30',
  low: 'bg-muted text-muted-foreground border-border',
}

const confidenceLabel: Record<ProviderMatch['confidence'], string> = {
  high: 'High confidence',
  medium: 'Medium confidence',
  low: 'Low confidence',
}

interface Props {
  /** Called when the user clicks "Use this provider" on a match. */
  onConfirm: (match: ProviderMatch, rawKey: string) => void
  /** Placeholder for the textarea. */
  placeholder?: string
  /** Initial key value (e.g. re-paste after a failed submit). */
  initialValue?: string
  /** When true, also runs the OpenAI-compat probe for ambiguous sk-… keys. */
  probe?: boolean
}

export function KeyPasteInput({ onConfirm, placeholder, initialValue = '', probe = true }: Props) {
  const [rawKey, setRawKey] = useState(initialValue)
  const [debounced, setDebounced] = useState(initialValue)
  const [pickedIndex, setPickedIndex] = useState(0)
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Debounce the detect call — typing one character shouldn't fire 50 fetches.
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current)
    debounceRef.current = setTimeout(() => setDebounced(rawKey.trim()), 300)
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [rawKey])

  const enabled = debounced.length >= 6
  const detectQuery = useQuery<DetectResponse>({
    queryKey: ['key-detect', debounced, probe],
    queryFn: () =>
      apiFetch<DetectResponse>(
        `/api/keys/detect?key=${encodeURIComponent(debounced)}${probe ? '&probe=1' : ''}`,
      ),
    enabled,
    staleTime: 30_000,
    retry: false,
  })

  const matches = detectQuery.data?.matches ?? []
  const top = matches[0]
  // Reset the picked index whenever a new detect response arrives, so the
  // top match is the default.
  useEffect(() => {
    setPickedIndex(0)
  }, [detectQuery.data])

  const isUnknown = top?.platform === 'unknown'
  const showResults = enabled && !detectQuery.isLoading && matches.length > 0

  return (
    <div className="space-y-3">
      <div className="relative">
        <textarea
          rows={3}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={rawKey}
          onChange={(e) => setRawKey(e.target.value)}
          placeholder={placeholder ?? 'Paste any API key here — gsk_… / sk-or-… / AIza…'}
          className="w-full font-mono text-xs bg-muted/40 border rounded-lg px-3 py-2.5 pr-9 outline-none focus:ring-2 focus:ring-ring resize-y"
        />
        {rawKey && (
          <button
            type="button"
            aria-label="Clear"
            onClick={() => setRawKey('')}
            className="absolute top-2 right-2 grid place-items-center size-6 rounded text-muted-foreground hover:text-foreground hover:bg-background/60 transition-colors"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      {detectQuery.isFetching && (
        <p className="text-xs text-muted-foreground">Detecting provider…</p>
      )}

      {showResults && !isUnknown && top && (
        <div className="space-y-2">
          <div
            className={`flex items-start gap-3 rounded-xl border p-3 ${
              pickedIndex === 0 ? 'border-primary/50 bg-primary/5' : 'bg-card'
            }`}
          >
            <Sparkles className="size-4 mt-0.5 text-primary flex-shrink-0" />
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-sm font-medium">{top.label}</span>
                <span
                  className={`text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded border ${confidenceBadge[top.confidence]}`}
                >
                  {confidenceLabel[top.confidence]}
                </span>
                {top.keyless && (
                  <span className="text-[10px] uppercase tracking-wider px-1.5 py-0.5 rounded border bg-muted text-muted-foreground border-border">
                    No key needed
                  </span>
                )}
              </div>
              <p className="text-xs text-muted-foreground mt-1">{top.reason}</p>
              {top.signupUrl && (
                <a
                  href={top.signupUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs text-muted-foreground hover:text-foreground underline underline-offset-2 mt-1 inline-block"
                >
                  Get an API key →
                </a>
              )}
            </div>
            <Button size="sm" onClick={() => onConfirm(top, debounced)}>
              <Check className="size-3.5 mr-1" />
              Use this
            </Button>
          </div>

          {matches.length > 1 && (
            <details className="text-xs">
              <summary className="cursor-pointer text-muted-foreground hover:text-foreground select-none">
                {matches.length - 1} alternative{matches.length - 1 === 1 ? '' : 's'}?
              </summary>
              <div className="mt-2 space-y-1.5">
                {matches.slice(1).map((m, i) => (
                  <button
                    type="button"
                    key={`${m.platform}-${i}`}
                    onClick={() => onConfirm(m, debounced)}
                    className="w-full flex items-center gap-2 rounded-lg border bg-card hover:bg-muted/40 px-3 py-2 text-left transition-colors"
                  >
                    <ChevronRight className="size-3 text-muted-foreground" />
                    <span className="font-medium">{m.label}</span>
                    <span className="text-[10px] uppercase tracking-wider text-muted-foreground ml-auto">
                      {m.confidence}
                    </span>
                  </button>
                ))}
              </div>
            </details>
          )}
        </div>
      )}

      {showResults && isUnknown && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
          <AlertCircle className="size-4 mt-0.5 text-amber-600 dark:text-amber-400 flex-shrink-0" />
          <p className="text-xs text-amber-900 dark:text-amber-200">
            Couldn't auto-detect a provider for{' '}
            <code className="font-mono">{rawKey.slice(0, 8)}…</code>. Pick a provider
            from the dropdown below to continue.
          </p>
        </div>
      )}
    </div>
  )
}
