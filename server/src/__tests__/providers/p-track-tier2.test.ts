import { describe, it, expect } from 'vitest';
import { getProvider, hasProvider } from '../../providers/index.js';

// P-Track Tier 2: DashScope, DeepSeek, Moonshot CN, aihubmix, Friendli.
// All OpenAI-compatible aggregators with a free tier (signup credit or
// recurring grant). Verify they're discoverable through getProvider /
// hasProvider so the dashboard's "Add Key" UI can find them.
describe('P-Track Tier 2 provider registration', () => {
  for (const [platform, expectedHost] of [
    ['dashscope', 'dashscope.aliyuncs.com'],
    ['deepseek', 'api.deepseek.com'],
    ['moonshot-cn', 'api.moonshot.cn'],
    ['aihubmix', 'aihubmix.com'],
    ['friendli', 'api.friendli.ai'],
  ] as const) {
    it(`registers ${platform} with a working baseUrl`, () => {
      expect(hasProvider(platform)).toBe(true);
      const p = getProvider(platform as any);
      expect(p).toBeDefined();
      expect(p!.name).toBeTruthy();
      expect((p as any).baseUrl).toContain(expectedHost);
    });

    it(`${platform} uses Bearer auth (not keyless)`, () => {
      const p = getProvider(platform as any)!;
      // Tier 2 providers all require a user account key. (Pollinations /
      // OVH / Kilo are keyless; the Tier 2 set is not.)
      expect(p.keyless).toBe(false);
    });
  }
});
