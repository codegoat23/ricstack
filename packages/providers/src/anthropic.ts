import { parseRetryAfterHeader, RateLimitError } from '@ricstack/core';
import type {
  ModelProvider,
  ProviderMessage,
  ProviderRequest,
  ProviderResponse,
  ToolCall,
} from './types.js';

export interface AnthropicProviderOptions {
  apiKey: string;
  baseUrl?: string;
  anthropicVersion?: string;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

function toAnthropicPayload(messages: ProviderMessage[]): {
  system?: string;
  messages: Array<Record<string, unknown>>;
} {
  const systemParts: string[] = [];
  const out: Array<Record<string, unknown>> = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      if (msg.content.trim()) systemParts.push(msg.content);
      continue;
    }

    if (msg.role === 'user') {
      if (msg.images && msg.images.length > 0) {
        const blocks: Array<Record<string, unknown>> = [{ type: 'text', text: msg.content }];
        for (const img of msg.images) {
          if (img.label) {
            blocks.push({ type: 'text', text: `[Image: ${img.label}]` });
          }
          blocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: img.mimeType,
              data: img.base64,
            },
          });
        }
        out.push({ role: 'user', content: blocks });
      } else {
        out.push({ role: 'user', content: msg.content });
      }
      continue;
    }

    if (msg.role === 'assistant') {
      const blocks: Array<Record<string, unknown>> = [];
      if (msg.content) {
        blocks.push({ type: 'text', text: msg.content });
      }
      for (const tc of msg.toolCalls ?? []) {
        blocks.push({
          type: 'tool_use',
          id: tc.id,
          name: tc.name,
          input: tc.arguments,
        });
      }
      out.push({
        role: 'assistant',
        content: blocks.length > 0 ? blocks : [{ type: 'text', text: '' }],
      });
      continue;
    }

    if (msg.role === 'tool') {
      const toolResultBlock = {
        type: 'tool_result',
        tool_use_id: msg.toolCallId,
        content: msg.content,
      };
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
        (prev.content as Array<Record<string, unknown>>).push(toolResultBlock);
      } else {
        out.push({ role: 'user', content: [toolResultBlock] });
      }
    }
  }

  return {
    ...(systemParts.length > 0 ? { system: systemParts.join('\n\n') } : {}),
    messages: out,
  };
}

export class AnthropicProvider implements ModelProvider {
  readonly id = 'anthropic';
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly anthropicVersion: string;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: AnthropicProviderOptions) {
    if (!options.apiKey) {
      throw new Error('AnthropicProvider requires an apiKey (set ANTHROPIC_API_KEY or connect in dashboard)');
    }
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? 'https://api.anthropic.com').replace(/\/$/, '');
    this.anthropicVersion = options.anthropicVersion ?? '2023-06-01';
    this.maxRetries = options.maxRetries ?? 2;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    const converted = toAnthropicPayload(request.messages);
    const body: Record<string, unknown> = {
      model: request.model,
      max_tokens: request.maxOutputTokens ?? 4096,
      messages: converted.messages,
      ...(converted.system ? { system: converted.system } : {}),
    };

    if (request.temperature !== undefined) {
      body.temperature = request.temperature;
    }
    if (request.tools && request.tools.length > 0) {
      body.tools = request.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
      }));
      if (request.toolChoice) {
        if (request.toolChoice === 'auto') {
          body.tool_choice = { type: 'auto' };
        } else if (request.toolChoice === 'required') {
          body.tool_choice = { type: 'any' };
        } else {
          body.tool_choice = { type: 'tool', name: request.toolChoice.name };
        }
      }
    }

    let lastErr: Error | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.fetchImpl(`${this.baseUrl}/v1/messages`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': this.apiKey,
            'anthropic-version': this.anthropicVersion,
          },
          body: JSON.stringify(body),
          signal: request.signal,
        });

        if (res.status === 429 || res.status >= 500) {
          const errText = await res.text().catch(() => '');
          const message = `Anthropic API error (${res.status}): ${errText.slice(0, 400)}`;
          if (res.status === 429) {
            const resetAt =
            parseRetryAfterHeader(res.headers.get('retry-after')) ??
            parseRetryAfterHeader(res.headers.get('anthropic-ratelimit-requests-reset')) ??
            parseRetryAfterHeader(res.headers.get('anthropic-ratelimit-tokens-reset'));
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
          throw new Error(`Anthropic API error (${res.status}): ${errText.slice(0, 400)}`);
        }

        const data = (await res.json()) as Record<string, any>;
        const contentBlocks = Array.isArray(data.content) ? data.content : [];
        const textParts: string[] = [];
        const toolCalls: ToolCall[] = [];

        for (const block of contentBlocks) {
          if (block?.type === 'text' && typeof block.text === 'string') {
            textParts.push(block.text);
          } else if (block?.type === 'tool_use') {
            toolCalls.push({
              id: String(block.id ?? `tool_${toolCalls.length + 1}`),
              name: String(block.name ?? ''),
              arguments:
                block.input && typeof block.input === 'object'
                  ? (block.input as Record<string, unknown>)
                  : {},
            });
          }
        }

        const rawStop = data.stop_reason;
        const finishReason: ProviderResponse['finishReason'] =
          rawStop === 'tool_use'
            ? 'tool_calls'
            : rawStop === 'max_tokens'
              ? 'length'
              : rawStop === 'end_turn' || rawStop === 'stop_sequence'
                ? 'stop'
                : 'other';

        const usage = data.usage ?? {};
        return {
          text: textParts.length > 0 ? textParts.join('\n') : null,
          toolCalls,
          usage: {
            inputTokens: Number(usage.input_tokens ?? 0),
            outputTokens: Number(usage.output_tokens ?? 0),
            cacheReadTokens: Number(usage.cache_read_input_tokens ?? 0),
            cacheWriteTokens: Number(usage.cache_creation_input_tokens ?? 0),
          },
          finishReason,
          rawModel: data.model,
        };
      } catch (err) {
        lastErr = err as Error;
        if (attempt >= this.maxRetries || request.signal?.aborted) {
          throw lastErr;
        }
      }
    }

    throw lastErr ?? new Error('Anthropic API request failed');
  }
}
