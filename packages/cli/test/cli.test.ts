import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadRepoConfig } from '@ricstack/core';
import { runGit } from '@ricstack/execution';
import { initProject, runDoctor } from '../src/index.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-cli-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('@ricstack/cli reusable project installer & doctor', () => {
  it('initializes a Node/TS repository with schema-valid YAML config and gitignore entries', async () => {
    const repo = makeTempDir();
    await runGit(repo, ['init', '-b', 'main']);
    await runGit(repo, ['remote', 'add', 'origin', 'https://github.com/acme/web-app.git']);
    fs.writeFileSync(
      path.join(repo, 'package.json'),
      JSON.stringify({
        name: 'web-app',
        scripts: { lint: 'echo lint', test: 'echo test', build: 'echo build' },
        dependencies: { react: '^19.0.0' },
      }),
    );
    fs.writeFileSync(path.join(repo, 'tsconfig.json'), '{}');

    const res = await initProject({ repoRoot: repo });
    expect(fs.existsSync(res.configPath)).toBe(true);
    expect(fs.existsSync(res.instructionsPath)).toBe(true);
    expect(res.gitignoreUpdated).toBe(true);

    const loaded = loadRepoConfig(repo);
    expect(loaded.project.name).toBe('web-app');
    expect(loaded.project.stack.languages).toEqual(['typescript']);
    expect(loaded.project.stack.frameworks).toEqual(['react']);
    expect(loaded.github.owner).toBe('acme');
    expect(loaded.github.repo).toBe('web-app');
    expect(loaded.checks.gate.map((c) => c.name)).toEqual(['lint', 'test', 'build']);

    const doctor = await runDoctor(repo);
    expect(doctor.checks.find((c) => c.name === 'config-schema')?.ok).toBe(true);
    expect(doctor.checks.find((c) => c.name === 'gitignore')?.ok).toBe(true);
    expect(doctor.checks.find((c) => c.name === 'github-target')?.ok).toBe(true);
  });

  it('initializes a non-JS Python repository cleanly without framework assumptions', async () => {
    const repo = makeTempDir();
    await runGit(repo, ['init', '-b', 'main']);
    fs.writeFileSync(path.join(repo, 'pyproject.toml'), '[project]\nname = "py-svc"\n');

    await initProject({ repoRoot: repo });
    const loaded = loadRepoConfig(repo);
    expect(loaded.project.stack.languages).toEqual(['python']);
    expect(loaded.checks.gate[0]?.command).toBe('pytest');
  });
});
