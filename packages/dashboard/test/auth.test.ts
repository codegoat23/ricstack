import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CredentialVault, parseAndValidateConfig, saveRepoConfig } from '@ricstack/core';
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-auth-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function sha256Base64Url(input: string): string {
  return crypto
    .createHash('sha256')
    .update(input)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

describe('@ricstack/dashboard zero-env-var auth & MCP OAuth 2.1', () => {
  it('completes RFC 9728/8414/7591 MCP OAuth 2.1 + PKCE + auto-refresh and hot-attaches orchestrator on GitHub connect', async () => {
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
  name: auth-demo
  description: OAuth test repo
checks:
  gate:
    - name: ok
      command: node -e "process.exit(0)"
`);
    saveRepoConfig(repo, config);

    // Local mock OAuth 2.1 + Streamable HTTP MCP server
    const issuedCodes = new Map<string, { challenge: string; clientId: string }>();
    let currentAccessToken = 'mcp_access_initial_123456';
    const refreshedAccessToken = 'mcp_access_refreshed_987654';
    const validRefreshToken = 'mcp_refresh_secret_abcdef';
    let refreshCount = 0;

    let mockBaseUrl = '';
    const mockServer = http.createServer(async (req, res) => {
      const reqUrl = new URL(req.url ?? '/', mockBaseUrl || 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const rawBody = Buffer.concat(chunks).toString('utf8');

      if (reqUrl.pathname === '/.well-known/oauth-protected-resource/mcp') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            resource: `${mockBaseUrl}/mcp`,
            authorization_servers: [mockBaseUrl],
            scopes_supported: ['mcp:read', 'mcp:tools'],
          }),
        );
        return;
      }

      if (reqUrl.pathname === '/.well-known/oauth-authorization-server') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            issuer: mockBaseUrl,
            authorization_endpoint: `${mockBaseUrl}/oauth/authorize`,
            token_endpoint: `${mockBaseUrl}/oauth/token`,
            registration_endpoint: `${mockBaseUrl}/oauth/register`,
            scopes_supported: ['mcp:read', 'mcp:tools'],
          }),
        );
        return;
      }

      if (reqUrl.pathname === '/oauth/register' && req.method === 'POST') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ client_id: 'dcr-client-ricstack' }));
        return;
      }

      if (reqUrl.pathname === '/oauth/authorize' && req.method === 'GET') {
        const clientId = reqUrl.searchParams.get('client_id') ?? '';
        const challenge = reqUrl.searchParams.get('code_challenge') ?? '';
        const state = reqUrl.searchParams.get('state') ?? '';
        const redirectUri = reqUrl.searchParams.get('redirect_uri') ?? '';
        const code = 'auth-code-001';
        issuedCodes.set(code, { challenge, clientId });
        const target = new URL(redirectUri);
        target.searchParams.set('code', code);
        target.searchParams.set('state', state);
        res.writeHead(302, { Location: target.toString() });
        res.end();
        return;
      }

      if (reqUrl.pathname === '/oauth/token' && req.method === 'POST') {
        const form = new URLSearchParams(rawBody);
        const grantType = form.get('grant_type');
        if (grantType === 'authorization_code') {
          const code = form.get('code') ?? '';
          const verifier = form.get('code_verifier') ?? '';
          const record = issuedCodes.get(code);
          if (!record || sha256Base64Url(verifier) !== record.challenge) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'invalid_grant' }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: currentAccessToken,
              refresh_token: validRefreshToken,
              token_type: 'Bearer',
              expires_in: 3600,
              scope: 'mcp:read mcp:tools',
            }),
          );
          return;
        }
        if (grantType === 'refresh_token' && form.get('refresh_token') === validRefreshToken) {
          refreshCount += 1;
          currentAccessToken = refreshedAccessToken;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: refreshedAccessToken,
              refresh_token: validRefreshToken,
              token_type: 'Bearer',
              expires_in: 3600,
            }),
          );
          return;
        }
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unsupported_grant_type' }));
        return;
      }

      if (reqUrl.pathname === '/mcp' && req.method === 'POST') {
        const auth = req.headers.authorization;
        if (auth !== `Bearer ${currentAccessToken}`) {
          res.writeHead(401, {
            'WWW-Authenticate': `Bearer resource_metadata="${mockBaseUrl}/.well-known/oauth-protected-resource/mcp", scope="mcp:read"`,
          });
          res.end('Unauthorized');
          return;
        }
        const rpc = JSON.parse(rawBody) as { id?: number; method?: string };
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (rpc.method === 'initialize') {
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: { serverInfo: { name: 'MockOAuthMCP', version: '1.0.0' } },
            }),
          );
        } else if (rpc.method === 'tools/list') {
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: { tools: [{ name: 'get_design' }, { name: 'list_issues' }] },
            }),
          );
        } else {
          res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: {} }));
        }
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockServer.listen(0, '127.0.0.1', () => resolve()));
    const mockAddr = mockServer.address();
    const mockPort = typeof mockAddr === 'object' && mockAddr ? mockAddr.port : 0;
    mockBaseUrl = `http://127.0.0.1:${mockPort}`;

    const vault = new CredentialVault({ vaultPath: path.join(dir, 'vault.enc.json') });
    const store = new SqlitePersistenceStore(path.join(dir, 'ricstack.db'));
    await store.initialize();
    const artifacts = new ArtifactStore(path.join(dir, 'jobs'));
    const git = new GitManager(repo, { offlineLocalRefs: true });
    await git.fetchBranch('origin', 'main');

    const makeOrch = () =>
      new RicStackOrchestrator({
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

    // Start WITHOUT orchestrator (read-only) to verify hot-attach when GitHub connects!
    const dash = await startDashboardServer({
      store,
      artifacts,
      projectName: 'auth-demo',
      repoRoot: repo,
      vault,
      orchestrator: undefined,
      rebuildOrchestrator: async () => (vault.get('github') ? makeOrch() : undefined),
      autoDriveOnAction: false,
      port: 0,
    });

    try {
      // 1. Before auth: probing MCP returns 401 authRequired
      const unauthProbe = await fetch(`${dash.url}/api/mcp/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          connectionId: 'mcp:linear',
          url: `${mockBaseUrl}/mcp`,
          transport: 'http',
        }),
      });
      const unauthJson = (await unauthProbe.json()) as { ok: boolean; authRequired?: boolean };
      expect(unauthJson.ok).toBe(false);
      expect(unauthJson.authRequired).toBe(true);

      // 2. Start MCP OAuth 2.1 flow (RFC 9728 + 8414 + 7591 DCR + PKCE)
      const startRes = await fetch(`${dash.url}/api/auth/mcp/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          connectionId: 'mcp:linear',
          mcpUrl: `${mockBaseUrl}/mcp`,
        }),
      });
      expect(startRes.status).toBe(200);
      const started = (await startRes.json()) as { authorizationUrl: string };
      expect(started.authorizationUrl).toContain('code_challenge_method=S256');

      // 3. Simulate browser following authorizationUrl -> 302 redirect -> RicStack callback
      const authRedirect = await fetch(started.authorizationUrl, { redirect: 'manual' });
      expect(authRedirect.status).toBe(302);
      const callbackUrl = authRedirect.headers.get('location')!;
      const cbRes = await fetch(callbackUrl);
      expect(cbRes.status).toBe(200);
      expect(await cbRes.text()).toContain('ricstack-auth-complete');

      // 4. Probing MCP now succeeds automatically with stored OAuth Bearer token!
      const okProbe = await fetch(`${dash.url}/api/mcp/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          connectionId: 'mcp:linear',
          url: `${mockBaseUrl}/mcp`,
          transport: 'http',
        }),
      });
      const okJson = (await okProbe.json()) as {
        ok: boolean;
        toolsCount: number;
        serverInfo?: { name?: string };
      };
      expect(okJson.ok).toBe(true);
      expect(okJson.toolsCount).toBe(2);
      expect(okJson.serverInfo?.name).toBe('MockOAuthMCP');

      // 5. Force token expiry and verify automatic refresh_token exchange
      const stored = vault.get('mcp:linear')!;
      vault.set('mcp:linear', {
        ...stored,
        expiresAt: new Date(Date.now() - 5_000).toISOString(),
      });
      currentAccessToken = refreshedAccessToken; // old token is now rejected unless refreshed!
      const refreshProbe = await fetch(`${dash.url}/api/mcp/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          connectionId: 'mcp:linear',
          url: `${mockBaseUrl}/mcp`,
          transport: 'http',
        }),
      });
      const refreshJson = (await refreshProbe.json()) as { ok: boolean; toolsCount: number };
      expect(refreshJson.ok).toBe(true);
      expect(refreshCount).toBe(1);
      expect(vault.get('mcp:linear')?.accessToken).toBe(refreshedAccessToken);

      // 6. Connections API never leaks raw tokens
      const connRes = await fetch(`${dash.url}/api/auth/connections`);
      const connText = await connRes.text();
      expect(connText).not.toContain(refreshedAccessToken);
      expect(connText).not.toContain(validRefreshToken);

      // 7. Hot-attach live orchestrator when GitHub connects & detach on disconnect
      const ovBefore = (await (await fetch(`${dash.url}/api/overview`)).json()) as {
        interactiveEnabled: boolean;
      };
      expect(ovBefore.interactiveEnabled).toBe(false);

      const ghConnect = await fetch(`${dash.url}/api/auth/connect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          connectionId: 'github',
          token: 'ghp_TestHotAttachToken1234567890',
          verify: false,
          accountLabel: '@codegoat23',
        }),
      });
      expect(ghConnect.status).toBe(200);
      const ghConnectJson = (await ghConnect.json()) as { interactiveEnabled: boolean };
      expect(ghConnectJson.interactiveEnabled).toBe(true);

      const ovAfter = (await (await fetch(`${dash.url}/api/overview`)).json()) as {
        interactiveEnabled: boolean;
      };
      expect(ovAfter.interactiveEnabled).toBe(true);

      const ghDisconnect = await fetch(`${dash.url}/api/auth/disconnect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ connectionId: 'github' }),
      });
      expect(ghDisconnect.status).toBe(200);
      const ovDetached = (await (await fetch(`${dash.url}/api/overview`)).json()) as {
        interactiveEnabled: boolean;
      };
      expect(ovDetached.interactiveEnabled).toBe(false);
    } finally {
      await dash.close();
      await store.close();
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });
});
