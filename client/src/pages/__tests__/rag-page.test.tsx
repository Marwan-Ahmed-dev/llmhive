import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@/i18n'
import RagPage from '@/pages/RagPage'

function makeResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderRagPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, throwOnError: false } },
  })
  return render(
    <QueryClientProvider client={qc}>
      <I18nProvider initialLocale="en">
        <RagPage />
      </I18nProvider>
    </QueryClientProvider>,
  )
}

describe('RagPage', () => {
  const fetchSpy = vi.fn()

  beforeEach(() => {
    fetchSpy.mockReset()
    vi.stubGlobal('fetch', fetchSpy)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  it('loads indexed documents and posts { name, content } when indexing a document', async () => {
    const user = userEvent.setup()
    fetchSpy.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/settings/api-key') {
        return makeResponse({ apiKey: 'freellmapi-test-key' })
      }
      if (url === '/v1/rag/documents' && (!init?.method || init.method === 'GET')) {
        return makeResponse({
          documents: [{ id: 1, name: 'Architecture Notes', chunk_count: 3, created_at: '2026-12-21T00:00:00Z' }],
        })
      }
      if (url === '/v1/rag/documents' && init?.method === 'POST') {
        return makeResponse({ id: 2, name: 'Ops Runbook', chunkCount: 1 }, 201)
      }
      if (url === '/v1/rag/answer' && init?.method === 'POST') {
        return makeResponse({ answer: 'Grounded answer text', citations: [{ title: 'Source 1', url: 'https://example.com' }] })
      }
      return makeResponse({})
    })

    renderRagPage()

    await waitFor(() => {
      expect(screen.getByText('Architecture Notes')).toBeTruthy()
      expect(screen.getByText('3 chunks')).toBeTruthy()
    })

    await user.type(screen.getByPlaceholderText('Runbook notes'), 'Ops Runbook')
    await user.type(screen.getByPlaceholderText('Paste text or notes to chunk and embed…'), 'Restart service safely.')
    await user.click(screen.getByRole('button', { name: 'Index' }))

    await waitFor(() => {
      const postCall = fetchSpy.mock.calls.find(
        ([u, init]) => String(u) === '/v1/rag/documents' && (init as RequestInit | undefined)?.method === 'POST',
      )
      expect(postCall).toBeDefined()
      const payload = JSON.parse(String((postCall![1] as RequestInit).body))
      expect(payload).toEqual({ name: 'Ops Runbook', content: 'Restart service safely.' })
    })

    await user.type(screen.getByPlaceholderText('Ask a question to search the web with citations…'), 'What is llmhive?')
    await user.click(screen.getByRole('button', { name: 'Ask web' }))

    await waitFor(() => {
      const webCall = fetchSpy.mock.calls.find(
        ([u, init]) => String(u) === '/v1/rag/answer' && (init as RequestInit | undefined)?.method === 'POST',
      )
      expect(webCall).toBeDefined()
      const payload = JSON.parse(String((webCall![1] as RequestInit).body))
      expect(payload).toEqual({ question: 'What is llmhive?' })
      expect(screen.getByText('Grounded answer text')).toBeTruthy()
    })
  })
})
