import { describe, expect, it } from 'vitest';
import { DEFAULT_PRICING_USD_PER_MILLION } from '@ricstack/core';
import {
  calculateUsageCostUsd,
  MockProvider,
  OpenAIProvider,
  parseModelSpec,
  ProviderRegistry,
} from '../src/index.js';

describe('@ricstack/providers', () => {
  it('parses model specs and routes through ProviderRegistry', async () => {
    expect(parseModelSpec('openai:gpt-4.1')).toEqual({ providerId: 'openai', modelName: 'gpt-4.1' });
    expect(parseModelSpec('gpt-4.1-mini')).toEqual({ providerId: 'openai', modelName: 'gpt-4.1-mini' });

    const mock = new MockProvider();
    const registry = new ProviderRegistry().register(mock);
    const res = await registry.complete('mock:default', {
      messages: [{ role: 'user', content: 'hello' }],
    });

    expect(res.providerId).toBe('mock');
    expect(res.response.text).toBe('Mock response');
    expect(mock.requests.length).toBe(1);
  });

  it('calculates normalized USD cost from pricing table', () => {
    const cost = calculateUsageCostUsd(
      'openai:gpt-4.1',
      { inputTokens: 500_000, outputTokens: 250_000, cacheReadTokens: 100_000 },
      DEFAULT_PRICING_USD_PER_MILLION,
    );
    // 0.5 * 2.0 + 0.25 * 8.0 + 0.1 * 0.5 = 1.0 + 2.0 + 0.05 = 3.05
    expect(cost).toBeCloseTo(3.05, 5);
  });

  it('formats OpenAI tool calls and parses usage cleanly via fetch', async () => {
    let capturedBody: any = null;
    const fakeFetch: typeof fetch = async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          model: 'gpt-4.1-2025-04-14',
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_1',
                    type: 'function',
                    function: {
                      name: 'submit_output',
                      arguments: JSON.stringify({ verdict: 'PASS' }),
                    },
                  },
                ],
              },
            },
          ],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 45,
            prompt_tokens_details: { cached_tokens: 20 },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const openai = new OpenAIProvider({ apiKey: 'sk-test-key', fetchImpl: fakeFetch });
    const res = await openai.complete({
      model: 'gpt-4.1',
      messages: [{ role: 'user', content: 'review this' }],
      tools: [
        {
          name: 'submit_output',
          description: 'Submit structured output',
          parameters: { type: 'object', properties: { verdict: { type: 'string' } } },
        },
      ],
      toolChoice: 'auto',
    });

    expect(capturedBody.model).toBe('gpt-4.1');
    expect(res.toolCalls).toEqual([
      { id: 'call_1', name: 'submit_output', arguments: { verdict: 'PASS' } },
    ]);
    expect(res.usage).toEqual({
      inputTokens: 120,
      outputTokens: 45,
      cacheReadTokens: 20,
      cacheWriteTokens: 0,
    });
  });
});
