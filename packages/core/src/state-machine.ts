import type { JobStage } from './types.js';

export const LEGAL_TRANSITIONS: Record<JobStage, ReadonlySet<JobStage>> = {
  intake: new Set<JobStage>(['design_inspect', 'routing', 'needs_info', 'rejected']),
  needs_info: new Set<JobStage>(['intake', 'rejected']),
  design_inspect: new Set<JobStage>(['routing', 'needs_human', 'rejected']),
  routing: new Set<JobStage>(['spec', 'needs_human']),
  spec: new Set<JobStage>(['architect', 'build', 'needs_human']),
  architect: new Set<JobStage>(['awaiting_approval', 'build', 'needs_human']),
  awaiting_approval: new Set<JobStage>(['build', 'merging', 'rejected', 'needs_human']),
  build: new Set<JobStage>(['gate', 'needs_human']),
  gate: new Set<JobStage>(['review', 'build', 'needs_human']),
  review: new Set<JobStage>(['approve', 'build', 'needs_human']),
  approve: new Set<JobStage>(['awaiting_approval', 'merging', 'needs_human']),
  merging: new Set<JobStage>(['merged', 'needs_human']),
  needs_human: new Set<JobStage>(['build', 'merging', 'rejected', 'merged']),
  merged: new Set<JobStage>([]),
  rejected: new Set<JobStage>([]),
};

export const TERMINAL_STAGES: ReadonlySet<JobStage> = new Set<JobStage>(['merged', 'rejected']);
export const WAITING_STAGES: ReadonlySet<JobStage> = new Set<JobStage>([
  'needs_info',
  'needs_human',
  'awaiting_approval',
]);

export class IllegalTransitionError extends Error {
  readonly from: JobStage;
  readonly to: JobStage;

  constructor(from: JobStage, to: JobStage, reason?: string) {
    super(`Illegal job transition ${from} -> ${to}${reason ? `: ${reason}` : ''}`);
    this.name = 'IllegalTransitionError';
    this.from = from;
    this.to = to;
  }
}

export function isTerminalStage(stage: JobStage): boolean {
  return TERMINAL_STAGES.has(stage);
}

export function isWaitingStage(stage: JobStage): boolean {
  return WAITING_STAGES.has(stage);
}

export function holdsConcurrencySlot(stage: JobStage): boolean {
  return !TERMINAL_STAGES.has(stage) && !WAITING_STAGES.has(stage);
}

export function isLegalTransition(from: JobStage, to: JobStage): boolean {
  if (to === 'merged' && !TERMINAL_STAGES.has(from)) {
    // Any non-terminal job can transition to merged if a human merges its PR on GitHub.
    return true;
  }
  return LEGAL_TRANSITIONS[from].has(to);
}

export function assertLegalTransition(from: JobStage, to: JobStage, reason?: string): void {
  if (!isLegalTransition(from, to)) {
    throw new IllegalTransitionError(from, to, reason);
  }
}
