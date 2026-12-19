import type { AgentRole, CapabilityProfile, TokenUsage } from '@ricstack/core';
import type { ProviderImageAttachment } from '@ricstack/providers';

export interface AgentRunRequest<T> {
  jobId: string;
  round: number;
  role: AgentRole;
  model: string;
  capability: CapabilityProfile;
  workspaceDir: string;
  systemPrompt: string;
  userPrompt: string;
  /** Optional multimodal images (e.g. Figma screenshot + live Playwright app screenshots). */
  images?: ProviderImageAttachment[];
  outputSchema: Record<string, unknown>;
  validateOutput: (raw: unknown) => T;
  maxSteps?: number;
  timeoutMs?: number;
  allocatedPort?: number;
  signal?: AbortSignal;
}

export interface AgentRunResult<T> {
  output: T;
  usage: TokenUsage;
  providerId: string;
  model: string;
  steps: number;
  durationMs: number;
}

export interface AgentRuntime {
  readonly id: string;
  run<T>(request: AgentRunRequest<T>): Promise<AgentRunResult<T>>;
}
