/**
 * F5 (2026-07-21) — RAG v2 helpers (citations + answer prompt).
 *
 * The orchestration (search the web → re-rank → ask the LLM with
 * citations) lives in the route file; this module is just the pure
 * helpers that are easy to unit-test in isolation.
 */

export interface Source {
  id: string;
  text: string;
  title: string;
  url: string;
}

export interface Citation extends Source {
  marker: string;
}

/** Build numbered citations from a list of sources. Sources keep their
 *  original order; the marker is `[index+1]` so the prompt template can
 *  reference them as `[1]`, `[2]`, etc. */
export function buildCitations(sources: Source[]): Citation[] {
  return sources.map((s, i) => ({ ...s, marker: `[${i + 1}]` }));
}

/** Format the prompt sent to the LLM for the answer step. Includes
 *  the question, the numbered source list, and a clear instruction to
 *  cite. When the source list is empty, we still call the LLM but tell
 *  it to admit it doesn't have sources — better than silently making
 *  things up. */
export function formatAnswerPrompt(question: string, citations: Citation[]): string {
  if (citations.length === 0) {
    return `You are a careful research assistant. The user asked a question but no relevant web sources were found.\n\n` +
      `Question: ${question}\n\n` +
      `Tell the user you could not find any sources and ask if they'd like to try a different query.`;
  }
  const sourceList = citations.map(c =>
    `${c.marker} ${c.title || c.url || c.id}\n${c.url ? `   URL: ${c.url}\n` : ''}` +
    `   ${c.text.slice(0, 600).replace(/\s+/g, ' ').trim()}`,
  ).join('\n\n');
  return `You are a careful research assistant. Use the sources below to answer the user's question. Cite sources inline using the bracket markers (e.g. "Cairo is the capital of Egypt [1][2]."). If a source doesn't support the claim, don't cite it. If the sources don't contain the answer, say so.

Question: ${question}

Sources:
${sourceList}

Answer (with inline citations):`;
}
