import { SecretRedactor, type TokenUsage } from '@ricstack/core';
import type { ProviderMessage, ProviderRegistry } from '@ricstack/providers';
import { buildToolsForCapability, executeWorkspaceTool } from './tools.js';
import type { AgentRunRequest, AgentRunResult, AgentRuntime } from './types.js';

export interface NativeToolRuntimeOptions {
  providers: ProviderRegistry;
  redactor?: SecretRedactor;
  defaultMaxSteps?: number;
}

export class NativeToolRuntime implements AgentRuntime {
  readonly id = 'native';
  private readonly providers: ProviderRegistry;
  private readonly redactor: SecretRedactor;
  private readonly defaultMaxSteps: number;

  constructor(options: NativeToolRuntimeOptions) {
    this.providers = options.providers;
    this.redactor = options.redactor ?? new SecretRedactor();
    this.defaultMaxSteps = options.defaultMaxSteps ?? 30;
  }

  async run<T>(request: AgentRunRequest<T>): Promise<AgentRunResult<T>> {
    const started = Date.now();
    const maxSteps = request.maxSteps ?? this.defaultMaxSteps;
    const tools = buildToolsForCapability(request.capability, request.outputSchema);

    const messages: ProviderMessage[] = [
      { role: 'system', content: this.redactor.redact(request.systemPrompt) },
      { role: 'user', content: this.redactor.redact(request.userPrompt) },
    ];

    const totalUsage: TokenUsage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };

    let lastProviderId = 'unknown';

    for (let step = 1; step <= maxSteps; step++) {
      const isFinalStep = step === maxSteps;
      const { providerId, response } = await this.providers.complete(request.model, {
        messages,
        tools,
        toolChoice: isFinalStep ? { name: 'submit_output' } : 'auto',
        signal: request.signal,
      });

      lastProviderId = providerId;
      totalUsage.inputTokens += response.usage.inputTokens;
      totalUsage.outputTokens += response.usage.outputTokens;
      totalUsage.cacheReadTokens = (totalUsage.cacheReadTokens ?? 0) + (response.usage.cacheReadTokens ?? 0);
      totalUsage.cacheWriteTokens = (totalUsage.cacheWriteTokens ?? 0) + (response.usage.cacheWriteTokens ?? 0);

      if (response.toolCalls.length === 0) {
        // Check if the model returned valid JSON directly as text; otherwise remind it to call submit_output.
        if (response.text) {
          try {
            const parsed = JSON.parse(response.text.trim());
            const validated = request.validateOutput(parsed);
            return {
              output: validated,
              usage: totalUsage,
              providerId: lastProviderId,
              model: request.model,
              steps: step,
              durationMs: Date.now() - started,
            };
          } catch {
            // Fall through to nudge submit_output
          }
        }

        messages.push({ role: 'assistant', content: response.text ?? '' });
        messages.push({
          role: 'user',
          content:
            'Please finalize this stage by calling the `submit_output` tool with a valid JSON payload matching its schema.',
        });
        continue;
      }

      messages.push({
        role: 'assistant',
        content: response.text,
        toolCalls: response.toolCalls,
      });

      for (const tc of response.toolCalls) {
        if (tc.name === 'submit_output') {
          try {
            const validated = request.validateOutput(tc.arguments);
            return {
              output: validated,
              usage: totalUsage,
              providerId: lastProviderId,
              model: request.model,
              steps: step,
              durationMs: Date.now() - started,
            };
          } catch (err) {
            messages.push({
              role: 'tool',
              toolCallId: tc.id,
              name: tc.name,
              content: `Schema validation failed. Fix the payload and call submit_output again:\n${(err as Error).message}`,
            });
            continue;
          }
        }

        try {
          const toolResult = await executeWorkspaceTool(tc.name, tc.arguments, {
            workspaceDir: request.workspaceDir,
            capability: request.capability,
            redactor: this.redactor,
            allocatedPort: request.allocatedPort,
          });
          messages.push({
            role: 'tool',
            toolCallId: tc.id,
            name: tc.name,
            content: toolResult,
          });
        } catch (err) {
          messages.push({
            role: 'tool',
            toolCallId: tc.id,
            name: tc.name,
            content: `Tool error: ${this.redactor.redact((err as Error).message)}`,
          });
        }
      }
    }

    throw new Error(
      `Agent role "${request.role}" for job "${request.jobId}" exceeded maxSteps (${maxSteps}) without submitting valid output`,
    );
  }
}
