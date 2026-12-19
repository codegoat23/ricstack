import * as React from 'react';
import { Activity, Bell, Code2, FlaskConical, Layers, Plus, Wrench } from '@/components/icons';
import { Confirmation } from '@/components/ai-elements/confirmation';
import { Plan } from '@/components/ai-elements/plan';
import {
  GlassButtonGroup,
  GlassButtonGroupItem,
} from '@/components/liquid-glass/glass-button-group';
import { Button } from '@/components/ui/button';
import { ApprovalPage } from '@/features/approvals/ApprovalPage';
import { PipelineBoardView } from '@/features/board/PipelineBoardView';
import { ConfigSidebar } from '@/features/config/ConfigSidebar';
import { SubmitIdeaDialog } from '@/features/submissions/SubmitIdeaDialog';
import { ActivityTab } from '@/features/workbench/ActivityTab';
import { ChecksTerminalTab } from '@/features/workbench/ChecksTerminalTab';
import { CodeArtifactsTab } from '@/features/workbench/CodeArtifactsTab';
import { NotificationsDrawer } from '@/features/workbench/NotificationsDrawer';
import { OrchestratorChatFloat } from '@/features/workbench/OrchestratorChatFloat';
import { ToolsNotificationsTab } from '@/features/workbench/ToolsNotificationsTab';
import { TopBar } from '@/features/workbench/TopBar';
import { api } from '@/lib/api';
import {
  ACTIVE_STAGES,
  WAITING_STAGES,
  type DashboardConfigResponse,
  type JobDetailResponse,
  type JobEventItem,
  type JobSummary,
  type NotificationItem,
  type OverviewResponse,
} from '@/lib/types';

type WorkspaceTab = 'activity' | 'plan' | 'code' | 'checks' | 'tools';

export function App() {
  const approvalMatch = /^\/approvals\/([^/]+)$/.exec(window.location.pathname);
  if (approvalMatch) {
    return <ApprovalPage token={decodeURIComponent(approvalMatch[1]!)} />;
  }

  const [theme, setTheme] = React.useState<'dark' | 'light'>('dark');
  const [viewMode, setViewMode] = React.useState<'workbench' | 'board'>('workbench');
  const [activeTab, setActiveTab] = React.useState<WorkspaceTab>('activity');
  const [overview, setOverview] = React.useState<OverviewResponse | null>(null);
  const [configData, setConfigData] = React.useState<DashboardConfigResponse | null>(null);
  const [jobs, setJobs] = React.useState<JobSummary[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<JobDetailResponse | null>(null);
  const [connected, setConnected] = React.useState(false);
  const [submitOpen, setSubmitOpen] = React.useState(false);
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [activity, setActivity] = React.useState<{
    events: JobEventItem[];
    notifications: NotificationItem[];
  }>({ events: [], notifications: [] });
  const [actionBusy, setActionBusy] = React.useState(false);
  const [actionBanner, setActionBanner] = React.useState<string | null>(null);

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
      setActivity(act);
      setSelectedId((prev) => prev ?? list.jobs[0]?.id ?? null);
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

  React.useEffect(() => {
    void refreshList();
    void refreshConfig();
    const es = new EventSource('/api/events');
    es.addEventListener('connected', () => setConnected(true));
    es.addEventListener('job_updated', () => void refreshList());
    es.addEventListener('job_event', () => void refreshList());
    es.addEventListener('config_updated', () => void refreshConfig());
    es.onerror = () => setConnected(false);
    return () => es.close();
  }, [refreshList, refreshConfig]);

  React.useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    void refreshDetail(selectedId);
  }, [selectedId, jobs, refreshDetail]);

  const activeCount = React.useMemo(
    () => jobs.filter((j) => ACTIVE_STAGES.has(j.stage)).length,
    [jobs],
  );

  const attentionCount = React.useMemo(
    () => jobs.filter((j) => WAITING_STAGES.has(j.stage)).length,
    [jobs],
  );

  const handleApprovalDecision = async (
    decision: 'approve' | 'changes' | 'reject',
    comment: string,
  ) => {
    if (!detail) return;
    setActionBusy(true);
    setActionBanner(null);
    try {
      const action = decision === 'changes' ? 'feedback' : decision;
      const res = await api.submitJobAction(detail.job.id, action, comment);
      setActionBanner(`Applied "${decision}" → job is now in stage: ${res.job.stage}.`);
      await refreshList();
      await refreshDetail(detail.job.id);
    } catch (err) {
      setActionBanner(`Error: ${(err as Error).message}`);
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
        attentionCount={attentionCount}
        totalJobs={jobs.length}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
        onOpenSubmit={() => setSubmitOpen(true)}
        onOpenNotifications={() => setDrawerOpen(true)}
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
            {detail ? (
                <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5">
                  <div className="mx-auto w-full max-w-5xl space-y-4">
                    {actionBanner && (
                      <div className="rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-xs text-primary">
                        {actionBanner}
                      </div>
                    )}

                    {(detail.job.stage === 'awaiting_approval' || detail.job.stage === 'needs_human') &&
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

                    <div className="space-y-4">
                      <div className="flex justify-center overflow-x-auto py-1">
                        <GlassButtonGroup
                          aria-label="Workspace sections"
                          size="sm"
                          tempo="quick"
                          className={
                            theme === 'dark'
                              ? 'bg-zinc-900 text-zinc-300'
                              : 'bg-white text-zinc-700'
                          }
                        >
                          {(
                            [
                              { id: 'activity', label: 'Activity & Chat', Icon: Activity },
                              { id: 'plan', label: 'Plan & Design', Icon: Layers },
                              { id: 'code', label: 'Code & Artifacts', Icon: Code2 },
                              { id: 'checks', label: 'Checks & Terminal', Icon: FlaskConical },
                              { id: 'tools', label: 'Tasks & Tools', Icon: Wrench },
                            ] as const
                          ).map(({ id, label, Icon }) => {
                            const selected = activeTab === id;
                            return (
                              <GlassButtonGroupItem
                                key={id}
                                aria-label={label}
                                title={label}
                                aria-pressed={selected}
                                onClick={() => setActiveTab(id)}
                                className={`px-0 ${
                                  selected
                                    ? theme === 'dark'
                                      ? 'bg-white/15 text-white ring-1 ring-white/45'
                                      : 'bg-zinc-950/12 text-zinc-950 ring-1 ring-zinc-950/35'
                                    : theme === 'dark'
                                      ? 'text-zinc-400 hover:text-zinc-100'
                                      : 'text-zinc-600 hover:text-zinc-950'
                                }`}
                              >
                                <Icon
                                  className="h-3.5 w-3.5"
                                  weight={selected ? 'Filled' : 'Outline'}
                                />
                              </GlassButtonGroupItem>
                            );
                          })}
                        </GlassButtonGroup>
                      </div>

                      {activeTab === 'activity' && <ActivityTab detail={detail} />}

                      {activeTab === 'plan' && (
                        <Plan
                          spec={detail.structured.spec}
                          architecture={detail.structured.architecture}
                          designBrief={detail.structured.designBrief}
                          build={detail.structured.build}
                        />
                      )}

                      {activeTab === 'code' && <CodeArtifactsTab detail={detail} />}

                      {activeTab === 'checks' && <ChecksTerminalTab detail={detail} />}

                      {activeTab === 'tools' && <ToolsNotificationsTab detail={detail} />}
                    </div>
                  </div>
                </div>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                <div className="text-sm font-medium text-foreground">No factory job selected</div>
                <p className="max-w-md text-xs text-muted-foreground">
                  Open the Factory Queue drawer on the top right to pick a job, or launch a new
                  autonomous build from an Application Idea + Figma Design URL.
                </p>
                <div className="mt-1 flex items-center gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => setDrawerOpen(true)}>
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

      <ConfigSidebar configData={configData} onConfigSaved={setConfigData} />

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
        events={activity.events}
        notifications={activity.notifications}
      />

      <OrchestratorChatFloat
        detail={detail}
        activeCount={activeCount}
        attentionCount={attentionCount}
        interactiveEnabled={Boolean(overview?.interactiveEnabled)}
        actionBusy={actionBusy}
        onDecision={handleApprovalDecision}
        onOpenSubmit={() => setSubmitOpen(true)}
      />

      <SubmitIdeaDialog
        open={submitOpen}
        onOpenChange={setSubmitOpen}
        defaultFigmaUrl={configData?.config.figma.designUrl}
        onSubmitted={(job) => {
          setSelectedId(job.id);
          setViewMode('workbench');
          void refreshList();
        }}
      />
    </div>
  );
}
