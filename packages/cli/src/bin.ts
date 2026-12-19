#!/usr/bin/env node
import { startDashboardServer } from '@ricstack/dashboard';
import { runCli } from './cli.js';
import { createLiveOrchestrator, openRicStackWorkspace } from './factory.js';

runCli(process.argv.slice(2), {
  launchDashboard: async ({ repoRoot, port }) => {
    const ws = await openRicStackWorkspace(repoRoot);
    let orchestrator = undefined;
    try {
      orchestrator = await createLiveOrchestrator(ws);
    } catch {
      console.warn(
        'Starting dashboard without active GitHub credentials (connect GitHub inside the dashboard to unlock live submissions & orchestration).',
      );
    }

    const server = await startDashboardServer({
      store: ws.store,
      artifacts: ws.artifacts,
      projectName: ws.config.project.name,
      repoRoot,
      vault: ws.vault,
      orchestrator,
      rebuildOrchestrator: async () => {
        try {
          return await createLiveOrchestrator(ws);
        } catch {
          return undefined;
        }
      },
      tokenService: ws.tokenService,
      port,
    });
    console.log(`RicStack Dashboard running at ${server.url}`);
    console.log('Press Ctrl+C to stop.');
    await new Promise<void>((resolve) => {
      const shutdown = async () => {
        await server.close();
        await ws.store.close();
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
