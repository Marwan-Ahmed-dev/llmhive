import { Component, Suspense, type ErrorInfo, type ReactNode } from 'react'
import { QueryErrorResetBoundary } from '@tanstack/react-query'
import { PageError } from '@/components/page-error'
import { PageLoading } from '@/components/page-loading'

/**
 * R6 (2026-07-28) — ErrorBoundary + RouteBoundary.
 *
 * The dashboard had 75 `useQuery` calls and not one `throwOnError`.
 * A failed fetch therefore rendered `undefined` data into the page: in
 * the best case a blank screen, in the worst case a TypeError that
 * unmounted the whole React tree with no UI at all.
 *
 * How the layers fit together (React Query v5 API):
 *
 *   - `useQuery` with `throwOnError: true` THROWS the error during
 *     render (`useBaseQuery.js` → `throw result.error`). That throw is
 *     an ordinary React render error, so a plain class boundary
 *     catches it — v5 has no `QueryErrorBoundary` component (that was
 *     removed in v5; only the v4 API had one).
 *   - `QueryErrorResetBoundary` supplies the "clear the cached error
 *     so the query re-fetches" mechanism. Without it, retrying would
 *     immediately re-throw the same cached error.
 *   - `Suspense` covers the lazy-loading case with a shared skeleton.
 *
 * `RouteBoundary` composes all three, and every route element in
 * `App.tsx` is wrapped in it.
 */

interface ErrorBoundaryProps {
  children: ReactNode
  /** Custom fallback. Receives the error and a reset callback. */
  fallback?: (error: Error, reset: () => void) => ReactNode
  /**
   * Called when the boundary resets. `RouteBoundary` passes React
   * Query's `reset` here so a cached query error is cleared and the
   * query re-runs on the next render.
   */
  onReset?: () => void
}

interface ErrorBoundaryState {
  error: Error | null
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    // Log with the component stack so the operator can tell which page
    // blew up. console.error is what React's default boundary uses too,
    // so this doesn't add noise to the browser console.
    console.error('[ui] render error caught by ErrorBoundary:', error, info.componentStack)
  }

  reset = () => {
    // Clear React Query's cached error FIRST: the child re-renders
    // immediately after setState, and `getHasError` only stops throwing
    // once the reset boundary has been reset.
    this.props.onReset?.()
    this.setState({ error: null })
  }

  render() {
    const { error } = this.state
    if (error) {
      if (this.props.fallback) return this.props.fallback(error, this.reset)
      return <PageError error={error} onRetry={this.reset} />
    }
    return this.props.children
  }
}

export function RouteBoundary({ children }: { children: ReactNode }) {
  return (
    <QueryErrorResetBoundary>
      {({ reset }) => (
        <ErrorBoundary onReset={reset}>
          <Suspense fallback={<PageLoading />}>{children}</Suspense>
        </ErrorBoundary>
      )}
    </QueryErrorResetBoundary>
  )
}
