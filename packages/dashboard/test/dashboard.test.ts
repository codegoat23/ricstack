import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseAndValidateConfig, saveRepoConfig } from '@ricstack/core';
import { GateRunner, GitManager, runGit } from '@ricstack/execution';
import { InMemoryFigmaMcpGateway } from '@ricstack/figma';
import { InMemoryGitHubGateway } from '@ricstack/github';
import { FactoryNotifier, InMemoryEmailGateway } from '@ricstack/notifications';
import { RicStackOrchestrator } from '@ricstack/orchestrator';
import { ArtifactStore, SqlitePersistenceStore } from '@ricstack/persistence';
import { MockRuntime, RuntimeRegistry } from '@ricstack/runtimes';
import { startDashboardServer } from '../src/index.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-dash-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('@ricstack/dashboard server API', () => {
  it('serves overview, jobs, artifacts, submissions, and signed approval token endpoints', async () => {
    const dir = makeTempDir();
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    await runGit(repo, ['init', '-b', 'main']);
    await runGit(repo, ['config', 'user.email', 'test@ricstack.dev']);
    await runGit(repo, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'demo\n');
    await runGit(repo, ['add', '.']);
    await runGit(repo, ['commit', '-m', 'init']);

    const config = parseAndValidateConfig(`
version: 1
project:
  name: acme-app
  description: demo
checks:
  gate:
    - name: ok
      command: node -e "process.exit(0)"
notifications:
  email:
    provider: mailmoose
    from: RicStack <factory@acme.dev>
`);

    const store = new SqlitePersistenceStore(path.join(dir, 'ricstack.db'));
    await store.initialize();
    const artifacts = new ArtifactStore(path.join(dir, 'jobs'));
    const git = new GitManager(repo, { offlineLocalRefs: true });
    await git.fetchBranch('origin', 'main');
    const mail = new InMemoryEmailGateway();
    const notifier = new FactoryNotifier({ config, store, emailGateway: mail });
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
      notifier,
    });

    saveRepoConfig(repo, config);
    const dash = await startDashboardServer({
      store,
      artifacts,
      projectName: 'acme-app',
      repoRoot: repo,
      orchestrator: orch,
      autoDriveOnAction: false,
      port: 0,
    });

    try {
      // Submit idea + Figma URL via POST /api/submissions
      const subRes = await fetch(`${dash.url}/api/submissions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: 'CRM Dashboard',
          idea: 'Build a CRM dashboard',
          figmaUrl: 'https://www.figma.com/design/CrmKey12/CRM?node-id=1-1',
          requesterEmail: 'founder@acme.dev',
          repoMode: 'create',
          targetRepoName: 'crm-dashboard',
        }),
      });
      expect(subRes.status).toBe(201);
      const { job } = (await subRes.json()) as any;
      expect(job.source).toBe('submission');
      expect(mail.sentMessages.length).toBe(1);

      artifacts.writeText(job.id, 'spec.md', '# CRM Dashboard\n');
      artifacts.writeJson(job.id, 'spec.json', {
        title: 'CRM Dashboard',
        summary: ['Build CRM dashboard'],
        context: 'repo root',
        requirements: ['Render deals'],
        acceptanceCriteria: [{ id: 'AC-1', description: 'Deals render', verification: 'npm test' }],
        outOfScope: [],
        assumptions: [],
      });
      artifacts.writeJson(job.id, 'round-1/checks.json', {
        verdict: 'PASS',
        commitSha: 'abcdef1234567890',
        mergeSync: false,
        protectedViolations: [],
        steps: [{ name: 'test', command: 'npm test', exitCode: 0, durationMs: 120, passed: true, outputTail: 'ok' }],
        durationMs: 120,
      });

      const ov = (await (await fetch(`${dash.url}/api/overview`)).json()) as any;
      expect(ov.projectName).toBe('acme-app');
      expect(ov.totalJobs).toBe(1);
      expect(ov.interactiveEnabled).toBe(true);

      const act = (await (await fetch(`${dash.url}/api/activity`)).json()) as any;
      expect(Array.isArray(act.events)).toBe(true);
      expect(Array.isArray(act.notifications)).toBe(true);
      expect(act.notifications.length).toBeGreaterThan(0);

      const detailJson = (await (await fetch(`${dash.url}/api/jobs/${job.id}`)).json()) as any;
      expect(detailJson.structured.spec.title).toBe('CRM Dashboard');
      expect(detailJson.structured.gateResultsByRound['1'].verdict).toBe('PASS');

      const diffJson = (await (await fetch(`${dash.url}/api/jobs/${job.id}/diff`)).json()) as any;
      expect(diffJson.available).toBe(false);
      expect(diffJson.branch).toBe(job.branch);

      const art = (await (await fetch(`${dash.url}/api/jobs/${job.id}/artifacts/spec.md`)).json()) as any;
      expect(art.content).toContain('# CRM Dashboard');

      // Traversal blocked
      const bad = await fetch(`${dash.url}/api/jobs/${job.id}/artifacts/..%2F..%2Fsecret.txt`);
      expect(bad.status).toBe(400);

      // Signed approval token flow via HTTP API
      await store.transitionJob(job.id, 'routing');
      await store.transitionJob(job.id, 'spec');
      await store.transitionJob(job.id, 'architect');
      const waiting = await store.transitionJob(job.id, 'awaiting_approval', { pendingCheckpoint: 'plan' });
      const { rawTokens } = await notifier.requestHumanApproval(waiting, 'plan', ['Plan ready'], 'Details');
      const token = rawTokens[0]!;

      const verifyRes = await fetch(`${dash.url}/api/approvals/${token}`);
      expect(verifyRes.status).toBe(200);
      const verifyJson = (await verifyRes.json()) as any;
      expect(verifyJson.valid).toBe(true);
      expect(verifyJson.checkpoint).toBe('plan');

      const approveRes = await fetch(`${dash.url}/api/approvals/${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'approve', comment: 'LGTM!' }),
      });
      expect(approveRes.status).toBe(200);
      const approveJson = (await approveRes.json()) as any;
      expect(approveJson.job.stage).toBe('build');

      // Replay rejected (410 Gone)
      const replayRes = await fetch(`${dash.url}/api/approvals/${token}`);
      expect(replayRes.status).toBe(410);

      // GET /api/config & PUT /api/config (Figma designUrl + MCP servers)
      const cfgGet = (await (await fetch(`${dash.url}/api/config`)).json()) as any;
      expect(cfgGet.writable).toBe(true);
      expect(cfgGet.config.project.name).toBe('acme-app');
      expect(cfgGet.config.mcp.servers).toEqual([]);

      const cfgPutRes = await fetch(`${dash.url}/api/config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          figma: {
            enabled: true,
            mcpUrl: 'https://mcp.figma.com/mcp',
            designUrl: 'https://www.figma.com/design/BeatWin123/App?node-id=10-42',
          },
          mcp: {
            servers: [
              {
                id: 'linear',
                name: 'Linear MCP',
                preset: 'linear',
                enabled: true,
                transport: 'http',
                url: 'https://mcp.linear.app/mcp',
                authEnvVar: 'LINEAR_API_KEY',
              },
            ],
          },
        }),
      });
      expect(cfgPutRes.status).toBe(200);
      const cfgPut = (await cfgPutRes.json()) as any;
      expect(cfgPut.config.figma.designUrl).toBe('https://www.figma.com/design/BeatWin123/App?node-id=10-42');
      expect(cfgPut.figmaParsed.valid).toBe(true);
      expect(cfgPut.figmaParsed.fileKey).toBe('BeatWin123');
      expect(cfgPut.figmaParsed.nodeId).toBe('10:42');
      expect(cfgPut.config.mcp.servers).toHaveLength(1);
      expect(typeof cfgPut.envStatus.LINEAR_API_KEY).toBe('boolean');

      // POST /api/mcp/test against a local mock Streamable HTTP MCP server
      const mockMcp = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-1' });
          if (body.method === 'initialize') {
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result: { serverInfo: { name: 'mock-figma-mcp', version: '1.0.0' } },
              }),
            );
          } else if (body.method === 'tools/list') {
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: body.id,
                result: { tools: [{ name: 'get_design_context' }, { name: 'get_metadata' }] },
              }),
            );
          } else {
            res.end('{}');
          }
        });
      });
      await new Promise<void>((resolve) => mockMcp.listen(0, '127.0.0.1', resolve));
      const mcpPort = (mockMcp.address() as any).port;
      try {
        const probeRes = await fetch(`${dash.url}/api/mcp/test`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: `http://127.0.0.1:${mcpPort}/mcp`, transport: 'http' }),
        });
        expect(probeRes.status).toBe(200);
        const probe = (await probeRes.json()) as any;
        expect(probe.ok).toBe(true);
        expect(probe.serverInfo.name).toBe('mock-figma-mcp');
        expect(probe.toolsCount).toBe(2);
        expect(probe.toolNames).toEqual(['get_design_context', 'get_metadata']);
      } finally {
        await new Promise<void>((resolve) => mockMcp.close(() => resolve()));
      }

      // DELETE /api/jobs/:id removes job, events, and artifacts cleanly
      const delRes = await fetch(`${dash.url}/api/jobs/${job.id}`, { method: 'DELETE' });
      expect(delRes.status).toBe(200);
      const delJson = (await delRes.json()) as any;
      expect(delJson.ok).toBe(true);
      expect(delJson.deleted.id).toBe(job.id);
      expect(delJson.artifactsRemoved).toBe(true);

      const afterDeleteJobs = (await (await fetch(`${dash.url}/api/jobs`)).json()) as any;
      expect(afterDeleteJobs.jobs).toEqual([]);
      const missingRes = await fetch(`${dash.url}/api/jobs/${job.id}`, { method: 'DELETE' });
      expect(missingRes.status).toBe(404);
    } finally {
      await dash.close();
      await store.close();
    }
  });
});
