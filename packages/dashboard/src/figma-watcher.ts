import type {
  FigmaChangeProposalRecord,
  FigmaWatchStateRecord,
  JobRecord,
  RicStackConfig,
} from '@ricstack/core';
import {
  captureFigmaBaseline,
  diffFigmaSnapshots,
  makeFigmaWatchKey,
  parseFigmaUrl,
} from '@ricstack/figma';
import type { RicStackOrchestrator } from '@ricstack/orchestrator';
import type { PersistenceStore } from '@ricstack/persistence';

export interface FigmaWatchStatusPayload {
  configured: boolean;
  watchEnabled: boolean;
  intervalMinutes: number;
  notifyEmail: boolean;
  figmaUrl: string | null;
  state: FigmaWatchStateRecord | null;
  proposals: FigmaChangeProposalRecord[];
  pendingCount: number;
}

export interface FigmaWatchCheckResult {
  status: 'baseline_captured' | 'no_changes' | 'change_detected';
  state: FigmaWatchStateRecord;
  proposal: FigmaChangeProposalRecord | null;
}

export interface FigmaWatcherServiceOptions {
  store: PersistenceStore;
  getStore?: () => PersistenceStore;
  getConfig: () => RicStackConfig | null;
  getFigmaToken: () => Promise<string | undefined>;
  getOrchestrator: () => RicStackOrchestrator | undefined;
  onDriveJob: (jobId: string) => void;
  onBroadcast: (eventName: string, payload: unknown) => void;
  fetchImpl?: typeof fetch;
  restApiBaseUrl?: string;
}

export class FigmaWatcherService {
  private readonly opts: FigmaWatcherServiceOptions;
  private timer: NodeJS.Timeout | null = null;
  private checking = false;

  constructor(opts: FigmaWatcherServiceOptions) {
    this.opts = opts;
  }

  private store(): PersistenceStore {
    return this.opts.getStore ? this.opts.getStore() : this.opts.store;
  }

  start(): void {
    this.reconfigure();
  }

  reconfigure(): void {
    this.stop();
    const cfg = this.opts.getConfig();
    if (!cfg || !cfg.figma.enabled || !cfg.figma.designUrl || !cfg.figma.watch.enabled) {
      return;
    }
    const intervalMs = Math.max(60_000, cfg.figma.watch.intervalMinutes * 60_000);
    this.timer = setInterval(() => {
      void this.checkNow().catch(() => {
        // Error recorded into figma_watch_state.lastError
      });
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async getStatus(): Promise<FigmaWatchStatusPayload> {
    const cfg = this.opts.getConfig();
    const figmaUrl = cfg?.figma.designUrl?.trim() || null;
    let state: FigmaWatchStateRecord | null = null;

    if (figmaUrl) {
      try {
        const ref = parseFigmaUrl(figmaUrl);
        const watchKey = makeFigmaWatchKey(ref.fileKey, ref.nodeId ?? null);
        state = await this.store().getFigmaWatchState(watchKey);
      } catch {
        state = null;
      }
    }

    const proposals = await this.store().listFigmaChangeProposals({ limit: 25 });
    const pendingCount = proposals.filter((p) => p.status === 'pending_approval').length;

    return {
      configured: Boolean(figmaUrl && cfg?.figma.enabled),
      watchEnabled: Boolean(cfg?.figma.watch.enabled),
      intervalMinutes: cfg?.figma.watch.intervalMinutes ?? 10,
      notifyEmail: Boolean(cfg?.figma.watch.notifyEmail),
      figmaUrl,
      state,
      proposals,
      pendingCount,
    };
  }

  async checkNow(): Promise<FigmaWatchCheckResult> {
    if (this.checking) {
      throw new Error('A Figma design check is already running.');
    }
    const cfg = this.opts.getConfig();
    const figmaUrl = cfg?.figma.designUrl?.trim();
    if (!cfg || !figmaUrl) {
      throw new Error('Set a Project Figma Design URL in the Figma accordion first.');
    }

    const ref = parseFigmaUrl(figmaUrl);
    const watchKey = makeFigmaWatchKey(ref.fileKey, ref.nodeId ?? null);
    const existing = await this.store().getFigmaWatchState(watchKey);

    this.checking = true;
    try {
      const accessToken = await this.opts.getFigmaToken();
      const fresh = await captureFigmaBaseline({
        figmaUrl,
        mcpUrl: cfg.figma.mcpUrl,
        accessToken,
        restApiBaseUrl: this.opts.restApiBaseUrl,
        fetchImpl: this.opts.fetchImpl,
      });

      const now = new Date().toISOString();

      // First capture establishes baseline without raising a false-positive proposal
      if (!existing) {
        const saved = await this.store().upsertFigmaWatchState({
          watchKey,
          fileKey: fresh.fileKey,
          nodeId: fresh.nodeId,
          figmaUrl: fresh.figmaUrl,
          lastSource: fresh.source,
          lastVersionId: fresh.versionId,
          lastMetadataHash: fresh.metadataHash,
          lastVariablesHash: fresh.variablesHash,
          baseline: fresh,
          lastCheckedAt: now,
          lastError: null,
        });
        this.opts.onBroadcast('figma_watch_updated', await this.getStatus());
        return { status: 'baseline_captured', state: saved, proposal: null };
      }

      const diff = diffFigmaSnapshots(existing.baseline, fresh);
      const updatedState = await this.store().upsertFigmaWatchState({
        ...existing,
        figmaUrl: fresh.figmaUrl,
        lastSource: fresh.source,
        lastCheckedAt: now,
        lastError: null,
      });

      if (!diff.changed) {
        this.opts.onBroadcast('figma_watch_updated', await this.getStatus());
        return { status: 'no_changes', state: updatedState, proposal: null };
      }

      // Deduplicate against an already-pending proposal for the exact same version/hash
      const pending = await this.store().listFigmaChangeProposals({
        status: 'pending_approval',
        limit: 15,
      });
      const duplicate = pending.find(
        (p) =>
          p.watchKey === watchKey &&
          p.toVersionId === fresh.versionId &&
          p.nextBaseline.metadataHash === fresh.metadataHash &&
          p.nextBaseline.variablesHash === fresh.variablesHash,
      );

      if (duplicate) {
        this.opts.onBroadcast('figma_watch_updated', await this.getStatus());
        return { status: 'change_detected', state: updatedState, proposal: duplicate };
      }

      const proposal = await this.store().createFigmaChangeProposal({
        watchKey,
        fileKey: fresh.fileKey,
        nodeId: fresh.nodeId,
        figmaUrl: fresh.figmaUrl,
        detectionMode: fresh.source,
        fromVersionId: existing.baseline.versionId,
        toVersionId: fresh.versionId,
        author: fresh.author,
        title: diff.title,
        summary: diff.summary,
        diffMarkdown: diff.diffMarkdown,
        nextBaseline: fresh,
      });

      const payload = await this.getStatus();
      this.opts.onBroadcast('figma_change_detected', { proposal, watch: payload });
      this.opts.onBroadcast('figma_watch_updated', payload);

      return { status: 'change_detected', state: updatedState, proposal };
    } catch (err) {
      if (existing) {
        await this.store().upsertFigmaWatchState({
          ...existing,
          lastCheckedAt: new Date().toISOString(),
          lastError: (err as Error).message,
        });
        this.opts.onBroadcast('figma_watch_updated', await this.getStatus());
      }
      throw err;
    } finally {
      this.checking = false;
    }
  }

  async approveProposal(
    id: string,
  ): Promise<{ proposal: FigmaChangeProposalRecord; job: JobRecord }> {
    const proposal = await this.store().getFigmaChangeProposal(id);
    if (!proposal) {
      throw new Error('Figma change proposal not found.');
    }
    if (proposal.status !== 'pending_approval') {
      throw new Error(`Proposal is already ${proposal.status}.`);
    }

    const orchestrator = this.opts.getOrchestrator();
    if (!orchestrator) {
      throw new Error(
        'Connect GitHub in the dashboard first so RicStack can launch the implementation job.',
      );
    }

    const cfg = this.opts.getConfig();
    const job = await orchestrator.submitIdea({
      title: proposal.title,
      idea: proposal.diffMarkdown,
      figmaUrl: proposal.figmaUrl,
      requesterEmail: cfg?.notifications.email.defaultRecipients[0],
      repoMode: 'existing',
    });

    // Advance baseline to the approved Figma snapshot so we won't re-alert on the same edit
    await this.store().upsertFigmaWatchState({
      watchKey: proposal.watchKey,
      fileKey: proposal.fileKey,
      nodeId: proposal.nodeId,
      figmaUrl: proposal.figmaUrl,
      lastSource: proposal.nextBaseline.source,
      lastVersionId: proposal.nextBaseline.versionId,
      lastMetadataHash: proposal.nextBaseline.metadataHash,
      lastVariablesHash: proposal.nextBaseline.variablesHash,
      baseline: proposal.nextBaseline,
      lastCheckedAt: new Date().toISOString(),
      lastError: null,
    });

    const resolved = (await this.store().resolveFigmaChangeProposal(id, 'approved', job.id))!;
    this.opts.onDriveJob(job.id);
    this.opts.onBroadcast('figma_watch_updated', await this.getStatus());

    return { proposal: resolved, job };
  }

  async dismissProposal(id: string): Promise<{ proposal: FigmaChangeProposalRecord }> {
    const proposal = await this.store().getFigmaChangeProposal(id);
    if (!proposal) {
      throw new Error('Figma change proposal not found.');
    }
    if (proposal.status !== 'pending_approval') {
      throw new Error(`Proposal is already ${proposal.status}.`);
    }

    // Advance baseline so RicStack acknowledges this change and waits for the next Figma edit
    await this.store().upsertFigmaWatchState({
      watchKey: proposal.watchKey,
      fileKey: proposal.fileKey,
      nodeId: proposal.nodeId,
      figmaUrl: proposal.figmaUrl,
      lastSource: proposal.nextBaseline.source,
      lastVersionId: proposal.nextBaseline.versionId,
      lastMetadataHash: proposal.nextBaseline.metadataHash,
      lastVariablesHash: proposal.nextBaseline.variablesHash,
      baseline: proposal.nextBaseline,
      lastCheckedAt: new Date().toISOString(),
      lastError: null,
    });

    const resolved = (await this.store().resolveFigmaChangeProposal(id, 'dismissed', null))!;
    this.opts.onBroadcast('figma_watch_updated', await this.getStatus());
    return { proposal: resolved };
  }
}
