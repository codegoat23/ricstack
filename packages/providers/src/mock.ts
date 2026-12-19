import type { ModelProvider, ProviderRequest, ProviderResponse } from './types.js';

export type MockProviderHandler = (
  request: ProviderRequest,
  callIndex: number,
) => ProviderResponse | Promise<ProviderResponse>;

export class MockProvider implements ModelProvider {
  readonly id = 'mock';
  readonly requests: ProviderRequest[] = [];
  private readonly handler: MockProviderHandler;

  constructor(handler?: MockProviderHandler) {
    this.handler =
      handler ??
      (() => ({
        text: 'Mock response',
        toolCalls: [],
        usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0 },
        finishReason: 'stop',
        rawModel: 'mock:default',
      }));
  }

  async complete(request: ProviderRequest): Promise<ProviderResponse> {
    const idx = this.requests.length;
    this.requests.push(request);
    return this.handler(request, idx);
  }
}
