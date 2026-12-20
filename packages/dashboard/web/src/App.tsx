import * as React from 'react';
import { Bell, Plus, RotateCw } from '@/components/icons';
import { Confirmation } from '@/components/ai-elements/confirmation';
import { Plan } from '@/components/ai-elements/plan';
import { GlassToaster } from '@/components/liquid-glass/glass-toast';
import { Button } from '@/components/ui/button';
import { ApprovalPage } from '@/features/approvals/ApprovalPage';
import { PipelineBoardView } from '@/features/board/PipelineBoardView';
import { ConfigSidebar } from '@/features/config/ConfigSidebar';
import { ConnectAuthDialog, type AuthTarget } from '@/features/config/ConnectAuthDialog';
import { AgentOrchestratorPanel } from '@/features/operations/AgentOrchestratorPanel';
import { RollingNumber } from '@/features/operations/ops-motion';
import { formatCompactTokens, OpsPanel, OpsTabs, StatCard } from '@/features/operations/ops-ui';
import { OperationsProvidersTab } from '@/features/operations/OperationsProvidersTab';
import { OperationsUsageTab } from '@/features/operations/OperationsUsageTab';
import { OperationsWorkflowsTab } from '@/features/operations/OperationsWorkflowsTab';
import { SubmitIdeaDialog } from '@/features/submissions/SubmitIdeaDialog';
import { CodeArtifactsTab } from '@/features/workbench/CodeArtifactsTab';
import { NotificationsDrawer } from '@/features/workbench/NotificationsDrawer';
import { OrchestratorChatFloat } from '@/features/workbench/OrchestratorChatFloat';
import { RateLimitCountdown } from '@/features/workbench/RateLimitCountdown';
import { TopBar } from '@/features/workbench/TopBar';
import { api } from '@/lib/api';
import { humanErrorSummary, humanStageName } from '@/lib/humanize';
import { notify } from '@/lib/toast';
import {
  ACTIVE_STAGES,
  isRateLimitPaused,
  WAITING_STAGES,
  type DashboardConfigResponse,
  type FigmaWatchStatusResponse,
  type JobDetailResponse,
  type JobEventItem,
  type JobSummary,
  type NotificationItem,
  type OverviewResponse,
  type SystemModelsResponse,
  type WorkspacesResponse,
} from '@/lib/types';
import { formatCurrency } from '@/lib/utils';

type OperationsTab = 'overview' | 'workflows' | 'plan' | 'code' | 'usage' | 'providers';

export function App() {
  const approvalMatch = /^\/approvals\/([^/]+)$/.exec(window.location.pathname);
  if (approvalMatch) {
    return <ApprovalPage token={decodeURIComponent(approvalMatch[1]!)} />;
  }

  const [theme, setTheme] = React.useState<'dark' | 'light'>('dark');
  const [viewMode, setViewMode] = React.useState<'workbench' | 'board'>('workbench');
  const [activeTab, setActiveTab] = React.useState<OperationsTab>('overview');
  const [overview, setOverview] = React.useState<OverviewResponse | null>(null);
  const [workspaces, setWorkspaces] = React.useState<WorkspacesResponse | null>(null);
  const [modelsCatalog, setModelsCatalog] = React.useState<SystemModelsResponse | null>(null);
  const [modelsRefreshing, setModelsRefreshing] = React.useState(false);
  const [configData, setConfigData] = React.useState<DashboardConfigResponse | null>(null);
  const [figmaWatch, setFigmaWatch] = React.useState<FigmaWatchStatusResponse | null>(null);
  const [figmaWatchBusy, setFigmaWatchBusy] = React.useState(false);
  const [jobs, setJobs] = React.useState<JobSummary[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<JobDetailResponse | null>(null);
  const [connected, setConnected] = React.useState(false);
  const [submitOpen, setSubmitOpen] = React.useState(false);
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [authTarget, setAuthTarget] = React.useState<AuthTarget | null>(null);
  const [activity, setActivity] = React.useState<{
    events: JobEventItem[];
    notifications: NotificationItem[];
  }>({ events: [], notifications: [] });
  const [actionBusy, setActionBusy] = React.useState(false);
  const jobStagesRef = React.useRef<Map<string, string>>(new Map());
  const recalledToastShownRef = React.useRef(false);

  React.useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  const refreshList = React.useCallback(async () => {
    try {
      const [ov, list, act] = await Promise.all([
        api.getOverview(),
        api.getJobs(),
        api.getActivity(),
      ]);
      setOverview(ov);
      setJobs(list.jobs);
      for (const j of list.jobs) {
        if (!jobStagesRef.current.has(j.id)) {
          jobStagesRef.current.set(j.id, j.stage);
        }
      }
      setActivity(act);
      setSelectedId((prev) =>
        prev && list.jobs.some((j) => j.id === prev) ? prev : list.jobs[0]?.id ?? null,
      );
    } catch {
      // Handled gracefully while reconnecting
    }
  }, []);

  const refreshDetail = React.useCallback(async (jobId: string) => {
    try {
      const d = await api.getJobDetail(jobId);
      setDetail(d);
    } catch {
      setDetail(null);
    }
  }, []);

  const refreshConfig = React.useCallback(async () => {
    try {
      const cfg = await api.getConfig();
      setConfigData(cfg);
    } catch {
      // Optional if repo config unavailable
    }
  }, []);

  const refreshFigmaWatch = React.useCallback(async () => {
    try {
      const w = await api.getFigmaWatch();
      setFigmaWatch(w);
    } catch {
      // Optional
    }
  }, []);

  const refreshModels = React.useCallback(async (force = false) => {
    setModelsRefreshing(true);
    try {
      const res = await api.getModels(force);
      setModelsCatalog(res);
      return res;
    } catch {
      return null;
    } finally {
      setModelsRefreshing(false);
    }
  }, []);

  const refreshWorkspaces = React.useCallback(async () => {
    try {
      const ws = await api.getWorkspaces();
      setWorkspaces(ws);
      if (!recalledToastShownRef.current) {
        if (ws.recalledFromPath) {
          recalledToastShownRef.current = true;
          notify.info(
            `Recalled ${ws.activeProjectName}`,
            `No RicStack repo in "${ws.recalledFromPath}" — restored your last workspace.`,
          );
        } else if (ws.isFallbackHub) {
          recalledToastShownRef.current = true;
          notify.info(
            'Portfolio Hub ready',
            'Open the GitHub panel on the left to configure a repository from your GitHub portfolio.',
          );
        }
      }
    } catch {
      // Optional
    }
  }, []);

  const handleWorkspaceSwitched = React.useCallback(
    async (next: WorkspacesResponse) => {
      setWorkspaces(next);
      jobStagesRef.current.clear();
      setSelectedId(null);
      setDetail(null);
      await Promise.all([refreshList(), refreshConfig(), refreshFigmaWatch(), refreshModels()]);
    },
    [refreshList, refreshConfig, refreshFigmaWatch, refreshModels],
  );

  const handleSwitchWorkspace = React.useCallback(
    async (repoRoot: string) => {
      const res = await api.switchWorkspace(repoRoot);
      await handleWorkspaceSwitched(res);
      notify.success('Switched workspace', `${res.activeProjectName} is now active.`);
      return res;
    },
    [handleWorkspaceSwitched],
  );

  const handleConfigurePortfolioRepo = React.useCallback(
    async (payload: { owner: string; repo: string; cloneUrl: string; defaultBranch?: string }) => {
      const res = await api.configureGitHubRepo(payload);
      await handleWorkspaceSwitched(res);
      notify.success(
        'Repository configured',
        `${payload.owner}/${payload.repo} is ready and active in RicStack.`,
      );
      return res;
    },
    [handleWorkspaceSwitched],
  );

  React.useEffect(() => {
    void refreshList();
    void refreshConfig();
    void refreshFigmaWatch();
    void refreshWorkspaces();
    void refreshModels();
    const es = new EventSource('/api/events');
    es.addEventListener('connected', () => setConnected(true));
    es.addEventListener('job_updated', (ev) => {
      try {
        const updated = JSON.parse((ev as MessageEvent).data) as JobSummary;
        const prevStage = jobStagesRef.current.get(updated.id);
        jobStagesRef.current.set(updated.id, updated.stage);
        if (prevStage && prevStage !== updated.stage) {
          if (updated.stage === 'merged') {
            notify.success('Pull request merged', `${updated.issueTitle} (${updated.id})`);
          } else if (updated.stage === 'awaiting_approval') {
            notify.warning(
              'Approval required',
              `${updated.issueTitle} paused at ${updated.pendingCheckpoint ?? 'checkpoint'}`,
              {
                action: {
                  label: 'Inspect',
                  onAction: () => {
                    setSelectedId(updated.id);
                    setViewMode('workbench');
                  },
                },
              },
            );
          } else if (updated.stage === 'needs_human') {
            notify.warning('Needs human input', updated.issueTitle);
          } else if (updated.stage === 'rejected') {
            notify.error('Job rejected', updated.issueTitle);
          }
        }
      } catch {
        // ignore parse errors
      }
      void refreshList();
    });
    es.addEventListener('job_event', () => void refreshList());
    es.addEventListener('job_deleted', () => void refreshList());
    es.addEventListener('config_updated', () => {
      void refreshConfig();
      void refreshFigmaWatch();
      void refreshModels();
    });
    es.addEventListener('auth_updated', () => {
      void refreshConfig();
      void refreshList();
      void refreshWorkspaces();
      void refreshModels(true);
    });
    es.addEventListener('workspace_switched', (ev) => {
      try {
        const next = JSON.parse((ev as MessageEvent).data) as WorkspacesResponse;
        void handleWorkspaceSwitched(next);
      } catch {
        void refreshWorkspaces();
        void refreshList();
        void refreshConfig();
      }
    });
    es.addEventListener('figma_watch_updated', () => void refreshFigmaWatch());
    es.addEventListener('figma_change_detected', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as {
          proposal?: { title?: string; summary?: string[] };
        };
        notify.warning(
          data.proposal?.title ?? 'Figma design updated',
          data.proposal?.summary?.[0] ?? 'Review detected changes and approve to implement.',
          {
            action: {
              label: 'Review',
              onAction: () => setDrawerOpen(true),
            },
          },
        );
      } catch {
        // ignore
      }
      void refreshFigmaWatch();
    });
    es.onerror = () => setConnected(false);
    return () => es.close();
  }, [
    refreshList,
    refreshConfig,
    refreshFigmaWatch,
    refreshWorkspaces,
    refreshModels,
    handleWorkspaceSwitched,
  ]);

  React.useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void refreshDetail(selectedId);
  }, [selectedId, jobs, refreshDetail]);

  // Jobs resting on a model usage limit keep their stage but are not working, so they are
  // counted separately (soonest reset first) instead of as active.
  const pausedJobs = React.useMemo(
    () =>
      jobs
        .filter((j) => isRateLimitPaused(j))
        .sort((a, b) => Date.parse(a.pausedUntil!) - Date.parse(b.pausedUntil!)),
    [jobs],
  );

  const activeCount = React.useMemo(
    () => jobs.filter((j) => ACTIVE_STAGES.has(j.stage) && !isRateLimitPaused(j)).length,
    [jobs],
  );

  const pendingFigmaProposals = React.useMemo(
    () => (figmaWatch?.proposals ?? []).filter((p) => p.status === 'pending_approval'),
    [figmaWatch],
  );

  const attentionCount = React.useMemo(
    () => jobs.filter((j) => WAITING_STAGES.has(j.stage)).length + pendingFigmaProposals.length,
    [jobs, pendingFigmaProposals.length],
  );

  const handleCheckFigmaWatch = React.useCallback(async () => {
    setFigmaWatchBusy(true);
    try {
      const res = await api.checkFigmaWatchNow();
      setFigmaWatch(res.watch);
      return res;
    } finally {
      setFigmaWatchBusy(false);
    }
  }, []);

  const handleApproveFigmaProposal = React.useCallback(
    async (proposalId: string) => {
      setActionBusy(true);
      try {
        const res = await api.approveFigmaProposal(proposalId);
        setFigmaWatch(res.watch);
        setSelectedId(res.job.id);
        notify.success(
          'Figma sync started',
          `Approved "${res.proposal.title}" → job ${res.job.id}`,
        );
        await refreshList();
      } catch (err) {
        notify.error('Figma sync failed', (err as Error).message);
        throw err;
      } finally {
        setActionBusy(false);
      }
    },
    [refreshList],
  );

  const handleDismissFigmaProposal = React.useCallback(async (proposalId: string) => {
    setActionBusy(true);
    try {
      const res = await api.dismissFigmaProposal(proposalId);
      setFigmaWatch(res.watch);
      notify.info('Figma change dismissed', 'Baseline updated — waiting for next edit.');
    } catch (err) {
      notify.error('Could not dismiss proposal', (err as Error).message);
    } finally {
      setActionBusy(false);
    }
  }, []);

  const handleDeleteJob = React.useCallback(
    async (jobId: string) => {
      try {
        const res = await api.deleteJob(jobId);
        jobStagesRef.current.delete(jobId);
        setSelectedId((prev) => (prev === jobId ? null : prev));
        setDetail((prev) => (prev?.job.id === jobId ? null : prev));
        notify.success(
          'Job removed',
          `Deleted ${res.deleted.id} (${res.deleted.issueTitle}).`,
        );
        await refreshList();
      } catch (err) {
        notify.error('Failed to remove job', (err as Error).message);
        throw err;
      }
    },
    [refreshList],
  );

  const handleRetryJob = React.useCallback(
    async (jobId: string) => {
      setActionBusy(true);
      try {
        const res = await api.retryJob(jobId);
        notify.info('Retrying step', `Resuming ${humanStageName(res.job.stage).toLowerCase()}...`);
        await refreshList();
        await refreshDetail(jobId);
      } catch (err) {
        notify.error('Retry failed', (err as Error).message);
      } finally {
        setActionBusy(false);
      }
    },
    [refreshList, refreshDetail],
  );

  const handleQuickSubmitFeature = React.useCallback(
    async (payload: { title: string; idea: string }) => {
      const res = await api.submitIdea({
        title: payload.title,
        idea: payload.idea,
        figmaUrl: configData?.config.figma.designUrl || undefined,
        repoMode: 'existing',
      });
      setSelectedId(res.job.id);
      setViewMode('workbench');
      notify.success('Feature started', `"${res.job.issueTitle}" is now underway.`);
      await refreshList();
    },
    [configData?.config.figma.designUrl, refreshList],
  );

  const overviewStats = React.useMemo(() => {
    if (!detail) return null;
    const uniqueRoles = new Set(detail.usage.map((u) => u.role));
    const totalTokens = detail.usage.reduce((s, u) => s + u.inputTokens + u.outputTokens, 0);
    return {
      rolesRun: uniqueRoles.size,
      calls: detail.usage.length,
      tokens: totalTokens,
      costUsd: detail.job.costUsd,
    };
  }, [detail]);

  const opsTabs = React.useMemo(
    () =>
      [
        { value: 'overview', label: 'Overview' },
        { value: 'workflows', label: 'Workflows', count: detail?.events.length },
        { value: 'plan', label: 'Plan & Design' },
        { value: 'code', label: 'Code & Diff', count: detail?.artifacts.length },
        { value: 'usage', label: 'Usage', count: detail?.usage.length },
        {
          value: 'providers',
          label: 'Providers',
          count: 6 + (configData?.config.mcp.servers.length ?? 0),
        },
      ] as const,
    [detail?.events.length, detail?.artifacts.length, detail?.usage.length, configData?.config.mcp.servers.length],
  );

  const handleApprovalDecision = async (
    decision: 'approve' | 'changes' | 'reject',
    comment: string,
  ) => {
    if (!detail) return;
    setActionBusy(true);
    try {
      const action = decision === 'changes' ? 'feedback' : decision;
      const res = await api.submitJobAction(detail.job.id, action, comment);
      notify.success(
        `Decision applied (${decision})`,
        `Job ${detail.job.id} moved to ${res.job.stage}.`,
      );
      await refreshList();
      await refreshDetail(detail.job.id);
    } catch (err) {
      notify.error('Decision failed', (err as Error).message);
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      <TopBar
        overview={overview}
        connected={connected}
        activeCount={activeCount}
        activeStage={
          detail && ACTIVE_STAGES.has(detail.job.stage) && !isRateLimitPaused(detail.job)
            ? detail.job.stage
            : jobs.find((j) => ACTIVE_STAGES.has(j.stage) && !isRateLimitPaused(j))?.stage ?? null
        }
        attentionCount={attentionCount}
        totalJobs={jobs.length}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onOpenSubmit={() => setSubmitOpen(true)}
        onOpenNotifications={() => setDrawerOpen(true)}
        pausedJobs={pausedJobs}
        onSelectJob={(id) => {
          setSelectedId(id);
          setViewMode('workbench');
        }}
      />

      {viewMode === 'board' ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <PipelineBoardView
            jobs={jobs}
            onSelectJob={(id) => {
              setSelectedId(id);
              setViewMode('workbench');
            }}
          />
        </div>
      ) : (
        <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {detail && overviewStats ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6 pb-24">
              <div className="mx-auto w-full max-w-5xl space-y-6">
                {/* Krietas-style Horizontal Pill Chip Tabs */}
                <OpsTabs tabs={opsTabs} value={activeTab} onChange={setActiveTab} />

                {/* 1. OVERVIEW */}
                {activeTab === 'overview' && (
                  <div className="space-y-6">
                    <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
                      <StatCard
                        label="Agents reported"
                        value={`${overviewStats.rolesRun}`}
                        sublabel={`Stage: ${detail.job.stage}`}
                      />
                      <StatCard
                        label="Model calls"
                        value={<RollingNumber value={overviewStats.calls} />}
                        sublabel={`Round ${detail.job.round} of ${detail.job.roundLimit}`}
                      />
                      <StatCard
                        label="Tokens used"
                        value={
                          <RollingNumber
                            value={overviewStats.tokens}
                            format={formatCompactTokens}
                          />
                        }
                        sublabel="Input + output"
                      />
                      <StatCard
                        label="Estimated cost"
                        value={
                          <RollingNumber
                            value={overviewStats.costUsd}
                            format={formatCurrency}
                          />
                        }
                        sublabel={`Workspace: ${formatCurrency(overview?.totalCostUsd ?? 0)}`}
                      />
                    </div>

                    {isRateLimitPaused(detail.job) ? (
                      <RateLimitCountdown
                        job={detail.job}
                        busy={actionBusy}
                        onResumeNow={
                          overview?.interactiveEnabled ? (id) => void handleRetryJob(id) : undefined
                        }
                      />
                    ) : detail.job.errorMessage && overview?.interactiveEnabled && (() => {
                      const errInfo = humanErrorSummary(detail.job.errorMessage);
                      return (
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs">
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="font-semibold text-rose-500 dark:text-rose-300">
                              {humanStageName(detail.job.stage)} paused
                            </div>
                            <div className="text-foreground/90">{errInfo.headline}</div>
                            {errInfo.suggestion && (
                              <div className="text-[11px] text-muted-foreground">
                                {errInfo.suggestion}
                              </div>
                            )}
                            <details className="pt-0.5">
                              <summary className="cursor-pointer text-[10px] text-muted-foreground hover:text-foreground">
                                Technical detail
                              </summary>
                              <div className="mt-1 break-words font-mono text-[10px] text-muted-foreground">
                                {detail.job.errorMessage}
                              </div>
                            </details>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            disabled={actionBusy}
                            onClick={() => void handleRetryJob(detail.job.id)}
                          >
                            <RotateCw
                              className={actionBusy ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'}
                            />
                            Retry
                          </Button>
                        </div>
                      );
                    })()}

                    {(detail.job.stage === 'awaiting_approval' ||
                      detail.job.stage === 'needs_human') &&
                      overview?.interactiveEnabled && (
                        <Confirmation
                          checkpoint={detail.job.pendingCheckpoint ?? 'escalation'}
                          title={`Human decision required (${detail.job.pendingCheckpoint ?? 'escalation'})`}
                          description={
                            detail.structured.decision?.humanQuestion ??
                            'Review the specification, architecture, checks, and diff before continuing.'
                          }
                          busy={actionBusy}
                          onDecision={handleApprovalDecision}
                        />
                      )}

                    <AgentOrchestratorPanel detail={detail} modelsCatalog={modelsCatalog} />

                    <OperationsWorkflowsTab
                      detail={detail}
                      modelsCatalog={modelsCatalog}
                      compact
                      onViewAll={() => setActiveTab('workflows')}
                    />
                  </div>
                )}

                {/* 2. WORKFLOWS */}
                {activeTab === 'workflows' && (
                  <OperationsWorkflowsTab detail={detail} modelsCatalog={modelsCatalog} />
                )}

                {/* 3. PLAN & DESIGN */}
                {activeTab === 'plan' && (
                  <div className="space-y-6">
                    {(() => {
                      const imageArtifacts = detail.artifacts.filter((a) =>
                        /(?:^figma-screenshot\.png$|^round-\d+\/preview-.*\.png$)/.test(a),
                      );
                      if (imageArtifacts.length === 0) return null;
                      return (
                        <OpsPanel
                          title="Visual comparison · Figma vs Live Preview"
                          subtitle="Real PNG snapshots inspected by the Design Inspector and multimodal UI/UX Reviewer."
                        >
                          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                            {imageArtifacts.map((relPath) => {
                              const isFigma = relPath === 'figma-screenshot.png';
                              const src = `/api/jobs/${encodeURIComponent(detail.job.id)}/artifacts-raw/${encodeURIComponent(relPath)}`;
                              return (
                                <figure
                                  key={relPath}
                                  className="overflow-hidden rounded-xl border border-border bg-surface"
                                >
                                  <figcaption className="flex items-center justify-between border-b border-border px-3 py-2 text-[11px] font-medium text-foreground">
                                    <span>{isFigma ? 'Target Figma Design' : relPath}</span>
                                    <span className="font-mono text-[10px] text-muted-foreground">
                                      PNG
                                    </span>
                                  </figcaption>
                                  <img
                                    src={src}
                                    alt={isFigma ? 'Figma design screenshot' : relPath}
                                    className="max-h-72 w-full object-contain bg-background p-2"
                                  />
                                </figure>
                              );
                            })}
                          </div>
                        </OpsPanel>
                      );
                    })()}
                    <OpsPanel
                      title="Plan, architecture & Figma design brief"
                      subtitle={`${detail.job.issueTitle} · ${detail.job.id}`}
                    >
                      <Plan
                        spec={detail.structured.spec}
                        architecture={detail.structured.architecture}
                        designBrief={detail.structured.designBrief}
                        build={detail.structured.build}
                      />
                    </OpsPanel>
                  </div>
                )}

                {/* 4. CODE & DIFF */}
                {activeTab === 'code' && (
                  <OpsPanel
                    title="Code diff & generated artifacts"
                    subtitle={`Branch ${detail.job.branch} · ${detail.artifacts.length} artifacts`}
                  >
                    <CodeArtifactsTab detail={detail} />
                  </OpsPanel>
                )}

                {/* 5. USAGE */}
                {activeTab === 'usage' && <OperationsUsageTab detail={detail} />}

                {/* 6. PROVIDERS */}
                {activeTab === 'providers' && (
                  <OperationsProvidersTab
                    configData={configData}
                    modelsCatalog={modelsCatalog}
                    detail={detail}
                    onOpenAuth={setAuthTarget}
                    onRefreshModels={() => void refreshModels(true)}
                  />
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
              <div className="text-sm font-medium text-foreground">
                {workspaces?.isFallbackHub
                  ? 'Select a repository from your GitHub portfolio'
                  : 'No factory job selected'}
              </div>
              <p className="max-w-md text-xs text-muted-foreground">
                {workspaces?.isFallbackHub
                  ? 'No local RicStack repository was found in the current folder. Open the GitHub panel on the top left to connect GitHub and configure any repository from your portfolio.'
                  : 'Open the Factory Queue drawer on the top right to pick a job, or launch a new autonomous build from an Application Idea + Figma Design URL.'}
              </p>
              <div className="mt-1 flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setDrawerOpen(true)}
                >
                  <Bell className="h-3.5 w-3.5" />
                  Open Queue &amp; Activity
                </Button>
                <Button type="button" size="sm" onClick={() => setSubmitOpen(true)}>
                  <Plus className="h-3.5 w-3.5" />
                  New Idea
                </Button>
              </div>
            </div>
          )}
        </main>
      )}

      <ConfigSidebar
        configData={configData}
        workspaces={workspaces}
        modelsCatalog={modelsCatalog}
        modelsRefreshing={modelsRefreshing}
        figmaWatch={figmaWatch}
        figmaWatchBusy={figmaWatchBusy}
        interactiveEnabled={Boolean(overview?.interactiveEnabled)}
        onConfigSaved={(next) => {
          setConfigData(next);
          void refreshModels();
        }}
        onOpenAuth={setAuthTarget}
        onRefreshModels={refreshModels}
        onSwitchWorkspace={handleSwitchWorkspace}
        onConfigurePortfolioRepo={handleConfigurePortfolioRepo}
        onCheckFigmaWatch={handleCheckFigmaWatch}
        onApproveFigmaProposal={handleApproveFigmaProposal}
        onDismissFigmaProposal={handleDismissFigmaProposal}
      />

      <ConnectAuthDialog
        target={authTarget}
        onClose={() => setAuthTarget(null)}
        onAuthenticated={() => {
          void refreshConfig();
          void refreshList();
        }}
      />

      <NotificationsDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        overview={overview}
        connected={connected}
        jobs={jobs}
        selectedJobId={selectedId}
        onSelectJob={(id) => {
          setSelectedId(id);
          setViewMode('workbench');
        }}
        onDeleteJob={handleDeleteJob}
        events={activity.events}
        notifications={activity.notifications}
        figmaProposals={pendingFigmaProposals}
        actionBusy={actionBusy}
        onApproveFigmaProposal={handleApproveFigmaProposal}
        onDismissFigmaProposal={handleDismissFigmaProposal}
      />

      <OrchestratorChatFloat
        detail={detail}
        activeCount={activeCount}
        attentionCount={attentionCount}
        interactiveEnabled={Boolean(overview?.interactiveEnabled)}
        actionBusy={actionBusy}
        onDecision={handleApprovalDecision}
        onOpenSubmit={() => setSubmitOpen(true)}
        onQuickSubmitFeature={handleQuickSubmitFeature}
        onRetryJob={handleRetryJob}
        figmaProposals={pendingFigmaProposals}
        onApproveFigmaProposal={handleApproveFigmaProposal}
        onDismissFigmaProposal={handleDismissFigmaProposal}
      />

      <SubmitIdeaDialog
        open={submitOpen}
        onOpenChange={setSubmitOpen}
        defaultFigmaUrl={configData?.config.figma.designUrl}
        onSubmitted={(job) => {
          setSelectedId(job.id);
          setViewMode('workbench');
          notify.success('Build job queued', `${job.issueTitle} (${job.id})`);
          void refreshList();
        }}
      />

      <GlassToaster side="bottom" align="center" title="Notifications" />
    </div>
  );
}
