import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CredentialVault,
  isRicStackRepo,
  loadRepoConfig,
  saveRepoConfig,
  WorkspaceRegistry,
  type ApproverOutput,
  type ArchitectureOutput,
  type BuilderOutput,
  type ConnectionSummary,
  type DesignBriefOutput,
  type GateResult,
  type HumanApprovalAction,
  type IntakeOutput,
  type McpServerConfig,
  type ReviewOutput,
  type RicStackConfig,
  type SpecOutput,
  type SubmissionInput,
  type SystemModelCatalog,
} from '@ricstack/core';
import { GitManager } from '@ricstack/execution';
import { ZohoMailEmailGateway, type ApprovalTokenService, type ZohoRegion } from '@ricstack/notifications';
import type { OrchestratorEventBus, RicStackOrchestrator } from '@ricstack/orchestrator';
import type { ArtifactStore, PersistenceStore } from '@ricstack/persistence';
import { SystemModelDiscovery } from '@ricstack/runtimes';
import { FigmaWatcherService } from './figma-watcher.js';
import { runGhostChatTurn, type GhostChatHistoryTurn } from './ghost-chat.js';
import {
  GitHubDeviceFlowManager,
  listGitHubPortfolioRepos,
  verifyAnthropicKey,
  verifyFigmaToken,
  verifyGeminiKey,
  verifyGitHubToken,
  verifyOpenAiKey,
} from './github-auth.js';
import { McpOAuthError, McpOAuthManager } from './mcp-oauth.js';
import { parseFigmaDesignUrl, probeHttpMcpServer } from './mcp-probe.js';
import { ZohoOAuthManager } from './zoho-auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WEB_DIR = path.resolve(__dirname, '../web');

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

export interface ActiveWorkspaceBundle {
  store: PersistenceStore;
  artifacts: ArtifactStore;
  projectName: string;
  repoRoot: string;
  orchestrator?: RicStackOrchestrator;
  tokenService?: ApprovalTokenService;
}

export interface ConfigurePortfolioRepoInput {
  owner: string;
  repo: string;
  cloneUrl: string;
  defaultBranch?: string;
}

export interface DashboardServerOptions {
  store: PersistenceStore;
  artifacts: ArtifactStore;
  projectName: string;
  repoRoot?: string;
  vault?: CredentialVault;
  workspaceRegistry?: WorkspaceRegistry;
  recalledFromPath?: string | null;
  isFallbackHub?: boolean;
  switchWorkspace?: (repoRoot: string) => Promise<ActiveWorkspaceBundle>;
  configurePortfolioRepo?: (input: ConfigurePortfolioRepoInput) => Promise<ActiveWorkspaceBundle>;
  discoverModels?: (options?: { forceRefresh?: boolean }) => Promise<SystemModelCatalog>;
  ghostChatRunner?: import('@ricstack/runtimes').CliCommandRunner;
  eventBus?: OrchestratorEventBus;
  orchestrator?: RicStackOrchestrator;
  rebuildOrchestrator?: () => Promise<RicStackOrchestrator | undefined>;
  tokenService?: ApprovalTokenService;
  autoDriveOnAction?: boolean;
  host?: string;
  port?: number;
  webDir?: string;
  fetchImpl?: typeof fetch;
  githubApiBaseUrl?: string;
  figmaRestApiBaseUrl?: string;
  zohoAccountsBaseUrl?: string;
  zohoMailApiBaseUrl?: string;
}

export interface RunningDashboard {
  url: string;
  port: number;
  close: () => Promise<void>;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 1024 * 1024) {
      throw new Error('Request body exceeds 1MB limit');
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  return JSON.parse(text) as Record<string, any>;
}

function serveStaticFile(res: ServerResponse, filePath: string): boolean {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return false;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream' });
  fs.createReadStream(filePath).pipe(res);
  return true;
}

function safeReadJson<T>(artifacts: ArtifactStore, jobId: string, relPath: string): T | null {
  try {
    return artifacts.readJson<T>(jobId, relPath);
  } catch {
    return null;
  }
}

function buildStructuredArtifacts(artifacts: ArtifactStore, jobId: string, artifactNames: string[]) {
  const gateResultsByRound: Record<string, Omit<GateResult, 'fullLog'>> = {};
  const mergeGateByRound: Record<string, Omit<GateResult, 'fullLog'>> = {};
  const reviewsByRound: Record<string, Record<string, ReviewOutput>> = {};
  const feedbackFiles: Array<{ name: string; content: string }> = [];

  for (const name of artifactNames) {
    const checkMatch = /^round-(\d+)\/checks\.json$/.exec(name);
    if (checkMatch) {
      const data = safeReadJson<Omit<GateResult, 'fullLog'>>(artifacts, jobId, name);
      if (data) gateResultsByRound[checkMatch[1]!] = data;
      continue;
    }
    const mergeMatch = /^round-(\d+)\/merge-checks\.json$/.exec(name);
    if (mergeMatch) {
      const data = safeReadJson<Omit<GateResult, 'fullLog'>>(artifacts, jobId, name);
      if (data) mergeGateByRound[mergeMatch[1]!] = data;
      continue;
    }
    const revMatch = /^round-(\d+)\/review-([^/]+)\.json$/.exec(name);
    if (revMatch) {
      const data = safeReadJson<ReviewOutput>(artifacts, jobId, name);
      if (data) {
        const roundKey = revMatch[1]!;
        const lens = revMatch[2]!;
        reviewsByRound[roundKey] = { ...(reviewsByRound[roundKey] ?? {}), [lens]: data };
      }
      continue;
    }
    if (/^feedback-\d+\.md$/.test(name)) {
      const content = artifacts.readText(jobId, name);
      if (content !== null) {
        feedbackFiles.push({ name, content });
      }
    }
  }

  return {
    intake: safeReadJson<IntakeOutput>(artifacts, jobId, 'intake.json'),
    designBrief: safeReadJson<DesignBriefOutput>(artifacts, jobId, 'design-brief.json'),
    figmaSnapshot: safeReadJson<Record<string, unknown>>(artifacts, jobId, 'figma-snapshot.json'),
    spec: safeReadJson<SpecOutput>(artifacts, jobId, 'spec.json'),
    architecture: safeReadJson<ArchitectureOutput>(artifacts, jobId, 'architecture.json'),
    build: safeReadJson<BuilderOutput>(artifacts, jobId, 'build.json'),
    decision: safeReadJson<ApproverOutput>(artifacts, jobId, 'decision.json'),
    issueMarkdown: artifacts.readText(jobId, 'issue.md'),
    gateResultsByRound,
    mergeGateByRound,
    reviewsByRound,
    feedbackFiles,
  };
}

function isValidDecision(value: unknown): value is HumanApprovalAction {
  return value === 'approve' || value === 'changes' || value === 'reject';
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderOAuthCallbackHtml(payload: {
  ok: boolean;
  connectionId?: string;
  title: string;
  message: string;
}): string {
  const safeJson = JSON.stringify({
    type: 'ricstack-auth-complete',
    ok: payload.ok,
    connectionId: payload.connectionId ?? null,
    error: payload.ok ? null : payload.message,
  }).replace(/</g, '\\u003c');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(payload.title)} · RicStack</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #09090b; color: #fafafa; display: grid; place-items: center; min-height: 100vh; margin: 0; padding: 24px; }
    .card { max-width: 420px; width: 100%; border: 1px solid #27272a; background: #111114; border-radius: 14px; padding: 24px; }
    h1 { font-size: 16px; margin: 0 0 8px; }
    p { font-size: 13px; color: #a1a1aa; line-height: 1.5; margin: 0 0 16px; }
    .badge { display: inline-block; font-size: 11px; padding: 3px 8px; border-radius: 999px; margin-bottom: 12px; background: ${payload.ok ? '#14532d' : '#7f1d1d'}; color: ${payload.ok ? '#bbf7d0' : '#fecaca'}; }
    button { background: #fafafa; color: #09090b; border: 0; border-radius: 8px; padding: 8px 14px; font-size: 12px; font-weight: 600; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">${payload.ok ? 'Connected' : 'Authorization Failed'}</div>
    <h1>${escapeHtml(payload.title)}</h1>
    <p>${escapeHtml(payload.message)}</p>
    <button onclick="window.close()">Close window</button>
  </div>
  <script>
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage(${safeJson}, '*');
      }
    } catch {}
    ${payload.ok ? 'setTimeout(() => { try { window.close(); } catch {} }, 1200);' : ''}
  </script>
</body>
</html>`;
}

export async function startDashboardServer(options: DashboardServerOptions): Promise<RunningDashboard> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4173;
  const webDir = options.webDir ?? DEFAULT_WEB_DIR;
  const autoDrive = options.autoDriveOnAction ?? true;
  const vault = options.vault ?? new CredentialVault();
  const workspaceRegistry = options.workspaceRegistry ?? new WorkspaceRegistry();
  const fetchImpl = options.fetchImpl ?? fetch;
  const oauthManager = new McpOAuthManager({ fetchImpl });
  const githubDeviceFlow = new GitHubDeviceFlowManager({ fetchImpl });
  const zohoOAuth = new ZohoOAuthManager({ fetchImpl });
  const modelDiscovery = new SystemModelDiscovery();

  let activeStore: PersistenceStore = options.store;
  let activeArtifacts: ArtifactStore = options.artifacts;
  let activeProjectName: string = options.projectName;
  let activeRepoRoot: string | undefined = options.repoRoot;
  let activeTokenService: ApprovalTokenService | undefined = options.tokenService;
  let activeOrchestrator: RicStackOrchestrator | undefined = options.orchestrator;
  let recalledFromPath: string | null = options.recalledFromPath ?? null;
  let isFallbackHub: boolean = Boolean(options.isFallbackHub);
  let actualPort = port;
  const sseClients = new Set<ServerResponse>();

  const broadcastSse = (eventName: string, payload: unknown) => {
    const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      client.write(data);
    }
  };

  let unsubEvent: (() => void) | undefined;
  let unsubJob: (() => void) | undefined;

  const bindEventBus = (bus?: OrchestratorEventBus) => {
    unsubEvent?.();
    unsubJob?.();
    unsubEvent = bus?.onEvent((ev) => {
      broadcastSse('job_event', ev);
    });
    unsubJob = bus?.onJobUpdated((job) => {
      broadcastSse('job_updated', job);
    });
  };

  bindEventBus(options.eventBus ?? activeOrchestrator?.eventBus);

  const getTokenService = () => activeTokenService ?? activeOrchestrator?.notifier?.tokenService;

  const readCurrentConfig = (): RicStackConfig | null => {
    if (activeRepoRoot) {
      try {
        return loadRepoConfig(activeRepoRoot);
      } catch {
        // fallback below
      }
    }
    return activeOrchestrator?.config ?? null;
  };

  const buildWorkspacesPayload = () => {
    const cfg = readCurrentConfig();
    return {
      activeRepoRoot: activeRepoRoot ?? null,
      activeProjectName,
      activeGitHubFullName:
        cfg?.github.owner && cfg?.github.repo ? `${cfg.github.owner}/${cfg.github.repo}` : null,
      recalledFromPath,
      isFallbackHub,
      canSwitch: Boolean(options.switchWorkspace),
      canConfigurePortfolio: Boolean(options.configurePortfolioRepo),
      recent: workspaceRegistry.listRecent(),
    };
  };

  const buildConnectionsMap = (config: RicStackConfig | null): Record<string, ConnectionSummary> => {
    const targets: Array<{ id: string; fallbackEnvVar?: string }> = [
      { id: 'github', fallbackEnvVar: 'GITHUB_TOKEN' },
      { id: 'figma-mcp', fallbackEnvVar: 'FIGMA_ACCESS_TOKEN' },
      { id: 'openai', fallbackEnvVar: 'OPENAI_API_KEY' },
      { id: 'anthropic', fallbackEnvVar: 'ANTHROPIC_API_KEY' },
      { id: 'gemini', fallbackEnvVar: 'GEMINI_API_KEY' },
      { id: 'zoho-mail' },
      { id: 'mailmoose', fallbackEnvVar: 'MAILMOOSE_API_KEY' },
    ];
    if (config) {
      for (const srv of config.mcp.servers) {
        targets.push({ id: `mcp:${srv.id}`, fallbackEnvVar: srv.authEnvVar });
      }
    }
    const summaries = vault.listSummaries(targets);

    // If a GitHub MCP server is configured without its own dedicated token, inherit connected GitHub auth
    if (config && summaries.github?.connected) {
      for (const srv of config.mcp.servers) {
        const key = `mcp:${srv.id}`;
        const isGitHubMcp =
          srv.preset === 'github' || Boolean(srv.url?.includes('api.githubcopilot.com/mcp'));
        if (isGitHubMcp && summaries[key] && !summaries[key]!.connected) {
          summaries[key] = {
            ...summaries.github,
            id: key,
            accountLabel: summaries.github.accountLabel
              ? `${summaries.github.accountLabel} (via GitHub)`
              : 'Inherited from GitHub',
          };
        }
      }
    }

    return summaries;
  };

  const buildConfigPayload = (config: RicStackConfig) => {
    const envVars = new Set<string>([
      'GITHUB_TOKEN',
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'FIGMA_ACCESS_TOKEN',
      'MAILMOOSE_API_KEY',
    ]);
    for (const srv of config.mcp.servers) {
      if (srv.authEnvVar) envVars.add(srv.authEnvVar);
    }
    const envStatus: Record<string, boolean> = {};
    for (const key of envVars) {
      envStatus[key] = Boolean(process.env[key] && process.env[key]!.trim().length > 0);
    }
    return {
      writable: Boolean(activeRepoRoot),
      config,
      envStatus,
      connections: buildConnectionsMap(config),
      figmaParsed: config.figma.designUrl ? parseFigmaDesignUrl(config.figma.designUrl) : null,
    };
  };

  const hotAttachOrchestrator = async (): Promise<void> => {
    modelDiscovery.clearCache();
    if (options.rebuildOrchestrator) {
      try {
        const rebuilt = await options.rebuildOrchestrator();
        activeOrchestrator = rebuilt;
        bindEventBus(options.eventBus ?? activeOrchestrator?.eventBus);
      } catch {
        activeOrchestrator = undefined;
        bindEventBus(options.eventBus);
      }
    }
    const cfg = readCurrentConfig();
    const connections = buildConnectionsMap(cfg);
    broadcastSse('auth_updated', {
      connections,
      interactiveEnabled: Boolean(activeOrchestrator),
    });
    if (cfg) {
      broadcastSse('config_updated', buildConfigPayload(cfg));
    }
  };

  // Jobs paused by a model usage limit resume on their own when the limit resets.
  const resumeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const scheduleResume = (jobId: string, pausedUntil: string) => {
    const existing = resumeTimers.get(jobId);
    if (existing) clearTimeout(existing);
    // setTimeout caps at ~24.8 days; limits never get close, but stay safe.
    const delay = Math.min(Math.max(0, Date.parse(pausedUntil) - Date.now()) + 1_000, 2_000_000_000);
    const timer = setTimeout(() => {
      resumeTimers.delete(jobId);
      triggerDrive(jobId);
    }, delay);
    timer.unref?.();
    resumeTimers.set(jobId, timer);
  };

  const triggerDrive = (jobId: string) => {
    if (!autoDrive || !activeOrchestrator) return;
    void activeOrchestrator
      .driveJob(jobId)
      .then((job) => {
        if (job.pausedUntil && Date.parse(job.pausedUntil) > Date.now()) {
          scheduleResume(job.id, job.pausedUntil);
        }
      })
      .catch(() => {
        // Errors are recorded in PersistenceStore & emitted on eventBus
      });
  };

  const scheduleExistingPausedJobs = async () => {
    if (!autoDrive) return;
    const jobs = await activeStore.listJobs().catch(() => []);
    for (const job of jobs) {
      if (job.pausedUntil) scheduleResume(job.id, job.pausedUntil);
    }
  };
  void scheduleExistingPausedJobs();

  const figmaWatcher = new FigmaWatcherService({
    store: activeStore,
    getStore: () => activeStore,
    getConfig: readCurrentConfig,
    getFigmaToken: () => oauthManager.ensureFreshToken('figma-mcp', vault, 'FIGMA_ACCESS_TOKEN'),
    getOrchestrator: () => activeOrchestrator,
    onDriveJob: triggerDrive,
    onBroadcast: broadcastSse,
    fetchImpl,
    restApiBaseUrl: options.figmaRestApiBaseUrl,
  });
  figmaWatcher.start();

  const applySwitchedWorkspace = async (next: ActiveWorkspaceBundle) => {
    activeStore = next.store;
    activeArtifacts = next.artifacts;
    activeProjectName = next.projectName;
    activeRepoRoot = next.repoRoot;
    activeTokenService = next.tokenService;
    activeOrchestrator = next.orchestrator;
    void scheduleExistingPausedJobs();
    recalledFromPath = null;
    isFallbackHub = false;

    bindEventBus(options.eventBus ?? activeOrchestrator?.eventBus);
    figmaWatcher.reconfigure();

    const cfg = readCurrentConfig();
    const workspacesPayload = buildWorkspacesPayload();
    broadcastSse('workspace_switched', workspacesPayload);
    broadcastSse('auth_updated', {
      connections: buildConnectionsMap(cfg),
      interactiveEnabled: Boolean(activeOrchestrator),
    });
    if (cfg) {
      broadcastSse('config_updated', buildConfigPayload(cfg));
    }
    broadcastSse('figma_watch_updated', await figmaWatcher.getStatus());
    return workspacesPayload;
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', `http://${host}:${port}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ project: activeProjectName })}\n\n`);
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/workspaces') {
      sendJson(res, 200, buildWorkspacesPayload());
      return;
    }

    if (req.method === 'GET' && pathname === '/api/models') {
      try {
        const forceRefresh =
          url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
        const catalog = options.discoverModels
          ? await options.discoverModels({ forceRefresh })
          : await modelDiscovery.discover({ vault, fetchImpl, forceRefresh });
        const cfg = readCurrentConfig();
        sendJson(res, 200, {
          ...catalog,
          preferredModel: cfg?.routing.preferredModel ?? 'auto',
          fallbackMode: cfg?.routing.fallbackMode ?? 'auto',
          roleOverrides: cfg?.routing.roleOverrides ?? {},
        });
      } catch (err) {
        sendJson(res, 500, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/ghost/chat') {
      try {
        const body = await readJsonBody(req);
        const message = typeof body.message === 'string' ? body.message.trim() : '';
        if (!message) {
          sendJson(res, 400, { error: 'message is required.' });
          return;
        }
        const history: GhostChatHistoryTurn[] = Array.isArray(body.history)
          ? (body.history as Array<{ role?: string; text?: string }>)
              .filter(
                (h) =>
                  (h.role === 'user' || h.role === 'assistant') &&
                  typeof h.text === 'string' &&
                  h.text.trim().length > 0,
              )
              .map((h) => ({ role: h.role as 'user' | 'assistant', text: h.text!.trim() }))
          : [];
        const attachmentContext =
          typeof body.attachmentContext === 'string' ? body.attachmentContext : undefined;
        const jobId = typeof body.jobId === 'string' && body.jobId.trim() ? body.jobId.trim() : null;

        let jobContext = null;
        if (jobId) {
          const job = await activeStore.getJob(jobId);
          if (job) {
            const events = await activeStore.listEvents(job.id, 30);
            const artifactNames = activeArtifacts.listArtifacts(job.id);
            const structured = buildStructuredArtifacts(activeArtifacts, job.id, artifactNames);
            jobContext = { job, events, structured };
          }
        }

        const catalog = options.discoverModels
          ? await options.discoverModels({ forceRefresh: false })
          : await modelDiscovery.discover({ vault, fetchImpl });

        const result = await runGhostChatTurn({
          message,
          history,
          attachmentContext,
          projectName: activeProjectName,
          repoRoot: activeRepoRoot,
          config: readCurrentConfig(),
          jobContext,
          catalog,
          vault,
          fetchImpl,
          runner: options.ghostChatRunner,
        });
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/workspaces/switch') {
      if (!options.switchWorkspace) {
        sendJson(res, 503, { error: 'Live workspace switching is not enabled on this server.' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const targetRoot = typeof body.repoRoot === 'string' ? body.repoRoot.trim() : '';
        if (!targetRoot) {
          sendJson(res, 400, { error: 'repoRoot is required.' });
          return;
        }
        const switched = await options.switchWorkspace(targetRoot);
        const payload = await applySwitchedWorkspace(switched);
        sendJson(res, 200, { ok: true, ...payload });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/github/repos') {
      const token = vault.resolveSecret('github', 'GITHUB_TOKEN');
      if (!token) {
        sendJson(res, 401, {
          error: 'Connect GitHub first to browse and configure repositories from your portfolio.',
        });
        return;
      }
      try {
        const cfg = readCurrentConfig();
        const query = url.searchParams.get('q') ?? undefined;
        const perPageRaw = Number(url.searchParams.get('per_page') ?? '50');
        const perPage = Number.isFinite(perPageRaw) ? perPageRaw : 50;
        const repos = await listGitHubPortfolioRepos(token, {
          apiBaseUrl: options.githubApiBaseUrl ?? cfg?.github.apiBaseUrl ?? 'https://api.github.com',
          query,
          perPage,
          fetchImpl,
        });
        const activeNormalized = activeRepoRoot ? path.resolve(activeRepoRoot).toLowerCase() : null;
        const enriched = repos.map((repo) => {
          const fromRegistry = workspaceRegistry.findByGitHubRepo(repo.fullName);
          const portfolioDir = workspaceRegistry.getPortfolioCloneDir(repo.owner, repo.name);
          const localPath =
            fromRegistry?.repoRoot ?? (isRicStackRepo(portfolioDir) ? portfolioDir : null);
          const isActive = Boolean(
            localPath && activeNormalized && path.resolve(localPath).toLowerCase() === activeNormalized,
          );
          return {
            ...repo,
            configured: Boolean(localPath),
            localPath,
            isActive,
          };
        });
        sendJson(res, 200, { repos: enriched });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/github/repos/configure') {
      if (!options.configurePortfolioRepo) {
        sendJson(res, 503, { error: 'GitHub portfolio configuration is not enabled on this server.' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const owner = typeof body.owner === 'string' ? body.owner.trim() : '';
        const repo = typeof body.repo === 'string' ? body.repo.trim() : '';
        const cloneUrl = typeof body.cloneUrl === 'string' ? body.cloneUrl.trim() : '';
        const defaultBranch =
          typeof body.defaultBranch === 'string' && body.defaultBranch.trim()
            ? body.defaultBranch.trim()
            : undefined;
        if (!owner || !repo || !cloneUrl) {
          sendJson(res, 400, { error: 'owner, repo, and cloneUrl are required.' });
          return;
        }
        const configured = await options.configurePortfolioRepo({
          owner,
          repo,
          cloneUrl,
          defaultBranch,
        });
        const payload = await applySwitchedWorkspace(configured);
        sendJson(res, 200, { ok: true, ...payload });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/overview') {
      const jobs = await activeStore.listJobs();
      const byStage: Record<string, number> = {};
      let totalCostUsd = 0;
      for (const j of jobs) {
        byStage[j.stage] = (byStage[j.stage] ?? 0) + 1;
        totalCostUsd += j.costUsd;
      }
      sendJson(res, 200, {
        projectName: activeProjectName,
        totalJobs: jobs.length,
        byStage,
        totalCostUsd: Number(totalCostUsd.toFixed(6)),
        interactiveEnabled: Boolean(activeOrchestrator),
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/jobs') {
      const jobs = await activeStore.listJobs();
      sendJson(res, 200, { jobs });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/activity') {
      const [events, notifications] = await Promise.all([
        activeStore.listEvents(undefined, 50),
        activeStore.listNotifications(),
      ]);
      sendJson(res, 200, { events, notifications });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/config') {
      const config = readCurrentConfig();
      if (!config) {
        sendJson(res, 404, { error: 'Repository configuration (.ricstack/config.yaml) not available.' });
        return;
      }
      sendJson(res, 200, buildConfigPayload(config));
      return;
    }

    if (req.method === 'PUT' && pathname === '/api/config') {
      if (!activeRepoRoot) {
        sendJson(res, 503, { error: 'Configuration saving requires repoRoot to be attached.' });
        return;
      }
      const current = readCurrentConfig();
      if (!current) {
        sendJson(res, 404, { error: 'Repository configuration (.ricstack/config.yaml) not found.' });
        return;
      }
      try {
        const patch = await readJsonBody(req);
        const next: RicStackConfig = structuredClone(current);

        if (patch.figma && typeof patch.figma === 'object') {
          if (typeof patch.figma.enabled === 'boolean') next.figma.enabled = patch.figma.enabled;
          if (typeof patch.figma.mcpUrl === 'string' && patch.figma.mcpUrl.trim()) {
            next.figma.mcpUrl = patch.figma.mcpUrl.trim();
          }
          if (typeof patch.figma.designUrl === 'string') {
            const trimmed = patch.figma.designUrl.trim();
            if (trimmed) {
              const parsed = parseFigmaDesignUrl(trimmed);
              if (!parsed.valid) {
                sendJson(res, 400, { error: `Invalid Figma design URL: ${parsed.error}` });
                return;
              }
              next.figma.designUrl = trimmed;
            } else {
              delete next.figma.designUrl;
            }
          }
          if (patch.figma.watch && typeof patch.figma.watch === 'object') {
            if (typeof patch.figma.watch.enabled === 'boolean') {
              next.figma.watch.enabled = patch.figma.watch.enabled;
            }
            if (typeof patch.figma.watch.intervalMinutes === 'number') {
              next.figma.watch.intervalMinutes = Math.max(
                1,
                Math.min(1440, Math.round(patch.figma.watch.intervalMinutes)),
              );
            }
            if (typeof patch.figma.watch.notifyEmail === 'boolean') {
              next.figma.watch.notifyEmail = patch.figma.watch.notifyEmail;
            }
          }
        }

        if (patch.mcp && typeof patch.mcp === 'object' && Array.isArray(patch.mcp.servers)) {
          next.mcp = {
            servers: (patch.mcp.servers as McpServerConfig[]).map((srv) => ({
              id: String(srv.id ?? '').trim(),
              name: String(srv.name ?? '').trim(),
              ...(srv.preset ? { preset: srv.preset } : {}),
              enabled: Boolean(srv.enabled),
              transport: srv.transport === 'stdio' ? 'stdio' : 'http',
              ...(typeof srv.url === 'string' && srv.url.trim() ? { url: srv.url.trim() } : {}),
              ...(typeof srv.command === 'string' && srv.command.trim()
                ? { command: srv.command.trim() }
                : {}),
              ...(Array.isArray(srv.args) ? { args: srv.args.map(String) } : {}),
              ...(typeof srv.authEnvVar === 'string' && srv.authEnvVar.trim()
                ? { authEnvVar: srv.authEnvVar.trim() }
                : {}),
              ...(srv.headers && typeof srv.headers === 'object' ? { headers: srv.headers } : {}),
            })),
          };
        }

        if (patch.workflow && typeof patch.workflow === 'object') {
          if (typeof patch.workflow.maxRounds === 'number') {
            next.workflow.maxRounds = patch.workflow.maxRounds;
          }
          if (typeof patch.workflow.autoMergeApproved === 'boolean') {
            next.workflow.autoMergeApproved = patch.workflow.autoMergeApproved;
          }
          if (typeof patch.workflow.enableArchitectStage === 'boolean') {
            next.workflow.enableArchitectStage = patch.workflow.enableArchitectStage;
          }
          if (patch.workflow.approvalCheckpoints && typeof patch.workflow.approvalCheckpoints === 'object') {
            const ac = patch.workflow.approvalCheckpoints;
            if (typeof ac.afterArchitecture === 'boolean') {
              next.workflow.approvalCheckpoints.afterArchitecture = ac.afterArchitecture;
            }
            if (typeof ac.onEscalation === 'boolean') {
              next.workflow.approvalCheckpoints.onEscalation = ac.onEscalation;
            }
            if (typeof ac.beforeDelivery === 'boolean') {
              next.workflow.approvalCheckpoints.beforeDelivery = ac.beforeDelivery;
            }
          }
        }

        let routingChanged = false;
        if (patch.routing && typeof patch.routing === 'object') {
          if (patch.routing.fallbackMode === 'auto' || patch.routing.fallbackMode === 'strict') {
            next.routing.fallbackMode = patch.routing.fallbackMode;
            routingChanged = true;
          }
          if (typeof patch.routing.preferredModel === 'string') {
            const trimmed = patch.routing.preferredModel.trim();
            if (trimmed && trimmed !== 'auto') {
              next.routing.preferredModel = trimmed;
            } else {
              delete next.routing.preferredModel;
            }
            routingChanged = true;
          }
          if (patch.routing.roleOverrides && typeof patch.routing.roleOverrides === 'object') {
            const cleaned: Record<string, { runtime: string; model: string }> = {};
            for (const [role, val] of Object.entries(
              patch.routing.roleOverrides as Record<string, any>,
            )) {
              if (val && typeof val.model === 'string' && val.model.trim()) {
                cleaned[role] = {
                  runtime: typeof val.runtime === 'string' && val.runtime.trim() ? val.runtime.trim() : 'native',
                  model: val.model.trim(),
                };
              }
            }
            if (Object.keys(cleaned).length > 0) {
              next.routing.roleOverrides = cleaned;
            } else {
              delete next.routing.roleOverrides;
            }
            routingChanged = true;
          }
        }

        if (patch.github && typeof patch.github === 'object') {
          if (typeof patch.github.owner === 'string') {
            if (patch.github.owner.trim()) next.github.owner = patch.github.owner.trim();
            else delete next.github.owner;
          }
          if (typeof patch.github.repo === 'string') {
            if (patch.github.repo.trim()) next.github.repo = patch.github.repo.trim();
            else delete next.github.repo;
          }
          if (patch.github.labels && typeof patch.github.labels.queue === 'string' && patch.github.labels.queue.trim()) {
            next.github.labels.queue = patch.github.labels.queue.trim();
          }
        }

        if (patch.notifications && typeof patch.notifications === 'object') {
          if (typeof patch.notifications.publicBaseUrl === 'string' && patch.notifications.publicBaseUrl.trim()) {
            next.notifications.publicBaseUrl = patch.notifications.publicBaseUrl.trim();
          }
          if (patch.notifications.email && typeof patch.notifications.email === 'object') {
            const em = patch.notifications.email;
            if (em.provider === 'mailmoose' || em.provider === 'zoho' || em.provider === 'none') {
              next.notifications.email.provider = em.provider;
            }
            if (
              em.zohoRegion === 'com' ||
              em.zohoRegion === 'eu' ||
              em.zohoRegion === 'in' ||
              em.zohoRegion === 'com.au' ||
              em.zohoRegion === 'jp'
            ) {
              next.notifications.email.zohoRegion = em.zohoRegion;
            }
            if (typeof em.from === 'string') {
              if (em.from.trim()) next.notifications.email.from = em.from.trim();
              else delete next.notifications.email.from;
            }
            if (Array.isArray(em.defaultRecipients)) {
              next.notifications.email.defaultRecipients = em.defaultRecipients
                .map((r: unknown) => String(r).trim())
                .filter(Boolean);
            }
          }
        }

        const saved = saveRepoConfig(activeRepoRoot, next);
        if (activeOrchestrator) {
          Object.assign(activeOrchestrator.config, saved);
        }
        if ((!activeOrchestrator || routingChanged) && options.rebuildOrchestrator) {
          await hotAttachOrchestrator();
        }
        if (!isFallbackHub) {
          try {
            workspaceRegistry.recordOpened(activeRepoRoot, {
              name: saved.project.name,
              ...(saved.github.owner ? { githubOwner: saved.github.owner } : {}),
              ...(saved.github.repo ? { githubRepo: saved.github.repo } : {}),
            });
          } catch {
            // ignore registry write failure
          }
        }
        figmaWatcher.reconfigure();
        const payload = buildConfigPayload(saved);
        broadcastSse('config_updated', payload);
        sendJson(res, 200, payload);
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/figma/watch') {
      const status = await figmaWatcher.getStatus();
      sendJson(res, 200, status);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/figma/watch/check') {
      try {
        const result = await figmaWatcher.checkNow();
        const watch = await figmaWatcher.getStatus();
        sendJson(res, 200, { ...result, watch });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    const figmaProposalMatch = /^\/api\/figma\/watch\/proposals\/([^/]+)\/(approve|dismiss)$/.exec(
      pathname,
    );
    if (req.method === 'POST' && figmaProposalMatch) {
      const proposalId = decodeURIComponent(figmaProposalMatch[1]!);
      const action = figmaProposalMatch[2] as 'approve' | 'dismiss';
      try {
        if (action === 'approve') {
          const result = await figmaWatcher.approveProposal(proposalId);
          const watch = await figmaWatcher.getStatus();
          sendJson(res, 200, { ...result, watch });
        } else {
          const result = await figmaWatcher.dismissProposal(proposalId);
          const watch = await figmaWatcher.getStatus();
          sendJson(res, 200, { ...result, watch });
        }
      } catch (err) {
        const msg = (err as Error).message;
        sendJson(res, msg.includes('Connect GitHub') ? 503 : 400, { error: msg });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/auth/connections') {
      const cfg = readCurrentConfig();
      sendJson(res, 200, {
        connections: buildConnectionsMap(cfg),
        interactiveEnabled: Boolean(activeOrchestrator),
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/auth/connect') {
      try {
        const body = await readJsonBody(req);
        const connectionId = typeof body.connectionId === 'string' ? body.connectionId.trim() : '';
        const token = typeof body.token === 'string' ? body.token.trim() : '';
        const verify = body.verify !== false;
        const customLabel =
          typeof body.accountLabel === 'string' && body.accountLabel.trim()
            ? body.accountLabel.trim()
            : undefined;
        const resourceUrl =
          typeof body.resourceUrl === 'string' && body.resourceUrl.trim()
            ? body.resourceUrl.trim()
            : undefined;

        if (!connectionId || !/^(github|figma-mcp|openai|anthropic|gemini|mailmoose|mcp:[a-zA-Z0-9._-]+)$/.test(connectionId)) {
          sendJson(res, 400, { error: 'Invalid connectionId.' });
          return;
        }
        if (!token) {
          sendJson(res, 400, { error: 'Token or API key is required.' });
          return;
        }

        const cfg = readCurrentConfig();
        let accountLabel = customLabel;
        let avatarUrl: string | undefined;
        let scopes: string[] | undefined;

        if (verify) {
          if (connectionId === 'github') {
            const gh = await verifyGitHubToken(
              token,
              cfg?.github.apiBaseUrl ?? 'https://api.github.com',
              fetchImpl,
            );
            accountLabel = `@${gh.login}`;
            avatarUrl = gh.avatarUrl;
            scopes = gh.scopes;
          } else if (connectionId === 'figma-mcp') {
            const fg = await verifyFigmaToken(token, fetchImpl);
            accountLabel = fg.handle;
            avatarUrl = fg.imgUrl;
          } else if (connectionId === 'openai') {
            const ai = await verifyOpenAiKey(
              token,
              process.env.OPENAI_BASE_URL ?? 'https://api.openai.com/v1',
              fetchImpl,
            );
            accountLabel =
              ai.modelCount > 0 ? `OpenAI (${ai.modelCount} models)` : 'OpenAI Connected';
          } else if (connectionId === 'anthropic') {
            const claude = await verifyAnthropicKey(
              token,
              process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com',
              fetchImpl,
            );
            accountLabel =
              claude.modelCount > 0 ? `Anthropic (${claude.modelCount} models)` : 'Anthropic Connected';
          } else if (connectionId === 'gemini') {
            const gem = await verifyGeminiKey(
              token,
              process.env.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta',
              fetchImpl,
            );
            accountLabel =
              gem.modelCount > 0 ? `Gemini (${gem.modelCount} models)` : 'Gemini Connected';
          } else if (connectionId === 'mailmoose') {
            accountLabel = accountLabel ?? 'MailMoose API';
          } else {
            accountLabel = accountLabel ?? 'Bearer Token';
          }
        }

        vault.set(connectionId, {
          method: 'token',
          accessToken: token,
          tokenType: 'Bearer',
          ...(accountLabel ? { accountLabel } : {}),
          ...(avatarUrl ? { avatarUrl } : {}),
          ...(scopes && scopes.length > 0 ? { scopes } : {}),
          ...(resourceUrl ? { resourceUrl } : {}),
        });

        await hotAttachOrchestrator();
        const connections = buildConnectionsMap(readCurrentConfig());
        sendJson(res, 200, {
          ok: true,
          connection: connections[connectionId] ?? vault.getSummary(connectionId),
          connections,
          interactiveEnabled: Boolean(activeOrchestrator),
        });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/auth/disconnect') {
      try {
        const body = await readJsonBody(req);
        const connectionId = typeof body.connectionId === 'string' ? body.connectionId.trim() : '';
        if (!connectionId) {
          sendJson(res, 400, { error: 'connectionId is required.' });
          return;
        }
        vault.delete(connectionId);
        await hotAttachOrchestrator();
        const connections = buildConnectionsMap(readCurrentConfig());
        sendJson(res, 200, {
          ok: true,
          connections,
          interactiveEnabled: Boolean(activeOrchestrator),
        });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/auth/mcp/start') {
      try {
        const body = await readJsonBody(req);
        const connectionId = typeof body.connectionId === 'string' ? body.connectionId.trim() : '';
        const mcpUrl = typeof body.mcpUrl === 'string' ? body.mcpUrl.trim() : '';
        if (!connectionId || !mcpUrl) {
          sendJson(res, 400, { error: 'connectionId and mcpUrl are required.' });
          return;
        }
        const originHost = req.headers.host || `${host}:${actualPort}`;
        const redirectUri = `http://${originHost}/api/auth/mcp/callback`;
        const result = await oauthManager.startFlow({
          connectionId,
          mcpUrl,
          redirectUri,
          clientId: typeof body.clientId === 'string' ? body.clientId : undefined,
          clientSecret: typeof body.clientSecret === 'string' ? body.clientSecret : undefined,
          scopes: Array.isArray(body.scopes) ? body.scopes.map(String) : undefined,
        });
        sendJson(res, 200, result);
      } catch (err) {
        const code = err instanceof McpOAuthError ? err.code : 'OAUTH_ERROR';
        sendJson(res, 400, { error: (err as Error).message, code });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/auth/mcp/callback') {
      try {
        const completed = await oauthManager.completeCallback(
          {
            code: url.searchParams.get('code'),
            state: url.searchParams.get('state'),
            error: url.searchParams.get('error'),
            errorDescription: url.searchParams.get('error_description'),
          },
          vault,
        );
        await hotAttachOrchestrator();
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(
          renderOAuthCallbackHtml({
            ok: true,
            connectionId: completed.connectionId,
            title: 'MCP Server Connected',
            message: `Encrypted OAuth credentials saved for ${completed.connectionId}. You can return to RicStack.`,
          }),
        );
      } catch (err) {
        res.writeHead(400, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(
          renderOAuthCallbackHtml({
            ok: false,
            title: 'MCP Authorization Failed',
            message: (err as Error).message,
          }),
        );
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/auth/github/device/start') {
      try {
        const body = await readJsonBody(req);
        const clientId =
          (typeof body.clientId === 'string' && body.clientId.trim()) ||
          process.env.RICSTACK_GITHUB_CLIENT_ID?.trim() ||
          '';
        const scope = typeof body.scope === 'string' && body.scope.trim() ? body.scope.trim() : 'repo read:user';
        const started = await githubDeviceFlow.start(clientId, scope);
        sendJson(res, 200, started);
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/auth/github/device/poll') {
      try {
        const body = await readJsonBody(req);
        const flowId = typeof body.flowId === 'string' ? body.flowId.trim() : '';
        if (!flowId) {
          sendJson(res, 400, { error: 'flowId is required.' });
          return;
        }
        const cfg = readCurrentConfig();
        const result = await githubDeviceFlow.poll(
          flowId,
          vault,
          cfg?.github.apiBaseUrl ?? 'https://api.github.com',
        );
        if (result.status === 'connected') {
          await hotAttachOrchestrator();
          sendJson(res, 200, {
            ...result,
            connections: buildConnectionsMap(readCurrentConfig()),
            interactiveEnabled: Boolean(activeOrchestrator),
          });
          return;
        }
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/auth/zoho/start') {
      try {
        const body = await readJsonBody(req);
        const cfg = readCurrentConfig();
        const region = (
          ['com', 'eu', 'in', 'com.au', 'jp'].includes(String(body.region ?? ''))
            ? String(body.region)
            : cfg?.notifications.email.zohoRegion ?? 'com'
        ) as ZohoRegion;
        const clientId =
          (typeof body.clientId === 'string' && body.clientId.trim()) ||
          process.env.RICSTACK_ZOHO_CLIENT_ID?.trim() ||
          '';
        const clientSecret =
          (typeof body.clientSecret === 'string' && body.clientSecret.trim()) ||
          process.env.RICSTACK_ZOHO_CLIENT_SECRET?.trim() ||
          '';
        const originHost = req.headers.host || `${host}:${actualPort}`;
        const redirectUri = `http://${originHost}/api/auth/zoho/callback`;
        const started = zohoOAuth.startFlow({
          region,
          clientId,
          clientSecret,
          redirectUri,
          accountsBaseUrl: options.zohoAccountsBaseUrl,
          mailApiBaseUrl: options.zohoMailApiBaseUrl,
        });
        sendJson(res, 200, started);
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/auth/zoho/callback') {
      try {
        const completed = await zohoOAuth.completeCallback(
          {
            code: url.searchParams.get('code'),
            state: url.searchParams.get('state'),
            error: url.searchParams.get('error'),
            errorDescription: url.searchParams.get('error_description'),
          },
          vault,
        );
        await hotAttachOrchestrator();
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(
          renderOAuthCallbackHtml({
            ok: true,
            connectionId: 'zoho-mail',
            title: 'Zoho Mail Connected',
            message: `Authorized ${completed.primaryEmailAddress} via Zoho OAuth 2.0 (zero password stored). You can return to RicStack.`,
          }),
        );
      } catch (err) {
        res.writeHead(400, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(
          renderOAuthCallbackHtml({
            ok: false,
            title: 'Zoho Mail Authorization Failed',
            message: (err as Error).message,
          }),
        );
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/auth/zoho/test') {
      try {
        const body = await readJsonBody(req);
        const cfg = readCurrentConfig();
        const record = vault.get('zoho-mail');
        if (!record) {
          sendJson(res, 400, { error: 'Zoho Mail is not connected yet.' });
          return;
        }
        const to =
          (typeof body.to === 'string' && body.to.trim()) ||
          cfg?.notifications.email.defaultRecipients[0] ||
          record.accountLabel ||
          '';
        if (!to) {
          sendJson(res, 400, { error: 'Recipient email address is required.' });
          return;
        }
        const gw = new ZohoMailEmailGateway({
          vault,
          region: cfg?.notifications.email.zohoRegion ?? 'com',
          mailApiBaseUrl: options.zohoMailApiBaseUrl,
          fetchImpl,
        });
        const sent = await gw.send({
          to,
          subject: `[RicStack] Zoho Mail OAuth Connected (${activeProjectName})`,
          html: `<p>Your <strong>RicStack AI Software Factory</strong> is now connected to Zoho Mail via OAuth 2.0 (no password stored).</p><p>Approval links and job updates for <code>${escapeHtml(activeProjectName)}</code> will be delivered cleanly from your Zoho account.</p>`,
        });
        sendJson(res, 200, { ok: true, to, messageId: sent.messageId });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/mcp/test') {
      try {
        const body = await readJsonBody(req);
        const transport = body.transport === 'stdio' ? 'stdio' : 'http';
        if (transport === 'stdio') {
          sendJson(res, 200, {
            ok: false,
            latencyMs: 0,
            toolsCount: 0,
            toolNames: [],
            error: 'Live probing is supported for Streamable HTTP MCP servers; stdio servers run during CLI execution.',
          });
          return;
        }
        const mcpUrl = typeof body.url === 'string' ? body.url.trim() : '';
        const connectionId =
          typeof body.connectionId === 'string' && body.connectionId.trim()
            ? body.connectionId.trim()
            : undefined;
        const authEnvVar =
          typeof body.authEnvVar === 'string' && /^[A-Z0-9_]+$/.test(body.authEnvVar.trim())
            ? body.authEnvVar.trim()
            : undefined;
        const headers =
          body.headers && typeof body.headers === 'object'
            ? (body.headers as Record<string, string>)
            : undefined;

        let accessToken = connectionId
          ? await oauthManager.ensureFreshToken(connectionId, vault, authEnvVar)
          : undefined;

        // Inherit GitHub token for GitHub Remote MCP when no dedicated token is stored
        if (!accessToken && mcpUrl.includes('api.githubcopilot.com/mcp')) {
          accessToken = vault.resolveSecret('github', 'GITHUB_TOKEN');
        }
        if (!accessToken && mcpUrl.includes('mcp.figma.com')) {
          accessToken = await oauthManager.ensureFreshToken('figma-mcp', vault, 'FIGMA_ACCESS_TOKEN');
        }

        const result = await probeHttpMcpServer({
          url: mcpUrl,
          accessToken,
          authEnvVar,
          headers,
          fetchImpl,
        });
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/submissions') {
      if (!activeOrchestrator) {
        sendJson(res, 503, { error: 'Connect GitHub to enable live submissions & orchestration.' });
        return;
      }
      try {
        const body = await readJsonBody(req);
        const input: SubmissionInput = {
          title: String(body.title ?? ''),
          idea: String(body.idea ?? ''),
          ...(body.figmaUrl ? { figmaUrl: String(body.figmaUrl) } : {}),
          ...(body.requesterEmail ? { requesterEmail: String(body.requesterEmail) } : {}),
          ...(body.repoMode === 'create' || body.repoMode === 'existing'
            ? { repoMode: body.repoMode }
            : {}),
          ...(body.targetRepoOwner ? { targetRepoOwner: String(body.targetRepoOwner) } : {}),
          ...(body.targetRepoName ? { targetRepoName: String(body.targetRepoName) } : {}),
        };
        const job = await activeOrchestrator.submitIdea(input);
        triggerDrive(job.id);
        sendJson(res, 201, { job });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    const approvalMatch = /^\/api\/approvals\/([^/]+)$/.exec(pathname);
    if (approvalMatch) {
      const rawToken = decodeURIComponent(approvalMatch[1]!);
      if (req.method === 'GET') {
        const tokenService = getTokenService();
        if (!tokenService) {
          sendJson(res, 503, { error: 'Approval token service is not configured.' });
          return;
        }
        const verified = await tokenService.verifyToken(rawToken);
        if (!verified.valid) {
          sendJson(res, verified.reason === 'not_found' ? 404 : 410, {
            valid: false,
            reason: verified.reason,
          });
          return;
        }
        const job = await activeStore.getJob(verified.record.jobId);
        if (!job) {
          sendJson(res, 404, { valid: false, reason: 'job_not_found' });
          return;
        }
        const artifacts = activeArtifacts.listArtifacts(job.id);
        sendJson(res, 200, {
          valid: true,
          checkpoint: verified.record.checkpoint,
          recipientEmail: verified.record.recipientEmail,
          expiresAt: verified.record.expiresAt,
          job,
          artifacts,
        });
        return;
      }

      if (req.method === 'POST') {
        if (!activeOrchestrator) {
          sendJson(res, 503, { error: 'Orchestrator is not attached.' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          if (!isValidDecision(body.decision)) {
            sendJson(res, 400, { error: 'decision must be "approve", "changes", or "reject"' });
            return;
          }
          const comment = typeof body.comment === 'string' ? body.comment : undefined;
          const updated = await activeOrchestrator.resolveApprovalByToken(
            rawToken,
            body.decision,
            comment,
          );
          if (body.decision === 'approve' || body.decision === 'changes') {
            triggerDrive(updated.id);
          }
          sendJson(res, 200, { job: updated });
        } catch (err) {
          sendJson(res, 400, { error: (err as Error).message });
        }
        return;
      }
    }

    const jobRetryMatch = /^\/api\/jobs\/([^/]+)\/retry$/.exec(pathname);
    if (req.method === 'POST' && jobRetryMatch) {
      if (!activeOrchestrator) {
        sendJson(res, 503, { error: 'Connect GitHub to retry live orchestrator jobs.' });
        return;
      }
      const jobId = decodeURIComponent(jobRetryMatch[1]!);
      try {
        const existing = await activeStore.getJob(jobId);
        if (!existing) {
          sendJson(res, 404, { error: 'Job not found' });
          return;
        }
        const cleared = await activeOrchestrator.requestRetry(jobId, 'dashboard-user');
        triggerDrive(cleared.id);
        sendJson(res, 200, { ok: true, job: cleared });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    const jobActionMatch = /^\/api\/jobs\/([^/]+)\/(approve|feedback|reject)$/.exec(pathname);
    if (req.method === 'POST' && jobActionMatch) {
      if (!activeOrchestrator) {
        sendJson(res, 503, { error: 'Connect GitHub to enable orchestrator actions.' });
        return;
      }
      const jobId = decodeURIComponent(jobActionMatch[1]!);
      const action = jobActionMatch[2] as 'approve' | 'feedback' | 'reject';
      try {
        const body = await readJsonBody(req);
        const actor = typeof body.actor === 'string' && body.actor.trim() ? body.actor.trim() : 'dashboard-user';
        let updated;
        if (action === 'approve') {
          updated = await activeOrchestrator.resolveApprovalForJob(
            jobId,
            'approve',
            actor,
            typeof body.comment === 'string' ? body.comment : undefined,
          );
          triggerDrive(updated.id);
        } else if (action === 'feedback') {
          updated = await activeOrchestrator.submitHumanFeedback(
            jobId,
            actor,
            String(body.message ?? body.comment ?? ''),
          );
          triggerDrive(updated.id);
        } else {
          updated = await activeOrchestrator.rejectJob(
            jobId,
            actor,
            String(body.reason ?? body.comment ?? 'Rejected via dashboard'),
          );
        }
        sendJson(res, 200, { job: updated });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    const rawArtifactMatch = /^\/api\/jobs\/([^/]+)\/artifacts-raw\/(.+)$/.exec(pathname);
    if (req.method === 'GET' && rawArtifactMatch) {
      const jobId = decodeURIComponent(rawArtifactMatch[1]!);
      const artifactPath = decodeURIComponent(rawArtifactMatch[2]!);
      try {
        const buf = activeArtifacts.readBinary(jobId, artifactPath);
        if (buf === null) {
          sendJson(res, 404, { error: 'Artifact not found' });
          return;
        }
        const ext = path.extname(artifactPath).toLowerCase();
        const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
        res.writeHead(200, {
          'Content-Type': contentType,
          'Cache-Control': 'no-store',
        });
        res.end(buf);
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    const artifactMatch = /^\/api\/jobs\/([^/]+)\/artifacts\/(.+)$/.exec(pathname);
    if (req.method === 'GET' && artifactMatch) {
      const jobId = decodeURIComponent(artifactMatch[1]!);
      const artifactPath = decodeURIComponent(artifactMatch[2]!);
      try {
        const content = activeArtifacts.readText(jobId, artifactPath);
        if (content === null) {
          sendJson(res, 404, { error: 'Artifact not found' });
          return;
        }
        sendJson(res, 200, { jobId, path: artifactPath, content });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    const diffMatch = /^\/api\/jobs\/([^/]+)\/diff$/.exec(pathname);
    if (req.method === 'GET' && diffMatch) {
      const jobId = decodeURIComponent(diffMatch[1]!);
      const job = await activeStore.getJob(jobId);
      if (!job) {
        sendJson(res, 404, { error: 'Job not found' });
        return;
      }
      if (!fs.existsSync(job.worktreePath)) {
        sendJson(res, 200, {
          available: false,
          branch: job.branch,
          baseBranch: activeOrchestrator?.config.git.baseBranch ?? 'main',
          files: [],
          diffText: '',
        });
        return;
      }
      try {
        const remote = activeOrchestrator?.config.git.remote ?? 'origin';
        const baseBranch = activeOrchestrator?.config.git.baseBranch ?? 'main';
        const baseRef = `${remote}/${baseBranch}`;
        const git = new GitManager(job.worktreePath);
        const [files, diffText] = await Promise.all([
          git.getDiffFiles(job.worktreePath, baseRef),
          git.getDiffText(job.worktreePath, baseRef, 80_000),
        ]);
        sendJson(res, 200, {
          available: true,
          branch: job.branch,
          baseBranch,
          files,
          diffText,
        });
      } catch (err) {
        sendJson(res, 200, {
          available: false,
          branch: job.branch,
          baseBranch: activeOrchestrator?.config.git.baseBranch ?? 'main',
          files: [],
          diffText: '',
          note: (err as Error).message,
        });
      }
      return;
    }

    const jobMatch = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
    if (req.method === 'DELETE' && jobMatch) {
      const jobId = decodeURIComponent(jobMatch[1]!);
      try {
        const deleted = await activeStore.deleteJob(jobId);
        if (!deleted) {
          sendJson(res, 404, { error: 'Job not found' });
          return;
        }

        let artifactsRemoved = false;
        try {
          artifactsRemoved = activeArtifacts.deleteJobArtifacts(deleted.id);
        } catch {
          // Ignore artifact cleanup error if already gone
        }

        let worktreeCleaned = false;
        if (activeRepoRoot) {
          try {
            const cfg = readCurrentConfig();
            const baseBranch = cfg?.git.baseBranch ?? 'main';
            const branchPrefix = cfg?.git.branchPrefix ?? 'ricstack/';
            const safeBranch =
              deleted.branch &&
              deleted.branch !== baseBranch &&
              deleted.branch !== 'main' &&
              deleted.branch !== 'master' &&
              deleted.branch.startsWith(branchPrefix)
                ? deleted.branch
                : undefined;
            if (deleted.worktreePath && fs.existsSync(deleted.worktreePath)) {
              const git = new GitManager(activeRepoRoot);
              await git.removeWorktree(deleted.worktreePath, safeBranch);
              worktreeCleaned = true;
            }
          } catch {
            // Never fail job deletion if git worktree cleanup fails
          }
        }

        broadcastSse('job_deleted', { jobId: deleted.id });
        sendJson(res, 200, {
          ok: true,
          deleted,
          artifactsRemoved,
          worktreeCleaned,
        });
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'GET' && jobMatch) {
      const jobId = decodeURIComponent(jobMatch[1]!);
      const job = await activeStore.getJob(jobId);
      if (!job) {
        sendJson(res, 404, { error: 'Job not found' });
        return;
      }
      const [rounds, reviews, usage, events, notifications] = await Promise.all([
        activeStore.listRounds(job.id),
        activeStore.listReviews(job.id),
        activeStore.listUsage(job.id),
        activeStore.listEvents(job.id, 100),
        activeStore.listNotifications(job.id),
      ]);
      const artifacts = activeArtifacts.listArtifacts(job.id);
      const structured = buildStructuredArtifacts(activeArtifacts, job.id, artifacts);
      sendJson(res, 200, { job, rounds, reviews, usage, events, notifications, artifacts, structured });
      return;
    }

    if (req.method === 'GET' && !pathname.startsWith('/api/')) {
      const safeRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
      const candidate = path.resolve(webDir, safeRel);
      if (candidate.startsWith(path.resolve(webDir)) && serveStaticFile(res, candidate)) {
        return;
      }
      const indexFile = path.join(webDir, 'index.html');
      if (serveStaticFile(res, indexFile)) {
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('RicStack Dashboard API is running. Run `npm run build` in packages/dashboard to build the web UI.');
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  };

  const server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: (err as Error).message });
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve());
  });

  const addr = server.address();
  actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}`;

  return {
    url,
    port: actualPort,
    close: async () => {
      figmaWatcher.stop();
      for (const timer of resumeTimers.values()) clearTimeout(timer);
      resumeTimers.clear();
      unsubEvent?.();
      unsubJob?.();
      for (const client of sseClients) {
        client.end();
      }
      sseClients.clear();
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
