import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  APPROVER_OUTPUT_SCHEMA,
  ARCHITECTURE_OUTPUT_SCHEMA,
  BUILDER_OUTPUT_SCHEMA,
  DESIGN_BRIEF_OUTPUT_SCHEMA,
  evaluateEscalationPolicy,
  formatUntrustedIdeaMarkdown,
  formatUntrustedIssueMarkdown,
  getCapabilityProfile,
  hasTrustedReplySinceFactoryQuestion,
  holdsConcurrencySlot,
  INTAKE_OUTPUT_SCHEMA,
  isTerminalStage,
  isWaitingStage,
  renderArchitectureMarkdown,
  renderBuildMarkdown,
  renderDecisionMarkdown,
  renderDesignBriefMarkdown,
  renderFeedbackMarkdown,
  renderGateMarkdown,
  renderIntakeMarkdown,
  renderReviewMarkdown,
  renderSpecMarkdown,
  REVIEW_OUTPUT_SCHEMA,
  routeJob,
  SecretRedactor,
  SPEC_OUTPUT_SCHEMA,
  validateApproverOutput,
  validateArchitectureOutput,
  validateBuilderOutput,
  validateDesignBriefOutput,
  validateIntakeOutput,
  validateReviewOutput,
  validateSpecOutput,
  type AgentRole,
  type AgentTargetConfig,
  type ApproverOutput,
  type ArchitectureOutput,
  type BuilderOutput,
  type DesignBriefOutput,
  type GitHubIssue,
  type HumanApprovalAction,
  type IntakeOutput,
  type JobRecord,
  type ReviewOutput,
  type RicStackConfig,
  type SpecOutput,
  type SubmissionInput,
  type TokenUsage,
  detectRateLimit,
  RateLimitError,
} from '@ricstack/core';
import { captureVisualPreview, GateRunner, GitManager, PortAllocator } from '@ricstack/execution';
import { parseFigmaUrl, type FigmaDesignSnapshot, type FigmaMcpGateway } from '@ricstack/figma';
import type { GitHubGateway } from '@ricstack/github';
import type { FactoryNotifier } from '@ricstack/notifications';
import { ArtifactStore, type PersistenceStore } from '@ricstack/persistence';
import { calculateUsageCostUsd, type ProviderImageAttachment } from '@ricstack/providers';
import type { RuntimeRegistry } from '@ricstack/runtimes';
import { OrchestratorEventBus } from './event-bus.js';
import {
  buildApproverPrompts,
  buildArchitectPrompts,
  buildBuilderPrompts,
  buildDesignInspectPrompts,
  buildIntakePrompts,
  buildReviewerPrompts,
  buildSpecPrompts,
} from './prompts.js';

export type QueueAction = 'resume' | 'new' | 'hold' | 'wait' | 'skip';

export interface QueueItem {
  action: QueueAction;
  issueNumber: number;
  jobId: string | null;
  stage: string;
  note: string;
}

export interface ResolvedAgentDispatch {
  target: AgentTargetConfig;
  reroutedFrom?: string;
}

export interface OrchestratorOptions {
  repoRoot: string;
  config: RicStackConfig;
  store: PersistenceStore;
  artifacts: ArtifactStore;
  runtimes: RuntimeRegistry;
  /** Optional resolver that can auto-route unavailable models to discovered system runtimes/models. */
  resolveAgentTarget?: (
    role: AgentRole,
    configured: AgentTargetConfig,
  ) => Promise<ResolvedAgentDispatch> | ResolvedAgentDispatch;
  github: GitHubGateway;
  /** Optional factory to create a scoped GitHubGateway targeting a newly created `owner/repo` in greenfield `repoMode: 'create'` jobs. */
  createGitHubGatewayForRepo?: (owner: string, repo: string) => GitHubGateway;
  git: GitManager;
  gate: GateRunner;
  figma?: FigmaMcpGateway | null;
  notifier?: FactoryNotifier | null;
  redactor?: SecretRedactor;
  eventBus?: OrchestratorEventBus;
  workerId?: string;
  leaseTtlMs?: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

/** Failures allowed in one stage and round before the job is escalated to a human. */
export const MAX_STAGE_ATTEMPTS = 3;
/** Attempts per reviewer within one review stage run (a reviewer's model call can flake). */
const REVIEWER_ATTEMPTS = 2;
export const RETRY_REQUESTED_EVENT = 'retry_requested';
/** Extra wait after a reported limit reset, so we don't resume a few seconds too early. */
const RATE_LIMIT_RESUME_BUFFER_MS = 30_000;
const RATE_LIMIT_BASE_BACKOFF_MS = 5 * 60_000;
const RATE_LIMIT_MAX_BACKOFF_MS = 60 * 60_000;

/** True while a job is waiting for a model usage/rate limit to reset. */
export function isRateLimitPaused(job: Pick<JobRecord, 'pausedUntil'>, now: number = Date.now()): boolean {
  return Boolean(job.pausedUntil && Date.parse(job.pausedUntil) > now);
}

export interface RateLimitWaitInfo {
  jobIds: string[];
  resumeAt: Date;
  remainingMs: number;
}

export class RicStackOrchestrator {
  readonly repoRoot: string;
  readonly config: RicStackConfig;
  readonly store: PersistenceStore;
  readonly artifacts: ArtifactStore;
  readonly runtimes: RuntimeRegistry;
  readonly github: GitHubGateway;
  readonly git: GitManager;
  readonly gate: GateRunner;
  readonly figma: FigmaMcpGateway | null;
  readonly notifier: FactoryNotifier | null;
  readonly redactor: SecretRedactor;
  readonly eventBus: OrchestratorEventBus;
  private readonly ports: PortAllocator;
  private readonly workerId: string;
  private readonly leaseTtlMs: number;
  private readonly worktreesRoot: string;
  private readonly greenfieldReposRoot: string;
  private readonly createGitHubGatewayForRepo?: (owner: string, repo: string) => GitHubGateway;
  private readonly resolveAgentTargetFn?: OrchestratorOptions['resolveAgentTarget'];
  private readonly scopedGitHubCache = new Map<string, GitHubGateway>();

  constructor(options: OrchestratorOptions) {
    this.repoRoot = path.resolve(options.repoRoot);
    this.config = options.config;
    this.store = options.store;
    this.artifacts = options.artifacts;
    this.runtimes = options.runtimes;
    this.resolveAgentTargetFn = options.resolveAgentTarget;
    this.github = options.github;
    this.createGitHubGatewayForRepo = options.createGitHubGatewayForRepo;
    this.git = options.git;
    this.gate = options.gate;
    this.figma = options.figma ?? null;
    this.notifier = options.notifier ?? null;
    this.redactor = options.redactor ?? new SecretRedactor();
    this.eventBus = options.eventBus ?? new OrchestratorEventBus();
    this.ports = new PortAllocator(this.config.ports.base, this.config.ports.step);
    this.workerId = options.workerId ?? `worker-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    this.leaseTtlMs = options.leaseTtlMs ?? 10 * 60 * 1000;
    this.worktreesRoot = path.resolve(this.repoRoot, '.ricstack/worktrees');
    this.greenfieldReposRoot = path.resolve(this.repoRoot, '.ricstack/repos');
  }

  private getGreenfieldRepoDir(job: JobRecord): string {
    return path.join(this.greenfieldReposRoot, job.id);
  }

  private getGitForJob(job: JobRecord): GitManager {
    if (job.repoMode === 'create') {
      const repoDir = this.getGreenfieldRepoDir(job);
      if (fs.existsSync(path.join(repoDir, '.git'))) {
        return new GitManager(repoDir, { offlineLocalRefs: this.git.isOfflineLocalRefs() });
      }
    }
    return this.git;
  }

  private getGitHubForJob(job: JobRecord): GitHubGateway {
    if (job.repoMode === 'create' && job.targetRepo && this.createGitHubGatewayForRepo) {
      const parts = job.targetRepo.split('/');
      if (parts.length === 2 && parts[0] && parts[1]) {
        const key = `${parts[0]}/${parts[1]}`;
        let cached = this.scopedGitHubCache.get(key);
        if (!cached) {
          cached = this.createGitHubGatewayForRepo(parts[0], parts[1]);
          this.scopedGitHubCache.set(key, cached);
        }
        return cached;
      }
    }
    return this.github;
  }

  private readProjectInstructions(baseDir = this.repoRoot): string | null {
    const candidates = [
      this.config.project.instructionsFile,
      '.ricstack/instructions.md',
      'AGENTS.md',
      'CLAUDE.md',
    ].filter((x): x is string => Boolean(x));

    for (const rel of candidates) {
      const full = path.resolve(baseDir, rel);
      if (fs.existsSync(full)) {
        return this.redactor.redact(fs.readFileSync(full, 'utf8'));
      }
    }
    return null;
  }

  private async emit(job: JobRecord, type: string, message: string, payload?: Record<string, unknown>): Promise<void> {
    const event = {
      jobId: job.id,
      type,
      stage: job.stage,
      round: job.round,
      message: this.redactor.redact(message),
      ...(payload ? { payload } : {}),
      createdAt: nowIso(),
    };
    await this.store.appendEvent(event);
    this.eventBus.emitEvent(event);
    this.eventBus.emitJobUpdated(job);
  }

  private async recordAgentUsage(
    job: JobRecord,
    stage: string,
    role: AgentRole,
    provider: string,
    model: string,
    usage: TokenUsage,
  ): Promise<void> {
    const costUsd = calculateUsageCostUsd(model, usage, this.config.pricingUsdPerMillionTokens);
    await this.store.recordUsage({
      jobId: job.id,
      round: job.round,
      stage,
      role,
      provider,
      model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheReadTokens: usage.cacheReadTokens ?? 0,
      cacheWriteTokens: usage.cacheWriteTokens ?? 0,
      costUsd,
      createdAt: nowIso(),
    });
  }

  private async reconcileManuallyMergedPrs(): Promise<void> {
    const jobs = await this.store.listJobs();
    for (const job of jobs) {
      if (isTerminalStage(job.stage) || !job.prNumber) continue;
      const jobGitHub = this.getGitHubForJob(job);
      const jobGit = this.getGitForJob(job);
      const pr = await jobGitHub.getPullRequest(job.prNumber);
      if (pr.state === 'merged') {
        if (job.stage === 'needs_human' && job.issueNumber !== null) {
          await jobGitHub.removeLabel(job.issueNumber, this.config.github.labels.needsHuman);
        }
        await jobGit.removeWorktree(job.worktreePath, job.branch);
        const updated = await this.store.transitionJob(
          job.id,
          'merged',
          { pendingCheckpoint: null },
          `PR #${job.prNumber} was merged externally on GitHub`,
        );
        this.eventBus.emitJobUpdated(updated);
        await this.notifier?.notifyDelivered(updated);
      }
    }
  }

  async submitIdea(input: SubmissionInput): Promise<JobRecord> {
    if (!input.title.trim()) throw new Error('Submission title is required');
    if (!input.idea.trim()) throw new Error('Application idea description is required');

    const targetRepo =
      input.targetRepoName && input.targetRepoOwner
        ? `${input.targetRepoOwner}/${input.targetRepoName}`
        : input.targetRepoName ?? null;

    const job = await this.store.createJob({
      source: 'submission',
      issueNumber: null,
      issueTitle: input.title.trim(),
      issueUrl: null,
      ideaPrompt: input.idea.trim(),
      figmaUrl: input.figmaUrl?.trim() || null,
      requesterEmail: input.requesterEmail?.trim() || null,
      repoMode: input.repoMode ?? 'existing',
      targetRepo,
      branchPrefix: this.config.git.branchPrefix,
      worktreesRoot: this.worktreesRoot,
      roundLimit: this.config.workflow.maxRounds,
      maxConcurrency: this.config.workflow.concurrency,
    });

    const md = formatUntrustedIdeaMarkdown(
      {
        title: job.issueTitle,
        idea: job.ideaPrompt ?? '',
        figmaUrl: job.figmaUrl,
        requesterEmail: job.requesterEmail,
      },
      this.redactor,
    );
    this.artifacts.writeText(job.id, 'issue.md', md);
    this.eventBus.emitJobUpdated(job);
    await this.notifier?.notifyJobStarted(job);
    return job;
  }

  async submitAndRunIdea(input: SubmissionInput): Promise<JobRecord> {
    const job = await this.submitIdea(input);
    return this.driveJob(job.id);
  }

  async planQueue(): Promise<QueueItem[]> {
    await this.reconcileManuallyMergedPrs();
    const operatorLogin = await this.github.getOperatorLogin();
    const allJobs = await this.store.listJobs();
    const byIssue = new Map<number, JobRecord>();
    for (const j of allJobs) {
      if (j.issueNumber !== null) {
        byIssue.set(j.issueNumber, j);
      }
    }

    const openIssues = await this.github.listLabeledIssues(this.config.github.labels.queue);
    const openNumbers = new Set(openIssues.map((i) => i.number));

    const runningRows: QueueItem[] = [];
    const repliedRows: QueueItem[] = [];
    const newRows: QueueItem[] = [];
    const otherRows: QueueItem[] = [];

    for (const issue of openIssues.sort((a, b) => a.number - b.number)) {
      const job = byIssue.get(issue.number);
      if (!job) {
        newRows.push({
          action: 'new',
          issueNumber: issue.number,
          jobId: null,
          stage: 'intake',
          note: issue.title,
        });
      } else if (job.stage === 'needs_info') {
        const fullIssue = await this.github.getIssue(issue.number);
        if (
          hasTrustedReplySinceFactoryQuestion(
            fullIssue,
            operatorLogin,
            this.config.github.trustedAssociations,
          )
        ) {
          repliedRows.push({
            action: 'resume',
            issueNumber: issue.number,
            jobId: job.id,
            stage: job.stage,
            note: 'Author/maintainer replied',
          });
        } else {
          otherRows.push({
            action: 'wait',
            issueNumber: issue.number,
            jobId: job.id,
            stage: job.stage,
            note: 'Waiting for issue author reply',
          });
        }
      } else if (job.stage === 'needs_human' || job.stage === 'awaiting_approval') {
        otherRows.push({
          action: 'wait',
          issueNumber: issue.number,
          jobId: job.id,
          stage: job.stage,
          note:
            job.stage === 'awaiting_approval'
              ? `Awaiting human approval (${job.pendingCheckpoint ?? 'checkpoint'})`
              : job.prNumber
                ? `Needs human decision on PR #${job.prNumber}`
                : 'Needs human feedback',
        });
      } else if (job.stage === 'merged' || job.stage === 'rejected') {
        otherRows.push({
          action: 'skip',
          issueNumber: issue.number,
          jobId: job.id,
          stage: job.stage,
          note: job.stage,
        });
      } else {
        runningRows.push({
          action: 'resume',
          issueNumber: issue.number,
          jobId: job.id,
          stage: job.stage,
          note: `Resume round ${job.round}`,
        });
      }
    }

    for (const job of allJobs) {
      if (job.issueNumber !== null && !openNumbers.has(job.issueNumber) && holdsConcurrencySlot(job.stage)) {
        otherRows.push({
          action: 'skip',
          issueNumber: job.issueNumber,
          jobId: job.id,
          stage: job.stage,
          note: `Issue closed or missing label "${this.config.github.labels.queue}"`,
        });
      }
    }

    const activeCount = allJobs.filter((j) => holdsConcurrencySlot(j.stage)).length;
    let freeSlots = Math.max(0, this.config.workflow.concurrency - activeCount);
    const items: QueueItem[] = [...runningRows];

    for (const candidate of [...repliedRows, ...newRows]) {
      if (freeSlots > 0) {
        items.push(candidate);
        freeSlots -= 1;
      } else {
        items.push({
          ...candidate,
          action: 'hold',
          note: `Concurrency limit (${this.config.workflow.concurrency}) reached`,
        });
      }
    }

    return [...items, ...otherRows];
  }

  async runIssue(issueNumber: number): Promise<JobRecord> {
    await this.reconcileManuallyMergedPrs();
    let job = await this.store.getJobByIssue(issueNumber);
    if (!job) {
      const issue = await this.github.getIssue(issueNumber);
      if (issue.state !== 'open') {
        throw new Error(`Issue #${issueNumber} is ${issue.state}`);
      }
      if (!issue.labels.includes(this.config.github.labels.queue)) {
        throw new Error(
          `Issue #${issueNumber} is not labeled "${this.config.github.labels.queue}"`,
        );
      }
      job = await this.createJobForIssue(issue);
    } else if (job.stage === 'needs_info') {
      const operatorLogin = await this.github.getOperatorLogin();
      const fullIssue = await this.github.getIssue(issueNumber);
      if (
        hasTrustedReplySinceFactoryQuestion(
          fullIssue,
          operatorLogin,
          this.config.github.trustedAssociations,
        )
      ) {
        job = await this.reopenNeedsInfoJob(job);
      } else {
        return job;
      }
    }

    return this.driveJob(job.id);
  }

  async runQueue(
    options: {
      concurrency?: number;
      /** Wait for paused (usage-limited) jobs to reset and resume them. Default true. */
      waitForRateLimits?: boolean;
      /** Give up waiting when the earliest reset is further away than this. Default 12h. */
      maxRateLimitWaitMs?: number;
      /** Called about once a minute while waiting, for a countdown display. */
      onRateLimitWait?: (info: RateLimitWaitInfo) => void;
      /** Test hook. */
      sleep?: (ms: number) => Promise<void>;
    } = {},
  ): Promise<JobRecord[]> {
    const concurrency = options.concurrency ?? this.config.workflow.concurrency;
    const waitForRateLimits = options.waitForRateLimits ?? true;
    const maxWaitMs = options.maxRateLimitWaitMs ?? 12 * 60 * 60_000;
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const paused = new Map<string, number>(); // jobId -> resume time (ms)
    const touched = new Map<string, JobRecord>();
    const activePromises = new Map<string, Promise<void>>();
    // Jobs that failed during this run are not relaunched by it (no hot retry loop);
    // the next run resumes them, and repeated failures escalate to a human.
    const failedThisRun = new Set<string>();

    const launchEligible = async (): Promise<boolean> => {
      const queue = await this.planQueue();
      let startedAny = false;

      for (const item of queue) {
        if (activePromises.size >= concurrency) break;
        if (item.action !== 'resume' && item.action !== 'new') continue;

        let job: JobRecord;
        if (item.action === 'new') {
          const issue = await this.github.getIssue(item.issueNumber);
          job = await this.createJobForIssue(issue);
        } else {
          const existing = await this.store.getJob(item.jobId!);
          if (!existing) continue;
          if (activePromises.has(existing.id) || failedThisRun.has(existing.id)) continue;
          if (isRateLimitPaused(existing)) {
            paused.set(existing.id, Date.parse(existing.pausedUntil!));
            touched.set(existing.id, existing);
            continue;
          }
          paused.delete(existing.id);
          job = existing.stage === 'needs_info' ? await this.reopenNeedsInfoJob(existing) : existing;
        }

        if (activePromises.has(job.id)) continue;
        startedAny = true;

        // One job's failure must not abort the queue run or orphan the other running jobs.
        const p = this.driveJob(job.id)
          .then((finalJob) => {
            touched.set(finalJob.id, finalJob);
            if (isRateLimitPaused(finalJob)) paused.set(finalJob.id, Date.parse(finalJob.pausedUntil!));
          })
          .catch(async () => {
            failedThisRun.add(job.id);
            const latest = await this.store.getJob(job.id).catch(() => null);
            if (latest) touched.set(latest.id, latest);
          })
          .finally(() => {
            activePromises.delete(job.id);
          });
        activePromises.set(job.id, p);
      }

      return startedAny;
    };

    const nextResume = (): number | null => {
      for (const [id, at] of paused) if (at <= Date.now()) paused.delete(id);
      return paused.size > 0 ? Math.min(...paused.values()) : null;
    };

    while (true) {
      await launchEligible();
      const resumeAt = waitForRateLimits ? nextResume() : null;

      if (activePromises.size === 0) {
        if (resumeAt === null || resumeAt - Date.now() > maxWaitMs) break;
        // Nothing else to do: count down until the earliest usage limit resets.
        const remainingMs = Math.max(0, resumeAt - Date.now());
        options.onRateLimitWait?.({
          jobIds: [...paused.entries()].filter(([, at]) => at === resumeAt).map(([id]) => id),
          resumeAt: new Date(resumeAt),
          remainingMs,
        });
        await sleep(Math.min(remainingMs, 60_000));
        continue;
      }

      // Wake up when a running job finishes, or when a paused job's limit resets.
      const waiters: Array<Promise<unknown>> = [...activePromises.values()];
      let wakeTimer: ReturnType<typeof setTimeout> | undefined;
      if (resumeAt !== null) {
        waiters.push(new Promise<void>((r) => (wakeTimer = setTimeout(r, Math.max(0, resumeAt - Date.now())))));
      }
      await Promise.race(waiters);
      if (wakeTimer) clearTimeout(wakeTimer); // never keep the process alive for a stale timer
    }

    return Array.from(touched.values());
  }

  private async createJobForIssue(issue: GitHubIssue): Promise<JobRecord> {
    const job = await this.store.createJob({
      source: 'github_issue',
      issueNumber: issue.number,
      issueTitle: issue.title,
      issueUrl: issue.url,
      branchPrefix: this.config.git.branchPrefix,
      worktreesRoot: this.worktreesRoot,
      roundLimit: this.config.workflow.maxRounds,
      maxConcurrency: this.config.workflow.concurrency,
    });
    await this.writeIssueArtifact(job, issue);
    this.eventBus.emitJobUpdated(job);
    return job;
  }

  private async writeIssueArtifact(job: JobRecord, issue?: GitHubIssue): Promise<string> {
    if (job.source === 'submission' || job.issueNumber === null) {
      const existing = this.artifacts.readText(job.id, 'issue.md');
      if (existing) return existing;
      const md = formatUntrustedIdeaMarkdown(
        {
          title: job.issueTitle,
          idea: job.ideaPrompt ?? '',
          figmaUrl: job.figmaUrl,
          requesterEmail: job.requesterEmail,
        },
        this.redactor,
      );
      this.artifacts.writeText(job.id, 'issue.md', md);
      return md;
    }

    const fullIssue = issue ?? (await this.github.getIssue(job.issueNumber));
    const operatorLogin = await this.github.getOperatorLogin();
    const md = formatUntrustedIssueMarkdown(
      fullIssue,
      operatorLogin,
      this.config.github.trustedAssociations,
      this.redactor,
    );
    this.artifacts.writeText(job.id, 'issue.md', md);
    return md;
  }

  private async reopenNeedsInfoJob(job: JobRecord): Promise<JobRecord> {
    const currentIntake = this.artifacts.readText(job.id, 'intake.md');
    if (currentIntake) {
      const next = this.artifacts.nextIndexedArtifact(job.id, 'intake', '.md');
      this.artifacts.writeText(job.id, next.filename, currentIntake);
    }
    await this.writeIssueArtifact(job);
    if (job.issueNumber !== null) {
      await this.github.removeLabel(job.issueNumber, this.config.github.labels.needsInfo);
    }
    const updated = await this.store.transitionJob(
      job.id,
      'intake',
      { intake: null },
      'Re-entering intake after trusted reply',
    );
    this.eventBus.emitJobUpdated(updated);
    return updated;
  }

  async driveJob(jobId: string): Promise<JobRecord> {
    const before = await this.store.getJob(jobId);
    if (before && isRateLimitPaused(before)) {
      return before; // still waiting for a usage/rate limit to reset
    }

    const acquired = await this.store.acquireLease(jobId, this.workerId, this.leaseTtlMs);
    if (!acquired) {
      const existing = await this.store.getJob(jobId);
      if (!existing) throw new Error(`Job not found: ${jobId}`);
      return existing;
    }

    try {
      while (true) {
        const job = await this.store.getJob(jobId);
        if (!job) throw new Error(`Job not found: ${jobId}`);
        if (isTerminalStage(job.stage) || isWaitingStage(job.stage)) {
          return job;
        }

        await this.store.renewLease(jobId, this.workerId, this.leaseTtlMs);

        if (job.pausedUntil) {
          const resumed = await this.store.updateJob(jobId, { pausedUntil: null, errorMessage: null });
          await this.emit(resumed, 'rate_limit_resumed', `Usage limit reset; resuming stage ${resumed.stage}`);
          continue;
        }

        switch (job.stage) {
          case 'intake':
            await this.runIntakeStage(job);
            break;
          case 'design_inspect':
            await this.runDesignInspectStage(job);
            break;
          case 'routing':
            await this.runRoutingStage(job);
            break;
          case 'spec':
            await this.runSpecStage(job);
            break;
          case 'architect':
            await this.runArchitectStage(job);
            break;
          case 'build':
            await this.runBuildStage(job);
            break;
          case 'gate':
            await this.runGateStage(job);
            break;
          case 'review':
            await this.runReviewStage(job);
            break;
          case 'approve':
            await this.runApproveStage(job);
            break;
          case 'merging':
            await this.runMergeStage(job);
            break;
        }
      }
    } catch (err) {
      const latest = await this.store.getJob(jobId);
      const limit = detectRateLimit(err);
      if (limit && latest && !isTerminalStage(latest.stage) && !isWaitingStage(latest.stage)) {
        // A usage/rate limit is not a failure: wait for the reset, then pick up where we left off.
        return this.pauseForRateLimit(latest, err as Error, limit.resetAt);
      }
      if (latest && !isTerminalStage(latest.stage) && !isWaitingStage(latest.stage)) {
        const message = this.redactor.redact((err as Error).message);
        await this.store.updateJob(jobId, { errorMessage: message });
        await this.emit(latest, 'stage_error', `Error in stage ${latest.stage}: ${message}`);

        // Stop retrying the same broken stage forever: after N failures in this stage and
        // round, hand the job to a human instead of resuming it on every queue run.
        const failures = await this.countConsecutiveStageErrors(latest);
        if (failures >= MAX_STAGE_ATTEMPTS) {
          try {
            await this.escalateToHuman(
              latest,
              `Stage "${latest.stage}" failed ${failures} times in round ${latest.round}`,
              `Last error: ${message}\n\nFix the cause (model sign-in, CLI install, network), then send feedback or retry the job.`,
            );
            const escalated = await this.store.getJob(jobId);
            if (escalated) return escalated;
          } catch (escalationErr) {
            await this.emit(
              latest,
              'stage_error',
              `Could not escalate after repeated failures: ${this.redactor.redact((escalationErr as Error).message)}`,
            );
          }
        }
      }
      throw err;
    } finally {
      await this.store.releaseLease(jobId, this.workerId);
    }
  }

  /**
   * Counts stage_error events for the job's current stage and round since it last changed
   * stage or a human asked for a retry (newest events first).
   */
  private async countConsecutiveStageErrors(job: JobRecord): Promise<number> {
    const events = await this.store.listEvents(job.id, 200);
    let count = 0;
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]!;
      if (e.type === 'stage_transition' || e.type === RETRY_REQUESTED_EVENT) break;
      if (e.type === 'stage_error' && e.stage === job.stage && e.round === job.round) count++;
    }
    return count;
  }

  private async pauseForRateLimit(job: JobRecord, err: Error, resetAt: Date | null): Promise<JobRecord> {
    let until = resetAt ? new Date(resetAt.getTime() + RATE_LIMIT_RESUME_BUFFER_MS) : null;
    if (!until) {
      // No reset time in the message: back off 5, 10, 20, 40, then 60 minutes.
      const events = await this.store.listEvents(job.id, 200);
      let previous = 0;
      for (let i = events.length - 1; i >= 0; i--) {
        const e = events[i]!;
        if (e.type === 'stage_transition' || e.type === RETRY_REQUESTED_EVENT) break;
        if (e.type === 'rate_limited') previous++;
      }
      const backoffMs = Math.min(RATE_LIMIT_MAX_BACKOFF_MS, RATE_LIMIT_BASE_BACKOFF_MS * 2 ** previous);
      until = new Date(Date.now() + backoffMs);
    }
    const reason = this.redactor.redact(err.message).slice(0, 300);
    const paused = await this.store.updateJob(job.id, {
      pausedUntil: until.toISOString(),
      errorMessage: `Paused: model usage limit reached. Resumes automatically at ${until.toISOString()}. (${reason})`,
    });
    await this.emit(
      paused,
      'rate_limited',
      `Usage limit reached in stage ${job.stage}; pausing until ${until.toISOString()}${resetAt ? '' : ' (no reset time given, backing off)'}`,
      { resumeAt: until.toISOString(), explicitReset: Boolean(resetAt) },
    );
    return paused;
  }

  /** Clears a job's error and resets its failure count so the next drive gets fresh attempts. */
  async requestRetry(jobId: string, actor = 'operator'): Promise<JobRecord> {
    const job = await this.store.getJob(jobId);
    if (!job) throw new Error(`Job not found: ${jobId}`);
    const cleared = await this.store.updateJob(jobId, { errorMessage: null, pausedUntil: null });
    await this.emit(cleared, RETRY_REQUESTED_EVENT, `Retry of stage ${cleared.stage} requested by ${actor}`);
    return cleared;
  }

  private async resolveDispatchTarget(
    job: JobRecord,
    role: AgentRole,
    configured: AgentTargetConfig,
  ): Promise<AgentTargetConfig> {
    if (!this.resolveAgentTargetFn) {
      return configured;
    }
    const resolved = await this.resolveAgentTargetFn(role, configured);
    if (resolved.reroutedFrom) {
      await this.emit(
        job,
        'model_routed',
        `Auto-routed ${role} from ${resolved.reroutedFrom} → ${resolved.target.runtime}/${resolved.target.model}`,
        {
          role,
          from: resolved.reroutedFrom,
          runtime: resolved.target.runtime,
          model: resolved.target.model,
        },
      );
    }
    return resolved.target;
  }

  private async runIntakeStage(job: JobRecord): Promise<void> {
    const issueMd = await this.writeIssueArtifact(job);
    const instructions = this.readProjectInstructions(this.repoRoot);
    const previousIntakes = this.artifacts
      .listArtifacts(job.id)
      .filter((f) => /^intake-\d+\.md$/.test(f))
      .map((f) => this.artifacts.readText(job.id, f) ?? '');

    const { systemPrompt, userPrompt } = buildIntakePrompts(
      this.config,
      instructions,
      issueMd,
      previousIntakes,
    );

    const target = await this.resolveDispatchTarget(
      job,
      'intake',
      this.config.routing.defaults.intake,
    );
    const runtime = this.runtimes.get(target.runtime);
    const result = await runtime.run<IntakeOutput>({
      jobId: job.id,
      round: job.round,
      role: 'intake',
      model: target.model,
      capability: getCapabilityProfile('intake'),
      workspaceDir: this.repoRoot,
      systemPrompt,
      userPrompt,
      outputSchema: INTAKE_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
      validateOutput: validateIntakeOutput,
      maxSteps: target.maxSteps ?? 12,
      timeoutMs: this.config.workflow.agentTimeoutSec * 1000,
    });

    await this.recordAgentUsage(job, 'intake', 'intake', result.providerId, result.model, result.usage);
    const intakeMd = renderIntakeMarkdown(result.output, this.redactor);
    this.artifacts.writeJson(job.id, 'intake.json', result.output);
    this.artifacts.writeText(job.id, 'intake.md', intakeMd);

    if (job.issueNumber !== null) {
      const commentKey = `intake-${job.id}-${previousIntakes.length + 1}-${result.output.decision}`;
      const commentBody = `### RicStack Intake: ${result.output.decision}\n\n${intakeMd.split('\n\n').slice(1).join('\n\n')}`;
      await this.github.commentOnIssue(job.issueNumber, commentBody, commentKey);
    }

    if (result.output.decision === 'ACCEPT') {
      const hasCliMcpRuntime =
        this.runtimes.has('antigravity') ||
        this.runtimes.has('claude-cli') ||
        this.runtimes.has('codex-cli') ||
        this.runtimes.has('gemini-cli');
      const shouldInspectFigma = Boolean(
        job.figmaUrl && this.config.figma.enabled && (this.figma || hasCliMcpRuntime),
      );
      const nextStage = shouldInspectFigma ? 'design_inspect' : 'routing';
      const next = await this.store.transitionJob(
        job.id,
        nextStage,
        { intake: result.output, errorMessage: null },
        `Intake ACCEPTED (risk: ${result.output.risk}, surfaces: ${result.output.surfaces.join(', ') || 'none'})${shouldInspectFigma ? '; inspecting Figma design' : ''}`,
      );
      this.eventBus.emitJobUpdated(next);
    } else if (result.output.decision === 'NEEDS-INFO') {
      if (job.issueNumber !== null) {
        await this.github.addLabels(job.issueNumber, [this.config.github.labels.needsInfo]);
      }
      const next = await this.store.transitionJob(
        job.id,
        'needs_info',
        { intake: result.output, errorMessage: null },
        'Intake requested more information from requester',
      );
      this.eventBus.emitJobUpdated(next);
    } else {
      if (job.issueNumber !== null) {
        await this.github.removeLabel(job.issueNumber, this.config.github.labels.queue);
      }
      const next = await this.store.transitionJob(
        job.id,
        'rejected',
        { intake: result.output, errorMessage: null },
        `Intake REJECTED: ${result.output.rationale}`,
      );
      this.eventBus.emitJobUpdated(next);
      await this.notifier?.notifyRejected(next, result.output.rationale);
    }
  }

  private async runDesignInspectStage(job: JobRecord): Promise<void> {
    if (!job.figmaUrl) {
      const skipped = await this.store.transitionJob(
        job.id,
        'routing',
        {},
        'Skipping design inspection (no Figma URL provided)',
      );
      this.eventBus.emitJobUpdated(skipped);
      return;
    }

    const target = await this.resolveDispatchTarget(
      job,
      'design-inspector',
      this.config.routing.defaults.designInspector,
    );
    const runtime = this.runtimes.get(target.runtime);
    const cliMcpCapable = new Set(['antigravity', 'claude-cli', 'codex-cli', 'gemini-cli']).has(
      target.runtime,
    );

    if (!this.figma && !cliMcpCapable) {
      const skipped = await this.store.transitionJob(
        job.id,
        'routing',
        {},
        'Skipping design inspection (no Figma MCP gateway configured)',
      );
      this.eventBus.emitJobUpdated(skipped);
      return;
    }

    let snapshot: FigmaDesignSnapshot | null = null;
    let directError: string | null = null;
    if (this.figma) {
      try {
        snapshot = await this.figma.inspectDesign(job.figmaUrl);
      } catch (err) {
        directError = this.redactor.redact((err as Error).message);
        if (!cliMcpCapable) {
          throw err;
        }
      }
    }

    const ref = snapshot?.ref ?? parseFigmaUrl(job.figmaUrl);
    const inspectorImages: ProviderImageAttachment[] = [];
    let designContextText: string;
    let metadataText: string | null = null;
    let variableDefsText: string | null = null;

    if (snapshot) {
      const { screenshot, ...snapshotWithoutRawImage } = snapshot;
      this.artifacts.writeJson(job.id, 'figma-snapshot.json', {
        ...snapshotWithoutRawImage,
        hasScreenshot: Boolean(screenshot),
      });

      if (screenshot?.base64) {
        this.artifacts.writeBinary(
          job.id,
          'figma-screenshot.png',
          Buffer.from(screenshot.base64, 'base64'),
        );
        inspectorImages.push({
          mimeType: screenshot.mimeType || 'image/png',
          base64: screenshot.base64,
          label: 'Figma Design Screenshot',
        });
      }
      designContextText = snapshot.designContext;
      metadataText = snapshot.metadata;
      variableDefsText = snapshot.variableDefs;
    } else {
      await this.emit(
        job,
        'figma_mcp_delegated',
        `Direct Figma HTTP MCP unavailable (${directError ?? 'not configured'}) — delegating live Figma inspection to ${target.runtime} CLI's built-in Figma MCP plugin`,
      );
      this.artifacts.writeJson(job.id, 'figma-snapshot.json', {
        ref,
        delegatedToRuntime: target.runtime,
        directError,
        capturedAt: nowIso(),
        hasScreenshot: false,
      });
      designContextText = [
        `LIVE FIGMA MCP INSPECTION REQUIRED (delegated to ${target.runtime} CLI):`,
        `Use your configured Figma MCP tools (such as get_design_context, get_metadata, get_variable_defs, and get_screenshot) to directly inspect this Figma design before producing the JSON Design Brief:`,
        `- Figma URL: ${ref.url}`,
        `- fileKey: ${ref.fileKey}`,
        `- nodeId: ${ref.nodeId ?? '(inspect root/top-level frames via get_metadata first)'}`,
        'Extract real screens, design tokens (colors, typography, spacing, radii), reusable components, layout guidelines, and interactions directly from the live Figma MCP tool results.',
      ].join('\n');
    }

    const issueMd = this.artifacts.readText(job.id, 'issue.md') ?? '';
    const instructions = this.readProjectInstructions(this.repoRoot);
    const { systemPrompt, userPrompt } = buildDesignInspectPrompts(
      this.config,
      instructions,
      issueMd,
      ref.url,
      designContextText,
      metadataText,
      variableDefsText,
    );

    const result = await runtime.run<DesignBriefOutput>({
      jobId: job.id,
      round: job.round,
      role: 'design-inspector',
      model: target.model,
      capability: getCapabilityProfile('design-inspector'),
      workspaceDir: this.repoRoot,
      systemPrompt,
      userPrompt,
      ...(inspectorImages.length > 0 ? { images: inspectorImages } : {}),
      outputSchema: DESIGN_BRIEF_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
      validateOutput: validateDesignBriefOutput,
      maxSteps: target.maxSteps ?? 12,
      timeoutMs: this.config.workflow.agentTimeoutSec * 1000,
    });

    await this.recordAgentUsage(
      job,
      'design_inspect',
      'design-inspector',
      result.providerId,
      result.model,
      result.usage,
    );

    const designBriefMd = renderDesignBriefMarkdown(result.output, this.redactor);
    this.artifacts.writeJson(job.id, 'design-brief.json', result.output);
    this.artifacts.writeText(job.id, 'design-brief.md', designBriefMd);

    // Ensure `ui` surface is included so UX/UI reviewers validate against the Figma brief
    const updatedIntake = job.intake
      ? {
          ...job.intake,
          surfaces: Array.from(new Set([...job.intake.surfaces, 'ui'])),
        }
      : job.intake;

    const next = await this.store.transitionJob(
      job.id,
      'routing',
      { intake: updatedIntake, errorMessage: null },
      `Inspected Figma design (${ref.fileKey}${ref.nodeId ? `#${ref.nodeId}` : ''}${snapshot ? '' : ` via ${target.runtime} MCP`}) -> ${result.output.screens.length} screen(s)`,
    );
    this.eventBus.emitJobUpdated(next);
  }

  private async runRoutingStage(job: JobRecord): Promise<void> {
    if (!job.intake || job.intake.decision !== 'ACCEPT') {
      throw new Error(`Job ${job.id} reached routing without an ACCEPT intake result`);
    }

    const routing = routeJob(job.intake, this.config);
    this.artifacts.writeJson(job.id, 'routing.json', routing);

    let targetRepo = job.targetRepo;
    let jobGit = this.git;
    if (job.repoMode === 'create') {
      const requestedName = (job.targetRepo?.split('/').pop() ?? job.id).replace(/[^a-zA-Z0-9._-]/g, '-');
      const requestedOrg = job.targetRepo?.includes('/') ? job.targetRepo.split('/')[0] : undefined;
      const created = await this.github.createRepository({
        name: requestedName,
        description: job.issueTitle,
        private: true,
        ...(requestedOrg ? { org: requestedOrg } : {}),
      });
      targetRepo = created.fullName;
      jobGit = await GitManager.bootstrapGreenfieldRepo({
        repoDir: this.getGreenfieldRepoDir(job),
        projectName: job.issueTitle,
        cloneUrl: created.cloneUrl,
        remote: this.config.git.remote,
        baseBranch: this.config.git.baseBranch,
        offlineLocalRefs: this.git.isOfflineLocalRefs(),
      });
      await this.emit(
        job,
        'repo_created',
        `Created & bootstrapped greenfield GitHub repository ${created.fullName}`,
      );
    }

    const baseRef = `${this.config.git.remote}/${this.config.git.baseBranch}`;
    await jobGit.fetchBranch(this.config.git.remote, this.config.git.baseBranch);
    await jobGit.createWorktree(job.worktreePath, job.branch, baseRef);

    if (this.config.checks.setup.length > 0) {
      await this.gate.runSetup(job.worktreePath, this.config);
    }

    const reviewersList = Object.keys(routing.reviewers).join(', ');
    const next = await this.store.transitionJob(
      job.id,
      'spec',
      { routing, targetRepo, errorMessage: null },
      `Routed risk=${routing.risk} surfaces=[${routing.surfaces.join(',')}] reviewers=[${reviewersList}]`,
    );
    this.eventBus.emitJobUpdated(next);
  }

  private async runSpecStage(job: JobRecord): Promise<void> {
    const issueMd = this.artifacts.readText(job.id, 'issue.md') ?? '';
    const intakeMd = this.artifacts.readText(job.id, 'intake.md') ?? '';
    const designBriefMd = this.artifacts.readText(job.id, 'design-brief.md');
    const instructions = this.readProjectInstructions(job.worktreePath);

    const { systemPrompt, userPrompt } = buildSpecPrompts(
      this.config,
      instructions,
      issueMd,
      intakeMd,
      designBriefMd,
    );

    const target = await this.resolveDispatchTarget(
      job,
      'spec',
      job.routing?.defaults.spec ?? this.config.routing.defaults.spec,
    );
    const runtime = this.runtimes.get(target.runtime);
    const result = await runtime.run<SpecOutput>({
      jobId: job.id,
      round: job.round,
      role: 'spec',
      model: target.model,
      capability: getCapabilityProfile('spec'),
      workspaceDir: job.worktreePath,
      systemPrompt,
      userPrompt,
      outputSchema: SPEC_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
      validateOutput: validateSpecOutput,
      maxSteps: target.maxSteps ?? 16,
      timeoutMs: this.config.workflow.agentTimeoutSec * 1000,
    });

    await this.recordAgentUsage(job, 'spec', 'spec', result.providerId, result.model, result.usage);
    const specMd = renderSpecMarkdown(job.issueNumber, job.issueTitle, result.output, this.redactor);
    this.artifacts.writeJson(job.id, 'spec.json', result.output);
    this.artifacts.writeText(job.id, 'spec.md', specMd);

    const shouldArchitect =
      this.config.workflow.enableArchitectStage ||
      this.config.workflow.approvalCheckpoints.afterArchitecture ||
      job.source === 'submission';

    if (shouldArchitect) {
      const next = await this.store.transitionJob(
        job.id,
        'architect',
        { errorMessage: null },
        `Generated specification "${result.output.title}"; proceeding to architecture design`,
      );
      this.eventBus.emitJobUpdated(next);
      return;
    }

    const firstRound = 1;
    await this.store.upsertRound({
      jobId: job.id,
      round: firstRound,
      commitSha: null,
      gateVerdict: null,
      gateDurationMs: null,
      createdAt: nowIso(),
      completedAt: null,
    });

    const next = await this.store.transitionJob(
      job.id,
      'build',
      { round: firstRound, lastGateVerdict: null, reviews: {}, errorMessage: null },
      `Generated specification "${result.output.title}"; starting build round ${firstRound}`,
    );
    this.eventBus.emitJobUpdated(next);
  }

  private async runArchitectStage(job: JobRecord): Promise<void> {
    const specMd = this.artifacts.readText(job.id, 'spec.md') ?? '';
    const designBriefMd = this.artifacts.readText(job.id, 'design-brief.md');
    const instructions = this.readProjectInstructions(job.worktreePath);

    const { systemPrompt, userPrompt } = buildArchitectPrompts(
      this.config,
      instructions,
      specMd,
      designBriefMd,
    );

    const target = await this.resolveDispatchTarget(
      job,
      'architect',
      job.routing?.defaults.architect ?? this.config.routing.defaults.architect,
    );
    const runtime = this.runtimes.get(target.runtime);
    const result = await runtime.run<ArchitectureOutput>({
      jobId: job.id,
      round: job.round,
      role: 'architect',
      model: target.model,
      capability: getCapabilityProfile('architect'),
      workspaceDir: job.worktreePath,
      systemPrompt,
      userPrompt,
      outputSchema: ARCHITECTURE_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
      validateOutput: validateArchitectureOutput,
      maxSteps: target.maxSteps ?? 16,
      timeoutMs: this.config.workflow.agentTimeoutSec * 1000,
    });

    await this.recordAgentUsage(
      job,
      'architect',
      'architect',
      result.providerId,
      result.model,
      result.usage,
    );

    const architectureMd = renderArchitectureMarkdown(result.output, this.redactor);
    this.artifacts.writeJson(job.id, 'architecture.json', result.output);
    this.artifacts.writeText(job.id, 'architecture.md', architectureMd);

    if (this.config.workflow.approvalCheckpoints.afterArchitecture) {
      const waiting = await this.store.transitionJob(
        job.id,
        'awaiting_approval',
        { pendingCheckpoint: 'plan', errorMessage: null },
        'Specification and architecture complete; awaiting human plan approval',
      );
      this.eventBus.emitJobUpdated(waiting);
      await this.notifier?.requestHumanApproval(
        waiting,
        'plan',
        result.output.summary,
        `${specMd.slice(0, 800)}\n\n${architectureMd.slice(0, 800)}`,
      );
      return;
    }

    const firstRound = 1;
    await this.store.upsertRound({
      jobId: job.id,
      round: firstRound,
      commitSha: null,
      gateVerdict: null,
      gateDurationMs: null,
      createdAt: nowIso(),
      completedAt: null,
    });

    const next = await this.store.transitionJob(
      job.id,
      'build',
      { round: firstRound, lastGateVerdict: null, reviews: {}, errorMessage: null },
      `Architecture blueprint complete; starting build round ${firstRound}`,
    );
    this.eventBus.emitJobUpdated(next);
  }

  private collectBuilderFeedback(job: JobRecord): string[] {
    const sections: string[] = [];
    if (job.round > 1) {
      const prevRound = job.round - 1;
      const prevChecks = this.artifacts.readText(job.id, `round-${prevRound}/checks.md`);
      if (prevChecks && prevChecks.startsWith('GATE: FAIL')) {
        sections.push(`### Previous Round ${prevRound} Gate Failure\n${prevChecks}`);
      }
      // Use each reviewer's most recent verdict from any earlier round. A round that failed the
      // gate has no reviews, so looking only at the previous round would silently drop review
      // feedback that was never re-checked.
      const latestReviewByLens = new Map<string, { round: number; file: string }>();
      for (const f of this.artifacts.listArtifacts(job.id)) {
        const m = /^round-(\d+)\/review-([^/]+)\.md$/.exec(f);
        if (!m) continue;
        const round = Number(m[1]);
        const lens = m[2]!;
        if (round >= job.round) continue;
        const current = latestReviewByLens.get(lens);
        if (!current || round > current.round) latestReviewByLens.set(lens, { round, file: f });
      }
      for (const [, { round, file }] of [...latestReviewByLens.entries()].sort(([a], [b]) => a.localeCompare(b))) {
        const content = this.artifacts.readText(job.id, file);
        if (content && content.startsWith('VERDICT: CHANGES')) {
          const note = round < prevRound ? ' — not yet re-reviewed' : '';
          sections.push(`### Requested Changes (${file}${note})\n${content}`);
        }
      }
    }

    const feedbackFiles = this.artifacts
      .listArtifacts(job.id)
      .filter((f) => /^feedback-\d+\.md$/.test(f));
    for (const ff of feedbackFiles) {
      const content = this.artifacts.readText(job.id, ff);
      if (content) {
        sections.push(`### Human Feedback (${ff})\n${content}`);
      }
    }
    return sections;
  }

  private async runBuildStage(job: JobRecord): Promise<void> {
    const specMd = this.artifacts.readText(job.id, 'spec.md') ?? '';
    const designBriefMd = this.artifacts.readText(job.id, 'design-brief.md');
    const architectureMd = this.artifacts.readText(job.id, 'architecture.md');
    const architectureJson = this.artifacts.readJson<ArchitectureOutput>(job.id, 'architecture.json');
    const specJson = this.artifacts.readJson<SpecOutput>(job.id, 'spec.json');
    const instructions = this.readProjectInstructions(job.worktreePath);
    const feedbackSections = this.collectBuilderFeedback(job);
    const allocatedPorts = this.ports.allocate(job.sequence);

    const target = await this.resolveDispatchTarget(
      job,
      'builder',
      job.routing?.defaults.builder ?? this.config.routing.defaults.builder,
    );
    const runtime = this.runtimes.get(target.runtime);
    const baseRef = `${this.config.git.remote}/${this.config.git.baseBranch}`;
    const jobGit = this.getGitForJob(job);
    const jobGitHub = this.getGitHubForJob(job);
    const milestones =
      job.round === 1 && architectureJson?.milestones && architectureJson.milestones.length > 1
        ? architectureJson.milestones
        : null;

    let extraCorrection: string | null = null;

    for (let attempt = 1; attempt <= 2; attempt++) {
      let finalBuildOutput: BuilderOutput;

      if (milestones && attempt === 1) {
        const completedIds: string[] = [];
        const summaries: string[] = [];
        const changes: string[] = [];
        const acChecks: BuilderOutput['acceptanceCriteria'] = [];
        const valCmds: BuilderOutput['validationCommands'] = [];
        const notes: string[] = [];

        for (let mIdx = 0; mIdx < milestones.length; mIdx++) {
          const ms = milestones[mIdx]!;
          const safeId = ms.id.replace(/[^a-zA-Z0-9_-]/g, '-');
          const artifactKey = `round-${job.round}/milestone-${safeId}.json`;
          const cached = this.artifacts.readJson<BuilderOutput>(job.id, artifactKey);
          if (cached && cached.status === 'READY') {
            completedIds.push(ms.id);
            summaries.push(...cached.summary);
            changes.push(...cached.changes);
            acChecks.push(...cached.acceptanceCriteria);
            valCmds.push(...cached.validationCommands);
            if (cached.roundNotes) notes.push(`[${ms.id}] ${cached.roundNotes}`);
            continue;
          }

          const { systemPrompt, userPrompt } = buildBuilderPrompts(
            this.config,
            instructions,
            specMd,
            job.round,
            feedbackSections,
            job.branch,
            designBriefMd,
            architectureMd,
            { index: mIdx, total: milestones.length, milestone: ms, completedIds: [...completedIds] },
          );

          const msResult = await runtime.run<BuilderOutput>({
            jobId: job.id,
            round: job.round,
            role: 'builder',
            model: target.model,
            capability: getCapabilityProfile('builder'),
            workspaceDir: job.worktreePath,
            systemPrompt,
            userPrompt,
            outputSchema: BUILDER_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
            validateOutput: validateBuilderOutput,
            maxSteps: target.maxSteps ?? 60,
            timeoutMs: this.config.workflow.agentTimeoutSec * 1000,
            allocatedPort: allocatedPorts.builder,
          });

          await this.recordAgentUsage(
            job,
            'build',
            'builder',
            msResult.providerId,
            msResult.model,
            msResult.usage,
          );
          this.artifacts.writeJson(job.id, artifactKey, msResult.output);

          if (msResult.output.status === 'BLOCKED') {
            this.artifacts.writeJson(job.id, 'build.json', msResult.output);
            this.artifacts.writeText(
              job.id,
              'build.md',
              renderBuildMarkdown(
                job.round,
                specJson?.title ?? job.issueTitle,
                msResult.output,
                this.redactor,
              ),
            );
            await this.escalateToHuman(
              job,
              `Builder reported BLOCKED on milestone ${ms.id}`,
              msResult.output.blockedReason ?? `Builder could not complete milestone ${ms.id}.`,
            );
            return;
          }

          completedIds.push(ms.id);
          summaries.push(...msResult.output.summary);
          changes.push(...msResult.output.changes);
          acChecks.push(...msResult.output.acceptanceCriteria);
          valCmds.push(...msResult.output.validationCommands);
          if (msResult.output.roundNotes) notes.push(`[${ms.id}] ${msResult.output.roundNotes}`);

          await this.emit(
            job,
            'milestone_completed',
            `Completed milestone ${mIdx + 1}/${milestones.length}: ${ms.id} — ${ms.title}`,
          );
        }

        finalBuildOutput = {
          status: 'READY',
          summary: summaries.slice(0, 8),
          changes: Array.from(new Set(changes)),
          acceptanceCriteria: acChecks,
          validationCommands: valCmds,
          roundNotes: notes.join('\n'),
        };
      } else {
        const allFeedback = extraCorrection ? [...feedbackSections, extraCorrection] : feedbackSections;
        const { systemPrompt, userPrompt } = buildBuilderPrompts(
          this.config,
          instructions,
          specMd,
          job.round,
          allFeedback,
          job.branch,
          designBriefMd,
          architectureMd,
        );

        const result = await runtime.run<BuilderOutput>({
          jobId: job.id,
          round: job.round,
          role: 'builder',
          model: target.model,
          capability: getCapabilityProfile('builder'),
          workspaceDir: job.worktreePath,
          systemPrompt,
          userPrompt,
          outputSchema: BUILDER_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
          validateOutput: validateBuilderOutput,
          maxSteps: target.maxSteps ?? 60,
          timeoutMs: this.config.workflow.agentTimeoutSec * 1000,
          allocatedPort: allocatedPorts.builder,
        });

        await this.recordAgentUsage(
          job,
          'build',
          'builder',
          result.providerId,
          result.model,
          result.usage,
        );
        finalBuildOutput = result.output;
      }

      const buildMd = renderBuildMarkdown(
        job.round,
        specJson?.title ?? job.issueTitle,
        finalBuildOutput,
        this.redactor,
      );
      this.artifacts.writeJson(job.id, 'build.json', finalBuildOutput);
      this.artifacts.writeText(job.id, 'build.md', buildMd);

      if (finalBuildOutput.status === 'BLOCKED') {
        await this.escalateToHuman(
          job,
          'Builder reported BLOCKED',
          finalBuildOutput.blockedReason ?? 'Builder could not complete the specification.',
        );
        return;
      }

      const clean = await jobGit.isClean(job.worktreePath);
      const commitsAhead = await jobGit.countCommitsAhead(job.worktreePath, baseRef);

      if (!clean || commitsAhead < 1) {
        const reason = !clean
          ? 'Worktree still has uncommitted changes. Stage and commit all intended files.'
          : `Branch "${job.branch}" has 0 commits ahead of ${baseRef}. Commit your changes before returning READY.`;
        if (attempt === 1) {
          extraCorrection = `### Orchestrator Pre-Gate Refusal\n${reason}`;
          continue;
        }
        await this.escalateToHuman(job, 'Builder failed pre-gate commit verification', reason);
        return;
      }

      // Orchestrator-owned push + Draft PR creation (builder NEVER has GitHub credentials!)
      await jobGit.pushJobBranch(
        job.worktreePath,
        this.config.git.remote,
        job.branch,
        this.config.git.baseBranch,
        this.config.git.branchPrefix,
      );

      let prNumber = job.prNumber;
      let prUrl = job.prUrl;
      if (!prNumber) {
        const prTitle = specJson?.title ?? job.issueTitle;
        const prBody = [
          ...(job.issueNumber !== null ? [`Closes #${job.issueNumber}`, ''] : []),
          ...(job.figmaUrl ? [`Figma Design: ${job.figmaUrl}`, ''] : []),
          '## Summary',
          ...finalBuildOutput.summary.map((s) => `- ${s}`),
          '',
          '_Opened autonomously by RicStack._',
        ].join('\n');
        const pr = await jobGitHub.createDraftPullRequest({
          title: prTitle,
          body: prBody,
          headBranch: job.branch,
          baseBranch: this.config.git.baseBranch,
        });
        prNumber = pr.number;
        prUrl = pr.url;
      }

      const headSha = await jobGit.getHeadSha(job.worktreePath);
      await this.store.upsertRound({
        jobId: job.id,
        round: job.round,
        commitSha: headSha,
        gateVerdict: null,
        gateDurationMs: null,
        createdAt: nowIso(),
        completedAt: null,
      });

      const next = await this.store.transitionJob(
        job.id,
        'gate',
        { prNumber, prUrl, errorMessage: null },
        `Build round ${job.round} READY (${headSha.slice(0, 7)}), PR #${prNumber}`,
      );
      this.eventBus.emitJobUpdated(next);
      return;
    }
  }

  private async runGateStage(job: JobRecord): Promise<void> {
    const result = await this.gate.runGate(job.worktreePath, this.config, { mergeSync: false });
    const checksMd = renderGateMarkdown(result, this.redactor);
    const { fullLog: _omitted, ...structuredGate } = result;
    this.artifacts.writeJson(job.id, `round-${job.round}/checks.json`, structuredGate);
    this.artifacts.writeText(job.id, `round-${job.round}/checks.md`, checksMd);
    this.artifacts.writeText(job.id, `round-${job.round}/checks.log`, result.fullLog);

    await this.store.upsertRound({
      jobId: job.id,
      round: job.round,
      commitSha: result.commitSha,
      gateVerdict: result.verdict,
      gateDurationMs: result.durationMs,
      createdAt: nowIso(),
      completedAt: result.verdict === 'FAIL' ? nowIso() : null,
    });

    if (result.verdict === 'PASS') {
      const reviewerNames = Object.keys(job.routing?.reviewers ?? {});
      const pendingReviews: Record<string, 'pending'> = {};
      for (const name of reviewerNames) {
        pendingReviews[name] = 'pending';
      }
      const next = await this.store.transitionJob(
        job.id,
        'review',
        {
          lastGateVerdict: 'PASS',
          lastGateCommitSha: result.commitSha,
          reviews: pendingReviews,
          errorMessage: null,
        },
        `Gate PASS for round ${job.round} (${result.commitSha.slice(0, 7)})`,
      );
      this.eventBus.emitJobUpdated(next);
      return;
    }

    if (job.round >= job.roundLimit) {
      await this.escalateToHuman(
        job,
        `Deterministic gate failed on final round (${job.round}/${job.roundLimit})`,
        `See artifact round-${job.round}/checks.md. Protected path violations: ${result.protectedViolations.join(', ') || 'none'}.`,
      );
      return;
    }

    const nextRound = job.round + 1;
    await this.store.upsertRound({
      jobId: job.id,
      round: nextRound,
      commitSha: null,
      gateVerdict: null,
      gateDurationMs: null,
      createdAt: nowIso(),
      completedAt: null,
    });

    const next = await this.store.transitionJob(
      job.id,
      'build',
      {
        round: nextRound,
        lastGateVerdict: 'FAIL',
        lastGateCommitSha: result.commitSha,
        reviews: {},
        errorMessage: null,
      },
      `Gate FAIL on round ${job.round}; returning feedback to builder for round ${nextRound}`,
    );
    this.eventBus.emitJobUpdated(next);
  }

  private async runReviewStage(job: JobRecord): Promise<void> {
    const reviewersMap = job.routing?.reviewers ?? {};
    const reviewerNames = Object.keys(reviewersMap);
    const jobGit = this.getGitForJob(job);
    const headSha = await jobGit.getHeadSha(job.worktreePath);

    if (job.lastGateVerdict !== 'PASS' || job.lastGateCommitSha !== headSha) {
      throw new Error(
        `Safety guard: refusing to run reviewers for ${job.id}; gate has not passed for HEAD ${headSha.slice(0, 7)}`,
      );
    }

    const baseRef = `${this.config.git.remote}/${this.config.git.baseBranch}`;
    const [commitLog, diffText] = await Promise.all([
      jobGit.getCommitLog(job.worktreePath, baseRef),
      jobGit.getDiffText(job.worktreePath, baseRef),
    ]);

    const specMd = this.artifacts.readText(job.id, 'spec.md') ?? '';
    const buildMd = this.artifacts.readText(job.id, 'build.md') ?? '';
    const designBriefMd = this.artifacts.readText(job.id, 'design-brief.md');
    const architectureMd = this.artifacts.readText(job.id, 'architecture.md');
    const instructions = this.readProjectInstructions(job.worktreePath);
    const existingReviews = await this.store.listReviews(job.id, job.round);
    const completedByLens = new Map(
      existingReviews.filter((r) => r.commitSha === headSha).map((r) => [r.reviewer, r]),
    );
    const allocatedPorts = this.ports.allocate(job.sequence);

    // Capture visual preview screenshots & load Figma screenshot once when UI/UX reviewers run
    const visualReviewImages: ProviderImageAttachment[] = [];
    let visualPreviewNote = '';
    const hasVisualReviewer = reviewerNames.some((r) => r === 'ui' || r === 'ux');
    if (hasVisualReviewer) {
      const figmaPng = this.artifacts.readBinary(job.id, 'figma-screenshot.png');
      if (figmaPng) {
        visualReviewImages.push({
          mimeType: 'image/png',
          base64: figmaPng.toString('base64'),
          label: 'Target Figma Design Screenshot',
        });
      }
      if (this.config.checks.preview?.command) {
        const preview = await captureVisualPreview({
          worktreeDir: job.worktreePath,
          preview: this.config.checks.preview,
          port: allocatedPorts.reviewerUi,
          redactor: this.redactor,
        });
        this.artifacts.writeJson(job.id, `round-${job.round}/preview.json`, {
          available: preview.available,
          url: preview.url,
          consoleErrors: preview.consoleErrors,
          pageErrors: preview.pageErrors,
          screenshots: preview.screenshots.map((s) => ({
            name: s.name,
            route: s.route,
            viewport: s.viewport,
          })),
          ...(preview.note ? { note: preview.note } : {}),
        });
        for (const shot of preview.screenshots) {
          this.artifacts.writeBinary(
            job.id,
            `round-${job.round}/${shot.name}`,
            Buffer.from(shot.base64, 'base64'),
          );
          visualReviewImages.push({
            mimeType: shot.mimeType,
            base64: shot.base64,
            label: `Built App Preview (${shot.name} @ ${shot.viewport.width}x${shot.viewport.height})`,
          });
        }
        if (preview.consoleErrors.length > 0 || preview.pageErrors.length > 0) {
          visualPreviewNote = `\n\n## Live Browser Preview Errors\nConsole errors: ${preview.consoleErrors.join('; ') || 'none'}\nPage errors: ${preview.pageErrors.join('; ') || 'none'}`;
        }
      }
    }

    const currentVerdicts: Record<string, 'PASS' | 'CHANGES' | 'pending'> = { ...job.reviews };

    const runReviewer = async (lens: string): Promise<void> => {
        const already = completedByLens.get(lens);
        if (already) {
          currentVerdicts[lens] = already.verdict;
          return;
        }

        const role = `reviewer-${lens}` as AgentRole;
        const target = await this.resolveDispatchTarget(job, role, reviewersMap[lens]!);
        const runtime = this.runtimes.get(target.runtime);
        const prevReviewMd =
          job.round > 1
            ? this.artifacts.readText(job.id, `round-${job.round - 1}/review-${lens}.md`)
            : null;

        const { systemPrompt, userPrompt } = buildReviewerPrompts(
          lens,
          this.config,
          instructions,
          specMd,
          buildMd,
          commitLog,
          diffText,
          prevReviewMd,
          designBriefMd,
          architectureMd,
        );

        const port =
          lens === 'ux'
            ? allocatedPorts.reviewerUx
            : lens === 'ui'
              ? allocatedPorts.reviewerUi
              : undefined;

        const isVisualLens = lens === 'ui' || lens === 'ux';
        const res = await runtime.run<ReviewOutput>({
          jobId: job.id,
          round: job.round,
          role,
          model: target.model,
          capability: getCapabilityProfile(role),
          workspaceDir: job.worktreePath,
          systemPrompt,
          userPrompt: isVisualLens && visualPreviewNote ? `${userPrompt}${visualPreviewNote}` : userPrompt,
          ...(isVisualLens && visualReviewImages.length > 0 ? { images: visualReviewImages } : {}),
          outputSchema: REVIEW_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
          validateOutput: validateReviewOutput,
          maxSteps: target.maxSteps ?? 16,
          timeoutMs: this.config.workflow.agentTimeoutSec * 1000,
          allocatedPort: port,
        });

        await this.recordAgentUsage(job, 'review', role, res.providerId, res.model, res.usage);

        const reviewMd = renderReviewMarkdown(lens, target.model, headSha, res.output, this.redactor);
        this.artifacts.writeJson(job.id, `round-${job.round}/review-${lens}.json`, res.output);
        this.artifacts.writeText(job.id, `round-${job.round}/review-${lens}.md`, reviewMd);

        await this.store.saveReview({
          jobId: job.id,
          round: job.round,
          reviewer: lens,
          model: target.model,
          commitSha: headSha,
          verdict: res.output.verdict,
          summary: res.output.summary,
          findingsCount: res.output.findings.filter((f) => f.severity === 'blocking').length,
          createdAt: nowIso(),
        });

        currentVerdicts[lens] = res.output.verdict;
        const updated = await this.store.updateJob(job.id, { reviews: { ...currentVerdicts } });
        await this.emit(updated, 'review_completed', `Reviewer "${lens}" returned ${res.output.verdict}`);
    };

    // Run reviewers in parallel; retry a failing reviewer once. Finished reviews are saved per
    // commit, so if one still fails, a later attempt only re-runs the reviewers that failed.
    const outcomes = await Promise.allSettled(
      reviewerNames.map(async (lens) => {
        let lastErr: unknown;
        for (let attempt = 1; attempt <= REVIEWER_ATTEMPTS; attempt++) {
          try {
            await runReviewer(lens);
            return;
          } catch (err) {
            lastErr = err;
            if (detectRateLimit(err)) break; // retrying now would hit the same limit
            if (attempt < REVIEWER_ATTEMPTS) {
              await this.emit(
                job,
                'reviewer_retry',
                `Reviewer "${lens}" failed (attempt ${attempt}/${REVIEWER_ATTEMPTS}): ${this.redactor.redact((err as Error).message)}`,
              );
            }
          }
        }
        throw lastErr;
      }),
    );
    const failedReviewers = reviewerNames.filter((_, i) => outcomes[i]!.status === 'rejected');
    if (failedReviewers.length > 0) {
      // If any reviewer hit a usage limit, pause the job until the latest reset among them.
      const limits = outcomes
        .filter((o): o is PromiseRejectedResult => o.status === 'rejected')
        .map((o) => ({ reason: o.reason as Error, info: detectRateLimit(o.reason) }))
        .filter((l) => l.info !== null);
      if (limits.length > 0) {
        const resets = limits.map((l) => l.info!.resetAt?.getTime() ?? 0);
        const latestReset = Math.max(...resets);
        throw new RateLimitError(
          `Reviewer usage limit reached: ${limits.map((l) => l.reason.message).join('; ')}`,
          latestReset > 0 ? new Date(latestReset) : null,
        );
      }
      const reasons = failedReviewers.map((lens) => {
        const outcome = outcomes[reviewerNames.indexOf(lens)] as PromiseRejectedResult;
        return `${lens}: ${(outcome.reason as Error)?.message ?? String(outcome.reason)}`;
      });
      throw new Error(`Reviewer(s) failed after ${REVIEWER_ATTEMPTS} attempts — ${reasons.join('; ')}`);
    }

    const requestedChanges = reviewerNames.filter((r) => currentVerdicts[r] !== 'PASS');

    await this.store.upsertRound({
      jobId: job.id,
      round: job.round,
      commitSha: headSha,
      gateVerdict: 'PASS',
      gateDurationMs: null,
      createdAt: nowIso(),
      completedAt: nowIso(),
    });

    if (requestedChanges.length === 0) {
      const next = await this.store.transitionJob(
        job.id,
        'approve',
        { reviews: currentVerdicts, errorMessage: null },
        `All reviewers PASSED round ${job.round} (${reviewerNames.join(', ')})`,
      );
      this.eventBus.emitJobUpdated(next);
      return;
    }

    if (job.round >= job.roundLimit) {
      await this.escalateToHuman(
        job,
        `Review rounds exhausted (${job.round}/${job.roundLimit})`,
        `Outstanding CHANGES requested by: ${requestedChanges.join(', ')}. See round-${job.round}/review-*.md.`,
      );
      return;
    }

    const nextRound = job.round + 1;
    await this.store.upsertRound({
      jobId: job.id,
      round: nextRound,
      commitSha: null,
      gateVerdict: null,
      gateDurationMs: null,
      createdAt: nowIso(),
      completedAt: null,
    });

    const next = await this.store.transitionJob(
      job.id,
      'build',
      { round: nextRound, lastGateVerdict: null, reviews: {}, errorMessage: null },
      `Review CHANGES from [${requestedChanges.join(', ')}]; starting builder round ${nextRound}`,
    );
    this.eventBus.emitJobUpdated(next);
  }

  private async runApproveStage(job: JobRecord): Promise<void> {
    const baseRef = `${this.config.git.remote}/${this.config.git.baseBranch}`;
    const jobGit = this.getGitForJob(job);
    const [commitLog, diffText, diffFiles] = await Promise.all([
      jobGit.getCommitLog(job.worktreePath, baseRef),
      jobGit.getDiffText(job.worktreePath, baseRef),
      jobGit.getDiffFiles(job.worktreePath, baseRef),
    ]);

    const intakeMd = this.artifacts.readText(job.id, 'intake.md') ?? '';
    const specMd = this.artifacts.readText(job.id, 'spec.md') ?? '';
    const buildMd = this.artifacts.readText(job.id, 'build.md') ?? '';
    const checksMd = this.artifacts.readText(job.id, `round-${job.round}/checks.md`) ?? '';
    const instructions = this.readProjectInstructions(job.worktreePath);

    const reviewerNames = Object.keys(job.routing?.reviewers ?? {});
    const reviewsSummary = reviewerNames
      .map((r) => `### Reviewer: ${r}\n${this.artifacts.readText(job.id, `round-${job.round}/review-${r}.md`) ?? ''}`)
      .join('\n\n');

    const { systemPrompt, userPrompt } = buildApproverPrompts(
      this.config,
      instructions,
      intakeMd,
      specMd,
      buildMd,
      checksMd,
      reviewsSummary,
      commitLog,
      diffText,
    );

    const target = await this.resolveDispatchTarget(
      job,
      'approver',
      job.routing?.defaults.approver ?? this.config.routing.defaults.approver,
    );
    const runtime = this.runtimes.get(target.runtime);
    const res = await runtime.run<ApproverOutput>({
      jobId: job.id,
      round: job.round,
      role: 'approver',
      model: target.model,
      capability: getCapabilityProfile('approver'),
      workspaceDir: job.worktreePath,
      systemPrompt,
      userPrompt,
      outputSchema: APPROVER_OUTPUT_SCHEMA as unknown as Record<string, unknown>,
      validateOutput: validateApproverOutput,
      maxSteps: target.maxSteps ?? 16,
      timeoutMs: this.config.workflow.agentTimeoutSec * 1000,
    });

    await this.recordAgentUsage(job, 'approve', 'approver', res.providerId, res.model, res.usage);

    let finalDecision: ApproverOutput = res.output;

    const policy = evaluateEscalationPolicy(
      diffFiles.map((f) => f.path),
      job.routing?.surfaces ?? [],
      this.config,
    );

    if (finalDecision.decision === 'APPROVE' && (policy.forceEscalate || !this.config.workflow.autoMergeApproved)) {
      const overrideReasons = [...policy.reasons];
      if (!this.config.workflow.autoMergeApproved) {
        overrideReasons.push('Repository configuration has workflow.autoMergeApproved=false.');
      }
      finalDecision = {
        ...finalDecision,
        decision: 'ESCALATE',
        summary: [...finalDecision.summary, 'Escalated by deterministic repository policy.'],
        humanQuestion: `${overrideReasons.join(' ')} Please review and merge PR #${job.prNumber ?? ''} if approved.`,
        filesToInspect: diffFiles.map((f) => f.path),
      };
    }

    const decisionMd = renderDecisionMarkdown(finalDecision, this.redactor);
    this.artifacts.writeJson(job.id, 'decision.json', finalDecision);
    this.artifacts.writeText(job.id, 'decision.md', decisionMd);

    if (finalDecision.decision === 'APPROVE') {
      if (this.config.workflow.approvalCheckpoints.beforeDelivery) {
        if (job.prNumber) {
          await this.github.markPullRequestReady(job.prNumber);
        }
        const waiting = await this.store.transitionJob(
          job.id,
          'awaiting_approval',
          { pendingCheckpoint: 'delivery', errorMessage: null },
          'Approver passed; awaiting final human delivery approval',
        );
        this.eventBus.emitJobUpdated(waiting);
        await this.notifier?.requestHumanApproval(
          waiting,
          'delivery',
          finalDecision.summary,
          finalDecision.rationale,
        );
        return;
      }

      const next = await this.store.transitionJob(
        job.id,
        'merging',
        { pendingCheckpoint: null, errorMessage: null },
        'Approver decided APPROVE; starting base sync and pre-merge gate',
      );
      this.eventBus.emitJobUpdated(next);
      return;
    }

    await this.publishEscalation(job, decisionMd, 'Approver decided ESCALATE', finalDecision.summary);
  }

  private async runMergeStage(job: JobRecord): Promise<void> {
    if (!job.prNumber) {
      await this.escalateToHuman(job, 'Missing PR for merge', 'No pull request is associated with this job.');
      return;
    }

    const jobGit = this.getGitForJob(job);
    const jobGitHub = this.getGitHubForJob(job);
    const pr = await jobGitHub.getPullRequest(job.prNumber);
    if (pr.state === 'merged') {
      await jobGit.removeWorktree(job.worktreePath, job.branch);
      const done = await this.store.transitionJob(
        job.id,
        'merged',
        { pendingCheckpoint: null },
        `PR #${job.prNumber} already merged`,
      );
      this.eventBus.emitJobUpdated(done);
      await this.notifier?.notifyDelivered(done);
      return;
    }

    const preSyncSha = await jobGit.getHeadSha(job.worktreePath);
    const requiredReviewers = Object.keys(job.routing?.reviewers ?? {});
    const roundReviews = await this.store.listReviews(job.id, job.round);
    const passingMap = new Map(
      roundReviews.filter((r) => r.verdict === 'PASS' && r.commitSha === preSyncSha).map((r) => [r.reviewer, r]),
    );
    const missingPass = requiredReviewers.filter((r) => !passingMap.has(r));
    if (missingPass.length > 0) {
      await this.escalateToHuman(
        job,
        'Pre-merge review verification failed',
        `Missing PASS review(s) for commit ${preSyncSha.slice(0, 7)}: ${missingPass.join(', ')}`,
      );
      return;
    }

    const syncRes = await jobGit.syncWithBase(
      job.worktreePath,
      this.config.git.remote,
      this.config.git.baseBranch,
    );
    if (!syncRes.ok) {
      await this.escalateToHuman(
        job,
        `Merge conflict with ${this.config.git.baseBranch}`,
        `Branch "${job.branch}" conflicts with ${this.config.git.baseBranch}:\n\n\`\`\`\n${syncRes.conflictOutput}\n\`\`\``,
      );
      return;
    }

    const mergeGate = await this.gate.runGate(job.worktreePath, this.config, { mergeSync: true });
    const { fullLog: _mergeOmitted, ...structuredMergeGate } = mergeGate;
    this.artifacts.writeJson(job.id, `round-${job.round}/merge-checks.json`, structuredMergeGate);
    this.artifacts.writeText(
      job.id,
      `round-${job.round}/merge-checks.md`,
      renderGateMarkdown(mergeGate, this.redactor),
    );
    this.artifacts.writeText(job.id, `round-${job.round}/merge-checks.log`, mergeGate.fullLog);

    if (mergeGate.verdict !== 'PASS') {
      await this.escalateToHuman(
        job,
        `Pre-merge gate failed after syncing with ${this.config.git.baseBranch}`,
        `See round-${job.round}/merge-checks.md. Protected path violations: ${mergeGate.protectedViolations.join(', ') || 'none'}.`,
      );
      return;
    }

    try {
      await jobGit.pushJobBranch(
        job.worktreePath,
        this.config.git.remote,
        job.branch,
        this.config.git.baseBranch,
        this.config.git.branchPrefix,
      );
      const finalSha = await jobGit.getHeadSha(job.worktreePath);
      await jobGitHub.markPullRequestReady(job.prNumber);
      await jobGitHub.mergePullRequest(job.prNumber, this.config.git.mergeMethod, finalSha);
    } catch (err) {
      await this.escalateToHuman(
        job,
        'GitHub PR merge failed',
        this.redactor.redact((err as Error).message),
      );
      return;
    }

    if (this.config.git.deleteBranchOnMerge) {
      await jobGit.deleteRemoteBranch(
        this.config.git.remote,
        job.branch,
        this.config.git.baseBranch,
        this.config.git.branchPrefix,
      );
    }

    await jobGit.removeWorktree(job.worktreePath, job.branch);
    const merged = await this.store.transitionJob(
      job.id,
      'merged',
      {
        lastGateVerdict: 'PASS',
        lastGateCommitSha: mergeGate.commitSha,
        pendingCheckpoint: null,
        errorMessage: null,
      },
      `Merged PR #${job.prNumber} via ${this.config.git.mergeMethod}`,
    );
    this.eventBus.emitJobUpdated(merged);
    await this.notifier?.notifyDelivered(merged);
  }

  private async escalateToHuman(job: JobRecord, title: string, details: string): Promise<void> {
    const decision: ApproverOutput = {
      decision: 'ESCALATE',
      summary: [title],
      rationale: details,
      acceptanceCriteriaChecks: [],
      humanQuestion: details,
    };
    const decisionMd = renderDecisionMarkdown(decision, this.redactor);
    this.artifacts.writeJson(job.id, 'decision.json', decision);
    this.artifacts.writeText(job.id, 'decision.md', decisionMd);
    await this.publishEscalation(job, decisionMd, title, [title]);
  }

  private async publishEscalation(
    job: JobRecord,
    decisionMd: string,
    reasonSummary: string,
    summaryBullets: string[] = [reasonSummary],
  ): Promise<void> {
    const jobGitHub = this.getGitHubForJob(job);
    const body = `### RicStack: Human Decision Needed\n\n${decisionMd.split('\n\n').slice(1).join('\n\n')}`;
    const key = `escalate-${job.id}-r${job.round}`;
    if (job.prNumber) {
      await jobGitHub.markPullRequestReady(job.prNumber);
      await jobGitHub.commentOnPullRequest(job.prNumber, body, key);
    } else if (job.issueNumber !== null) {
      await jobGitHub.commentOnIssue(job.issueNumber, body, key);
    }
    if (job.issueNumber !== null) {
      await jobGitHub.addLabels(job.issueNumber, [this.config.github.labels.needsHuman]);
    }

    const next = await this.store.transitionJob(
      job.id,
      'needs_human',
      { pendingCheckpoint: 'escalation', errorMessage: null },
      `Escalated to human: ${reasonSummary}`,
    );
    this.eventBus.emitJobUpdated(next);

    if (this.config.workflow.approvalCheckpoints.onEscalation) {
      await this.notifier?.requestHumanApproval(next, 'escalation', summaryBullets, decisionMd);
    }
  }

  async resolveApprovalByToken(
    rawToken: string,
    decision: HumanApprovalAction,
    comment?: string,
  ): Promise<JobRecord> {
    if (!this.notifier) {
      throw new Error('Notifier/ApprovalTokenService is not configured on this orchestrator');
    }
    const consumed = await this.notifier.tokenService.consumeToken(rawToken, decision, comment ?? null);
    if (!consumed) {
      throw new Error('Approval token is invalid, expired, or has already been used');
    }
    const actor = consumed.recipientEmail ?? 'email-approver';
    return this.resolveApprovalForJob(consumed.jobId, decision, actor, comment);
  }

  async resolveApprovalForJob(
    idOrIssue: string | number,
    decision: HumanApprovalAction,
    actor: string,
    comment?: string,
  ): Promise<JobRecord> {
    const job = await this.store.getJob(idOrIssue);
    if (!job) throw new Error(`Job not found: ${idOrIssue}`);
    if (job.stage !== 'awaiting_approval' && job.stage !== 'needs_human') {
      throw new Error(`Job ${job.id} is in stage "${job.stage}", not awaiting approval`);
    }

    const checkpoint = job.pendingCheckpoint ?? (job.stage === 'needs_human' ? 'escalation' : 'plan');

    if (decision === 'reject') {
      return this.rejectJob(job.id, actor, comment?.trim() || `Rejected at ${checkpoint} checkpoint`);
    }

    if (decision === 'changes') {
      const feedback = comment?.trim() || `Requested changes at ${checkpoint} checkpoint.`;
      return this.submitHumanFeedback(job.id, actor, feedback);
    }

    // decision === 'approve'
    if (checkpoint === 'plan') {
      const nextRound = Math.max(1, job.round + 1);
      await this.store.upsertRound({
        jobId: job.id,
        round: nextRound,
        commitSha: null,
        gateVerdict: null,
        gateDurationMs: null,
        createdAt: nowIso(),
        completedAt: null,
      });
      const updated = await this.store.transitionJob(
        job.id,
        'build',
        {
          round: nextRound,
          pendingCheckpoint: null,
          lastGateVerdict: null,
          reviews: {},
          errorMessage: null,
        },
        `Plan approved by ${actor}; starting build round ${nextRound}`,
      );
      this.eventBus.emitJobUpdated(updated);
      return updated;
    }

    // checkpoint === 'delivery' | 'escalation' -> proceed to orchestrator merge stage
    if (job.issueNumber !== null) {
      await this.github.removeLabel(job.issueNumber, this.config.github.labels.needsHuman);
    }
    const updated = await this.store.transitionJob(
      job.id,
      'merging',
      { pendingCheckpoint: null, errorMessage: null },
      `${checkpoint} approved by ${actor}; starting base sync, pre-merge gate, and delivery`,
    );
    this.eventBus.emitJobUpdated(updated);
    return updated;
  }

  async submitHumanFeedback(idOrIssue: string | number, author: string, feedbackText: string): Promise<JobRecord> {
    const job = await this.store.getJob(idOrIssue);
    if (!job) throw new Error(`Job not found: ${idOrIssue}`);
    if (job.stage !== 'needs_human' && job.stage !== 'awaiting_approval') {
      throw new Error(`Job ${job.id} is in stage "${job.stage}", expected "needs_human" or "awaiting_approval"`);
    }
    if (!feedbackText.trim()) {
      throw new Error('Feedback text cannot be empty');
    }

    const { index, filename } = this.artifacts.nextIndexedArtifact(job.id, 'feedback', '.md');
    this.artifacts.writeText(
      job.id,
      filename,
      renderFeedbackMarkdown(index, author, feedbackText, this.redactor),
    );

    if (job.issueNumber !== null) {
      await this.github.removeLabel(job.issueNumber, this.config.github.labels.needsHuman);
    }
    const nextRound = job.round + 1;
    const nextRoundLimit = job.round + this.config.workflow.maxRounds;

    await this.store.upsertRound({
      jobId: job.id,
      round: nextRound,
      commitSha: null,
      gateVerdict: null,
      gateDurationMs: null,
      createdAt: nowIso(),
      completedAt: null,
    });

    const updated = await this.store.transitionJob(
      job.id,
      'build',
      {
        round: nextRound,
        roundLimit: nextRoundLimit,
        pendingCheckpoint: null,
        lastGateVerdict: null,
        reviews: {},
        errorMessage: null,
      },
      `Received human feedback (${filename}); starting build round ${nextRound} (new limit: ${nextRoundLimit})`,
    );
    this.eventBus.emitJobUpdated(updated);
    return updated;
  }

  async rejectJob(idOrIssue: string | number, author: string, reason: string): Promise<JobRecord> {
    const job = await this.store.getJob(idOrIssue);
    if (!job) throw new Error(`Job not found: ${idOrIssue}`);
    if (!isWaitingStage(job.stage)) {
      throw new Error(
        `Job ${job.id} is in stage "${job.stage}", only waiting jobs (needs_info, needs_human, awaiting_approval) can be rejected`,
      );
    }
    if (!reason.trim()) {
      throw new Error('Rejection reason cannot be empty');
    }

    this.artifacts.writeText(
      job.id,
      'rejection.md',
      `REJECTED\n\nBy ${author} while in stage ${job.stage}.\n\n${this.redactor.redact(reason.trim())}\n`,
    );

    if (job.issueNumber !== null) {
      await this.github.commentOnIssue(
        job.issueNumber,
        `### RicStack: Job Rejected\n\n${reason.trim()}`,
        `reject-${job.id}`,
      );
      await this.github.removeLabel(job.issueNumber, this.config.github.labels.queue);
      await this.github.removeLabel(
        job.issueNumber,
        job.stage === 'needs_info'
          ? this.config.github.labels.needsInfo
          : this.config.github.labels.needsHuman,
      );
    }

    if (job.prNumber) {
      await this.github.closePullRequest(job.prNumber);
      await this.git.deleteRemoteBranch(
        this.config.git.remote,
        job.branch,
        this.config.git.baseBranch,
        this.config.git.branchPrefix,
      );
    }

    await this.git.removeWorktree(job.worktreePath, job.branch);
    const updated = await this.store.transitionJob(
      job.id,
      'rejected',
      { pendingCheckpoint: null, errorMessage: null },
      `Rejected by ${author}: ${reason.trim()}`,
    );
    this.eventBus.emitJobUpdated(updated);
    await this.notifier?.notifyRejected(updated, reason.trim());
    return updated;
  }
}
