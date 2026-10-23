/**
 * Request builder for POST /v1/rag/answer.
 *
 * Field names match `answerSchema` in `server/src/routes/web-search.ts`.
 * Search and rerank keys are included only when the selected mode can
 * use them, so a leftover key from a previous choice is never sent.
 */

export const SEARCH_PROVIDERS = ['duckduckgo', 'jina', 'brave'] as const
export type SearchProvider = (typeof SEARCH_PROVIDERS)[number]

export const RERANKERS = ['overlap', 'cross-encoder'] as const
export type ReRanker = (typeof RERANKERS)[number]

export interface RagAnswerForm {
  question: string
  provider: SearchProvider
  reRanker: ReRanker
  /** Catalog model id, or "auto" to follow the fallback chain. */
  model: string
  searchApiKey: string
  jinaApiKey: string
  /** Raw input; validated as an integer from 1 to 10. */
  maxResults: string
}

export const RAG_ANSWER_DEFAULTS: RagAnswerForm = {
  question: '',
  provider: 'duckduckgo',
  reRanker: 'overlap',
  model: 'auto',
  searchApiKey: '',
  jinaApiKey: '',
  maxResults: '5',
}

export interface RagAnswerBody {
  question: string
  provider: SearchProvider
  reRanker: ReRanker
  maxResults: number
  model?: string
  apiKey?: string
  jinaApiKey?: string
}

export type RagAnswerBuildResult =
  | { ok: true; body: RagAnswerBody }
  | { ok: false; error: 'empty-question' | 'invalid-max-results' }

export function buildRagAnswerBody(form: RagAnswerForm): RagAnswerBuildResult {
  const question = form.question.trim()
  if (!question) return { ok: false, error: 'empty-question' }

  const maxResults = Number(form.maxResults)
  if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 10) {
    return { ok: false, error: 'invalid-max-results' }
  }

  const body: RagAnswerBody = {
    question,
    provider: form.provider,
    reRanker: form.reRanker,
    maxResults,
  }

  const model = form.model.trim()
  if (model && model !== 'auto') body.model = model

  const searchApiKey = form.searchApiKey.trim()
  if (searchApiKey && form.provider !== 'duckduckgo') body.apiKey = searchApiKey

  const jinaApiKey = form.jinaApiKey.trim()
  if (form.reRanker === 'cross-encoder' && jinaApiKey) body.jinaApiKey = jinaApiKey

  return { ok: true, body }
}

export interface RagCitation {
  marker: string
  title: string
  url: string
}

export interface RagAnswerView {
  answer: string
  citations: RagCitation[]
  provider: string | null
}

export function isHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

export function parseRagAnswerResponse(data: unknown): RagAnswerView {
  if (!data || typeof data !== 'object') {
    return { answer: '', citations: [], provider: null }
  }
  const obj = data as Record<string, unknown>
  const answer = typeof obj.answer === 'string' ? obj.answer : ''
  const citations: RagCitation[] = []
  if (Array.isArray(obj.citations)) {
    for (const entry of obj.citations) {
      if (!entry || typeof entry !== 'object') continue
      const row = entry as Record<string, unknown>
      const marker = typeof row.marker === 'string' ? row.marker : ''
      const title = typeof row.title === 'string' ? row.title : ''
      const url = typeof row.url === 'string' ? row.url : ''
      if (!marker && !title && !url) continue
      citations.push({ marker, title, url })
    }
  }
  let provider: string | null = null
  if (obj.search && typeof obj.search === 'object') {
    const value = (obj.search as Record<string, unknown>).provider
    if (typeof value === 'string' && value) provider = value
  }
  return { answer, citations, provider }
}

export function readRagErrorMessage(payload: unknown, fallback: string): string {
  if (!payload || typeof payload !== 'object') return fallback
  const error = (payload as { error?: unknown }).error
  if (!error || typeof error !== 'object') return fallback
  const message = (error as { message?: unknown }).message
  return typeof message === 'string' && message.trim() ? message : fallback
}
