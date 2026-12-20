import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeEnv, SecretRedactor } from '@ricstack/core';
import type { AgentRunRequest, AgentRunResult, AgentRuntime } from './types.js';

export interface SpawnedCliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type CliCommandRunner = (options: {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdin?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}) => Promise<SpawnedCliResult>;

export const defaultCliCommandRunner: CliCommandRunner = ({
  command,
  args,
  cwd,
  env,
  stdin,
  timeoutMs,
  signal,
}) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer: NodeJS.Timeout | undefined;

    const finish = (err?: Error, code?: number) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) {
        reject(err);
      } else {
        resolve({ exitCode: code ?? 0, stdout, stderr });
      }
    };

    const onAbort = () => {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }
      finish(new Error(`CLI runtime "${command}" aborted`));
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }

    if (timeoutMs && timeoutMs > 0) {
      timer = setTimeout(() => {
        try {
          child.kill('SIGTERM');
        } catch {
          // ignore
        }
        finish(new Error(`CLI runtime "${command}" timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
    }

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => finish(err));
    child.on('close', (code) => finish(undefined, code ?? 0));

    if (stdin !== undefined) {
      child.stdin.write(stdin);
    }
    child.stdin.end();
  });

/**
 * Extracts the JSON envelope emitted by headless CLIs even when non-JSON warning lines
 * precede or follow the JSON payload on stdout.
 */
export function extractJsonFromCliStdout(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error('CLI returned empty output');
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    // Strip leading warning lines or markdown code fences
  }

  const fenceMatch = /```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```/i.exec(trimmed);
  if (fenceMatch?.[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      // continue scanning
    }
  }

  // Try parsing from each line that starts with `{`
  const lines = trimmed.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const candidate = lines.slice(i).join('\n').trim();
    if (candidate.startsWith('{') && candidate.endsWith('}')) {
      try {
        return JSON.parse(candidate);
      } catch {
        // keep scanning upwards
      }
    }
  }

  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
  }

  throw new Error(`Unable to parse JSON output from CLI response: ${trimmed.slice(0, 240)}`);
}

function stripRuntimePrefix(model: string, prefix: string): string {
  const fullPrefix = `${prefix}:`;
  return model.startsWith(fullPrefix) ? model.slice(fullPrefix.length) : model;
}

function buildCombinedPrompt<T>(request: AgentRunRequest<T>, redactor: SecretRedactor): string {
  const modeRule =
    request.capability.allowWrite || request.capability.allowShell
      ? 'You have write access inside the current workspace directory. Implement the requested changes cleanly, run verification commands, and return the required JSON object.'
      : 'READ-ONLY ANALYSIS MODE: Do NOT modify, create, or delete any files and do NOT run destructive commands. Inspect the workspace as needed and return ONLY the required JSON object matching the schema.';

  const parts = [
    '=== SYSTEM INSTRUCTIONS ===',
    redactor.redact(request.systemPrompt),
    '',
    `=== EXECUTION POLICY (${request.role}) ===`,
    modeRule,
    '',
    '=== TASK ===',
    redactor.redact(request.userPrompt),
  ];

  if (request.images && request.images.length > 0) {
    parts.push(
      '',
      '=== VISUAL REFERENCES ===',
      ...request.images.map(
        (img, idx) => `- Image ${idx + 1}: ${img.label ?? 'Visual snapshot'} (${img.mimeType})`,
      ),
    );
  }

  return parts.join('\n');
}

function writeTempFile(prefix: string, ext: string, content: string): string {
  const fileName = `${prefix}-${process.pid}-${crypto.randomBytes(6).toString('hex')}${ext}`;
  const fullPath = path.join(os.tmpdir(), fileName);
  fs.writeFileSync(fullPath, content, 'utf8');
  return fullPath;
}

function safeUnlink(filePath: string | null): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup failure
  }
}

export interface SystemCliRuntimeOptions {
  binaryPath?: string;
  redactor?: SecretRedactor;
  runner?: CliCommandRunner;
}

/**
 * First-class runtime adapter for Google Antigravity CLI (`agy`).
 * Uses the user's authenticated Antigravity subscription via official documented flags:
 *   `agy --print ... --model <id> --output-format json --json-schema <file> --disable-slash-commands --sandbox`
 * Never exposes GITHUB_TOKEN or cloud API secrets to the child process.
 */
export class AntigravityCliRuntime implements AgentRuntime {
  readonly id = 'antigravity';
  private readonly command: string;
  private readonly redactor: SecretRedactor;
  private readonly runner: CliCommandRunner;

  constructor(options: SystemCliRuntimeOptions = {}) {
    this.command = options.binaryPath || 'agy';
    this.redactor = options.redactor ?? new SecretRedactor();
    this.runner = options.runner ?? defaultCliCommandRunner;
  }

  async run<T>(request: AgentRunRequest<T>): Promise<AgentRunResult<T>> {
    const started = Date.now();
    const modelId = stripRuntimePrefix(request.model, 'antigravity');
    const combinedPrompt = buildCombinedPrompt(request, this.redactor);
    const canMutate = request.capability.allowWrite || request.capability.allowShell;

    let schemaFile: string | null = null;
    let promptFile: string | null = null;

    try {
      schemaFile = writeTempFile(
        'ricstack-agy-schema',
        '.json',
        JSON.stringify(request.outputSchema),
      );

      let promptArg = combinedPrompt;
      const extraArgs: string[] = [];
      // Avoid Windows 32KB command-line length limits on large specs/diffs
      if (combinedPrompt.length > 20_000) {
        promptFile = writeTempFile('ricstack-agy-prompt', '.md', combinedPrompt);
        extraArgs.push('--add-dir', path.dirname(promptFile));
        promptArg = `Read the full instructions and task context from "${promptFile}" and execute them strictly. Return the required JSON matching the schema.`;
      }

      const args = [
        '--print',
        promptArg,
        '--model',
        modelId,
        '--output-format',
        'json',
        '--json-schema',
        schemaFile,
        '--disable-slash-commands',
        '--sandbox',
        ...extraArgs,
      ];

      if (canMutate || request.role === 'design-inspector') {
        args.push('--dangerously-skip-permissions');
      }

      if (request.timeoutMs && request.timeoutMs > 0) {
        const secs = Math.max(15, Math.ceil(request.timeoutMs / 1000));
        args.push('--print-timeout', `${secs}s`);
      }

      const res = await this.runner({
        command: this.command,
        args,
        cwd: request.workspaceDir,
        env: sanitizeEnv(process.env),
        timeoutMs: request.timeoutMs ? request.timeoutMs + 15_000 : undefined,
        signal: request.signal,
      });

      if (res.exitCode !== 0) {
        const errDetail = this.redactor.redact((res.stderr || res.stdout).slice(-1600).trim());
        throw new Error(`Antigravity CLI exited with code ${res.exitCode}: ${errDetail}`);
      }

      const envelope = extractJsonFromCliStdout(res.stdout) as {
        status?: string;
        structured_output?: unknown;
        response?: string;
        num_turns?: number;
        duration_seconds?: number;
        usage?: {
          input_tokens?: number;
          output_tokens?: number;
          cache_read_tokens?: number;
        };
      };

      if (envelope.status && envelope.status !== 'SUCCESS') {
        throw new Error(`Antigravity CLI returned non-success status: ${envelope.status}`);
      }

      const rawOutput =
        envelope.structured_output !== undefined
          ? envelope.structured_output
          : typeof envelope.response === 'string'
            ? extractJsonFromCliStdout(envelope.response)
            : envelope;

      const validated = request.validateOutput(rawOutput);

      return {
        output: validated,
        usage: {
          inputTokens: envelope.usage?.input_tokens ?? 0,
          outputTokens: envelope.usage?.output_tokens ?? 0,
          cacheReadTokens: envelope.usage?.cache_read_tokens ?? 0,
          cacheWriteTokens: 0,
        },
        providerId: this.id,
        model: `antigravity:${modelId}`,
        steps: Math.max(1, envelope.num_turns ?? 1),
        durationMs:
          typeof envelope.duration_seconds === 'number'
            ? Math.round(envelope.duration_seconds * 1000)
            : Date.now() - started,
      };
    } finally {
      safeUnlink(schemaFile);
      safeUnlink(promptFile);
    }
  }
}

/**
 * Runtime adapter for Claude Code CLI (`claude`).
 * Uses official headless print mode (`claude -p --output-format json --json-schema ...`).
 */
export class ClaudeCliRuntime implements AgentRuntime {
  readonly id = 'claude-cli';
  private readonly command: string;
  private readonly redactor: SecretRedactor;
  private readonly runner: CliCommandRunner;

  constructor(options: SystemCliRuntimeOptions = {}) {
    this.command = options.binaryPath || 'claude';
    this.redactor = options.redactor ?? new SecretRedactor();
    this.runner = options.runner ?? defaultCliCommandRunner;
  }

  async run<T>(request: AgentRunRequest<T>): Promise<AgentRunResult<T>> {
    const started = Date.now();
    const modelId = stripRuntimePrefix(request.model, 'claude-cli');
    const combinedPrompt = buildCombinedPrompt(request, this.redactor);
    const canMutate = request.capability.allowWrite || request.capability.allowShell;

    const args = [
      '-p',
      '--output-format',
      'json',
      '--json-schema',
      JSON.stringify(request.outputSchema),
    ];

    if (modelId && modelId !== 'default') {
      args.push('--model', modelId);
    }
    if (canMutate || request.role === 'design-inspector') {
      args.push('--dangerously-skip-permissions');
    } else {
      args.push('--permission-mode', 'plan');
    }

    const res = await this.runner({
      command: this.command,
      args,
      cwd: request.workspaceDir,
      env: sanitizeEnv(process.env),
      stdin: combinedPrompt,
      timeoutMs: request.timeoutMs,
      signal: request.signal,
    });

    if (res.exitCode !== 0) {
      const errDetail = this.redactor.redact((res.stderr || res.stdout).slice(-1600).trim());
      throw new Error(`Claude CLI exited with code ${res.exitCode}: ${errDetail}`);
    }

    const envelope = extractJsonFromCliStdout(res.stdout) as {
      is_error?: boolean;
      structured_output?: unknown;
      result?: unknown;
      num_turns?: number;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        cache_read_input_tokens?: number;
        cache_creation_input_tokens?: number;
      };
    };

    if (envelope.is_error) {
      throw new Error(`Claude CLI reported an error: ${String(envelope.result ?? 'unknown')}`);
    }

    const rawOutput =
      envelope.structured_output !== undefined
        ? envelope.structured_output
        : typeof envelope.result === 'string'
          ? extractJsonFromCliStdout(envelope.result)
          : envelope.result ?? envelope;

    const validated = request.validateOutput(rawOutput);

    return {
      output: validated,
      usage: {
        inputTokens: envelope.usage?.input_tokens ?? 0,
        outputTokens: envelope.usage?.output_tokens ?? 0,
        cacheReadTokens: envelope.usage?.cache_read_input_tokens ?? 0,
        cacheWriteTokens: envelope.usage?.cache_creation_input_tokens ?? 0,
      },
      providerId: this.id,
      model: `claude-cli:${modelId}`,
      steps: Math.max(1, envelope.num_turns ?? 1),
      durationMs: Date.now() - started,
    };
  }
}

/**
 * Runtime adapter for OpenAI Codex CLI (`codex`).
 * Uses official headless exec mode (`codex exec --output-schema <file> -o <outFile> --sandbox ... -`).
 */
export class CodexCliRuntime implements AgentRuntime {
  readonly id = 'codex-cli';
  private readonly command: string;
  private readonly redactor: SecretRedactor;
  private readonly runner: CliCommandRunner;

  constructor(options: SystemCliRuntimeOptions = {}) {
    this.command = options.binaryPath || 'codex';
    this.redactor = options.redactor ?? new SecretRedactor();
    this.runner = options.runner ?? defaultCliCommandRunner;
  }

  async run<T>(request: AgentRunRequest<T>): Promise<AgentRunResult<T>> {
    const started = Date.now();
    const modelId = stripRuntimePrefix(request.model, 'codex-cli');
    const combinedPrompt = buildCombinedPrompt(request, this.redactor);
    const canMutate = request.capability.allowWrite || request.capability.allowShell;

    let schemaFile: string | null = null;
    let outputFile: string | null = null;

    try {
      schemaFile = writeTempFile(
        'ricstack-codex-schema',
        '.json',
        JSON.stringify(request.outputSchema),
      );
      outputFile = writeTempFile('ricstack-codex-out', '.json', '');

      const args = [
        'exec',
        '--output-schema',
        schemaFile,
        '-o',
        outputFile,
        '--sandbox',
        canMutate ? 'workspace-write' : 'read-only',
      ];

      if (modelId && modelId !== 'default') {
        args.push('--model', modelId);
      }
      args.push('-');

      const res = await this.runner({
        command: this.command,
        args,
        cwd: request.workspaceDir,
        env: sanitizeEnv(process.env),
        stdin: combinedPrompt,
        timeoutMs: request.timeoutMs,
        signal: request.signal,
      });

      if (res.exitCode !== 0) {
        const errDetail = this.redactor.redact((res.stderr || res.stdout).slice(-1600).trim());
        throw new Error(`Codex CLI exited with code ${res.exitCode}: ${errDetail}`);
      }

      const fileContent = fs.existsSync(outputFile) ? fs.readFileSync(outputFile, 'utf8').trim() : '';
      const rawOutput = extractJsonFromCliStdout(fileContent || res.stdout);
      const validated = request.validateOutput(rawOutput);

      return {
        output: validated,
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        providerId: this.id,
        model: `codex-cli:${modelId}`,
        steps: 1,
        durationMs: Date.now() - started,
      };
    } finally {
      safeUnlink(schemaFile);
      safeUnlink(outputFile);
    }
  }
}

/**
 * Runtime adapter for Google Gemini CLI (`gemini`).
 * Uses official headless print mode (`gemini -p ... --output-format json`).
 */
export class GeminiCliRuntime implements AgentRuntime {
  readonly id = 'gemini-cli';
  private readonly command: string;
  private readonly redactor: SecretRedactor;
  private readonly runner: CliCommandRunner;

  constructor(options: SystemCliRuntimeOptions = {}) {
    this.command = options.binaryPath || 'gemini';
    this.redactor = options.redactor ?? new SecretRedactor();
    this.runner = options.runner ?? defaultCliCommandRunner;
  }

  async run<T>(request: AgentRunRequest<T>): Promise<AgentRunResult<T>> {
    const started = Date.now();
    const modelId = stripRuntimePrefix(request.model, 'gemini-cli');
    const combinedPrompt = [
      buildCombinedPrompt(request, this.redactor),
      '',
      '=== REQUIRED OUTPUT JSON SCHEMA ===',
      JSON.stringify(request.outputSchema),
      'Respond with ONLY a valid JSON object conforming strictly to the schema above.',
    ].join('\n');
    const canMutate = request.capability.allowWrite || request.capability.allowShell;

    const args = ['-p', 'Follow the instructions provided on stdin and return ONLY valid JSON.', '--output-format', 'json'];
    if (modelId && modelId !== 'default') {
      args.push('--model', modelId);
    }
    if (canMutate) {
      args.push('--yolo');
    }

    const res = await this.runner({
      command: this.command,
      args,
      cwd: request.workspaceDir,
      env: sanitizeEnv(process.env),
      stdin: combinedPrompt,
      timeoutMs: request.timeoutMs,
      signal: request.signal,
    });

    if (res.exitCode !== 0) {
      const errDetail = this.redactor.redact((res.stderr || res.stdout).slice(-1600).trim());
      throw new Error(`Gemini CLI exited with code ${res.exitCode}: ${errDetail}`);
    }

    const envelope = extractJsonFromCliStdout(res.stdout) as {
      response?: string;
      stats?: { models?: Record<string, { tokens?: { prompt?: number; candidates?: number; cached?: number } }> };
    };
    const rawOutput =
      typeof envelope.response === 'string'
        ? extractJsonFromCliStdout(envelope.response)
        : envelope;
    const validated = request.validateOutput(rawOutput);

    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    if (envelope.stats?.models) {
      for (const m of Object.values(envelope.stats.models)) {
        inputTokens += m.tokens?.prompt ?? 0;
        outputTokens += m.tokens?.candidates ?? 0;
        cacheReadTokens += m.tokens?.cached ?? 0;
      }
    }

    return {
      output: validated,
      usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens: 0 },
      providerId: this.id,
      model: `gemini-cli:${modelId}`,
      steps: 1,
      durationMs: Date.now() - started,
    };
  }
}
