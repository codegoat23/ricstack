import * as React from 'react';
import { Check, Circle, Clock, XCircle } from '@/components/icons';
import { motion } from 'motion/react';
import { PIPELINE_STAGES, type JobStage } from '@/lib/types';
import { cn } from '@/lib/utils';

const STAGE_ORDER: Record<JobStage, number> = {
  intake: 0,
  needs_info: 0,
  design_inspect: 1,
  routing: 2,
  spec: 3,
  architect: 4,
  awaiting_approval: 4,
  build: 5,
  gate: 6,
  review: 7,
  approve: 8,
  merging: 9,
  needs_human: 8,
  merged: 10,
  rejected: -1,
};

export interface PipelineTimelineProps {
  currentStage: JobStage;
  pendingCheckpoint?: 'plan' | 'escalation' | 'delivery' | null;
  hasFigma?: boolean;
  onSelectStage?: (stage: JobStage) => void;
  className?: string;
}

export function PipelineTimeline({
  currentStage,
  pendingCheckpoint,
  hasFigma,
  onSelectStage,
  className,
}: PipelineTimelineProps) {
  const effectiveIndex =
    currentStage === 'awaiting_approval' && pendingCheckpoint === 'delivery'
      ? 8
      : STAGE_ORDER[currentStage] ?? 0;

  const isWaiting =
    currentStage === 'awaiting_approval' ||
    currentStage === 'needs_human' ||
    currentStage === 'needs_info';
  const isRejected = currentStage === 'rejected';

  const visibleStages = PIPELINE_STAGES.filter((s) => (s.id === 'design_inspect' ? hasFigma !== false : true));

  return (
    <div
      role="list"
      aria-label="Pipeline progression"
      className={cn('flex items-center gap-1 overflow-x-auto py-1', className)}
    >
      {visibleStages.map((step, idx) => {
        const order = STAGE_ORDER[step.id];
        const isDone = !isRejected && effectiveIndex > order;
        const isCurrent =
          !isRejected &&
          (currentStage === step.id ||
            (isWaiting && effectiveIndex === order) ||
            (currentStage === 'merging' && step.id === 'merged'));

        return (
          <React.Fragment key={step.id}>
            <button
              type="button"
              onClick={() => onSelectStage?.(step.id)}
              className={cn(
                'group relative flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap cursor-pointer',
                isDone &&
                  'border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
                isCurrent &&
                  !isWaiting &&
                  'border-primary/40 bg-primary/15 text-primary shadow-xs',
                isCurrent &&
                  isWaiting &&
                  'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300',
                !isDone &&
                  !isCurrent &&
                  'border-border bg-surface text-muted-foreground hover:text-foreground',
              )}
            >
              {isCurrent && !isWaiting && (
                <motion.span
                  layoutId="pipeline-active-ring"
                  className="pointer-events-none absolute inset-0 rounded-md ring-1 ring-primary/50"
                  transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                />
              )}
              {isRejected && idx === 0 ? (
                <XCircle className="h-3 w-3 text-rose-400" weight="Filled" />
              ) : isDone ? (
                <Check className="h-3 w-3" weight="Filled" />
              ) : isCurrent && isWaiting ? (
                <Clock className="h-3 w-3" weight="Filled" />
              ) : (
                <Circle
                  className="h-2.5 w-2.5"
                  weight={isCurrent ? 'Filled' : 'Outline'}
                />
              )}
              <span>{step.short}</span>
            </button>
            {idx < visibleStages.length - 1 && (
              <span
                className={cn(
                  'h-px w-3 shrink-0 transition-colors',
                  isDone ? 'bg-emerald-500/50' : 'bg-border',
                )}
              />
            )}
          </React.Fragment>
        );
      })}
    </div>
  );
}
