import type { AgentRuntime } from './types.js';

export class RuntimeRegistry {
  private readonly runtimes = new Map<string, AgentRuntime>();

  register(runtime: AgentRuntime): this {
    this.runtimes.set(runtime.id, runtime);
    return this;
  }

  get(runtimeId: string): AgentRuntime {
    const rt = this.runtimes.get(runtimeId);
    if (!rt) {
      const available = Array.from(this.runtimes.keys()).join(', ') || '(none)';
      throw new Error(`Runtime "${runtimeId}" is not registered. Available runtimes: ${available}`);
    }
    return rt;
  }

  has(runtimeId: string): boolean {
    return this.runtimes.has(runtimeId);
  }

  list(): string[] {
    return Array.from(this.runtimes.keys());
  }
}
