import path from 'node:path';
import { loadRepoConfig, SecretRedactor, type RicStackConfig } from '@ricstack/core';
import { GateRunner, GitManager } from '@ricstack/execution';
import { HttpFigmaMcpGateway, type FigmaMcpGateway } from '@ricstack/figma';
import { parseGitHubRemoteUrl, RestGitHubGateway, type GitHubGateway } from '@ricstack/github';
import {
  ApprovalTokenService,
  FactoryNotifier,
  MailMooseEmailGateway,
  type EmailGateway,
} from '@ricstack/notifications';
import { RicStackOrchestrator } from '@ricstack/orchestrator';
import { ArtifactStore, SqlitePersistenceStore } from '@ricstack/persistence';
import { MockProvider, OpenAIProvider, ProviderRegistry } from '@ricstack/providers';
import { MockRuntime, NativeToolRuntime, RuntimeRegistry } from '@ricstack/runtimes';

export interface OpenedWorkspace {
  repoRoot: string;
  config: RicStackConfig;
  store: SqlitePersistenceStore;
  artifacts: ArtifactStore;
  redactor: SecretRedactor;
  tokenService: ApprovalTokenService;
  notifier: FactoryNotifier;
}

export async function openRicStackWorkspace(repoRoot: string): Promise<OpenedWorkspace> {
  const resolved = path.resolve(repoRoot);
  const config = loadRepoConfig(resolved);
  const redactor = new SecretRedactor([
    process.env.GITHUB_TOKEN ?? '',
    process.env.OPENAI_API_KEY ?? '',
    process.env.FIGMA_ACCESS_TOKEN ?? '',
    process.env.MAILMOOSE_API_KEY ?? '',
  ]);
  const store = new SqlitePersistenceStore(path.join(resolved, '.ricstack/state/ricstack.db'));
  await store.initialize();
  const artifacts = new ArtifactStore(path.join(resolved, '.ricstack/jobs'), redactor);
  const tokenService = new ApprovalTokenService(store);

  let emailGateway: EmailGateway | null = null;
  const mailmooseKey = process.env.MAILMOOSE_API_KEY;
  const mailmooseFrom = process.env.MAILMOOSE_FROM ?? config.notifications.email.from;
  if (config.notifications.email.provider === 'mailmoose' && mailmooseKey && mailmooseFrom) {
    emailGateway = new MailMooseEmailGateway({
      apiKey: mailmooseKey,
      from: mailmooseFrom,
      apiBaseUrl: config.notifications.email.apiBaseUrl,
      confirmNewRecipient: config.notifications.email.confirmNewRecipient,
      redactor,
    });
  }

  const notifier = new FactoryNotifier({
    config,
    store,
    emailGateway,
    tokenService,
    redactor,
  });

  return { repoRoot: resolved, config, store, artifacts, redactor, tokenService, notifier };
}

export async function createLiveOrchestrator(
  workspace: OpenedWorkspace,
  overrides: { github?: GitHubGateway; figma?: FigmaMcpGateway | null } = {},
): Promise<RicStackOrchestrator> {
  const git = new GitManager(workspace.repoRoot);
  const gate = new GateRunner(git, workspace.redactor);

  let github = overrides.github;
  if (!github) {
    const token = process.env.GITHUB_TOKEN;
    if (!token) {
      throw new Error('GITHUB_TOKEN environment variable is required to communicate with GitHub.');
    }
    const remoteUrl = await git.getRemoteUrl(workspace.config.git.remote);
    const parsed = remoteUrl ? parseGitHubRemoteUrl(remoteUrl) : null;
    const owner = workspace.config.github.owner ?? parsed?.owner;
    const repo = workspace.config.github.repo ?? parsed?.repo;
    if (!owner || !repo) {
      throw new Error('Could not determine GitHub owner/repo. Configure github.owner and github.repo in .ricstack/config.yaml.');
    }
    github = new RestGitHubGateway({
      owner,
      repo,
      token,
      apiBaseUrl: workspace.config.github.apiBaseUrl,
      redactor: workspace.redactor,
    });
  }

  const figma =
    overrides.figma !== undefined
      ? overrides.figma
      : workspace.config.figma.enabled
        ? new HttpFigmaMcpGateway({
            mcpUrl: process.env.FIGMA_MCP_URL ?? workspace.config.figma.mcpUrl,
            accessToken: process.env.FIGMA_ACCESS_TOKEN,
            redactor: workspace.redactor,
          })
        : null;

  const providers = new ProviderRegistry().register(new MockProvider());
  if (process.env.OPENAI_API_KEY) {
    providers.register(
      new OpenAIProvider({
        apiKey: process.env.OPENAI_API_KEY,
        baseUrl: process.env.OPENAI_BASE_URL,
      }),
    );
  }

  const runtimes = new RuntimeRegistry()
    .register(new NativeToolRuntime({ providers, redactor: workspace.redactor }))
    .register(
      new MockRuntime(() => {
        throw new Error('MockRuntime requires a test handler; configure a real model for live runs.');
      }),
    );

  return new RicStackOrchestrator({
    repoRoot: workspace.repoRoot,
    config: workspace.config,
    store: workspace.store,
    artifacts: workspace.artifacts,
    runtimes,
    github,
    git,
    gate,
    figma,
    notifier: workspace.notifier,
    redactor: workspace.redactor,
  });
}
