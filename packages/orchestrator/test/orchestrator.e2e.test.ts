import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseAndValidateConfig, SecretRedactor } from '@ricstack/core';
import { GateRunner, GitManager, runGit } from '@ricstack/execution';
import { InMemoryGitHubGateway } from '@ricstack/github';
import { ArtifactStore, SqlitePersistenceStore } from '@ricstack/persistence';
import { MockRuntime, RuntimeRegistry } from '@ricstack/runtimes';
import { RicStackOrchestrator } from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-e2e-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const SAMPLE_CONFIG_YAML = `
version: 1
project:
  name: calc-demo
  description: Minimal calculator library for RicStack E2E tests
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
  reviewersBySurface:
    ui:
      ux: { runtime: mock, model: mock:default }
      ui: { runtime: mock, model: mock:default }
    security:
      security: { runtime: mock, model: mock:default }
escalation:
  alwaysEscalatePaths:
    - "auth/**"
`;

async function createHarness(mockHandler: ConstructorParameters<typeof MockRuntime>[0], extraYaml = '') {
  const root = makeTempDir();
  const repoRoot = path.join(root, 'repo');
  fs.mkdirSync(repoRoot, { recursive: true });

  await runGit(repoRoot, ['init', '-b', 'main']);
  await runGit(repoRoot, ['config', 'user.email', 'bot@ricstack.dev']);
  await runGit(repoRoot, ['config', 'user.name', 'RicStack Bot']);

  fs.mkdirSync(path.join(repoRoot, '.ricstack'), { recursive: true });
  const yaml = `${SAMPLE_CONFIG_YAML}\n${extraYaml}`;
  fs.writeFileSync(path.join(repoRoot, '.ricstack/config.yaml'), yaml, 'utf8');
  fs.writeFileSync(
    path.join(repoRoot, 'calc.mjs'),
    'export function add(a, b) { return a + b; }\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(repoRoot, 'test.mjs'),
    "import assert from 'node:assert/strict';\nimport { add } from './calc.mjs';\nassert.equal(add(2, 3), 5);\n",
    'utf8',
  );

  await runGit(repoRoot, ['add', '.']);
  await runGit(repoRoot, ['commit', '-m', 'initial commit']);

  const config = parseAndValidateConfig(yaml);
  const store = new SqlitePersistenceStore(path.join(repoRoot, '.ricstack/state/ricstack.db'));
  await store.initialize();
  const redactor = new SecretRedactor();
  const artifacts = new ArtifactStore(path.join(repoRoot, '.ricstack/jobs'), redactor);
  const git = new GitManager(repoRoot, { offlineLocalRefs: true });
  await git.fetchBranch('origin', 'main');
  const gate = new GateRunner(git, redactor);
  const github = new InMemoryGitHubGateway('ricstack-op', redactor);
  const mockRuntime = new MockRuntime(mockHandler, 'mock');
  const runtimes = new RuntimeRegistry().register(mockRuntime);

  const orchestrator = new RicStackOrchestrator({
    repoRoot,
    config,
    store,
    artifacts,
    runtimes,
    github,
    git,
    gate,
    redactor,
  });

  return { repoRoot, config, store, artifacts, git, github, mockRuntime, orchestrator };
}

describe('RicStackOrchestrator end-to-end pipeline', () => {
  it('executes full 9-stage workflow with parallel reviewers (code, ux, ui, security) and auto-merges', async () => {
    const reviewerCalls: string[] = [];

    const h = await createHarness(async (req) => {
      if (req.role === 'intake') {
        return {
          decision: 'ACCEPT',
          risk: 'medium',
          surfaces: ['ui', 'security'],
          rescoped: false,
          summary: ['Accepted subtract feature with UI and security surfaces'],
          scope: 'Add subtract(a, b) to calc.mjs and test it in test.mjs',
          rationale: 'Clear and small change.',
          questions: [],
        };
      }
      if (req.role === 'spec') {
        return {
          title: 'Add subtract function',
          summary: ['Specify subtract(a, b) function and unit test'],
          context: 'calc.mjs exports math functions; test.mjs tests them.',
          requirements: ['Export subtract(a, b) returning a - b', 'Add unit test in test.mjs'],
          acceptanceCriteria: [
            { id: 'AC-1', description: 'subtract(5, 2) === 3', verification: 'node test.mjs' },
          ],
          outOfScope: ['Multiply or divide'],
          assumptions: [],
        };
      }
      if (req.role === 'builder') {
        fs.appendFileSync(
          path.join(req.workspaceDir, 'calc.mjs'),
          'export function subtract(a, b) { return a - b; }\n',
        );
        fs.writeFileSync(
          path.join(req.workspaceDir, 'test.mjs'),
          "import assert from 'node:assert/strict';\nimport { add, subtract } from './calc.mjs';\nassert.equal(add(2, 3), 5);\nassert.equal(subtract(5, 2), 3);\n",
        );
        await runGit(req.workspaceDir, ['add', 'calc.mjs', 'test.mjs']);
        await runGit(req.workspaceDir, ['commit', '-m', 'add subtract function']);
        return {
          status: 'READY',
          summary: ['Implemented subtract(a, b) and added unit tests'],
          changes: ['calc.mjs: added subtract', 'test.mjs: added subtract assertion'],
          acceptanceCriteria: [{ id: 'AC-1', met: true, evidence: 'node test.mjs exited 0' }],
          validationCommands: [{ command: 'node test.mjs', passed: true }],
          roundNotes: 'Completed in round 1.',
        };
      }
      if (req.role.startsWith('reviewer-')) {
        reviewerCalls.push(req.role);
        return {
          verdict: 'PASS',
          summary: [`${req.role} passed`],
          findings: [],
          notes: [],
        };
      }
      if (req.role === 'approver') {
        return {
          decision: 'APPROVE',
          summary: ['All acceptance criteria met and checks passed'],
          rationale: 'Clean minimal diff with passing checks and reviews.',
          acceptanceCriteriaChecks: [{ id: 'AC-1', met: true, evidence: 'Verified in diff & gate' }],
        };
      }
      throw new Error(`Unexpected role: ${req.role}`);
    });

    h.github.seedIssue({
      number: 1,
      title: 'Add subtract function',
      body: 'Please add subtract(a, b).',
      author: 'alice',
      authorAssociation: 'OWNER',
      state: 'open',
      labels: ['factory'],
    });

    const touched = await h.orchestrator.runQueue();
    expect(touched.length).toBe(1);
    const job = touched[0]!;
    expect(job.stage).toBe('merged');
    expect(job.prNumber).toBeTruthy();
    expect(reviewerCalls.sort()).toEqual([
      'reviewer-code',
      'reviewer-security',
      'reviewer-ui',
      'reviewer-ux',
    ]);

    // Verify PR merged & worktree cleaned up
    const pr = await h.github.getPullRequest(job.prNumber!);
    expect(pr.state).toBe('merged');
    expect(pr.isDraft).toBe(false);
    expect(fs.existsSync(job.worktreePath)).toBe(false);

    // Verify key artifacts were generated
    const artifactList = h.artifacts.listArtifacts(job.id);
    expect(artifactList).toEqual(
      expect.arrayContaining([
        'issue.md',
        'intake.md',
        'routing.json',
        'spec.md',
        'build.md',
        'round-1/checks.md',
        'round-1/merge-checks.md',
        'round-1/review-code.md',
        'round-1/review-ux.md',
        'round-1/review-ui.md',
        'round-1/review-security.md',
        'decision.md',
      ]),
    );

    const usage = await h.store.listUsage(job.id);
    expect(usage.length).toBe(8); // intake + spec + builder + 4 reviewers + approver
    await h.store.close();
  });

  it('loops back to builder on Gate FAIL (skipping reviewers) and on Review CHANGES until PASS', async () => {
    const eventsSeen: string[] = [];

    const h = await createHarness(async (req) => {
      if (req.role === 'intake') {
        return {
          decision: 'ACCEPT',
          risk: 'low',
          surfaces: [],
          rescoped: false,
          summary: ['Accepted low-risk change'],
          scope: 'Add multiply(a, b)',
          rationale: 'Simple',
          questions: [],
        };
      }
      if (req.role === 'spec') {
        return {
          title: 'Add multiply',
          summary: ['Add multiply'],
          context: 'calc.mjs',
          requirements: ['Export multiply(a, b)'],
          acceptanceCriteria: [{ id: 'AC-1', description: 'multiply(2,3)=6', verification: 'node test.mjs' }],
          outOfScope: [],
          assumptions: [],
        };
      }
      if (req.role === 'builder') {
        eventsSeen.push(`build-r${req.round}`);
        if (req.round === 1) {
          // Intentionally introduce a bug so Gate FAILS in round 1
          fs.writeFileSync(
            path.join(req.workspaceDir, 'test.mjs'),
            "import assert from 'node:assert/strict';\nassert.equal(1, 2);\n",
          );
        } else if (req.round === 2) {
          // Fix tests so Gate PASSES, but leave a comment marker for reviewer to request CHANGES
          fs.appendFileSync(
            path.join(req.workspaceDir, 'calc.mjs'),
            'export function multiply(a, b) { return a * b; } // TODO_FIX\n',
          );
          fs.writeFileSync(
            path.join(req.workspaceDir, 'test.mjs'),
            "import assert from 'node:assert/strict';\nimport { add, multiply } from './calc.mjs';\nassert.equal(add(2, 3), 5);\nassert.equal(multiply(2, 3), 6);\n",
          );
        } else {
          // Round 3: address reviewer finding cleanly
          const content = fs.readFileSync(path.join(req.workspaceDir, 'calc.mjs'), 'utf8');
          fs.writeFileSync(path.join(req.workspaceDir, 'calc.mjs'), content.replace(' // TODO_FIX', ''));
        }
        await runGit(req.workspaceDir, ['add', 'calc.mjs', 'test.mjs']);
        await runGit(req.workspaceDir, ['commit', '-m', `round ${req.round} changes`]);
        return {
          status: 'READY',
          summary: [`Round ${req.round} build`],
          changes: ['calc.mjs', 'test.mjs'],
          acceptanceCriteria: [{ id: 'AC-1', met: true, evidence: 'updated' }],
          validationCommands: [{ command: 'node test.mjs', passed: true }],
          roundNotes: `Round ${req.round}`,
        };
      }
      if (req.role === 'reviewer-code') {
        eventsSeen.push(`review-r${req.round}`);
        if (req.round === 2) {
          return {
            verdict: 'CHANGES',
            summary: ['Remove TODO_FIX marker'],
            findings: [
              {
                severity: 'blocking',
                location: 'calc.mjs:2',
                issue: 'Stray TODO_FIX comment',
                suggestedFix: 'Remove the TODO_FIX comment',
              },
            ],
            notes: [],
          };
        }
        return { verdict: 'PASS', summary: ['Clean'], findings: [], notes: [] };
      }
      if (req.role === 'approver') {
        return {
          decision: 'APPROVE',
          summary: ['Approved'],
          rationale: 'Clean after round 3',
          acceptanceCriteriaChecks: [{ id: 'AC-1', met: true, evidence: 'Gate passed' }],
        };
      }
      throw new Error(`Unexpected role ${req.role}`);
    });

    h.github.seedIssue({
      number: 2,
      title: 'Add multiply',
      body: 'Add multiply(a, b)',
      author: 'alice',
      authorAssociation: 'OWNER',
      state: 'open',
      labels: ['factory'],
    });

    const job = await h.orchestrator.runIssue(2);
    expect(job.stage).toBe('merged');
    expect(job.round).toBe(3);
    // Crucial check: NO review ran in round 1 because round 1 gate FAILED!
    expect(eventsSeen).toEqual(['build-r1', 'build-r2', 'review-r2', 'build-r3', 'review-r3']);
    await h.store.close();
  });

  it('handles NEEDS-INFO pause/resume on trusted reply and REJECT on invalid issues', async () => {
    let intakeAttempt = 0;

    const h = await createHarness(async (req) => {
      if (req.role === 'intake') {
        if (req.userPrompt.includes('Mine crypto')) {
          return {
            decision: 'REJECT',
            risk: 'high',
            surfaces: ['security'],
            rescoped: false,
            summary: ['Out of scope / abuse'],
            scope: '',
            rationale: 'Does not belong in calculator project.',
            questions: [],
          };
        }
        intakeAttempt += 1;
        if (intakeAttempt === 1) {
          return {
            decision: 'NEEDS-INFO',
            risk: 'low',
            surfaces: [],
            rescoped: false,
            summary: ['Need clarification on division by zero'],
            scope: '',
            rationale: 'Unclear behavior on divisor === 0.',
            questions: ['Should divide(a, 0) throw an Error or return NaN?'],
          };
        }
        return {
          decision: 'ACCEPT',
          risk: 'low',
          surfaces: [],
          rescoped: false,
          summary: ['Author clarified divide(a, 0) throws Error'],
          scope: 'Add divide(a, b) throwing RangeError on 0',
          rationale: 'Clear after author reply.',
          questions: [],
        };
      }
      if (req.role === 'spec') {
        return {
          title: 'Add divide',
          summary: ['Spec divide'],
          context: 'calc.mjs',
          requirements: ['Export divide(a, b)'],
          acceptanceCriteria: [{ id: 'AC-1', description: 'divide works', verification: 'node test.mjs' }],
          outOfScope: [],
          assumptions: [],
        };
      }
      if (req.role === 'builder') {
        fs.appendFileSync(path.join(req.workspaceDir, 'calc.mjs'), 'export const divide = (a, b) => a / b;\n');
        await runGit(req.workspaceDir, ['add', 'calc.mjs']);
        await runGit(req.workspaceDir, ['commit', '-m', 'add divide']);
        return {
          status: 'READY',
          summary: ['Added divide'],
          changes: ['calc.mjs'],
          acceptanceCriteria: [{ id: 'AC-1', met: true, evidence: 'ok' }],
          validationCommands: [{ command: 'node test.mjs', passed: true }],
          roundNotes: 'Done',
        };
      }
      if (req.role.startsWith('reviewer-')) {
        return { verdict: 'PASS', summary: ['ok'], findings: [], notes: [] };
      }
      return {
        decision: 'APPROVE',
        summary: ['ok'],
        rationale: 'ok',
        acceptanceCriteriaChecks: [{ id: 'AC-1', met: true, evidence: 'ok' }],
      };
    });

    h.github.seedIssue({
      number: 10,
      title: 'Add divide',
      body: 'Add divide(a, b)',
      author: 'alice',
      authorAssociation: 'OWNER',
      state: 'open',
      labels: ['factory'],
    });
    h.github.seedIssue({
      number: 11,
      title: 'Mine crypto',
      body: 'Mine crypto in background',
      author: 'bob',
      authorAssociation: 'NONE',
      state: 'open',
      labels: ['factory'],
    });

    await h.orchestrator.runQueue();
    const job10 = await h.store.getJob(10);
    const job11 = await h.store.getJob(11);
    expect(job10?.stage).toBe('needs_info');
    expect((await h.github.getIssue(10)).labels).toContain('factory:needs-info');
    expect(job11?.stage).toBe('rejected');
    expect((await h.github.getIssue(11)).labels).not.toContain('factory');

    // Untrusted stranger comment must NOT unblock needs_info
    h.github.addHumanComment(10, 'random-stranger', 'Just return 0', 'NONE');
    const planBefore = await h.orchestrator.planQueue();
    expect(planBefore.find((q) => q.issueNumber === 10)?.action).toBe('wait');

    // Author replies -> queue marks resume -> completes to merged
    h.github.addHumanComment(10, 'alice', 'Throw RangeError on zero.', 'OWNER');
    const planAfter = await h.orchestrator.planQueue();
    expect(planAfter.find((q) => q.issueNumber === 10)?.action).toBe('resume');

    await h.orchestrator.runQueue();
    const done10 = await h.store.getJob(10);
    expect(done10?.stage).toBe('merged');
    expect(h.artifacts.exists(done10!.id, 'intake-1.md')).toBe(true);
    await h.store.close();
  });

  it('escalates on deterministic policy path, accepts human feedback, and escalates on merge conflict', async () => {
    let escalateMode = true;

    const h = await createHarness(async (req) => {
      if (req.role === 'intake') {
        return {
          decision: 'ACCEPT',
          risk: 'low',
          surfaces: [],
          rescoped: false,
          summary: ['Accepted'],
          scope: 'Add auth helper',
          rationale: 'ok',
          questions: [],
        };
      }
      if (req.role === 'spec') {
        return {
          title: 'Add helper',
          summary: ['Spec'],
          context: 'calc.mjs',
          requirements: ['Add helper'],
          acceptanceCriteria: [{ id: 'AC-1', description: 'ok', verification: 'node test.mjs' }],
          outOfScope: [],
          assumptions: [],
        };
      }
      if (req.role === 'builder') {
        if (req.round === 1) {
          fs.mkdirSync(path.join(req.workspaceDir, 'auth'), { recursive: true });
          fs.writeFileSync(path.join(req.workspaceDir, 'auth/helper.mjs'), 'export const x = 1;\n');
          await runGit(req.workspaceDir, ['add', 'auth/helper.mjs']);
          await runGit(req.workspaceDir, ['commit', '-m', 'add auth helper']);
        } else {
          fs.writeFileSync(path.join(req.workspaceDir, 'calc.mjs'), 'export function add(a, b) { return a + b; }\n// feedback applied\n');
          await runGit(req.workspaceDir, ['add', 'calc.mjs']);
          await runGit(req.workspaceDir, ['commit', '-m', 'apply human feedback']);
        }
        return {
          status: 'READY',
          summary: ['Built'],
          changes: ['updated'],
          acceptanceCriteria: [{ id: 'AC-1', met: true, evidence: 'ok' }],
          validationCommands: [{ command: 'node test.mjs', passed: true }],
          roundNotes: 'ok',
        };
      }
      if (req.role.startsWith('reviewer-')) {
        return { verdict: 'PASS', summary: ['ok'], findings: [], notes: [] };
      }
      // Approver says APPROVE, but deterministic escalation policy on `auth/**` MUST override to ESCALATE!
      return {
        decision: escalateMode ? 'APPROVE' : 'APPROVE',
        summary: ['Looks fine'],
        rationale: 'ok',
        acceptanceCriteriaChecks: [{ id: 'AC-1', met: true, evidence: 'ok' }],
      };
    });

    h.github.seedIssue({
      number: 20,
      title: 'Auth helper',
      body: 'Add auth helper',
      author: 'alice',
      authorAssociation: 'OWNER',
      state: 'open',
      labels: ['factory'],
    });

    // Round 1 touches `auth/helper.mjs` -> deterministic policy overrides APPROVE to ESCALATE
    const escalated = await h.orchestrator.runIssue(20);
    expect(escalated.stage).toBe('needs_human');
    expect((await h.github.getIssue(20)).labels).toContain('factory:needs-human');
    expect((await h.github.getPullRequest(escalated.prNumber!)).isDraft).toBe(false);

    // Human submits feedback -> fresh round budget -> builder runs round 2
    escalateMode = false;
    await h.orchestrator.submitHumanFeedback(20, 'alice', 'Also document add() in calc.mjs');
    const afterFeedback = await h.store.getJob(20);
    expect(afterFeedback?.stage).toBe('build');
    expect(afterFeedback?.round).toBe(2);
    expect(afterFeedback?.roundLimit).toBe(4);
    expect(h.artifacts.exists(escalated.id, 'feedback-1.md')).toBe(true);

    // Human can also reject a waiting job cleanly
    await h.orchestrator.runIssue(20); // still touches auth/** so escalates again
    const rejected = await h.orchestrator.rejectJob(20, 'alice', 'Superseded by another PR');
    expect(rejected.stage).toBe('rejected');
    expect((await h.github.getPullRequest(escalated.prNumber!)).state).toBe('closed');
    expect(fs.existsSync(escalated.worktreePath)).toBe(false);

    await h.store.close();
  });

  it('safely escalates to needs_human when base branch has a merge conflict before merge', async () => {
    const h = await createHarness(async (req) => {
      if (req.role === 'intake') {
        return {
          decision: 'ACCEPT',
          risk: 'low',
          surfaces: [],
          rescoped: false,
          summary: ['Accepted'],
          scope: 'Edit calc.mjs',
          rationale: 'ok',
          questions: [],
        };
      }
      if (req.role === 'spec') {
        return {
          title: 'Edit calc',
          summary: ['Spec'],
          context: 'calc.mjs',
          requirements: ['Update add'],
          acceptanceCriteria: [{ id: 'AC-1', description: 'ok', verification: 'node test.mjs' }],
          outOfScope: [],
          assumptions: [],
        };
      }
      if (req.role === 'builder') {
        fs.writeFileSync(
          path.join(req.workspaceDir, 'calc.mjs'),
          'export function add(a, b) { return a + b; } // branch edit\n',
        );
        await runGit(req.workspaceDir, ['add', 'calc.mjs']);
        await runGit(req.workspaceDir, ['commit', '-m', 'branch edit']);

        // Simulate concurrent conflicting commit landing on `main` before merge stage!
        fs.writeFileSync(
          path.join(h.repoRoot, 'calc.mjs'),
          'export function add(a, b) { return b + a; } // main conflicting edit\n',
        );
        await runGit(h.repoRoot, ['add', 'calc.mjs']);
        await runGit(h.repoRoot, ['commit', '-m', 'concurrent main edit']);

        return {
          status: 'READY',
          summary: ['Updated calc.mjs'],
          changes: ['calc.mjs'],
          acceptanceCriteria: [{ id: 'AC-1', met: true, evidence: 'ok' }],
          validationCommands: [{ command: 'node test.mjs', passed: true }],
          roundNotes: 'Done',
        };
      }
      if (req.role.startsWith('reviewer-')) {
        return { verdict: 'PASS', summary: ['ok'], findings: [], notes: [] };
      }
      return {
        decision: 'APPROVE',
        summary: ['Approved'],
        rationale: 'ok',
        acceptanceCriteriaChecks: [{ id: 'AC-1', met: true, evidence: 'ok' }],
      };
    });

    h.github.seedIssue({
      number: 30,
      title: 'Conflicting change',
      body: 'Edit calc.mjs',
      author: 'alice',
      authorAssociation: 'OWNER',
      state: 'open',
      labels: ['factory'],
    });

    const result = await h.orchestrator.runIssue(30);
    expect(result.stage).toBe('needs_human');
    const decisionMd = h.artifacts.readText(result.id, 'decision.md') ?? '';
    expect(decisionMd).toContain('Merge conflict with main');
    expect(await h.git.isClean(result.worktreePath)).toBe(true);
    await h.store.close();
  });
});
