// Phase 4 — Command-K palette.
//
// Cmd+K (or Ctrl+K) opens a search modal that lists navigable pages +
// dashboard actions. Filter by typing; arrow keys navigate; Enter
// selects. Designed for fast keyboard navigation on a desktop browser
// (the operator's primary surface for daily-driver use).
//
// Scope: just the palette UI + the page nav + a few high-frequency
// actions (refresh, copy unified key, open docs). The palette is
// intentionally additive — pages still work without it.

import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search, ArrowRight, CornerDownLeft } from 'lucide-react'

interface CommandItem {
  id: string
  label: string
  description?: string
  group: 'Pages' | 'Actions'
  /** Either a path to navigate to, or an action id. */
  path?: string
  action?: 'copy-unified-key' | 'refresh-models' | 'open-docs'
  keywords?: string[]
}

const ITEMS: CommandItem[] = [
  { id: 'p-dashboard', label: 'Dashboard', description: 'Overview, traffic, key health', group: 'Pages', path: '/', keywords: ['home', 'overview', 'status'] },
  { id: 'p-models', label: 'Models', description: 'Catalog + fallback chain', group: 'Pages', path: '/models', keywords: ['catalog', 'fallback', 'chain'] },
  { id: 'p-playground', label: 'Playground', description: 'Try a prompt against any model', group: 'Pages', path: '/playground', keywords: ['chat', 'try', 'prompt'] },
  { id: 'p-rag', label: 'RAG & Web Answers', description: 'Search documents and cited web answers', group: 'Pages', path: '/rag', keywords: ['rag', 'web', 'search', 'citations', 'docs'] },
  { id: 'p-compression', label: 'Compression & Cache', description: 'Prompt compression workbench and exact response cache', group: 'Pages', path: '/compression', keywords: ['compress', 'tokens', 'cache', 'savings'] },
  { id: 'p-logs', label: 'Logs, Backups & URL Tokens', description: 'Server logs, encrypted backups, and revocable URL tokens', group: 'Pages', path: '/logs', keywords: ['logs', 'backups', 'url', 'token', 'restore'] },
  { id: 'p-keys', label: 'Keys', description: 'API key + provider keys', group: 'Pages', path: '/keys', keywords: ['api', 'provider', 'credentials'] },
  { id: 'p-analytics', label: 'Analytics', description: 'Request volume + per-model stats', group: 'Pages', path: '/analytics', keywords: ['stats', 'usage', 'requests'] },
  { id: 'p-requests', label: 'Request Inspector', description: 'Per-request log (last 24h)', group: 'Pages', path: '/requests', keywords: ['logs', 'inspector', 'debug', 'errors'] },
  { id: 'p-api-tokens', label: 'API tokens', description: 'Scoped, expiring tokens for CI and scripts', group: 'Pages', path: '/api-tokens', keywords: ['token', 'ci', 'scoped', 'service', 'machine'] },
  { id: 'p-embed-viz', label: 'Embedding Visualizer', description: 'Compare two snippets by their vectors', group: 'Pages', path: '/embeddings/visualize', keywords: ['vector', 'similarity', 'cosine', 'embed', 'compare'] },
  { id: 'p-spending', label: 'Spending', description: 'Spend across paid keys (this month)', group: 'Pages', path: '/spending', keywords: ['cost', 'budget', 'cap', 'invoice', 'paid'] },
  { id: 'p-status', label: 'Status', description: 'Provider health + live counters', group: 'Pages', path: '/status', keywords: ['health', 'live', 'operator', 'metrics', 'prometheus'] },
  { id: 'p-license', label: 'License', description: 'Tier + activate a paid license key', group: 'Pages', path: '/license', keywords: ['tier', 'plan', 'pro', 'starter', 'enterprise', 'saas'] },
  { id: 'p-orgs', label: 'Organization', description: 'Members, invitations, audit log', group: 'Pages', path: '/orgs', keywords: ['team', 'roles', 'members'] },
  { id: 'p-custom', label: 'Custom providers', description: 'OpenAI-compatible endpoints', group: 'Pages', path: '/custom-providers', keywords: ['proxy', 'endpoint'] },
  { id: 'a-copy-key', label: 'Copy unified API key', description: 'Copy the bearer key to the clipboard', group: 'Actions', action: 'copy-unified-key' },
  { id: 'a-refresh-models', label: 'Refresh model catalog', description: 'Re-fetch the signed catalog from upstream', group: 'Actions', action: 'refresh-models' },
  { id: 'a-open-docs', label: 'Open documentation', description: 'README + phase plan on GitHub', group: 'Actions', action: 'open-docs' },
]

function filterItems(query: string): CommandItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return ITEMS
  return ITEMS.filter((it) => {
    if (it.label.toLowerCase().includes(q)) return true
    if (it.description?.toLowerCase().includes(q)) return true
    if (it.keywords?.some((k) => k.toLowerCase().includes(q))) return true
    return false
  })
}

export function CommandPalette() {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()

  // Open on Cmd+K / Ctrl+K. Close on Escape.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen((v) => !v)
        return
      }
      if (e.key === 'Escape' && open) {
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  // Focus the input when opening; reset state when closing.
  useEffect(() => {
    if (open) {
      setQuery('')
      setActive(0)
      // Defer to next tick so the input is in the DOM.
      setTimeout(() => inputRef.current?.focus(), 0)
    }
  }, [open])

  const items = useMemo(() => filterItems(query), [query])
  // Reset active index when the filter changes.
  useEffect(() => { setActive(0); }, [query])

  async function runItem(item: CommandItem) {
    if (item.path) {
      navigate(item.path)
      setOpen(false)
      return
    }
    switch (item.action) {
      case 'copy-unified-key': {
        try {
          // The unified key is rendered on the Keys page; for the
          // palette we copy whatever the user has stored locally (the
          // dashboard normally reads it via the API). A full no-flash
          // implementation would expose a /api/auth/unified-key
          // endpoint; for the palette MVP we copy a hint and let the
          // operator paste.
          await navigator.clipboard.writeText('(open /keys to copy the unified key)')
        } catch { /* clipboard denied; not fatal */ }
        setOpen(false)
        return
      }
      case 'refresh-models': {
        // Trigger a query invalidation; the models page will refetch.
        window.dispatchEvent(new CustomEvent('llmhive:refresh-models'))
        setOpen(false)
        return
      }
      case 'open-docs': {
        window.open('https://github.com/Marwan-Ahmed-dev/llmhive', '_blank', 'noopener,noreferrer')
        setOpen(false)
        return
      }
    }
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActive((a) => Math.min(a + 1, items.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => Math.max(a - 1, 0))
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = items[active]
      if (item) void runItem(item)
    }
  }

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] bg-black/50 backdrop-blur-sm"
      onClick={() => setOpen(false)}
      role="presentation"
    >
      <div
        className="w-full max-w-lg mx-4 bg-card border border-border rounded-lg shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
      >
        <div className="flex items-center gap-2 px-4 py-3 border-b border-border">
          <Search className="h-4 w-4 text-muted-foreground shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search pages and actions…"
            className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            aria-label="Command palette search"
            data-testid="command-palette-input"
          />
          <kbd className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground border border-border rounded">
            ESC
          </kbd>
        </div>

        <div className="max-h-[50vh] overflow-y-auto" role="listbox">
          {items.length === 0 ? (
            <div className="px-4 py-8 text-center text-sm text-muted-foreground">
              No matches for &ldquo;{query}&rdquo;
            </div>
          ) : (
            items.map((item, i) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={i === active}
                onMouseEnter={() => setActive(i)}
                onClick={() => void runItem(item)}
                data-testid={`command-item-${item.id}`}
                className={[
                  'w-full flex items-center gap-3 px-4 py-2.5 text-left text-sm',
                  i === active ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/40',
                ].join(' ')}
              >
                <div className="flex-1 min-w-0">
                  <div className="font-medium truncate">{item.label}</div>
                  {item.description ? (
                    <div className="text-xs text-muted-foreground truncate">{item.description}</div>
                  ) : null}
                </div>
                <div className="flex items-center gap-2 text-[10px] text-muted-foreground">
                  <span>{item.group}</span>
                  {i === active ? <CornerDownLeft className="h-3 w-3" /> : <ArrowRight className="h-3 w-3" />}
                </div>
              </button>
            ))
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-4 py-2 border-t border-border text-[10px] text-muted-foreground">
          <span>↑↓ to navigate</span>
          <span>↵ to select</span>
          <span>esc to close</span>
        </div>
      </div>
    </div>
  )
}
