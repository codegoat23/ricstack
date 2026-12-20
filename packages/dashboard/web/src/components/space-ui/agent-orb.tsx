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

export const STAGE_STATUS_PHRASES: Record<string, readonly string[]> = {
  intake: [
    'Triaging...',
    'Reading the brief...',
    'Sizing up scope...',
    'Weighing risk...',
    'Connecting dots...',
  ],
  design_inspect: [
    'Designing...',
    'Inspecting Figma...',
    'Sampling tokens...',
    'Studying layouts...',
    'Mapping components...',
  ],
  routing: [
    'Assembling crew...',
    'Matching models...',
    'Dispatching agents...',
    'Charting the route...',
  ],
  spec: [
    'Drafting spec...',
    'Crystallizing requirements...',
    'Writing acceptance criteria...',
    'Sharpening the plan...',
  ],
  architect: [
    'Architecting...',
    'Blueprinting modules...',
    'Sketching boundaries...',
    'Shaping the system...',
  ],
  build: [
    'Cooking...',
    'Crafting code...',
    'Wiring components...',
    'Forging features...',
    'Hammering out logic...',
    'Tinkering...',
  ],
  gate: [
    'Running checks...',
    'Compiling & linting...',
    'Stress-testing...',
    'Guarding the gate...',
  ],
  review: [
    'Auditing diff...',
    'Checking edge cases...',
    'Reviewing craft...',
    'Polishing details...',
  ],
  approve: [
    'Weighing verdict...',
    'Verifying criteria...',
    'Final quality check...',
    'Preparing sign-off...',
  ],
  merging: [
    'Syncing with main...',
    'Landing the PR...',
    'Shipping changes...',
    'Wrapping up delivery...',
  ],
  awaiting_approval: [
    'Waiting on your nod...',
    'Ready for your call...',
    'Standing by for approval...',
  ],
  needs_human: [
    'Waiting for your input...',
    'Need your decision...',
    'Listening for you...',
  ],
  needs_info: [
    'Waiting for details...',
    'Listening for your reply...',
  ],
  thinking: [
    'Thinking...',
    'Cooking...',
    'Pondering...',
    'Weaving thoughts...',
    'Brewing ideas...',
  ],
};

export const ROLE_STATUS_PHRASES: Record<string, readonly string[]> = {
  intake: STAGE_STATUS_PHRASES.intake!,
  'design-inspector': STAGE_STATUS_PHRASES.design_inspect!,
  spec: STAGE_STATUS_PHRASES.spec!,
  architect: STAGE_STATUS_PHRASES.architect!,
  builder: STAGE_STATUS_PHRASES.build!,
  'reviewer-code': [
    'Auditing code...',
    'Hunting edge cases...',
    'Reviewing logic...',
    'Polishing diffs...',
  ],
  'reviewer-ux': [
    'Testing flows...',
    'Checking ergonomics...',
    'Walking user journeys...',
    'Refining UX...',
  ],
  'reviewer-ui': [
    'Pixel-checking...',
    'Comparing with Figma...',
    'Tuning visual polish...',
    'Inspecting layout...',
  ],
  'reviewer-security': [
    'Threat-modeling...',
    'Scanning for leaks...',
    'Hardening edges...',
    'Auditing permissions...',
  ],
  approver: STAGE_STATUS_PHRASES.approve!,
  orchestrator: STAGE_STATUS_PHRASES.thinking!,
};

export function getStatusPhrases(key?: string | null): readonly string[] {
  if (!key) return STAGE_STATUS_PHRASES.thinking!;
  const k = key.toLowerCase();
  if (ROLE_STATUS_PHRASES[k]) return ROLE_STATUS_PHRASES[k]!;
  if (STAGE_STATUS_PHRASES[k]) return STAGE_STATUS_PHRASES[k]!;
  if (k.startsWith('reviewer-')) return STAGE_STATUS_PHRASES.review!;
  return STAGE_STATUS_PHRASES.thinking!;
}

/**
 * Cycles smoothly through Claude-style contextual status verbs while `active` is true.
 * Automatically freezes on the first phrase when reduced motion is enabled.
 */
export function useRotatingStatus(
  stageOrRole?: string | null,
  active = true,
  intervalMs = 2600,
): string {
  const reduced = useReducedMotion();
  const phrases = React.useMemo(() => getStatusPhrases(stageOrRole), [stageOrRole]);
  const [idx, setIdx] = React.useState(0);

  React.useEffect(() => {
    setIdx(0);
  }, [stageOrRole]);

  React.useEffect(() => {
    if (!active || reduced || phrases.length <= 1) return;
    const timer = window.setInterval(() => {
      setIdx((prev) => (prev + 1) % phrases.length);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [active, reduced, phrases, intervalMs]);

  return phrases[idx % phrases.length] ?? 'Working...';
}

export function stageToOrbLabel(stage?: JobStage | string | null): string {
  return getStatusPhrases(stage)[0] ?? 'Working...';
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
