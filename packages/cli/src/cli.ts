import fs from 'node:fs';
import type { JobRecord } from '@ricstack/core';
import { GitManager } from '@ricstack/execution';
import { runDoctor } from './doctor.js';
import { createLiveOrchestrator, resolveAndOpenWorkspace } from './factory.js';
import { initProject } from './installer.js';

function parseArgs(argv: string[]): { command: string; positional: string[]; flags: Record<string, string | boolean> } {
  const command = argv[0] ?? 'help';
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 1; i < argv.length; i++) {
    const token = argv[i]!;
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      if (eq !== -1) {
        flags[token.slice(2, eq)] = token.slice(eq + 1);
      } else {
        const key = token.slice(2);
        const next = argv[i + 1];
        if (next && !next.startsWith('--')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(token);
    }
  }

  return { command, positional, flags };
}

function formatJobsTable(jobs: JobRecord[]): string {
  if (jobs.length === 0) return 'No jobs found.';
  const rows: string[][] = [['JOB', 'SOURCE', 'STAGE', 'ROUND', 'PR', 'COST', 'TITLE']];
  for (const j of jobs) {
    rows.push([
      j.id,
      j.issueNumber !== null ? `#${j.issueNumber}` : 'idea',
      j.stage,
      `${j.round}/${j.roundLimit}`,
      j.prNumber ? `#${j.prNumber}` : '-',
      `$${j.costUsd.toFixed(4)}`,
      j.issueTitle.slice(0, 48),
    ]);
  }
  const widths = rows[0]!.map((_, col) => Math.max(...rows.map((r) => r[col]!.length)));
  return rows.map((r) => r.map((c, idx) => c.padEnd(widths[idx]!)).join('  ').trimEnd()).join('\n');
}

function printHelp(): void {
  console.log(`RicStack — Autonomous AI Software Factory CLI

Usage:
  ricstack init [--repo <path>] [--force] [--create-labels]
  ricstack doctor [--repo <path>] [--run-checks]
  ricstack submit --title "<title>" --idea "<idea>" [--figma <url>] [--email <addr>] [--repo-mode existing|create] [--target-repo <owner/name>] [--run] [--repo <path>]
  ricstack queue [--repo <path>]
  ricstack run [--repo <path>] [--issue <number>] [--concurrency <n>]
  ricstack status [job-id-or-issue] [--repo <path>]
  ricstack approve <job-id-or-issue> [--comment "<text>"] [--run] [--repo <path>]
  ricstack feedback <job-id-or-issue> --message "<text>" [--repo <path>]
  ricstack reject <job-id-or-issue> --reason "<text>" [--repo <path>]
  ricstack remove <job-id-or-issue> [--repo <path>]
  ricstack dashboard [--repo <path>] [--port <port>]
`);
}

export type DashboardLauncher = (options: { repoRoot: string; port: number }) => Promise<void>;

async function openWorkspaceWithRecall(repoRoot: string) {
  const { workspace, resolved } = await resolveAndOpenWorkspace(repoRoot);
  if (resolved.recalled) {
    console.error(
      `[ricstack] No .ricstack/config.yaml in "${resolved.requestedPath}" — recalled last repository: ${workspace.repoRoot}`,
    );
  }
  return workspace;
}

export async function runCli(
  argv: string[],
  deps: { launchDashboard?: DashboardLauncher } = {},
): Promise<number> {
  const { command, positional, flags } = parseArgs(argv);
  const repoRoot = typeof flags.repo === 'string' ? flags.repo : process.cwd();

  if (command === 'help' || command === '--help' || command === '-h') {
    printHelp();
    return 0;
  }

  if (command === 'init') {
    const res = await initProject({
      repoRoot,
      force: Boolean(flags.force),
      createLabels: Boolean(flags['create-labels']),
      githubToken: process.env.GITHUB_TOKEN,
    });
    console.log(`Initialized RicStack in ${repoRoot}`);
    console.log(`  Config:       ${res.configPath}`);
    console.log(`  Instructions: ${res.instructionsPath}`);
    console.log(`  .gitignore:   ${res.gitignoreUpdated ? 'updated' : 'already configured'}`);
    console.log(`  Labels:       ${res.labelsCreated ? 'created/verified on GitHub' : 'skipped (pass --create-labels with GITHUB_TOKEN)'}`);
    return 0;
  }

  if (command === 'doctor') {
    const report = await runDoctor(repoRoot, { runChecks: Boolean(flags['run-checks']) });
    for (const check of report.checks) {
      console.log(`[${check.ok ? 'PASS' : 'FAIL'}] ${check.name}: ${check.detail}`);
    }
    return report.ok ? 0 : 1;
  }

  if (command === 'status') {
    const ws = await openWorkspaceWithRecall(repoRoot);
    try {
      const target = positional[0];
      if (target) {
        const job = await ws.store.getJob(target);
        if (!job) {
          console.error(`Job not found: ${target}`);
          return 1;
        }
        console.log(JSON.stringify(job, null, 2));
        console.log('\nArtifacts:', ws.artifacts.listArtifacts(job.id).join(', ') || '(none)');
      } else {
        const jobs = await ws.store.listJobs();
        console.log(formatJobsTable(jobs));
      }
      return 0;
    } finally {
      await ws.store.close();
    }
  }

  if (command === 'submit') {
    const title = typeof flags.title === 'string' ? flags.title : '';
    const idea = typeof flags.idea === 'string' ? flags.idea : '';
    if (!title || !idea) {
      console.error('Usage: ricstack submit --title "<title>" --idea "<idea>" [--figma <url>] [--email <addr>]');
      return 1;
    }
    const ws = await openWorkspaceWithRecall(repoRoot);
    try {
      const orch = await createLiveOrchestrator(ws);
      orch.eventBus.onEvent((ev) => {
        console.log(`[${ev.jobId}] (${ev.stage} r${ev.round}) ${ev.message}`);
      });
      const targetRepoRaw = typeof flags['target-repo'] === 'string' ? flags['target-repo'] : undefined;
      const [targetRepoOwner, targetRepoName] =
        targetRepoRaw && targetRepoRaw.includes('/')
          ? targetRepoRaw.split('/', 2)
          : [undefined, targetRepoRaw];
      const input = {
        title,
        idea,
        ...(typeof flags.figma === 'string' ? { figmaUrl: flags.figma } : {}),
        ...(typeof flags.email === 'string' ? { requesterEmail: flags.email } : {}),
        ...(flags['repo-mode'] === 'create' || flags['repo-mode'] === 'existing'
          ? { repoMode: flags['repo-mode'] as 'create' | 'existing' }
          : {}),
        ...(targetRepoOwner ? { targetRepoOwner } : {}),
        ...(targetRepoName ? { targetRepoName } : {}),
      };
      const job = flags.run ? await orch.submitAndRunIdea(input) : await orch.submitIdea(input);
      console.log(formatJobsTable([job]));
      return 0;
    } finally {
      await ws.store.close();
    }
  }

  if (command === 'approve') {
    const target = positional[0];
    if (!target) {
      console.error('Usage: ricstack approve <job-id-or-issue> [--comment "<text>"] [--run]');
      return 1;
    }
    const ws = await openWorkspaceWithRecall(repoRoot);
    try {
      const orch = await createLiveOrchestrator(ws);
      const actor = await orch.github.getOperatorLogin();
      const comment = typeof flags.comment === 'string' ? flags.comment : undefined;
      const updated = await orch.resolveApprovalForJob(target, 'approve', actor, comment);
      const finalJob = flags.run ? await orch.driveJob(updated.id) : updated;
      console.log(formatJobsTable([finalJob]));
      return 0;
    } finally {
      await ws.store.close();
    }
  }

  if (command === 'queue') {
    const ws = await openWorkspaceWithRecall(repoRoot);
    try {
      const orch = await createLiveOrchestrator(ws);
      const items = await orch.planQueue();
      if (items.length === 0) {
        console.log('Queue is empty.');
      } else {
        for (const item of items) {
          console.log(`${item.action.padEnd(6)}  #${String(item.issueNumber).padEnd(5)}  ${(item.jobId ?? '-').padEnd(28)}  ${item.stage.padEnd(12)}  ${item.note}`);
        }
      }
      return 0;
    } finally {
      await ws.store.close();
    }
  }

  if (command === 'run') {
    const ws = await openWorkspaceWithRecall(repoRoot);
    try {
      const orch = await createLiveOrchestrator(ws);
      orch.eventBus.onEvent((ev) => {
        console.log(`[${ev.jobId}] (${ev.stage} r${ev.round}) ${ev.message}`);
      });

      const printCountdown = (resumeAt: Date, remainingMs: number, jobIds: string[]) => {
        console.log(
          `⏸  Model usage limit reached (${jobIds.join(', ') || 'job'}). ` +
            `Resuming in ${formatCountdown(remainingMs)} at ${resumeAt.toLocaleTimeString()}…`,
        );
      };

      if (typeof flags.issue === 'string') {
        let job = await orch.runIssue(Number(flags.issue));
        // Wait out usage limits and resume, counting down once a minute.
        while (job.pausedUntil && Date.parse(job.pausedUntil) > Date.now()) {
          const resumeAt = new Date(job.pausedUntil);
          const remainingMs = resumeAt.getTime() - Date.now();
          printCountdown(resumeAt, remainingMs, [job.id]);
          await new Promise((r) => setTimeout(r, Math.min(remainingMs, 60_000)));
          if (Date.now() >= resumeAt.getTime()) job = await orch.runIssue(Number(flags.issue));
        }
        console.log('\n' + formatJobsTable([job]));
      } else {
        const concurrency = typeof flags.concurrency === 'string' ? Number(flags.concurrency) : undefined;
        const jobs = await orch.runQueue({
          concurrency,
          onRateLimitWait: ({ resumeAt, remainingMs, jobIds }) => printCountdown(resumeAt, remainingMs, jobIds),
        });
        console.log('\n' + formatJobsTable(jobs));
      }
      return 0;
    } finally {
      await ws.store.close();
    }
  }

  if (command === 'feedback') {
    const target = positional[0];
    const message = typeof flags.message === 'string' ? flags.message : '';
    if (!target || !message) {
      console.error('Usage: ricstack feedback <job-id-or-issue> --message "<text>"');
      return 1;
    }
    const ws = await openWorkspaceWithRecall(repoRoot);
    try {
      const orch = await createLiveOrchestrator(ws);
      const author = await orch.github.getOperatorLogin();
      const updated = await orch.submitHumanFeedback(target, author, message);
      console.log(`Submitted feedback for ${updated.id}; queued for build round ${updated.round}.`);
      return 0;
    } finally {
      await ws.store.close();
    }
  }

  if (command === 'reject') {
    const target = positional[0];
    const reason = typeof flags.reason === 'string' ? flags.reason : '';
    if (!target || !reason) {
      console.error('Usage: ricstack reject <job-id-or-issue> --reason "<text>"');
      return 1;
    }
    const ws = await openWorkspaceWithRecall(repoRoot);
    try {
      const orch = await createLiveOrchestrator(ws);
      const author = await orch.github.getOperatorLogin();
      const updated = await orch.rejectJob(target, author, reason);
      console.log(`Rejected job ${updated.id}.`);
      return 0;
    } finally {
      await ws.store.close();
    }
  }

  if (command === 'remove' || command === 'rm') {
    const target = positional[0];
    if (!target) {
      console.error('Usage: ricstack remove <job-id-or-issue> [--repo <path>]');
      return 1;
    }
    const ws = await openWorkspaceWithRecall(repoRoot);
    try {
      const deleted = await ws.store.deleteJob(target);
      if (!deleted) {
        console.error(`Job not found: ${target}`);
        return 1;
      }

      const artifactsRemoved = ws.artifacts.deleteJobArtifacts(deleted.id);
      let worktreeCleaned = false;
      try {
        const baseBranch = ws.config.git.baseBranch ?? 'main';
        const branchPrefix = ws.config.git.branchPrefix ?? 'ricstack/';
        const safeBranch =
          deleted.branch &&
          deleted.branch !== baseBranch &&
          deleted.branch !== 'main' &&
          deleted.branch !== 'master' &&
          deleted.branch.startsWith(branchPrefix)
            ? deleted.branch
            : undefined;
        if (deleted.worktreePath && fs.existsSync(deleted.worktreePath)) {
          const git = new GitManager(ws.repoRoot);
          await git.removeWorktree(deleted.worktreePath, safeBranch);
          worktreeCleaned = true;
        }
      } catch {
        // Non-fatal if git worktree was already pruned
      }

      console.log(`Removed job ${deleted.id} ("${deleted.issueTitle}", was ${deleted.stage}).`);
      console.log(`  Artifacts: ${artifactsRemoved ? 'deleted' : 'none'}`);
      console.log(`  Worktree:  ${worktreeCleaned ? 'removed' : 'none'}`);
      return 0;
    } finally {
      await ws.store.close();
    }
  }

  if (command === 'dashboard') {
    const port = typeof flags.port === 'string' ? Number(flags.port) : 4173;
    if (!deps.launchDashboard) {
      console.error('Dashboard package is not attached to this CLI entry point.');
      return 1;
    }
    await deps.launchDashboard({ repoRoot, port });
    return 0;
  }

  console.error(`Unknown command: ${command}`);
  printHelp();
  return 1;
}

/** 3725000 → "1h 2m 5s" */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  return [h ? `${h}h` : '', h || m ? `${m}m` : '', `${sec}s`].filter(Boolean).join(' ');
}
