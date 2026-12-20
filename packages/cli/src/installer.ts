import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_CONFIG_PATH,
  parseAndValidateConfig,
  serializeConfigYaml,
  WorkspaceRegistry,
  type CheckCommandConfig,
} from '@ricstack/core';
import { GitManager } from '@ricstack/execution';
import { parseGitHubRemoteUrl, RestGitHubGateway, type LabelSpec } from '@ricstack/github';

export interface StackSuggestion {
  languages: string[];
  frameworks: string[];
  setupChecks: Array<Pick<CheckCommandConfig, 'name' | 'command'>>;
  gateChecks: Array<Pick<CheckCommandConfig, 'name' | 'command'>>;
}

export function detectProjectSuggestions(repoRoot: string): StackSuggestion {
  const languages: string[] = [];
  const frameworks: string[] = [];
  const setupChecks: Array<Pick<CheckCommandConfig, 'name' | 'command'>> = [];
  const gateChecks: Array<Pick<CheckCommandConfig, 'name' | 'command'>> = [];

  const pkgPath = path.join(repoRoot, 'package.json');
  if (fs.existsSync(pkgPath)) {
    languages.push(fs.existsSync(path.join(repoRoot, 'tsconfig.json')) ? 'typescript' : 'javascript');
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, any>;
      const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      for (const fw of ['react', 'next', 'expo', 'vue', 'svelte', 'fastify', 'express', 'nestjs']) {
        if (allDeps[fw]) frameworks.push(fw);
      }
      if (fs.existsSync(path.join(repoRoot, 'package-lock.json'))) {
        setupChecks.push({ name: 'install', command: 'npm ci' });
      }
      const scripts = (pkg.scripts ?? {}) as Record<string, string>;
      for (const name of ['lint', 'typecheck', 'test', 'build']) {
        if (scripts[name]) {
          gateChecks.push({ name, command: `npm run ${name}` });
        }
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  if (fs.existsSync(path.join(repoRoot, 'pyproject.toml')) || fs.existsSync(path.join(repoRoot, 'requirements.txt'))) {
    languages.push('python');
    if (gateChecks.length === 0) {
      gateChecks.push({ name: 'test', command: 'pytest' });
    }
  }

  if (fs.existsSync(path.join(repoRoot, 'go.mod'))) {
    languages.push('go');
    if (gateChecks.length === 0) {
      gateChecks.push({ name: 'test', command: 'go test ./...' });
    }
  }

  if (fs.existsSync(path.join(repoRoot, 'Cargo.toml'))) {
    languages.push('rust');
    if (gateChecks.length === 0) {
      gateChecks.push({ name: 'test', command: 'cargo test' });
    }
  }

  if (gateChecks.length === 0) {
    gateChecks.push({
      name: 'checks',
      command: 'echo "Replace with your repository test/lint/build command" && exit 1',
    });
  }

  return { languages, frameworks, setupChecks, gateChecks };
}

export const DEFAULT_RICSTACK_LABELS: LabelSpec[] = [
  { name: 'factory', color: '5319E7', description: 'Process this issue with RicStack AI Software Factory' },
  { name: 'factory:needs-info', color: 'FBCA04', description: 'RicStack asked the issue author a clarifying question' },
  { name: 'factory:needs-human', color: 'D93F0B', description: 'RicStack escalated this PR for human decision' },
];

const GITIGNORE_ENTRIES = [
  '.ricstack/state/',
  '.ricstack/jobs/',
  '.ricstack/worktrees/',
];

export interface InitProjectOptions {
  repoRoot: string;
  force?: boolean;
  createLabels?: boolean;
  githubToken?: string;
  githubOwner?: string;
  githubRepo?: string;
  defaultBranch?: string;
  recordInRegistry?: boolean;
  registry?: WorkspaceRegistry;
}

export interface InitProjectResult {
  configPath: string;
  instructionsPath: string;
  gitignoreUpdated: boolean;
  labelsCreated: boolean;
  suggestions: StackSuggestion;
}

export async function initProject(options: InitProjectOptions): Promise<InitProjectResult> {
  const repoRoot = path.resolve(options.repoRoot);
  const configPath = path.resolve(repoRoot, DEFAULT_CONFIG_PATH);
  const instructionsPath = path.resolve(repoRoot, '.ricstack/instructions.md');

  if (fs.existsSync(configPath) && !options.force) {
    throw new Error(`${DEFAULT_CONFIG_PATH} already exists. Pass --force to overwrite.`);
  }

  const git = new GitManager(repoRoot);
  let baseBranch = options.defaultBranch || 'main';
  let owner: string | undefined = options.githubOwner;
  let repo: string | undefined = options.githubRepo;

  try {
    const current = await git.getCurrentBranch();
    if (current) baseBranch = current;
    const remoteUrl = await git.getRemoteUrl('origin');
    if (remoteUrl) {
      const parsed = parseGitHubRemoteUrl(remoteUrl);
      if (parsed) {
        owner = owner ?? parsed.owner;
        repo = repo ?? parsed.repo;
      }
    }
  } catch {
    // Allow initializing even before git remote is set
  }

  const suggestions = detectProjectSuggestions(repoRoot);
  const projectName = repo ?? path.basename(repoRoot);

  const rawConfig: Record<string, unknown> = {
    version: 1,
    project: {
      name: projectName,
      description: `Repository ${projectName}`,
      instructionsFile: '.ricstack/instructions.md',
      stack: {
        languages: suggestions.languages,
        frameworks: suggestions.frameworks,
        structure: [],
      },
    },
    git: {
      baseBranch,
      remote: 'origin',
      branchPrefix: 'ricstack/',
      mergeMethod: 'squash',
      deleteBranchOnMerge: true,
    },
    github: {
      ...(owner ? { owner } : {}),
      ...(repo ? { repo } : {}),
      labels: {
        queue: 'factory',
        needsInfo: 'factory:needs-info',
        needsHuman: 'factory:needs-human',
      },
    },
    workflow: {
      concurrency: 2,
      maxRounds: 3,
      autoMergeApproved: false,
      enableArchitectStage: true,
      approvalCheckpoints: {
        afterArchitecture: true,
        onEscalation: true,
        beforeDelivery: true,
      },
    },
    figma: {
      enabled: true,
      transport: 'http',
      mcpUrl: 'http://127.0.0.1:3845/mcp',
    },
    notifications: {
      publicBaseUrl: 'http://127.0.0.1:4173',
      approvalTokenTtlHours: 72,
      email: {
        provider: 'mailmoose',
        apiBaseUrl: 'https://www.mailmoose.dev/api/v1',
        defaultRecipients: [],
        confirmNewRecipient: true,
      },
    },
    checks: {
      ...(suggestions.setupChecks.length > 0 ? { setup: suggestions.setupChecks } : {}),
      gate: suggestions.gateChecks,
    },
    protectedPaths: ['.ricstack/config.yaml', '.ricstack/instructions.md', '.github/workflows/**'],
    routing: {
      defaults: {
        intake: { runtime: 'native', model: 'openai:gpt-4.1' },
        spec: { runtime: 'native', model: 'openai:gpt-4.1' },
        builder: { runtime: 'native', model: 'openai:gpt-4.1' },
        approver: { runtime: 'native', model: 'openai:gpt-4.1' },
      },
      reviewersByRisk: {
        low: { code: { runtime: 'native', model: 'openai:gpt-4.1-mini' } },
        medium: { code: { runtime: 'native', model: 'openai:gpt-4.1' } },
        high: { code: { runtime: 'native', model: 'openai:gpt-4.1' } },
      },
      reviewersBySurface: {
        ui: {
          ux: { runtime: 'native', model: 'openai:gpt-4.1-mini' },
          ui: { runtime: 'native', model: 'openai:gpt-4.1-mini' },
        },
        security: {
          security: { runtime: 'native', model: 'openai:gpt-4.1' },
        },
      },
    },
  };

  const yamlText = `# yaml-language-server: $schema=./node_modules/@ricstack/core/schemas/config.schema.json\n${serializeConfigYaml(rawConfig)}`;
  // Guarantee generated config passes JSON Schema validation!
  parseAndValidateConfig(yamlText);

  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, yamlText, 'utf8');

  if (!fs.existsSync(instructionsPath) || options.force) {
    fs.writeFileSync(
      instructionsPath,
      [
        `# ${projectName} — RicStack Project Instructions`,
        '',
        '## Architecture & Conventions',
        '- Document key directories, architecture patterns, and coding conventions here.',
        '',
        '## Local Setup & Validation',
        ...suggestions.gateChecks.map((c) => `- ${c.name}: \`${c.command}\``),
        '',
        '## Sensitive Areas',
        '- List authentication, billing, migrations, or security-sensitive paths here.',
        '',
      ].join('\n'),
      'utf8',
    );
  }

  const gitignorePath = path.join(repoRoot, '.gitignore');
  const existingIgnore = fs.existsSync(gitignorePath) ? fs.readFileSync(gitignorePath, 'utf8') : '';
  const missingEntries = GITIGNORE_ENTRIES.filter((entry) => !existingIgnore.includes(entry));
  let gitignoreUpdated = false;
  if (missingEntries.length > 0) {
    const prefix = existingIgnore && !existingIgnore.endsWith('\n') ? '\n' : '';
    const block = `${prefix}\n# RicStack local runtime state\n${missingEntries.join('\n')}\n`;
    fs.writeFileSync(gitignorePath, existingIgnore + block, 'utf8');
    gitignoreUpdated = true;
  }

  let labelsCreated = false;
  if (options.createLabels && owner && repo && options.githubToken) {
    const gh = new RestGitHubGateway({ owner, repo, token: options.githubToken });
    await gh.ensureLabels(DEFAULT_RICSTACK_LABELS);
    labelsCreated = true;
  }

  if (options.recordInRegistry !== false) {
    try {
      const registry = options.registry ?? new WorkspaceRegistry();
      registry.recordOpened(repoRoot, {
        name: projectName,
        ...(owner ? { githubOwner: owner } : {}),
        ...(repo ? { githubRepo: repo } : {}),
      });
    } catch {
      // Never fail init if user-global registry cannot be updated
    }
  }

  return {
    configPath,
    instructionsPath,
    gitignoreUpdated,
    labelsCreated,
    suggestions,
  };
}
