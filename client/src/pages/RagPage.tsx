import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Globe, FileText, Search, Trash2, Send } from 'lucide-react'
import { apiFetch } from '@/lib/api'
import { PageHeader } from '@/components/page-header'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { useI18n } from '@/i18n'

interface RagDoc {
  id: number | string
  name?: string
  title?: string
  chunk_count?: number
  created_at?: string
}

interface SearchHit {
  id?: number | string
  documentName?: string
  title?: string
  text?: string
  score?: number
}

interface AnswerResult {
  answer?: string
  citations?: Array<{ title?: string; url?: string; snippet?: string }>
  sources?: Array<{ title?: string; url?: string; snippet?: string }>
}

async function v1Fetch<T>(apiKey: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...init?.headers,
    },
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: { message: res.statusText } }))
    throw new Error(err?.error?.message ?? `HTTP ${res.status}`)
  }
  return res.json() as Promise<T>
}

export default function RagPage() {
  const { t } = useI18n()
  const qc = useQueryClient()
  const [webQuestion, setWebQuestion] = useState('')
  const [webAnswer, setWebAnswer] = useState<AnswerResult | null>(null)
  const [docTitle, setDocTitle] = useState('')
  const [docBody, setDocBody] = useState('')
  const [searchQuery, setSearchQuery] = useState('')
  const [searchHits, setSearchHits] = useState<SearchHit[]>([])
  const [docQuestion, setDocQuestion] = useState('')
  const [docAnswer, setDocAnswer] = useState<AnswerResult | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const keyQuery = useQuery<{ apiKey: string }>({
    queryKey: ['unified-key'],
    queryFn: () => apiFetch<{ apiKey: string }>('/api/settings/api-key'),
  })
  const apiKey = keyQuery.data?.apiKey ?? ''

  const docsQuery = useQuery<{ documents?: RagDoc[]; items?: RagDoc[] }>({
    queryKey: ['rag-documents', apiKey],
    enabled: Boolean(apiKey),
    queryFn: () => v1Fetch(apiKey, '/v1/rag/documents'),
  })
  const docs: RagDoc[] = docsQuery.data?.documents ?? docsQuery.data?.items ?? []

  const webMut = useMutation({
    mutationFn: () =>
      v1Fetch<AnswerResult>(apiKey, '/v1/rag/answer', {
        method: 'POST',
        body: JSON.stringify({ question: webQuestion }),
      }),
    onSuccess: (data) => { setErrorMsg(null); setWebAnswer(data) },
    onError: (e: Error) => setErrorMsg(e.message),
  })

  const addDocMut = useMutation({
    mutationFn: () =>
      v1Fetch(apiKey, '/v1/rag/documents', {
        method: 'POST',
        body: JSON.stringify({ name: docTitle.trim() || 'Untitled', content: docBody.trim() }),
      }),
    onSuccess: () => {
      setErrorMsg(null)
      setDocTitle('')
      setDocBody('')
      qc.invalidateQueries({ queryKey: ['rag-documents'] })
    },
    onError: (e: Error) => setErrorMsg(e.message),
  })

  const delDocMut = useMutation({
    mutationFn: (id: number | string) => v1Fetch(apiKey, `/v1/rag/documents/${encodeURIComponent(String(id))}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rag-documents'] }),
    onError: (e: Error) => setErrorMsg(e.message),
  })

  const searchMut = useMutation({
    mutationFn: () => v1Fetch<{ results?: SearchHit[]; hits?: SearchHit[] }>(apiKey, `/v1/rag/search?q=${encodeURIComponent(searchQuery)}&k=5`),
    onSuccess: (data) => { setErrorMsg(null); setSearchHits(data.results ?? data.hits ?? []) },
    onError: (e: Error) => setErrorMsg(e.message),
  })

  const askDocsMut = useMutation({
    mutationFn: () =>
      v1Fetch<AnswerResult>(apiKey, '/v1/rag/ask', {
        method: 'POST',
        body: JSON.stringify({ question: docQuestion }),
      }),
    onSuccess: (data) => { setErrorMsg(null); setDocAnswer(data) },
    onError: (e: Error) => setErrorMsg(e.message),
  })

  const citations = webAnswer?.citations ?? webAnswer?.sources ?? []

  return (
    <div className="space-y-6">
      <PageHeader title={t('rag.title')} description={t('rag.description')} />
      {errorMsg && (
        <div className="rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive">
          {errorMsg}
        </div>
      )}

      <section className="rounded-3xl border bg-card p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Globe className="size-4 text-primary" />
          <h2 className="text-sm font-medium">{t('rag.webAnswerTitle')}</h2>
        </div>
        <div className="flex flex-wrap gap-2">
          <Input
            value={webQuestion}
            onChange={(e) => setWebQuestion(e.target.value)}
            placeholder={t('rag.webQuestionPlaceholder')}
            className="flex-1 min-w-[220px]"
          />
          <Button size="sm" disabled={!apiKey || !webQuestion.trim() || webMut.isPending} onClick={() => webMut.mutate()}>
            <Send className="size-3.5" />
            {webMut.isPending ? t('rag.searching') : t('rag.askWeb')}
          </Button>
        </div>
        {webAnswer && (
          <div className="rounded-2xl bg-muted/50 p-4 space-y-2 text-sm">
            <p className="whitespace-pre-wrap">{webAnswer.answer ?? JSON.stringify(webAnswer)}</p>
            {citations.length > 0 && (
              <ul className="space-y-1 pt-2 border-t text-xs text-muted-foreground">
                {citations.map((c, idx) => (
                  <li key={idx}>
                    {c.url ? (
                      <a href={c.url} target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">
                        [{idx + 1}] {c.title || c.url}
                      </a>
                    ) : (
                      <span>[{idx + 1}] {c.title || c.snippet}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-3xl border bg-card p-5 space-y-3">
          <div className="flex items-center gap-2">
            <FileText className="size-4 text-primary" />
            <h2 className="text-sm font-medium">{t('rag.indexTitle')}</h2>
          </div>
          <div className="space-y-2">
            <Label className="text-xs">{t('rag.docTitle')}</Label>
            <Input value={docTitle} onChange={(e) => setDocTitle(e.target.value)} placeholder="Runbook notes" />
            <Label className="text-xs">{t('rag.docBody')}</Label>
            <Textarea value={docBody} onChange={(e) => setDocBody(e.target.value)} rows={4} placeholder={t('rag.docBodyPlaceholder')} />
            <Button size="sm" disabled={!apiKey || !docBody.trim() || addDocMut.isPending} onClick={() => addDocMut.mutate()}>
              {t('rag.indexDoc')}
            </Button>
          </div>
          <div className="pt-3 border-t space-y-2">
            <p className="text-xs font-medium text-muted-foreground">{t('rag.indexedCount', { count: docs.length })}</p>
            {docs.length === 0 ? (
              <p className="text-xs text-muted-foreground">{t('rag.emptyDocs')}</p>
            ) : (
              <ul className="space-y-1.5 max-h-56 overflow-y-auto">
                {docs.map((d) => (
                  <li key={d.id} className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
                    <div className="min-w-0">
                      <p className="font-medium truncate">{d.name || d.title || String(d.id)}</p>
                      <p className="text-muted-foreground truncate">
                        {d.chunk_count != null ? `${d.chunk_count} chunks` : (d.created_at ?? '')}
                      </p>
                    </div>
                    <Button variant="ghost" size="icon" aria-label={t('rag.deleteDoc')} onClick={() => delDocMut.mutate(d.id)}>
                      <Trash2 className="size-3.5" />
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <section className="rounded-3xl border bg-card p-5 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Search className="size-4 text-primary" />
              <h2 className="text-sm font-medium">{t('rag.searchTitle')}</h2>
            </div>
            <div className="flex gap-2">
              <Input value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder={t('rag.searchPlaceholder')} />
              <Button variant="outline" size="sm" disabled={!apiKey || !searchQuery.trim() || searchMut.isPending} onClick={() => searchMut.mutate()}>
                {t('rag.searchBtn')}
              </Button>
            </div>
            {searchHits.length > 0 && (
              <ul className="space-y-1.5 text-xs">
                {searchHits.map((h, i) => (
                  <li key={i} className="rounded-lg bg-muted/50 px-3 py-2">
                    <div className="flex justify-between gap-2 font-medium">
                      <span>{h.documentName || h.title || String(h.id ?? '')}</span>
                      {h.score !== undefined && <span className="tabular-nums text-muted-foreground">{h.score.toFixed(3)}</span>}
                    </div>
                    <p className="text-muted-foreground mt-0.5 line-clamp-2">{h.text}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="pt-3 border-t space-y-2">
            <h3 className="text-sm font-medium">{t('rag.askDocsTitle')}</h3>
            <div className="flex gap-2">
              <Input value={docQuestion} onChange={(e) => setDocQuestion(e.target.value)} placeholder={t('rag.askDocsPlaceholder')} />
              <Button size="sm" disabled={!apiKey || !docQuestion.trim() || askDocsMut.isPending} onClick={() => askDocsMut.mutate()}>
                {t('rag.askDocsBtn')}
              </Button>
            </div>
            {docAnswer && (
              <div className="rounded-xl bg-muted/50 p-3 text-xs whitespace-pre-wrap">
                {docAnswer.answer ?? JSON.stringify(docAnswer)}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  )
}
