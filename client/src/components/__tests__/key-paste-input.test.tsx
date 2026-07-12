import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { KeyPasteInput, type ProviderMatch } from '@/components/key-paste-input'

// Mock the apiFetch module so the detect call doesn't hit the network.
// Each test sets the mock's return value via mockResolvedValueOnce.
vi.mock('@/lib/api', () => ({
  apiFetch: vi.fn(),
}))

import { apiFetch } from '@/lib/api'

// RTL's automatic cleanup runs only when the test environment has globals
// enabled (`globals: true` in vitest config). We don't enable globals (we
// import everything from 'vitest' explicitly) so we clean up manually.
afterEach(() => {
  cleanup()
})

// A reusable QueryClient wrapper — useQuery needs a provider.
function renderWithQuery(ui: React.ReactNode) {
  const qc = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
    },
  })
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>)
}

const mockedFetch = vi.mocked(apiFetch)

beforeEach(() => {
  mockedFetch.mockReset()
  // Default safe response: an empty matches array. Individual tests override
  // with mockResolvedValueOnce. This guards against any test that triggers
  // a detect call without setting up the mock first (useQuery throws when
  // the queryFn returns undefined).
  mockedFetch.mockResolvedValue({ matches: [], probed: false })
})

describe('KeyPasteInput (A.1 client)', () => {
  it('renders the paste area with a placeholder', () => {
    renderWithQuery(<KeyPasteInput onConfirm={vi.fn()} />)
    const textarea = screen.getByPlaceholderText(/Paste any API key here/i)
    expect(textarea).toBeInTheDocument()
    expect(textarea.tagName).toBe('TEXTAREA')
  })

  it('calls /api/keys/detect when the user types a key (debounced)', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    mockedFetch.mockResolvedValueOnce({
      matches: [{
        platform: 'groq',
        label: 'Groq',
        confidence: 'high',
        reason: 'starts with "gsk_"',
        signupUrl: 'https://console.groq.com/keys',
      }],
      probed: false,
    })
    renderWithQuery(<KeyPasteInput onConfirm={onConfirm} />)
    const textarea = screen.getByPlaceholderText(/Paste any API key here/i)
    await user.type(textarea, 'gsk_abc1234567890abcdef1234567890abcdef1234567890abcdef')
    // debounce is 300ms
    await waitFor(() => {
      expect(mockedFetch).toHaveBeenCalledTimes(1)
    }, { timeout: 2000 })
    const call = mockedFetch.mock.calls[0]?.[0] as string
    expect(call).toContain('/api/keys/detect')
    expect(call).toContain('probe=1') // default probe=true
  })

  it('renders the top match with a confidence badge', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    mockedFetch.mockResolvedValueOnce({
      matches: [{
        platform: 'groq',
        label: 'Groq',
        confidence: 'high',
        reason: 'starts with "gsk_"',
        signupUrl: 'https://console.groq.com/keys',
      }],
      probed: false,
    })
    renderWithQuery(<KeyPasteInput onConfirm={onConfirm} />)
    const textarea = screen.getByPlaceholderText(/Paste any API key here/i)
    await user.type(textarea, 'gsk_abc1234567890abcdef1234567890abcdef1234567890abcdef')
    await waitFor(() => {
      expect(screen.getByText('Groq')).toBeInTheDocument()
    })
    expect(screen.getByText(/High confidence/)).toBeInTheDocument()
    expect(screen.getByText(/starts with "gsk_"/)).toBeInTheDocument()
  })

  it('fires onConfirm with the chosen match and the raw key when the user clicks "Use this"', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    const groqMatch: ProviderMatch = {
      platform: 'groq',
      label: 'Groq',
      confidence: 'high',
      reason: 'starts with "gsk_"',
      signupUrl: 'https://console.groq.com/keys',
    }
    mockedFetch.mockResolvedValueOnce({
      matches: [groqMatch],
      probed: false,
    })
    renderWithQuery(<KeyPasteInput onConfirm={onConfirm} />)
    await user.type(screen.getByPlaceholderText(/Paste any API key here/i), 'gsk_abc1234567890abcdef1234567890abcdef1234567890abcdef')
    const useButton = await screen.findByRole('button', { name: /use this/i })
    await user.click(useButton)
    expect(onConfirm).toHaveBeenCalledTimes(1)
    expect(onConfirm).toHaveBeenCalledWith(groqMatch, 'gsk_abc1234567890abcdef1234567890abcdef1234567890abcdef')
  })

  it('shows the unknown-provider banner when the detector returns no match', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    mockedFetch.mockResolvedValueOnce({
      matches: [{
        platform: 'unknown',
        label: 'Unknown provider',
        confidence: 'low',
        reason: 'no prefix match for "totally…"',
        signupUrl: '',
      }],
      probed: false,
    })
    renderWithQuery(<KeyPasteInput onConfirm={onConfirm} />)
    await user.type(screen.getByPlaceholderText(/Paste any API key here/i), 'totally-not-a-key')
    await waitFor(() => {
      expect(screen.getByText(/Couldn't auto-detect/i)).toBeInTheDocument()
    })
  })

  it('renders the "No key needed" badge for keyless providers', async () => {
    const user = userEvent.setup()
    const onConfirm = vi.fn()
    mockedFetch.mockResolvedValueOnce({
      matches: [{
        platform: 'kilo',
        label: 'Kilo Gateway (no key needed)',
        confidence: 'high',
        reason: 'registered keyless',
        signupUrl: 'https://app.kilo.ai',
        keyless: true,
      }],
      probed: false,
    })
    renderWithQuery(<KeyPasteInput onConfirm={onConfirm} />)
    await user.type(screen.getByPlaceholderText(/Paste any API key here/i), 'kilo-test-any-text')
    await waitFor(() => {
      expect(screen.getByText(/No key needed/)).toBeInTheDocument()
    })
  })

  it('does NOT fire a detect call when the input is too short', async () => {
    const user = userEvent.setup()
    renderWithQuery(<KeyPasteInput onConfirm={vi.fn()} />)
    await user.type(screen.getByPlaceholderText(/Paste any API key here/i), 'abc')
    // Wait past the debounce window.
    await new Promise((r) => setTimeout(r, 400))
    expect(mockedFetch).not.toHaveBeenCalled()
  })

  it('clears the textarea when the X button is clicked', async () => {
    const user = userEvent.setup()
    renderWithQuery(<KeyPasteInput onConfirm={vi.fn()} initialValue="gsk_abc1234567890abcdef1234567890abcdef1234567890abcdef" />)
    const textarea = screen.getByPlaceholderText(/Paste any API key here/i) as HTMLTextAreaElement
    expect(textarea.value).toMatch(/^gsk_/)
    const clearBtn = screen.getByRole('button', { name: /clear/i })
    await user.click(clearBtn)
    expect(textarea.value).toBe('')
  })
})
