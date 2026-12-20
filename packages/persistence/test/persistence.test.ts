import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { IllegalTransitionError, SecretRedactor } from '@ricstack/core';
import { ArtifactStore, SqlitePersistenceStore } from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-persist-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('SqlitePersistenceStore', () => {
  it('creates jobs, enforces legal transitions, concurrency, leases, and cost rollups', async () => {
    const dir = makeTempDir();
    const store = new SqlitePersistenceStore(path.join(dir, 'ricstack.db'));
    await store.initialize();

    const job = await store.createJob({
      issueNumber: 12,
      issueTitle: 'Add dark mode toggle',
      issueUrl: 'https://github.com/acme/web/issues/12',
      branchPrefix: 'ricstack/',
      worktreesRoot: path.join(dir, 'worktrees'),
      roundLimit: 3,
      maxConcurrency: 1,
    });

    expect(job.id).toBe('001-add-dark-mode-toggle');
    expect(job.stage).toBe('intake');
    expect(await store.countActiveJobs()).toBe(1);

    // Concurrency limit enforced
    await expect(
      store.createJob({
        issueNumber: 13,
        issueTitle: 'Second issue',
        issueUrl: null,
        branchPrefix: 'ricstack/',
        worktreesRoot: path.join(dir, 'worktrees'),
        roundLimit: 3,
        maxConcurrency: 1,
      }),
    ).rejects.toThrow(/Concurrency limit/);

    // Illegal transition rejected
    await expect(store.transitionJob(job.id, 'merging')).rejects.toThrow(IllegalTransitionError);

    // Valid transition + event log
    const routed = await store.transitionJob(job.id, 'routing', {}, 'Intake accepted');
    expect(routed.stage).toBe('routing');

    // Leases
    expect(await store.acquireLease(job.id, 'worker-a', 60_000)).toBe(true);
    expect(await store.acquireLease(job.id, 'worker-b', 60_000)).toBe(false);
    await store.releaseLease(job.id, 'worker-a');
    expect(await store.acquireLease(job.id, 'worker-b', 60_000)).toBe(true);

    // Usage & cost ledger
    await store.recordUsage({
      jobId: job.id,
      round: 0,
      stage: 'intake',
      role: 'intake',
      provider: 'openai',
      model: 'openai:gpt-4.1',
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.015,
      createdAt: new Date().toISOString(),
    });

    const reloaded = await store.getJob(12);
    expect(reloaded?.costUsd).toBeCloseTo(0.015, 5);

    const events = await store.listEvents(job.id);
    expect(events.length).toBeGreaterThanOrEqual(2);

    // Submission job (nullable issueNumber) + approval tokens + notification log
    const subJob = await store.createJob({
      source: 'submission',
      issueNumber: null,
      issueTitle: 'Build invoice app',
      issueUrl: null,
      ideaPrompt: 'Build an invoicing dashboard from Figma',
      figmaUrl: 'https://www.figma.com/design/abc123/Invoice-App?node-id=1-2',
      requesterEmail: 'founder@acme.dev',
      repoMode: 'create',
      targetRepo: 'acme/invoice-app',
      branchPrefix: 'ricstack/',
      worktreesRoot: path.join(dir, 'worktrees'),
      roundLimit: 3,
    });
    expect(subJob.source).toBe('submission');
    expect(subJob.issueNumber).toBeNull();
    expect(subJob.figmaUrl).toContain('abc123');

    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    await store.createApprovalToken({
      tokenHash: 'hash_abc',
      jobId: subJob.id,
      checkpoint: 'plan',
      recipientEmail: 'founder@acme.dev',
      expiresAt,
    });
    const consumed = await store.consumeApprovalToken('hash_abc', 'approve', 'Looks great!');
    expect(consumed?.decision).toBe('approve');
    expect(consumed?.usedAt).toBeTruthy();
    // Single-use enforcement: second consumption returns null
    expect(await store.consumeApprovalToken('hash_abc', 'reject', 'oops')).toBeNull();

    // Idempotent notification log
    await store.recordNotification({
      jobId: subJob.id,
      channel: 'email',
      recipient: 'founder@acme.dev',
      template: 'plan_approval',
      idempotencyKey: 'notif-1',
      providerMessageId: 'msg_1',
      providerThreadId: 'thr_1',
      status: 'sent',
      errorMessage: null,
      createdAt: new Date().toISOString(),
    });
    expect(await store.hasNotificationKey('notif-1')).toBe(true);
    expect((await store.listNotifications(subJob.id)).length).toBe(1);

    // Delete job removes the job + child rows cleanly
    const removed = await store.deleteJob(subJob.id);
    expect(removed?.id).toBe(subJob.id);
    expect(await store.getJob(subJob.id)).toBeNull();
    expect(await store.listNotifications(subJob.id)).toEqual([]);
    expect(await store.listApprovalTokens(subJob.id)).toEqual([]);
    expect(await store.deleteJob('does-not-exist')).toBeNull();

    await store.close();
  });
});

describe('ArtifactStore', () => {
  it('writes atomically, redacts secrets, lists artifacts, and blocks traversal', () => {
    const dir = makeTempDir();
    const artifacts = new ArtifactStore(dir, new SecretRedactor(['top-secret-xyz']));
    artifacts.writeText('001-test', 'round-1/checks.md', 'Output leaked top-secret-xyz and sk-proj-1234567890123456789012');

    const content = artifacts.readText('001-test', 'round-1/checks.md');
    expect(content).not.toContain('top-secret-xyz');
    expect(content).not.toContain('sk-proj-1234567890');
    expect(artifacts.listArtifacts('001-test')).toEqual(['round-1/checks.md']);

    expect(() => artifacts.readText('001-test', '../../etc/passwd')).toThrow(/escapes/);
    expect(artifacts.deleteJobArtifacts('001-test')).toBe(true);
    expect(artifacts.listArtifacts('001-test')).toEqual([]);
    expect(artifacts.deleteJobArtifacts('001-test')).toBe(false);
  });
});
