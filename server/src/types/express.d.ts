// Type augmentation: extend Express's Request with the properties the
// requireAuth middleware sets. Without this, every `req.orgId` and
// `req.user` access is a TS2339 error, which used to be papered over
// with `req.orgId!` non-null assertions — masking real bugs (e.g. the
// 3-arg `decrypt()` call that the cross-org-leak suite couldn't catch).
//
// Declared as a module augmentation so it merges with @types/express
// rather than replacing it.

import 'express';
import type { SessionUser } from '../services/auth.js';

declare global {
  namespace Express {
    interface Request {
      /** Set by requireAuth middleware: the dashboard user's session. */
      user?: SessionUser;
      /** Set by requireAuth middleware: the user's default (personal) org id. */
      orgId?: number;
    }
  }
}

export {};