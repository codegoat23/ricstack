import * as React from 'react';
import { Coins } from '@/components/icons';
import { AgentAvatar } from '@/components/space-ui/agent-avatar';
import { AgentOrb } from '@/components/space-ui/agent-orb';
import { Badge } from '@/components/ui/badge';
import { formatCurrency, formatRelativeTime, formatTokens } from '@/lib/utils';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from './trace';

export interface SubagentRunProps {
  role: string;
  stage: string;
  model: string;
  round: number;
  status: 'running' | 'passed' | 'changes' | 'failed';
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  timestamp?: string;
  summary?: string[];
  details?: React.ReactNode;
  defaultOpen?: boolean;
}

export function Subagent({
  role,
  stage,
  model,
  round,
  status,
  inputTokens = 0,
  outputTokens = 0,
  costUsd = 0,
  timestamp,
  summary = [],
  details,
  defaultOpen = false,
}: SubagentRunProps) {
  const badgeVariant =
    status === 'passed'
      ? 'success'
      : status === 'changes'
        ? 'warning'
        : status === 'failed'
          ? 'destructive'
          : 'primary';

  return (
    <Trace className="rounded-lg border border-border bg-card/80 p-1">
      <TraceCollapsible defaultOpen={defaultOpen}>
        <TraceCollapsibleTrigger>
          <TraceIcon className="h-5 w-5">
            <AgentAvatar role={role} status={status} size={20} />
          </TraceIcon>
          {status === 'running' && <AgentOrb active size="sm" />}
          <TraceTitle className="font-mono">{role}</TraceTitle>
          <Badge variant="outline" className="font-mono text-[10px]">
            {model}
          </Badge>
          {round > 0 && (
            <Badge variant="default" className="font-mono text-[10px]">
              r{round}
            </Badge>
          )}
          <Badge variant={badgeVariant} className="ml-auto uppercase text-[10px]">
            {status === 'passed' ? 'PASS' : status === 'changes' ? 'CHANGES' : status}
          </Badge>
          {costUsd > 0 && (
            <span className="hidden sm:inline-flex items-center gap-1 font-mono text-[10px] text-muted-foreground">
              <Coins className="h-3 w-3" />
              {formatCurrency(costUsd)}
            </span>
          )}
        </TraceCollapsibleTrigger>
        <TraceLine />
        <TraceCollapsibleContent className="space-y-2">
          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground font-mono">
            <span>stage:{stage}</span>
            {(inputTokens > 0 || outputTokens > 0) && (
              <span>
                tokens: {formatTokens(inputTokens)} in / {formatTokens(outputTokens)} out
              </span>
            )}
            {timestamp && <span>{formatRelativeTime(timestamp)}</span>}
          </div>
          {summary.length > 0 && (
            <ul className="list-disc space-y-1 pl-4 text-xs text-foreground/90">
              {summary.map((bullet, i) => (
                <li key={i}>{bullet}</li>
              ))}
            </ul>
          )}
          {details}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
