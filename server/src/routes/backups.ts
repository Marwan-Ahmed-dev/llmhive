import { Router } from 'express';
import type { Request, Response } from 'express';
import { getDb } from '../db/index.js';
import { createBackup, listBackups, readBackupEnvelope, restoreBackup } from '../services/backups.js';

export const backupsRouter = Router();

function ensureAdminOrOwner(req: Request, res: Response): boolean {
  if (!req.user?.userId) return true;
  const orgId = req.orgId ?? 1;
  const member = getDb()
    .prepare('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?')
    .get(orgId, req.user.userId) as { role: string } | undefined;
  if (member && member.role !== 'owner' && member.role !== 'admin') {
    res.status(403).json({ error: { message: 'Only org owners or admins can manage encrypted backups' } });
    return false;
  }
  return true;
}

// GET /api/backups
backupsRouter.get('/', (req: Request, res: Response) => {
  res.json({ backups: listBackups(req.orgId ?? 1) });
});

// POST /api/backups
backupsRouter.post('/', (req: Request, res: Response) => {
  if (!ensureAdminOrOwner(req, res)) return;
  try {
    const meta = createBackup(req.orgId ?? 1);
    res.status(201).json(meta);
  } catch (err: unknown) {
    res.status(500).json({ error: { message: err instanceof Error ? err.message : 'Backup creation failed' } });
  }
});

// GET /api/backups/:id/download
backupsRouter.get('/:id/download', (req: Request, res: Response) => {
  if (!ensureAdminOrOwner(req, res)) return;
  const id = String(req.params.id);
  const env = readBackupEnvelope(req.orgId ?? 1, id);
  if (!env) {
    res.status(404).json({ error: { message: 'Backup not found' } });
    return;
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${id}.enc.json"`);
  res.send(JSON.stringify(env, null, 2));
});

// POST /api/backups/restore — restore either by `{ id }` or inline `{ envelope }`
backupsRouter.post('/restore', (req: Request, res: Response) => {
  if (!ensureAdminOrOwner(req, res)) return;
  const orgId = req.orgId ?? 1;
  const body = (req.body ?? {}) as { id?: string; envelope?: unknown };
  const envelope = body.id
    ? readBackupEnvelope(orgId, String(body.id))
    : (body.envelope as Parameters<typeof restoreBackup>[1] | undefined);
  if (!envelope) {
    res.status(404).json({ error: { message: 'Backup envelope not found' } });
    return;
  }
  try {
    const summary = restoreBackup(orgId, envelope);
    res.json({ success: true, ...summary });
  } catch (err: unknown) {
    res.status(400).json({ error: { message: err instanceof Error ? err.message : 'Backup restore failed' } });
  }
});
