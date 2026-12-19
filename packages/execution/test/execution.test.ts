import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseAndValidateConfig } from '@ricstack/core';
import { GateRunner, GitManager, PortAllocator, runGit } from '../src/index.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-exec-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function createTestRepo() {
  const root = makeTempDir();
  const mainRepo = path.join(root, 'repo');
  fs.mkdirSync(mainRepo, { recursive: true });

  await runGit(mainRepo, ['init', '-b', 'main']);
  await runGit(mainRepo, ['config', 'user.email', 'test@ricstack.dev']);
  await runGit(mainRepo, ['config', 'user.name', 'RicStack Test']);

  fs.mkdirSync(path.join(mainRepo, '.ricstack'), { recursive: true });
  fs.writeFileSync(
    path.join(mainRepo, '.ricstack/config.yaml'),
    `version: 1\nproject:\n  name: demo\n  description: demo\nchecks:\n  gate:\n    - name: check\n      command: node -e "process.exit(0)"\n`,
  );
  fs.writeFileSync(path.join(mainRepo, 'index.js'), 'export const val = 1;\n');
  await runGit(mainRepo, ['add', '.']);
  await runGit(mainRepo, ['commit', '-m', 'init']);

  const git = new GitManager(mainRepo, { offlineLocalRefs: true });
  await git.fetchBranch('origin', 'main');
  return { root, mainRepo, git };
}

describe('@ricstack/execution', () => {
  it('allocates deterministic non-overlapping ports', () => {
    const allocator = new PortAllocator(5100, 10);
    expect(allocator.allocate(1)).toEqual({ builder: 5110, reviewerUx: 5111, reviewerUi: 5112, extra: 5113 });
    expect(allocator.allocate(2).builder).toBe(5120);
  });

  it('creates isolated worktree, blocks base push, passes gate, catches protected path edits, and detects merge conflicts', async () => {
    const { root, mainRepo, git } = await createTestRepo();
    const gate = new GateRunner(git);
    const worktree = path.join(root, 'wt-001');
    const branch = 'ricstack/001-demo';

    await git.createWorktree(worktree, branch, 'origin/main');
    expect(await git.getCurrentBranch(worktree)).toBe(branch);

    // Safety guard: never push to main
    await expect(git.pushJobBranch(worktree, 'origin', 'main', 'main', 'ricstack/')).rejects.toThrow(
      /Safety violation/,
    );

    // Commit valid feature change
    fs.writeFileSync(path.join(worktree, 'feature.js'), 'export const ok = true;\n');
    await runGit(worktree, ['add', 'feature.js']);
    await runGit(worktree, ['commit', '-m', 'add feature']);

    const config = parseAndValidateConfig(`
version: 1
project:
  name: demo
  description: demo
checks:
  gate:
    - name: node-ok
      command: node -e "if (!require('fs').existsSync('feature.js')) process.exit(1)"
`);

    const passRes = await gate.runGate(worktree, config);
    expect(passRes.verdict).toBe('PASS');
    expect(passRes.protectedViolations).toEqual([]);

    // Push job branch succeeds
    await git.pushJobBranch(worktree, 'origin', branch, 'main', 'ricstack/');

    // Modify protected path -> gate MUST fail even though check command exits 0
    fs.appendFileSync(path.join(worktree, '.ricstack/config.yaml'), '# tampered\n');
    await runGit(worktree, ['add', '.ricstack/config.yaml']);
    await runGit(worktree, ['commit', '-m', 'tamper protected config']);

    const failRes = await gate.runGate(worktree, config);
    expect(failRes.verdict).toBe('FAIL');
    expect(failRes.protectedViolations).toEqual(['M .ricstack/config.yaml']);

    // Simulate conflicting commit on main and verify syncWithBase aborts cleanly
    fs.writeFileSync(path.join(mainRepo, 'index.js'), 'export const val = 2;\n');
    await runGit(mainRepo, ['add', 'index.js']);
    await runGit(mainRepo, ['commit', '-m', 'main change']);

    fs.writeFileSync(path.join(worktree, 'index.js'), 'export const val = 3;\n');
    await runGit(worktree, ['add', 'index.js']);
    await runGit(worktree, ['commit', '-m', 'branch conflicting change']);

    const syncRes = await git.syncWithBase(worktree, 'origin', 'main');
    expect(syncRes.ok).toBe(false);
    expect(await git.isClean(worktree)).toBe(true); // merge cleanly aborted!

    await git.removeWorktree(worktree, branch);
    expect(fs.existsSync(worktree)).toBe(false);
  });
});
