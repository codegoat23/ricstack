import * as React from 'react';
import { Check, FlaskConical, ShieldAlert, ShieldCheck, X } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import type { StructuredGateResult } from '@/lib/types';
import { cn, formatDuration } from '@/lib/utils';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from './trace';

export interface TestResultsProps {
  title: string;
  gate: StructuredGateResult;
  className?: string;
}

export function TestResults({ title, gate, className }: TestResultsProps) {
  const passedCount = gate.steps.filter((s) => s.passed).length;
  const failedCount = gate.steps.length - passedCount;

  return (
    <div className={cn('rounded-lg border border-border bg-card', className)}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3 py-2">
        <div className="flex items-center gap-2">
          <FlaskConical className="h-4 w-4 text-primary" />
          <span className="text-xs font-semibold text-foreground">{title}</span>
          <Badge variant={gate.verdict === 'PASS' ? 'success' : 'destructive'}>
            GATE {gate.verdict}
          </Badge>
          <Badge variant="outline" className="font-mono text-[10px]">
            {gate.commitSha.slice(0, 7)}
          </Badge>
        </div>
        <div className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
          <span className="text-emerald-400">{passedCount} passed</span>
          {failedCount > 0 && <span className="text-rose-400">{failedCount} failed</span>}
          <span>{formatDuration(gate.durationMs)}</span>
        </div>
      </div>

      {/* Protected path verification row */}
      <div className="flex items-center justify-between border-b border-border/70 px-3 py-1.5 text-xs">
        <span className="flex items-center gap-1.5 text-muted-foreground">
          {gate.protectedViolations.length === 0 ? (
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" weight="Filled" />
          ) : (
            <ShieldAlert className="h-3.5 w-3.5 text-rose-400" weight="Filled" />
          )}
          Protected paths check
        </span>
        {gate.protectedViolations.length === 0 ? (
          <Badge variant="success">Clean</Badge>
        ) : (
          <Badge variant="destructive" className="font-mono">
            Violated: {gate.protectedViolations.join(', ')}
          </Badge>
        )}
      </div>

      <div className="space-y-1 p-2">
        {gate.steps.map((step, idx) => (
          <Trace key={`${step.name}-${idx}`}>
            <TraceCollapsible defaultOpen={!step.passed}>
              <TraceCollapsibleTrigger>
                <TraceIcon>
                  {step.passed ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <X className="h-3.5 w-3.5 text-rose-400" />
                  )}
                </TraceIcon>
                <TraceTitle className="font-mono">{step.name}</TraceTitle>
                <span className="truncate font-mono text-[11px] text-muted-foreground">
                  {step.command}
                </span>
                <span className="ml-auto shrink-0 font-mono text-[10px] text-muted-foreground">
                  exit {step.exitCode} · {formatDuration(step.durationMs)}
                </span>
              </TraceCollapsibleTrigger>
              <TraceLine />
              <TraceCollapsibleContent>
                <pre className="max-h-56 overflow-auto rounded-md border border-border bg-[#07080a] p-2.5 font-mono text-[11px] text-zinc-300 whitespace-pre-wrap break-words">
                  {step.outputTail || '(no output)'}
                </pre>
              </TraceCollapsibleContent>
            </TraceCollapsible>
          </Trace>
        ))}
      </div>
    </div>
  );
}
