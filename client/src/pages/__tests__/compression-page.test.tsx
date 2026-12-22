import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@/i18n'
import CompressionPage from '@/pages/CompressionPage'

function makeResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderCompressionPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, throwOnError: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider initialLocale="en">
        <CompressionPage />
      </I18nProvider>
    </QueryClientProvider>,
  )
}

describe('CompressionPage', () => {
  const fetchSpy = vi.fn()

  beforeEach(() => {
    fetchSpy.mockReset()
    vi.stubGlobal('fetch', fetchSpy)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('renders compression and cache stats and triggers preview POST', async () => {
    const user = userEvent.setup()
    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/settings/compression') {
        return makeResponse({
          mode: 'safe',
          engines: { 'whitespace-normalizer': true },
          minFidelity: 0.9,
          minSavingsChars: 24,
          maxToolOutputChars: 4000,
        })
      }
      if (url === '/api/compression/stats') {
        return makeResponse({
          requestsInspected: 20,
          requestsCompressed: 12,
          discardedFidelity: 1,
          discardedMinSavings: 7,
          totalCharsBefore: 10000,
          totalCharsAfter: 7200,
          totalTokensSaved: 700,
        })
      }
      if (url === '/api/cache/stats') {
        return makeResponse({
          entries: 8,
          totalHits: 15,
          estimatedTokensSaved: 4200,
          config: { enabled: true, ttlSeconds: 3600, maxEntries: 1000 },
        })
      }
      if (url === '/api/compression/preview' && init?.method === 'POST') {
        return makeResponse({
          applied: true,
          charsBefore: 120,
          charsAfter: 80,
          charsSaved: 40,
          estimatedTokensSaved: 10,
          fidelityScore: 0.98,
          messages: [{ role: 'user', content: 'compressed output' }],
        })
      }
      return makeResponse({})
    })

    renderCompressionPage()

    await waitFor(() => {
      expect(screen.getByText('700')).toBeTruthy()
      expect(screen.getByText('12 / 20')).toBeTruthy()
      expect(screen.getByText('4200')).toBeTruthy()
    })

    await user.click(screen.getByRole('button', { name: 'Run preview' }))

    await waitFor(() => {
      const postCall = fetchSpy.mock.calls.find(
        ([u, init]) => String(u) === '/api/compression/preview' && (init as RequestInit | undefined)?.method === 'POST',
      )
      expect(postCall).toBeDefined()
      expect(screen.getByText('compressed output')).toBeTruthy()
      expect(screen.getByText(/fidelity: 0\.98/)).toBeTruthy()
    })
  })
})
