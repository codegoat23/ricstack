import * as React from 'react';
import { ThinkingOrb, type OrbSize, type OrbState } from 'thinking-orbs';
import { useReducedMotion } from 'motion/react';
import type { JobStage } from '@/lib/types';
import { cn } from '@/lib/utils';

export type ThinkingOrbState = OrbState;

function useIsDarkTheme(): boolean {
  const [isDark, setIsDark] = React.useState<boolean>(() =>
    typeof document !== 'undefined'
      ? document.documentElement.classList.contains('dark')
      : true,
  );

  React.useEffect(() => {
    const root = document.documentElement;
    const sync = () => setIsDark(root.classList.contains('dark'));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  return isDark;
}

export function stageToOrbState(stage?: JobStage | string | null): ThinkingOrbState {
  switch (stage) {
    case 'intake':
    case 'design_inspect':
    case 'review':
      return 'searching';
    case 'spec':
      return 'composing';
    case 'architect':
      return 'shaping';
    case 'build':
      return 'working';
    case 'gate':
    case 'approve':
      return 'solving';
    case 'routing':
    case 'merging':
      return 'weaving';
    case 'awaiting_approval':
    case 'needs_human':
    case 'needs_info':
      return 'listening';
    default:
      return 'working';
  }
}

export function roleToOrbState(role?: string | null): ThinkingOrbState {
  const r = (role ?? '').toLowerCase();
  if (r.includes('intake') || r.includes('design') || r.includes('reviewer')) {
    return 'searching';
  }
  if (r.includes('spec')) return 'composing';
  if (r.includes('architect')) return 'shaping';
  if (r.includes('builder')) return 'working';
  if (r.includes('gate') || r.includes('approver')) return 'solving';
  if (r.includes('orchestrator') || r.includes('ghost')) return 'weaving';
  return 'working';
}

export function stageToOrbLabel(stage?: JobStage | string | null): string {
  switch (stage) {
    case 'intake':
      return 'Triaging issue';
    case 'design_inspect':
      return 'Inspecting Figma';
    case 'routing':
      return 'Routing agents';
    case 'spec':
      return 'Composing spec';
    case 'architect':
      return 'Shaping architecture';
    case 'build':
      return 'Building changes';
    case 'gate':
      return 'Running gate checks';
    case 'review':
      return 'Reviewing diff';
    case 'approve':
      return 'Evaluating approval';
    case 'merging':
      return 'Merging PR';
    case 'awaiting_approval':
    case 'needs_human':
    case 'needs_info':
      return 'Listening for you';
    default:
      return 'Working';
  }
}

export interface AgentOrbProps {
  /** Semantic ThinkingOrb animation state. Defaults to 'working'. */
  state?: ThinkingOrbState;
  /** Whether the orb is actively animating. False freezes the frame. */
  active?: boolean;
  /** Legacy shorthand sizes mapped to ThinkingOrb's tuned presets (20 | 32 | 64). */
  size?: 'sm' | 'md' | 'lg';
  /** Explicit ThinkingOrb tuned pixel size (20 inline, 32 compact, 64 hero). */
  orbSize?: OrbSize;
  /** Animation speed multiplier. Defaults to 1. */
  speed?: number;
  /** Optional hex/rgb ink tint. Omit for RicStack's monochrome grayscale ink. */
  color?: string;
  className?: string;
}

/**
 * RicStack ThinkingOrb wrapper (powered by `thinking-orbs`).
 * Syncs automatically with RicStack's dark/light toggle and respects reduced motion.
 */
export function AgentOrb({
  state = 'working',
  active = true,
  size = 'sm',
  orbSize,
  speed = 1,
  color,
  className,
}: AgentOrbProps) {
  const isDark = useIsDarkTheme();
  const reduced = useReducedMotion();
  const resolvedSize: OrbSize =
    orbSize ?? (size === 'lg' ? 64 : size === 'md' ? 32 : 20);

  return (
    <span
      role="status"
      aria-label={active ? `Agent ${state}` : `Agent ${state} (paused)`}
      className={cn('inline-flex shrink-0 items-center justify-center align-middle', className)}
      style={{ width: resolvedSize, height: resolvedSize }}
    >
      <ThinkingOrb
        state={state}
        size={resolvedSize}
        theme={isDark ? 'dark' : 'light'}
        speed={speed}
        paused={Boolean(reduced) || !active}
        {...(color ? { color } : {})}
      />
    </span>
  );
}
