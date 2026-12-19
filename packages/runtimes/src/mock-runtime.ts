import type { AgentRunRequest, AgentRunResult, AgentRuntime } from './types.js';

export type MockRuntimeHandler = (
  request: AgentRunRequest<any>,
  callIndex: number,
) => unknown | Promise<unknown>;

export class MockRuntime implements AgentRuntime {
  readonly id: string;
  readonly calls: Array<AgentRunRequest<any>> = [];
  private readonly handler: MockRuntimeHandler;

  constructor(handler: MockRuntimeHandler, id = 'mock') {
    this.id = id;
    this.handler = handler;
  }

  async run<T>(request: AgentRunRequest<T>): Promise<AgentRunResult<T>> {
    const started = Date.now();
    const idx = this.calls.length;
    this.calls.push(request);
    const rawOutput = await this.handler(request, idx);
    const output = request.validateOutput(rawOutput);
    return {
      output,
      usage: { inputTokens: 500, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
      providerId: 'mock',
      model: request.model,
      steps: 1,
      durationMs: Date.now() - started,
    };
  }
}
