import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { KeyHealthBadge, KEY_STATUS_DOT } from '@/components/key-health-badge'

afterEach(() => cleanup())

// Phase A.2 (2026-07-12): KeyHealthBadge tests. The component renders
// the count breakdown for a provider group and is clickable per-status
// to act as a filter. The "all" mode (no active filter) is the default.

describe('KeyHealthBadge', () => {
  it('renders "no keys" when all counts are zero', () => {
    render(<KeyHealthBadge counts={{ healthy: 0, rateLimited: 0, invalid: 0, error: 0, unknown: 0 }} />)
    expect(screen.getByText(/no keys/i)).toBeInTheDocument()
  })

  it('renders one segment per non-zero status', () => {
    render(
      <KeyHealthBadge
        counts={{ healthy: 3, rateLimited: 1, invalid: 0, error: 0, unknown: 2 }}
      />,
    )
    expect(screen.getByText(/3/)).toBeInTheDocument()
    expect(screen.getByText(/1/)).toBeInTheDocument()
    expect(screen.getByText(/2/)).toBeInTheDocument()
    // Invalid and error are zero — they should not be in the DOM.
    expect(screen.queryByLabelText(/invalid/i)).not.toBeInTheDocument()
  })

  it('uses the canonical status colors', () => {
    expect(KEY_STATUS_DOT.healthy).toBe('bg-emerald-500')
    expect(KEY_STATUS_DOT.rate_limited).toBe('bg-amber-500')
    expect(KEY_STATUS_DOT.invalid).toBe('bg-rose-500')
    expect(KEY_STATUS_DOT.error).toBe('bg-rose-500')
    expect(KEY_STATUS_DOT.unknown).toContain('muted-foreground')
  })

  it('fires onFilterChange when a segment is clicked, and the parent re-renders show the pill as pressed', async () => {
    const onFilterChange = vi.fn()
    const user = userEvent.setup()
    const counts = { healthy: 1, rateLimited: 0, invalid: 0, error: 0, unknown: 0 }
    const { rerender } = render(
      <KeyHealthBadge counts={counts} onFilterChange={onFilterChange} />,
    )
    const pill = screen.getByRole('button', { name: /1 healthy/i })
    expect(pill).toHaveAttribute('aria-pressed', 'false')
    await user.click(pill)
    expect(onFilterChange).toHaveBeenCalledWith('healthy')
    rerender(<KeyHealthBadge counts={counts} activeFilter="healthy" onFilterChange={onFilterChange} />)
    expect(screen.getByRole('button', { name: /1 healthy/i })).toHaveAttribute('aria-pressed', 'true')
  })
})
