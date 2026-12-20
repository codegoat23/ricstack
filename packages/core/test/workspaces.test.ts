import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG_PATH, WorkspaceRegistry } from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeRicStackRepo(dir: string): void {
  const cfgPath = path.join(dir, DEFAULT_CONFIG_PATH);
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, 'version: 1\n', 'utf8');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('WorkspaceRegistry', () => {
  it('falls back to Portfolio Hub when entering a non-repo folder with no prior history', () => {
    const base = makeTempDir('ricstack-ws-empty-');
    const registry = new WorkspaceRegistry({ registryPath: path.join(base, 'workspaces.json') });
    const randomFolder = path.join(base, 'not-a-repo');
    fs.mkdirSync(randomFolder, { recursive: true });

    const resolved = registry.resolveTargetRepo(randomFolder);
    expect(resolved.recalled).toBe(false);
    expect(resolved.fallbackHub).toBe(true);
    expect(resolved.repoRoot).toBe(registry.getFallbackHubDir());
    expect(resolved.requestedPath).toBe(path.resolve(randomFolder));
  });

  it('auto-recalls the most recently opened valid repo when entering a non-repo folder', () => {
    const base = makeTempDir('ricstack-ws-recall-');
    const registry = new WorkspaceRegistry({ registryPath: path.join(base, 'workspaces.json') });

    const repoA = path.join(base, 'repo-a');
    const repoB = path.join(base, 'repo-b');
    const nonRepo = path.join(base, 'random-folder');
    makeFakeRicStackRepo(repoA);
    makeFakeRicStackRepo(repoB);
    fs.mkdirSync(nonRepo, { recursive: true });

    registry.recordOpened(repoA, { name: 'alpha', githubOwner: 'acme', githubRepo: 'alpha' });
    registry.recordOpened(repoB, { name: 'beta', githubOwner: 'acme', githubRepo: 'beta' });

    // Entering a non-repo folder recalls repoB (the latest opened)
    const recalled = registry.resolveTargetRepo(nonRepo);
    expect(recalled.recalled).toBe(true);
    expect(recalled.fallbackHub).toBe(false);
    expect(recalled.repoRoot).toBe(path.resolve(repoB));

    // Entering repoA directly uses repoA without recalling
    const direct = registry.resolveTargetRepo(repoA);
    expect(direct.recalled).toBe(false);
    expect(direct.fallbackHub).toBe(false);
    expect(direct.repoRoot).toBe(path.resolve(repoA));

    // Look up by GitHub owner/repo
    const found = registry.findByGitHubRepo('ACME/alpha');
    expect(found?.repoRoot).toBe(path.resolve(repoA));
    expect(found?.name).toBe('alpha');

    // If repoB is deleted on disk, recall gracefully falls back to repoA
    fs.rmSync(repoB, { recursive: true, force: true });
    const afterDelete = registry.resolveTargetRepo(nonRepo);
    expect(afterDelete.recalled).toBe(true);
    expect(afterDelete.repoRoot).toBe(path.resolve(repoA));
    expect(registry.listRecent().map((r) => r.name)).toEqual(['alpha']);
  });
});
