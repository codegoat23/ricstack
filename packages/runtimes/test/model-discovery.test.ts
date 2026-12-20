import { describe, expect, it } from 'vitest';
import {
  buildBalancedRoleAssignments,
  parseAgyModelsOutput,
  resolveModelSpecToTarget,
  SystemModelDiscovery,
  type CliCommandRunner,
} from '../src/index.js';

const offline: typeof fetch = async () => {
  throw new Error('offline');
};
const noCli: CliCommandRunner = async ({ command }) => {
  throw new Error(`command not found: ${command}`);
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('CLI sign-in checks', () => {
  it('drops an installed but signed-out Claude CLI and keeps a signed-in Codex CLI', async () => {
    const runner: CliCommandRunner = async ({ command, args }) => {
      if (command === 'claude' && args[0] === '--version') return { exitCode: 0, stdout: '2.1.0 (Claude Code)', stderr: '' };
      if (command === 'claude' && args[0] === 'auth') return { exitCode: 1, stdout: '{"loggedIn": false}', stderr: '' };
      if (command === 'codex' && args[0] === '--version') return { exitCode: 0, stdout: 'codex-cli 0.40.0', stderr: '' };
      if (command === 'codex' && args[0] === 'login') return { exitCode: 0, stdout: 'Logged in using ChatGPT', stderr: '' };
      throw new Error('not found');
    };
    const catalog = await new SystemModelDiscovery().discover({ runner, fetchImpl: offline, env: {} });

    const claude = catalog.sources.find((s) => s.id === 'claude-cli')!;
    expect(claude.available).toBe(false);
    expect(claude.authStatus).toBe('not-signed-in');
    expect(claude.detail).toContain('claude auth login');
    expect(catalog.models.some((m) => m.runtime === 'claude-cli')).toBe(false);

    const codex = catalog.sources.find((s) => s.id === 'codex-cli')!;
    expect(codex.available).toBe(true);
    expect(codex.authStatus).toBe('verified');
  });
});

describe('Antigravity probing', () => {
  it('reports a failing `agy models` as unavailable instead of guessing models', async () => {
    const runner: CliCommandRunner = async ({ command, args }) => {
      if (command === 'agy' && args[0] === 'models') return { exitCode: 1, stdout: '', stderr: 'Error: not logged in' };
      throw new Error('not found');
    };
    const catalog = await new SystemModelDiscovery().discover({ runner, fetchImpl: offline, env: {} });
    const agy = catalog.sources.find((s) => s.id === 'antigravity')!;
    expect(agy.available).toBe(false);
    expect(agy.detail).toContain('not logged in');
    expect(catalog.models).toHaveLength(0);
  });

  it('marks the timeout fallback provisional and replaces it once the real list arrives', async () => {
    let timedOut = true;
    const runner: CliCommandRunner = async ({ command, args }) => {
      if (command !== 'agy') throw new Error('not found');
      if (args[0] === '--help') return { exitCode: 0, stdout: 'usage: agy', stderr: '' };
      if (timedOut) throw new Error('timed out');
      return { exitCode: 0, stdout: 'gemini-4-neon-medium\tGemini Neon (Medium)\n', stderr: '' };
    };
    const discovery = new SystemModelDiscovery({ ttlMs: 0 });
    const first = await discovery.discover({ runner, fetchImpl: offline, env: {} });
    expect(first.sources[0]!.provisional).toBe(true);
    expect(first.models.length).toBeGreaterThan(0);

    timedOut = false;
    const second = await discovery.discover({ runner, fetchImpl: offline, env: {}, forceRefresh: true });
    expect(second.sources[0]!.provisional).toBeUndefined();
    expect(second.models.map((m) => m.id)).toEqual(['antigravity:gemini-4-neon-medium']);
  });
});

describe('Cloud API model listing', () => {
  it('uses the live Anthropic model list and classifies by model line', async () => {
    const seen: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      seen.push(url);
      if (url.startsWith('https://api.anthropic.com/v1/models')) {
        expect((init?.headers as Record<string, string>)['x-api-key']).toBe('sk-ant-test');
        return json({
          data: [
            { id: 'claude-opus-5-5', display_name: 'Claude Opus 5.5', line: 'opus', lifecycle: 'active' },
            { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', line: 'sonnet', lifecycle: 'active' },
            { id: 'claude-haiku-5-5', display_name: 'Claude Haiku 5.5', line: 'haiku', lifecycle: 'active' },
          ],
        });
      }
      throw new Error('unreachable');
    };
    const catalog = await new SystemModelDiscovery().discover({
      runner: noCli,
      fetchImpl,
      env: { ANTHROPIC_API_KEY: 'sk-ant-test' },
    });
    expect(seen.some((u) => u.includes('lifecycle%5B%5D=active'))).toBe(true);
    const anthropic = catalog.sources.find((s) => s.id === 'anthropic')!;
    expect(anthropic.authStatus).toBe('verified');
    expect(catalog.models.map((m) => m.id)).toEqual([
      'anthropic:claude-opus-5-5',
      'anthropic:claude-sonnet-5-5',
      'anthropic:claude-haiku-5-5',
    ]);
    expect(catalog.roleAssignments.intake?.model).toBe('anthropic:claude-haiku-5-5');
    expect(catalog.roleAssignments.builder?.model).toBe('anthropic:claude-sonnet-5-5');
  });

  it('marks a rejected key unavailable, and falls back to built-ins when offline', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('api.openai.com')) return json({ error: 'bad key' }, 401);
      throw new Error('offline');
    };
    const catalog = await new SystemModelDiscovery().discover({
      runner: noCli,
      fetchImpl,
      env: { OPENAI_API_KEY: 'sk-bad', GEMINI_API_KEY: 'g-key' },
    });
    const openai = catalog.sources.find((s) => s.id === 'openai')!;
    expect(openai.available).toBe(false);
    expect(openai.detail).toContain('HTTP 401');

    const gemini = catalog.sources.find((s) => s.id === 'gemini')!;
    expect(gemini.available).toBe(true);
    expect(gemini.provisional).toBe(true);
    expect(catalog.models.every((m) => m.provider === 'gemini')).toBe(true);
  });
});

describe('Role assignment', () => {
  it('picks the code and security reviewers from a different model family than the builder', () => {
    const models = parseAgyModelsOutput(
      'gemini-4-neon-medium\tNeon\nclaude-sonnet-5-5-medium\tSonnet\ngemini-4-hydrogen-medium\tHydrogen\n',
    );
    const plan = buildBalancedRoleAssignments(models);
    expect(plan.roleAssignments.builder?.model).toBe('antigravity:claude-sonnet-5-5-medium');
    expect(plan.roleAssignments['reviewer-code']?.model).toBe('antigravity:gemini-4-neon-medium');
    expect(plan.roleAssignments['reviewer-security']?.model).toBe('antigravity:gemini-4-neon-medium');
  });

  it('does not treat every "gemini" model as a mini/fast model', () => {
    const models = parseAgyModelsOutput('gemini-4-neon-medium\tNeon\n');
    expect(models[0]!.tier).toBe('primary');
  });

  it('prefers a full model id over a bare model name that appears in several sources', () => {
    const models = [
      ...parseAgyModelsOutput('gemini-2.5-pro\tPro\n'),
      {
        id: 'gemini:gemini-2.5-pro',
        runtime: 'native',
        provider: 'gemini',
        model: 'gemini-2.5-pro',
        label: 'Gemini 2.5 Pro (API)',
        source: 'cloud-api' as const,
        tier: 'primary' as const,
        specialty: 'reasoning' as const,
        costModel: 'api' as const,
      },
    ];
    const catalog = { discoveredAt: '', sources: [], models, primary: null, fast: null, roleAssignments: {} };
    expect(resolveModelSpecToTarget('gemini:gemini-2.5-pro', catalog)).toEqual({
      runtime: 'native',
      model: 'gemini:gemini-2.5-pro',
    });
  });
});

describe('Discovery caching', () => {
  it('shares one scan between concurrent callers', async () => {
    let agyCalls = 0;
    const runner: CliCommandRunner = async ({ command, args }) => {
      if (command === 'agy' && args[0] === 'models') {
        agyCalls++;
        await new Promise((r) => setTimeout(r, 20));
        return { exitCode: 0, stdout: 'gemini-4-neon-medium\tNeon\n', stderr: '' };
      }
      throw new Error('not found');
    };
    const discovery = new SystemModelDiscovery();
    const [a, b] = await Promise.all([
      discovery.discover({ runner, fetchImpl: offline, env: {} }),
      discovery.discover({ runner, fetchImpl: offline, env: {} }),
    ]);
    expect(agyCalls).toBe(1);
    expect(a).toBe(b);
  });
});
