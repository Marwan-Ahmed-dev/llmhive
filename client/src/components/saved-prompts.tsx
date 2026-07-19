import { useEffect, useState } from 'react'
import { Bookmark, BookmarkPlus, Trash2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useI18n } from '@/i18n'

// A.4 (2026-07-12) — Saved Prompts. Tiny drawer that lives in the
// Playground footer. Stores named prompt snippets in localStorage
// so they survive reloads (no server round-trip). The point is to
// give power users a "I run this prompt 30 times a day" muscle
// without bolting on a full prompt library.

const STORAGE_KEY = 'freellmapi.savedPrompts.v1'

export interface SavedPrompt {
  id: string
  name: string
  text: string
  createdAt: number
}

function loadAll(): SavedPrompt[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    // Shape-check each entry so a future version with extra fields
    // doesn't crash the page on an old saved value.
    return parsed
      .filter(
        (e): e is SavedPrompt =>
          e &&
          typeof e.id === 'string' &&
          typeof e.name === 'string' &&
          typeof e.text === 'string' &&
          typeof e.createdAt === 'number',
      )
      .sort((a, b) => b.createdAt - a.createdAt)
  } catch {
    return []
  }
}

function saveAll(items: SavedPrompt[]) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items))
  } catch {
    // Quota exceeded or storage disabled — silently skip. Better to
    // lose a save than throw in the playground hot path.
  }
}

interface Props {
  /** Current input box text. The drawer can read it (for "Save current")
   *  and write to it (for "Use this"). */
  currentText: string
  /** Called when the user picks a saved prompt. */
  onUse: (text: string) => void
  /** Optional custom trigger button label. */
  className?: string
}

export function SavedPrompts({ currentText, onUse, className }: Props) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<SavedPrompt[]>([])
  const [newName, setNewName] = useState('')

  useEffect(() => {
    setItems(loadAll())
  }, [])

  const handleSave = () => {
    const text = currentText.trim()
    if (!text) return
    const name = newName.trim() || text.slice(0, 40) + (text.length > 40 ? '…' : '')
    const next: SavedPrompt = {
      id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name,
      text,
      createdAt: Date.now(),
    }
    const updated = [next, ...items].slice(0, 100) // hard cap
    setItems(updated)
    saveAll(updated)
    setNewName('')
  }

  const handleDelete = (id: string) => {
    const updated = items.filter((p) => p.id !== id)
    setItems(updated)
    saveAll(updated)
  }

  return (
    <div className={'relative ' + (className ?? '')}>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={() => setOpen((o) => !o)}
        title={t('savedPrompts.toggle')}
        aria-label={t('savedPrompts.toggle')}
      >
        <Bookmark className="size-4" />
      </Button>
      {open && (
        <div className="absolute bottom-full right-0 z-30 mb-2 w-80 max-h-[420px] overflow-auto rounded-lg border border-border/60 bg-popover p-3 text-popover-foreground shadow-xl">
          <div className="flex items-center justify-between pb-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              {t('savedPrompts.title')}
            </h3>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-muted-foreground hover:text-foreground"
              aria-label="close"
            >
              <X className="size-3.5" />
            </button>
          </div>

          <div className="space-y-1.5 pb-2">
            <div className="flex gap-1">
              <Input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder={t('savedPrompts.namePlaceholder')}
                className="h-7 text-xs"
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleSave()
                  }
                }}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={handleSave}
                disabled={!currentText.trim()}
                title={t('savedPrompts.saveCurrent')}
              >
                <BookmarkPlus className="size-3.5" />
              </Button>
            </div>
          </div>

          {items.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              {t('savedPrompts.empty')}
            </p>
          ) : (
            <ul className="space-y-1">
              {items.map((p) => (
                <li
                  key={p.id}
                  className="group flex items-start gap-1 rounded-md border border-transparent px-1.5 py-1.5 hover:border-border/60 hover:bg-muted/30"
                >
                  <button
                    type="button"
                    onClick={() => {
                      onUse(p.text)
                      setOpen(false)
                    }}
                    className="flex-1 text-left"
                  >
                    <div className="truncate text-xs font-medium text-foreground">{p.name}</div>
                    <div className="line-clamp-1 text-[10px] text-muted-foreground">
                      {p.text.slice(0, 80)}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(p.id)}
                    className="opacity-0 transition-opacity group-hover:opacity-100 text-muted-foreground hover:text-rose-500"
                    aria-label={t('savedPrompts.delete')}
                    title={t('savedPrompts.delete')}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <p className="mt-2 border-t border-border/40 pt-2 text-[10px] text-muted-foreground">
            {t('savedPrompts.localOnly')}
          </p>
        </div>
      )}
    </div>
  )
}
