import type { Request, Response, NextFunction, RequestHandler } from 'express';
import { getDb, getUnifiedApiKey } from '../db/index.js';
import { extractApiToken, timingSafeStringEqual } from './unifiedKeyShared.js';

/**
 * Phase R3 (2026-07-12): the unified-key auth + org-resolution dance was
 * duplicated across 5 route handlers in 3 files. This middleware is the
 * single source of truth.
 *
 * Behavior:
 * - Validates the request token against getUnifiedApiKey() with a
 *   timing-safe compare. The token may arrive in `Authorization: Bearer <t>`
 *   or `x-api-key: <t>` (handled by extractApiToken).
 * - On failure, responds 401. The error shape depends on the path:
 *   /v1/messages uses the Anthropic format (the Claude-Code surface),
 *   everything else under /v1/* uses the OpenAI format.
 * - On success, sets `req.orgId` to the resolved org id so downstream
 *   rate-limit / log writers don't have to repeat the lookup.
 *
 * Mount this once under `/v1` (in app.ts) before the proxy / responses /
 * anthropic routers — the middleware does the auth for all of them.
 */
export function mountUnifiedKeyAuth(): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if ((req as unknown as { __urlTokenAuth?: boolean }).__urlTokenAuth === true) {
      setUnifiedRequestOrg(req);
      next();
      return;
    }
    const token = extractApiToken(req);
    const unifiedKey = getUnifiedApiKey();
    if (!token || !timingSafeStringEqual(token, unifiedKey)) {
      if (isAnthropicPath(req.path)) {
        res.status(401).json({
          type: 'error',
          error: { type: 'authentication_error', message: 'Invalid API key' },
        });
      } else {
        res.status(401).json({
          error: { message: 'Invalid API key', type: 'authentication_error' },
        });
      }
      return;
    }
    setUnifiedRequestOrg(req);
    next();
  };
}

/**
 * The /v1/messages surface is the only one that speaks Anthropic's wire
 * format. Everything else (chat completions, embeddings, responses,
 * /v1/models) is OpenAI-compatible.
 */
function isAnthropicPath(p: string): boolean {
  // `req.path` is the path portion of the request URL, no query string.
  // We match on a leading /v1/messages exactly (no longer-suffix leak).
  return p === '/v1/messages' || p.startsWith('/v1/messages/');
}

/**
 * Resolve the orgId for a /v1/* request that did NOT go through requireAuth
 * (the dashboard session middleware). Resolution: prefer the org that owns
 * the most api_keys (that's the operator's working org in a real install).
 * Falls back to the most recent 'personal' org. Falls back to 1 for the
 * single-user install baseline (org_id=1 is always the first personal org
 * because AUTOINCREMENT starts at 1).
 *
 * Idempotent: if req.orgId is already set (e.g. by a previous middleware
 * in a stacked chain), it is left alone.
 */
export function setUnifiedRequestOrg(req: Request): void {
  if (req.orgId !== undefined) return;
  try {
    const db = getDb();
    const keyed = db.prepare(`
      SELECT org_id FROM api_keys
       WHERE org_id IS NOT NULL
       GROUP BY org_id
       ORDER BY COUNT(*) DESC, MAX(id) DESC
       LIMIT 1
    `).get() as { org_id: number } | undefined;
    if (keyed) { req.orgId = keyed.org_id; return; }
    const personal = db.prepare(
      "SELECT id FROM organizations WHERE name = 'personal' ORDER BY id DESC LIMIT 1"
    ).get() as { id: number } | undefined;
    req.orgId = personal?.id ?? 1;
  } catch {
    // No DB (early boot) or schema not migrated yet — single-user baseline
    // keeps the proxy working until the DB is reachable.
    req.orgId = 1;
  }
}
