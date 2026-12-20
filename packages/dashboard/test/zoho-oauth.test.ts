import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CredentialVault, parseAndValidateConfig, saveRepoConfig } from '@ricstack/core';
import { runGit } from '@ricstack/execution';
import { ArtifactStore, SqlitePersistenceStore } from '@ricstack/persistence';
import { startDashboardServer } from '../src/index.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-zoho-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Zoho Mail OAuth 2.0 (zero-password) + auto-refresh test email', () => {
  it('completes Zoho OAuth callback, discovers accountId/email, sends test email, and refreshes expired tokens automatically', async () => {
    const dir = makeTempDir();
    const repo = path.join(dir, 'repo');
    fs.mkdirSync(repo, { recursive: true });
    await runGit(repo, ['init', '-b', 'main']);
    await runGit(repo, ['config', 'user.email', 'test@ricstack.dev']);
    await runGit(repo, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(repo, 'README.md'), 'zoho\n');
    await runGit(repo, ['add', '.']);
    await runGit(repo, ['commit', '-m', 'init']);

    const config = parseAndValidateConfig(`
version: 1
project:
  name: zoho-demo
  description: demo
notifications:
  email:
    provider: zoho
    zohoRegion: com
checks:
  gate:
    - name: ok
      command: node -e "process.exit(0)"
`);
    saveRepoConfig(repo, config);

    let activeToken = 'zoho_access_initial_111';
    const refreshedToken = 'zoho_access_refreshed_222';
    const refreshToken = 'zoho_refresh_secret_999';
    let refreshCount = 0;
    const sentEmails: Array<{ fromAddress: string; toAddress: string; subject: string }> = [];

    const mockZoho = http.createServer(async (req, res) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const rawBody = Buffer.concat(chunks).toString('utf8');

      if (reqUrl.pathname === '/oauth/v2/auth') {
        const state = reqUrl.searchParams.get('state')!;
        const redirectUri = reqUrl.searchParams.get('redirect_uri')!;
        const target = new URL(redirectUri);
        target.searchParams.set('code', 'zoho-code-123');
        target.searchParams.set('state', state);
        res.writeHead(302, { Location: target.toString() });
        res.end();
        return;
      }

      if (reqUrl.pathname === '/oauth/v2/token' && req.method === 'POST') {
        const form = new URLSearchParams(rawBody);
        const grant = form.get('grant_type');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (grant === 'authorization_code') {
          res.end(
            JSON.stringify({
              access_token: activeToken,
              refresh_token: refreshToken,
              expires_in: 3600,
            }),
          );
          return;
        }
        if (grant === 'refresh_token' && form.get('refresh_token') === refreshToken) {
          refreshCount += 1;
          activeToken = refreshedToken;
          res.end(
            JSON.stringify({
              access_token: refreshedToken,
              expires_in: 3600,
            }),
          );
          return;
        }
        res.writeHead(400);
        res.end(JSON.stringify({ error: 'invalid_grant' }));
        return;
      }

      if (reqUrl.pathname === '/api/accounts' && req.method === 'GET') {
        if (req.headers.authorization !== `Zoho-oauthtoken ${activeToken}`) {
          res.writeHead(401);
          res.end('Unauthorized');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [{ accountId: '88442211', primaryEmailAddress: 'founder@myzohodomain.com' }],
          }),
        );
        return;
      }

      if (reqUrl.pathname === '/api/accounts/88442211/messages' && req.method === 'POST') {
        if (req.headers.authorization !== `Zoho-oauthtoken ${activeToken}`) {
          res.writeHead(401);
          res.end('Unauthorized');
          return;
        }
        const payload = JSON.parse(rawBody) as {
          fromAddress: string;
          toAddress: string;
          subject: string;
        };
        sentEmails.push(payload);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: { messageId: `zm-${sentEmails.length}` } }));
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockZoho.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockZoho.address();
    const zohoPort = typeof addr === 'object' && addr ? addr.port : 0;
    const zohoBase = `http://127.0.0.1:${zohoPort}`;

    const vault = new CredentialVault({ vaultPath: path.join(dir, 'vault.enc.json') });
    const store = new SqlitePersistenceStore(path.join(dir, 'ricstack.db'));
    await store.initialize();
    const artifacts = new ArtifactStore(path.join(dir, 'jobs'));

    const dash = await startDashboardServer({
      store,
      artifacts,
      projectName: 'zoho-demo',
      repoRoot: repo,
      vault,
      zohoAccountsBaseUrl: zohoBase,
      zohoMailApiBaseUrl: zohoBase,
      port: 0,
    });

    try {
      // 1. Start Zoho OAuth 2.0 flow
      const startRes = await fetch(`${dash.url}/api/auth/zoho/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          region: 'com',
          clientId: '1000.TESTCLIENT',
          clientSecret: 'zoho-secret-xyz',
        }),
      });
      expect(startRes.status).toBe(200);
      const started = (await startRes.json()) as { authorizationUrl: string };
      expect(started.authorizationUrl).toContain('ZohoMail.messages.CREATE');
      expect(started.authorizationUrl).toContain('access_type=offline');

      // 2. Simulate browser redirect -> RicStack callback
      const authRedirect = await fetch(started.authorizationUrl, { redirect: 'manual' });
      expect(authRedirect.status).toBe(302);
      const cbRes = await fetch(authRedirect.headers.get('location')!);
      expect(cbRes.status).toBe(200);
      expect(await cbRes.text()).toContain('founder@myzohodomain.com');

      // 3. Connections summary reports Zoho email without exposing tokens
      const connRes = await fetch(`${dash.url}/api/auth/connections`);
      const connJson = (await connRes.json()) as {
        connections: Record<string, { connected: boolean; accountLabel?: string; method?: string }>;
      };
      expect(connJson.connections['zoho-mail']?.connected).toBe(true);
      expect(connJson.connections['zoho-mail']?.accountLabel).toBe('founder@myzohodomain.com');
      expect(connJson.connections['zoho-mail']?.method).toBe('oauth');

      // 4. Send test email via Zoho Mail REST API
      const testRes1 = await fetch(`${dash.url}/api/auth/zoho/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(testRes1.status).toBe(200);
      expect(sentEmails.length).toBe(1);
      expect(sentEmails[0]?.fromAddress).toBe('founder@myzohodomain.com');
      expect(sentEmails[0]?.toAddress).toBe('founder@myzohodomain.com');

      // 5. Expire access token & confirm automatic refresh_token renewal
      const saved = vault.get('zoho-mail')!;
      vault.set('zoho-mail', {
        ...saved,
        expiresAt: new Date(Date.now() - 10_000).toISOString(),
      });
      activeToken = refreshedToken;

      const testRes2 = await fetch(`${dash.url}/api/auth/zoho/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: 'approver@myzohodomain.com' }),
      });
      expect(testRes2.status).toBe(200);
      expect(refreshCount).toBe(1);
      expect(sentEmails.length).toBe(2);
      expect(sentEmails[1]?.toAddress).toBe('approver@myzohodomain.com');
    } finally {
      await dash.close();
      await store.close();
      await new Promise<void>((resolve) => mockZoho.close(() => resolve()));
    }
  });
});
