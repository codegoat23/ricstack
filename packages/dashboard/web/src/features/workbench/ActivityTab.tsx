import * as React from 'react';
import { Message, MessageScroller } from '@/components/ai-elements/chat';
import { Checkpoint } from '@/components/ai-elements/checkpoint';
import { Subagent } from '@/components/ai-elements/subagent';
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceTitle,
} from '@/components/ai-elements/trace';
import { Badge } from '@/components/ui/badge';
import type { JobDetailResponse } from '@/lib/types';
import { formatRelativeTime } from '@/lib/utils';
import { Activity } from '@/components/icons';

export interface ActivityTabProps {
  detail: JobDetailResponse;
}

function summaryForRole(detail: JobDetailResponse, role: string, round: number): string[] {
  const s = detail.structured;
  if (role === 'intake') return s.intake?.summary ?? [];
  if (role === 'design-inspector') return s.designBrief?.summary ?? [];
  if (role === 'spec') return s.spec?.summary ?? [];
  if (role === 'architect') return s.architecture?.summary ?? [];
  if (role === 'builder') return s.build?.summary ?? [];
  if (role === 'approver') return s.decision?.summary ?? [];
  if (role.startsWith('reviewer-')) {
    const lens = role.slice('reviewer-'.length);
    return s.reviewsByRound[String(round)]?.[lens]?.summary ?? [];
  }
  return [];
}

function statusForUsage(
  detail: JobDetailResponse,
  role: string,
  round: number,
): 'running' | 'passed' | 'changes' | 'failed' {
  if (role.startsWith('reviewer-')) {
    const lens = role.slice('reviewer-'.length);
    const verdict = detail.structured.reviewsByRound[String(round)]?.[lens]?.verdict;
    if (verdict === 'CHANGES') return 'changes';
    if (verdict === 'PASS') return 'passed';
  }
  if (role === 'builder' && detail.structured.build?.status === 'BLOCKED') return 'failed';
  if (role === 'approver' && detail.structured.decision?.decision === 'ESCALATE') return 'changes';
  return 'passed';
}

export function ActivityTab({ detail }: ActivityTabProps) {
  const { job, usage, events, structured } = detail;

  return (
    <div className="flex h-full flex-col gap-4 pb-16">
      <MessageScroller className="flex-1">
        {/* Initial Idea / Issue Message */}
        <Message
          role="user"
          author={job.requesterEmail ?? (job.issueNumber !== null ? `GitHub Issue #${job.issueNumber}` : 'Submission')}
          timestamp={job.startedAt}
        >
          <div className="space-y-1.5">
            <div className="font-medium text-foreground">{job.issueTitle}</div>
            {job.ideaPrompt ? (
              <p className="whitespace-pre-wrap text-muted-foreground">{job.ideaPrompt}</p>
            ) : structured.issueMarkdown ? (
              <p className="line-clamp-4 whitespace-pre-wrap text-muted-foreground">
                {structured.issueMarkdown}
              </p>
            ) : null}
          </div>
        </Message>

        {/* Subagent Executions from real usage_ledger */}
        {usage.length > 0 && (
          <div className="space-y-2">
            <Checkpoint label="Agent Execution Runs" meta={`${usage.length} runs`} />
            {usage.map((u, idx) => {
              const lens = u.role.startsWith('reviewer-') ? u.role.slice('reviewer-'.length) : null;
              const findings = lens
                ? structured.reviewsByRound[String(u.round)]?.[lens]?.findings ?? []
                : [];
              return (
                <Subagent
                  key={u.id ?? `${u.role}-${idx}`}
                  role={u.role}
                  stage={u.stage}
                  model={u.model}
                  round={u.round}
                  status={statusForUsage(detail, u.role, u.round)}
                  inputTokens={u.inputTokens}
                  outputTokens={u.outputTokens}
                  costUsd={u.costUsd}
                  timestamp={u.createdAt}
                  summary={summaryForRole(detail, u.role, u.round)}
                  details={
                    findings.length > 0 ? (
                      <div className="space-y-1 pt-1">
                        {findings.map((f, fi) => (
                          <div
                            key={fi}
                            className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px]"
                          >
                            <span className="font-mono font-semibold">{f.location}:</span> {f.issue}
                          </div>
                        ))}
                      </div>
                    ) : undefined
                  }
                />
              );
            })}
          </div>
        )}

        {/* Human Feedback Turns */}
        {structured.feedbackFiles.map((fb) => (
          <React.Fragment key={fb.name}>
            <Checkpoint label={`Human Feedback (${fb.name})`} tone="warning" />
            <Message role="user" author="Human Operator">
              <pre className="whitespace-pre-wrap font-sans text-xs">{fb.content}</pre>
            </Message>
          </React.Fragment>
        ))}

        {/* Ghost Event Trace */}
        <Checkpoint label="Ghost Trace" meta={`${events.length} events`} />
        <Trace className="rounded-lg border border-border bg-card p-2">
          <TraceCollapsible defaultOpen>
            <TraceCollapsibleTrigger>
              <TraceIcon>
                <Activity className="h-3.5 w-3.5 text-primary" />
              </TraceIcon>
              <TraceTitle>State Machine &amp; Lifecycle Events</TraceTitle>
              <Badge variant="outline" className="ml-auto font-mono text-[10px]">
                {events.length}
              </Badge>
            </TraceCollapsibleTrigger>
            <TraceCollapsibleContent>
              <div className="space-y-1.5">
                {events.map((ev) => (
                  <div
                    key={ev.id}
                    className="flex items-start justify-between gap-2 border-l border-border pl-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="mr-1.5 font-mono text-[10px] text-primary">
                        [{ev.stage} r{ev.round}]
                      </span>
                      <span className="text-foreground/90">{ev.message}</span>
                    </div>
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                      {formatRelativeTime(ev.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            </TraceCollapsibleContent>
          </TraceCollapsible>
        </Trace>
      </MessageScroller>
    </div>
  );
}
