import type { Request } from 'express';
import crypto from 'crypto';

/**
 * Pull an API token from either the `Authorization: Bearer <t>` header or
 * the `x-api-key: <t>` header. The OpenAI spec uses the former; some
 * clients (and a few code-agent harnesses) use the latter. Returns undefined
 * when neither is present.
 */
export function extractApiToken(req: Request): string | undefined {
  const auth = req.headers.authorization;
  if (auth && /^Bearer\s+/i.test(auth)) {
    return auth.replace(/^Bearer\s+/i, '').trim();
  }
  const xApiKey = req.headers['x-api-key'];
  if (typeof xApiKey === 'string' && xApiKey.length > 0) {
    return xApiKey.trim();
  }
  return undefined;
}

/**
 * Constant-time string compare. Returns false for any length mismatch.
 *
 * The standard pattern: bail on length first, then hand the two same-length
 * buffers to crypto.timingSafeEqual. The length-mismatch branch does leak
 * "different length" by virtue of returning earlier — that is the
 * well-known tradeoff in every constant-time compare API (subtle, OpenSSL,
 * sodium, all do this). What it does NOT leak is the length itself, the
 * prefix, or any byte-level similarity.
 */
export function timingSafeStringEqual(a: string, b: string): boolean {
  const aBuf = Buffer.from(a, 'utf8');
  const bBuf = Buffer.from(b, 'utf8');
  if (aBuf.length !== bBuf.length) return false;
  return crypto.timingSafeEqual(aBuf, bBuf);
}
