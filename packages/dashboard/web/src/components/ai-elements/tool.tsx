import * as React from 'react';
import { CheckCircle2, Wrench, XCircle } from '@/components/icons';
import { AgentOrb } from '@/components/space-ui/agent-orb';
import { Badge } from '@/components/ui/badge';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from './trace';

export interface ToolCallProps {
  name: string;
  category: 'figma-mcp' | 'github' | 'mailmoose' | 'gate' | 'git';
  status: 'running' | 'success' | 'error';
  inputSummary?: string;
  outputSummary?: string;
  payload?: unknown;
  timestamp?: string;
  defaultOpen?: boolean;
}

export function Tool({
  name,
  category,
  status,
  inputSummary,
  outputSummary,
  payload,
  timestamp,
  defaultOpen = false,
}: ToolCallProps) {
  return (
    <Trace className="rounded-lg border border-border bg-card p-1">
      <TraceCollapsible defaultOpen={defaultOpen}>
        <TraceCollapsibleTrigger>
          <TraceIcon>
            {status === 'running' ? (
              <AgentOrb active size="sm" />
            ) : status === 'success' ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" weight="Filled" />
            ) : status === 'error' ? (
              <XCircle className="h-3.5 w-3.5 text-rose-400" weight="Filled" />
            ) : (
              <Wrench className="h-3.5 w-3.5" />
            )}
          </TraceIcon>
          <TraceTitle className="font-mono">{name}</TraceTitle>
          <Badge variant="outline" className="font-mono text-[10px]">
            {category}
          </Badge>
          <Badge
            variant={status === 'success' ? 'success' : status === 'error' ? 'destructive' : 'primary'}
            className="ml-auto text-[10px]"
          >
            {status}
          </Badge>
        </TraceCollapsibleTrigger>
        <TraceLine />
        <TraceCollapsibleContent className="space-y-2 text-xs">
          {inputSummary && (
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Input
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-foreground break-all">{inputSummary}</div>
            </div>
          )}
          {outputSummary && (
            <div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                Output
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-muted-foreground break-words">
                {outputSummary}
              </div>
            </div>
          )}
          {payload !== undefined && (
            <pre className="max-h-48 overflow-auto rounded-md border border-border bg-background p-2 font-mono text-[11px] text-muted-foreground">
              {typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2)}
            </pre>
          )}
          {timestamp && <div className="font-mono text-[10px] text-muted-foreground">{timestamp}</div>}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  );
}
