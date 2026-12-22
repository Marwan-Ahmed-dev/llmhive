import type { ChatMessage } from '@freellmapi/shared/types.js';
import { getDb } from '../db/index.js';
import { contentToString } from '../lib/content.js';

export interface KeywordRule {
  id: number;
  profileId: number;
  profileName?: string;
  pattern: string;
  isRegex: boolean;
  priority: number;
  enabled: boolean;
  createdAt: string;
}

export function listRulesForProfile(profileId: number): KeywordRule[] {
  try {
    const rows = getDb().prepare(`
      SELECT r.id, r.profile_id, p.name AS profile_name, r.pattern, r.is_regex, r.priority, r.enabled, r.created_at
        FROM profile_keyword_rules r
        JOIN profiles p ON p.id = r.profile_id
       WHERE r.profile_id = ?
       ORDER BY r.priority ASC, r.id ASC
    `).all(profileId) as Array<{
      id: number; profile_id: number; profile_name: string; pattern: string;
      is_regex: number; priority: number; enabled: number; created_at: string;
    }>;
    return rows.map(r => ({
      id: r.id,
      profileId: r.profile_id,
      profileName: r.profile_name,
      pattern: r.pattern,
      isRegex: r.is_regex === 1,
      priority: r.priority,
      enabled: r.enabled === 1,
      createdAt: r.created_at,
    }));
  } catch {
    return [];
  }
}

export function createKeywordRule(input: {
  profileId: number;
  pattern: string;
  isRegex?: boolean;
  priority?: number;
  enabled?: boolean;
}): KeywordRule {
  if (input.isRegex) {
    // Validate regex eagerly so bad patterns fail with 400 on creation.
    new RegExp(input.pattern, 'i');
  }
  const db = getDb();
  const info = db.prepare(`
    INSERT INTO profile_keyword_rules (profile_id, pattern, is_regex, priority, enabled)
    VALUES (?, ?, ?, ?, ?)
  `).run(
    input.profileId,
    input.pattern,
    input.isRegex ? 1 : 0,
    input.priority ?? 100,
    input.enabled === false ? 0 : 1,
  );
  const created = listRulesForProfile(input.profileId).find(r => r.id === Number(info.lastInsertRowid));
  if (!created) throw new Error('Failed to load created keyword rule');
  return created;
}

export function deleteKeywordRule(profileId: number, ruleId: number): boolean {
  const info = getDb()
    .prepare('DELETE FROM profile_keyword_rules WHERE id = ? AND profile_id = ?')
    .run(ruleId, profileId);
  return info.changes > 0;
}

/** Match the last user message against enabled keyword/regex rules ordered by
 *  ascending priority. Returns the matching profile name (or null). */
export function matchKeywordRuleProfile(messages: ChatMessage[]): string | null {
  let lastUserText = '';
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user') {
      lastUserText = contentToString(messages[i]!.content ?? '');
      if (lastUserText) break;
    }
  }
  if (!lastUserText) return null;
  const lower = lastUserText.toLowerCase();

  try {
    const rows = getDb().prepare(`
      SELECT r.pattern, r.is_regex, p.name AS profile_name
        FROM profile_keyword_rules r
        JOIN profiles p ON p.id = r.profile_id
       WHERE r.enabled = 1
       ORDER BY r.priority ASC, r.id ASC
    `).all() as Array<{ pattern: string; is_regex: number; profile_name: string }>;

    for (const r of rows) {
      if (r.is_regex === 1) {
        try {
          if (new RegExp(r.pattern, 'i').test(lastUserText)) return r.profile_name;
        } catch {
          // Ignore invalid regex rows gracefully at runtime.
        }
      } else {
        if (lower.includes(r.pattern.toLowerCase())) return r.profile_name;
      }
    }
  } catch {
    return null;
  }
  return null;
}
