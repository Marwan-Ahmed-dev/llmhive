import { describe, expect, it } from 'vitest'
import {
  buildRagAnswerBody,
  isHttpUrl,
  parseRagAnswerResponse,
  readRagErrorMessage,
  type RagAnswerForm,
} from './rag-answer'

function form(over: Partial<RagAnswerForm> = {}): RagAnswerForm {
  return {
    question: 'How does HTTP caching work?',
    provider: 'duckduckgo',
    reRanker: 'overlap',
    model: 'auto',
    searchApiKey: '',
    jinaApiKey: '',
    maxResults: '5',
    ...over,
  }
}

describe('buildRagAnswerBody', () => {
  it('rejects a blank question', () => {
    expect(buildRagAnswerBody(form({ question: '   ' }))).toEqual({
      ok: false,
      error: 'empty-question',
    })
  })

  it('rejects a result count outside 1–10', () => {
    expect(buildRagAnswerBody(form({ maxResults: '0' })).ok).toBe(false)
    expect(buildRagAnswerBody(form({ maxResults: '11' })).ok).toBe(false)
    expect(buildRagAnswerBody(form({ maxResults: '2.5' })).ok).toBe(false)
    expect(buildRagAnswerBody(form({ maxResults: '' })).ok).toBe(false)
  })

  it('omits model and keys on the default free path', () => {
    const built = buildRagAnswerBody(form())
    expect(built).toEqual({
      ok: true,
      body: {
        question: 'How does HTTP caching work?',
        provider: 'duckduckgo',
        reRanker: 'overlap',
        maxResults: 5,
      },
    })
  })

  it('sends a search key only for providers that accept one', () => {
    const withKey = buildRagAnswerBody(form({
      provider: 'brave',
      searchApiKey: '  brave-key  ',
    }))
    expect(withKey.ok && withKey.body.apiKey).toBe('brave-key')

    const duck = buildRagAnswerBody(form({
      provider: 'duckduckgo',
      searchApiKey: 'leftover',
    }))
    expect(duck.ok && 'apiKey' in duck.body).toBe(false)
  })

  it('sends the Jina key only when the cross-encoder is selected', () => {
    const cross = buildRagAnswerBody(form({
      reRanker: 'cross-encoder',
      jinaApiKey: ' jina-key ',
      model: ' groq/llama-3.3-70b ',
    }))
    expect(cross).toEqual({
      ok: true,
      body: {
        question: 'How does HTTP caching work?',
        provider: 'duckduckgo',
        reRanker: 'cross-encoder',
        maxResults: 5,
        model: 'groq/llama-3.3-70b',
        jinaApiKey: 'jina-key',
      },
    })

    const overlap = buildRagAnswerBody(form({
      reRanker: 'overlap',
      jinaApiKey: 'leftover',
    }))
    expect(overlap.ok && 'jinaApiKey' in overlap.body).toBe(false)
  })
})

describe('parseRagAnswerResponse', () => {
  it('keeps citations and the search provider', () => {
    expect(parseRagAnswerResponse({
      answer: 'See [1].',
      citations: [
        { marker: '[1]', title: 'RFC 9111', url: 'https://www.rfc-editor.org/rfc/rfc9111' },
        { marker: '', title: '', url: '' },
        null,
      ],
      search: { provider: 'duckduckgo' },
    })).toEqual({
      answer: 'See [1].',
      citations: [{ marker: '[1]', title: 'RFC 9111', url: 'https://www.rfc-editor.org/rfc/rfc9111' }],
      provider: 'duckduckgo',
    })
  })

  it('returns an empty view for a non-object payload', () => {
    expect(parseRagAnswerResponse(null)).toEqual({ answer: '', citations: [], provider: null })
  })
})

describe('isHttpUrl', () => {
  it('allows http(s) and rejects other schemes', () => {
    expect(isHttpUrl('https://example.com/a')).toBe(true)
    expect(isHttpUrl('http://example.com/a')).toBe(true)
    expect(isHttpUrl('javascript:alert(1)')).toBe(false)
    expect(isHttpUrl('not a url')).toBe(false)
  })
})

describe('readRagErrorMessage', () => {
  it('reads the proxy error message and falls back otherwise', () => {
    expect(readRagErrorMessage({ error: { message: 'no available model to answer with' } }, 'fallback'))
      .toBe('no available model to answer with')
    expect(readRagErrorMessage({ nope: true }, 'fallback')).toBe('fallback')
  })
})
