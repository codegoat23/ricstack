import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CredentialVault, parseAndValidateConfig, saveRepoConfig } from '@ricstack/core';
import { GateRunner, GitManager, runGit } from '@ricstack/execution';
import { diffFigmaSnapshots, InMemoryFigmaMcpGateway } from '@ricstack/figma';
import { InMemoryGitHubGateway } from '@ricstack/github';
import { FactoryNotifier, InMemoryEmailGateway } from '@ricstack/notifications';
import { RicStackOrchestrator } from '@ricstack/orchestrator';
import { ArtifactStore, SqlitePersistenceStore } from '@ricstack/persistence';
import { MockRuntime, RuntimeRegistry } from '@ricstack/runtimes';
import { startDashboardServer } from '../src/index.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-figma-watch-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Figma Design-Change Watcher & Approval Gate', () => {
  it('computes deterministic diffs for added/renamed elements and design tokens', () => {
    const base = {
      fileKey: 'abc12345',
      nodeId: '1:2',
      figmaUrl: 'https://www.figma.com/design/abc12345/App?node-id=1-2',
      source: 'desktop_mcp' as const,
      versionId: 'v1',
      versionLabel: null,
      lastModified: null,
      author: null,
      metadataHash: 'hash-1',
      variablesHash: 'var-1',
      nodes: [
        { id: '1:2', name: 'Hero', type: 'FRAME' },
        { id: '1:3', name: 'Old Banner', type: 'FRAME' },
      ],
      variables: { 'color/primary': '#3b82f6' },
      capturedAt: new Date().toISOString(),
    };

    expect(diffFigmaSnapshots(base, base).changed).toBe(false);

    const updated = {
      ...base,
      versionId: 'v2',
      metadataHash: 'hash-2',
      variablesHash: 'var-2',
      nodes: [
        { id: '1:2', name: 'Hero v2', type: 'FRAME' },
        { id: '1:4', name: 'Pricing Modal', type: 'FRAME' },
      ],
      variables: { 'color/primary': '#09090b' },
    };

    const diff = diffFigmaSnapshots(base, updated);
    expect(diff.changed).toBe(true);
    expect(diff.diffMarkdown).toContain('Pricing Modal');
    expect(diff.diffMarkdown).toContain('Old Banner');
    expect(diff.diffMarkdown).toContain('Hero v2');
    expect(diff.diffMarkdown).toContain('#09090b');
  });

  it('captures baseline, detects edits via Figma Desktop MCP, and launches job only upon human approval', async () => {
    const dir = makeTempDir();
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    await runGit(repo, ['init', '-b', 'main']);
    await runGit(repo, ['config', 'user.email', 'test@ricstack.dev']);
    await runGit(repo, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'demo\n');
    await runGit(repo, ['add', '.']);
    await runGit(repo, ['commit', '-m', 'init']);

    // Local mock Figma Desktop MCP server whose output changes when the designer edits the file
    let currentMetadata = '<frame id="1:2" name="Home Screen" /><frame id="1:3" name="Navbar" />';
    let currentVars = JSON.stringify({ 'color/accent': '#09090b' });

    const mockMcp = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id?: number;
        method?: string;
        params?: { name?: string };
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (rpc.method === 'initialize') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { serverInfo: { name: 'MockFigmaDesktop', version: '1.0' } },
          }),
        );
      } else if (rpc.method === 'tools/call') {
        const text = rpc.params?.name === 'get_variable_defs' ? currentVars : currentMetadata;
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: { content: [{ type: 'text', text }] },
          }),
        );
      } else {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: {} }));
      }
    });

    await new Promise<void>((resolve) => mockMcp.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockMcp.address();
    const mcpPort = typeof addr === 'object' && addr ? addr.port : 0;
    const mcpUrl = `http://127.0.0.1:${mcpPort}/mcp`;

    const config = parseAndValidateConfig(`
version: 1
project:
  name: figma-watch-demo
  description: demo
figma:
  enabled: true
  mcpUrl: "${mcpUrl}"
  designUrl: "https://www.figma.com/design/xyz98765/Beatwin?node-id=1-2"
  watch:
    enabled: false
    intervalMinutes: 10
checks:
  gate:
    - name: ok
      command: node -e "process.exit(0)"
`);
    saveRepoConfig(repo, config);

    const store = new SqlitePersistenceStore(path.join(dir, 'ricstack.db'));
    await store.initialize();
    const artifacts = new ArtifactStore(path.join(dir, 'jobs'));
    const vault = new CredentialVault({ vaultPath: path.join(dir, 'vault.enc.json') });
    const git = new GitManager(repo, { offlineLocalRefs: true });
    await git.fetchBranch('origin', 'main');
    const orch = new RicStackOrchestrator({
      repoRoot: repo,
      config,
      store,
      artifacts,
      runtimes: new RuntimeRegistry().register(new MockRuntime(() => ({}))),
      github: new InMemoryGitHubGateway(),
      git,
      gate: new GateRunner(git),
      figma: new InMemoryFigmaMcpGateway(),
      notifier: new FactoryNotifier({ config, store, emailGateway: new InMemoryEmailGateway() }),
    });

    const dash = await startDashboardServer({
      store,
      artifacts,
      projectName: 'figma-watch-demo',
      repoRoot: repo,
      vault,
      orchestrator: orch,
      autoDriveOnAction: false,
      port: 0,
    });

    try {
      // 1. First check captures baseline cleanly without raising a proposal
      const c1 = (await (
        await fetch(`${dash.url}/api/figma/watch/check`, { method: 'POST' })
      ).json()) as { status: string; proposal: unknown; watch: { pendingCount: number } };
      expect(c1.status).toBe('baseline_captured');
      expect(c1.proposal).toBeNull();
      expect(c1.watch.pendingCount).toBe(0);

      // 2. Second check with identical design -> no_changes
      const c2 = (await (
        await fetch(`${dash.url}/api/figma/watch/check`, { method: 'POST' })
      ).json()) as { status: string; watch: { pendingCount: number } };
      expect(c2.status).toBe('no_changes');
      expect(c2.watch.pendingCount).toBe(0);

      // 3. Designer edits Figma file: adds Checkout Drawer + updates accent token
      currentMetadata =
        '<frame id="1:2" name="Home Screen" /><frame id="1:3" name="Navbar" /><frame id="1:9" name="Checkout Drawer" />';
      currentVars = JSON.stringify({ 'color/accent': '#111111' });

      const c3 = (await (
        await fetch(`${dash.url}/api/figma/watch/check`, { method: 'POST' })
      ).json()) as {
        status: string;
        proposal: { id: string; title: string; summary: string[] };
        watch: { pendingCount: number };
      };
      expect(c3.status).toBe('change_detected');
      expect(c3.watch.pendingCount).toBe(1);
      expect(c3.proposal.summary.join(' ')).toContain('Checkout Drawer');

      // 4. Duplicate check before approval does NOT spam duplicate proposals
      const c3Dup = (await (
        await fetch(`${dash.url}/api/figma/watch/check`, { method: 'POST' })
      ).json()) as { watch: { pendingCount: number } };
      expect(c3Dup.watch.pendingCount).toBe(1);

      // 5. Approve proposal -> launches a RicStack job & advances baseline
      const approveRes = await fetch(
        `${dash.url}/api/figma/watch/proposals/${encodeURIComponent(c3.proposal.id)}/approve`,
        { method: 'POST' },
      );
      expect(approveRes.status).toBe(200);
      const approved = (await approveRes.json()) as {
        proposal: { status: string; jobId: string };
        job: { id: string; figmaUrl: string };
        watch: { pendingCount: number };
      };
      expect(approved.proposal.status).toBe('approved');
      expect(approved.proposal.jobId).toBe(approved.job.id);
      expect(approved.job.figmaUrl).toContain('xyz98765');
      expect(approved.watch.pendingCount).toBe(0);

      // 6. Another edit -> Dismiss suppresses further prompts
      currentMetadata =
        '<frame id="1:2" name="Home Screen" /><frame id="1:3" name="Navbar" /><frame id="1:9" name="Checkout Drawer" /><frame id="1:10" name="Footer" />';
      const c4 = (await (
        await fetch(`${dash.url}/api/figma/watch/check`, { method: 'POST' })
      ).json()) as { status: string; proposal: { id: string } };
      expect(c4.status).toBe('change_detected');

      const dismissRes = await fetch(
        `${dash.url}/api/figma/watch/proposals/${encodeURIComponent(c4.proposal.id)}/dismiss`,
        { method: 'POST' },
      );
      expect(dismissRes.status).toBe(200);

      const c5 = (await (
        await fetch(`${dash.url}/api/figma/watch/check`, { method: 'POST' })
      ).json()) as { status: string; watch: { pendingCount: number } };
      expect(c5.status).toBe('no_changes');
      expect(c5.watch.pendingCount).toBe(0);
    } finally {
      await dash.close();
      await store.close();
      await new Promise<void>((resolve) => mockMcp.close(() => resolve()));
    }
  });
});
