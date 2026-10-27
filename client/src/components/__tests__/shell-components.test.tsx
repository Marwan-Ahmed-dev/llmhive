import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { I18nProvider } from '@/i18n'
import { ToastProvider, useToast } from '@/components/toast'
import { CommandPalette } from '@/components/command-palette'
import { Sidebar } from '@/components/sidebar'
import { LiveStats } from '@/components/live-stats'
import { AuthGate } from '@/components/auth-gate'

afterEach(() => cleanup())

// R7 (2026-07-28) — shell component tests.
//
// The dashboard shell (auth gate, sidebar, command palette, live stats,
// toasts) had zero test coverage even though every one of them is
// mounted app-wide. A regression in any of them breaks the whole UI,
// not just one page — exactly the kind of thing that should never
// reach production.
//
// These tests are deliberately behaviour-focused: they assert what the
// operator sees and can do, not implementation details.

// ── shared harness ───────────────────────────────────────────────────

function makeClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, throwOnError: false } },
  })
}

function renderShell(ui: React.ReactElement, { route = '/' }: { route?: string } = {}) {
  return render(
    <QueryClientProvider client={makeClient()}>
      <I18nProvider initialLocale="en">
        <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  )
}

// ── Toast ────────────────────────────────────────────────────────────

function ToastTrigger({ tone }: { tone: 'success' | 'error' | 'info' }) {
  const toast = useToast()
  return (
    <button
      onClick={() => {
        if (tone === 'success') toast.success('Saved', 'Your changes are live')
        else if (tone === 'error') toast.error('Failed', 'Upstream returned 502')
        else toast.info('Heads up', 'Catalog refresh scheduled')
      }}
    >
      trigger
    </button>
  )
}

describe('Toast', () => {
  it('renders a success toast with its title and description', async () => {
    const user = userEvent.setup()
    renderShell(
      <ToastProvider>
        <ToastTrigger tone="success" />
      </ToastProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'trigger' }))

    const toast = await screen.findByTestId('toast')
    expect(within(toast).getByText('Saved')).toBeInTheDocument()
    expect(within(toast).getByText('Your changes are live')).toBeInTheDocument()
    // A success toast is polite, not assertive.
    expect(toast).toHaveAttribute('role', 'status')
  })

  it('renders an error toast as an assertive alert', async () => {
    const user = userEvent.setup()
    renderShell(
      <ToastProvider>
        <ToastTrigger tone="error" />
      </ToastProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'trigger' }))

    const toast = await screen.findByTestId('toast')
    expect(toast).toHaveAttribute('role', 'alert')
    expect(within(toast).getByText('Failed')).toBeInTheDocument()
    expect(within(toast).getByText('Upstream returned 502')).toBeInTheDocument()
  })

  it('stacks multiple toasts', async () => {
    const user = userEvent.setup()
    renderShell(
      <ToastProvider>
        <ToastTrigger tone="info" />
      </ToastProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'trigger' }))
    await user.click(screen.getByRole('button', { name: 'trigger' }))
    await waitFor(() => expect(screen.getAllByTestId('toast')).toHaveLength(2))
  })

  it('dismisses a toast when the close button is clicked', async () => {
    const user = userEvent.setup()
    renderShell(
      <ToastProvider>
        <ToastTrigger tone="info" />
      </ToastProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'trigger' }))
    await screen.findByTestId('toast')

    await user.click(screen.getByRole('button', { name: 'Dismiss notification' }))
    await waitFor(() => expect(screen.queryByTestId('toast')).not.toBeInTheDocument())
  })

  it('useToast throws when used outside the provider', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(() => render(<ToastTrigger tone="info" />)).toThrow(/ToastProvider/)
    } finally {
      spy.mockRestore()
    }
  })
})

// ── CommandPalette ───────────────────────────────────────────────────

describe('CommandPalette', () => {
  it('is closed until the Cmd/Ctrl+K shortcut is pressed', async () => {
    const user = userEvent.setup()
    renderShell(<CommandPalette />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    await user.keyboard('{Control>}k{/Control}')
    expect(await screen.findByRole('dialog', { name: 'Command palette' })).toBeInTheDocument()
  })

  it('filters the item list as you type', async () => {
    const user = userEvent.setup()
    renderShell(<CommandPalette />)
    await user.keyboard('{Control>}k{/Control}')
    await screen.findByRole('dialog')

    const input = screen.getByTestId('command-palette-input')
    await user.type(input, 'playground')

    // The Playground page is a match; the Dashboard is not.
    expect(screen.getByTestId('command-item-p-playground')).toBeInTheDocument()
    expect(screen.queryByTestId('command-item-p-dashboard')).not.toBeInTheDocument()
  })

  it('shows a no-matches message when the filter excludes everything', async () => {
    const user = userEvent.setup()
    renderShell(<CommandPalette />)
    await user.keyboard('{Control>}k{/Control}')
    await screen.findByRole('dialog')

    await user.type(screen.getByTestId('command-palette-input'), 'zzzzznotathing')
    expect(screen.getByText(/No matches for/i)).toBeInTheDocument()
  })

  it('closes on Escape', async () => {
    const user = userEvent.setup()
    renderShell(<CommandPalette />)
    await user.keyboard('{Control>}k{/Control}')
    await screen.findByRole('dialog')

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('selects an item with Enter and closes the palette', async () => {
    const user = userEvent.setup()
    renderShell(<CommandPalette />)
    await user.keyboard('{Control>}k{/Control}')
    await screen.findByRole('dialog')

    await user.type(screen.getByTestId('command-palette-input'), 'playground')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('marks the first option as selected', async () => {
    const user = userEvent.setup()
    renderShell(<CommandPalette />)
    await user.keyboard('{Control>}k{/Control}')
    await screen.findByRole('dialog')

    const options = screen.getAllByRole('option')
    expect(options[0]).toHaveAttribute('aria-selected', 'true')
  })
})

// ── Sidebar ──────────────────────────────────────────────────────────

describe('Sidebar', () => {
  it('renders the primary navigation landmark with the main items', () => {
    renderShell(<Sidebar mobileOpen={false} onClose={vi.fn()} />)
    const nav = screen.getByRole('navigation', { name: 'Primary navigation' })
    expect(nav).toBeInTheDocument()
    // Exact names: the sidebar has both "Keys" and "Paid Keys".
    expect(within(nav).getByRole('link', { name: 'Dashboard' })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Keys' })).toBeInTheDocument()
    expect(within(nav).getByRole('link', { name: 'Playground' })).toBeInTheDocument()
  })

  it('closes the mobile drawer when Escape is pressed', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    renderShell(<Sidebar mobileOpen={true} onClose={onClose} />)

    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not listen for Escape while the drawer is closed', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    renderShell(<Sidebar mobileOpen={false} onClose={onClose} />)

    await user.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('exposes a close button for the mobile drawer', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    renderShell(<Sidebar mobileOpen={true} onClose={onClose} />)

    await user.click(screen.getByRole('button', { name: 'Close navigation' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('marks the current route as the active nav item', () => {
    renderShell(<Sidebar mobileOpen={false} onClose={vi.fn()} />, { route: '/playground' })
    const link = screen.getByRole('link', { name: 'Playground' })
    // NavLink adds aria-current="page" to the active link.
    expect(link).toHaveAttribute('aria-current', 'page')
  })
})

// ── AuthGate ─────────────────────────────────────────────────────────

describe('AuthGate', () => {
  afterEach(() => {
    localStorage.clear()
  })

  async function mockAuthStatus(response: unknown | Error) {
    const api = await import('@/lib/api')
    const spy = vi.spyOn(api, 'apiFetch')
    if (response instanceof Error) spy.mockRejectedValue(response)
    else spy.mockResolvedValue(response)
    return { api, spy }
  }

  it('renders the children when the session is already authenticated', async () => {
    const { spy } = await mockAuthStatus({ needsSetup: false, authenticated: true })
    try {
      renderShell(
        <AuthGate>
          <div>dashboard content</div>
        </AuthGate>,
      )
      expect(await screen.findByText('dashboard content')).toBeInTheDocument()
    } finally {
      spy.mockRestore()
    }
  })

  it('renders the login form when there is no session', async () => {
    const { spy } = await mockAuthStatus({ needsSetup: false, authenticated: false })
    try {
      renderShell(
        <AuthGate>
          <div>dashboard content</div>
        </AuthGate>,
      )
      await waitFor(() => expect(screen.getByLabelText('Email')).toBeInTheDocument())
      expect(screen.getByLabelText('Password')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
      expect(screen.queryByText('dashboard content')).not.toBeInTheDocument()
    } finally {
      spy.mockRestore()
    }
  })

  it('renders the setup form on a fresh install', async () => {
    const { spy } = await mockAuthStatus({ needsSetup: true, authenticated: false })
    try {
      renderShell(
        <AuthGate>
          <div>dashboard content</div>
        </AuthGate>,
      )
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Create account' })).toBeInTheDocument(),
      )
      expect(screen.queryByRole('button', { name: 'Sign in' })).not.toBeInTheDocument()
    } finally {
      spy.mockRestore()
    }
  })

  it('shows the server-unreachable notice when the status check fails', async () => {
    const { spy } = await mockAuthStatus(new Error('502 Bad Gateway'))
    try {
      renderShell(
        <AuthGate>
          <div>dashboard content</div>
        </AuthGate>,
      )
      // The gate must NOT throw (it sits above the route boundary) and
      // must show its own notice instead of a generic error card.
      await waitFor(() => expect(screen.getByText(/npm run dev/)).toBeInTheDocument())
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(screen.queryByText('dashboard content')).not.toBeInTheDocument()
    } finally {
      spy.mockRestore()
    }
  })

  it('shows the server error message when login fails', async () => {
    const { api, spy } = await mockAuthStatus({ needsSetup: false, authenticated: false })
    spy.mockImplementation(async (path: string) => {
      if (path === '/api/auth/status') return { needsSetup: false, authenticated: false }
      throw new Error('Invalid credentials')
    })
    const user = userEvent.setup()
    try {
      renderShell(
        <AuthGate>
          <div>dashboard content</div>
        </AuthGate>,
      )
      await waitFor(() => expect(screen.getByLabelText('Email')).toBeInTheDocument())
      await user.type(screen.getByLabelText('Email'), 'a@b.com')
      await user.type(screen.getByLabelText('Password'), 'wrongpass')
      await user.click(screen.getByRole('button', { name: 'Sign in' }))
      expect(await screen.findByText('Invalid credentials')).toBeInTheDocument()
    } finally {
      spy.mockRestore()
      void api
    }
  })
})

// ── LiveStats ────────────────────────────────────────────────────────

describe('LiveStats', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('renders nothing when there is no session token', async () => {
    const { apiFetch } = await import('@/lib/api')
    const spy = vi.spyOn(await import('@/lib/api'), 'apiFetch').mockResolvedValue({
      inflight: 0,
      cache: { rows: 0, hits: 0, misses: 0, hitRate: 0 },
      timestamp: new Date().toISOString(),
    })
    try {
      renderShell(<LiveStats />)
      await waitFor(() => expect(spy).not.toHaveBeenCalled())
      expect(screen.queryByTestId('live-stats')).not.toBeInTheDocument()
    } finally {
      spy.mockRestore()
      void apiFetch
    }
  })

  it('renders the inflight count and cache hit rate when signed in', async () => {
    const api = await import('@/lib/api')
    api.setToken('test-token')
    const spy = vi.spyOn(api, 'apiFetch').mockResolvedValue({
      inflight: 3,
      cache: { rows: 42, hits: 21, misses: 21, hitRate: 0.5 },
      timestamp: new Date().toISOString(),
    })
    try {
      renderShell(<LiveStats />)
      const el = await screen.findByTestId('live-stats')
      expect(el).toHaveTextContent('3')
      expect(el).toHaveTextContent('50%')
      expect(el).toHaveTextContent('42')
    } finally {
      spy.mockRestore()
      api.clearToken()
    }
  })

  it('degrades to no indicator when the request fails', async () => {
    const api = await import('@/lib/api')
    api.setToken('test-token')
    const spy = vi.spyOn(api, 'apiFetch').mockRejectedValue(new Error('502'))
    try {
      renderShell(<LiveStats />)
      // The component must NOT throw (it sits above the route boundary)
      // and must not render a broken indicator.
      await waitFor(() => expect(spy).toHaveBeenCalled())
      expect(screen.queryByTestId('live-stats')).not.toBeInTheDocument()
    } finally {
      spy.mockRestore()
      api.clearToken()
    }
  })
})
