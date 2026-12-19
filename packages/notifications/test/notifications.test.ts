import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseAndValidateConfig } from '@ricstack/core';
import { SqlitePersistenceStore } from '@ricstack/persistence';
import {
  ApprovalTokenService,
  FactoryNotifier,
  InMemoryEmailGateway,
  MailMooseEmailGateway,
} from '../src/index.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-notif-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('@ricstack/notifications', () => {
  it('sends emails via MailMoose HTTP API with Bearer auth and parses messageId + threadId', async () => {
    let capturedUrl = '';
    let capturedAuth = '';
    let capturedBody: any = null;

    const fakeFetch: typeof fetch = async (url, init) => {
      capturedUrl = String(url);
      capturedAuth = ((init?.headers ?? {}) as Record<string, string>).Authorization ?? '';
      capturedBody = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({ messageId: 'msg_123', threadId: 'thr_456' }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const gw = new MailMooseEmailGateway({
      apiKey: 'mm_live_secret_token_123456',
      from: 'RicStack <factory@ricstack.dev>',
      fetchImpl: fakeFetch,
    });

    const res = await gw.send({
      to: 'founder@acme.dev',
      subject: 'Approval needed (leak check mm_live_secret_token_123456)',
      html: '<p>Please approve</p>',
    });

    expect(capturedUrl).toBe('https://www.mailmoose.dev/api/v1/messages');
    expect(capturedAuth).toBe('Bearer mm_live_secret_token_123456');
    expect(capturedBody.from).toBe('RicStack <factory@ricstack.dev>');
    expect(capturedBody.to).toBe('founder@acme.dev');
    expect(capturedBody.confirmNewRecipient).toBe(true);
    expect(capturedBody.subject).not.toContain('mm_live_secret_token_123456');
    expect(res).toEqual({ messageId: 'msg_123', threadId: 'thr_456' });
  });

  it('issues single-use signed approval tokens, sends idempotent emails, and prevents replay', async () => {
    const dir = makeTempDir();
    const store = new SqlitePersistenceStore(path.join(dir, 'db.sqlite'));
    await store.initialize();

    const job = await store.createJob({
      source: 'submission',
      issueNumber: null,
      issueTitle: 'Invoice Tracker',
      issueUrl: null,
      requesterEmail: 'founder@acme.dev',
      branchPrefix: 'ricstack/',
      worktreesRoot: path.join(dir, 'wt'),
      roundLimit: 3,
    });

    const config = parseAndValidateConfig(`
version: 1
project:
  name: demo
  description: demo
checks:
  gate:
    - name: test
      command: echo ok
notifications:
  publicBaseUrl: https://factory.acme.dev
  email:
    provider: mailmoose
    from: RicStack <factory@acme.dev>
`);

    const mail = new InMemoryEmailGateway();
    const tokenService = new ApprovalTokenService(store, 'test-signing-secret');
    const notifier = new FactoryNotifier({ config, store, emailGateway: mail, tokenService });

    const { rawTokens } = await notifier.requestHumanApproval(
      job,
      'plan',
      ['Spec and architecture ready'],
      'Review architecture.md before build.',
    );

    expect(rawTokens.length).toBe(1);
    expect(mail.sentMessages.length).toBe(1);
    expect(mail.sentMessages[0]!.html).toContain(`https://factory.acme.dev/approvals/${rawTokens[0]}`);

    // Idempotent duplicate send must NOT resend email
    await notifier.requestHumanApproval(job, 'plan', ['Duplicate'], 'Duplicate');
    expect(mail.sentMessages.length).toBe(1);

    const check = await tokenService.verifyToken(rawTokens[0]!);
    expect(check.valid).toBe(true);

    const consumed = await tokenService.consumeToken(rawTokens[0]!, 'approve', 'Ship it');
    expect(consumed?.decision).toBe('approve');

    const replay = await tokenService.verifyToken(rawTokens[0]!);
    expect(replay).toEqual({ valid: false, reason: 'already_used' });

    await store.close();
  });
});
