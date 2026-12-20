import * as React from 'react';
import { BotAvatar } from 'bot-avatars';
import { Figma, GitPullRequest, Layers, Plus, Terminal, X } from '@/components/icons';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  ConfirmationAction,
  ConfirmationActions,
  ConfirmationRequest,
  ConfirmationTitle,
  ToolConfirmation,
  type ToolApproval,
  type ToolApprovalState,
} from '@/components/ai-elements/confirmation';
import { Tool } from '@/components/ai-elements/tool';
import {
  ChatThread,
  formatBytes,
  type ChatAttachment,
  type ChatDraft,
  type ChatMessage,
  type ChatParticipant,
  type ChatReaction,
  type ChatThreadHandle,
} from '@/components/arc/chat-thread/chat-thread';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  AgentOrb,
  stageToOrbState,
  useRotatingStatus,
} from '@/components/space-ui/agent-orb';
import { Swap } from '@/features/operations/ops-motion';
import {
  ACTIVE_STAGES,
  WAITING_STAGES,
  type FigmaChangeProposal,
  type JobDetailResponse,
} from '@/lib/types';
import { cn, formatCurrency } from '@/lib/utils';

export interface OrchestratorChatFloatProps {
  detail: JobDetailResponse | null;
  activeCount: number;
  attentionCount: number;
  interactiveEnabled: boolean;
  actionBusy: boolean;
  onDecision: (decision: 'approve' | 'changes' | 'reject', comment: string) => Promise<void>;
  onOpenSubmit: () => void;
  figmaProposals?: FigmaChangeProposal[];
  onApproveFigmaProposal?: (proposalId: string) => Promise<void>;
  onDismissFigmaProposal?: (proposalId: string) => Promise<void>;
}

const GHOST_AVATAR_URL =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="16" fill="#18181b"/><path d="M16 7c-4.4 0-8 3.4-8 7.8V24l2.7-2 2.6 2 2.7-2 2.7 2 2.6-2 2.7 2v-9.2C24 10.4 20.4 7 16 7Z" fill="#fafafa"/><circle cx="13.2" cy="14.5" r="1.4" fill="#09090b"/><circle cx="18.8" cy="14.5" r="1.4" fill="#09090b"/></svg>`,
  );

type ReactionMap = Record<string, ChatReaction[]>;

interface LocalTurn extends ChatMessage {
  retryDraft?: ChatDraft;
}

interface ApprovalResolution {
  checkpointKey: string;
  approved: boolean;
  state: ToolApprovalState;
  outputSummary: string;
  timestamp: string;
}

function isReadableTextFile(file: File): boolean {
  if (file.size > 32 * 1024) return false;
  if (file.type.startsWith('text/')) return true;
  if (file.type === 'application/json' || file.type === 'application/xml') return true;
  return /\.(md|txt|json|ya?ml|ts|tsx|js|jsx|css|html|py|sql|log|diff|patch)$/i.test(file.name);
}

async function formatFeedbackPayload(draft: ChatDraft): Promise<string> {
  const parts: string[] = [];
  if (draft.text.trim()) parts.push(draft.text.trim());

  for (const file of draft.files) {
    const label = file.webkitRelativePath || file.name;
    if (isReadableTextFile(file)) {
      try {
        const content = await file.text();
        parts.push(`--- Attachment: ${label} (${formatBytes(file.size)}) ---\n${content}`);
      } catch {
        parts.push(`[Attached file: ${label} (${formatBytes(file.size)})]`);
      }
    } else {
      parts.push(`[Attached file: ${label} (${formatBytes(file.size)})]`);
    }
  }

  return parts.join('\n\n');
}

function buildDeterministicGhostReply(
  query: string,
  files: File[],
  detail: JobDetailResponse | null,
  interactiveEnabled: boolean,
): string {
  const q = query.toLowerCase();
  const attachmentNote =
    files.length > 0
      ? `\n\nAttached (${files.length}): ${files.map((f) => `${f.name} (${formatBytes(f.size)})`).join(', ')}.`
      : '';

  if (!detail) {
    return `No active factory job is selected yet. Open the Queue drawer on the top right or click "New Idea" to start a build.${attachmentNote}`;
  }

  const { job, usage, structured, reviews } = detail;

  if (q.includes('help') || q.includes('command')) {
    return (
      `I can report real telemetry for ${job.id}. Try asking about:\n` +
      `• status — current stage, round, and checkpoint\n` +
      `• checks — latest deterministic gate & test results\n` +
      `• reviews — reviewer verdicts & findings\n` +
      `• spec / arch / figma — plan & design summary\n` +
      `• pr / branch — repository and pull request details\n` +
      `• cost — cumulative model usage & spend` +
      (interactiveEnabled
        ? '\n\nWhen a job pauses at a human checkpoint, messages here submit directly to Builder as feedback.'
        : '\n\nDashboard is currently in read-only mode (set GITHUB_TOKEN to enable live checkpoint mutations).') +
      attachmentNote
    );
  }

  if (q.includes('cost') || q.includes('spend') || q.includes('token') || q.includes('usage')) {
    const totalIn = usage.reduce((sum, u) => sum + u.inputTokens, 0);
    const totalOut = usage.reduce((sum, u) => sum + u.outputTokens, 0);
    return (
      `Job ${job.id} has spent ${formatCurrency(job.costUsd)} across ${usage.length} agent run(s) ` +
      `(${totalIn.toLocaleString()} input / ${totalOut.toLocaleString()} output tokens).${attachmentNote}`
    );
  }

  if (q.includes('check') || q.includes('gate') || q.includes('test')) {
    const rounds = Object.keys(structured.gateResultsByRound).sort((a, b) => Number(b) - Number(a));
    const latestKey = rounds[0];
    const latest = latestKey ? structured.gateResultsByRound[latestKey] : null;
    if (!latest) {
      return `No deterministic gate checks have been recorded yet for ${job.id} (current stage: ${job.stage}).${attachmentNote}`;
    }
    const passed = latest.steps.filter((s) => s.passed).length;
    const violations =
      latest.protectedViolations.length > 0
        ? ` Protected path violations: ${latest.protectedViolations.join(', ')}.`
        : ' Protected paths clean.';
    return `Round ${latestKey} Gate: ${latest.verdict} (${passed}/${latest.steps.length} steps passed on ${latest.commitSha.slice(0, 7)}).${violations}${attachmentNote}`;
  }

  if (q.includes('review') || q.includes('finding')) {
    const entries = Object.entries(job.reviews);
    if (entries.length === 0 && reviews.length === 0) {
      return `No reviewer verdicts recorded yet for ${job.id}.${attachmentNote}`;
    }
    const summary = entries.map(([lens, v]) => `${lens}: ${v}`).join(' · ');
    return `Current reviewer matrix for ${job.id}: ${summary} (${reviews.length} total review record(s)).${attachmentNote}`;
  }

  if (q.includes('pr') || q.includes('branch') || q.includes('repo') || q.includes('git')) {
    const prText = job.prNumber
      ? `PR #${job.prNumber}${job.prUrl ? ` (${job.prUrl})` : ''}`
      : 'No PR opened yet';
    return (
      `Branch: ${job.branch}\n` +
      `Target repo: ${job.targetRepo ?? 'workspace'} (${job.repoMode})\n` +
      `Pull request: ${prText}${attachmentNote}`
    );
  }

  if (
    q.includes('spec') ||
    q.includes('plan') ||
    q.includes('arch') ||
    q.includes('figma') ||
    q.includes('design')
  ) {
    const lines: string[] = [];
    if (structured.spec) {
      lines.push(
        `Spec: ${structured.spec.title} (${structured.spec.acceptanceCriteria.length} acceptance criteria)`,
      );
    }
    if (structured.architecture) {
      lines.push(
        `Architecture: ${structured.architecture.modules.length} module(s), ${structured.architecture.risks.length} noted risk(s)`,
      );
    }
    if (structured.designBrief) {
      lines.push(
        `Figma Design Brief: ${structured.designBrief.screens.length} screen(s), ${structured.designBrief.components.length} component(s)`,
      );
    }
    if (lines.length === 0) {
      return `Plan & design artifacts have not been generated yet for ${job.id}.${attachmentNote}`;
    }
    return `${lines.join('\n')}${attachmentNote}`;
  }

  const checkpointNote = job.pendingCheckpoint
    ? ` Paused for "${job.pendingCheckpoint}" approval.`
    : '';
  const modeNote = !interactiveEnabled
    ? '\n(Read-only mode — set GITHUB_TOKEN for live mutations, or ask "help" for commands.)'
    : !WAITING_STAGES.has(job.stage)
      ? `\n(Ask "checks", "reviews", "pr", "cost", or "help" anytime.)`
      : '';

  return `${job.id} is in stage "${job.stage}" (round ${job.round}/${job.roundLimit}, spend ${formatCurrency(job.costUsd)}).${checkpointNote}${modeNote}${attachmentNote}`;
}

function getApprovalMeta(detail: JobDetailResponse) {
  const { job, structured, events } = detail;
  const checkpoint = job.pendingCheckpoint ?? 'escalation';

  if (checkpoint === 'delivery') {
    return {
      toolName: job.prNumber ? `github.mergePullRequest (#${job.prNumber})` : 'factory.deliver',
      category: 'github' as const,
      title: job.prNumber ? `Merge PR #${job.prNumber} and deliver?` : 'Approve final delivery?',
      description:
        structured.decision?.humanQuestion ??
        `${events.length} background steps completed on ${job.branch}.`,
      icon: <GitPullRequest className="h-3.5 w-3.5" />,
    };
  }

  if (checkpoint === 'plan') {
    return {
      toolName: 'factory.startBuilder',
      category: 'git' as const,
      title: 'Approve plan & start building?',
      description:
        structured.spec?.title
          ? `${structured.spec.title} — spec & architecture ready in the background.`
          : 'Specification and architecture are ready to implement.',
      icon: <Layers className="h-3.5 w-3.5" />,
    };
  }

  return {
    toolName: 'factory.continueEscalation',
    category: 'gate' as const,
    title: 'Continue after escalation?',
    description:
      structured.decision?.humanQuestion ??
      structured.decision?.rationale ??
      'Ghost paused for your approval before running the next step.',
    icon: <Terminal className="h-3.5 w-3.5" />,
  };
}

function loadStoredReactions(storageKey: string): ReactionMap {
  try {
    const raw = window.localStorage.getItem(storageKey);
    return raw ? (JSON.parse(raw) as ReactionMap) : {};
  } catch {
    return {};
  }
}

export function OrchestratorChatFloat({
  detail,
  activeCount,
  attentionCount,
  interactiveEnabled,
  actionBusy,
  onDecision,
  onOpenSubmit,
  figmaProposals = [],
  onApproveFigmaProposal,
  onDismissFigmaProposal,
}: OrchestratorChatFloatProps) {
  const [open, setOpen] = React.useState(false);
  const reduced = useReducedMotion();
  const threadRef = React.useRef<ChatThreadHandle>(null);

  const job = detail?.job ?? null;
  const jobKey = job?.id ?? 'no-job';
  const isWaiting = Boolean(job && WAITING_STAGES.has(job.stage));
  const isRunning = Boolean(job && ACTIVE_STAGES.has(job.stage));
  const canSendFeedback =
    Boolean(job) &&
    interactiveEnabled &&
    (job!.stage === 'needs_human' || job!.stage === 'awaiting_approval');

  const checkpointKey = job
    ? `${job.id}:${job.round}:${job.pendingCheckpoint ?? job.stage}`
    : 'none';

  const botState: 'default' | 'working' | 'sleeping' =
    isRunning || activeCount > 0 ? 'working' : 'default';

  const [localTurnsByJob, setLocalTurnsByJob] = React.useState<Record<string, LocalTurn[]>>({});
  const [resolutionByJob, setResolutionByJob] = React.useState<Record<string, ApprovalResolution>>(
    {},
  );
  const [ghostTyping, setGhostTyping] = React.useState(false);
  const rotatingGhostStatus = useRotatingStatus(
    ghostTyping ? 'thinking' : job?.stage,
    ghostTyping || isRunning || isWaiting,
    2500,
  );
  const [reactionsByMsg, setReactionsByMsg] = React.useState<ReactionMap>(() =>
    loadStoredReactions(`ricstack:ghost-reactions:${jobKey}`),
  );
  const objectUrlsRef = React.useRef<string[]>([]);
  const localCounterRef = React.useRef(0);

  React.useEffect(() => {
    setReactionsByMsg(loadStoredReactions(`ricstack:ghost-reactions:${jobKey}`));
  }, [jobKey]);

  React.useEffect(() => {
    return () => {
      for (const url of objectUrlsRef.current) {
        URL.revokeObjectURL(url);
      }
      objectUrlsRef.current = [];
    };
  }, []);

  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    const frame = requestAnimationFrame(() => {
      threadRef.current?.scrollToBottom(false);
    });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      cancelAnimationFrame(frame);
    };
  }, [open]);

  const participants: ChatParticipant[] = React.useMemo(
    () => [
      { id: 'me', name: job?.requesterEmail ?? 'You' },
      { id: 'ghost', name: 'Ghost', avatar: GHOST_AVATAR_URL },
    ],
    [job?.requesterEmail],
  );

  // Underground pipeline events (intake/design/spec/build/gate/review) stay hidden from the chat!
  // Only human turns & direct Ghost conversation appear in the thread.
  const messages: ChatMessage[] = React.useMemo(() => {
    const base: ChatMessage[] = [];

    if (detail && job) {
      const promptBody = job.ideaPrompt
        ? `${job.issueTitle}\n\n${job.ideaPrompt}`
        : job.issueTitle;
      base.push({
        id: `job-prompt-${job.id}`,
        authorId: 'me',
        text: promptBody,
        createdAt: job.startedAt,
        status: 'read',
      });

      // Only show a single clean status reply when NOT awaiting approval (when awaiting approval,
      // underground steps stay hidden and the shadcn Confirmation card handles the decision!)
      if (!isWaiting) {
        const latestEvent = detail.events[detail.events.length - 1];
        base.push({
          id: `job-summary-${job.id}-${job.stage}-${job.round}`,
          authorId: 'ghost',
          text:
            job.stage === 'merged'
              ? `Delivered ${job.issueTitle}${job.prNumber ? ` via PR #${job.prNumber}` : ''}.`
              : job.stage === 'rejected'
                ? `Stopped ${job.id}.${job.errorMessage ? ` ${job.errorMessage}` : ''}`
                : latestEvent
                  ? `Working in the background (${job.stage}, round ${job.round}/${job.roundLimit}).`
                  : `Pipeline is running in stage "${job.stage}".`,
          createdAt: latestEvent?.createdAt ?? job.updatedAt,
        });
      }

      // Persisted human feedback turns
      detail.structured.feedbackFiles.forEach((fb, idx) => {
        base.push({
          id: `job-fb-${job.id}-${fb.name}`,
          authorId: 'me',
          text: fb.content.trim(),
          createdAt: new Date(
            Date.parse(job.updatedAt) - (detail.structured.feedbackFiles.length - idx) * 1000,
          ),
          status: 'read',
        });
      });
    } else {
      base.push({
        id: 'ghost-welcome',
        authorId: 'ghost',
        text: 'Ready to coordinate autonomous builds. Select a job from the Queue drawer or submit a New Idea to get started.',
        createdAt: new Date(),
      });
    }

    const localTurns = localTurnsByJob[jobKey] ?? [];
    const combined = [...base, ...localTurns];

    return combined.map((msg) => {
      const rx = reactionsByMsg[msg.id];
      return rx && rx.length > 0 ? { ...msg, reactions: rx } : msg;
    });
  }, [detail, job, isWaiting, localTurnsByJob, jobKey, reactionsByMsg]);

  const readBy = React.useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.authorId === 'me' && m.status !== 'sending' && m.status !== 'failed') {
        return { ghost: m.id };
      }
    }
    return undefined;
  }, [messages]);

  const handleReact = React.useCallback(
    (messageId: string, emoji: string) => {
      setReactionsByMsg((prev) => {
        const list = [...(prev[messageId] ?? [])];
        const idx = list.findIndex((r) => r.emoji === emoji);
        const existing = list[idx];
        if (!existing) {
          list.push({ emoji, count: 1, mine: true });
        } else if (existing.mine) {
          list[idx] = { ...existing, count: existing.count - 1, mine: false };
        } else {
          list[idx] = { ...existing, count: existing.count + 1, mine: true };
        }
        const cleaned = list.filter((r) => r.count > 0);
        const next = { ...prev, [messageId]: cleaned };
        try {
          window.localStorage.setItem(`ricstack:ghost-reactions:${jobKey}`, JSON.stringify(next));
        } catch {
          // Ignore storage quota errors
        }
        return next;
      });
    },
    [jobKey],
  );

  const appendTurn = React.useCallback((key: string, turn: LocalTurn) => {
    setLocalTurnsByJob((prev) => ({
      ...prev,
      [key]: [...(prev[key] ?? []), turn],
    }));
  }, []);

  const updateTurnStatus = React.useCallback(
    (key: string, msgId: string, status: ChatMessage['status']) => {
      setLocalTurnsByJob((prev) => ({
        ...prev,
        [key]: (prev[key] ?? []).map((t) => (t.id === msgId ? { ...t, status } : t)),
      }));
    },
    [],
  );

  const createAttachments = React.useCallback((files: File[]): ChatAttachment[] => {
    return files.map((file, idx) => {
      const url = URL.createObjectURL(file);
      objectUrlsRef.current.push(url);
      return {
        id: `att-${Date.now()}-${++localCounterRef.current}-${idx}`,
        name: file.webkitRelativePath || file.name,
        size: file.size,
        kind: file.type.startsWith('image/') ? 'image' : 'file',
        url,
      };
    });
  }, []);

  const submitLiveFeedback = React.useCallback(
    async (key: string, msgId: string, draft: ChatDraft) => {
      setGhostTyping(true);
      try {
        const payload = await formatFeedbackPayload(draft);
        await onDecision('changes', payload || 'Requested changes via Ghost chat');
        updateTurnStatus(key, msgId, 'sent');
      } catch {
        updateTurnStatus(key, msgId, 'failed');
      } finally {
        setGhostTyping(false);
      }
    },
    [onDecision, updateTurnStatus],
  );

  const handleSend = React.useCallback(
    async (draft: ChatDraft) => {
      const msgId = `local-me-${Date.now()}-${++localCounterRef.current}`;
      const attachments = createAttachments(draft.files);

      if (canSendFeedback) {
        appendTurn(jobKey, {
          id: msgId,
          authorId: 'me',
          text: draft.text || undefined,
          attachments: attachments.length > 0 ? attachments : undefined,
          createdAt: new Date(),
          status: 'sending',
          retryDraft: draft,
        });
        await submitLiveFeedback(jobKey, msgId, draft);
        return;
      }

      appendTurn(jobKey, {
        id: msgId,
        authorId: 'me',
        text: draft.text || undefined,
        attachments: attachments.length > 0 ? attachments : undefined,
        createdAt: new Date(),
        status: 'delivered',
      });

      setGhostTyping(true);
      window.setTimeout(
        () => {
          const replyText = buildDeterministicGhostReply(
            draft.text,
            draft.files,
            detail,
            interactiveEnabled,
          );
          appendTurn(jobKey, {
            id: `local-ghost-${Date.now()}-${++localCounterRef.current}`,
            authorId: 'ghost',
            text: replyText,
            createdAt: new Date(),
          });
          setGhostTyping(false);
        },
        reduced ? 0 : 280,
      );
    },
    [
      appendTurn,
      canSendFeedback,
      createAttachments,
      detail,
      interactiveEnabled,
      jobKey,
      reduced,
      submitLiveFeedback,
    ],
  );

  const handleRetry = React.useCallback(
    (messageId: string) => {
      const turns = localTurnsByJob[jobKey] ?? [];
      const failed = turns.find((t) => t.id === messageId);
      if (!failed?.retryDraft) return;
      updateTurnStatus(jobKey, messageId, 'sending');
      void submitLiveFeedback(jobKey, messageId, failed.retryDraft);
    },
    [jobKey, localTurnsByJob, submitLiveFeedback, updateTurnStatus],
  );

  const approvalMeta = React.useMemo(
    () => (detail ? getApprovalMeta(detail) : null),
    [detail],
  );

  const currentResolution = resolutionByJob[jobKey];
  const isResolvedForCurrentCheckpoint =
    currentResolution?.checkpointKey === checkpointKey;

  const handleConfirmationAnswer = React.useCallback(
    async (approved: boolean) => {
      if (!detail || !job || !approvalMeta) return;
      const now = new Date().toISOString();

      if (!interactiveEnabled) {
        setResolutionByJob((prev) => ({
          ...prev,
          [jobKey]: {
            checkpointKey,
            approved,
            state: approved ? 'output-available' : 'output-denied',
            outputSummary: approved
              ? 'Read-only preview — set GITHUB_TOKEN to execute live.'
              : 'output-denied',
            timestamp: now,
          },
        }));
        appendTurn(jobKey, {
          id: `local-ghost-approval-${Date.now()}-${++localCounterRef.current}`,
          authorId: 'ghost',
          text: approved
            ? `Recorded approval preview for "${approvalMeta.title}" (connect GITHUB_TOKEN to run live).`
            : `Okay, I held off on "${approvalMeta.title}".`,
          createdAt: now,
        });
        return;
      }

      setGhostTyping(true);
      try {
        await onDecision(
          approved ? 'approve' : 'reject',
          approved ? 'Approved via Ghost Chat' : 'Denied via Ghost Chat',
        );
        setResolutionByJob((prev) => ({
          ...prev,
          [jobKey]: {
            checkpointKey,
            approved,
            state: approved ? 'output-available' : 'output-denied',
            outputSummary: approved
              ? `Approved — continuing pipeline for ${job.id}.`
              : 'output-denied',
            timestamp: now,
          },
        }));
        appendTurn(jobKey, {
          id: `local-ghost-approval-${Date.now()}-${++localCounterRef.current}`,
          authorId: 'ghost',
          text: approved
            ? `Approved. Continuing "${approvalMeta.toolName}" in the background.`
            : `Okay, I cancelled "${approvalMeta.toolName}" and left everything in place.`,
          createdAt: now,
        });
      } finally {
        setGhostTyping(false);
      }
    },
    [
      appendTurn,
      approvalMeta,
      checkpointKey,
      detail,
      interactiveEnabled,
      job,
      jobKey,
      onDecision,
    ],
  );

  const approvalObj: ToolApproval = {
    id: checkpointKey,
    approved: isResolvedForCurrentCheckpoint ? currentResolution.approved : undefined,
  };
  const approvalState: ToolApprovalState = isResolvedForCurrentCheckpoint
    ? currentResolution.state
    : 'approval-requested';

  const hiddenBackgroundSteps = React.useMemo(
    () =>
      detail
        ? detail.events.map((ev) => `[${ev.stage} r${ev.round}] ${ev.message}`).join('\n')
        : undefined,
    [detail],
  );

  return (
    <>
      <AnimatePresence>
        {open && (
          <motion.div
            key="ghost-chat-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
          >
            <motion.section
              role="dialog"
              aria-modal="true"
              aria-label="Chat with Ghost"
              onClick={(e) => e.stopPropagation()}
              initial={reduced ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.96 }}
              animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
              exit={reduced ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.97 }}
              transition={
                reduced
                  ? { duration: 0.12 }
                  : { type: 'spring', visualDuration: 0.24, bounce: 0.08 }
              }
              className="flex h-[min(84vh,680px)] w-[min(94vw,760px)] flex-col overflow-hidden rounded-2xl border border-border-strong bg-popover text-popover-foreground shadow-2xl"
            >
              {/* Ghost Header */}
              <div className="flex shrink-0 items-center justify-between gap-2.5 border-b border-border bg-surface px-4 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                  <BotAvatar type="ghost" size={34} state={botState} />
                  <span className="truncate text-sm font-semibold text-foreground">Ghost</span>
                  {(ghostTyping || isRunning || isWaiting) && (
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background/80 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground">
                      <AgentOrb
                        state={ghostTyping ? 'weaving' : stageToOrbState(job?.stage)}
                        orbSize={20}
                        active
                      />
                      <Swap id={rotatingGhostStatus}>
                        <span>{rotatingGhostStatus}</span>
                      </Swap>
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  {!interactiveEnabled && job && (
                    <Badge variant="outline" className="font-mono text-[10px]">
                      read-only
                    </Badge>
                  )}
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Close Ghost chat"
                    className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

            {/* Quick Submit Bar if no job exists */}
            {!detail && (
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface/60 px-3.5 py-2">
                <span className="text-[11px] text-muted-foreground">Launch a new build run</span>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    setOpen(false);
                    onOpenSubmit();
                  }}
                >
                  <Plus className="h-3.5 w-3.5" />
                  New Idea
                </Button>
              </div>
            )}

            {/* Pending Figma Design-Change Proposals -> shadcn Base UI Confirmation */}
            {figmaProposals.length > 0 && (
              <div className="shrink-0 space-y-2 border-b border-border bg-surface/50 px-3 py-2.5">
                {figmaProposals.slice(0, 2).map((proposal) => (
                  <ToolConfirmation
                    key={proposal.id}
                    approval={{ id: proposal.id, approved: undefined }}
                    state="approval-requested"
                    icon={<Figma className="h-4 w-4" />}
                  >
                    <ConfirmationTitle
                      description={
                        proposal.summary.join(' · ') ||
                        'Changes detected in your watched Figma design file.'
                      }
                    >
                      {proposal.title} — implement in repo?
                    </ConfirmationTitle>
                    <ConfirmationRequest>
                      <ConfirmationActions>
                        <ConfirmationAction
                          variant="outline"
                          disabled={actionBusy}
                          onClick={() => void onDismissFigmaProposal?.(proposal.id)}
                        >
                          Dismiss
                        </ConfirmationAction>
                        <ConfirmationAction
                          disabled={actionBusy}
                          onClick={() => void onApproveFigmaProposal?.(proposal.id)}
                        >
                          Approve
                        </ConfirmationAction>
                      </ConfirmationActions>
                    </ConfirmationRequest>
                  </ToolConfirmation>
                ))}
              </div>
            )}

            {/* Approval Surface: replaces noisy underground steps with shadcn Confirmation -> becomes a Tool line once answered */}
            {detail && approvalMeta && (isWaiting || isResolvedForCurrentCheckpoint) && (
              <div className="shrink-0 border-b border-border bg-surface/50 px-3 py-2.5">
                <AnimatePresence mode="wait" initial={false}>
                  {approvalState === 'approval-requested' ? (
                    <motion.div
                      key="confirmation"
                      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
                      transition={{ duration: 0.16 }}
                    >
                      <ToolConfirmation
                        approval={approvalObj}
                        state={approvalState}
                        icon={approvalMeta.icon}
                      >
                        <ConfirmationTitle description={approvalMeta.description}>
                          {approvalMeta.title}
                        </ConfirmationTitle>
                        <ConfirmationRequest>
                          <ConfirmationActions>
                            <ConfirmationAction
                              variant="outline"
                              disabled={actionBusy}
                              onClick={() => void handleConfirmationAnswer(false)}
                            >
                              Deny
                            </ConfirmationAction>
                            <ConfirmationAction
                              disabled={actionBusy}
                              onClick={() => void handleConfirmationAnswer(true)}
                            >
                              Approve
                            </ConfirmationAction>
                          </ConfirmationActions>
                        </ConfirmationRequest>
                      </ToolConfirmation>
                    </motion.div>
                  ) : (
                    <motion.div
                      key="tool-line"
                      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 6 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.16 }}
                    >
                      <Tool
                        name={approvalMeta.toolName}
                        category={approvalMeta.category}
                        status={currentResolution?.approved ? 'success' : 'error'}
                        inputSummary={approvalMeta.title}
                        outputSummary={currentResolution?.outputSummary ?? 'output-denied'}
                        payload={hiddenBackgroundSteps}
                        timestamp={currentResolution?.timestamp}
                      />
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            )}

            {/* Live Thinking / Working Hero Orb Banner (size 64) when Ghost is actively working */}
            <AnimatePresence initial={false}>
              {(isRunning || ghostTyping) && (
                <motion.div
                  key="ghost-thinking-orb-banner"
                  initial={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                  animate={reduced ? { opacity: 1 } : { opacity: 1, height: 'auto' }}
                  exit={reduced ? { opacity: 0 } : { opacity: 0, height: 0 }}
                  transition={{ duration: 0.2 }}
                  className="shrink-0 overflow-hidden border-b border-border bg-surface/65"
                >
                  <div className="flex items-center gap-4 px-4 py-3">
                    <AgentOrb
                      state={ghostTyping ? 'weaving' : stageToOrbState(job?.stage)}
                      orbSize={64}
                      active
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-foreground">
                        <Swap id={rotatingGhostStatus}>
                          <span>{rotatingGhostStatus}</span>
                        </Swap>
                      </div>
                      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        {job
                          ? `${job.issueTitle} · round ${job.round}/${job.roundLimit}`
                          : 'Coordinating autonomous agents'}
                      </p>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Arc UI ChatThread */}
            <div className="min-h-0 flex-1">
              <ChatThread
                ref={threadRef}
                participants={participants}
                currentUserId="me"
                messages={messages}
                typing={isRunning || ghostTyping ? ['ghost'] : []}
                readBy={readBy}
                onSend={handleSend}
                onReact={handleReact}
                onRetry={handleRetry}
                allowAttachments
                label="Ghost conversation"
                placeholder={
                  canSendFeedback
                    ? 'Message Ghost or attach context for Builder...'
                    : 'Ask Ghost (status, checks, reviews, pr, cost, help)...'
                }
              />
            </div>
            </motion.section>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Floating Bottom-Right Ghost BotAvatar Trigger Button */}
      <div className="fixed bottom-5 right-5 z-40">
        <motion.button
          type="button"
          onClick={() => setOpen((v) => !v)}
          whileHover={reduced ? undefined : { scale: 1.05, y: -3 }}
          whileTap={reduced ? undefined : { scale: 0.95 }}
          aria-label={open ? 'Close Ghost chat' : 'Chat with Ghost'}
          aria-expanded={open}
          title="Chat with Ghost"
          className={cn(
            'group relative inline-flex items-center justify-center bg-transparent border-0 p-0 shadow-none transition-transform cursor-pointer',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 focus-visible:rounded-2xl',
          )}
        >
          <BotAvatar type="ghost" size={76} state={botState} />

          {/* Live attention / running indicator */}
          {attentionCount > 0 ? (
            <span className="absolute right-1 top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-amber-500 px-1 font-mono text-[10px] font-bold leading-none text-zinc-950 shadow-sm ring-2 ring-background">
              {attentionCount > 9 ? '9+' : attentionCount}
            </span>
          ) : activeCount > 0 ? (
            <span className="absolute right-1.5 top-1.5 flex h-3.5 w-3.5">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
              <span className="relative inline-flex h-3.5 w-3.5 rounded-full bg-primary ring-2 ring-background" />
            </span>
          ) : null}
        </motion.button>
      </div>
    </>
  );
}
