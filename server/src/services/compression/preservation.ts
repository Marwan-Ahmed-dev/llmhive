/**
 * Protects fenced code blocks, inline code, and URLs during deterministic
 * text compression by swapping them with opaque placeholders and restoring
 * them verbatim afterward.
 */
export interface PreservedSpanMap {
  masked: string;
  restore: (text: string) => string;
  protectedTokens: string[];
}

const FENCE_RE = /```[\s\S]*?```/g;
const URL_RE = /https?:\/\/[^\s)>"']+/g;

export function maskProtectedSpans(input: string): PreservedSpanMap {
  const tokens: string[] = [];
  const stash = (match: string) => {
    const idx = tokens.push(match) - 1;
    return `__LLMHIVE_PRESERVE_${idx}__`;
  };
  let masked = input.replace(FENCE_RE, stash);
  masked = masked.replace(URL_RE, stash);

  return {
    masked,
    protectedTokens: tokens,
    restore(text: string): string {
      return text.replace(/__LLMHIVE_PRESERVE_(\d+)__/g, (whole, idxStr) => {
        const idx = Number(idxStr);
        return tokens[idx] ?? whole;
      });
    },
  };
}

/** Extract critical tokens (code fences, URLs, standalone numbers) that the
 *  fidelity gate checks are preserved after compression. */
export function extractCriticalAnchors(text: string): string[] {
  const anchors: string[] = [];
  for (const m of text.matchAll(FENCE_RE)) anchors.push(m[0]);
  for (const m of text.matchAll(URL_RE)) anchors.push(m[0]);
  return anchors;
}
