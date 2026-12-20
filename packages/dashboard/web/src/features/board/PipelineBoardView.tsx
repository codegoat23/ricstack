import * as React from 'react';
import { Countdown } from '@/components/arc/countdown/countdown';
import { Clock, Figma, GitPullRequest } from '@/components/icons';
import { stageToTone } from '@/components/ai-elements/queue';
import { AgentAvatar, stageToAgentRole } from '@/components/space-ui/agent-avatar';
import { AgentOrb } from '@/components/space-ui/agent-orb';
import { StatusBadge } from '@/components/space-ui/status-badge';
import { Badge } from '@/components/ui/badge';
import { ACTIVE_STAGES, isRateLimitPaused, type JobStage, type JobSummary } from '@/lib/types';
import { formatCurrency } from '@/lib/utils';

const BOARD_COLUMNS: Array<{ title: string; stages: JobStage[] }> = [
  { title: 'Intake, Design & Plan', stages: ['intake', 'design_inspect', 'routing', 'spec', 'architect'] },
  { title: 'Build & Gate', stages: ['build', 'gate'] },
  { title: 'Review & Merge', stages: ['review', 'approve', 'merging'] },
  { title: 'Awaiting Human', stages: ['awaiting_approval', 'needs_human', 'needs_info'] },
  { title: 'Completed', stages: ['merged', 'rejected'] },
];

export function PipelineBoardView({
  jobs,
  onSelectJob,
}: {
  jobs: JobSummary[];
  onSelectJob: (jobId: string) => void;
}) {
  return (
    <div className="mx-auto grid h-full w-full max-w-7xl grid-cols-1 gap-3 overflow-x-auto p-4 md:grid-cols-3 xl:grid-cols-5">
      {BOARD_COLUMNS.map((col) => {
        const items = jobs.filter((j) => col.stages.includes(j.stage));
        return (
          <section
            key={col.title}
            className="flex min-h-[260px] flex-col rounded-xl border border-border bg-surface/60 p-2.5"
          >
            <div className="mb-2.5 flex items-center justify-between px-1">
              <h2 className="text-xs font-semibold text-foreground">{col.title}</h2>
              <Badge variant="outline" className="font-mono text-[10px]">
                {items.length}
              </Badge>
            </div>
            <div className="flex flex-1 flex-col gap-2 overflow-y-auto">
              {items.map((job) => {
                // A job resting on a usage limit keeps its stage but is not actually working.
                const isPaused = isRateLimitPaused(job);
                const isActive = ACTIVE_STAGES.has(job.stage) && !isPaused;
                return (
                  <button
                    key={job.id}
                    type="button"
                    onClick={() => onSelectJob(job.id)}
                    className={
                      isPaused
                        ? 'rounded-lg border border-amber-500/40 bg-card p-3 text-left transition-colors hover:border-amber-500/70 cursor-pointer'
                        : 'rounded-lg border border-border bg-card p-3 text-left transition-colors hover:border-primary/50 cursor-pointer'
                    }
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                        <AgentAvatar
                          role={stageToAgentRole(job.stage)}
                          status={
                            isActive
                              ? 'running'
                              : job.stage === 'merged'
                                ? 'passed'
                                : job.stage === 'rejected'
                                  ? 'failed'
                                  : 'waiting'
                          }
                          size={20}
                        />
                        {isActive && <AgentOrb active size="sm" />}
                        {job.issueNumber !== null ? `#${job.issueNumber}` : 'IDEA'}
                      </span>
                      <StatusBadge
                        tone={isPaused ? 'waiting' : stageToTone(job.stage)}
                        pulse={isActive || job.stage === 'awaiting_approval'}
                        label={isPaused ? `${job.stage} · resting` : job.pendingCheckpoint ?? job.stage}
                      />
                    </div>
                    <div className="mt-1.5 line-clamp-2 text-xs font-medium text-foreground">
                      {job.issueTitle}
                    </div>
                    {isPaused && job.pausedUntil && (
                      <div className="mt-2 flex items-center gap-1.5 text-[11px] text-amber-700 dark:text-amber-300">
                        <Clock className="h-3 w-3 shrink-0" />
                        <span>Usage limit · resumes in</span>
                        <Countdown
                          target={job.pausedUntil}
                          units={['hours', 'minutes', 'seconds']}
                          variant="compact"
                          completeLabel="Resuming…"
                          label={`Job ${job.issueNumber !== null ? `#${job.issueNumber}` : job.id} resumes in`}
                        />
                      </div>
                    )}
                    <div className="mt-2 flex flex-wrap gap-1">
                      {job.figmaUrl && (
                        <Badge variant="outline" className="gap-0.5 text-[10px]">
                          <Figma className="h-2.5 w-2.5 text-violet-400" />
                          Figma
                        </Badge>
                      )}
                      {job.lastGateVerdict && (
                        <Badge
                          variant={job.lastGateVerdict === 'PASS' ? 'success' : 'destructive'}
                          className="font-mono text-[10px]"
                        >
                          gate:{job.lastGateVerdict}
                        </Badge>
                      )}
                      {Object.entries(job.reviews).map(([lens, verdict]) => (
                        <Badge
                          key={lens}
                          variant={
                            verdict === 'PASS'
                              ? 'success'
                              : verdict === 'CHANGES'
                                ? 'destructive'
                                : 'outline'
                          }
                          className="font-mono text-[10px]"
                        >
                          {lens}:{verdict}
                        </Badge>
                      ))}
                    </div>
                    <div className="mt-2.5 flex items-center justify-between font-mono text-[10px] text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        {job.prNumber ? (
                          <>
                            <GitPullRequest className="h-3 w-3" />#{job.prNumber}
                          </>
                        ) : (
                          `r${job.round}/${job.roundLimit}`
                        )}
                      </span>
                      <span>{formatCurrency(job.costUsd)}</span>
                    </div>
                  </button>
                );
              })}
              {items.length === 0 && (
                <div className="rounded-lg border border-dashed border-border p-4 text-center text-[11px] text-muted-foreground">
                  No jobs
                </div>
              )}
            </div>
          </section>
        );
      })}
    </div>
  );
}
