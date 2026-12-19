import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseAndValidateConfig } from '@ricstack/core';
import { GateRunner, GitManager, runGit } from '@ricstack/execution';
import { InMemoryFigmaMcpGateway } from '@ricstack/figma';
import { InMemoryGitHubGateway } from '@ricstack/github';
import { FactoryNotifier, InMemoryEmailGateway } from '@ricstack/notifications';
import { ArtifactStore, SqlitePersistenceStore } from '@ricstack/persistence';
import { MockRuntime, RuntimeRegistry } from '@ricstack/runtimes';
import { RicStackOrchestrator } from '../src/index.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-greenfield-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Phase B: Greenfield repoMode:create + Multi-Milestone Builder E2E', () => {
  it('bootstraps an isolated greenfield repo, executes M1 & M2 milestones sequentially, and merges PR on the new repo', async () => {
    const dir = makeTempDir();
    const hostRepo = path.join(dir, 'host-repo');
    fs.mkdirSync(hostRepo, { recursive: true });
    await runGit(hostRepo, ['init', '-b', 'main']);
    await runGit(hostRepo, ['config', 'user.email', 'test@ricstack.dev']);
    await runGit(hostRepo, ['config', 'user.name', 'Test']);
    fs.writeFileSync(path.join(hostRepo, 'HOST_ONLY.txt'), 'host\n');
    await runGit(hostRepo, ['add', '.']);
    await runGit(hostRepo, ['commit', '-m', 'host init']);

    const config = parseAndValidateConfig(`
version: 1
project:
  name: ricstack-host
  description: Host workspace
workflow:
  enableArchitectStage: true
  autoMergeApproved: true
  approvalCheckpoints:
    afterArchitecture: false
    onEscalation: true
    beforeDelivery: false
checks:
  gate:
    - name: ok
      command: node -e "process.exit(0)"
routing:
  defaults:
    intake: { runtime: mock, model: mock:intake }
    designInspector: { runtime: mock, model: mock:figma }
    spec: { runtime: mock, model: mock:spec }
    architect: { runtime: mock, model: mock:arch }
    builder: { runtime: mock, model: mock:builder }
    approver: { runtime: mock, model: mock:approver }
  reviewersByRisk:
    low:
      code: { runtime: mock, model: mock:code }
    medium:
      code: { runtime: mock, model: mock:code }
    high:
      code: { runtime: mock, model: mock:code }
`);

    const hostGitHub = new InMemoryGitHubGateway();
    const newRepoGitHub = new InMemoryGitHubGateway();
    let scopedRepoRequested = '';

    const builderMilestonesSeen: string[] = [];

    const mockRuntime = new MockRuntime(async (req) => {
      if (req.role === 'intake') {
        return {
          decision: 'ACCEPT',
          risk: 'low',
          surfaces: ['backend'],
          rescoped: false,
          summary: ['Create a brand-new greenfield app repo'],
          scope: 'Scaffold app and API',
          rationale: 'Clear greenfield submission',
          questions: [],
        };
      }
      if (req.role === 'spec') {
        return {
          title: 'Greenfield Habit Tracker',
          summary: ['Full-stack habit tracker'],
          context: 'Brand new repository',
          requirements: ['Scaffold project', 'Add API module'],
          acceptanceCriteria: [
            { id: 'AC1', description: 'App scaffold exists', verification: 'package.json present' },
            { id: 'AC2', description: 'API module exists', verification: 'src/api.ts present' },
          ],
          outOfScope: [],
          assumptions: [],
        };
      }
      if (req.role === 'architect') {
        return {
          summary: ['Two-milestone greenfield build'],
          stackDecisions: ['TypeScript'],
          directoryLayout: ['src/api.ts'],
          modules: [{ name: 'api', responsibility: 'Habits API', paths: ['src/api.ts'] }],
          dataModel: ['Habit'],
          apiEndpoints: ['GET /habits'],
          verificationPlan: ['Gate passes'],
          risks: [],
          milestones: [
            {
              id: 'M1',
              title: 'Scaffold & Package Setup',
              goal: 'Initialize package.json and app entry',
              deliverables: ['package.json'],
              verification: 'package.json committed',
            },
            {
              id: 'M2',
              title: 'Core Habits API',
              goal: 'Implement habits handler',
              deliverables: ['src/api.ts'],
              verification: 'src/api.ts committed',
            },
          ],
        };
      }
      if (req.role === 'builder') {
        // Confirm worktree is isolated from hostRepo!
        expect(fs.existsSync(path.join(req.workspaceDir, 'HOST_ONLY.txt'))).toBe(false);

        if (req.userPrompt.includes('Active Milestone (1/2)')) {
          builderMilestonesSeen.push('M1');
          fs.writeFileSync(
            path.join(req.workspaceDir, 'package.json'),
            JSON.stringify({ name: 'habit-tracker', version: '0.1.0' }, null, 2),
          );
          await runGit(req.workspaceDir, ['add', '.']);
          await runGit(req.workspaceDir, ['commit', '-m', 'feat(M1): scaffold package.json']);
          return {
            status: 'READY',
            summary: ['Scaffolded package.json'],
            changes: ['package.json'],
            acceptanceCriteria: [{ id: 'AC1', met: true, evidence: 'package.json created' }],
            validationCommands: [{ command: 'node -e "process.exit(0)"', passed: true }],
            roundNotes: 'M1 done',
          };
        }

        builderMilestonesSeen.push('M2');
        fs.mkdirSync(path.join(req.workspaceDir, 'src'), { recursive: true });
        fs.writeFileSync(
          path.join(req.workspaceDir, 'src/api.ts'),
          'export const listHabits = () => [];\n',
        );
        await runGit(req.workspaceDir, ['add', '.']);
        await runGit(req.workspaceDir, ['commit', '-m', 'feat(M2): add habits api']);
        return {
          status: 'READY',
          summary: ['Added habits API module'],
          changes: ['src/api.ts'],
          acceptanceCriteria: [{ id: 'AC2', met: true, evidence: 'src/api.ts created' }],
          validationCommands: [{ command: 'node -e "process.exit(0)"', passed: true }],
          roundNotes: 'M2 done',
        };
      }
      if (req.role.startsWith('reviewer-')) {
        return { verdict: 'PASS', summary: ['Looks great'], findings: [], notes: [] };
      }
      return {
        decision: 'APPROVE',
        summary: ['Approved greenfield app'],
        rationale: 'Both milestones verified',
        acceptanceCriteriaChecks: [
          { id: 'AC1', met: true, evidence: 'ok' },
          { id: 'AC2', met: true, evidence: 'ok' },
        ],
      };
    });

    const store = new SqlitePersistenceStore(path.join(dir, 'ricstack.db'));
    await store.initialize();
    const artifacts = new ArtifactStore(path.join(dir, 'jobs'));
    const git = new GitManager(hostRepo, { offlineLocalRefs: true });
    await git.fetchBranch('origin', 'main');

    const orch = new RicStackOrchestrator({
      repoRoot: hostRepo,
      config,
      store,
      artifacts,
      runtimes: new RuntimeRegistry().register(mockRuntime),
      github: hostGitHub,
      createGitHubGatewayForRepo: (owner, repo) => {
        scopedRepoRequested = `${owner}/${repo}`;
        return newRepoGitHub;
      },
      git,
      gate: new GateRunner(git),
      figma: new InMemoryFigmaMcpGateway(),
      notifier: new FactoryNotifier({ config, store, emailGateway: new InMemoryEmailGateway() }),
    });

    try {
      const done = await orch.submitAndRunIdea({
        title: 'Habit Tracker App',
        idea: 'Build a clean habit tracker from scratch.',
        repoMode: 'create',
        targetRepoOwner: 'codegoat23',
        targetRepoName: 'habit-tracker',
      });

      expect(done.stage).toBe('merged');
      expect(done.targetRepo).toBe('codegoat23/habit-tracker');
      expect(scopedRepoRequested).toBe('codegoat23/habit-tracker');
      expect(builderMilestonesSeen).toEqual(['M1', 'M2']);

      // PR was created and merged on the NEW repo gateway, NOT the host repo!
      expect(hostGitHub.pullRequests.size).toBe(0);
      expect(newRepoGitHub.pullRequests.size).toBe(1);
      const mergedPr = Array.from(newRepoGitHub.pullRequests.values())[0]!;
      expect(mergedPr.state).toBe('merged');

      // Both milestone artifacts exist
      const artifactFiles = artifacts.listArtifacts(done.id);
      expect(artifactFiles).toContain('round-1/milestone-M1.json');
      expect(artifactFiles).toContain('round-1/milestone-M2.json');
    } finally {
      await store.close();
    }
  });
});
