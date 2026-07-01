import type { Request, Response, NextFunction, RequestHandler } from 'express';

// Express 5 supports async handlers natively for non-error propagation, but
// `asyncHandler` makes intent explicit and lets us convert thrown errors into
// next(err) so errorHandler.ts can format the response uniformly. Routes
// imported from api-tokens.ts and any future async-heavy route should wrap
// their handlers in this.
export function asyncHandler(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}