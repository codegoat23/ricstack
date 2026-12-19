import * as React from 'react';
import { Flag } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { cn } from '@/lib/utils';

export function Checkpoint({
  label,
  meta,
  tone = 'default',
  className,
}: {
  label: string;
  meta?: string;
  tone?: 'default' | 'success' | 'warning';
  className?: string;
}) {
  return (
    <div className={cn('flex items-center gap-2.5 py-1.5', className)}>
      <Separator className="flex-1" />
      <div className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
        <Flag
          className={cn(
            'h-3 w-3',
            tone === 'success' && 'text-emerald-400',
            tone === 'warning' && 'text-amber-400',
          )}
        />
        <span>{label}</span>
        {meta && (
          <Badge variant="outline" className="font-mono text-[10px]">
            {meta}
          </Badge>
        )}
      </div>
      <Separator className="flex-1" />
    </div>
  );
}
