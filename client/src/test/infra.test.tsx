import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'

// R7 (2026-07-12) — smoke test for the client test infrastructure.
// If this passes, vitest + jsdom + @testing-library/react + jest-dom
// matchers are all wired correctly. If it fails, the test infra itself
// is broken and the real component tests won't run.

describe('client test infra (R7)', () => {
  it('renders a heading and matches it with jest-dom matchers', () => {
    render(<h1>Hello, llmhive</h1>)
    const heading = screen.getByRole('heading', { name: /hello, llmhive/i })
    expect(heading).toBeInTheDocument()
    expect(heading).toHaveTextContent('Hello, llmhive')
  })
})
