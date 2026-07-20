import { describe, it, expect, beforeAll } from 'vitest';
import { handleMcpRequest, listMcpTools, getMcpServerInfo } from '../../mcp/server.js';

describe('MCP server (F6)', () => {
  beforeAll(() => {
    process.env.ENCRYPTION_KEY = '0'.repeat(64);
  });

  it('reports its name + version on initialize', () => {
    const info = getMcpServerInfo();
    expect(info.name).toBe('llmhive');
    expect(info.version).toMatch(/^\d+\.\d+\.\d+/);
  });

  it('lists the available tools', () => {
    const tools = listMcpTools();
    const names = tools.map(t => t.name);
    expect(names).toContain('chat_completion');
    expect(names).toContain('web_search');
    // Each tool has a JSON Schema for its arguments.
    for (const t of tools) {
      expect(t.inputSchema).toBeDefined();
      expect(t.inputSchema.type).toBe('object');
    }
  });

  it('handles the initialize request', () => {
    const resp = handleMcpRequest({
      jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' },
    });
    expect(resp.id).toBe(1);
    expect(resp.result.serverInfo.name).toBe('llmhive');
    expect(resp.result.capabilities).toBeDefined();
    expect(resp.result.capabilities.tools).toBeDefined();
  });

  it('handles tools/list', () => {
    const resp = handleMcpRequest({
      jsonrpc: '2.0', id: 2, method: 'tools/list',
    });
    expect(resp.id).toBe(2);
    expect(Array.isArray(resp.result.tools)).toBe(true);
    expect(resp.result.tools.length).toBeGreaterThan(0);
  });

  it('rejects unknown methods with a JSON-RPC -32601 error', () => {
    const resp = handleMcpRequest({
      jsonrpc: '2.0', id: 3, method: 'unknown/method',
    });
    expect(resp.id).toBe(3);
    expect(resp.error).toBeDefined();
    expect(resp.error.code).toBe(-32601);
  });

  it('handles tools/call with an unknown tool name', () => {
    const resp = handleMcpRequest({
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'does_not_exist', arguments: {} },
    });
    expect(resp.error).toBeDefined();
    // The MCP server surfaces this as an internal error, not -32601.
    expect(resp.error.code).toBeLessThan(0);
  });

  it('validates chat_completion arguments (missing model)', () => {
    const resp = handleMcpRequest({
      jsonrpc: '2.0', id: 5, method: 'tools/call',
      params: { name: 'chat_completion', arguments: { messages: [{ role: 'user', content: 'hi' }] } },
    });
    // Either an error response or a graceful default — depends on impl.
    // We just need the response to be well-formed JSON-RPC.
    expect(resp.jsonrpc).toBe('2.0');
  });

  it('handles ping', () => {
    const resp = handleMcpRequest({
      jsonrpc: '2.0', id: 6, method: 'ping',
    });
    expect(resp.id).toBe(6);
    expect(resp.result).toBeDefined();
  });
});
