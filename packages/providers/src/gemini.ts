import { parseRetryAfterHeader, RateLimitError } from '@ricstack/core';
import type {
  ModelProvider,
  ProviderMessage,
  ProviderRequest,
  ProviderResponse,
  ToolCall,
} from './types.js';

export interface GeminiProviderOptions {
  apiKey: string;
  baseUrl?: string;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

function toGeminiPayload(messages: ProviderMessage[]): {
  systemInstruction?: Record<string, unknown>;
  contents: Array<Record<string, unknown>>;
} {
  const systemParts: string[] = [];
  const contents: Array<Record<string, unknown>> = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      if (msg.content.trim()) systemParts.push(msg.content);
      continue;
    }

    if (msg.role === 'user') {
      const parts: Array<Record<string, unknown>> = [{ text: msg.content }];
      for (const img of msg.images ?? []) {
        if (img.label) {
          parts.push({ text: `[Image: ${img.label}]` });
        }
        parts.push({
          inlineData: {
            mimeType: img.mimeType,
            data: img.base64,
          },
        });
      }
      contents.push({ role: 'user', parts });
      continue;
    }

    if (msg.role === 'assistant') {
      const parts: Array<Record<string, unknown>> = [];
      if (msg.content) {
        parts.push({ text: msg.content });
      }
      for (const tc of msg.toolCalls ?? []) {
        parts.push({
          functionCall: {
            name: tc.name,
            args: tc.arguments,
          },
        });
      }
      contents.push({ role: 'model', parts: parts.length > 0 ? parts : [{ text: '' }] });
      continue;
    }

    if (msg.role === 'tool') {
      const fnRespPart = {
        functionResponse: {
          name: msg.name,
          response: { output: msg.content },
        },
      };
      const prev = contents[contents.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.parts)) {
        (prev.parts as Array<Record<string, unknown>>).push(fnRespPart);
      } else {
        contents.push({ role: 'user', parts: [fnRespPart] });
      }
    }
  }

  return {
    ...(systemParts.length > 0
      ? { systemInstruction: { parts: [{ text: systemParts.join('\n\n') }] } }
      : {}),
    contents,
  };
}

export class GeminiProvider implements ModelProvider {
  readonly id = 'gemini';
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: GeminiProviderOptions) {
    if (!options.apiKey) {
      throw new Error('GeminiProvider requires an apiKey (set GEMINI_API_KEY or connect in dashboard)');
    }
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? 'https://generativelanguage.googleapis.com/v1beta').replace(
      /\/$/,
      '',
    );
    this.maxRetries = options.maxRetries ?? 2;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    const converted = toGeminiPayload(request.messages);
    const body: Record<string, unknown> = {
      contents: converted.contents,
      ...(converted.systemInstruction ? { systemInstruction: converted.systemInstruction } : {}),
    };

    const generationConfig: Record<string, unknown> = {};
    if (request.temperature !== undefined) generationConfig.temperature = request.temperature;
    if (request.maxOutputTokens !== undefined) {
      generationConfig.maxOutputTokens = request.maxOutputTokens;
    }
    if (Object.keys(generationConfig).length > 0) {
      body.generationConfig = generationConfig;
    }

    if (request.tools && request.tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: request.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      ];
      if (request.toolChoice) {
        if (request.toolChoice === 'auto') {
          body.toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
        } else if (request.toolChoice === 'required') {
          body.toolConfig = { functionCallingConfig: { mode: 'ANY' } };
        } else {
          body.toolConfig = {
            functionCallingConfig: {
              mode: 'ANY',
              allowedFunctionNames: [request.toolChoice.name],
            },
          };
        }
      }
    }

    const endpoint = `${this.baseUrl}/models/${encodeURIComponent(request.model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

    let lastErr: Error | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: request.signal,
        });

        if (res.status === 429 || res.status >= 500) {
          const errText = await res.text().catch(() => '');
          const message = `Gemini API error (${res.status}): ${errText.slice(0, 400)}`;
          if (res.status === 429) {
            const resetAt = parseRetryAfterHeader(res.headers.get('retry-after'));
            lastErr = new RateLimitError(message, resetAt);
          } else {
            lastErr = new Error(message);
          }
          if (attempt < this.maxRetries) {
            await new Promise((r) => setTimeout(r, 350 * (attempt + 1)));
            continue;
          }
          throw lastErr;
        }

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`Gemini API error (${res.status}): ${errText.slice(0, 400)}`);
        }

        const data = (await res.json()) as Record<string, any>;
        const candidate = data.candidates?.[0];
        const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
        const textParts: string[] = [];
        const toolCalls: ToolCall[] = [];

        for (const part of parts) {
          if (typeof part?.text === 'string') {
            textParts.push(part.text);
          } else if (part?.functionCall) {
            toolCalls.push({
              id: `gemini_call_${toolCalls.length + 1}`,
              name: String(part.functionCall.name ?? ''),
              arguments:
                part.functionCall.args && typeof part.functionCall.args === 'object'
                  ? (part.functionCall.args as Record<string, unknown>)
                  : {},
            });
          }
        }

        const rawFinish = candidate?.finishReason;
        const finishReason: ProviderResponse['finishReason'] =
          toolCalls.length > 0
            ? 'tool_calls'
            : rawFinish === 'MAX_TOKENS'
              ? 'length'
              : rawFinish === 'STOP'
                ? 'stop'
                : 'other';

        const usage = data.usageMetadata ?? {};
        return {
          text: textParts.length > 0 ? textParts.join('\n') : null,
          toolCalls,
          usage: {
            inputTokens: Number(usage.promptTokenCount ?? 0),
            outputTokens: Number(usage.candidatesTokenCount ?? 0),
            cacheReadTokens: Number(usage.cachedContentTokenCount ?? 0),
            cacheWriteTokens: 0,
          },
          finishReason,
          rawModel: data.modelVersion ?? request.model,
        };
      } catch (err) {
        lastErr = err as Error;
        if (attempt >= this.maxRetries || request.signal?.aborted) {
          throw lastErr;
        }
      }
    }

    throw lastErr ?? new Error('Gemini API request failed');
  }
}
