import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseAndValidateConfig, saveRepoConfig, type SystemModelCatalog } from '@ricstack/core';
import { ArtifactStore, SqlitePersistenceStore } from '@ricstack/persistence';
import { startDashboardServer } from '../src/server.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-models-api-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Dashboard /api/models & routing config API', () => {
  it('returns discovered system models and persists preferredModel + fallbackMode', async () => {
    const dir = makeTempDir();
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    const config = parseAndValidateConfig(`
version: 1
project:
  name: demo-app
  description: demo
checks:
  gate:
    - name: ok
      command: node -e "process.exit(0)"
`);
    saveRepoConfig(repo, config);

    const store = new SqlitePersistenceStore(path.join(dir, 'ricstack.db'));
    await store.initialize();
    const artifacts = new ArtifactStore(path.join(dir, 'jobs'));

    const mockCatalog: SystemModelCatalog = {
      discoveredAt: new Date().toISOString(),
      sources: [
        {
          id: 'antigravity',
          name: 'Antigravity CLI (agy)',
          kind: 'antigravity-cli',
          available: true,
          modelCount: 2,
          detail: '2 subscription models ready via agy',
        },
      ],
      models: [
        {
          id: 'antigravity:gemini-4-neon-medium',
          runtime: 'antigravity',
          provider: 'antigravity',
          model: 'gemini-4-neon-medium',
          label: 'Gemini Neon (Medium)',
          source: 'antigravity-cli',
          tier: 'primary',
          specialty: 'reasoning',
          costModel: 'subscription',
        },
        {
          id: 'antigravity:gemini-4-hydrogen-medium',
          runtime: 'antigravity',
          provider: 'antigravity',
          model: 'gemini-4-hydrogen-medium',
          label: 'Gemini Hydrogen (Medium)',
          source: 'antigravity-cli',
          tier: 'fast',
          specialty: 'fast',
          costModel: 'subscription',
        },
      ],
      primary: {
        id: 'antigravity:gemini-4-neon-medium',
        runtime: 'antigravity',
        provider: 'antigravity',
        model: 'gemini-4-neon-medium',
        label: 'Gemini Neon (Medium)',
        source: 'antigravity-cli',
        tier: 'primary',
        specialty: 'reasoning',
        costModel: 'subscription',
      },
      fast: {
        id: 'antigravity:gemini-4-hydrogen-medium',
        runtime: 'antigravity',
        provider: 'antigravity',
        model: 'gemini-4-hydrogen-medium',
        label: 'Gemini Hydrogen (Medium)',
        source: 'antigravity-cli',
        tier: 'fast',
        specialty: 'fast',
        costModel: 'subscription',
      },
      roleAssignments: {
        intake: { runtime: 'antigravity', model: 'antigravity:gemini-4-hydrogen-medium' },
        spec: { runtime: 'antigravity', model: 'antigravity:gemini-4-neon-medium' },
        builder: { runtime: 'antigravity', model: 'antigravity:gemini-4-neon-medium' },
        approver: { runtime: 'antigravity', model: 'antigravity:gemini-4-neon-medium' },
      },
    };

    const server = await startDashboardServer({
      store,
      artifacts,
      projectName: 'demo-app',
      repoRoot: repo,
      discoverModels: async () => mockCatalog,
      port: 0,
    });

    try {
      const getRes = await fetch(`${server.url}/api/models`);
      expect(getRes.status).toBe(200);
      const body = (await getRes.json()) as any;
      expect(body.models).toHaveLength(2);
      expect(body.preferredModel).toBe('auto');
      expect(body.fallbackMode).toBe('auto');
      expect(body.roleAssignments.intake.model).toBe('antigravity:gemini-4-hydrogen-medium');

      const putRes = await fetch(`${server.url}/api/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          routing: {
            preferredModel: 'antigravity:gemini-4-neon-medium',
            fallbackMode: 'auto',
          },
        }),
      });
      expect(putRes.status).toBe(200);
      const updated = (await putRes.json()) as any;
      expect(updated.config.routing.preferredModel).toBe('antigravity:gemini-4-neon-medium');

      const afterRes = await (await fetch(`${server.url}/api/models`)).json() as any;
      expect(afterRes.preferredModel).toBe('antigravity:gemini-4-neon-medium');
    } finally {
      await server.close();
      await store.close();
    }
  });
});
