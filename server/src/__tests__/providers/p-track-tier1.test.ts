import { describe, it, expect } from 'vitest';
import { getProvider, hasProvider } from '../../providers/index.js';

// P-Track Tier 1: Together AI, Fireworks AI, DeepInfra. These providers
// extend the openai-compat shim and reuse the standard chat-completion +
// streaming surface. Each is registered at module load with the right
// baseUrl; verify they're discoverable through getProvider/hasProvider so
// the dashboard's "Add Key" UI can find them.
describe('P-Track Tier 1 provider registration', () => {
  for (const [platform, expectedHost] of [
    ['together', 'api.together.xyz'],
    ['fireworks', 'api.fireworks.ai'],
    ['deepinfra', 'api.deepinfra.com'],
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
      // Keyless providers (Kilo, Pollinations, OVH) skip the Authorization
      // header. Tier 1 providers all require an account key.
      expect(p.keyless).toBe(false);
    });
  }
});