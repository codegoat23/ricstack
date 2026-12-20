import * as React from 'react';
import { Figma, GitPullRequest, Layers, Trash } from '@/components/icons';
import { AgentAvatar, stageToAgentRole } from '@/components/space-ui/agent-avatar';
import { AgentOrb } from '@/components/space-ui/agent-orb';
import { StatusBadge } from '@/components/space-ui/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ACTIVE_STAGES, WAITING_STAGES, type JobSummary } from '@/lib/types';
import { cn, formatCurrency } from '@/lib/utils';

export function stageToTone(stage: JobSummary['stage']): 'running' | 'waiting' | 'success' | 'failed' | 'neutral' {
  if (ACTIVE_STAGES.has(stage)) return 'running';
  if (WAITING_STAGES.has(stage)) return 'waiting';
  if (stage === 'merged') return 'success';
  if (stage === 'rejected') return 'failed';
  return 'neutral';
}

export interface QueueProps {
  jobs: JobSummary[];
  selectedJobId: string | null;
  onSelectJob: (jobId: string) => void;
  onDeleteJob?: (jobId: string) => Promise<void>;
  className?: string;
}

function QueueSection({
  label,
  items,
  selectedJobId,
  onSelectJob,
  onDeleteJob,
}: {
  label: string;
  items: JobSummary[];
  selectedJobId: string | null;
  onSelectJob: (jobId: string) => void;
  onDeleteJob?: (jobId: string) => Promise<void>;
}) {
  const [confirmId, setConfirmId] = React.useState<string | null>(null);
  const [deletingId, setDeletingId] = React.useState<string | null>(null);

  if (items.length === 0) return null;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between px-1">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
          {label}
        </span>
        <span className="font-mono text-[10px] text-muted-foreground">{items.length}</span>
      </div>
      <div className="space-y-1">
        {items.map((job) => {
          const isActive = ACTIVE_STAGES.has(job.stage);
          const isSelected = selectedJobId === job.id;
          const confirming = confirmId === job.id;
          const deleting = deletingId === job.id;
          return (
            <div
              key={job.id}
              className={cn(
                'group rounded-lg border transition-colors',
                isSelected
                  ? 'border-primary/50 bg-primary/10'
                  : 'border-border bg-card hover:border-border-strong hover:bg-surface-elevated',
              )}
            >
              <button
                type="button"
                onClick={() => onSelectJob(job.id)}
                className="w-full px-2.5 py-2 text-left cursor-pointer"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                    <AgentAvatar
                      role={stageToAgentRole(job.stage)}
                      status={
                        isActive
                          ? 'running'
                          : WAITING_STAGES.has(job.stage)
                            ? 'waiting'
                            : job.stage === 'merged'
                              ? 'passed'
                              : 'failed'
                      }
                      size={18}
                    />
                    {isActive && <AgentOrb active size="sm" />}
                    {job.issueNumber !== null ? `#${job.issueNumber}` : 'IDEA'}
                  </span>
                  <StatusBadge
                    tone={stageToTone(job.stage)}
                    pulse={isActive || job.stage === 'awaiting_approval'}
                    label={job.pendingCheckpoint ? `approve:${job.pendingCheckpoint}` : job.stage}
                  />
                </div>
                <div className="mt-1 line-clamp-1 text-xs font-medium text-foreground">
                  {job.issueTitle}
                </div>
                <div className="mt-1.5 flex items-center justify-between gap-1 text-[10px] text-muted-foreground">
                  <div className="flex items-center gap-1">
                    {job.figmaUrl && (
                      <Badge variant="outline" className="gap-0.5 px-1 text-[10px]">
                        <Figma className="h-2.5 w-2.5 text-violet-400" />
                        Figma
                      </Badge>
                    )}
                    {job.prNumber && (
                      <Badge variant="outline" className="gap-0.5 px-1 font-mono text-[10px]">
                        <GitPullRequest className="h-2.5 w-2.5" />#{job.prNumber}
                      </Badge>
                    )}
                    <span className="font-mono">r{job.round}/{job.roundLimit}</span>
                  </div>
                  <span className="font-mono">{formatCurrency(job.costUsd)}</span>
                </div>
              </button>

              {onDeleteJob && (
                <div className="flex items-center justify-between border-t border-border/60 px-2.5 py-1.5">
                  {confirming ? (
                    <>
                      <span className="text-[10px] text-rose-500 dark:text-rose-300">
                        Remove job, artifacts &amp; worktree?
                      </span>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={deleting}
                          onClick={(e) => {
                            e.stopPropagation();
                            setConfirmId(null);
                          }}
                        >
                          Cancel
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="destructive"
                          disabled={deleting}
                          onClick={async (e) => {
                            e.stopPropagation();
                            setDeletingId(job.id);
                            try {
                              await onDeleteJob(job.id);
                              setConfirmId(null);
                            } finally {
                              setDeletingId(null);
                            }
                          }}
                        >
                          {deleting ? 'Removing...' : 'Remove'}
                        </Button>
                      </div>
                    </>
                  ) : (
                    <>
                      <span className="truncate font-mono text-[9.5px] text-muted-foreground">
                        {job.id}
                      </span>
                      <button
                        type="button"
                        aria-label={`Remove job ${job.id}`}
                        title="Remove job"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmId(job.id);
                        }}
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-rose-500/10 hover:text-rose-500 dark:hover:text-rose-300 cursor-pointer"
                      >
                        <Trash className="h-3 w-3" />
                        <span>Remove</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function Queue({ jobs, selectedJobId, onSelectJob, onDeleteJob, className }: QueueProps) {
  const waiting = jobs.filter((j) => WAITING_STAGES.has(j.stage));
  const active = jobs.filter((j) => ACTIVE_STAGES.has(j.stage));
  const completed = jobs.filter((j) => !ACTIVE_STAGES.has(j.stage) && !WAITING_STAGES.has(j.stage));

  if (jobs.length === 0) {
    return (
      <div className={cn('rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground', className)}>
        <Layers className="mx-auto mb-2 h-4 w-4 opacity-60" />
        Queue is empty. Submit an App Idea + Figma URL or label a GitHub issue <code className="font-mono">factory</code>.
      </div>
    );
  }

  return (
    <div className={cn('space-y-4', className)}>
      <QueueSection label="Awaiting Human" items={waiting} selectedJobId={selectedJobId} onSelectJob={onSelectJob} onDeleteJob={onDeleteJob} />
      <QueueSection label="Active Pipeline" items={active} selectedJobId={selectedJobId} onSelectJob={onSelectJob} onDeleteJob={onDeleteJob} />
      <QueueSection label="Completed" items={completed} selectedJobId={selectedJobId} onSelectJob={onSelectJob} onDeleteJob={onDeleteJob} />
    </div>
  );
}
