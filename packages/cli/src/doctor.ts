import fs from 'node:fs';
import path from 'node:path';
import { loadRepoConfig, SecretRedactor } from '@ricstack/core';
import { GateRunner, GitManager } from '@ricstack/execution';
import { parseGitHubRemoteUrl } from '@ricstack/github';

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export async function runDoctor(
  repoRoot: string,
  options: { runChecks?: boolean } = {},
): Promise<{ ok: boolean; checks: DoctorCheck[] }> {
  const checks: DoctorCheck[] = [];
  const resolved = path.resolve(repoRoot);

  // 1. Git repository check
  const git = new GitManager(resolved);
  let remoteUrl: string | null = null;
  try {
    const branch = await git.getCurrentBranch();
    remoteUrl = await git.getRemoteUrl('origin');
    checks.push({
      name: 'git-repo',
      ok: true,
      detail: `Branch "${branch || '(detached)'}", origin=${remoteUrl ?? '(not configured)'}`,
    });
  } catch (err) {
    checks.push({ name: 'git-repo', ok: false, detail: (err as Error).message });
  }

  // 2. Config validation
  let config = null;
  try {
    config = loadRepoConfig(resolved);
    checks.push({
      name: 'config-schema',
      ok: true,
      detail: `Valid .ricstack/config.yaml for "${config.project.name}" (${config.checks.gate.length} gate check(s))`,
    });
  } catch (err) {
    checks.push({ name: 'config-schema', ok: false, detail: (err as Error).message });
  }

  // 3. GitHub owner/repo resolution
  const inferred = remoteUrl ? parseGitHubRemoteUrl(remoteUrl) : null;
  const owner = config?.github.owner ?? inferred?.owner;
  const repo = config?.github.repo ?? inferred?.repo;
  checks.push({
    name: 'github-target',
    ok: Boolean(owner && repo),
    detail: owner && repo ? `${owner}/${repo}` : 'Missing github.owner/repo (set in config.yaml or git origin remote)',
  });

  // 4. .gitignore check
  const gitignorePath = path.join(resolved, '.gitignore');
  const ignoreContent = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
  const hasIgnores =
    ignoreContent.includes('.ricstack/state/') &&
    ignoreContent.includes('.ricstack/jobs/') &&
    ignoreContent.includes('.ricstack/worktrees/');
  checks.push({
    name: 'gitignore',
    ok: hasIgnores,
    detail: hasIgnores
      ? 'Local RicStack state/jobs/worktrees are gitignored'
      : 'Add .ricstack/state/, .ricstack/jobs/, .ricstack/worktrees/ to .gitignore',
  });

  // 5. Environment credentials
  checks.push({
    name: 'github-token',
    ok: Boolean(process.env.GITHUB_TOKEN),
    detail: process.env.GITHUB_TOKEN ? 'GITHUB_TOKEN is set' : 'GITHUB_TOKEN not set (required for live GitHub runs)',
  });
  checks.push({
    name: 'openai-key',
    ok: Boolean(process.env.OPENAI_API_KEY),
    detail: process.env.OPENAI_API_KEY ? 'OPENAI_API_KEY is set' : 'OPENAI_API_KEY not set (required for OpenAI provider)',
  });
  checks.push({
    name: 'figma-mcp',
    ok: true,
    detail: `Configured Streamable HTTP MCP URL: ${process.env.FIGMA_MCP_URL ?? config?.figma.mcpUrl ?? 'http://127.0.0.1:3845/mcp'}`,
  });
  if (config?.notifications.email.provider === 'mailmoose') {
    checks.push({
      name: 'mailmoose-email',
      ok: Boolean(process.env.MAILMOOSE_API_KEY && (process.env.MAILMOOSE_FROM ?? config.notifications.email.from)),
      detail:
        process.env.MAILMOOSE_API_KEY && (process.env.MAILMOOSE_FROM ?? config.notifications.email.from)
          ? 'MAILMOOSE_API_KEY and sender address configured'
          : 'Set MAILMOOSE_API_KEY and notifications.email.from (or MAILMOOSE_FROM) for live MailMoose emails',
    });
  }

  // 6. Optional baseline gate verification
  if (options.runChecks && config) {
    const gate = new GateRunner(git, new SecretRedactor());
    const res = await gate.runGate(resolved, config, { skipProtectedCheck: true });
    checks.push({
      name: 'baseline-gate',
      ok: res.verdict === 'PASS',
      detail: `Baseline gate ${res.verdict} in ${(res.durationMs / 1000).toFixed(1)}s`,
    });
  }

  return {
    ok: checks.every((c) => c.ok),
    checks,
  };
}
