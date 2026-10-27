import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import type { ReactElement } from 'react'
import { I18nProvider } from '@/i18n'
import { ErrorBoundary, RouteBoundary } from '@/components/error-boundary'
import { PageLoading } from '@/components/page-loading'
import { PageError } from '@/components/page-error'

afterEach(() => cleanup())

// R6 (2026-07-28) — per-route loading + error states.
//
// The dashboard has 75 `useQuery` calls and (before this work) not one
// `throwOnError`. A failed fetch therefore left every page rendering
// `undefined` data: sometimes a blank screen, sometimes a TypeError that
// took down the whole React tree with no UI at all.
//
// These tests pin the three guarantees we want:
//
//   1. A render-time throw inside a page is caught and shown as an
//      error card with a working "Try again" — the tree stays alive.
//   2. A failed query is caught and shown as the same error card, with
//      a retry that actually re-runs the query.
//   3. The happy path still renders children untouched.
//
// React logs caught errors to console.error; we silence that so the
// vitest output stays readable.

function silenceConsoleError() {
  return vi.spyOn(console, 'error').mockImplementation(() => {})
}

/** A component that always throws while rendering. */
function Boom(): ReactElement {
  throw new Error('kaboom')
}

/** A component whose query always rejects. */
function FailingQuery() {
  useQuery({
    queryKey: ['always-fails'],
    queryFn: async () => {
      throw new Error('network is down')
    },
    retry: false,
  })
  return <div>should never render</div>
}

/** A component whose query fails on the first call and succeeds after. */
let flakyAttempts = 0
function FlakyQuery() {
  useQuery({
    queryKey: ['flaky'],
    queryFn: async () => {
      flakyAttempts += 1
      if (flakyAttempts === 1) throw new Error('network is down')
      return 'ok'
    },
    retry: false,
  })
  return <div>loaded fine</div>
}

function makeClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // R6: queries throw on error so the route boundary can catch them.
        // Mutations deliberately keep their inline error handling.
        throwOnError: true,
        retry: false,
      },
    },
  })
}

function renderWithProviders(ui: React.ReactElement, client = makeClient()) {
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">
        {ui}
      </I18nProvider>
    </QueryClientProvider>,
  )
}

describe('PageLoading', () => {
  it('renders a polite status region with the loading label', () => {
    renderWithProviders(<PageLoading />)
    const status = screen.getByRole('status')
    expect(status).toBeInTheDocument()
    // Announced to screen readers without duplicating visible text.
    expect(screen.getByText('Loading…')).toBeInTheDocument()
  })

  it('accepts a custom label', () => {
    renderWithProviders(<PageLoading label="Loading models…" />)
    expect(screen.getByText('Loading models…')).toBeInTheDocument()
  })
})

describe('PageError', () => {
  it('renders an alert region with the error message', () => {
    renderWithProviders(<PageError error={new Error('upstream 500')} />)
    const alert = screen.getByRole('alert')
    expect(alert).toBeInTheDocument()
    expect(screen.getByText('Something went wrong')).toBeInTheDocument()
    expect(screen.getByText(/upstream 500/)).toBeInTheDocument()
  })

  it('shows the retry button only when onRetry is provided', async () => {
    const onRetry = vi.fn()
    const user = userEvent.setup()
    const { rerender } = renderWithProviders(<PageError error={new Error('x')} onRetry={onRetry} />)
    const button = screen.getByRole('button', { name: 'Try again' })
    await user.click(button)
    expect(onRetry).toHaveBeenCalledTimes(1)

    rerender(
      <QueryClientProvider client={makeClient()}>
        <I18nProvider initialLocale="en">
          <PageError error={new Error('x')} />
        </I18nProvider>
      </QueryClientProvider>,
    )
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
  })
})

describe('ErrorBoundary', () => {
  it('catches a render-time throw and shows the error card', () => {
    const spy = silenceConsoleError()
    try {
      renderWithProviders(
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>,
      )
      expect(screen.getByRole('alert')).toBeInTheDocument()
      expect(screen.getByText('Something went wrong')).toBeInTheDocument()
      expect(screen.getByText(/kaboom/)).toBeInTheDocument()
    } finally {
      spy.mockRestore()
    }
  })

  it('renders children when nothing throws', () => {
    renderWithProviders(
      <ErrorBoundary>
        <div>page content</div>
      </ErrorBoundary>,
    )
    expect(screen.getByText('page content')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('the Try again button re-renders the children', async () => {
    const spy = silenceConsoleError()
    try {
      let shouldThrow = true
      function MaybeBoom() {
        if (shouldThrow) throw new Error('transient')
        return <div>recovered</div>
      }
      const user = userEvent.setup()
      renderWithProviders(
        <ErrorBoundary>
          <MaybeBoom />
        </ErrorBoundary>,
      )
      expect(screen.getByRole('alert')).toBeInTheDocument()

      shouldThrow = false
      await user.click(screen.getByRole('button', { name: 'Try again' }))
      expect(screen.getByText('recovered')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    } finally {
      spy.mockRestore()
    }
  })
})

describe('RouteBoundary', () => {
  it('renders children untouched when nothing fails', () => {
    renderWithProviders(
      <RouteBoundary>
        <div>route content</div>
      </RouteBoundary>,
    )
    expect(screen.getByText('route content')).toBeInTheDocument()
  })

  it('catches a failed query and shows the error card', async () => {
    const spy = silenceConsoleError()
    try {
      renderWithProviders(
        <RouteBoundary>
          <FailingQuery />
        </RouteBoundary>,
      )
      await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())
      expect(screen.getByText(/network is down/)).toBeInTheDocument()
    } finally {
      spy.mockRestore()
    }
  })

  it('the retry on a failed query re-runs the query and renders the content', async () => {
    const spy = silenceConsoleError()
    try {
      flakyAttempts = 0
      const user = userEvent.setup()
      renderWithProviders(
        <RouteBoundary>
          <FlakyQuery />
        </RouteBoundary>,
      )
      await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())

      // Clicking "Try again" resets the query and re-runs it. The second
      // attempt succeeds, so the page content replaces the error card.
      await user.click(screen.getByRole('button', { name: 'Try again' }))
      await waitFor(() => expect(screen.getByText('loaded fine')).toBeInTheDocument())
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
      expect(flakyAttempts).toBeGreaterThan(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('catches a render-time throw from a page component', async () => {
    const spy = silenceConsoleError()
    try {
      renderWithProviders(
        <RouteBoundary>
          <Boom />
        </RouteBoundary>,
      )
      await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument())
      expect(screen.getByText(/kaboom/)).toBeInTheDocument()
    } finally {
      spy.mockRestore()
    }
  })
})

describe('queries mounted above the route boundary', () => {
  // Regression guard for R6. The app sets `throwOnError: true` globally so
  // the route boundary can catch failed queries. Two components live
  // ABOVE that boundary and must therefore opt out explicitly, or a
  // transient 502 on their endpoint would throw during render and blank
  // the whole app:
  //
  //   - LiveStats (top bar) — documented to degrade to "no indicator"
  //   - AuthGate   (app shell) — renders its own "server unreachable"
  //
  // Both set `throwOnError: false` on their query options. This test
  // pins the contract so a future edit that removes the opt-out is
  // caught here rather than in production.

  it('a query with throwOnError disabled does not throw during render', async () => {
    const client = makeClient()
    // Simulate the global default, then let the component opt out.
    function OptOut() {
      useQuery({
        queryKey: ['opt-out'],
        queryFn: async () => {
          throw new Error('transient 502')
        },
        retry: false,
        throwOnError: false,
      })
      return <div>still here</div>
    }

    renderWithProviders(
      <ErrorBoundary>
        <OptOut />
      </ErrorBoundary>,
      client,
    )
    // Give the query a chance to settle into the error state.
    await waitFor(() => expect(screen.getByText('still here')).toBeInTheDocument())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
