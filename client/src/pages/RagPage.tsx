import { useState, type FormEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { apiFetch } from '@/lib/api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { PageHeader } from '@/components/page-header'
import { Markdown } from '@/components/markdown'
import { useI18n } from '@/i18n'
import {
  RAG_ANSWER_DEFAULTS,
  SEARCH_PROVIDERS,
  RERANKERS,
  buildRagAnswerBody,
  isHttpUrl,
  parseRagAnswerResponse,
  readRagErrorMessage,
  type RagAnswerForm,
  type RagAnswerView,
  type ReRanker,
  type SearchProvider,
} from '@/lib/rag-answer'

const PROVIDER_LABEL: Record<SearchProvider, string> = {
  duckduckgo: 'rag.providerDuckduckgo',
  jina: 'rag.providerJina',
  brave: 'rag.providerBrave',
}

const RERANKER_LABEL: Record<ReRanker, string> = {
  overlap: 'rag.rerankerOverlap',
  'cross-encoder': 'rag.rerankerCross',
}

export default function RagPage() {
  const { t } = useI18n()
  const [form, setForm] = useState<RagAnswerForm>(RAG_ANSWER_DEFAULTS)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<RagAnswerView | null>(null)

  const { data: keyData, isLoading: keyLoading } = useQuery<{ apiKey: string }>({
    queryKey: ['unified-key'],
    queryFn: () => apiFetch('/api/settings/api-key'),
  })

  function patch(partial: Partial<RagAnswerForm>) {
    setForm((current) => ({ ...current, ...partial }))
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault()
    const built = buildRagAnswerBody(form)
    if (!built.ok) {
      setError(t(built.error === 'empty-question' ? 'rag.errorEmpty' : 'rag.errorMaxResults'))
      return
    }
    if (!keyData?.apiKey) {
      setError(t('rag.noKey'))
      return
    }

    setBusy(true)
    setError(null)
    try {
      const base = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '')
      const res = await fetch(`${base}/v1/rag/answer`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${keyData.apiKey}`,
        },
        body: JSON.stringify(built.body),
      })
      const payload: unknown = await res.json().catch(() => null)
      if (!res.ok) {
        setResult(null)
        setError(readRagErrorMessage(payload, t('rag.errorHttp', { status: res.status })))
        return
      }
      setResult(parseRagAnswerResponse(payload))
    } catch (err) {
      setResult(null)
      setError(err instanceof Error && err.message ? err.message : t('rag.errorNetwork'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader title={t('rag.title')} description={t('rag.description')} />

      <form onSubmit={onSubmit} className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="space-y-3">
          <label htmlFor="rag-question" className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            {t('rag.question')}
          </label>
          <Textarea
            id="rag-question"
            value={form.question}
            onChange={(event) => patch({ question: event.target.value })}
            rows={6}
            placeholder={t('rag.questionPlaceholder')}
            className="resize-y text-sm"
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-muted-foreground max-w-md">{t('rag.keysNotStored')}</p>
            <Button type="submit" disabled={busy || keyLoading}>
              {busy && <Loader2 className="animate-spin" />}
              {busy ? t('rag.asking') : t('rag.ask')}
            </Button>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>

        <fieldset className="space-y-4 rounded-3xl bg-card p-4 ring-1 ring-foreground/10">
          <legend className="sr-only">{t('rag.options')}</legend>

          <div className="space-y-1.5">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{t('rag.provider')}</p>
            <div className="flex flex-col gap-1.5">
              {SEARCH_PROVIDERS.map((provider) => (
                <label key={provider} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="rag-provider"
                    value={provider}
                    checked={form.provider === provider}
                    onChange={() => patch({ provider })}
                  />
                  {t(PROVIDER_LABEL[provider])}
                </label>
              ))}
            </div>
          </div>

          {form.provider !== 'duckduckgo' && (
            <div className="space-y-1.5">
              <label htmlFor="rag-search-key" className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {t('rag.searchKey')}
              </label>
              <Input
                id="rag-search-key"
                type="password"
                autoComplete="off"
                value={form.searchApiKey}
                onChange={(event) => patch({ searchApiKey: event.target.value })}
                placeholder={t('rag.searchKeyHint')}
              />
            </div>
          )}

          <div className="space-y-1.5">
            <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">{t('rag.reranker')}</p>
            <div className="flex flex-col gap-1.5">
              {RERANKERS.map((reRanker) => (
                <label key={reRanker} className="flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="rag-reranker"
                    value={reRanker}
                    checked={form.reRanker === reRanker}
                    onChange={() => patch({ reRanker })}
                  />
                  {t(RERANKER_LABEL[reRanker])}
                </label>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{t('rag.rerankerHint')}</p>
          </div>

          {form.reRanker === 'cross-encoder' && (
            <div className="space-y-1.5">
              <label htmlFor="rag-jina-key" className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {t('rag.jinaKey')}
              </label>
              <Input
                id="rag-jina-key"
                type="password"
                autoComplete="off"
                value={form.jinaApiKey}
                onChange={(event) => patch({ jinaApiKey: event.target.value })}
              />
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="rag-model" className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {t('rag.model')}
            </label>
            <Input
              id="rag-model"
              value={form.model}
              onChange={(event) => patch({ model: event.target.value })}
              placeholder="auto"
            />
            <p className="text-xs text-muted-foreground">{t('rag.modelHint')}</p>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="rag-max-results" className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              {t('rag.maxResults')}
            </label>
            <Input
              id="rag-max-results"
              inputMode="numeric"
              value={form.maxResults}
              onChange={(event) => patch({ maxResults: event.target.value })}
            />
          </div>
        </fieldset>
      </form>

      <section aria-live="polite" className="space-y-4">
        {result ? (
          <>
            <div className="space-y-2">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-lg font-semibold tracking-tight">{t('rag.answer')}</h2>
                {result.provider && (
                  <p className="text-xs text-muted-foreground">{t('rag.searchedVia', { provider: result.provider })}</p>
                )}
              </div>
              {result.answer
                ? <Markdown>{result.answer}</Markdown>
                : <p className="text-sm text-muted-foreground">{t('rag.emptyAnswer')}</p>}
            </div>
            <div className="space-y-2">
              <h2 className="text-lg font-semibold tracking-tight">{t('rag.citations')}</h2>
              {result.citations.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('rag.noCitations')}</p>
              ) : (
                <ol className="space-y-2">
                  {result.citations.map((citation, index) => (
                    <li key={`${citation.marker}-${index}`} className="flex flex-wrap items-baseline gap-2 text-sm">
                      {citation.marker && (
                        <span className="font-mono text-xs text-muted-foreground">{citation.marker}</span>
                      )}
                      {isHttpUrl(citation.url) ? (
                        <a
                          href={citation.url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-primary underline-offset-4 hover:underline"
                        >
                          {citation.title || citation.url}
                        </a>
                      ) : (
                        <span>{citation.title || citation.marker || citation.url}</span>
                      )}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </>
        ) : (
          !error && <p className="text-sm text-muted-foreground">{t('rag.empty')}</p>
        )}
      </section>
    </div>
  )
}
