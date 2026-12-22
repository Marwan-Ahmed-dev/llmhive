import type { ChatCompletionResponse, ChatMessage, ChatToolDefinition } from '@freellmapi/shared/types.js';
import type { CompletionOptions } from '../providers/base.js';
import { contentToString } from '../lib/content.js';

export interface GeminiPart {
  text?: string;
  functionCall?: { name: string; args?: Record<string, unknown> };
  functionResponse?: { name: string; response?: Record<string, unknown> };
}

export interface GeminiContent {
  role?: 'user' | 'model' | 'function' | 'system';
  parts?: GeminiPart[];
}

export interface GeminiGenerateRequest {
  contents: GeminiContent[];
  systemInstruction?: { parts?: GeminiPart[] };
  generationConfig?: {
    temperature?: number;
    topP?: number;
    maxOutputTokens?: number;
    stopSequences?: string[];
  };
  tools?: Array<{
    functionDeclarations?: Array<{
      name: string;
      description?: string;
      parameters?: Record<string, unknown>;
    }>;
  }>;
}

export function geminiToOpenAI(req: GeminiGenerateRequest): {
  messages: ChatMessage[];
  options: CompletionOptions;
} {
  const messages: ChatMessage[] = [];

  const sysText = (req.systemInstruction?.parts ?? [])
    .map(p => p.text ?? '')
    .filter(Boolean)
    .join('\n');
  if (sysText) {
    messages.push({ role: 'system', content: sysText });
  }

  for (const turn of req.contents ?? []) {
    const parts = turn.parts ?? [];
    const role = turn.role === 'model' ? 'assistant' : turn.role === 'system' ? 'system' : 'user';
    const textParts: string[] = [];
    const toolCalls: NonNullable<ChatMessage['tool_calls']> = [];
    const toolResponses: ChatMessage[] = [];

    for (const p of parts) {
      if (typeof p.text === 'string' && p.text.length > 0) {
        textParts.push(p.text);
      } else if (p.functionCall?.name) {
        toolCalls.push({
          id: `call_gem_${toolCalls.length + 1}`,
          type: 'function',
          function: {
            name: p.functionCall.name,
            arguments: JSON.stringify(p.functionCall.args ?? {}),
          },
        });
      } else if (p.functionResponse?.name) {
        toolResponses.push({
          role: 'tool',
          name: p.functionResponse.name,
          tool_call_id: `call_gem_${p.functionResponse.name}`,
          content: JSON.stringify(p.functionResponse.response ?? {}),
        });
      }
    }

    if (toolResponses.length > 0) {
      messages.push(...toolResponses);
    }
    if (textParts.length > 0 || toolCalls.length > 0) {
      messages.push({
        role,
        content: textParts.join('\n'),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      });
    }
  }

  const tools: ChatToolDefinition[] = [];
  for (const tg of req.tools ?? []) {
    for (const fd of tg.functionDeclarations ?? []) {
      tools.push({
        type: 'function',
        function: {
          name: fd.name,
          ...(fd.description ? { description: fd.description } : {}),
          ...(fd.parameters ? { parameters: fd.parameters } : {}),
        },
      });
    }
  }

  const options: CompletionOptions = {
    ...(req.generationConfig?.temperature !== undefined ? { temperature: req.generationConfig.temperature } : {}),
    ...(req.generationConfig?.topP !== undefined ? { top_p: req.generationConfig.topP } : {}),
    ...(req.generationConfig?.maxOutputTokens !== undefined ? { max_tokens: req.generationConfig.maxOutputTokens } : {}),
    ...(req.generationConfig?.stopSequences?.length ? { stop: req.generationConfig.stopSequences } : {}),
    ...(tools.length > 0 ? { tools } : {}),
  };

  return { messages, options };
}

function mapFinishReason(reason: string | null | undefined): string {
  switch (reason) {
    case 'stop': return 'STOP';
    case 'length': return 'MAX_TOKENS';
    case 'content_filter': return 'SAFETY';
    case 'tool_calls': return 'STOP';
    default: return 'STOP';
  }
}

export function openAIToGemini(resp: ChatCompletionResponse) {
  const choice = resp.choices?.[0];
  const msg = choice?.message;
  const parts: GeminiPart[] = [];
  const text = contentToString(msg?.content ?? '');
  if (text) parts.push({ text });
  for (const tc of msg?.tool_calls ?? []) {
    let args: Record<string, unknown> = {};
    try { args = JSON.parse(tc.function.arguments || '{}'); } catch {}
    parts.push({ functionCall: { name: tc.function.name, args } });
  }
  const promptTokens = resp.usage?.prompt_tokens ?? 0;
  const candidatesTokens = resp.usage?.completion_tokens ?? 0;
  return {
    candidates: [
      {
        index: 0,
        content: { role: 'model', parts },
        finishReason: mapFinishReason(choice?.finish_reason),
      },
    ],
    usageMetadata: {
      promptTokenCount: promptTokens,
      candidatesTokenCount: candidatesTokens,
      totalTokenCount: resp.usage?.total_tokens ?? promptTokens + candidatesTokens,
    },
    modelVersion: resp.model,
  };
}

export function estimateGeminiTokens(req: GeminiGenerateRequest): number {
  let chars = 0;
  for (const p of req.systemInstruction?.parts ?? []) chars += (p.text ?? '').length;
  for (const c of req.contents ?? []) {
    for (const p of c.parts ?? []) {
      chars += (p.text ?? '').length;
      if (p.functionCall) chars += JSON.stringify(p.functionCall).length;
      if (p.functionResponse) chars += JSON.stringify(p.functionResponse).length;
    }
  }
  return Math.max(1, Math.ceil(chars / 4));
}
