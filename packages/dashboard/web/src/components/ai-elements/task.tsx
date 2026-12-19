import * as React from 'react';
import { CheckCircle2, Circle, Clock, XCircle } from '@/components/icons';
import { AgentOrb } from '@/components/space-ui/agent-orb';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export interface TaskStep {
  id: string;
  title: string;
  subtitle?: string;
  status: 'done' | 'running' | 'waiting' | 'failed' | 'pending';
  meta?: string;
}

export function TaskList({ tasks, className }: { tasks: TaskStep[]; className?: string }) {
  return (
    <div className={cn('space-y-1.5', className)}>
      {tasks.map((task) => (
        <div
          key={task.id}
          className={cn(
            'flex items-center gap-2.5 rounded-lg border px-3 py-2 text-xs transition-colors',
            task.status === 'running'
              ? 'border-primary/40 bg-primary/8'
              : task.status === 'waiting'
                ? 'border-amber-500/35 bg-amber-500/8'
                : 'border-border bg-card',
          )}
        >
          <span className="shrink-0">
            {task.status === 'running' ? (
              <AgentOrb active size="sm" />
            ) : task.status === 'done' ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" weight="Filled" />
            ) : task.status === 'waiting' ? (
              <Clock className="h-3.5 w-3.5 text-amber-400" weight="Filled" />
            ) : task.status === 'failed' ? (
              <XCircle className="h-3.5 w-3.5 text-rose-400" weight="Filled" />
            ) : (
              <Circle className="h-3.5 w-3.5 text-muted-foreground/50" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <div className="font-medium text-foreground">{task.title}</div>
            {task.subtitle && <div className="truncate text-[11px] text-muted-foreground">{task.subtitle}</div>}
          </div>
          {task.meta && (
            <Badge variant="outline" className="font-mono text-[10px]">
              {task.meta}
            </Badge>
          )}
        </div>
      ))}
    </div>
  );
}
