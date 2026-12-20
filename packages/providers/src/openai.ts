import { parseRetryAfterHeader, RateLimitError } from '@ricstack/core';
import type {
  ModelProvider,
  ProviderMessage,
  ProviderRequest,
  ProviderResponse,
  ToolCall,
} from './types.js';

export interface OpenAIProviderOptions {
  id?: string;
  apiKey: string;
  baseUrl?: string;
  organization?: string;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

function toOpenAIMessages(messages: ProviderMessage[]): Array<Record<string, unknown>> {
  return messages.map((msg) => {
    if (msg.role === 'tool') {
      return {
        role: 'tool',
        tool_call_id: msg.toolCallId,
        content: msg.content,
      };
    }
    if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
      return {
        role: 'assistant',
        content: msg.content,
        tool_calls: msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments),
          },
        })),
      };
    }
    if (msg.role === 'user' && msg.images && msg.images.length > 0) {
      const parts: Array<Record<string, unknown>> = [{ type: 'text', text: msg.content }];
      for (const img of msg.images) {
        if (img.label) {
          parts.push({ type: 'text', text: `[Image: ${img.label}]` });
        }
        parts.push({
          type: 'image_url',
          image_url: {
            url: `data:${img.mimeType};base64,${img.base64}`,
          },
        });
      }
      return { role: 'user', content: parts };
    }
    return {
      role: msg.role,
      content: msg.content ?? '',
    };
  });
}

export class OpenAIProvider implements ModelProvider {
  readonly id: string;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly organization?: string;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAIProviderOptions) {
    if (!options.apiKey) {
      throw new Error('OpenAIProvider requires an apiKey (set OPENAI_API_KEY)');
    }
    this.id = options.id ?? 'openai';
    this.apiKey = options.apiKey;
    this.baseUrl = (options.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '');
    this.organization = options.organization;
    this.maxRetries = options.maxRetries ?? 2;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    const body: Record<string, unknown> = {
      model: request.model,
      messages: toOpenAIMessages(request.messages),
    };

    if (request.temperature !== undefined) {
      body.temperature = request.temperature;
    }
    if (request.maxOutputTokens !== undefined) {
      body.max_completion_tokens = request.maxOutputTokens;
    }
    if (request.tools && request.tools.length > 0) {
      body.tools = request.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
      if (request.toolChoice) {
        if (typeof request.toolChoice === 'string') {
          body.tool_choice = request.toolChoice;
        } else {
          body.tool_choice = { type: 'function', function: { name: request.toolChoice.name } };
        }
      }
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${this.apiKey}`,
    };
    if (this.organization) {
      headers['OpenAI-Organization'] = this.organization;
    }

    let lastErr: Error | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers,
          body: JSON.stringify(body),
          signal: request.signal,
        });

        if (res.status === 429 || res.status >= 500) {
          const errText = await res.text().catch(() => '');
          const message = `OpenAI API error (${res.status}): ${errText.slice(0, 400)}`;
          if (res.status === 429) {
            const resetAt = parseRetryAfterHeader(res.headers.get('retry-after'));
            lastErr = new RateLimitError(message, resetAt);
          } else {
            lastErr = new Error(message);
          }
          if (attempt < this.maxRetries) {
            await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
            continue;
          }
          throw lastErr;
        }

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          throw new Error(`OpenAI API error (${res.status}): ${errText.slice(0, 400)}`);
        }

        const data = (await res.json()) as Record<string, any>;
        const choice = data.choices?.[0];
        if (!choice?.message) {
          throw new Error('OpenAI API returned no message choices');
        }

        const toolCalls: ToolCall[] = (choice.message.tool_calls ?? []).map((tc: any) => {
          let parsedArgs: Record<string, unknown> = {};
          try {
            parsedArgs = tc.function?.arguments ? JSON.parse(tc.function.arguments) : {};
          } catch {
            parsedArgs = { _raw: tc.function?.arguments ?? '' };
          }
          return {
            id: String(tc.id),
            name: String(tc.function?.name ?? ''),
            arguments: parsedArgs,
          };
        });

        const rawFinish = choice.finish_reason;
        const finishReason: ProviderResponse['finishReason'] =
          rawFinish === 'stop' || rawFinish === 'tool_calls' || rawFinish === 'length'
            ? rawFinish
            : 'other';

        const usage = data.usage ?? {};
        const cachedTokens = usage.prompt_tokens_details?.cached_tokens ?? 0;

        return {
          text: choice.message.content ?? null,
          toolCalls,
          usage: {
            inputTokens: Number(usage.prompt_tokens ?? 0),
            outputTokens: Number(usage.completion_tokens ?? 0),
            cacheReadTokens: Number(cachedTokens),
            cacheWriteTokens: 0,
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

    throw lastErr ?? new Error('OpenAI API request failed');
  }
}
