import * as React from 'react';
import { BotAvatar } from 'bot-avatars';
import { Figma, GitPullRequest, Layers, Plus, RotateCw, Terminal, X } from '@/components/icons';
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
import { api } from '@/lib/api';
import { humanErrorSummary, humanStageName } from '@/lib/humanize';
import { notify } from '@/lib/toast';
import {
  ACTIVE_STAGES,
  WAITING_STAGES,
  type FigmaChangeProposal,
  type GhostSuggestedAction,
  type JobDetailResponse,
} from '@/lib/types';
import { cn } from '@/lib/utils';

export interface OrchestratorChatFloatProps {
  detail: JobDetailResponse | null;
  activeCount: number;
  attentionCount: number;
  interactiveEnabled: boolean;
  actionBusy: boolean;
  onDecision: (decision: 'approve' | 'changes' | 'reject', comment: string) => Promise<void>;
  onOpenSubmit: () => void;
  onQuickSubmitFeature?: (payload: { title: string; idea: string }) => Promise<void>;
  onRetryJob?: (jobId: string) => Promise<void>;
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

async function formatAttachmentContext(draft: ChatDraft): Promise<string> {
  const parts: string[] = [];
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

function loadStoredTurns(storageKey: string): LocalTurn[] {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as Array<{
      id: string;
      authorId: string;
      text?: string;
      createdAt: string;
      status?: ChatMessage['status'];
    }>;
    return Array.isArray(parsed)
      ? parsed.map((t) => ({
          id: t.id,
          authorId: t.authorId,
          text: t.text,
          createdAt: t.createdAt,
          status: t.status,
        }))
      : [];
  } catch {
    return [];
  }
}

function saveStoredTurns(storageKey: string, turns: LocalTurn[]): void {
  try {
    const serializable = turns.slice(-40).map((t) => ({
      id: t.id,
      authorId: t.authorId,
      text: t.text,
      createdAt:
        typeof t.createdAt === 'string'
          ? t.createdAt
          : t.createdAt instanceof Date
            ? t.createdAt.toISOString()
            : new Date(t.createdAt).toISOString(),
      status: t.status === 'sending' ? 'sent' : t.status,
    }));
    window.localStorage.setItem(storageKey, JSON.stringify(serializable));
  } catch {
    // ignore storage errors
  }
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
  onQuickSubmitFeature,
  onRetryJob,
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

  const checkpointKey = job
    ? `${job.id}:${job.round}:${job.pendingCheckpoint ?? job.stage}`
    : 'none';

  const botState: 'default' | 'working' | 'sleeping' =
    isRunning || activeCount > 0 ? 'working' : 'default';

  const [localTurnsByJob, setLocalTurnsByJob] = React.useState<Record<string, LocalTurn[]>>(() => ({
    [jobKey]: loadStoredTurns(`ricstack:ghost-chat:${jobKey}`),
  }));
  const [pendingActionByJob, setPendingActionByJob] = React.useState<
    Record<string, GhostSuggestedAction | null>
  >({});
  const [suggestedBusy, setSuggestedBusy] = React.useState(false);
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
    setLocalTurnsByJob((prev) =>
      prev[jobKey] !== undefined
        ? prev
        : { ...prev, [jobKey]: loadStoredTurns(`ricstack:ghost-chat:${jobKey}`) },
    );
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

      // Show a warm human summary when NOT awaiting approval (when awaiting approval,
      // underground steps stay hidden and the Confirmation card handles the decision!)
      if (!isWaiting) {
        const latestEvent = detail.events[detail.events.length - 1];
        const errInfo = job.errorMessage ? humanErrorSummary(job.errorMessage) : null;
        base.push({
          id: `job-summary-${job.id}-${job.stage}-${job.round}`,
          authorId: 'ghost',
          text:
            job.stage === 'merged'
              ? `All done! "${job.issueTitle}" has been shipped${job.prNumber ? ` (PR #${job.prNumber})` : ''}. Ask me anything or tell me what we should build next.`
              : job.stage === 'rejected'
                ? `I stopped work on "${job.issueTitle}".${errInfo ? ` ${errInfo.headline}` : ''} Let me know if you want to try a different direction.`
                : errInfo
                  ? `Paused during ${humanStageName(job.stage)} — ${errInfo.headline}${errInfo.suggestion ? ` ${errInfo.suggestion}` : ''}`
                  : `I'm currently handling ${humanStageName(job.stage).toLowerCase()} for "${job.issueTitle}". Chat with me anytime if you have questions or want to brainstorm the next feature!`,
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
        text: "Hey! I'm Ghost. Tell me what feature you'd like to build, ask questions about your project, or pick a task from the queue — I'm here to chat and help ship.",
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
    setLocalTurnsByJob((prev) => {
      const nextList = [...(prev[key] ?? []), turn];
      saveStoredTurns(`ricstack:ghost-chat:${key}`, nextList);
      return { ...prev, [key]: nextList };
    });
  }, []);

  const updateTurnStatus = React.useCallback(
    (key: string, msgId: string, status: ChatMessage['status']) => {
      setLocalTurnsByJob((prev) => {
        const nextList = (prev[key] ?? []).map((t) => (t.id === msgId ? { ...t, status } : t));
        saveStoredTurns(`ricstack:ghost-chat:${key}`, nextList);
        return { ...prev, [key]: nextList };
      });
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

  const sendGhostConversationTurn = React.useCallback(
    async (key: string, msgId: string, draft: ChatDraft, priorMessages: ChatMessage[]) => {
      setGhostTyping(true);
      try {
        const attachmentContext = await formatAttachmentContext(draft);
        const history = priorMessages
          .filter((m) => typeof m.text === 'string' && m.text.trim().length > 0)
          .slice(-10)
          .map((m) => ({
            role: (m.authorId === 'me' ? 'user' : 'assistant') as 'user' | 'assistant',
            text: m.text!.trim(),
          }));

        const res = await api.chatWithGhost({
          message: draft.text.trim() || 'I attached a file for you to look at.',
          history,
          jobId: job?.id ?? null,
          ...(attachmentContext ? { attachmentContext } : {}),
        });

        updateTurnStatus(key, msgId, 'read');
        appendTurn(key, {
          id: `local-ghost-${Date.now()}-${++localCounterRef.current}`,
          authorId: 'ghost',
          text: res.reply,
          createdAt: new Date(),
        });
        setPendingActionByJob((prev) => ({
          ...prev,
          [key]: res.suggestedAction && res.suggestedAction.type !== 'none' ? res.suggestedAction : null,
        }));
      } catch (err) {
        updateTurnStatus(key, msgId, 'failed');
        appendTurn(key, {
          id: `local-ghost-err-${Date.now()}-${++localCounterRef.current}`,
          authorId: 'ghost',
          text: `Sorry, I couldn't get a reply through right now (${(err as Error).message}). Try sending that again!`,
          createdAt: new Date(),
        });
      } finally {
        setGhostTyping(false);
      }
    },
    [appendTurn, job?.id, updateTurnStatus],
  );

  const handleSend = React.useCallback(
    async (draft: ChatDraft) => {
      const msgId = `local-me-${Date.now()}-${++localCounterRef.current}`;
      const attachments = createAttachments(draft.files);
      const snapshotHistory = [...messages];

      appendTurn(jobKey, {
        id: msgId,
        authorId: 'me',
        text: draft.text || undefined,
        attachments: attachments.length > 0 ? attachments : undefined,
        createdAt: new Date(),
        status: 'sending',
        retryDraft: draft,
      });

      await sendGhostConversationTurn(jobKey, msgId, draft, snapshotHistory);
    },
    [appendTurn, createAttachments, jobKey, messages, sendGhostConversationTurn],
  );

  const handleRetry = React.useCallback(
    (messageId: string) => {
      const turns = localTurnsByJob[jobKey] ?? [];
      const failed = turns.find((t) => t.id === messageId);
      if (!failed?.retryDraft) return;
      updateTurnStatus(jobKey, messageId, 'sending');
      void sendGhostConversationTurn(jobKey, messageId, failed.retryDraft, messages);
    },
    [jobKey, localTurnsByJob, messages, sendGhostConversationTurn, updateTurnStatus],
  );

  const activeSuggestedAction = pendingActionByJob[jobKey] ?? null;

  const handleRunSuggestedAction = React.useCallback(async () => {
    if (!activeSuggestedAction) return;
    setSuggestedBusy(true);
    try {
      if (activeSuggestedAction.type === 'create_feature') {
        if (onQuickSubmitFeature && activeSuggestedAction.title && activeSuggestedAction.idea) {
          await onQuickSubmitFeature({
            title: activeSuggestedAction.title,
            idea: activeSuggestedAction.idea,
          });
          setPendingActionByJob((prev) => ({ ...prev, [jobKey]: null }));
          appendTurn(jobKey, {
            id: `local-ghost-act-${Date.now()}-${++localCounterRef.current}`,
            authorId: 'ghost',
            text: `On it! I've kicked off "${activeSuggestedAction.title}" — you can watch the team work on it right behind this window.`,
            createdAt: new Date(),
          });
        } else {
          onOpenSubmit();
          setPendingActionByJob((prev) => ({ ...prev, [jobKey]: null }));
        }
      } else if (activeSuggestedAction.type === 'retry_stage' && job && onRetryJob) {
        await onRetryJob(job.id);
        setPendingActionByJob((prev) => ({ ...prev, [jobKey]: null }));
        appendTurn(jobKey, {
          id: `local-ghost-act-${Date.now()}-${++localCounterRef.current}`,
          authorId: 'ghost',
          text: `Retrying ${humanStageName(job.stage).toLowerCase()} now!`,
          createdAt: new Date(),
        });
      } else if (activeSuggestedAction.type === 'request_changes' && job) {
        await onDecision(
          'changes',
          activeSuggestedAction.feedback || 'Requested changes via Ghost chat',
        );
        setPendingActionByJob((prev) => ({ ...prev, [jobKey]: null }));
        appendTurn(jobKey, {
          id: `local-ghost-act-${Date.now()}-${++localCounterRef.current}`,
          authorId: 'ghost',
          text: 'Got it — I sent your revision notes over to the Builder and started a fresh pass.',
          createdAt: new Date(),
        });
      }
    } catch (err) {
      notify.error('Action failed', (err as Error).message);
    } finally {
      setSuggestedBusy(false);
    }
  }, [
    activeSuggestedAction,
    appendTurn,
    job,
    jobKey,
    onDecision,
    onOpenSubmit,
    onQuickSubmitFeature,
    onRetryJob,
  ]);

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
                  {(localTurnsByJob[jobKey]?.length ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setLocalTurnsByJob((prev) => {
                          saveStoredTurns(`ricstack:ghost-chat:${jobKey}`, []);
                          return { ...prev, [jobKey]: [] };
                        });
                        setPendingActionByJob((prev) => ({ ...prev, [jobKey]: null }));
                      }}
                      title="Start fresh chat"
                      className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground cursor-pointer"
                    >
                      <RotateCw className="h-3 w-3" />
                      Clear
                    </button>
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
                          ? `${job.issueTitle} · ${humanStageName(job.stage)}`
                          : 'Your project lead is ready to chat'}
                      </p>
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* One-click Suggested Action Card from Ghost's latest reply */}
            {activeSuggestedAction && activeSuggestedAction.type !== 'none' && (
              <div className="shrink-0 border-b border-border bg-surface/80 px-4 py-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border-strong bg-background/90 px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-foreground">
                      {activeSuggestedAction.title ??
                        activeSuggestedAction.label ??
                        'Ready when you are'}
                    </div>
                    {(activeSuggestedAction.idea || activeSuggestedAction.feedback) && (
                      <p className="line-clamp-2 text-[11px] text-muted-foreground">
                        {activeSuggestedAction.idea ?? activeSuggestedAction.feedback}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={suggestedBusy}
                      onClick={() =>
                        setPendingActionByJob((prev) => ({ ...prev, [jobKey]: null }))
                      }
                    >
                      Not now
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      disabled={suggestedBusy || actionBusy}
                      onClick={() => void handleRunSuggestedAction()}
                    >
                      {suggestedBusy
                        ? 'Starting...'
                        : activeSuggestedAction.label ??
                          (activeSuggestedAction.type === 'create_feature'
                            ? 'Start Building'
                            : activeSuggestedAction.type === 'retry_stage'
                              ? 'Retry Now'
                              : 'Send Revision')}
                    </Button>
                  </div>
                </div>
              </div>
            )}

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
                placeholder="Chat with Ghost — ask anything or describe a feature to build..."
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
