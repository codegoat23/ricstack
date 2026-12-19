import * as React from 'react';
import { ChevronRight } from '@/components/icons';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';

export function Trace({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('relative flex flex-col gap-1', className)} {...props} />;
}

export function TraceCollapsible({
  defaultOpen = false,
  className,
  children,
}: {
  defaultOpen?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Collapsible defaultOpen={defaultOpen} className={cn('group relative', className)}>
      {children}
    </Collapsible>
  );
}

export function TraceCollapsibleTrigger({
  className,
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof CollapsibleTrigger>) {
  return (
    <CollapsibleTrigger
      className={cn(
        'group flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:bg-accent/50 hover:text-foreground',
        className,
      )}
      {...props}
    >
      <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-150 group-data-[panel-open]:rotate-90" />
      {children}
    </CollapsibleTrigger>
  );
}

export function TraceIcon({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      className={cn('inline-flex h-4 w-4 shrink-0 items-center justify-center text-muted-foreground', className)}
      {...props}
    />
  );
}

export function TraceTitle({ className, ...props }: React.HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn('truncate text-xs font-medium text-foreground', className)} {...props} />;
}

export function TraceLine({ className }: { className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('absolute bottom-1 left-[15px] top-7 w-px bg-border', className)}
    />
  );
}

export function TraceCollapsibleContent({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <CollapsibleContent className={cn('relative pl-7 pr-2 pb-2 pt-1', className)}>
      {children}
    </CollapsibleContent>
  );
}
