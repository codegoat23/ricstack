import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseAndValidateConfig } from '@ricstack/core';
import {
  AntigravityCliRuntime,
  buildBalancedRoleAssignments,
  ClaudeCliRuntime,
  CodexCliRuntime,
  extractJsonFromCliStdout,
  parseAgyModelsOutput,
  resolveEffectiveAgentTarget,
  SystemModelDiscovery,
  type CliCommandRunner,
} from '../src/index.js';

const SAMPLE_AGY_MODELS = `Fetching available models...
gemini-4-neon-high\tGemini Neon (High)
gemini-4-neon-medium\tGemini Neon (Medium)
gemini-4-carbon-medium\tGemini Carbon (Medium)
gemini-4-hydrogen-medium\tGemini Hydrogen (Medium)
gemini-4-hydrogen-low\tGemini Hydrogen (Low)
claude-opus-5-5-medium\tClaude Opus 5.5 (Medium)
claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)
`;

describe('System Model Discovery & Role Assignment', () => {
  it('parses agy models output and assigns balanced models across agent roles (2A)', () => {
    const models = parseAgyModelsOutput(SAMPLE_AGY_MODELS);
    expect(models).toHaveLength(7);
    expect(models[0]?.id).toBe('antigravity:gemini-4-neon-high');
    expect(models[0]?.label).toBe('Gemini Neon (High)');

    const plan = buildBalancedRoleAssignments(models);
    // Balanced 2A: fast Hydrogen for intake/UI, Neon Medium for spec/architect/approver, Sonnet Medium for builder
    expect(plan.roleAssignments.intake).toEqual({
      runtime: 'antigravity',
      model: 'antigravity:gemini-4-hydrogen-medium',
    });
    expect(plan.roleAssignments.spec).toEqual({
      runtime: 'antigravity',
      model: 'antigravity:gemini-4-neon-medium',
    });
    expect(plan.roleAssignments.builder).toEqual({
      runtime: 'antigravity',
      model: 'antigravity:claude-sonnet-5-5-medium',
    });
    expect(plan.roleAssignments.approver).toEqual({
      runtime: 'antigravity',
      model: 'antigravity:gemini-4-neon-medium',
    });
  });

  it('auto-discovers Claude CLI + Codex CLI and assigns specialized roles across them', async () => {
    const runner: CliCommandRunner = async ({ command }) => {
      if (command === 'claude') return { exitCode: 0, stdout: '1.0.42 (Claude Code)\n', stderr: '' };
      if (command === 'codex') return { exitCode: 0, stdout: 'codex-cli 0.25.0\n', stderr: '' };
      throw new Error(`command not found: ${command}`);
    };

    const discovery = new SystemModelDiscovery();
    const catalog = await discovery.discover({
      runner,
      fetchImpl: async () => {
        throw new Error('offline');
      },
      env: {},
    });

    const availableIds = catalog.sources.filter((s) => s.available).map((s) => s.id);
    expect(availableIds).toEqual(['claude-cli', 'codex-cli']);
    expect(catalog.roleAssignments.intake).toEqual({
      runtime: 'claude-cli',
      model: 'claude-cli:haiku',
    });
    expect(catalog.roleAssignments.spec).toEqual({
      runtime: 'claude-cli',
      model: 'claude-cli:sonnet',
    });
    expect(catalog.roleAssignments.builder).toEqual({
      runtime: 'codex-cli',
      model: 'codex-cli:default',
    });
  });

  it('discovers local Ollama models and auto-routes unavailable openai:gpt-4.1 config cleanly', async () => {
    const runner: CliCommandRunner = async () => {
      throw new Error('no cli');
    };
    const fetchImpl: typeof fetch = async (input) => {
      const u = String(input);
      if (u.includes('11434/v1/models')) {
        return new Response(
          JSON.stringify({ data: [{ id: 'qwen2.5-coder:14b' }, { id: 'llama3.2:3b' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error('unreachable');
    };

    const discovery = new SystemModelDiscovery();
    const catalog = await discovery.discover({ runner, fetchImpl, env: {} });
    expect(catalog.models.map((m) => m.id)).toEqual([
      'ollama:qwen2.5-coder:14b',
      'ollama:llama3.2:3b',
    ]);

    const config = parseAndValidateConfig(`
version: 1
project:
  name: test
  description: demo
checks:
  gate:
    - name: ok
      command: echo ok
`);

    const resolved = resolveEffectiveAgentTarget({
      role: 'builder',
      configured: config.routing.defaults.builder,
      config,
      catalog,
      registeredRuntimes: new Set(['native']),
      registeredNativeProviders: new Set(['ollama']),
    });
    expect(resolved.target.runtime).toBe('native');
    expect(resolved.target.model).toBe('ollama:qwen2.5-coder:14b');
    expect(resolved.reroutedFrom).toBe('native/openai:gpt-4.1');
  });
});

describe('Headless CLI Runtime Adapters', () => {
  it('AntigravityCliRuntime strips GITHUB_TOKEN, parses structured_output with leading warnings, and isolates write permissions', async () => {
    const capturedCalls: Array<{ args: string[]; env: Record<string, string> }> = [];
    const origGhToken = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = 'ghp_secret_must_not_leak_1234567890';

    try {
      const runtime = new AntigravityCliRuntime({
        runner: async ({ args, env }) => {
          capturedCalls.push({ args, env });
          return {
            exitCode: 0,
            stdout: [
              'warning: --mode plan has no effect while slash command expansion is disabled.',
              JSON.stringify({
                status: 'SUCCESS',
                structured_output: { decision: 'ACCEPT', ok: true },
                num_turns: 2,
                duration_seconds: 1.5,
                usage: { input_tokens: 1200, output_tokens: 80, cache_read_tokens: 400 },
              }),
            ].join('\n'),
            stderr: '',
          };
        },
      });

      // Read-only role (intake): must NOT pass --dangerously-skip-permissions
      const roRes = await runtime.run<{ decision: string; ok: boolean }>({
        jobId: '001-test',
        round: 0,
        role: 'intake',
        model: 'antigravity:gemini-4-hydrogen-medium',
        capability: {
          role: 'intake',
          allowRead: true,
          allowWrite: false,
          allowShell: false,
          allowNetwork: false,
          allowGitPush: false,
          allowGitHubApi: false,
          workspaceScope: 'repo-readonly',
        },
        workspaceDir: process.cwd(),
        systemPrompt: 'Evaluate issue',
        userPrompt: 'Build feature X',
        outputSchema: { type: 'object' },
        validateOutput: (raw) => raw as { decision: string; ok: boolean },
      });

      expect(roRes.output).toEqual({ decision: 'ACCEPT', ok: true });
      expect(roRes.providerId).toBe('antigravity');
      expect(roRes.usage.inputTokens).toBe(1200);
      expect(roRes.usage.outputTokens).toBe(80);
      expect(roRes.usage.cacheReadTokens).toBe(400);
      expect(capturedCalls[0]!.env.GITHUB_TOKEN).toBeUndefined();
      expect(capturedCalls[0]!.args).toContain('--disable-slash-commands');
      expect(capturedCalls[0]!.args).toContain('--sandbox');
      expect(capturedCalls[0]!.args).not.toContain('--dangerously-skip-permissions');

      // Mutating role (builder): passes --dangerously-skip-permissions inside isolated worktree
      await runtime.run<{ decision: string; ok: boolean }>({
        jobId: '001-test',
        round: 1,
        role: 'builder',
        model: 'antigravity:claude-sonnet-5-5-medium',
        capability: {
          role: 'builder',
          allowRead: true,
          allowWrite: true,
          allowShell: true,
          allowNetwork: false,
          allowGitPush: false,
          allowGitHubApi: false,
          workspaceScope: 'worktree-readwrite',
        },
        workspaceDir: process.cwd(),
        systemPrompt: 'Build feature',
        userPrompt: 'Write code',
        outputSchema: { type: 'object' },
        validateOutput: (raw) => raw as { decision: string; ok: boolean },
      });
      expect(capturedCalls[1]!.args).toContain('--dangerously-skip-permissions');
    } finally {
      if (origGhToken === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = origGhToken;
    }
  });

  it('ClaudeCliRuntime and CodexCliRuntime execute cleanly in read-only and write modes', async () => {
    const claude = new ClaudeCliRuntime({
      runner: async ({ args, stdin }) => {
        expect(args).toContain('--permission-mode');
        expect(stdin).toContain('Spec task');
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            structured_output: { title: 'Spec OK' },
            usage: { input_tokens: 500, output_tokens: 120 },
          }),
          stderr: '',
        };
      },
    });
    const claudeRes = await claude.run<{ title: string }>({
      jobId: '002-test',
      round: 0,
      role: 'spec',
      model: 'claude-cli:sonnet',
      capability: {
        role: 'spec',
        allowRead: true,
        allowWrite: false,
        allowShell: false,
        allowNetwork: false,
        allowGitPush: false,
        allowGitHubApi: false,
        workspaceScope: 'worktree-readonly',
      },
      workspaceDir: process.cwd(),
      systemPrompt: 'Write spec',
      userPrompt: 'Spec task',
      outputSchema: { type: 'object' },
      validateOutput: (raw) => raw as { title: string },
    });
    expect(claudeRes.output.title).toBe('Spec OK');
    expect(claudeRes.usage.inputTokens).toBe(500);

    const codex = new CodexCliRuntime({
      runner: async ({ args }) => {
        const outIdx = args.indexOf('-o');
        expect(outIdx).toBeGreaterThan(-1);
        expect(args).toContain('workspace-write');
        fs.writeFileSync(args[outIdx + 1]!, JSON.stringify({ status: 'READY' }), 'utf8');
        return { exitCode: 0, stdout: 'done', stderr: '' };
      },
    });
    const codexRes = await codex.run<{ status: string }>({
      jobId: '002-test',
      round: 1,
      role: 'builder',
      model: 'codex-cli:default',
      capability: {
        role: 'builder',
        allowRead: true,
        allowWrite: true,
        allowShell: true,
        allowNetwork: false,
        allowGitPush: false,
        allowGitHubApi: false,
        workspaceScope: 'worktree-readwrite',
      },
      workspaceDir: process.cwd(),
      systemPrompt: 'Build',
      userPrompt: 'Code task',
      outputSchema: { type: 'object' },
      validateOutput: (raw) => raw as { status: string },
    });
    expect(codexRes.output.status).toBe('READY');
    expect(extractJsonFromCliStdout('```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });
});
