import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { SecretRedactor, type GitChangedFile } from '@ricstack/core';

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export function runGit(cwd: string, args: string[], allowFailure = false): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, maxBuffer: 16 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const exitCode = error ? (typeof (error as any).code === 'number' ? (error as any).code : 1) : 0;
        if (error && !allowFailure) {
          reject(new Error(`git ${args.join(' ')} failed (${exitCode}): ${(stderr || stdout || error.message).trim()}`));
          return;
        }
        resolve({ exitCode, stdout: stdout ?? '', stderr: stderr ?? '' });
      },
    );
  });
}

export interface GitManagerOptions {
  /**
   * For offline/sandboxed automated tests only: updates `refs/remotes/<remote>/<branch>`
   * using native `git update-ref` instead of spawning remote transport processes.
   * Production always defaults to `false` (real `git fetch` / `git push`).
   */
  offlineLocalRefs?: boolean;
}

export class GitManager {
  readonly repoRoot: string;
  private readonly offlineLocalRefs: boolean;

  constructor(repoRoot: string, options: GitManagerOptions = {}) {
    this.repoRoot = path.resolve(repoRoot);
    this.offlineLocalRefs = Boolean(options.offlineLocalRefs);
  }

  isOfflineLocalRefs(): boolean {
    return this.offlineLocalRefs;
  }

  /**
   * Initializes an isolated greenfield Git repository for `repoMode: 'create'` jobs
   * with a clean initial commit on `baseBranch` so worktrees, diffs, and PRs work end-to-end.
   */
  static async bootstrapGreenfieldRepo(options: {
    repoDir: string;
    projectName: string;
    cloneUrl?: string;
    remote?: string;
    baseBranch?: string;
    offlineLocalRefs?: boolean;
  }): Promise<GitManager> {
    const repoDir = path.resolve(options.repoDir);
    const remote = options.remote ?? 'origin';
    const baseBranch = options.baseBranch ?? 'main';
    const offlineLocalRefs = Boolean(options.offlineLocalRefs);

    fs.mkdirSync(repoDir, { recursive: true });
    const gitDir = path.join(repoDir, '.git');
    if (!fs.existsSync(gitDir)) {
      await runGit(repoDir, ['init', '-b', baseBranch]);
      const emailCheck = await runGit(repoDir, ['config', 'user.email'], true);
      if (emailCheck.exitCode !== 0 || !emailCheck.stdout.trim()) {
        await runGit(repoDir, ['config', 'user.email', 'ricstack@local']);
        await runGit(repoDir, ['config', 'user.name', 'RicStack Factory']);
      }

      const readmePath = path.join(repoDir, 'README.md');
      if (!fs.existsSync(readmePath)) {
        fs.writeFileSync(
          readmePath,
          `# ${options.projectName}\n\nScaffolded autonomously by RicStack.\n`,
          'utf8',
        );
      }
      const gitignorePath = path.join(repoDir, '.gitignore');
      if (!fs.existsSync(gitignorePath)) {
        fs.writeFileSync(
          gitignorePath,
          ['node_modules/', 'dist/', '.env', '.env.local', '.ricstack/worktrees/', '.ricstack/state/'].join('\n') + '\n',
          'utf8',
        );
      }

      await runGit(repoDir, ['add', '.']);
      await runGit(repoDir, ['commit', '-m', 'chore: initial greenfield scaffold']);
    }

    const mgr = new GitManager(repoDir, { offlineLocalRefs });
    if (options.cloneUrl) {
      await mgr.ensureRemote(remote, options.cloneUrl, repoDir);
      if (!offlineLocalRefs) {
        const fetchRes = await runGit(repoDir, ['fetch', remote, baseBranch], true);
        if (fetchRes.exitCode !== 0) {
          await runGit(repoDir, ['push', '-u', remote, baseBranch], true);
        }
      }
    }

    if (offlineLocalRefs) {
      await mgr.fetchBranch(remote, baseBranch);
    }

    return mgr;
  }

  /**
   * Clones a GitHub portfolio repository into `targetDir` securely.
   * Passes the OAuth/PAT token only as an ephemeral `-c http.extraheader` CLI option
   * so `.git/config` stores the clean HTTPS URL with zero embedded credentials.
   */
  static async clonePortfolioRepo(options: {
    cloneUrl: string;
    targetDir: string;
    token?: string;
    defaultBranch?: string;
  }): Promise<GitManager> {
    const resolvedTarget = path.resolve(options.targetDir);
    const gitDir = path.join(resolvedTarget, '.git');
    if (fs.existsSync(gitDir)) {
      return new GitManager(resolvedTarget);
    }

    const parentDir = path.dirname(resolvedTarget);
    fs.mkdirSync(parentDir, { recursive: true });

    const useHttpAuth =
      Boolean(options.token) && /^https?:\/\//i.test(options.cloneUrl.trim());
    const basicHeader = useHttpAuth
      ? Buffer.from(`x-access-token:${options.token}`, 'utf8').toString('base64')
      : null;
    const redactor = new SecretRedactor(
      [options.token ?? '', basicHeader ?? ''].filter(Boolean),
    );

    const buildCloneArgs = (includeBranch: boolean): string[] => {
      const args: string[] = [];
      if (basicHeader) {
        args.push('-c', `http.extraheader=Authorization: Basic ${basicHeader}`);
      }
      args.push('clone');
      if (includeBranch && options.defaultBranch) {
        args.push('--branch', options.defaultBranch);
      }
      args.push(options.cloneUrl, resolvedTarget);
      return args;
    };

    try {
      const first = await runGit(parentDir, buildCloneArgs(Boolean(options.defaultBranch)), true);
      if (first.exitCode !== 0 && options.defaultBranch) {
        if (fs.existsSync(resolvedTarget)) {
          fs.rmSync(resolvedTarget, { recursive: true, force: true });
        }
        const retry = await runGit(parentDir, buildCloneArgs(false), true);
        if (retry.exitCode !== 0) {
          throw new Error(
            redactor.redact(
              `git clone failed (${retry.exitCode}): ${(retry.stderr || retry.stdout).trim()}`,
            ),
          );
        }
      } else if (first.exitCode !== 0) {
        throw new Error(
          redactor.redact(
            `git clone failed (${first.exitCode}): ${(first.stderr || first.stdout).trim()}`,
          ),
        );
      }
    } catch (err) {
      throw new Error(redactor.redact((err as Error).message));
    }

    return new GitManager(resolvedTarget);
  }

  async getRemoteUrl(remote = 'origin'): Promise<string | null> {
    const res = await runGit(this.repoRoot, ['remote', 'get-url', remote], true);
    return res.exitCode === 0 ? res.stdout.trim() : null;
  }

  async ensureRemote(remote: string, url: string, dir = this.repoRoot): Promise<void> {
    const existing = await runGit(dir, ['remote', 'get-url', remote], true);
    if (existing.exitCode === 0) {
      await runGit(dir, ['remote', 'set-url', remote, url]);
    } else {
      await runGit(dir, ['remote', 'add', remote, url]);
    }
  }

  async getCurrentBranch(dir = this.repoRoot): Promise<string> {
    const res = await runGit(dir, ['branch', '--show-current']);
    return res.stdout.trim();
  }

  async isClean(dir = this.repoRoot): Promise<boolean> {
    const res = await runGit(dir, ['status', '--porcelain']);
    return res.stdout.trim().length === 0;
  }

  async fetchBranch(remote: string, branch: string): Promise<void> {
    if (this.offlineLocalRefs) {
      const hasLocal = await this.branchExistsLocally(branch);
      if (hasLocal) {
        const sha = (await runGit(this.repoRoot, ['rev-parse', `refs/heads/${branch}`])).stdout.trim();
        await runGit(this.repoRoot, ['update-ref', `refs/remotes/${remote}/${branch}`, sha]);
      }
      return;
    }
    await runGit(this.repoRoot, ['fetch', remote, branch]);
  }

  async branchExistsLocally(branch: string): Promise<boolean> {
    const res = await runGit(this.repoRoot, ['rev-parse', '--verify', `refs/heads/${branch}`], true);
    return res.exitCode === 0;
  }

  async createWorktree(worktreePath: string, branch: string, baseRef: string): Promise<void> {
    const resolved = path.resolve(worktreePath);
    if (fs.existsSync(resolved)) {
      const current = await this.getCurrentBranch(resolved);
      if (current === branch) {
        return;
      }
      throw new Error(`Worktree path ${resolved} already exists on unexpected branch "${current}"`);
    }

    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    const exists = await this.branchExistsLocally(branch);
    if (exists) {
      await runGit(this.repoRoot, ['worktree', 'add', resolved, branch]);
    } else {
      await runGit(this.repoRoot, ['worktree', 'add', '-b', branch, resolved, baseRef]);
    }
  }

  async removeWorktree(worktreePath: string, branch?: string): Promise<void> {
    const resolved = path.resolve(worktreePath);
    if (fs.existsSync(resolved)) {
      await runGit(this.repoRoot, ['worktree', 'remove', '--force', resolved], true);
      if (fs.existsSync(resolved)) {
        fs.rmSync(resolved, { recursive: true, force: true });
      }
    }
    await runGit(this.repoRoot, ['worktree', 'prune'], true);
    if (branch) {
      await runGit(this.repoRoot, ['branch', '-D', branch], true);
    }
  }

  async getHeadSha(dir: string): Promise<string> {
    const res = await runGit(dir, ['rev-parse', 'HEAD']);
    return res.stdout.trim();
  }

  async countCommitsAhead(dir: string, baseRef: string): Promise<number> {
    const res = await runGit(dir, ['rev-list', '--count', `${baseRef}..HEAD`]);
    return Number(res.stdout.trim() || 0);
  }

  async getDiffFiles(dir: string, baseRef: string): Promise<GitChangedFile[]> {
    const res = await runGit(dir, ['diff', '--name-status', `${baseRef}...HEAD`]);
    const files: GitChangedFile[] = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const parts = line.split('\t');
      const status = parts[0] ?? '';
      const firstPath = parts[1];
      const secondPath = parts[2];
      if (!firstPath) continue;
      files.push({
        status,
        path: firstPath,
        ...(secondPath ? { newPath: secondPath } : {}),
      });
    }
    return files;
  }

  async getDiffText(dir: string, baseRef: string, maxChars = 60_000): Promise<string> {
    const res = await runGit(dir, ['diff', `${baseRef}...HEAD`]);
    if (res.stdout.length <= maxChars) return res.stdout;
    return `${res.stdout.slice(0, maxChars)}\n... (diff truncated at ${maxChars} chars)`;
  }

  async getCommitLog(dir: string, baseRef: string): Promise<string> {
    const res = await runGit(dir, ['log', '--oneline', `${baseRef}..HEAD`]);
    return res.stdout.trim();
  }

  private assertSafeJobBranch(branch: string, baseBranch: string, branchPrefix: string): void {
    if (branch === baseBranch || branch === 'main' || branch === 'master') {
      throw new Error(`Safety violation: refusing remote operation on base branch "${branch}"`);
    }
    if (!branch.startsWith(branchPrefix)) {
      throw new Error(
        `Safety violation: branch "${branch}" does not match configured prefix "${branchPrefix}"`,
      );
    }
  }

  async pushJobBranch(
    worktreeDir: string,
    remote: string,
    branch: string,
    baseBranch: string,
    branchPrefix: string,
  ): Promise<void> {
    this.assertSafeJobBranch(branch, baseBranch, branchPrefix);
    const current = await this.getCurrentBranch(worktreeDir);
    if (current !== branch) {
      throw new Error(`Worktree is on branch "${current}", expected "${branch}"`);
    }
    if (this.offlineLocalRefs) {
      const head = await this.getHeadSha(worktreeDir);
      await runGit(this.repoRoot, ['update-ref', `refs/remotes/${remote}/${branch}`, head]);
      return;
    }
    await runGit(worktreeDir, ['push', '-u', remote, `HEAD:refs/heads/${branch}`]);
  }

  async deleteRemoteBranch(
    remote: string,
    branch: string,
    baseBranch: string,
    branchPrefix: string,
  ): Promise<void> {
    this.assertSafeJobBranch(branch, baseBranch, branchPrefix);
    if (this.offlineLocalRefs) {
      await runGit(this.repoRoot, ['update-ref', '-d', `refs/remotes/${remote}/${branch}`], true);
      return;
    }
    await runGit(this.repoRoot, ['push', remote, '--delete', branch], true);
  }

  async syncWithBase(
    worktreeDir: string,
    remote: string,
    baseBranch: string,
  ): Promise<{ ok: true } | { ok: false; conflictOutput: string }> {
    await this.fetchBranch(remote, baseBranch);
    const mergeRes = await runGit(
      worktreeDir,
      ['merge', '--no-edit', `${remote}/${baseBranch}`],
      true,
    );
    if (mergeRes.exitCode !== 0) {
      await runGit(worktreeDir, ['merge', '--abort'], true);
      return {
        ok: false,
        conflictOutput: `${mergeRes.stdout}\n${mergeRes.stderr}`.trim(),
      };
    }
    return { ok: true };
  }
}
