import { Router } from 'express';
import type { Request, Response } from 'express';
import { getUnifiedApiKey, regenerateUnifiedKey, getSetting, setSetting } from '../db/index.js';
import { applyProxyUrl, applyProxyEnabled, applyProxyBypass, isProxyActive, getProxyUrl, isProxyEnabled, getProxyBypassPlatforms } from '../lib/proxy.js';
import { getSavedFusionConfig, setSavedFusionConfig, savedFusionConfigSchema, getFusionMaxK } from '../services/fusion.js';
import { isPiiRedactionEnabled, setPiiRedactionEnabled } from '../lib/pii-redaction.js';
import { HEADROOM_FLOOR, HEADROOM_RAMP_START } from '../services/scoring.js';
import { compressionSettingsRouter } from './compression.js';
import { cacheSettingsRouter } from './cache.js';

export const settingsRouter = Router();

settingsRouter.use('/compression', compressionSettingsRouter);
settingsRouter.use('/cache', cacheSettingsRouter);

// Tunable headroom guardrail thresholds (upstream #899/#989).
settingsRouter.get('/headroom', (_req: Request, res: Response) => {
  const rampStart = Number(getSetting('routing_headroom_ramp_start'));
  const floor = Number(getSetting('routing_headroom_floor'));
  res.json({
    rampStart: Number.isFinite(rampStart) && rampStart > 0 && rampStart <= 1 ? rampStart : HEADROOM_RAMP_START,
    floor: Number.isFinite(floor) && floor >= 0 && floor <= 1 ? floor : HEADROOM_FLOOR,
  });
});

settingsRouter.put('/headroom', (req: Request, res: Response) => {
  const { rampStart, floor } = req.body as { rampStart?: unknown; floor?: unknown };
  if (rampStart !== undefined) {
    if (typeof rampStart !== 'number' || !Number.isFinite(rampStart) || rampStart <= 0 || rampStart > 1) {
      res.status(400).json({ error: { message: 'rampStart must be a number in (0, 1]' } });
      return;
    }
    setSetting('routing_headroom_ramp_start', String(rampStart));
  }
  if (floor !== undefined) {
    if (typeof floor !== 'number' || !Number.isFinite(floor) || floor < 0 || floor > 1) {
      res.status(400).json({ error: { message: 'floor must be a number in [0, 1]' } });
      return;
    }
    setSetting('routing_headroom_floor', String(floor));
  }
  const rs = Number(getSetting('routing_headroom_ramp_start'));
  const fl = Number(getSetting('routing_headroom_floor'));
  res.json({
    rampStart: Number.isFinite(rs) && rs > 0 && rs <= 1 ? rs : HEADROOM_RAMP_START,
    floor: Number.isFinite(fl) && fl >= 0 && fl <= 1 ? fl : HEADROOM_FLOOR,
  });
});

// Opt-in PII redaction (Phase 3.6). Default off. Scoped to the caller's org.
settingsRouter.get('/pii-redaction', (req: Request, res: Response) => {
  const orgId = req.orgId ?? 1;
  res.json({ enabled: isPiiRedactionEnabled(orgId) });
});

settingsRouter.put('/pii-redaction', (req: Request, res: Response) => {
  const orgId = req.orgId ?? 1;
  const { enabled } = req.body as { enabled?: unknown };
  if (typeof enabled !== 'boolean') {
    res.status(400).json({
      error: { message: 'enabled must be a boolean', type: 'invalid_request_error' },
    });
    return;
  }
  setPiiRedactionEnabled(orgId, enabled);
  res.json({ enabled: isPiiRedactionEnabled(orgId) });
});

// Get the saved fusion default config (panel mode, models, judge, k, strategy).
settingsRouter.get('/fusion', (_req: Request, res: Response) => {
  res.json({ config: getSavedFusionConfig(), maxK: getFusionMaxK() });
});

// Save the fusion default config. A request's inline `fusion` field still
// overrides this per call (see services/fusion.ts resolveEffectiveConfig).
settingsRouter.put('/fusion', (req: Request, res: Response) => {
  const parsed = savedFusionConfigSchema.safeParse(req.body);
  if (!parsed.success) {
    const detail = parsed.error.errors.map(e => (e.path.length ? `${e.path.join('.')}: ${e.message}` : e.message)).slice(0, 5).join(', ');
    res.status(400).json({ error: { message: `Invalid fusion config: ${detail}`, type: 'invalid_request_error' } });
    return;
  }
  const saved = setSavedFusionConfig(parsed.data);
  res.json({ config: saved, maxK: getFusionMaxK() });
});

// Get the unified API key
settingsRouter.get('/api-key', (_req: Request, res: Response) => {
  res.json({ apiKey: getUnifiedApiKey() });
});

// Regenerate the unified API key
settingsRouter.post('/api-key/regenerate', (_req: Request, res: Response) => {
  const newKey = regenerateUnifiedKey();
  res.json({ apiKey: newKey });
});

// Get the proxy settings
settingsRouter.get('/proxy', (_req: Request, res: Response) => {
  res.json({
    proxyUrl: getProxyUrl(),
    enabled: isProxyEnabled(),
    bypassPlatforms: getProxyBypassPlatforms(),
    active: isProxyActive(),
  });
});

// Set the proxy settings. Accepts partial updates: proxyUrl, enabled, bypassPlatforms.
settingsRouter.put('/proxy', (req: Request, res: Response) => {
  const { proxyUrl, enabled, bypassPlatforms } = req.body as {
    proxyUrl?: string;
    enabled?: boolean;
    bypassPlatforms?: string[];
  };

  // --- proxyUrl ---
  if (typeof proxyUrl === 'string') {
    const trimmed = proxyUrl.trim();
    if (trimmed) {
      try {
        const u = new URL(trimmed);
        if (!['http:', 'https:', 'socks5:', 'socks4:'].includes(u.protocol)) {
          res.status(400).json({
            error: { message: 'Proxy URL must use http, https, socks5, or socks4 scheme', type: 'invalid_request_error' },
          });
          return;
        }
      } catch {
        res.status(400).json({
          error: { message: 'Invalid proxy URL — must be a valid URL like socks5://host:port', type: 'invalid_request_error' },
        });
        return;
      }
      setSetting('proxy_url', trimmed);
    } else {
      setSetting('proxy_url', '');
    }
    applyProxyUrl(trimmed);
  }

  // --- enabled ---
  if (typeof enabled === 'boolean') {
    setSetting('proxy_enabled', enabled ? '1' : '0');
    applyProxyEnabled(enabled);
  }

  // --- bypassPlatforms ---
  if (Array.isArray(bypassPlatforms)) {
    const csv = bypassPlatforms.map(s => s.trim()).filter(Boolean).join(',');
    setSetting('proxy_bypass', csv);
    applyProxyBypass(csv);
  }

  res.json({
    proxyUrl: getProxyUrl(),
    enabled: isProxyEnabled(),
    bypassPlatforms: getProxyBypassPlatforms(),
    active: isProxyActive(),
  });
});
