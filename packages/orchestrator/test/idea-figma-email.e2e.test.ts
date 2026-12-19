import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseAndValidateConfig, SecretRedactor } from '@ricstack/core';
import { GateRunner, GitManager, runGit } from '@ricstack/execution';
import { InMemoryFigmaMcpGateway } from '@ricstack/figma';
import { InMemoryGitHubGateway } from '@ricstack/github';
import {
  ApprovalTokenService,
  FactoryNotifier,
  InMemoryEmailGateway,
} from '@ricstack/notifications';
import { ArtifactStore, SqlitePersistenceStore } from '@ricstack/persistence';
import { MockRuntime, RuntimeRegistry } from '@ricstack/runtimes';
import { RicStackOrchestrator } from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-idea-e2e-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const OPTION_A_CONFIG_YAML = `
version: 1
project:
  name: expense-workspace
  description: Workspace for greenfield and existing apps
git:
  baseBranch: main
  branchPrefix: ricstack/
  mergeMethod: squash
workflow:
  concurrency: 2
  maxRounds: 3
  autoMergeApproved: true
  enableArchitectStage: true
  approvalCheckpoints:
    afterArchitecture: true
    onEscalation: true
    beforeDelivery: true
figma:
  enabled: true
  transport: http
  mcpUrl: http://127.0.0.1:3845/mcp
notifications:
  publicBaseUrl: https://factory.ricstack.dev
  approvalTokenTtlHours: 72
  email:
    provider: mailmoose
    from: RicStack <factory@ricstack.dev>
checks:
  gate:
    - name: test
      command: node test.mjs
routing:
  defaults:
    intake:          { runtime: mock, model: mock:default }
    designInspector: { runtime: mock, model: mock:default }
    spec:            { runtime: mock, model: mock:default }
    architect:       { runtime: mock, model: mock:default }
    builder:         { runtime: mock, model: mock:default }
    approver:        { runtime: mock, model: mock:default }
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
`;

function extractApprovalToken(html: string): string {
  const match = /https:\/\/factory\.ricstack\.dev\/approvals\/([A-Za-z0-9_-]+)/.exec(html);
  if (!match) {
    throw new Error(`No approval link found in email HTML:\n${html}`);
  }
  return decodeURIComponent(match[1]!);
}

describe('Idea + Figma MCP + MailMoose Option A Approval E2E Pipeline', () => {
  it('runs end-to-end from App Idea + Figma URL through plan approval, build/gate/review, delivery approval, and merge', async () => {
    const root = makeTempDir();
    const repoRoot = path.join(root, 'repo');
    fs.mkdirSync(repoRoot, { recursive: true });

    await runGit(repoRoot, ['init', '-b', 'main']);
    await runGit(repoRoot, ['config', 'user.email', 'bot@ricstack.dev']);
    await runGit(repoRoot, ['config', 'user.name', 'RicStack Bot']);
    fs.mkdirSync(path.join(repoRoot, '.ricstack'), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, '.ricstack/config.yaml'), OPTION_A_CONFIG_YAML, 'utf8');
    fs.writeFileSync(path.join(repoRoot, 'test.mjs'), 'process.exit(0);\n', 'utf8');
    await runGit(repoRoot, ['add', '.']);
    await runGit(repoRoot, ['commit', '-m', 'init']);

    const config = parseAndValidateConfig(OPTION_A_CONFIG_YAML);
    const store = new SqlitePersistenceStore(path.join(repoRoot, '.ricstack/state/ricstack.db'));
    await store.initialize();
    const redactor = new SecretRedactor();
    const artifacts = new ArtifactStore(path.join(repoRoot, '.ricstack/jobs'), redactor);
    const git = new GitManager(repoRoot, { offlineLocalRefs: true });
    await git.fetchBranch('origin', 'main');
    const gate = new GateRunner(git, redactor);
    const github = new InMemoryGitHubGateway('ricstack-op', redactor);
    const figma = new InMemoryFigmaMcpGateway();
    figma.seedDesign('ExpKey8899', {
      designContext: 'Expense Tracker Dashboard with Sidebar, Total Spend KPI Card, and Add Expense modal.',
      variableDefs: JSON.stringify({ 'color/brand': '#10B981', 'radius/md': '10px' }),
    });

    const email = new InMemoryEmailGateway();
    const tokenService = new ApprovalTokenService(store, 'e2e-signing-secret');
    const notifier = new FactoryNotifier({ config, store, emailGateway: email, tokenService, redactor });

    const seenDesignBriefInRoles: string[] = [];

    const runtime = new MockRuntime(async (req) => {
      if (req.userPrompt.includes('Expense Tracker Dashboard') || req.userPrompt.includes('Figma Design Brief')) {
        seenDesignBriefInRoles.push(req.role);
      }

      if (req.role === 'intake') {
        return {
          decision: 'ACCEPT',
          risk: 'low',
          surfaces: [], // design_inspect should auto-append `ui`!
          rescoped: false,
          summary: ['Accepted Expense Tracker app idea'],
          scope: 'Build expense summary module and UI template matching Figma.',
          rationale: 'Clear scope with Figma design provided.',
          questions: [],
        };
      }
      if (req.role === 'design-inspector') {
        return {
          summary: ['Extracted Expense Tracker Dashboard screens and brand tokens'],
          figmaUrl: 'https://www.figma.com/design/ExpKey8899/Expense-App?node-id=1-2',
          screens: [
            {
              name: 'Dashboard',
              purpose: 'Show total spend KPI and recent expenses',
              keyElements: ['Sidebar', 'Total Spend KPI Card', 'Add Expense Modal'],
            },
          ],
          designTokens: {
            colors: ['#10B981'],
            typography: ['Inter 16px'],
            spacing: ['16px grid'],
            radii: ['10px'],
          },
          components: ['KpiCard', 'ExpenseTable', 'AddExpenseModal'],
          layoutGuidelines: ['Two-column desktop layout with collapsible sidebar'],
          interactions: ['Click Add Expense to open modal'],
          openQuestions: [],
        };
      }
      if (req.role === 'spec') {
        return {
          title: 'Expense Tracker App',
          summary: ['Build expense tracker matching Figma design'],
          context: 'Fresh app scaffold',
          requirements: ['Compute total expenses', 'Render KPI card with #10B981 brand accent'],
          acceptanceCriteria: [
            { id: 'AC-1', description: 'sumExpenses returns exact total', verification: 'node test.mjs' },
          ],
          outOfScope: ['Bank sync'],
          assumptions: ['In-memory store for MVP'],
        };
      }
      if (req.role === 'architect') {
        return {
          summary: ['Modular expense service + UI component layer'],
          stackDecisions: ['TypeScript + Node ESM'],
          directoryLayout: ['src/expenses.mjs', 'test.mjs'],
          modules: [
            {
              name: 'expenses',
              responsibility: 'Calculate spend totals and format KPI display',
              paths: ['src/expenses.mjs'],
            },
          ],
          dataModel: ['Expense { id, label, amountCents }'],
          apiEndpoints: ['GET /api/expenses'],
          verificationPlan: ['node test.mjs'],
          risks: ['Floating point rounding -> use integer cents'],
        };
      }
      if (req.role === 'builder') {
        fs.mkdirSync(path.join(req.workspaceDir, 'src'), { recursive: true });
        fs.writeFileSync(
          path.join(req.workspaceDir, 'src/expenses.mjs'),
          'export const BRAND_COLOR = "#10B981";\nexport const sumExpenses = (list) => list.reduce((a, x) => a + x.amountCents, 0);\n',
        );
        fs.writeFileSync(
          path.join(req.workspaceDir, 'test.mjs'),
          "import assert from 'node:assert/strict';\nimport { sumExpenses } from './src/expenses.mjs';\nassert.equal(sumExpenses([{ amountCents: 1200 }, { amountCents: 350 }]), 1550);\n",
        );
        await runGit(req.workspaceDir, ['add', 'src/expenses.mjs', 'test.mjs']);
        await runGit(req.workspaceDir, ['commit', '-m', 'implement expense tracker']);
        return {
          status: 'READY',
          summary: ['Implemented expense totals module and tests'],
          changes: ['src/expenses.mjs', 'test.mjs'],
          acceptanceCriteria: [{ id: 'AC-1', met: true, evidence: 'node test.mjs passed' }],
          validationCommands: [{ command: 'node test.mjs', passed: true }],
          roundNotes: 'Built per architecture.md and design-brief.md.',
        };
      }
      if (req.role.startsWith('reviewer-')) {
        return { verdict: 'PASS', summary: [`${req.role} verified against design brief`], findings: [], notes: [] };
      }
      if (req.role === 'approver') {
        return {
          decision: 'APPROVE',
          summary: ['Ready for final human delivery approval'],
          rationale: 'All tests and code/UX/UI reviews passed.',
          acceptanceCriteriaChecks: [{ id: 'AC-1', met: true, evidence: 'Verified in gate' }],
        };
      }
      throw new Error(`Unexpected role: ${req.role}`);
    }, 'mock');

    const orch = new RicStackOrchestrator({
      repoRoot,
      config,
      store,
      artifacts,
      runtimes: new RuntimeRegistry().register(runtime),
      github,
      git,
      gate,
      figma,
      notifier,
      redactor,
    });

    // Step 1: User submits Idea + Figma URL + Email + Create New Repo
    const pausedAtPlan = await orch.submitAndRunIdea({
      title: 'Expense Tracker App',
      idea: 'Build a personal expense tracker dashboard matching our Figma design.',
      figmaUrl: 'https://www.figma.com/design/ExpKey8899/Expense-App?node-id=1-2',
      requesterEmail: 'founder@acme.dev',
      repoMode: 'create',
      targetRepoName: 'expense-tracker',
    });

    // Verify Option A checkpoint #1: paused after spec + architecture awaiting plan approval!
    expect(pausedAtPlan.stage).toBe('awaiting_approval');
    expect(pausedAtPlan.pendingCheckpoint).toBe('plan');
    expect(pausedAtPlan.targetRepo).toBe('ricstack-op/expense-tracker');
    expect(await github.repositoryExists('ricstack-op', 'expense-tracker')).toBe(true);
    expect(figma.inspectedUrls.length).toBe(1);
    expect(artifacts.exists(pausedAtPlan.id, 'design-brief.md')).toBe(true);
    expect(artifacts.exists(pausedAtPlan.id, 'architecture.md')).toBe(true);

    // Emails sent so far: 1) job_started, 2) plan approval request
    expect(email.sentMessages.length).toBe(2);
    expect(email.sentMessages[1]!.subject).toContain('Action Required (plan)');
    const planToken = extractApprovalToken(email.sentMessages[1]!.html);

    // Step 2: Human clicks signed email link to approve plan -> drives through build, gate, parallel code/ux/ui reviews, approver -> pauses at delivery checkpoint!
    await orch.resolveApprovalByToken(planToken, 'approve', 'Architecture looks solid, build it!');
    const pausedAtDelivery = await orch.driveJob(pausedAtPlan.id);

    expect(pausedAtDelivery.stage).toBe('awaiting_approval');
    expect(pausedAtDelivery.pendingCheckpoint).toBe('delivery');
    expect(Object.keys(pausedAtDelivery.reviews).sort()).toEqual(['code', 'ui', 'ux']);
    expect(seenDesignBriefInRoles).toEqual(
      expect.arrayContaining(['design-inspector', 'spec', 'architect', 'builder', 'reviewer-ui', 'reviewer-ux']),
    );

    // Email #3: final delivery approval request
    expect(email.sentMessages.length).toBe(3);
    expect(email.sentMessages[2]!.subject).toContain('Action Required (delivery)');
    const deliveryToken = extractApprovalToken(email.sentMessages[2]!.html);

    // Replay of planToken must fail!
    await expect(orch.resolveApprovalByToken(planToken, 'approve')).rejects.toThrow(/invalid, expired, or has already been used/);

    // Step 3: Human approves final delivery -> syncs main, re-gates, merges PR, sends delivery confirmation email!
    await orch.resolveApprovalByToken(deliveryToken, 'approve', 'Ship to production!');
    const delivered = await orch.driveJob(pausedAtPlan.id);

    expect(delivered.stage).toBe('merged');
    expect(delivered.pendingCheckpoint).toBeNull();
    expect((await github.getPullRequest(delivered.prNumber!)).state).toBe('merged');

    // Email #4: Final delivery confirmation email
    expect(email.sentMessages.length).toBe(4);
    expect(email.sentMessages[3]!.subject).toContain('Delivered:');

    // Verify notification log stored MailMoose messageId & threadId for future inbound replies
    const logs = await store.listNotifications(delivered.id);
    expect(logs.length).toBe(4);
    expect(logs.every((l) => l.status === 'sent' && Boolean(l.providerThreadId))).toBe(true);

    await store.close();
  });
});
