import type { ChatMessage } from '@freellmapi/shared/types.js';
import { extractCriticalAnchors } from './preservation.js';

function joinText(messages: ChatMessage[]): string {
  return messages
    .map(m => {
      if (typeof m.content === 'string') return m.content;
      if (!Array.isArray(m.content)) return '';
      return m.content
        .map(b => (typeof b === 'string' ? b : (typeof b?.text === 'string' ? b.text : '')))
        .join(' ');
    })
    .join('\n');
}

/**
 * Computes a fidelity score in [0, 1] ensuring code blocks, URLs, and
 * non-trivial structure were preserved after compression. Note that
 * json-compactor intentionally changes JSON whitespace, so code fences
 * beginning with ```json are normalized on whitespace before comparison.
 */
export function evaluateCompressionFidelity(original: ChatMessage[], compressed: ChatMessage[]): number {
  const before = joinText(original);
  const after = joinText(compressed);
  if (!before.trim()) return 1;
  if (!after.trim()) return 0;

  const anchors = extractCriticalAnchors(before);
  if (anchors.length === 0) return 1;

  const afterNormWs = after.replace(/\s+/g, '');
  let kept = 0;
  for (const anchor of anchors) {
    if (after.includes(anchor)) {
      kept++;
    } else if (anchor.startsWith('```json') && afterNormWs.includes(anchor.replace(/\s+/g, ''))) {
      kept++;
    }
  }
  return kept / anchors.length;
}
