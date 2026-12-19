import { SecretRedactor, type TokenUsage } from '@ricstack/core';
import type { ProviderMessage, ProviderRegistry } from '@ricstack/providers';
import type { McpToolBridge } from './mcp-bridge.js';
import { buildToolsForCapability, executeWorkspaceTool } from './tools.js';
import type { AgentRunRequest, AgentRunResult, AgentRuntime } from './types.js';

export interface NativeToolRuntimeOptions {
  providers: ProviderRegistry;
  redactor?: SecretRedactor;
  defaultMaxSteps?: number;
  mcpBridge?: McpToolBridge;
  /** Approximate character budget before older tool outputs are compacted. Default: 180,000. */
  maxContextChars?: number;
}

function estimateMessagesChars(messages: ProviderMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += (m.content ?? '').length;
    if (m.role === 'assistant' && m.toolCalls) {
      total += JSON.stringify(m.toolCalls).length;
    }
  }
  return total;
}

/**
 * Compacts older tool outputs in-place while strictly preserving the system prompt,
 * original user task prompt, and the most recent turns so large multi-file full-app
 * builds do not overflow provider context windows.
 */
export function compactConversationMessages(
  messages: ProviderMessage[],
  maxContextChars: number,
  keepRecentCount = 12,
): boolean {
  if (estimateMessagesChars(messages) <= maxContextChars) return false;
  const cutoff = Math.max(2, messages.length - keepRecentCount);
  let compactedAny = false;

  for (let i = 2; i < cutoff; i++) {
    const msg = messages[i]!;
    if (msg.role === 'tool' && msg.content && msg.content.length > 420) {
      const head = msg.content.slice(0, 260).replace(/\s+/g, ' ').trim();
      messages[i] = {
        ...msg,
        content: `[compacted earlier ${msg.name ?? 'tool'} output (${msg.content.length} chars): ${head}...]`,
      };
      compactedAny = true;
    }
  }
  return compactedAny;
}

export class NativeToolRuntime implements AgentRuntime {
  readonly id = 'native';
  private readonly providers: ProviderRegistry;
  private readonly redactor: SecretRedactor;
  private readonly defaultMaxSteps: number;
  private readonly mcpBridge?: McpToolBridge;
  private readonly maxContextChars: number;

  constructor(options: NativeToolRuntimeOptions) {
    this.providers = options.providers;
    this.redactor = options.redactor ?? new SecretRedactor();
    this.defaultMaxSteps = options.defaultMaxSteps ?? 45;
    this.mcpBridge = options.mcpBridge;
    this.maxContextChars = options.maxContextChars ?? 180_000;
  }

  async run<T>(request: AgentRunRequest<T>): Promise<AgentRunResult<T>> {
    const started = Date.now();
    const maxSteps = request.maxSteps ?? this.defaultMaxSteps;
    const baseTools = buildToolsForCapability(request.capability, request.outputSchema);
    const mcpTools = this.mcpBridge ? await this.mcpBridge.discoverTools() : [];
    const tools = [...baseTools, ...mcpTools];

    const messages: ProviderMessage[] = [
      { role: 'system', content: this.redactor.redact(request.systemPrompt) },
      {
        role: 'user',
        content: this.redactor.redact(request.userPrompt),
        ...(request.images && request.images.length > 0 ? { images: request.images } : {}),
      },
    ];

    const totalUsage: TokenUsage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    };

    let lastProviderId = 'unknown';

    for (let step = 1; step <= maxSteps; step++) {
      compactConversationMessages(messages, this.maxContextChars);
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
          const toolResult = this.mcpBridge?.canHandle(tc.name)
            ? await this.mcpBridge.callTool(tc.name, tc.arguments)
            : await executeWorkspaceTool(tc.name, tc.arguments, {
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
