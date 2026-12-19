import type { ModelPricing, TokenUsage } from '@ricstack/core';

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ProviderImageAttachment {
  mimeType: string;
  base64: string;
  label?: string;
}

export type ProviderMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string; images?: ProviderImageAttachment[] }
  | { role: 'assistant'; content: string | null; toolCalls?: ToolCall[] }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

export interface ProviderRequest {
  model: string;
  messages: ProviderMessage[];
  tools?: ToolDefinition[];
  toolChoice?: 'auto' | 'required' | { name: string };
  temperature?: number;
  maxOutputTokens?: number;
  signal?: AbortSignal;
}

export interface ProviderResponse {
  text: string | null;
  toolCalls: ToolCall[];
  usage: TokenUsage;
  finishReason: 'stop' | 'tool_calls' | 'length' | 'other';
  rawModel?: string;
}

export interface ModelProvider {
  readonly id: string;
  complete(request: ProviderRequest): Promise<ProviderResponse>;
}

export function parseModelSpec(modelSpec: string): { providerId: string; modelName: string } {
  const idx = modelSpec.indexOf(':');
  if (idx === -1) {
    return { providerId: 'openai', modelName: modelSpec };
  }
  return {
    providerId: modelSpec.slice(0, idx),
    modelName: modelSpec.slice(idx + 1),
  };
}

export function calculateUsageCostUsd(
  modelSpec: string,
  usage: TokenUsage,
  pricingTable: Record<string, ModelPricing>,
): number {
  const pricing = pricingTable[modelSpec];
  if (!pricing) return 0;

  const inputCost = (usage.inputTokens * pricing.input) / 1_000_000;
  const outputCost = (usage.outputTokens * pricing.output) / 1_000_000;
  const cacheReadCost = ((usage.cacheReadTokens ?? 0) * (pricing.cacheRead ?? 0)) / 1_000_000;
  const cacheWriteCost = ((usage.cacheWriteTokens ?? 0) * (pricing.cacheWrite ?? 0)) / 1_000_000;

  return Number((inputCost + outputCost + cacheReadCost + cacheWriteCost).toFixed(6));
}
