import * as React from 'react';
import { Bell, Cpu, Figma, Info, Layers, ShieldAlert } from '@/components/icons';
import { Queue } from '@/components/ai-elements/queue';
import { Drawer, DrawerContent } from '@/components/arc/drawer/drawer';
import { NotificationList, type NotificationFeedItem } from '@/components/space-ui/notification-list';
import { StatusBadge } from '@/components/space-ui/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  ACTIVE_STAGES,
  WAITING_STAGES,
  type FigmaChangeProposal,
  type JobEventItem,
  type JobSummary,
  type NotificationItem,
  type OverviewResponse,
} from '@/lib/types';
import { formatCurrency } from '@/lib/utils';

export type DrawerSection = 'queue' | 'notifications' | 'info';

export interface NotificationsDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  overview: OverviewResponse | null;
  connected: boolean;
  jobs: JobSummary[];
  selectedJobId: string | null;
  onSelectJob: (jobId: string) => void;
  onDeleteJob?: (jobId: string) => Promise<void>;
  events: JobEventItem[];
  notifications: NotificationItem[];
  figmaProposals?: FigmaChangeProposal[];
  actionBusy?: boolean;
  onApproveFigmaProposal?: (proposalId: string) => Promise<void>;
  onDismissFigmaProposal?: (proposalId: string) => Promise<void>;
}

const SECTION_HEADER: Record<DrawerSection, { title: string; description: string }> = {
  queue: {
    title: 'Factory Queue',
    description: 'Active runs, human checkpoints, and completed deliveries.',
  },
  notifications: {
    title: 'Live Notifications',
    description: 'Cross-job MailMoose dispatches and real-time pipeline events.',
  },
  info: {
    title: 'Factory Info',
    description: 'Workspace health, stage distribution, and cumulative model spend.',
  },
};

export function NotificationsDrawer({
  open,
  onOpenChange,
  overview,
  connected,
  jobs,
  selectedJobId,
  onSelectJob,
  onDeleteJob,
  events,
  notifications,
  figmaProposals = [],
  actionBusy = false,
  onApproveFigmaProposal,
  onDismissFigmaProposal,
}: NotificationsDrawerProps) {
  const [section, setSection] = React.useState<DrawerSection>('queue');

  const waitingJobs = React.useMemo(
    () => jobs.filter((j) => WAITING_STAGES.has(j.stage)),
    [jobs],
  );
  const activeJobs = React.useMemo(
    () => jobs.filter((j) => ACTIVE_STAGES.has(j.stage)),
    [jobs],
  );
  const mergedCount = React.useMemo(
    () => jobs.filter((j) => j.stage === 'merged').length,
    [jobs],
  );
  const rejectedCount = React.useMemo(
    () => jobs.filter((j) => j.stage === 'rejected').length,
    [jobs],
  );

  const feedItems: NotificationFeedItem[] = React.useMemo(() => {
    const emailItems: NotificationFeedItem[] = notifications.map((n) => ({
      id: `mail-${n.id}`,
      kind: 'email',
      title: `MailMoose: ${n.template} → ${n.recipient}`,
      subtitle: n.errorMessage ?? `Job ${n.jobId} (${n.status})`,
      meta: n.providerThreadId ? `thread:${n.providerThreadId}` : n.providerMessageId ?? n.jobId,
      status: n.status === 'sent' ? 'ok' : 'error',
      timestamp: n.createdAt,
    }));

    const eventItems: NotificationFeedItem[] = events.slice(0, 30).map((ev) => ({
      id: `ev-${ev.id}`,
      kind: 'event',
      title: `${ev.stage} · ${ev.jobId}`,
      subtitle: ev.message,
      meta: `r${ev.round} · ${ev.type}`,
      status: ev.type === 'stage_error' ? 'error' : ev.stage === 'merged' ? 'ok' : 'info',
      timestamp: ev.createdAt,
    }));

    return [...emailItems, ...eventItems].sort(
      (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp),
    );
  }, [notifications, events]);

  const header = SECTION_HEADER[section];

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent title={header.title} description={header.description} side="right">
        <div className="space-y-4">
          <Tabs
            value={section}
            onValueChange={(v) => setSection(v as DrawerSection)}
            className="w-full"
          >
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="queue" className="gap-1.5">
                <Layers className="h-3.5 w-3.5" weight={section === 'queue' ? 'Filled' : 'Outline'} />
                Queue
                <span className="font-mono text-[10px] opacity-75">({jobs.length})</span>
              </TabsTrigger>
              <TabsTrigger value="notifications" className="gap-1.5">
                <Bell
                  className="h-3.5 w-3.5"
                  weight={section === 'notifications' ? 'Filled' : 'Outline'}
                />
                Feed
                <span className="font-mono text-[10px] opacity-75">({feedItems.length})</span>
              </TabsTrigger>
              <TabsTrigger value="info" className="gap-1.5">
                <Info className="h-3.5 w-3.5" weight={section === 'info' ? 'Filled' : 'Outline'} />
                Info
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {figmaProposals.length > 0 && section !== 'info' && (
            <div className="space-y-2">
              {figmaProposals.map((proposal) => (
                <div
                  key={proposal.id}
                  className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 text-xs space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Figma className="h-4 w-4 shrink-0 text-foreground" />
                      <span className="truncate font-semibold text-foreground">
                        {proposal.title}
                      </span>
                    </div>
                    <Badge variant="warning" className="shrink-0 text-[9px]">
                      Figma edit
                    </Badge>
                  </div>
                  <ul className="space-y-0.5 text-[11px] text-muted-foreground">
                    {proposal.summary.map((item, idx) => (
                      <li key={idx}>• {item}</li>
                    ))}
                  </ul>
                  <div className="flex items-center justify-end gap-2 pt-0.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={actionBusy}
                      onClick={() => void onDismissFigmaProposal?.(proposal.id)}
                    >
                      Dismiss
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      disabled={actionBusy}
                      onClick={async () => {
                        await onApproveFigmaProposal?.(proposal.id);
                        onOpenChange(false);
                      }}
                    >
                      Approve &amp; Implement
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {section === 'queue' && (
            <Queue
              jobs={jobs}
              selectedJobId={selectedJobId}
              onSelectJob={(jobId) => {
                onSelectJob(jobId);
                onOpenChange(false);
              }}
              onDeleteJob={onDeleteJob}
            />
          )}

          {section === 'notifications' && (
            <NotificationList
              items={feedItems}
              emptyLabel="No MailMoose dispatches or pipeline events recorded yet."
            />
          )}

          {section === 'info' && (
            <div className="space-y-4">
              <div className="rounded-lg border border-border bg-card p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <Cpu className="h-4 w-4 text-primary shrink-0" />
                    <span className="truncate font-mono text-xs font-semibold text-foreground">
                      {overview?.projectName ?? 'workspace'}
                    </span>
                  </div>
                  <StatusBadge
                    tone={connected ? 'success' : 'waiting'}
                    pulse={connected}
                    label={connected ? 'SSE Live' : 'Reconnecting'}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {overview?.interactiveEnabled ? 'Interactive Actions: ON' : 'Read-Only Mode'}
                  </Badge>
                  <Badge variant="outline" className="font-mono text-[10px]">
                    Total Spend: {formatCurrency(overview?.totalCostUsd ?? 0)}
                  </Badge>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-border bg-card p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Active Pipeline
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold text-foreground">
                    {activeJobs.length}
                  </div>
                </div>
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-400">
                    Awaiting Human
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold text-amber-400">
                    {waitingJobs.length}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-card p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Merged
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold text-emerald-400">
                    {mergedCount}
                  </div>
                </div>
                <div className="rounded-lg border border-border bg-card p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Rejected
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold text-rose-400">
                    {rejectedCount}
                  </div>
                </div>
              </div>

              {waitingJobs.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-amber-400">
                    <ShieldAlert className="h-3.5 w-3.5" weight="Filled" />
                    Pending Human Checkpoints
                  </div>
                  <div className="space-y-1.5">
                    {waitingJobs.map((job) => (
                      <div
                        key={job.id}
                        className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-card px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-xs font-medium text-foreground">
                            {job.issueTitle}
                          </div>
                          <div className="font-mono text-[10px] text-muted-foreground">
                            {job.id} · {job.pendingCheckpoint ?? job.stage}
                          </div>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            onSelectJob(job.id);
                            onOpenChange(false);
                          }}
                        >
                          Review
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
