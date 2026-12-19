import fs from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadRepoConfig,
  saveRepoConfig,
  type ApproverOutput,
  type ArchitectureOutput,
  type BuilderOutput,
  type DesignBriefOutput,
  type GateResult,
  type HumanApprovalAction,
  type IntakeOutput,
  type McpServerConfig,
  type ReviewOutput,
  type RicStackConfig,
  type SpecOutput,
  type SubmissionInput,
} from '@ricstack/core';
import { GitManager } from '@ricstack/execution';
import type { ApprovalTokenService } from '@ricstack/notifications';
import type { OrchestratorEventBus, RicStackOrchestrator } from '@ricstack/orchestrator';
import type { ArtifactStore, PersistenceStore } from '@ricstack/persistence';
import { parseFigmaDesignUrl, probeHttpMcpServer } from './mcp-probe.js';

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

export interface DashboardServerOptions {
  store: PersistenceStore;
  artifacts: ArtifactStore;
  projectName: string;
  repoRoot?: string;
  eventBus?: OrchestratorEventBus;
  orchestrator?: RicStackOrchestrator;
  tokenService?: ApprovalTokenService;
  autoDriveOnAction?: boolean;
  host?: string;
  port?: number;
  webDir?: string;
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

export async function startDashboardServer(options: DashboardServerOptions): Promise<RunningDashboard> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4173;
  const webDir = options.webDir ?? DEFAULT_WEB_DIR;
  const autoDrive = options.autoDriveOnAction ?? true;
  const eventBus = options.eventBus ?? options.orchestrator?.eventBus;
  const tokenService = options.tokenService ?? options.orchestrator?.notifier?.tokenService;
  const sseClients = new Set<ServerResponse>();

  const broadcastSse = (eventName: string, payload: unknown) => {
    const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      client.write(data);
    }
  };

  const unsubEvent = eventBus?.onEvent((ev) => {
    broadcastSse('job_event', ev);
  });

  const unsubJob = eventBus?.onJobUpdated((job) => {
    broadcastSse('job_updated', job);
  });

  const readCurrentConfig = (): RicStackConfig | null => {
    if (options.repoRoot) {
      try {
        return loadRepoConfig(options.repoRoot);
      } catch {
        // fallback below
      }
    }
    return options.orchestrator?.config ?? null;
  };

  const buildConfigPayload = (config: RicStackConfig) => {
    const envVars = new Set<string>([
      'GITHUB_TOKEN',
      'OPENAI_API_KEY',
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
      writable: Boolean(options.repoRoot),
      config,
      envStatus,
      figmaParsed: config.figma.designUrl ? parseFigmaDesignUrl(config.figma.designUrl) : null,
    };
  };

  const triggerDrive = (jobId: string) => {
    if (!autoDrive || !options.orchestrator) return;
    void options.orchestrator.driveJob(jobId).catch(() => {
      // Errors are recorded in PersistenceStore & emitted on eventBus
    });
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
      res.write(`event: connected\ndata: ${JSON.stringify({ project: options.projectName })}\n\n`);
      sseClients.add(res);
      req.on('close', () => {
        sseClients.delete(res);
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/overview') {
      const jobs = await options.store.listJobs();
      const byStage: Record<string, number> = {};
      let totalCostUsd = 0;
      for (const j of jobs) {
        byStage[j.stage] = (byStage[j.stage] ?? 0) + 1;
        totalCostUsd += j.costUsd;
      }
      sendJson(res, 200, {
        projectName: options.projectName,
        totalJobs: jobs.length,
        byStage,
        totalCostUsd: Number(totalCostUsd.toFixed(6)),
        interactiveEnabled: Boolean(options.orchestrator),
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/jobs') {
      const jobs = await options.store.listJobs();
      sendJson(res, 200, { jobs });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/activity') {
      const [events, notifications] = await Promise.all([
        options.store.listEvents(undefined, 50),
        options.store.listNotifications(),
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
      if (!options.repoRoot) {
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
            if (em.provider === 'mailmoose' || em.provider === 'none') {
              next.notifications.email.provider = em.provider;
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

        const saved = saveRepoConfig(options.repoRoot, next);
        if (options.orchestrator) {
          Object.assign(options.orchestrator.config, saved);
        }
        const payload = buildConfigPayload(saved);
        broadcastSse('config_updated', payload);
        sendJson(res, 200, payload);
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
        const authEnvVar =
          typeof body.authEnvVar === 'string' && /^[A-Z0-9_]+$/.test(body.authEnvVar.trim())
            ? body.authEnvVar.trim()
            : undefined;
        const headers =
          body.headers && typeof body.headers === 'object'
            ? (body.headers as Record<string, string>)
            : undefined;

        const result = await probeHttpMcpServer({ url: mcpUrl, authEnvVar, headers });
        sendJson(res, 200, result);
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/submissions') {
      if (!options.orchestrator) {
        sendJson(res, 503, { error: 'Orchestrator is not attached for live submissions.' });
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
        const job = await options.orchestrator.submitIdea(input);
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
        const job = await options.store.getJob(verified.record.jobId);
        if (!job) {
          sendJson(res, 404, { valid: false, reason: 'job_not_found' });
          return;
        }
        const artifacts = options.artifacts.listArtifacts(job.id);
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
        if (!options.orchestrator) {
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
          const updated = await options.orchestrator.resolveApprovalByToken(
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

    const jobActionMatch = /^\/api\/jobs\/([^/]+)\/(approve|feedback|reject)$/.exec(pathname);
    if (req.method === 'POST' && jobActionMatch) {
      if (!options.orchestrator) {
        sendJson(res, 503, { error: 'Orchestrator is not attached.' });
        return;
      }
      const jobId = decodeURIComponent(jobActionMatch[1]!);
      const action = jobActionMatch[2] as 'approve' | 'feedback' | 'reject';
      try {
        const body = await readJsonBody(req);
        const actor = typeof body.actor === 'string' && body.actor.trim() ? body.actor.trim() : 'dashboard-user';
        let updated;
        if (action === 'approve') {
          updated = await options.orchestrator.resolveApprovalForJob(
            jobId,
            'approve',
            actor,
            typeof body.comment === 'string' ? body.comment : undefined,
          );
          triggerDrive(updated.id);
        } else if (action === 'feedback') {
          updated = await options.orchestrator.submitHumanFeedback(
            jobId,
            actor,
            String(body.message ?? body.comment ?? ''),
          );
          triggerDrive(updated.id);
        } else {
          updated = await options.orchestrator.rejectJob(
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

    const artifactMatch = /^\/api\/jobs\/([^/]+)\/artifacts\/(.+)$/.exec(pathname);
    if (req.method === 'GET' && artifactMatch) {
      const jobId = decodeURIComponent(artifactMatch[1]!);
      const artifactPath = decodeURIComponent(artifactMatch[2]!);
      try {
        const content = options.artifacts.readText(jobId, artifactPath);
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
      const job = await options.store.getJob(jobId);
      if (!job) {
        sendJson(res, 404, { error: 'Job not found' });
        return;
      }
      if (!fs.existsSync(job.worktreePath)) {
        sendJson(res, 200, {
          available: false,
          branch: job.branch,
          baseBranch: options.orchestrator?.config.git.baseBranch ?? 'main',
          files: [],
          diffText: '',
        });
        return;
      }
      try {
        const remote = options.orchestrator?.config.git.remote ?? 'origin';
        const baseBranch = options.orchestrator?.config.git.baseBranch ?? 'main';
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
          baseBranch: options.orchestrator?.config.git.baseBranch ?? 'main',
          files: [],
          diffText: '',
          note: (err as Error).message,
        });
      }
      return;
    }

    const jobMatch = /^\/api\/jobs\/([^/]+)$/.exec(pathname);
    if (req.method === 'GET' && jobMatch) {
      const jobId = decodeURIComponent(jobMatch[1]!);
      const job = await options.store.getJob(jobId);
      if (!job) {
        sendJson(res, 404, { error: 'Job not found' });
        return;
      }
      const [rounds, reviews, usage, events, notifications] = await Promise.all([
        options.store.listRounds(job.id),
        options.store.listReviews(job.id),
        options.store.listUsage(job.id),
        options.store.listEvents(job.id, 100),
        options.store.listNotifications(job.id),
      ]);
      const artifacts = options.artifacts.listArtifacts(job.id);
      const structured = buildStructuredArtifacts(options.artifacts, job.id, artifacts);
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
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  const url = `http://${host}:${actualPort}`;

  return {
    url,
    port: actualPort,
    close: async () => {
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
