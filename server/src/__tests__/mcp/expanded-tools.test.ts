import { describe, it, expect, beforeEach } from 'vitest';
import { initDb } from '../../db/index.js';
import { handleMcpRequest, listMcpTools } from '../../mcp/server.js';

describe('Expanded MCP tools (Phase 3)', () => {
  beforeEach(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
    initDb(':memory:');
  });

  it('lists all 8 tools and executes the 6 read-only observability tools', () => {
    const names = listMcpTools().map(t => t.name);
    for (const expected of [
      'chat_completion',
      'web_search',
      'list_models',
      'provider_health',
      'free_tier_status',
      'quota_forecast',
      'compression_stats',
      'routing_strategy',
    ]) {
      expect(names).toContain(expected);
    }

    const models = handleMcpRequest({
      jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'list_models', arguments: { limit: 5 } },
    });
    expect(models.error).toBeUndefined();
    expect((models.result as any).count).toBeGreaterThan(0);

    for (const toolName of ['provider_health', 'free_tier_status', 'quota_forecast', 'compression_stats', 'routing_strategy']) {
      const resp = handleMcpRequest({
        jsonrpc: '2.0', id: toolName, method: 'tools/call',
        params: { name: toolName, arguments: {} },
      });
      expect(resp.error).toBeUndefined();
      expect(resp.result).toBeDefined();
    }
  });
});
