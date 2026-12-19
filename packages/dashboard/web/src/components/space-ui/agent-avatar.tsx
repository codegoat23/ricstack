import * as React from 'react';
import { Squishmoji, type SquishmojiProps } from '@usespaceui/squishmoji/react';
import type { JobStage } from '@/lib/types';
import { cn } from '@/lib/utils';

type Shape = NonNullable<SquishmojiProps['shape']>;
type Bg = NonNullable<SquishmojiProps['backgroundStyle']>;
type Expression = NonNullable<SquishmojiProps['expression']>;

interface AgentPersona {
  seed: string;
  label: string;
  shape: Shape;
  backgroundStyle: Bg;
}

const AGENT_PERSONAS: Record<string, AgentPersona> = {
  intake: {
    seed: 'ricstack-agent-intake',
    label: 'Intake Agent',
    shape: 'squircle',
    backgroundStyle: 'taygeta',
  },
  'design-inspector': {
    seed: 'ricstack-agent-figma',
    label: 'Design Inspector',
    shape: 'star',
    backgroundStyle: 'maia',
  },
  spec: {
    seed: 'ricstack-agent-spec',
    label: 'Spec Writer',
    shape: 'pentagon',
    backgroundStyle: 'alcyone',
  },
  architect: {
    seed: 'ricstack-agent-architect',
    label: 'System Architect',
    shape: 'hexagon',
    backgroundStyle: 'merope',
  },
  builder: {
    seed: 'ricstack-agent-builder',
    label: 'Builder Agent',
    shape: 'bot',
    backgroundStyle: 'celaeno',
  },
  'reviewer-code': {
    seed: 'ricstack-agent-reviewer-code',
    label: 'Code Reviewer',
    shape: 'mecha',
    backgroundStyle: 'taygeta',
  },
  'reviewer-ux': {
    seed: 'ricstack-agent-reviewer-ux',
    label: 'UX Reviewer',
    shape: 'pebble',
    backgroundStyle: 'maia',
  },
  'reviewer-ui': {
    seed: 'ricstack-agent-reviewer-ui',
    label: 'UI Reviewer',
    shape: 'circle',
    backgroundStyle: 'celaeno',
  },
  'reviewer-security': {
    seed: 'ricstack-agent-reviewer-security',
    label: 'Security Reviewer',
    shape: 'octagon',
    backgroundStyle: 'merope',
  },
  approver: {
    seed: 'ricstack-agent-approver',
    label: 'Approver Agent',
    shape: 'ufo',
    backgroundStyle: 'alcyone',
  },
  orchestrator: {
    seed: 'ricstack-orchestrator',
    label: 'Ghost',
    shape: 'bot',
    backgroundStyle: 'taygeta',
  },
};

export function stageToAgentRole(stage: JobStage): string {
  switch (stage) {
    case 'intake':
    case 'needs_info':
      return 'intake';
    case 'design_inspect':
      return 'design-inspector';
    case 'spec':
      return 'spec';
    case 'architect':
      return 'architect';
    case 'build':
      return 'builder';
    case 'review':
      return 'reviewer-code';
    case 'approve':
    case 'awaiting_approval':
    case 'needs_human':
      return 'approver';
    default:
      return 'orchestrator';
  }
}

export type AgentAvatarStatus = 'running' | 'passed' | 'waiting' | 'changes' | 'failed' | 'idle';

function statusToExpression(status: AgentAvatarStatus): Expression {
  switch (status) {
    case 'running':
      return 'determined';
    case 'passed':
      return 'proud';
    case 'waiting':
      return 'attentive';
    case 'changes':
      return 'suspicious';
    case 'failed':
      return 'doubtful';
    default:
      return 'neutral';
  }
}

export interface AgentAvatarProps {
  role: string;
  status?: AgentAvatarStatus;
  size?: number;
  borderless?: boolean;
  className?: string;
}

export function AgentAvatar({
  role,
  status = 'idle',
  size = 24,
  borderless = false,
  className,
}: AgentAvatarProps) {
  const persona: AgentPersona = AGENT_PERSONAS[role] ?? {
    seed: `ricstack-agent-${role}`,
    label: role,
    shape: 'bot',
    backgroundStyle: 'taygeta',
  };

  const animate = status === 'running' || status === 'waiting';

  return (
    <span
      title={`${persona.label} (${status})`}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center',
        !borderless && 'overflow-hidden rounded-full ring-1 ring-border-strong bg-surface',
        !borderless && status === 'running' && 'ring-primary/70',
        !borderless && status === 'passed' && 'ring-emerald-500/50',
        !borderless && status === 'waiting' && 'ring-amber-400/60',
        !borderless && status === 'changes' && 'ring-amber-500/60',
        !borderless && status === 'failed' && 'ring-rose-500/60',
        className,
      )}
      style={{ width: size, height: size }}
    >
      <Squishmoji
        seed={persona.seed}
        shape={persona.shape}
        backgroundStyle={persona.backgroundStyle}
        expression={statusToExpression(status)}
        size={size}
        animate={animate}
        animOnHover
      />
    </span>
  );
}
