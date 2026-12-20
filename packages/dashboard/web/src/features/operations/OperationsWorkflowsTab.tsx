import * as React from 'react';
import {
  Activity,
  CheckCircle2,
  Clock,
  FlaskConical,
  RotateCw,
  XCircle,
} from '@/components/icons';
import { motion, useReducedMotion } from 'motion/react';
import { AgentOrb, stageToOrbState, useRotatingStatus } from '@/components/space-ui/agent-orb';
import { ChecksTerminalTab } from '@/features/workbench/ChecksTerminalTab';
import { humanizeWorkflowEvent, humanStageName } from '@/lib/humanize';
import {
  ACTIVE_STAGES,
  type JobDetailResponse,
  type JobStage,
  type SystemModelsResponse,
} from '@/lib/types';
import { cn, formatRelativeTime } from '@/lib/utils';
import { Shimmer, StreamText, Swap } from './ops-motion';
import { ModeChip, OpsPanel } from './ops-ui';

function StepNode({
  state,
  stage,
  isError,
  last,
}: {
  state: 'queued' | 'running' | 'done';
  stage: JobStage;
  isError: boolean;
  last: boolean;
}) {
  const reduce = useReducedMotion();
  return (
    <div className="relative flex w-8 shrink-0 justify-center">
      {!last && (
        <span
          aria-hidden="true"
          className={cn(
            'absolute top-8 bottom-0 w-px',
            state === 'queued' ? 'border-l border-dashed border-border' : 'bg-border',
          )}
        >
          {state === 'done' && !reduce && (
            <motion.span
              className="absolute inset-x-0 top-0 block w-px origin-top bg-foreground/45"
              initial={{ scaleY: 0 }}
              animate={{ scaleY: 1 }}
              style={{ height: '100%' }}
              transition={{ duration: 0.24, ease: 'easeOut' }}
            />
          )}
        </span>
      )}
      <span
        className={cn(
          'relative flex size-8 items-center justify-center rounded-full transition-colors duration-200',
          state === 'queued'
            ? 'border border-dashed border-border bg-background text-muted-foreground'
            : state === 'done' && !isError
              ? 'bg-card text-black dark:text-white'
              : 'bg-muted',
          state === 'done' && isError && 'text-rose-500',
        )}
      >
        {state === 'running' ? (
          <AgentOrb state={stageToOrbState(stage)} orbSize={20} active />
        ) : state === 'done' && isError ? (
          <XCircle className="h-4 w-4" weight="Filled" />
        ) : state === 'done' ? (
          <CheckCircle2 className="h-5 w-5" weight="Outline" />
        ) : (
          <Clock className="h-3.5 w-3.5" />
        )}
      </span>
    </div>
  );
}

export function OperationsWorkflowsTab({
  detail,
  modelsCatalog,
  compact = false,
  onViewAll,
}: {
  detail: JobDetailResponse;
  modelsCatalog?: SystemModelsResponse | null;
  compact?: boolean;
  onViewAll?: () => void;
}) {
  const reduce = useReducedMotion();
  const [logMode, setLogMode] = React.useState<'human' | 'technical'>('human');
  const events = React.useMemo(() => {
    const filtered =
      logMode === 'human'
        ? detail.events.filter((ev) => !humanizeWorkflowEvent(ev, modelsCatalog).isInternalPlumbing)
        : detail.events;
    const base = filtered.length > 0 ? filtered : detail.events;
    return compact ? base.slice(-6) : base;
  }, [compact, detail.events, logMode, modelsCatalog]);
  const [nonce, setNonce] = React.useState(0);
  const [shown, setShown] = React.useState(events.length);

  // Playback only when Replay is clicked (starts settled on initial render)
  React.useEffect(() => {
    if (nonce === 0 || reduce) {
      setShown(events.length);
      return;
    }
    setShown(0);
    let n = 0;
    const timer = window.setInterval(() => {
      n += 1;
      setShown(n);
      if (n >= events.length) window.clearInterval(timer);
    }, 360);
    return () => window.clearInterval(timer);
  }, [nonce, events.length, reduce]);

  const settled = shown >= events.length;

  const activeStepPhrase = useRotatingStatus(
    detail.job.stage,
    ACTIVE_STAGES.has(detail.job.stage),
    2400,
  );

  return (
    <div className="space-y-6">
      <OpsPanel
        title={compact ? 'Latest progress' : 'Project progress timeline'}
        subtitle={
          logMode === 'human'
            ? `${detail.job.issueTitle} · ${humanStageName(detail.job.stage)}`
            : `${detail.job.id} · ${detail.events.length} lifecycle event${detail.events.length === 1 ? '' : 's'} across round ${detail.job.round}/${detail.job.roundLimit}`
        }
        actions={
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-full border border-border bg-surface p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setLogMode('human')}
                className={cn(
                  'rounded-full px-2.5 py-0.5 font-medium transition-colors cursor-pointer',
                  logMode === 'human'
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                Plain English
              </button>
              <button
                type="button"
                onClick={() => setLogMode('technical')}
                className={cn(
                  'rounded-full px-2.5 py-0.5 font-medium transition-colors cursor-pointer',
                  logMode === 'technical'
                    ? 'bg-foreground text-background'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                Technical
              </button>
            </div>
            <ModeChip
              label={
                logMode === 'human'
                  ? ACTIVE_STAGES.has(detail.job.stage)
                    ? activeStepPhrase
                    : humanStageName(detail.job.stage)
                  : detail.job.stage
              }
              tone={
                detail.job.stage === 'merged'
                  ? 'positive'
                  : detail.job.stage === 'rejected'
                    ? 'danger'
                    : detail.job.stage === 'awaiting_approval' || detail.job.stage === 'needs_human'
                      ? 'warning'
                      : 'neutral'
              }
            />
            {events.length > 0 && (
              <button
                type="button"
                disabled={!settled}
                onClick={() => setNonce((n) => n + 1)}
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1 text-xs font-semibold text-foreground transition-opacity hover:bg-accent disabled:opacity-40 cursor-pointer"
              >
                <RotateCw className="h-3.5 w-3.5" />
                Replay
              </button>
            )}
            {compact && onViewAll && (
              <button
                type="button"
                onClick={onViewAll}
                className="rounded-full bg-muted px-3 py-1 text-xs font-semibold text-foreground hover:bg-accent cursor-pointer"
              >
                View all
              </button>
            )}
          </div>
        }
      >
        {events.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-2xl bg-surface py-8 text-center text-xs text-muted-foreground">
            <Activity className="h-4 w-4 opacity-60" />
            No workflow events recorded for this job yet.
          </div>
        ) : (
          <ol>
            {events.map((ev, idx) => {
              const last = idx === events.length - 1;
              const isError = ev.type === 'stage_error';
              const humanized = humanizeWorkflowEvent(ev, modelsCatalog);
              const isLiveStep =
                settled && last && !isError && ACTIVE_STAGES.has(detail.job.stage);
              const state: 'queued' | 'running' | 'done' =
                shown < idx
                  ? 'queued'
                  : (shown === idx && !settled) || isLiveStep
                    ? 'running'
                    : 'done';
              const displayTitle =
                logMode === 'human' ? humanized.title : ev.stage.replace(/_/g, ' ');
              const displayBody = logMode === 'human' ? humanized.description : ev.message;
              return (
                <li
                  key={ev.id}
                  className={cn(
                    'flex gap-3 transition-opacity duration-200',
                    !last && 'pb-4',
                    state === 'queued' && 'opacity-45',
                  )}
                >
                  <StepNode state={state} stage={ev.stage} isError={isError} last={last} />
                  <div className="min-w-0 flex-1 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-foreground">
                        {displayTitle}
                      </span>
                      {logMode === 'technical' && (
                        <span className="font-mono text-[10px] text-muted-foreground">
                          round {ev.round} · {ev.type}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {state === 'queued' ? (
                        'Up next'
                      ) : state === 'running' ? (
                        <Swap id={activeStepPhrase}>
                          <Shimmer active>{activeStepPhrase}</Shimmer>
                        </Swap>
                      ) : nonce > 0 ? (
                        <StreamText text={displayBody} />
                      ) : (
                        displayBody
                      )}
                    </p>
                  </div>
                  <span className="shrink-0 pt-1 text-right font-mono text-[10px] text-muted-foreground">
                    <Swap id={state === 'running' ? activeStepPhrase : state}>
                      {state === 'done'
                        ? formatRelativeTime(ev.createdAt)
                        : state === 'running'
                          ? activeStepPhrase
                          : 'Up next'}
                    </Swap>
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </OpsPanel>

      {!compact && (
        <OpsPanel
          title="Deterministic checks & terminal"
          subtitle="Gate verification steps, protected path enforcement, and raw check logs."
          actions={
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <FlaskConical className="h-3.5 w-3.5" />
              {Object.keys(detail.structured.gateResultsByRound).length} gate run(s)
            </span>
          }
        >
          <ChecksTerminalTab detail={detail} />
        </OpsPanel>
      )}
    </div>
  );
}
