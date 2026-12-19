import { describe, expect, it } from 'vitest';
import {
  AnthropicProvider,
  GeminiProvider,
  OpenAIProvider,
  ProviderRegistry,
} from '../src/index.js';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

describe('Phase C: Multimodal OpenAI, Anthropic & Gemini providers', () => {
  it('sends multimodal image_url payloads through OpenAIProvider', async () => {
    let capturedBody: any = null;
    const provider = new OpenAIProvider({
      apiKey: 'sk-test',
      fetchImpl: (async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}'));
        return new Response(
          JSON.stringify({
            model: 'gpt-4.1',
            choices: [
              {
                finish_reason: 'stop',
                message: { content: 'Matches Figma layout.' },
              },
            ],
            usage: { prompt_tokens: 120, completion_tokens: 15 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    const res = await provider.complete({
      model: 'gpt-4.1',
      messages: [
        { role: 'system', content: 'UI Reviewer' },
        {
          role: 'user',
          content: 'Compare screenshot against Figma.',
          images: [{ mimeType: 'image/png', base64: TINY_PNG_BASE64, label: 'Figma' }],
        },
      ],
    });

    expect(res.text).toBe('Matches Figma layout.');
    const userContent = capturedBody.messages[1].content;
    expect(Array.isArray(userContent)).toBe(true);
    expect(userContent.some((p: any) => p.type === 'image_url' && p.image_url.url.includes(TINY_PNG_BASE64))).toBe(true);
  });

  it('supports AnthropicProvider tool_use, multimodal base64 images, and cache usage', async () => {
    let capturedBody: any = null;
    let capturedHeaders: Record<string, string> = {};
    const anthropic = new AnthropicProvider({
      apiKey: 'sk-ant-test',
      fetchImpl: (async (_url, init) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}'));
        capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response(
          JSON.stringify({
            model: 'claude-sonnet-4-5',
            stop_reason: 'tool_use',
            content: [
              { type: 'text', text: 'Inspecting UI' },
              {
                type: 'tool_use',
                id: 'toolu_01',
                name: 'submit_output',
                input: { verdict: 'PASS' },
              },
            ],
            usage: {
              input_tokens: 500,
              output_tokens: 80,
              cache_read_input_tokens: 200,
              cache_creation_input_tokens: 50,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    const registry = new ProviderRegistry().register(anthropic);
    const { providerId, response } = await registry.complete('anthropic:claude-sonnet-4-5', {
      messages: [
        { role: 'system', content: 'You are a UI reviewer.' },
        {
          role: 'user',
          content: 'Check visual alignment.',
          images: [{ mimeType: 'image/png', base64: TINY_PNG_BASE64, label: 'Preview' }],
        },
      ],
      tools: [
        {
          name: 'submit_output',
          description: 'Submit review',
          parameters: { type: 'object', properties: { verdict: { type: 'string' } } },
        },
      ],
      toolChoice: { name: 'submit_output' },
    });

    expect(providerId).toBe('anthropic');
    expect(capturedHeaders['x-api-key']).toBe('sk-ant-test');
    expect(capturedBody.system).toBe('You are a UI reviewer.');
    expect(
      capturedBody.messages[0].content.some(
        (b: any) => b.type === 'image' && b.source.data === TINY_PNG_BASE64,
      ),
    ).toBe(true);
    expect(response.finishReason).toBe('tool_calls');
    expect(response.toolCalls[0]).toEqual({
      id: 'toolu_01',
      name: 'submit_output',
      arguments: { verdict: 'PASS' },
    });
    expect(response.usage.cacheReadTokens).toBe(200);
    expect(response.usage.cacheWriteTokens).toBe(50);
  });

  it('supports GeminiProvider functionCall, multimodal inlineData images, and usageMetadata', async () => {
    let capturedUrl = '';
    let capturedBody: any = null;
    const gemini = new GeminiProvider({
      apiKey: 'AIzaTestKey123',
      fetchImpl: (async (url, init) => {
        capturedUrl = String(url);
        capturedBody = JSON.parse(String(init?.body ?? '{}'));
        return new Response(
          JSON.stringify({
            modelVersion: 'gemini-2.5-pro',
            candidates: [
              {
                finishReason: 'STOP',
                content: {
                  parts: [
                    {
                      functionCall: {
                        name: 'submit_output',
                        args: { verdict: 'PASS' },
                      },
                    },
                  ],
                },
              },
            ],
            usageMetadata: {
              promptTokenCount: 300,
              candidatesTokenCount: 40,
              cachedContentTokenCount: 100,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }) as typeof fetch,
    });

    const registry = new ProviderRegistry().register(gemini);
    const { providerId, response } = await registry.complete('gemini:gemini-2.5-pro', {
      messages: [
        { role: 'system', content: 'Design Inspector' },
        {
          role: 'user',
          content: 'Inspect Figma design.',
          images: [{ mimeType: 'image/png', base64: TINY_PNG_BASE64 }],
        },
      ],
      tools: [
        {
          name: 'submit_output',
          description: 'Submit brief',
          parameters: { type: 'object', properties: { verdict: { type: 'string' } } },
        },
      ],
      toolChoice: { name: 'submit_output' },
    });

    expect(providerId).toBe('gemini');
    expect(capturedUrl).toContain('/models/gemini-2.5-pro:generateContent');
    expect(capturedBody.systemInstruction.parts[0].text).toBe('Design Inspector');
    expect(
      capturedBody.contents[0].parts.some(
        (p: any) => p.inlineData?.data === TINY_PNG_BASE64,
      ),
    ).toBe(true);
    expect(response.finishReason).toBe('tool_calls');
    expect(response.toolCalls[0]?.arguments).toEqual({ verdict: 'PASS' });
    expect(response.usage.inputTokens).toBe(300);
    expect(response.usage.cacheReadTokens).toBe(100);
  });
});
