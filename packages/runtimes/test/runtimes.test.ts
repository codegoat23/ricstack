import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  getCapabilityProfile,
  REVIEW_OUTPUT_SCHEMA,
  SecretRedactor,
  validateReviewOutput,
} from '@ricstack/core';
import { MockProvider, ProviderRegistry } from '@ricstack/providers';
import {
  checkCommandPolicy,
  executeWorkspaceTool,
  NativeToolRuntime,
} from '../src/index.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-rt-'));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('@ricstack/runtimes', () => {
  it('blocks forbidden git push and gh CLI commands', () => {
    expect(() => checkCommandPolicy('git push origin ricstack/001')).toThrow(/git push/);
    expect(() => checkCommandPolicy('gh pr merge 5')).toThrow(/GitHub CLI/);
    expect(() => checkCommandPolicy('git checkout main')).toThrow(/main\/master/);
    expect(() => checkCommandPolicy('git status && git commit -m "ok"')).not.toThrow();
  });

  it('enforces read-only capability for intake and reviewers', async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, 'hello.txt'), 'world', 'utf8');

    const intakeCap = getCapabilityProfile('intake');
    const redactor = new SecretRedactor();

    const content = await executeWorkspaceTool(
      'read_file',
      { path: 'hello.txt' },
      { workspaceDir: dir, capability: intakeCap, redactor },
    );
    expect(content).toContain('world');

    await expect(
      executeWorkspaceTool(
        'write_file',
        { path: 'hack.txt', content: 'nope' },
        { workspaceDir: dir, capability: intakeCap, redactor },
      ),
    ).rejects.toThrow(/does not have write permission/);

    await expect(
      executeWorkspaceTool(
        'run_command',
        { command: 'echo hi' },
        { workspaceDir: dir, capability: intakeCap, redactor },
      ),
    ).rejects.toThrow(/does not have shell execution permission/);
  });

  it('repairs invalid structured output via multi-turn tool loop', async () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, 'app.ts'), 'export const add = (a: number, b: number) => a + b;\n', 'utf8');

    const mockProvider = new MockProvider((_req, callIndex) => {
      if (callIndex === 0) {
        return {
          text: null,
          toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: 'app.ts' } }],
          usage: { inputTokens: 100, outputTokens: 20 },
          finishReason: 'tool_calls',
        };
      }
      if (callIndex === 1) {
        // Deliberately invalid output first to verify schema-repair loop
        return {
          text: null,
          toolCalls: [{ id: 'c2', name: 'submit_output', arguments: { verdict: 'INVALID' } }],
          usage: { inputTokens: 150, outputTokens: 25 },
          finishReason: 'tool_calls',
        };
      }
      return {
        text: null,
        toolCalls: [
          {
            id: 'c3',
            name: 'submit_output',
            arguments: {
              verdict: 'PASS',
              summary: ['Code looks clean and correct'],
              findings: [],
              notes: [],
            },
          },
        ],
        usage: { inputTokens: 200, outputTokens: 40 },
        finishReason: 'tool_calls',
      };
    });

    const providers = new ProviderRegistry().register(mockProvider);
    const runtime = new NativeToolRuntime({ providers });

    const res = await runtime.run({
      jobId: '001-test',
      round: 1,
      role: 'reviewer-code',
      model: 'mock:default',
      capability: getCapabilityProfile('reviewer-code'),
      workspaceDir: dir,
      systemPrompt: 'You are a code reviewer.',
      userPrompt: 'Review app.ts.',
      outputSchema: REVIEW_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
      validateOutput: validateReviewOutput,
    });

    expect(res.output.verdict).toBe('PASS');
    expect(res.steps).toBe(3);
    expect(res.usage.inputTokens).toBe(450);
    expect(res.usage.outputTokens).toBe(85);
  });
});
