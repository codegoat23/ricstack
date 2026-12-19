import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const statusBadgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium tracking-tight transition-colors select-none whitespace-nowrap',
  {
    variants: {
      tone: {
        running: 'border-primary/35 bg-primary/12 text-primary',
        waiting: 'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300',
        success: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
        failed: 'border-rose-500/35 bg-rose-500/12 text-rose-700 dark:text-rose-300',
        neutral: 'border-border bg-secondary text-muted-foreground',
      },
    },
    defaultVariants: {
      tone: 'neutral',
    },
  },
);

const dotColors: Record<NonNullable<VariantProps<typeof statusBadgeVariants>['tone']>, string> = {
  running: 'bg-primary',
  waiting: 'bg-amber-400',
  success: 'bg-emerald-400',
  failed: 'bg-rose-400',
  neutral: 'bg-zinc-400',
};

export interface StatusBadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof statusBadgeVariants> {
  pulse?: boolean;
  label: string;
}

export function StatusBadge({
  tone = 'neutral',
  pulse = false,
  label,
  className,
  ...props
}: StatusBadgeProps) {
  const safeTone = tone ?? 'neutral';
  return (
    <span className={cn(statusBadgeVariants({ tone: safeTone }), className)} {...props}>
      <span className="relative flex h-2 w-2 items-center justify-center">
        {pulse && (
          <span
            className={cn(
              'absolute inline-flex h-full w-full animate-ping rounded-full opacity-75',
              dotColors[safeTone],
            )}
          />
        )}
        <span className={cn('relative inline-flex h-1.5 w-1.5 rounded-full', dotColors[safeTone])} />
      </span>
      {label}
    </span>
  );
}
