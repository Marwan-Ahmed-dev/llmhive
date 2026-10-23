import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { I18nProvider } from '@/i18n'
import RagPage from '@/pages/RagPage'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const ANSWER = {
  answer: 'Caching is now more explicit [1].',
  citations: [
    { marker: '[1]', title: 'RFC 9111', url: 'https://www.rfc-editor.org/rfc/rfc9111' },
    { marker: '[2]', title: 'bad', url: 'javascript:alert(1)' },
  ],
  search: { provider: 'duckduckgo', query: 'caching', results: [] },
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function installFetch(answer: Response | ((init: RequestInit | undefined) => Response)) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/api/settings/api-key')) {
      return jsonResponse({ apiKey: 'freellmapi-test-key' })
    }
    if (url.includes('/v1/rag/answer')) {
      return typeof answer === 'function' ? answer(init) : answer
    }
    return jsonResponse({ error: { message: 'not found' } }, 404)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">
        <RagPage />
      </I18nProvider>
    </QueryClientProvider>,
  )
}

async function readyAskButton() {
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Ask' })).toBeEnabled()
  })
}

function ragCalls(fetchMock: ReturnType<typeof installFetch>) {
  return fetchMock.mock.calls.filter((call) => String(call[0]).includes('/v1/rag/answer'))
}

describe('RagPage', () => {
  it('asks /v1/rag/answer with the unified key and renders citations', async () => {
    const fetchMock = installFetch(jsonResponse(ANSWER))
    const user = userEvent.setup()
    renderPage()

    expect(screen.getByRole('heading', { name: 'Web answers' })).toBeInTheDocument()
    expect(screen.queryByLabelText('Jina rerank key')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Search API key')).not.toBeInTheDocument()

    await readyAskButton()
    await user.type(screen.getByLabelText('Question'), 'How does HTTP caching work?')
    await user.click(screen.getByRole('button', { name: 'Ask' }))

    expect(await screen.findByText(/Caching is now more explicit/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /RFC 9111/ })).toHaveAttribute(
      'href',
      'https://www.rfc-editor.org/rfc/rfc9111',
    )
    expect(screen.queryByRole('link', { name: /bad/ })).not.toBeInTheDocument()
    expect(screen.getByText('bad')).toBeInTheDocument()
    expect(screen.getByText(/Searched with duckduckgo/)).toBeInTheDocument()

    const calls = ragCalls(fetchMock)
    expect(calls).toHaveLength(1)
    const init = calls[0][1] as RequestInit
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer freellmapi-test-key')
    expect(JSON.parse(String(init.body))).toEqual({
      question: 'How does HTTP caching work?',
      provider: 'duckduckgo',
      reRanker: 'overlap',
      maxResults: 5,
    })
  })

  it('does not call the API for an empty question', async () => {
    const fetchMock = installFetch(jsonResponse(ANSWER))
    const user = userEvent.setup()
    renderPage()
    await readyAskButton()
    await user.click(screen.getByRole('button', { name: 'Ask' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a question first.')
    expect(ragCalls(fetchMock)).toHaveLength(0)
  })

  it('sends the Jina key only after the cross-encoder is selected', async () => {
    const fetchMock = installFetch(jsonResponse(ANSWER))
    const user = userEvent.setup()
    renderPage()
    await readyAskButton()
    await user.type(screen.getByLabelText('Question'), 'rank these')
    await user.click(screen.getByRole('radio', { name: 'Cross-encoder' }))
    await user.type(screen.getByLabelText('Jina rerank key'), 'jina-secret')
    await user.click(screen.getByRole('button', { name: 'Ask' }))
    await screen.findByText(/Caching is now more explicit/)

    const init = ragCalls(fetchMock)[0][1] as RequestInit
    expect(JSON.parse(String(init.body))).toMatchObject({
      reRanker: 'cross-encoder',
      jinaApiKey: 'jina-secret',
    })
  })

  it('drops a leftover search key when DuckDuckGo is selected again', async () => {
    const fetchMock = installFetch(jsonResponse(ANSWER))
    const user = userEvent.setup()
    renderPage()
    await readyAskButton()
    await user.type(screen.getByLabelText('Question'), 'brave then duck')
    await user.click(screen.getByRole('radio', { name: 'Brave' }))
    await user.type(screen.getByLabelText('Search API key'), 'brave-secret')
    await user.click(screen.getByRole('radio', { name: 'DuckDuckGo' }))
    expect(screen.queryByLabelText('Search API key')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ask' }))
    await screen.findByText(/Caching is now more explicit/)

    const body = JSON.parse(String((ragCalls(fetchMock)[0][1] as RequestInit).body))
    expect(body.provider).toBe('duckduckgo')
    expect(body.apiKey).toBeUndefined()
  })

  it('shows the proxy error and does not keep a previous answer', async () => {
    const fetchMock = installFetch(jsonResponse(ANSWER))
    const user = userEvent.setup()
    renderPage()
    await readyAskButton()
    await user.type(screen.getByLabelText('Question'), 'first')
    await user.click(screen.getByRole('button', { name: 'Ask' }))
    expect(await screen.findByText(/Caching is now more explicit/)).toBeInTheDocument()

    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/settings/api-key')) return jsonResponse({ apiKey: 'freellmapi-test-key' })
      return jsonResponse({ error: { message: 'no available model to answer with' } }, 503)
    })

    await user.clear(screen.getByLabelText('Question'))
    await user.type(screen.getByLabelText('Question'), 'second')
    await user.click(screen.getByRole('button', { name: 'Ask' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('no available model to answer with')
    expect(screen.queryByText(/Caching is now more explicit/)).not.toBeInTheDocument()
  })

  it('explains when the unified key is missing', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/v1/rag/answer')) {
        return jsonResponse({ error: { message: 'should not be called' } }, 500)
      }
      return jsonResponse({ apiKey: '' })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    renderPage()
    await readyAskButton()
    await user.type(screen.getByLabelText('Question'), 'hello')
    await user.click(screen.getByRole('button', { name: 'Ask' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/No unified API key/)
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/v1/rag/answer'))).toBe(false)
  })
})
