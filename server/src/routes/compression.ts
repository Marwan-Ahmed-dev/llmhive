import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import {
  compressMessages,
  getCompressionConfig,
  getCompressionStats,
  setCompressionConfig,
} from '../services/compression/pipeline.js';
import type { ChatMessage } from '@freellmapi/shared/types.js';

export const compressionRouter = Router();

const configPatchSchema = z.object({
  mode: z.enum(['off', 'safe', 'aggressive']).optional(),
  engines: z.record(z.string(), z.boolean()).optional(),
  minFidelity: z.number().min(0).max(1).optional(),
  minSavingsChars: z.number().int().min(0).max(10000).optional(),
  maxToolOutputChars: z.number().int().min(200).max(100000).optional(),
});

const previewSchema = z.object({
  messages: z.array(z.object({
    role: z.enum(['system', 'user', 'assistant', 'tool']),
    content: z.any(),
  })).min(1),
  mode: z.enum(['off', 'safe', 'aggressive']).optional(),
  engines: z.record(z.string(), z.boolean()).optional(),
  minFidelity: z.number().min(0).max(1).optional(),
  minSavingsChars: z.number().int().min(0).max(10000).optional(),
  maxToolOutputChars: z.number().int().min(200).max(100000).optional(),
});

// Mounted at /api/compression
compressionRouter.get('/stats', (req: Request, res: Response) => {
  const orgId = req.orgId ?? 1;
  res.json(getCompressionStats(orgId));
});

compressionRouter.post('/preview', (req: Request, res: Response) => {
  const parsed = previewSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.errors.map(e => e.message).join(', ') } });
    return;
  }
  const orgId = req.orgId ?? 1;
  const result = compressMessages(parsed.data.messages as ChatMessage[], orgId, {
    overrideMode: parsed.data.mode ?? 'safe',
    overrideConfig: {
      ...(parsed.data.engines ? { engines: parsed.data.engines as never } : {}),
      ...(parsed.data.minFidelity !== undefined ? { minFidelity: parsed.data.minFidelity } : {}),
      ...(parsed.data.minSavingsChars !== undefined ? { minSavingsChars: parsed.data.minSavingsChars } : {}),
      ...(parsed.data.maxToolOutputChars !== undefined ? { maxToolOutputChars: parsed.data.maxToolOutputChars } : {}),
    },
    recordStats: false,
  });
  res.json(result);
});

export const compressionSettingsRouter = Router();

compressionSettingsRouter.get('/', (req: Request, res: Response) => {
  res.json(getCompressionConfig(req.orgId ?? 1));
});

compressionSettingsRouter.put('/', (req: Request, res: Response) => {
  const parsed = configPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: { message: parsed.error.errors.map(e => e.message).join(', ') } });
    return;
  }
  const updated = setCompressionConfig(req.orgId ?? 1, {
    mode: parsed.data.mode,
    ...(parsed.data.engines ? { engines: parsed.data.engines as never } : {}),
    minFidelity: parsed.data.minFidelity,
    minSavingsChars: parsed.data.minSavingsChars,
    maxToolOutputChars: parsed.data.maxToolOutputChars,
  });
  res.json(updated);
});
