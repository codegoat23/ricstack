import fs from 'node:fs';
import path from 'node:path';
import {
  CredentialVault,
  DEFAULT_CONFIG_PATH,
  loadRepoConfig,
  parseAndValidateConfig,
  SecretRedactor,
  serializeConfigYaml,
  WorkspaceRegistry,
  type ResolvedWorkspaceTarget,
  type RicStackConfig,
} from '@ricstack/core';
import { GateRunner, GitManager } from '@ricstack/execution';
import { HttpFigmaMcpGateway, type FigmaMcpGateway } from '@ricstack/figma';
import { parseGitHubRemoteUrl, RestGitHubGateway, type GitHubGateway } from '@ricstack/github';
import {
  ApprovalTokenService,
  FactoryNotifier,
  MailMooseEmailGateway,
  ZohoMailEmailGateway,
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
import {
  AntigravityCliRuntime,
  ClaudeCliRuntime,
  CodexCliRuntime,
  GeminiCliRuntime,
  McpToolBridge,
  MockRuntime,
  NativeToolRuntime,
  resolveEffectiveAgentTarget,
  RuntimeRegistry,
  SystemModelDiscovery,
} from '@ricstack/runtimes';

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

export function ensureFallbackHubWorkspace(hubDir: string): string {
  const resolved = path.resolve(hubDir);
  const configPath = path.resolve(resolved, DEFAULT_CONFIG_PATH);
  if (fs.existsSync(configPath)) {
    return resolved;
  }

  const rawConfig: Record<string, unknown> = {
    version: 1,
    project: {
      name: 'portfolio-hub',
      description: 'RicStack Portfolio Hub — select or configure a GitHub repository to start building.',
      stack: {
        languages: [],
        frameworks: [],
        structure: [],
      },
    },
    git: {
      baseBranch: 'main',
      remote: 'origin',
      branchPrefix: 'ricstack/',
      mergeMethod: 'squash',
      deleteBranchOnMerge: true,
    },
    github: {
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
        provider: 'none',
        defaultRecipients: [],
        confirmNewRecipient: true,
      },
    },
    checks: {
      gate: [{ name: 'ready', command: 'node -e "process.exit(0)"' }],
    },
    protectedPaths: ['.ricstack/config.yaml'],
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
      reviewersBySurface: {},
    },
  };

  const yamlText = serializeConfigYaml(rawConfig);
  parseAndValidateConfig(yamlText);
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, yamlText, 'utf8');
  return resolved;
}

export async function openRicStackWorkspace(
  repoRoot: string,
  options: { vault?: CredentialVault; registry?: WorkspaceRegistry; recordRecent?: boolean } = {},
): Promise<OpenedWorkspace> {
  const resolved = path.resolve(repoRoot);
  const config = loadRepoConfig(resolved);
  const vault = options.vault ?? new CredentialVault();
  const registry = options.registry ?? new WorkspaceRegistry();
  if (options.recordRecent !== false) {
    try {
      registry.recordOpened(resolved, {
        name: config.project.name,
        ...(config.github.owner ? { githubOwner: config.github.owner } : {}),
        ...(config.github.repo ? { githubRepo: config.github.repo } : {}),
      });
    } catch {
      // Never block opening a workspace if registry write fails
    }
  }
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
  if (config.notifications.email.provider === 'zoho' && vault.get('zoho-mail')) {
    emailGateway = new ZohoMailEmailGateway({
      vault,
      from: config.notifications.email.from,
      region: config.notifications.email.zohoRegion,
      redactor,
    });
  } else {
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

export interface ResolvedWorkspaceResult {
  workspace: OpenedWorkspace;
  resolved: ResolvedWorkspaceTarget;
  registry: WorkspaceRegistry;
}

export async function resolveAndOpenWorkspace(
  requestedRepoRoot: string,
  options: { vault?: CredentialVault; registry?: WorkspaceRegistry } = {},
): Promise<ResolvedWorkspaceResult> {
  const registry = options.registry ?? new WorkspaceRegistry();
  const resolved = registry.resolveTargetRepo(requestedRepoRoot);
  if (resolved.fallbackHub) {
    ensureFallbackHubWorkspace(resolved.repoRoot);
  }
  const workspace = await openRicStackWorkspace(resolved.repoRoot, {
    vault: options.vault,
    registry,
    recordRecent: !resolved.fallbackHub,
  });
  return { workspace, resolved, registry };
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

  const discovery = new SystemModelDiscovery();
  let catalog = await discovery.discover({ vault: workspace.vault });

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

  const registerLocalProviders = (cat: typeof catalog) => {
    for (const src of cat.sources) {
      if (src.kind === 'local-server' && src.available && src.baseUrl && !providers.has(src.id)) {
        providers.register(
          new OpenAIProvider({
            id: src.id,
            apiKey: 'local-no-key-required',
            baseUrl: src.baseUrl,
          }),
        );
      }
    }
  };
  registerLocalProviders(catalog);

  let emailGateway: EmailGateway | null = null;
  if (workspace.config.notifications.email.provider === 'zoho' && workspace.vault.get('zoho-mail')) {
    emailGateway = new ZohoMailEmailGateway({
      vault: workspace.vault,
      from: workspace.config.notifications.email.from,
      region: workspace.config.notifications.email.zohoRegion,
      redactor: workspace.redactor,
    });
  } else {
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

  // Register official coding-agent CLI runtimes (lightweight wrappers; invoked only when discovered/selected)
  runtimes
    .register(new AntigravityCliRuntime({ redactor: workspace.redactor }))
    .register(new ClaudeCliRuntime({ redactor: workspace.redactor }))
    .register(new CodexCliRuntime({ redactor: workspace.redactor }))
    .register(new GeminiCliRuntime({ redactor: workspace.redactor }));

  return new RicStackOrchestrator({
    repoRoot: workspace.repoRoot,
    config: workspace.config,
    store: workspace.store,
    artifacts: workspace.artifacts,
    runtimes,
    resolveAgentTarget: async (role, configured) => {
      // Re-read the catalog for every routing decision (cached, refreshed in the background) so
      // sign-ins, stopped servers and provisional model lists are picked up during long runs.
      catalog = await discovery.discover({
        vault: workspace.vault,
        forceRefresh: catalog.models.length === 0,
      });
      registerLocalProviders(catalog);
      const availableCliRuntimes = new Set(
        catalog.sources
          .filter((s) => s.available && s.kind !== 'cloud-api' && s.kind !== 'local-server')
          .map((s) => s.id),
      );
      // "mock" is deliberately absent: MockRuntime only works with a test handler, so a
      // configured mock target must be rerouted to a real model instead of failing mid-job.
      const activeRuntimes = new Set<string>(['native', ...availableCliRuntimes]);
      const registeredNativeProviders = new Set(providers.list().filter((id) => id !== 'mock'));
      return resolveEffectiveAgentTarget({
        role,
        configured,
        config: workspace.config,
        catalog,
        registeredRuntimes: activeRuntimes,
        registeredNativeProviders,
      });
    },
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
