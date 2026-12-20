import * as React from 'react';
import { Clock, RotateCw } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { formatCountdown, humanStageName } from '@/lib/humanize';
import type { JobSummary } from '@/lib/types';

/**
 * Shown while a job waits for a model usage limit to reset. Counts down every second; the
 * server resumes the job by itself when the timer reaches zero.
 */
export function RateLimitCountdown({
  job,
  busy,
  onResumeNow,
}: {
  job: Pick<JobSummary, 'id' | 'stage' | 'pausedUntil'>;
  busy?: boolean;
  onResumeNow?: (jobId: string) => void;
}) {
  const resumeAt = job.pausedUntil ? Date.parse(job.pausedUntil) : NaN;
  const [now, setNow] = React.useState(() => Date.now());

  React.useEffect(() => {
    if (Number.isNaN(resumeAt)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [resumeAt]);

  if (Number.isNaN(resumeAt)) return null;
  const remainingMs = resumeAt - now;
  const resuming = remainingMs <= 0;

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
        <div className="min-w-0 space-y-1">
          <div className="font-semibold text-amber-700 dark:text-amber-300">
            {humanStageName(job.stage)} resting · model usage limit reached
          </div>
          <div className="text-foreground/90">
            {resuming ? (
              'Limit reset — resuming now…'
            ) : (
              <>
                Resumes automatically in{' '}
                <span className="font-mono font-semibold tabular-nums">{formatCountdown(remainingMs)}</span>{' '}
                <span className="text-muted-foreground">
                  (at {new Date(resumeAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})
                </span>
              </>
            )}
          </div>
        </div>
      </div>
      {onResumeNow && !resuming && (
        <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => onResumeNow(job.id)}>
          <RotateCw className={busy ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
          Resume now
        </Button>
      )}
    </div>
  );
}
