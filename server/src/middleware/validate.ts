import type { Request, Response, NextFunction } from 'express';
import type { ZodSchema } from 'zod';

// Body validator. Throws a 400 Error on parse failure; the global errorHandler
// renders it. Returns the parsed (typed) data so callers don't need to
// re-narrow.
export function validate<T>(
  schema: ZodSchema<T>,
  body: unknown
): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const message = parsed.error.errors.map(e => e.message).join(', ');
    const err = new Error(`Validation failed: ${message}`) as Error & { status: number };
    err.status = 400;
    throw err;
  }
  return parsed.data;
}

// Common middleware factory for routes that need a typed body. Use as:
//   router.post('/', validateBody(mySchema), async (req, res) => { ... })
export function validateBody<T>(schema: ZodSchema<T>) {
  return (req: Request, _res: Response, next: NextFunction) => {
    try {
      req.body = validate(schema, req.body);
      next();
    } catch (err) {
      next(err);
    }
  };
}
