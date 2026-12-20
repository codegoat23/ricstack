import * as React from 'react';
import { Countdown, type CountdownUnit } from '@/components/arc/countdown/countdown';
import { Clock, RotateCw } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { humanStageName } from '@/lib/humanize';
import type { JobSummary } from '@/lib/types';

const DAY_MS = 86_400_000;

/**
 * Shown while a job waits for a model usage limit to reset. The uiarc Countdown rolls down to
 * the reset time and morphs into "Resuming" at zero; the server resumes the job by itself.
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
  const [resuming, setResuming] = React.useState(() => resumeAt <= Date.now());

  React.useEffect(() => {
    setResuming(resumeAt <= Date.now());
  }, [resumeAt]);

  if (Number.isNaN(resumeAt)) return null;

  // Hours absorb days for short waits ("26h 10m"); show days only for multi-day limits.
  const units: CountdownUnit[] =
    resumeAt - Date.now() > DAY_MS ? ['days', 'hours', 'minutes'] : ['hours', 'minutes', 'seconds'];

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/35 bg-amber-500/10 px-4 py-3 text-xs"
    >
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        <Clock className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-300" />
        <div className="min-w-0 space-y-1.5">
          <div className="font-semibold text-amber-700 dark:text-amber-300">
            {humanStageName(job.stage)} resting · model usage limit reached
          </div>
          <div className="flex flex-wrap items-center gap-2 text-foreground/90">
            <span>{resuming ? 'Limit reset —' : 'Resumes automatically in'}</span>
            <Countdown
              target={resumeAt}
              units={units}
              variant="compact"
              completeLabel="Resuming…"
              label="Job resumes in"
              onComplete={() => setResuming(true)}
            />
            {!resuming && (
              <span className="text-muted-foreground">
                at {new Date(resumeAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
              </span>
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
