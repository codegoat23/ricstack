import { exec } from 'node:child_process';
import path from 'node:path';
import {
  assertWithinDirectory,
  findProtectedPathViolations,
  sanitizeEnv,
  SecretRedactor,
  type CheckCommandConfig,
  type GateCheckStepResult,
  type GateResult,
  type RicStackConfig,
} from '@ricstack/core';
import { GitManager } from './git.js';

const TAIL_LINES = 80;

function extractTail(text: string, maxLines = TAIL_LINES): string {
  const lines = text.trimEnd().split(/\r?\n/);
  if (lines.length <= maxLines) return text.trimEnd();
  return lines.slice(-maxLines).join('\n');
}

function runCheckCommand(
  step: CheckCommandConfig,
  worktreeDir: string,
  redactor: SecretRedactor,
): Promise<{ result: GateCheckStepResult; rawOutput: string }> {
  const cwd = step.cwd ? assertWithinDirectory(worktreeDir, step.cwd) : path.resolve(worktreeDir);
  const env = sanitizeEnv(process.env, step.env ?? {});
  const started = Date.now();

  return new Promise((resolve) => {
    exec(
      step.command,
      {
        cwd,
        env,
        timeout: step.timeoutSec * 1000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const durationMs = Date.now() - started;
        const combined = redactor.redact(`${stdout ?? ''}${stderr ? `\n${stderr}` : ''}`);
        const exitCode = error ? (typeof (error as any).code === 'number' ? (error as any).code : 1) : 0;
        resolve({
          result: {
            name: step.name,
            command: step.command,
            exitCode,
            durationMs,
            passed: exitCode === 0,
            outputTail: extractTail(combined),
          },
          rawOutput: combined,
        });
      },
    );
  });
}

export class GateRunner {
  private readonly git: GitManager;
  private readonly redactor: SecretRedactor;

  constructor(git: GitManager, redactor: SecretRedactor = new SecretRedactor()) {
    this.git = git;
    this.redactor = redactor;
  }

  async runSetup(worktreeDir: string, config: RicStackConfig): Promise<GateCheckStepResult[]> {
    const results: GateCheckStepResult[] = [];
    for (const step of config.checks.setup) {
      const { result } = await runCheckCommand(step, worktreeDir, this.redactor);
      results.push(result);
      if (!result.passed) {
        throw new Error(`Setup step "${step.name}" failed (exit ${result.exitCode}):\n${result.outputTail}`);
      }
    }
    return results;
  }

  /**
   * Executes deterministic validation checks from the authoritative main checkout's config
   * inside the job's isolated worktree, and verifies protectedPaths were not modified/deleted.
   */
  async runGate(
    worktreeDir: string,
    authoritativeConfig: RicStackConfig,
    options: { mergeSync?: boolean; skipProtectedCheck?: boolean } = {},
  ): Promise<GateResult> {
    const started = Date.now();
    const baseRef = `${authoritativeConfig.git.remote}/${authoritativeConfig.git.baseBranch}`;
    const commitSha = await this.git.getHeadSha(worktreeDir);

    let protectedViolations: string[] = [];
    if (!options.skipProtectedCheck) {
      const changedFiles = await this.git.getDiffFiles(worktreeDir, baseRef);
      protectedViolations = findProtectedPathViolations(
        changedFiles,
        authoritativeConfig.protectedPaths,
      );
    }

    const steps: GateCheckStepResult[] = [];
    const logChunks: string[] = [];
    let allPassed = protectedViolations.length === 0;

    for (const check of authoritativeConfig.checks.gate) {
      const { result, rawOutput } = await runCheckCommand(check, worktreeDir, this.redactor);
      steps.push(result);
      logChunks.push(
        `=== [${check.name}] ${check.command} (exit ${result.exitCode}, ${result.durationMs}ms) ===\n${rawOutput}\n`,
      );
      if (!result.passed) {
        allPassed = false;
        break;
      }
    }

    return {
      verdict: allPassed ? 'PASS' : 'FAIL',
      commitSha,
      mergeSync: Boolean(options.mergeSync),
      protectedViolations,
      steps,
      durationMs: Date.now() - started,
      fullLog: this.redactor.redact(logChunks.join('\n')),
    };
  }
}
