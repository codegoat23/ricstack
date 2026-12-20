#!/usr/bin/env node
import { isRicStackRepo } from '@ricstack/core';
import { startDashboardServer, type ActiveWorkspaceBundle } from '@ricstack/dashboard';
import { GitManager } from '@ricstack/execution';
import { runCli } from './cli.js';
import {
  createLiveOrchestrator,
  openRicStackWorkspace,
  resolveAndOpenWorkspace,
  type OpenedWorkspace,
} from './factory.js';
import { initProject } from './installer.js';

runCli(process.argv.slice(2), {
  launchDashboard: async ({ repoRoot, port }) => {
    const initial = await resolveAndOpenWorkspace(repoRoot);
    let currentWs: OpenedWorkspace = initial.workspace;
    const registry = initial.registry;

    if (initial.resolved.recalled) {
      console.log(
        `No RicStack repo found in "${initial.resolved.requestedPath}". Recalled last repository: ${currentWs.repoRoot}`,
      );
    } else if (initial.resolved.fallbackHub) {
      console.log(
        `No RicStack repo found in "${initial.resolved.requestedPath}" and no past repository recorded yet.`,
      );
      console.log(
        'Opening Portfolio Hub — connect GitHub in the sidebar to browse and configure any repo from your GitHub portfolio.',
      );
    }

    const tryCreateOrchestrator = async (ws: OpenedWorkspace) => {
      try {
        return await createLiveOrchestrator(ws);
      } catch {
        return undefined;
      }
    };

    const initialOrchestrator = await tryCreateOrchestrator(currentWs);
    if (!initialOrchestrator) {
      console.warn(
        'Starting dashboard without active GitHub credentials (connect GitHub inside the dashboard to unlock live submissions & orchestration).',
      );
    }

    const switchWorkspace = async (targetRepoRoot: string): Promise<ActiveWorkspaceBundle> => {
      const nextWs = await openRicStackWorkspace(targetRepoRoot, {
        vault: currentWs.vault,
        registry,
      });
      const nextOrchestrator = await tryCreateOrchestrator(nextWs);
      const previousWs = currentWs;
      currentWs = nextWs;
      if (previousWs.repoRoot !== nextWs.repoRoot) {
        await previousWs.store.close().catch(() => {});
      }
      return {
        store: nextWs.store,
        artifacts: nextWs.artifacts,
        projectName: nextWs.config.project.name,
        repoRoot: nextWs.repoRoot,
        orchestrator: nextOrchestrator,
        tokenService: nextWs.tokenService,
      };
    };

    const configurePortfolioRepo = async (input: {
      owner: string;
      repo: string;
      cloneUrl: string;
      defaultBranch?: string;
    }): Promise<ActiveWorkspaceBundle> => {
      const fullName = `${input.owner}/${input.repo}`;
      const existing = registry.findByGitHubRepo(fullName);
      const targetDir =
        existing?.repoRoot ?? registry.getPortfolioCloneDir(input.owner, input.repo);

      const token = currentWs.vault.resolveSecret('github', 'GITHUB_TOKEN');
      await GitManager.clonePortfolioRepo({
        cloneUrl: input.cloneUrl,
        targetDir,
        token,
        defaultBranch: input.defaultBranch,
      });

      if (!isRicStackRepo(targetDir)) {
        await initProject({
          repoRoot: targetDir,
          githubOwner: input.owner,
          githubRepo: input.repo,
          defaultBranch: input.defaultBranch,
          registry,
        });
      }

      return switchWorkspace(targetDir);
    };

    const server = await startDashboardServer({
      store: currentWs.store,
      artifacts: currentWs.artifacts,
      projectName: currentWs.config.project.name,
      repoRoot: currentWs.repoRoot,
      vault: currentWs.vault,
      workspaceRegistry: registry,
      recalledFromPath: initial.resolved.recalled ? initial.resolved.requestedPath : null,
      isFallbackHub: initial.resolved.fallbackHub,
      switchWorkspace,
      configurePortfolioRepo,
      orchestrator: initialOrchestrator,
      rebuildOrchestrator: async () => tryCreateOrchestrator(currentWs),
      tokenService: currentWs.tokenService,
      port,
    });
    console.log(`RicStack Dashboard running at ${server.url}`);
    console.log(`Active workspace: ${currentWs.config.project.name} (${currentWs.repoRoot})`);
    console.log('Press Ctrl+C to stop.');
    await new Promise<void>((resolve) => {
      const shutdown = async () => {
        await server.close();
        await currentWs.store.close();
        resolve();
      };
      process.once('SIGINT', () => void shutdown());
      process.once('SIGTERM', () => void shutdown());
    });
  },
})
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error(`ricstack error: ${(err as Error).message}`);
    process.exitCode = 1;
  });
