import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseAndValidateConfig, SecretRedactor } from '@ricstack/core';
import { GateRunner, GitManager, runGit } from '@ricstack/execution';
import { InMemoryGitHubGateway } from '@ricstack/github';
import { ArtifactStore, SqlitePersistenceStore } from '@ricstack/persistence';
import { MockRuntime, RuntimeRegistry, type AgentRunRequest } from '@ricstack/runtimes';
import { MAX_STAGE_ATTEMPTS, RicStackOrchestrator, type RateLimitWaitInfo } from '../src/index.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

const CONFIG_YAML = `
version: 1
project:
  name: loop-demo
  description: Loop resilience tests
git:
  baseBranch: main
  branchPrefix: ricstack/
  mergeMethod: squash
workflow:
  concurrency: 2
  maxRounds: 3
  autoMergeApproved: true
checks:
  gate:
    - name: unit-tests
      command: node test.mjs
routing:
  defaults:
    intake:   { runtime: mock, model: mock:default }
    spec:     { runtime: mock, model: mock:default }
    builder:  { runtime: mock, model: mock:default }
    approver: { runtime: mock, model: mock:default }
  reviewersByRisk:
    low:    { code: { runtime: mock, model: mock:default } }
    medium: { code: { runtime: mock, model: mock:default } }
    high:   { code: { runtime: mock, model: mock:default } }
`;

type Handler = (req: AgentRunRequest<unknown>, issueNumber: number | null) => Promise<unknown>;

async function createHarness(handler: Handler) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-loop-'));
  tempDirs.push(root);
  const repoRoot = path.join(root, 'repo');
  fs.mkdirSync(path.join(repoRoot, '.ricstack'), { recursive: true });
  await runGit(repoRoot, ['init', '-b', 'main']);
  await runGit(repoRoot, ['config', 'user.email', 'bot@ricstack.dev']);
  await runGit(repoRoot, ['config', 'user.name', 'RicStack Bot']);
  fs.writeFileSync(path.join(repoRoot, '.ricstack/config.yaml'), CONFIG_YAML, 'utf8');
  fs.writeFileSync(path.join(repoRoot, 'calc.mjs'), 'export function add(a, b) { return a + b; }\n');
  fs.writeFileSync(
    path.join(repoRoot, 'test.mjs'),
    "import assert from 'node:assert/strict';\nimport { add } from './calc.mjs';\nassert.equal(add(2, 3), 5);\n",
  );
  await runGit(repoRoot, ['add', '.']);
  await runGit(repoRoot, ['commit', '-m', 'initial commit']);

  const config = parseAndValidateConfig(CONFIG_YAML);
  const store = new SqlitePersistenceStore(path.join(repoRoot, '.ricstack/state/ricstack.db'));
  await store.initialize();
  const redactor = new SecretRedactor();
  const artifacts = new ArtifactStore(path.join(repoRoot, '.ricstack/jobs'), redactor);
  const git = new GitManager(repoRoot, { offlineLocalRefs: true });
  await git.fetchBranch('origin', 'main');
  const gate = new GateRunner(git, redactor);
  const github = new InMemoryGitHubGateway('ricstack-op', redactor);
  const runtime = new MockRuntime(async (req) => {
    const job = await store.getJob(req.jobId);
    return handler(req as AgentRunRequest<unknown>, job?.issueNumber ?? null);
  }, 'mock');
  const orchestrator = new RicStackOrchestrator({
    repoRoot,
    config,
    store,
    artifacts,
    runtimes: new RuntimeRegistry().register(runtime),
    github,
    git,
    gate,
    redactor,
  });
  return { store, github, orchestrator };
}

function seedIssue(github: InMemoryGitHubGateway, number: number) {
  github.seedIssue({
    number,
    title: `Add function #${number}`,
    body: 'Please add it.',
    author: 'alice',
    authorAssociation: 'OWNER',
    state: 'open',
    labels: ['factory'],
  });
}

const INTAKE = {
  decision: 'ACCEPT',
  risk: 'low',
  surfaces: [],
  rescoped: false,
  summary: ['Accepted'],
  scope: 'Add a function to calc.mjs',
  rationale: 'Small change.',
  questions: [],
};
const SPEC = {
  title: 'Add function',
  summary: ['Add a function'],
  context: 'calc.mjs',
  requirements: ['Export a function'],
  acceptanceCriteria: [{ id: 'AC-1', description: 'tests pass', verification: 'node test.mjs' }],
  outOfScope: [],
  assumptions: [],
};
const APPROVE = {
  decision: 'APPROVE',
  summary: ['Looks good'],
  rationale: 'Checks and reviews pass.',
  acceptanceCriteriaChecks: [{ id: 'AC-1', met: true, evidence: 'gate passed' }],
};
const PASS = { verdict: 'PASS', summary: ['ok'], findings: [], notes: [] };

async function commitWork(dir: string, round: number, breakTests = false) {
  fs.appendFileSync(path.join(dir, 'calc.mjs'), `export function f${round}() { return ${round}; }\n`);
  const assertion = breakTests ? 'assert.equal(add(2, 3), 6);' : 'assert.equal(add(2, 3), 5);';
  fs.writeFileSync(
    path.join(dir, 'test.mjs'),
    `import assert from 'node:assert/strict';\nimport { add } from './calc.mjs';\n${assertion}\n`,
  );
  await runGit(dir, ['add', 'calc.mjs', 'test.mjs']);
  await runGit(dir, ['commit', '-m', `round ${round}`]);
  return {
    status: 'READY',
    summary: [`round ${round}`],
    changes: ['calc.mjs'],
    acceptanceCriteria: [{ id: 'AC-1', met: true, evidence: 'node test.mjs' }],
    validationCommands: [{ command: 'node test.mjs', passed: !breakTests }],
    roundNotes: '',
  };
}

describe('Orchestrator loop resilience', () => {
  it('keeps running the queue when one job fails, and merges the healthy job', async () => {
    const h = await createHarness(async (req, issue) => {
      if (req.role === 'intake') return INTAKE;
      if (req.role === 'spec') return SPEC;
      if (req.role === 'builder') {
        if (issue === 1) throw new Error('model timed out');
        return commitWork(req.workspaceDir, req.round);
      }
      if (req.role.startsWith('reviewer-')) return PASS;
      if (req.role === 'approver') return APPROVE;
      throw new Error(`Unexpected role ${req.role}`);
    });
    seedIssue(h.github, 1);
    seedIssue(h.github, 2);

    const touched = await h.orchestrator.runQueue();
    const byIssue = new Map(touched.map((j) => [j.issueNumber, j]));
    expect(byIssue.get(2)?.stage).toBe('merged');
    expect(byIssue.get(1)?.stage).toBe('build');
    expect(byIssue.get(1)?.errorMessage).toContain('model timed out');
  });

  it(`escalates to a human after ${MAX_STAGE_ATTEMPTS} failures, and a manual retry resets the count`, async () => {
    const h = await createHarness(async (req) => {
      if (req.role === 'intake') return INTAKE;
      if (req.role === 'spec') return SPEC;
      if (req.role === 'builder') throw new Error('CLI not signed in');
      throw new Error(`Unexpected role ${req.role}`);
    });
    seedIssue(h.github, 7);

    await expect(h.orchestrator.runIssue(7)).rejects.toThrow('CLI not signed in');
    await expect(h.orchestrator.runIssue(7)).rejects.toThrow('CLI not signed in');

    // A human retry gives fresh attempts instead of escalating on the next failure.
    const job = (await h.store.getJobByIssue(7))!;
    await h.orchestrator.requestRetry(job.id, 'tester');
    await expect(h.orchestrator.runIssue(7)).rejects.toThrow('CLI not signed in');
    expect((await h.store.getJob(job.id))!.stage).toBe('build');

    await expect(h.orchestrator.runIssue(7)).rejects.toThrow('CLI not signed in');
    const final = await h.orchestrator.runIssue(7);
    expect(final.stage).toBe('needs_human');
    expect(final.pendingCheckpoint).toBe('escalation');
  });

  it('retries a flaky reviewer once instead of failing the review round', async () => {
    let codeReviewerCalls = 0;
    const h = await createHarness(async (req) => {
      if (req.role === 'intake') return INTAKE;
      if (req.role === 'spec') return SPEC;
      if (req.role === 'builder') return commitWork(req.workspaceDir, req.round);
      if (req.role === 'reviewer-code') {
        codeReviewerCalls++;
        if (codeReviewerCalls === 1) throw new Error('socket hang up');
        return PASS;
      }
      if (req.role === 'approver') return APPROVE;
      throw new Error(`Unexpected role ${req.role}`);
    });
    seedIssue(h.github, 3);

    const job = await h.orchestrator.runIssue(3);
    expect(job.stage).toBe('merged');
    expect(codeReviewerCalls).toBe(2);
    const events = await h.store.listEvents(job.id, 200);
    expect(events.some((e) => e.type === 'reviewer_retry')).toBe(true);
  });

  it('keeps unresolved review feedback when the round in between failed the gate', async () => {
    const builderPrompts = new Map<number, string>();
    const h = await createHarness(async (req) => {
      if (req.role === 'intake') return INTAKE;
      if (req.role === 'spec') return SPEC;
      if (req.role === 'builder') {
        builderPrompts.set(req.round, req.userPrompt);
        // Round 2 breaks the tests, so round 2 never reaches review.
        return commitWork(req.workspaceDir, req.round, req.round === 2);
      }
      if (req.role === 'reviewer-code') {
        if (req.round === 1) {
          return {
            verdict: 'CHANGES',
            summary: ['Rename f1 to something meaningful (UNIQUE-REVIEW-NOTE)'],
            findings: [
              { severity: 'blocking', location: 'calc.mjs:2', issue: 'UNIQUE-REVIEW-NOTE', suggestedFix: 'rename' },
            ],
            notes: [],
          };
        }
        return PASS;
      }
      if (req.role === 'approver') return APPROVE;
      throw new Error(`Unexpected role ${req.role}`);
    });
    seedIssue(h.github, 4);

    const job = await h.orchestrator.runIssue(4);
    expect(job.stage).toBe('merged');
    expect(builderPrompts.get(3)).toContain('Gate Failure');
    expect(builderPrompts.get(3)).toContain('round-1/review-code.md — not yet re-reviewed');
    expect(builderPrompts.get(3)).toContain('UNIQUE-REVIEW-NOTE');
  });

  describe('usage limits', () => {
    const expirePause = async (store: SqlitePersistenceStore, jobId: string) => {
      await store.updateJob(jobId, { pausedUntil: new Date(Date.now() - 1000).toISOString() });
    };

    it('pauses on a usage limit, counts down in runQueue, then resumes and merges', async () => {
      let builderCalls = 0;
      const h = await createHarness(async (req) => {
        if (req.role === 'intake') return INTAKE;
        if (req.role === 'spec') return SPEC;
        if (req.role === 'builder') {
          builderCalls++;
          if (builderCalls === 1) throw new Error("Claude CLI exited with code 1: You've hit your usage limit. Try again in 2 hours 5 minutes.");
          return commitWork(req.workspaceDir, req.round);
        }
        if (req.role.startsWith('reviewer-')) return PASS;
        if (req.role === 'approver') return APPROVE;
        throw new Error(`Unexpected role ${req.role}`);
      });
      seedIssue(h.github, 5);

      const waits: RateLimitWaitInfo[] = [];
      const started = Date.now();
      const touched = await h.orchestrator.runQueue({
        onRateLimitWait: (info) => waits.push(info),
        // Simulate the limit resetting while we "sleep".
        sleep: async () => {
          for (const id of waits.at(-1)?.jobIds ?? []) await expirePause(h.store, id);
        },
      });

      expect(waits).toHaveLength(1);
      const expectedMs = (2 * 60 + 5) * 60_000 + 30_000; // reported reset + 30s safety buffer
      expect(waits[0]!.resumeAt.getTime() - started).toBeGreaterThanOrEqual(expectedMs - 5_000);
      expect(waits[0]!.resumeAt.getTime() - started).toBeLessThanOrEqual(expectedMs + 5_000);

      const job = touched.find((j) => j.issueNumber === 5)!;
      expect(job.stage).toBe('merged');
      expect(job.pausedUntil ?? null).toBeNull();
      const types = (await h.store.listEvents(job.id, 200)).map((e) => e.type);
      expect(types).toContain('rate_limited');
      expect(types).toContain('rate_limit_resumed');
      expect(types).not.toContain('stage_error');
    });

    it('does not count limits as failures, and backs off when no reset time is given', async () => {
      const h = await createHarness(async (req) => {
        if (req.role === 'intake') return INTAKE;
        if (req.role === 'spec') return SPEC;
        if (req.role === 'builder') throw new Error('OpenAI API error (429): Rate limit exceeded');
        throw new Error(`Unexpected role ${req.role}`);
      });
      seedIssue(h.github, 6);

      const backoffs: number[] = [];
      for (let i = 0; i < MAX_STAGE_ATTEMPTS + 2; i++) {
        const before = Date.now();
        const job = await h.orchestrator.runIssue(6); // resolves (paused) instead of throwing
        expect(job.stage).toBe('build');
        backoffs.push(Math.round((Date.parse(job.pausedUntil!) - before) / 60_000));
        // While paused, driving again does nothing.
        expect((await h.orchestrator.runIssue(6)).pausedUntil).toBe(job.pausedUntil);
        await expirePause(h.store, job.id);
      }
      expect(backoffs).toEqual([5, 10, 20, 40, 60]);
    });

    it('pauses instead of instantly retrying a reviewer that hit its limit', async () => {
      let codeReviewerCalls = 0;
      const h = await createHarness(async (req) => {
        if (req.role === 'intake') return INTAKE;
        if (req.role === 'spec') return SPEC;
        if (req.role === 'builder') return commitWork(req.workspaceDir, req.round);
        if (req.role === 'reviewer-code') {
          codeReviewerCalls++;
          if (codeReviewerCalls === 1) throw new Error('Codex CLI exited with code 1: usage limit reached, resets at 11:59 PM');
          return PASS;
        }
        if (req.role === 'approver') return APPROVE;
        throw new Error(`Unexpected role ${req.role}`);
      });
      seedIssue(h.github, 8);

      const paused = await h.orchestrator.runIssue(8);
      expect(paused.stage).toBe('review');
      const resume = new Date(paused.pausedUntil!); // 11:59 PM + 30s safety buffer
      expect([resume.getHours(), resume.getMinutes(), resume.getSeconds()]).toEqual([23, 59, 30]);
      expect(codeReviewerCalls).toBe(1);

      await expirePause(h.store, paused.id);
      const done = await h.orchestrator.runIssue(8);
      expect(done.stage).toBe('merged');
      expect(codeReviewerCalls).toBe(2);
    });
  });
});

