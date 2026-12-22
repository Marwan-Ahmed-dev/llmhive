// Sidebar — primary navigation for the llmhive dashboard.
//
// Layout: fixed-width left column on desktop (260px), slide-in drawer
// on mobile. Each nav item is a NavLink with an icon, a label, and an
// active-state ring. The sidebar also exposes a "Command-K" hint at
// the bottom so new users can discover the keyboard shortcut.
//
// On desktop, collapsing is not yet wired — the sidebar is always
// expanded. Mobile uses a backdrop + slide-in to mimic the desktop
// pattern without taking up layout space.

import { useEffect } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import {
  LayoutDashboard,
  KeyRound,
  CreditCard,
  FlaskConical,
  Network,
  BarChart3,
  Users,
  ServerCog,
  BookOpen,
  Sparkles,
  Terminal,
  Command,
  X,
} from 'lucide-react'
import { useI18n } from '@/i18n'
import { cn } from '@/lib/utils'

interface SidebarProps {
  mobileOpen: boolean
  onClose: () => void
}

interface NavItemDef {
  to: string
  label: string
  icon: React.ComponentType<{ className?: string }>
  // Optional matcher so child routes (e.g. /models/chat, /models/fusion)
  // highlight the same sidebar item.
  matchPrefix?: string
  group: 'main' | 'config'
}

export function Sidebar({ mobileOpen, onClose }: SidebarProps) {
  const { t } = useI18n()
  const navigate = useNavigate()

  // The navigation surface for the dashboard. Order matters: the
  // first item is the home (Dashboard), the next three are the daily
  // drivers (Models, Playground, Keys), then config/analytics.
  const items: NavItemDef[] = [
    { to: '/', label: t('nav.dashboard'), icon: LayoutDashboard, group: 'main' },
    { to: '/models/chat', label: t('nav.models'), icon: Network, matchPrefix: '/models', group: 'main' },
    { to: '/playground', label: t('nav.playground'), icon: FlaskConical, group: 'main' },
    { to: '/rag', label: t('nav.rag'), icon: BookOpen, group: 'main' },
    { to: '/compression', label: t('nav.compression'), icon: Sparkles, group: 'main' },
    { to: '/keys', label: t('nav.keys'), icon: KeyRound, group: 'main', matchPrefix: '/keys' },
    { to: '/keys/paid', label: t('nav.paidKeys'), icon: CreditCard, group: 'main' },
    { to: '/analytics', label: t('nav.analytics'), icon: BarChart3, group: 'main' },
    { to: '/logs', label: t('nav.logs'), icon: Terminal, group: 'config' },
    { to: '/orgs', label: t('nav.orgs'), icon: Users, group: 'config' },
    { to: '/custom-providers', label: t('nav.customProviders'), icon: ServerCog, group: 'config' },
  ]

  // Close the mobile drawer on Escape — the same affordance every
  // native menu has.
  useEffect(() => {
    if (!mobileOpen) return
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mobileOpen, onClose])

  return (
    <>
      {/* Mobile backdrop. Click to dismiss. The transition is
          CSS-only so it doesn't trigger re-renders on the page. */}
      <div
        className={cn(
          'fixed inset-0 z-40 bg-foreground/30 backdrop-blur-sm md:hidden transition-opacity',
          mobileOpen ? 'opacity-100' : 'opacity-0 pointer-events-none',
        )}
        onClick={onClose}
        aria-hidden
      />
      <aside
        className={cn(
          'fixed md:sticky top-0 md:top-0 start-0 z-50 md:z-20 h-screen w-64 shrink-0 border-e bg-sidebar text-sidebar-foreground',
          'flex flex-col transition-transform duration-200 ease-out',
          mobileOpen ? 'translate-x-0' : 'max-md:ltr:-translate-x-full max-md:rtl:translate-x-full md:translate-x-0',
        )}
        // R7 (2026-07-28): `<aside>` maps to the `complementary` landmark.
        // Labelling it "Primary navigation" was misleading — the
        // navigation landmark is the <nav> inside. Now the aside is
        // labelled "Sidebar" and the nav carries the navigation name.
        aria-label="Sidebar"
      >
        {/* Brand row + mobile close button. On desktop the brand is
            in the top bar instead, so the sidebar just shows it as a
            logo + wordmark. */}
        <div className="flex items-center justify-between px-4 h-14 border-b border-sidebar-border">
          <div className="flex items-center gap-2.5">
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
            <span className="font-semibold tracking-tight text-[15px]">llmhive</span>
          </div>
          <button
            onClick={onClose}
            className="md:hidden grid place-items-center size-8 rounded-md hover:bg-sidebar-accent text-sidebar-foreground/70 hover:text-sidebar-foreground transition-colors"
            aria-label="Close navigation"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Scrollable nav area. scrollbar-thin trims the scrollbar so
            it doesn't shout at the user. */}
        <nav
          className="flex-1 overflow-y-auto scrollbar-thin px-3 py-4 space-y-6"
          aria-label="Primary navigation"
        >
          {(['main', 'config'] as const).map((group) => {
            const groupItems = items.filter((i) => i.group === group)
            if (groupItems.length === 0) return null
            return (
              <div key={group}>
                <p className="px-2 mb-1.5 text-[11px] font-medium uppercase tracking-wider text-sidebar-foreground/50">
                  {group === 'main' ? t('sidebar.workflow') : t('sidebar.config')}
                </p>
                <ul className="space-y-0.5">
                  {groupItems.map((item) => (
                    <li key={item.to}>
                      <NavLink
                        to={item.to}
                        end={item.to === '/'}
                        className={({ isActive }) =>
                          cn(
                            'nav-item group flex items-center gap-3 rounded-lg px-2.5 py-2 text-sm',
                            isActive || (item.matchPrefix && window.location.pathname.startsWith(item.matchPrefix))
                              ? 'bg-sidebar-accent text-sidebar-accent-foreground font-medium'
                              : 'text-sidebar-foreground/75 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground',
                          )
                        }
                      >
                        {({ isActive }) => (
                          <>
                            <item.icon
                              className={cn(
                                'size-4 shrink-0 transition-colors',
                                isActive ? 'text-sidebar-primary' : 'text-sidebar-foreground/55 group-hover:text-sidebar-foreground/80',
                              )}
                            />
                            <span className="truncate">{item.label}</span>
                          </>
                        )}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            )
          })}
        </nav>

        {/* Footer: command-K hint. Clicking opens the palette. The
            hint teaches the keyboard shortcut without taking
            attention from the items above. */}
        <div className="px-3 pb-4">
          <button
            onClick={() => {
              // The CommandPalette listens at the document level; dispatch
              // the same shortcut synthetically. This is the same shape
              // every Linear/Notion-style sidebar uses.
              window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }))
              // Fallback: navigate to /playground if the palette isn't
              // mounted yet (shouldn't happen, but defensive).
              setTimeout(() => navigate('/playground'), 50)
            }}
            className="nav-item w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs text-sidebar-foreground/60 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground transition-colors"
          >
            <Command className="size-3.5" />
            <span>{t('sidebar.searchHint')}</span>
            <kbd className="ms-auto font-mono text-[10px] px-1.5 py-0.5 rounded border border-sidebar-border bg-sidebar text-sidebar-foreground/70">
              ⌘K
            </kbd>
          </button>
        </div>
      </aside>
    </>
  )
}
