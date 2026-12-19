import * as React from 'react';
import { TaskList, type TaskStep } from '@/components/ai-elements/task';
import { Tool } from '@/components/ai-elements/tool';
import { NotificationList, type NotificationFeedItem } from '@/components/space-ui/notification-list';
import { ACTIVE_STAGES, PIPELINE_STAGES, type JobDetailResponse } from '@/lib/types';

export function ToolsNotificationsTab({ detail }: { detail: JobDetailResponse }) {
  const { job, notifications, events, structured } = detail;

  const tasks: TaskStep[] = React.useMemo(() => {
    const stageIdx = PIPELINE_STAGES.findIndex((s) => s.id === job.stage);
    return PIPELINE_STAGES.filter((s) => (s.id === 'design_inspect' ? Boolean(job.figmaUrl) : true)).map(
      (step, idx) => {
        let status: TaskStep['status'] = 'pending';
        if (job.stage === 'merged') {
          status = 'done';
        } else if (job.stage === 'rejected') {
          status = idx === 0 ? 'failed' : 'pending';
        } else if (step.id === job.stage) {
          status = ACTIVE_STAGES.has(job.stage) ? 'running' : 'waiting';
        } else if (stageIdx > idx) {
          status = 'done';
        }
        return {
          id: step.id,
          title: step.label,
          status,
          meta: step.id === 'review' ? `${Object.keys(job.reviews).length} reviewers` : undefined,
        };
      },
    );
  }, [job]);

  const feedItems: NotificationFeedItem[] = React.useMemo(() => {
    const emailItems: NotificationFeedItem[] = notifications.map((n) => ({
      id: `mail-${n.id}`,
      kind: 'email',
      title: `MailMoose: ${n.template} → ${n.recipient}`,
      subtitle: n.errorMessage ?? `Message delivered (${n.status})`,
      meta: n.providerThreadId ? `thread:${n.providerThreadId}` : n.providerMessageId ?? undefined,
      status: n.status === 'sent' ? 'ok' : 'error',
      timestamp: n.createdAt,
    }));
    const eventItems: NotificationFeedItem[] = events.slice(-10).reverse().map((ev) => ({
      id: `ev-${ev.id}`,
      kind: 'event',
      title: `${ev.stage} (round ${ev.round})`,
      subtitle: ev.message,
      status: ev.type === 'stage_error' ? 'error' : 'info',
      timestamp: ev.createdAt,
    }));
    return [...emailItems, ...eventItems].sort(
      (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp),
    );
  }, [notifications, events]);

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="space-y-4">
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Pipeline Tasks
          </h3>
          <TaskList tasks={tasks} />
        </div>

        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            External Tool Invocations
          </h3>
          {job.figmaUrl && (
            <Tool
              name="figma_mcp.inspectDesign"
              category="figma-mcp"
              status={structured.figmaSnapshot ? 'success' : job.stage === 'design_inspect' ? 'running' : 'success'}
              inputSummary={job.figmaUrl}
              outputSummary={
                structured.designBrief
                  ? `Extracted ${structured.designBrief.screens.length} screen(s), ${structured.designBrief.components.length} component(s)`
                  : 'Pending design inspection'
              }
              payload={structured.figmaSnapshot ?? undefined}
            />
          )}
          {job.targetRepo && (
            <Tool
              name={job.repoMode === 'create' ? 'github.createRepository' : 'github.targetRepository'}
              category="github"
              status="success"
              inputSummary={`${job.targetRepo} (mode: ${job.repoMode})`}
              outputSummary={job.prUrl ? `Draft/Open PR: ${job.prUrl}` : `Branch: ${job.branch}`}
            />
          )}
          {notifications.map((n) => (
            <Tool
              key={n.id}
              name={`mailmoose.send (${n.template})`}
              category="mailmoose"
              status={n.status === 'sent' ? 'success' : 'error'}
              inputSummary={`to: ${n.recipient}`}
              outputSummary={
                n.status === 'sent'
                  ? `messageId=${n.providerMessageId ?? 'n/a'} threadId=${n.providerThreadId ?? 'n/a'}`
                  : n.errorMessage ?? 'Delivery failed'
              }
              timestamp={n.createdAt}
            />
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Live Notifications &amp; Email Dispatch Feed
        </h3>
        <NotificationList items={feedItems} />
      </div>
    </div>
  );
}
