import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { runModeration } from '../services/moderation.js';

export const moderationRouter = Router();

const moderationSchema = z.object({
  input: z.union([z.string(), z.array(z.string()).min(1)]),
  model: z.string().optional(),
});

// POST /v1/moderations
moderationRouter.post('/moderations', (req: Request, res: Response) => {
  const parsed = moderationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: {
        message: parsed.error.errors.map(e => `${e.path.join('.') || 'input'}: ${e.message}`).join(', '),
        type: 'invalid_request_error',
      },
    });
    return;
  }
  res.json(runModeration(parsed.data.input, parsed.data.model ?? 'text-moderation-latest'));
});
