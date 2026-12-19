import * as React from 'react';
import { Progress as BaseProgress } from '@base-ui/react/progress';
import { cn } from '@/lib/utils';

export interface ProgressProps {
  value: number;
  max?: number;
  className?: string;
  indicatorClassName?: string;
}

export function Progress({ value, max = 100, className, indicatorClassName }: ProgressProps) {
  const clamped = Math.min(Math.max(value, 0), max);
  return (
    <BaseProgress.Root value={clamped} max={max} className={cn('w-full', className)}>
      <BaseProgress.Track className="h-1.5 w-full overflow-hidden rounded-full bg-secondary">
        <BaseProgress.Indicator
          className={cn('h-full rounded-full bg-primary transition-all duration-300', indicatorClassName)}
        />
      </BaseProgress.Track>
    </BaseProgress.Root>
  );
}
