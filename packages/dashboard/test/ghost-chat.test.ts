import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  CredentialVault,
  parseAndValidateConfig,
  saveRepoConfig,
  type SystemModelCatalog,
} from '@ricstack/core';
import { ArtifactStore, SqlitePersistenceStore } from '@ricstack/persistence';
import { startDashboardServer } from '../src/server.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-ghost-chat-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('POST /api/ghost/chat conversational Ghost endpoint', () => {
  it('answers naturally using discovered system models, strips secrets, and returns suggestedAction', async () => {
    const dir = makeTempDir();
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    const config = parseAndValidateConfig(`
version: 1
project:
  name: beatwin
  description: Music studio web app
checks:
  gate:
    - name: ok
      command: node -e "process.exit(0)"
`);
    saveRepoConfig(repo, config);

    const store = new SqlitePersistenceStore(path.join(dir, 'ricstack.db'));
    await store.initialize();
    const artifacts = new ArtifactStore(path.join(dir, 'jobs'));
    const vault = new CredentialVault({
      vaultPath: path.join(dir, 'vault.enc.json'),
      keyPath: path.join(dir, 'vault.key'),
    });
    vault.set('github', {
      method: 'token',
      accessToken: 'ghp_secret_ghost_chat_must_redact_999',
      accountLabel: '@codegoat23',
    });

    const mockCatalog: SystemModelCatalog = {
      discoveredAt: new Date().toISOString(),
      sources: [
        {
          id: 'antigravity',
          name: 'Antigravity CLI (agy)',
          kind: 'antigravity-cli',
          available: true,
          modelCount: 1,
          detail: '1 model ready',
        },
      ],
      models: [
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
      primary: null,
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
      roleAssignments: {},
    };

    let sawPrompt = '';
    const server = await startDashboardServer({
      store,
      artifacts,
      projectName: 'beatwin',
      repoRoot: repo,
      vault,
      discoverModels: async () => mockCatalog,
      ghostChatRunner: async ({ args, env }) => {
        sawPrompt = args.join(' ');
        expect(env.GITHUB_TOKEN).toBeUndefined();
        return {
          exitCode: 0,
          stdout: JSON.stringify({
            status: 'SUCCESS',
            structured_output: {
              reply: 'Sure thing! A beat slicer in the studio sounds awesome — want me to start building it?',
              suggestedAction: {
                type: 'create_feature',
                label: 'Start building Beat Slicer',
                title: 'Add Beat Slicer to Studio',
                idea: 'Add an interactive beat slicer tool to the audio workspace with slice markers and loop preview.',
              },
            },
            usage: { input_tokens: 300, output_tokens: 60 },
          }),
          stderr: '',
        };
      },
      port: 0,
    });

    try {
      const res = await fetch(`${server.url}/api/ghost/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Hey Ghost, can we add a beat slicer? (token ghp_secret_ghost_chat_must_redact_999)',
          history: [{ role: 'user', text: 'Hi Ghost!' }],
        }),
      });
      expect(res.status).toBe(200);
      const data = (await res.json()) as any;
      expect(data.reply).toContain('beat slicer');
      expect(data.modelLabel).toBe('Gemini Hydrogen (Medium)');
      expect(data.suggestedAction?.type).toBe('create_feature');
      expect(data.suggestedAction?.title).toBe('Add Beat Slicer to Studio');
      expect(sawPrompt).not.toContain('ghp_secret_ghost_chat_must_redact_999');
    } finally {
      await server.close();
      await store.close();
    }
  });
});
