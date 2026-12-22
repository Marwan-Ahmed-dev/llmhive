import { OpenAICompatProvider } from './openai-compat.js';

export const DAILY_GATEWAY_ENDPOINTS = {
  meganova: 'https://api.meganova.ai/v1',
  voidai: 'https://api.voidai.app/v1',
  kado: 'https://api.kado.so/v1',
  munito: 'https://api.munito.ai/inference/v1',
} as const;

export type DailyGatewayId = keyof typeof DAILY_GATEWAY_ENDPOINTS;

const GATEWAY_NAMES: Record<DailyGatewayId, string> = {
  meganova: 'MegaNova',
  voidai: 'VoidAI',
  munito: 'Munito AI',
  kado: 'Kado',
};

/**
 * Shared adapter for daily-allowance OpenAI-compatible gateways
 * (MegaNova, VoidAI, Munito AI, Kado).
 */
export class DailyGateway extends OpenAICompatProvider {
  constructor(gateway: DailyGatewayId) {
    super({
      platform: gateway,
      name: GATEWAY_NAMES[gateway],
      baseUrl: DAILY_GATEWAY_ENDPOINTS[gateway],
      ...(gateway === 'munito' ? { extraHeaders: { 'munito-service-tier': 'flex' } } : {}),
      ...(gateway === 'voidai'
        ? {
            validateUrl: `${DAILY_GATEWAY_ENDPOINTS.voidai}/credits`,
            quotaProbe: {
              url: `${DAILY_GATEWAY_ENDPOINTS.voidai}/credits`,
              metric: 'credits',
              limitFields: ['daily_limit'],
              remainingFields: ['current_credits'],
              notes: 'Shared daily VoidAI credits',
            },
          }
        : {}),
    });
  }
}
