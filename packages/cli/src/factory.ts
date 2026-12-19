import path from 'node:path';
import {
  CredentialVault,
  loadRepoConfig,
  SecretRedactor,
  type RicStackConfig,
} from '@ricstack/core';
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
import {
  AnthropicProvider,
  GeminiProvider,
  MockProvider,
  OpenAIProvider,
  ProviderRegistry,
} from '@ricstack/providers';
import { McpToolBridge, MockRuntime, NativeToolRuntime, RuntimeRegistry } from '@ricstack/runtimes';

export interface OpenedWorkspace {
  repoRoot: string;
  config: RicStackConfig;
  vault: CredentialVault;
  store: SqlitePersistenceStore;
  artifacts: ArtifactStore;
  redactor: SecretRedactor;
  tokenService: ApprovalTokenService;
  notifier: FactoryNotifier;
}

export async function openRicStackWorkspace(
  repoRoot: string,
  options: { vault?: CredentialVault } = {},
): Promise<OpenedWorkspace> {
  const resolved = path.resolve(repoRoot);
  const config = loadRepoConfig(resolved);
  const vault = options.vault ?? new CredentialVault();
  const redactor = new SecretRedactor([
    process.env.GITHUB_TOKEN ?? '',
    process.env.OPENAI_API_KEY ?? '',
    process.env.ANTHROPIC_API_KEY ?? '',
    process.env.GEMINI_API_KEY ?? '',
    process.env.FIGMA_ACCESS_TOKEN ?? '',
    process.env.MAILMOOSE_API_KEY ?? '',
  ]);
  vault.registerSecrets(redactor);
  const store = new SqlitePersistenceStore(path.join(resolved, '.ricstack/state/ricstack.db'));
  await store.initialize();
  const artifacts = new ArtifactStore(path.join(resolved, '.ricstack/jobs'), redactor);
  const tokenService = new ApprovalTokenService(store);

  let emailGateway: EmailGateway | null = null;
  const mailmooseKey = vault.resolveSecret('mailmoose', 'MAILMOOSE_API_KEY');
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

  return { repoRoot: resolved, config, vault, store, artifacts, redactor, tokenService, notifier };
}

export async function createLiveOrchestrator(
  workspace: OpenedWorkspace,
  overrides: { github?: GitHubGateway; figma?: FigmaMcpGateway | null } = {},
): Promise<RicStackOrchestrator> {
  // Reload latest config and register any newly authenticated vault secrets
  try {
    workspace.config = loadRepoConfig(workspace.repoRoot);
  } catch {
    // keep in-memory config if reload fails
  }
  workspace.vault.registerSecrets(workspace.redactor);

  const git = new GitManager(workspace.repoRoot);
  const gate = new GateRunner(git, workspace.redactor);

  let github = overrides.github;
  let resolvedGitHubToken: string | undefined;
  if (!github) {
    const token = workspace.vault.resolveSecret('github', 'GITHUB_TOKEN');
    if (!token) {
      throw new Error(
        'GitHub is not connected. Sign in via the RicStack dashboard or set GITHUB_TOKEN.',
      );
    }
    resolvedGitHubToken = token;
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

  const figmaAccessToken = workspace.vault.resolveSecret('figma-mcp', 'FIGMA_ACCESS_TOKEN');
  const figma =
    overrides.figma !== undefined
      ? overrides.figma
      : workspace.config.figma.enabled
        ? new HttpFigmaMcpGateway({
            mcpUrl: process.env.FIGMA_MCP_URL ?? workspace.config.figma.mcpUrl,
            accessToken: figmaAccessToken,
            redactor: workspace.redactor,
          })
        : null;

  const providers = new ProviderRegistry().register(new MockProvider());
  const openAiKey = workspace.vault.resolveSecret('openai', 'OPENAI_API_KEY');
  if (openAiKey) {
    providers.register(
      new OpenAIProvider({
        apiKey: openAiKey,
        baseUrl: process.env.OPENAI_BASE_URL,
      }),
    );
  }
  const anthropicKey = workspace.vault.resolveSecret('anthropic', 'ANTHROPIC_API_KEY');
  if (anthropicKey) {
    providers.register(
      new AnthropicProvider({
        apiKey: anthropicKey,
        baseUrl: process.env.ANTHROPIC_BASE_URL,
      }),
    );
  }
  const geminiKey = workspace.vault.resolveSecret('gemini', 'GEMINI_API_KEY');
  if (geminiKey) {
    providers.register(
      new GeminiProvider({
        apiKey: geminiKey,
        baseUrl: process.env.GEMINI_BASE_URL,
      }),
    );
  }

  let emailGateway: EmailGateway | null = null;
  const mailmooseKey = workspace.vault.resolveSecret('mailmoose', 'MAILMOOSE_API_KEY');
  const mailmooseFrom = process.env.MAILMOOSE_FROM ?? workspace.config.notifications.email.from;
  if (workspace.config.notifications.email.provider === 'mailmoose' && mailmooseKey && mailmooseFrom) {
    emailGateway = new MailMooseEmailGateway({
      apiKey: mailmooseKey,
      from: mailmooseFrom,
      apiBaseUrl: workspace.config.notifications.email.apiBaseUrl,
      confirmNewRecipient: workspace.config.notifications.email.confirmNewRecipient,
      redactor: workspace.redactor,
    });
  }

  const notifier = new FactoryNotifier({
    config: workspace.config,
    store: workspace.store,
    emailGateway,
    tokenService: workspace.tokenService,
    redactor: workspace.redactor,
  });

  const mcpBridge =
    workspace.config.mcp.servers.some((s) => s.enabled && s.transport === 'http' && s.url)
      ? new McpToolBridge({
          servers: workspace.config.mcp.servers,
          vault: workspace.vault,
          redactor: workspace.redactor,
        })
      : undefined;

  const runtimes = new RuntimeRegistry()
    .register(
      new NativeToolRuntime({
        providers,
        redactor: workspace.redactor,
        mcpBridge,
      }),
    )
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
    ...(resolvedGitHubToken
      ? {
          createGitHubGatewayForRepo: (owner, repo) =>
            new RestGitHubGateway({
              owner,
              repo,
              token: resolvedGitHubToken!,
              apiBaseUrl: workspace.config.github.apiBaseUrl,
              redactor: workspace.redactor,
            }),
        }
      : {}),
    git,
    gate,
    figma,
    notifier,
    redactor: workspace.redactor,
  });
}
