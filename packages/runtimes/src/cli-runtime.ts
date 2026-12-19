import { spawn } from 'node:child_process';
import { sanitizeEnv, SecretRedactor } from '@ricstack/core';
import type { AgentRunRequest, AgentRunResult, AgentRuntime } from './types.js';

export interface ExternalCliRuntimeOptions {
  id: string;
  command: string;
  args?: string[];
  redactor?: SecretRedactor;
}

/**
 * Generic adapter for plugging external coding-agent CLIs (e.g. Claude Code, Codex, custom wrappers)
 * into RicStack. Receives a JSON request envelope on stdin (never containing GitHub credentials)
 * and must emit a JSON response `{ output, usage? }` on stdout.
 */
export class ExternalCliRuntime implements AgentRuntime {
  readonly id: string;
  private readonly command: string;
  private readonly args: string[];
  private readonly redactor: SecretRedactor;

  constructor(options: ExternalCliRuntimeOptions) {
    this.id = options.id;
    this.command = options.command;
    this.args = options.args ?? [];
    this.redactor = options.redactor ?? new SecretRedactor();
  }

  async run<T>(request: AgentRunRequest<T>): Promise<AgentRunResult<T>> {
    const started = Date.now();
    const payload = JSON.stringify({
      jobId: request.jobId,
      round: request.round,
      role: request.role,
      model: request.model,
      capability: request.capability,
      workspaceDir: request.workspaceDir,
      systemPrompt: this.redactor.redact(request.systemPrompt),
      userPrompt: this.redactor.redact(request.userPrompt),
      outputSchema: request.outputSchema,
      allocatedPort: request.allocatedPort,
    });

    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(this.command, this.args, {
        cwd: request.workspaceDir,
        env: sanitizeEnv(process.env),
        stdio: ['pipe', 'pipe', 'pipe'],
      });

      let out = '';
      let err = '';
      child.stdout.on('data', (chunk) => {
        out += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk) => {
        err += chunk.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0) {
          reject(
            new Error(
              `External CLI runtime "${this.id}" exited with code ${code}: ${this.redactor.redact(err.slice(-2000))}`,
            ),
          );
        } else {
          resolve(out);
        }
      });

      child.stdin.write(payload);
      child.stdin.end();
    });

    const parsed = JSON.parse(stdout.trim()) as {
      output: unknown;
      usage?: { inputTokens?: number; outputTokens?: number };
    };
    const validated = request.validateOutput(parsed.output);

    return {
      output: validated,
      usage: {
        inputTokens: parsed.usage?.inputTokens ?? 0,
        outputTokens: parsed.usage?.outputTokens ?? 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      providerId: this.id,
      model: request.model,
      steps: 1,
      durationMs: Date.now() - started,
    };
  }
}
