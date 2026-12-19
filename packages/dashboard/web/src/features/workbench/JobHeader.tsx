import * as React from 'react';
import { ExternalLink, Figma, GitBranch, GitPullRequest, Mail } from '@/components/icons';
import { stageToTone } from '@/components/ai-elements/queue';
import { AgentAvatar, stageToAgentRole } from '@/components/space-ui/agent-avatar';
import { AgentOrb } from '@/components/space-ui/agent-orb';
import { CopyButton } from '@/components/space-ui/copy-button';
import { MorphingText } from '@/components/space-ui/morphing-text';
import { PipelineTimeline } from '@/components/space-ui/pipeline-timeline';
import { StatusBadge } from '@/components/space-ui/status-badge';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import { ACTIVE_STAGES, type JobStage, type JobSummary } from '@/lib/types';
import { formatCurrency } from '@/lib/utils';

export function JobHeader({
  job,
  onSelectStage,
}: {
  job: JobSummary;
  onSelectStage?: (stage: JobStage) => void;
}) {
  const isActive = ACTIVE_STAGES.has(job.stage);

  return (
    <div className="border-b border-border bg-surface/60 px-4 py-3.5">
      <div className="mx-auto flex w-full max-w-5xl flex-col items-center space-y-3 text-center">
        <div className="flex flex-col items-center gap-2">
          <div className="flex flex-wrap items-center justify-center gap-2">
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
              size={24}
            />
            {isActive && <AgentOrb active size="sm" />}
            <span className="font-mono text-xs text-muted-foreground">{job.id}</span>
            <StatusBadge
              tone={stageToTone(job.stage)}
              pulse={isActive || job.stage === 'awaiting_approval'}
              label={job.stage}
            />
            {job.intake?.risk && (
              <Badge
                variant={
                  job.intake.risk === 'high'
                    ? 'destructive'
                    : job.intake.risk === 'medium'
                      ? 'warning'
                      : 'outline'
                }
                className="font-mono text-[10px]"
              >
                risk:{job.intake.risk}
              </Badge>
            )}
            <span className="text-[11px] font-mono text-muted-foreground">
              <MorphingText
                text={
                  job.pendingCheckpoint
                    ? `Awaiting human ${job.pendingCheckpoint} approval`
                    : `Stage: ${job.stage}`
                }
              />
            </span>
          </div>
          <h1 className="text-base font-semibold text-foreground">{job.issueTitle}</h1>
        </div>

        <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] text-muted-foreground">
          <div className="flex items-center gap-1.5 rounded-md border border-border bg-card px-2 py-0.5 text-[11px]">
            <span className="font-mono text-muted-foreground">
              Round {job.round}/{job.roundLimit}
            </span>
            <Progress value={job.round} max={Math.max(1, job.roundLimit)} className="w-14" />
          </div>
          <Badge variant="outline" className="font-mono">
            {formatCurrency(job.costUsd)}
          </Badge>
          <span className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-0.5 font-mono">
            <GitBranch className="h-3 w-3 text-primary" />
            {job.branch}
            <CopyButton value={job.branch} className="h-5 w-5" />
          </span>

          {job.targetRepo && (
            <Badge variant="outline" className="font-mono">
              {job.targetRepo} ({job.repoMode})
            </Badge>
          )}

          {job.issueUrl && job.issueNumber !== null && (
            <a
              href={job.issueUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-0.5 text-foreground hover:border-primary/50"
            >
              Issue #{job.issueNumber}
              <ExternalLink className="h-3 w-3 text-muted-foreground" />
            </a>
          )}

          {job.prUrl && job.prNumber !== null && (
            <a
              href={job.prUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-600 dark:text-emerald-300 hover:border-emerald-500/60"
            >
              <GitPullRequest className="h-3 w-3" />
              PR #{job.prNumber}
              <ExternalLink className="h-3 w-3" />
            </a>
          )}

          {job.figmaUrl && (
            <a
              href={job.figmaUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded border border-violet-500/30 bg-violet-500/10 px-2 py-0.5 text-violet-600 dark:text-violet-300 hover:border-violet-500/60"
            >
              <Figma className="h-3 w-3" />
              Figma Design
              <ExternalLink className="h-3 w-3" />
            </a>
          )}

          {job.requesterEmail && (
            <span className="inline-flex items-center gap-1 font-mono text-[11px]">
              <Mail className="h-3 w-3 text-sky-400" />
              {job.requesterEmail}
            </span>
          )}
        </div>

        <PipelineTimeline
          currentStage={job.stage}
          pendingCheckpoint={job.pendingCheckpoint}
          hasFigma={Boolean(job.figmaUrl)}
          onSelectStage={onSelectStage}
          className="w-full justify-center"
        />
      </div>
    </div>
  );
}
