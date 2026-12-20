import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CredentialVault,
  DEFAULT_CONFIG_PATH,
  isRicStackRepo,
  loadRepoConfig,
  serializeConfigYaml,
  WorkspaceRegistry,
} from '@ricstack/core';
import { GitManager, runGit } from '@ricstack/execution';
import { ArtifactStore, SqlitePersistenceStore } from '@ricstack/persistence';
import { startDashboardServer } from '../src/server.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeMinimalConfig(
  repoDir: string,
  opts: { name: string; owner?: string; repo?: string },
): void {
  const cfgPath = path.join(repoDir, DEFAULT_CONFIG_PATH);
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  const yaml = serializeConfigYaml({
    version: 1,
    project: {
      name: opts.name,
      description: `Test repo ${opts.name}`,
      stack: { languages: ['typescript'], frameworks: [], structure: [] },
    },
    git: {
      baseBranch: 'main',
      remote: 'origin',
      branchPrefix: 'ricstack/',
      mergeMethod: 'squash',
      deleteBranchOnMerge: true,
    },
    github: {
      ...(opts.owner ? { owner: opts.owner } : {}),
      ...(opts.repo ? { repo: opts.repo } : {}),
      labels: {
        queue: 'factory',
        needsInfo: 'factory:needs-info',
        needsHuman: 'factory:needs-human',
      },
    },
    checks: {
      gate: [{ name: 'ok', command: 'node -e "process.exit(0)"' }],
    },
    routing: {
      defaults: {
        intake: { runtime: 'native', model: 'mock:test' },
        spec: { runtime: 'native', model: 'mock:test' },
        builder: { runtime: 'native', model: 'mock:test' },
        approver: { runtime: 'native', model: 'mock:test' },
      },
      reviewersByRisk: {
        low: { code: { runtime: 'native', model: 'mock:test' } },
        medium: { code: { runtime: 'native', model: 'mock:test' } },
        high: { code: { runtime: 'native', model: 'mock:test' } },
      },
      reviewersBySurface: {},
    },
  });
  fs.writeFileSync(cfgPath, yaml, 'utf8');
}

async function createLocalSeedGitRepo(baseDir: string, name: string): Promise<string> {
  const seedDir = path.join(baseDir, `${name}-seed`);
  fs.mkdirSync(seedDir, { recursive: true });

  await runGit(seedDir, ['init', '-b', 'main']);
  await runGit(seedDir, ['config', 'user.email', 'test@ricstack.local']);
  await runGit(seedDir, ['config', 'user.name', 'RicStack Test']);
  fs.writeFileSync(path.join(seedDir, 'README.md'), `# ${name}\n`, 'utf8');
  await runGit(seedDir, ['add', '.']);
  await runGit(seedDir, ['commit', '-m', 'init']);
  return seedDir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Dashboard workspaces & GitHub portfolio API', () => {
  it('lists recalled/recent workspaces, browses GitHub portfolio, clones & configures a repo, and hot-switches', async () => {
    const base = makeTempDir('ricstack-portfolio-');
    const repoA = path.join(base, 'repo-a');
    const repoB = path.join(base, 'repo-b');
    fs.mkdirSync(repoA, { recursive: true });
    fs.mkdirSync(repoB, { recursive: true });

    writeMinimalConfig(repoA, { name: 'alpha-app', owner: 'codegoat23', repo: 'alpha-app' });
    writeMinimalConfig(repoB, { name: 'beta-app', owner: 'codegoat23', repo: 'beta-app' });

    const bareGamma = await createLocalSeedGitRepo(base, 'gamma-app');

    const registry = new WorkspaceRegistry({ registryPath: path.join(base, 'workspaces.json') });
    registry.recordOpened(repoA, {
      name: 'alpha-app',
      githubOwner: 'codegoat23',
      githubRepo: 'alpha-app',
    });
    registry.recordOpened(repoB, {
      name: 'beta-app',
      githubOwner: 'codegoat23',
      githubRepo: 'beta-app',
    });

    const vault = new CredentialVault({
      vaultPath: path.join(base, 'vault.enc.json'),
      keyPath: path.join(base, 'vault.key'),
    });

    const stores: SqlitePersistenceStore[] = [];
    const openBundle = async (repoRoot: string) => {
      const cfg = loadRepoConfig(repoRoot);
      const store = new SqlitePersistenceStore(path.join(repoRoot, '.ricstack/state/ricstack.db'));
      await store.initialize();
      stores.push(store);
      const artifacts = new ArtifactStore(path.join(repoRoot, '.ricstack/jobs'));
      registry.recordOpened(repoRoot, {
        name: cfg.project.name,
        githubOwner: cfg.github.owner,
        githubRepo: cfg.github.repo,
      });
      return {
        store,
        artifacts,
        projectName: cfg.project.name,
        repoRoot,
      };
    };

    const initial = await openBundle(repoA);

    const mockFetch: typeof fetch = async (input) => {
      const u = String(input);
      if (u.includes('/user/repos')) {
        return new Response(
          JSON.stringify([
            {
              id: 101,
              name: 'alpha-app',
              full_name: 'codegoat23/alpha-app',
              owner: { login: 'codegoat23' },
              private: false,
              description: 'Alpha application',
              html_url: 'https://github.com/codegoat23/alpha-app',
              clone_url: 'https://github.com/codegoat23/alpha-app.git',
              default_branch: 'main',
              language: 'TypeScript',
              updated_at: '2026-12-20T09:00:00Z',
              stargazers_count: 5,
            },
            {
              id: 102,
              name: 'gamma-app',
              full_name: 'codegoat23/gamma-app',
              owner: { login: 'codegoat23' },
              private: true,
              description: 'Gamma greenfield app',
              html_url: 'https://github.com/codegoat23/gamma-app',
              clone_url: bareGamma,
              default_branch: 'main',
              language: 'TypeScript',
              updated_at: '2026-12-20T10:00:00Z',
              stargazers_count: 1,
            },
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('not found', { status: 404 });
    };

    const server = await startDashboardServer({
      store: initial.store,
      artifacts: initial.artifacts,
      projectName: initial.projectName,
      repoRoot: initial.repoRoot,
      vault,
      workspaceRegistry: registry,
      recalledFromPath: path.join(base, 'random-folder'),
      switchWorkspace: async (target) => openBundle(target),
      configurePortfolioRepo: async (input) => {
        const targetDir = registry.getPortfolioCloneDir(input.owner, input.repo);
        // Simulate cloning into portfolio dir (avoids msys2 sh.exe under Windows sandbox)
        fs.cpSync(bareGamma, targetDir, { recursive: true });
        await runGit(targetDir, ['remote', 'add', 'origin', `https://github.com/${input.owner}/${input.repo}.git`]);
        // Also verify clonePortfolioRepo recognizes an already-cloned directory cleanly
        await GitManager.clonePortfolioRepo({
          cloneUrl: `https://github.com/${input.owner}/${input.repo}.git`,
          targetDir,
          token: vault.resolveSecret('github', 'GITHUB_TOKEN'),
          defaultBranch: input.defaultBranch,
        });
        if (!isRicStackRepo(targetDir)) {
          writeMinimalConfig(targetDir, {
            name: input.repo,
            owner: input.owner,
            repo: input.repo,
          });
        }
        return openBundle(targetDir);
      },
      fetchImpl: mockFetch,
      port: 0,
    });

    try {
      // 1. Workspaces endpoint reports recalled state & recent repos
      const wsRes = await fetch(`${server.url}/api/workspaces`);
      expect(wsRes.status).toBe(200);
      const wsJson = (await wsRes.json()) as {
        activeProjectName: string;
        recalledFromPath: string | null;
        recent: Array<{ name: string }>;
      };
      expect(wsJson.activeProjectName).toBe('alpha-app');
      expect(wsJson.recalledFromPath).toBe(path.join(base, 'random-folder'));
      expect(wsJson.recent.length).toBe(2);

      // 2. GitHub portfolio returns 401 before GitHub is connected
      const unauthRepos = await fetch(`${server.url}/api/github/repos`);
      expect(unauthRepos.status).toBe(401);

      // Connect GitHub in vault
      vault.set('github', {
        method: 'token',
        accessToken: 'ghp_super_secret_portfolio_token',
        accountLabel: '@codegoat23',
      });

      // 3. GitHub portfolio lists repos with configured/active flags
      const reposRes = await fetch(`${server.url}/api/github/repos`);
      expect(reposRes.status).toBe(200);
      const reposJson = (await reposRes.json()) as {
        repos: Array<{ fullName: string; configured: boolean; isActive: boolean }>;
      };
      expect(reposJson.repos).toHaveLength(2);
      const alpha = reposJson.repos.find((r) => r.fullName === 'codegoat23/alpha-app');
      const gamma = reposJson.repos.find((r) => r.fullName === 'codegoat23/gamma-app');
      expect(alpha?.configured).toBe(true);
      expect(alpha?.isActive).toBe(true);
      expect(gamma?.configured).toBe(false);
      expect(gamma?.isActive).toBe(false);

      // 4. Hot-switch to beta-app
      const switchRes = await fetch(`${server.url}/api/workspaces/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoRoot: repoB }),
      });
      expect(switchRes.status).toBe(200);
      const ovBeta = (await (await fetch(`${server.url}/api/overview`)).json()) as {
        projectName: string;
      };
      expect(ovBeta.projectName).toBe('beta-app');

      // 5. Configure & open gamma-app from GitHub portfolio (clones & initializes)
      const cfgRes = await fetch(`${server.url}/api/github/repos/configure`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          owner: 'codegoat23',
          repo: 'gamma-app',
          cloneUrl: bareGamma,
          defaultBranch: 'main',
        }),
      });
      expect(cfgRes.status).toBe(200);
      const cfgJson = (await cfgRes.json()) as { activeProjectName: string; activeRepoRoot: string };
      expect(cfgJson.activeProjectName).toBe('gamma-app');
      expect(fs.existsSync(path.join(cfgJson.activeRepoRoot, 'README.md'))).toBe(true);

      // Verify git config has zero embedded tokens
      const gitConfigText = fs.readFileSync(
        path.join(cfgJson.activeRepoRoot, '.git', 'config'),
        'utf8',
      );
      expect(gitConfigText).not.toContain('ghp_super_secret_portfolio_token');

      const ovGamma = (await (await fetch(`${server.url}/api/overview`)).json()) as {
        projectName: string;
      };
      expect(ovGamma.projectName).toBe('gamma-app');

      // 6. Verify clonePortfolioRepo redacts GitHub tokens from any clone error
      let cloneErrMessage = '';
      try {
        await GitManager.clonePortfolioRepo({
          cloneUrl: 'https://127.0.0.1:1/nonexistent/repo.git',
          targetDir: path.join(base, 'failed-clone'),
          token: 'ghp_ultra_secret_never_leak_12345',
        });
      } catch (err) {
        cloneErrMessage = (err as Error).message;
      }
      expect(cloneErrMessage).not.toBe('');
      expect(cloneErrMessage).not.toContain('ghp_ultra_secret_never_leak_12345');
    } finally {
      await server.close();
      for (const s of stores) {
        await s.close().catch(() => {});
      }
    }
  });
});
