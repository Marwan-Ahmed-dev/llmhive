import { lazy, Suspense, useEffect, useState } from 'react'
import { BrowserRouter, Routes, Route, Navigate, Link, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { Languages, Moon, Sun, LogOut, Settings, Menu } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { AuthGate } from '@/components/auth-gate'
import { CommandPalette } from '@/components/command-palette'
import { ToastProvider } from '@/components/toast'
import { LiveStats } from '@/components/live-stats'
import { UpdateBanner } from '@/components/update-banner'
import { Sidebar } from '@/components/sidebar'
import { RouteBoundary, ErrorBoundary } from '@/components/error-boundary'
import { I18nProvider, useI18n, SUPPORTED_LOCALES, type Locale } from '@/i18n'
import { logout } from '@/lib/api'
import KeysPage from '@/pages/KeysPage'
import PaidKeysPage from '@/pages/PaidKeysPage'
import RequestInspectorPage from '@/pages/RequestInspectorPage'
import ApiTokensPage from '@/pages/ApiTokensPage'
import EmbeddingVisualizerPage from '@/pages/EmbeddingVisualizerPage'
import SpendingPage from '@/pages/SpendingPage'
import StatusPage from '@/pages/StatusPage'
import LicensePage from '@/pages/LicensePage'
import PlaygroundPage from '@/pages/PlaygroundPage'
import FallbackPage from '@/pages/FallbackPage'
import FusionPage from '@/pages/FusionPage'
import EmbeddingsPage from '@/pages/EmbeddingsPage'
import AnalyticsPage from '@/pages/AnalyticsPage'
import OrgsPage from '@/pages/OrgsPage'
import CustomProvidersPage from '@/pages/CustomProvidersPage'
import DashboardPage from '@/pages/DashboardPage'
import NotFoundPage from '@/pages/NotFoundPage'

const RagPage = lazy(() => import('@/pages/RagPage'))
const CompressionPage = lazy(() => import('@/pages/CompressionPage'))
const LogsBackupsPage = lazy(() => import('@/pages/LogsBackupsPage'))

// R6 (2026-07-28): queries throw on error so the per-route boundary can
// catch them and offer a retry. Before this, a failed fetch left every
// page rendering `undefined` data — sometimes a blank screen, sometimes
// a TypeError that took down the whole tree.
//
// Only QUERIES throw. Mutations keep their inline error handling
// (`create.error`, `addKey.isError`, toasts, …) because those are
// expected, recoverable, and already rendered next to the form that
// caused them.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      throwOnError: true,
    },
  },
})

function getPreferredDarkMode() {
  if (typeof window === 'undefined') return false
  const stored = localStorage.getItem('theme')
  return stored === 'dark' || (!stored && window.matchMedia('(prefers-color-scheme: dark)').matches)
}

function useDarkMode() {
  const [dark, setDark] = useState(getPreferredDarkMode)
  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark)
  }, [dark])
  function toggle() {
    setDark((current) => {
      const next = !current
      localStorage.setItem('theme', next ? 'dark' : 'light')
      return next
    })
  }
  return { dark, toggle }
}

// The brand mark for the app shell. A hexagonal node-graph suggests
// routing many models into one stream — the llmhive idea.
function Brand({ collapsed = false }: { collapsed?: boolean }) {
  return (
    <Link
      to="/"
      className="flex items-center gap-2.5 transition-opacity hover:opacity-80 select-none"
      aria-label="llmhive"
    >
      <span
        className="grid place-items-center size-8 rounded-lg bg-gradient-to-br from-primary to-chart-2 text-primary-foreground shadow-sm"
        aria-hidden
      >
        <svg viewBox="0 0 20 20" fill="none" className="size-4">
          <path d="M10 2 L17 6 L17 14 L10 18 L3 14 L3 6 Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
          <circle cx="10" cy="10" r="1.6" fill="currentColor" />
          <circle cx="6" cy="6.5" r="1" fill="currentColor" />
          <circle cx="14" cy="6.5" r="1" fill="currentColor" />
          <circle cx="6" cy="13.5" r="1" fill="currentColor" />
          <circle cx="14" cy="13.5" r="1" fill="currentColor" />
          <path d="M10 10 L6 6.5 M10 10 L14 6.5 M10 10 L6 13.5 M10 10 L14 13.5" stroke="currentColor" strokeWidth="0.9" />
        </svg>
      </span>
      {!collapsed && (
        <span className="font-semibold tracking-tight text-[15px]">llmhive</span>
      )}
    </Link>
  )
}

function LanguageSubMenu() {
  const { locale, setLocale, t } = useI18n()
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className="gap-2">
        <Languages className="size-4" />
        <span>{t('nav.language')}</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup value={locale} onValueChange={(v) => setLocale(v as Locale)}>
          {SUPPORTED_LOCALES.map((code) => (
            <DropdownMenuRadioItem key={code} value={code}>
              {t(`languages.${code}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

// True when the dashboard runs inside the desktop shell (Electron preload
// sets this). The sidebar then doubles as the window chrome: draggable,
// padded for the macOS traffic lights.
const isDesktopApp = typeof window !== 'undefined' && (window as any).__FREEAPI_DESKTOP__ === true

if (isDesktopApp) {
  document.documentElement.classList.add('desktop')
}

// Top bar above the page content. Holds the brand (mobile only — the
// sidebar takes over on desktop), the live stats pill, and the
// settings menu. Slim on purpose so the page content has room.
function TopBar({ onMenuClick }: { onMenuClick: () => void }) {
  const { dark, toggle } = useDarkMode()
  const { t } = useI18n()
  return (
    <header
      className={`sticky top-0 z-30 flex items-center gap-3 border-b bg-background/80 backdrop-blur px-4 sm:px-6 h-14 ${
        isDesktopApp ? 'pl-20' : ''
      }`}
      style={isDesktopApp ? ({ WebkitAppRegion: 'drag' } as React.CSSProperties) : undefined}
    >
      <button
        onClick={onMenuClick}
        className={`md:hidden -ms-1 grid place-items-center size-9 rounded-md hover:bg-accent text-muted-foreground hover:text-foreground transition-colors ${isDesktopApp ? 'hidden' : ''}`}
        aria-label={t('nav.openMenu')}
      >
        <Menu className="size-5" />
      </button>
      <div className="md:hidden">
        <Brand />
      </div>
      <div className="ms-auto flex items-center gap-2" style={isDesktopApp ? ({ WebkitAppRegion: 'no-drag' } as React.CSSProperties) : undefined}>
        <LiveStats />
        <DropdownMenu>
          <DropdownMenuTrigger
            className={buttonVariants({ variant: 'ghost', size: 'icon' })}
            aria-label={t('nav.openMenu')}
          >
            <Settings />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem onClick={toggle} className="justify-between">
              <span>{t('nav.theme')}</span>
              {dark ? <Sun /> : <Moon />}
            </DropdownMenuItem>
            <LanguageSubMenu />
            {!isDesktopApp && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => logout()}>
                  <LogOut className="mr-2 size-4" />
                  {t('nav.signOut')}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  )
}

function Shell() {
  const [mobileOpen, setMobileOpen] = useState(false)
  const location = useLocation()

  // Auto-close mobile sidebar on route change so a tap on a link
  // doesn't leave a stale drawer open.
  useEffect(() => {
    setMobileOpen(false)
  }, [location.pathname])

  // R6 (2026-07-28): every route is wrapped in <RouteBoundary> so a
  // failed request or a render-time crash shows an error card with a
  // working "Try again" button instead of a blank page. Per-route (not
  // one boundary around <Routes>) so a broken page doesn't take the
  // sidebar and top bar down with it.
  const guarded = (element: React.ReactElement) => (
    <RouteBoundary>{element}</RouteBoundary>
  )

  return (
    <div className="min-h-screen flex">
      <Sidebar mobileOpen={mobileOpen} onClose={() => setMobileOpen(false)} />
      <div className={`flex-1 min-w-0 flex flex-col ${isDesktopApp ? 'desktop-backdrop' : ''}`}>
        <TopBar onMenuClick={() => setMobileOpen(true)} />
        <UpdateBanner />
        <main className="flex-1 min-w-0">
          <div className="mx-auto max-w-6xl px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
            <Routes>
              <Route path="/" element={guarded(<DashboardPage />)} />
              <Route path="/dashboard" element={<Navigate to="/" replace />} />
              <Route path="/models" element={<Navigate to="/models/chat" replace />} />
              <Route path="/models/chat" element={guarded(<FallbackPage />)} />
              <Route path="/models/fusion" element={guarded(<FusionPage />)} />
              <Route path="/models/embeddings" element={guarded(<EmbeddingsPage />)} />
              <Route path="/playground" element={guarded(<PlaygroundPage />)} />
              <Route path="/rag" element={guarded(<Suspense fallback={<div className="text-sm text-muted-foreground">Loading…</div>}><RagPage /></Suspense>)} />
              <Route path="/compression" element={guarded(<Suspense fallback={<div className="text-sm text-muted-foreground">Loading…</div>}><CompressionPage /></Suspense>)} />
              <Route path="/logs" element={guarded(<Suspense fallback={<div className="text-sm text-muted-foreground">Loading…</div>}><LogsBackupsPage /></Suspense>)} />
              <Route path="/keys" element={guarded(<KeysPage />)} />
              <Route path="/keys/paid" element={guarded(<PaidKeysPage />)} />
              <Route path="/orgs" element={guarded(<OrgsPage />)} />
              <Route path="/custom-providers" element={guarded(<CustomProvidersPage />)} />
              <Route path="/fallback" element={<Navigate to="/models/chat" replace />} />
              <Route path="/analytics" element={guarded(<AnalyticsPage />)} />
              <Route path="/requests" element={guarded(<RequestInspectorPage />)} />
              <Route path="/api-tokens" element={guarded(<ApiTokensPage />)} />
              <Route path="/embeddings/visualize" element={guarded(<EmbeddingVisualizerPage />)} />
              <Route path="/spending" element={guarded(<SpendingPage />)} />
              <Route path="/status" element={guarded(<StatusPage />)} />
              <Route path="/license" element={guarded(<LicensePage />)} />
              <Route path="/test" element={<Navigate to="/playground" replace />} />
              <Route path="/health" element={<Navigate to="/keys" replace />} />
              <Route path="*" element={guarded(<NotFoundPage />)} />
            </Routes>
          </div>
        </main>
      </div>
    </div>
  )
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <I18nProvider>
        <BrowserRouter basename={import.meta.env.BASE_URL}>
          <AuthGate>
            <ToastProvider>
              <CommandPalette />
              {/* R6 (2026-07-28): last-resort net. The per-route boundary
                  covers page content; this one covers the chrome around it
                  (top bar, sidebar, command palette). Without it, a throw
                  from a component mounted above the routes would blank the
                  whole app with no way back. */}
              <ErrorBoundary>
                <Shell />
              </ErrorBoundary>
            </ToastProvider>
          </AuthGate>
        </BrowserRouter>
      </I18nProvider>
    </QueryClientProvider>
  )
}

export default App
