// Phase 4.3 — Toast notifications.
//
// A tiny toast system: any component can call `useToast().show(...)`
// and a stacked row of toasts appears at the top-right of the viewport,
// auto-dismissing after `duration` ms (default 4s). Errors get a
// destructive variant; success/info use the default tone. The provider
// is mounted once at the App level so toasts survive route changes.

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { CheckCircle2, Info, X, AlertTriangle } from 'lucide-react'

export type ToastTone = 'default' | 'success' | 'error' | 'warning' | 'info'

export interface Toast {
  id: number
  tone: ToastTone
  title: string
  description?: string
  durationMs: number
}

interface ToastContextValue {
  show: (toast: Omit<Toast, 'id' | 'durationMs'> & { durationMs?: number }) => void
  success: (title: string, description?: string) => void
  error: (title: string, description?: string) => void
  info: (title: string, description?: string) => void
}

const ToastContext = createContext<ToastContextValue | null>(null)

let NEXT_ID = 1

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])

  const show = useCallback<ToastContextValue['show']>((toast) => {
    const id = NEXT_ID++
    const t: Toast = {
      id,
      tone: toast.tone,
      title: toast.title,
      description: toast.description,
      durationMs: toast.durationMs ?? 4000,
    }
    setToasts((prev) => [...prev, t])
  }, [])

  const success = useCallback((title: string, description?: string) => {
    show({ tone: 'success', title, description })
  }, [show])

  const error = useCallback((title: string, description?: string) => {
    show({ tone: 'error', title, description, durationMs: 6000 })
  }, [show])

  const info = useCallback((title: string, description?: string) => {
    show({ tone: 'info', title, description })
  }, [show])

  const dismiss = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  return (
    <ToastContext.Provider value={{ show, success, error, info }}>
      {children}
      <div
        className="fixed top-4 right-4 z-[60] flex flex-col gap-2 max-w-sm pointer-events-none"
        role="region"
        aria-label="Notifications"
        data-testid="toast-region"
      >
        {toasts.map((t) => (
          <ToastCard key={t.id} toast={t} onDismiss={() => dismiss(t.id)} />
        ))}
      </div>
    </ToastContext.Provider>
  )
}

function ToastCard({ toast, onDismiss }: { toast: Toast; onDismiss: () => void }) {
  const [isExiting, setIsExiting] = useState(false)
  useEffect(() => {
    const t = setTimeout(() => setIsExiting(true), toast.durationMs - 150)
    const t2 = setTimeout(() => onDismiss(), toast.durationMs)
    return () => { clearTimeout(t); clearTimeout(t2) }
  }, [toast.durationMs, onDismiss])

  const Icon = toast.tone === 'success' ? CheckCircle2
    : toast.tone === 'error' ? AlertTriangle
    : toast.tone === 'warning' ? AlertTriangle
    : Info

  const accent = toast.tone === 'success' ? 'text-emerald-500'
    : toast.tone === 'error' ? 'text-red-500'
    : toast.tone === 'warning' ? 'text-amber-500'
    : 'text-sky-500'

  return (
    <div
      className={[
        'pointer-events-auto flex items-start gap-3 rounded-lg border border-border bg-card shadow-lg px-4 py-3 transition-all',
        isExiting ? 'opacity-0 translate-x-2' : 'opacity-100 translate-x-0',
      ].join(' ')}
      role={toast.tone === 'error' ? 'alert' : 'status'}
      data-testid="toast"
    >
      <Icon className={`h-4 w-4 mt-0.5 shrink-0 ${accent}`} />
      <div className="flex-1 min-w-0">
        <div className="text-sm font-medium leading-tight">{toast.title}</div>
        {toast.description ? (
          <div className="text-xs text-muted-foreground mt-0.5 leading-snug">{toast.description}</div>
        ) : null}
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="text-muted-foreground hover:text-foreground"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext)
  if (!ctx) throw new Error('useToast must be used inside <ToastProvider>')
  return ctx
}
