import type {
  AgentRole,
  AgentTargetConfig,
  CapabilityProfile,
  IntakeOutput,
  RicStackConfig,
  RoutingResult,
} from './types.js';
import { matchesAnyGlob } from './safety.js';

export function routeJob(intake: IntakeOutput, config: RicStackConfig): RoutingResult {
  if (intake.decision !== 'ACCEPT') {
    throw new Error(`Cannot route job with intake decision "${intake.decision}"`);
  }

  const riskReviewers = config.routing.reviewersByRisk[intake.risk];
  if (!riskReviewers) {
    throw new Error(`Unsupported risk level "${intake.risk}" in routing configuration`);
  }

  const reviewers: Record<string, AgentTargetConfig> = { ...riskReviewers };
  const knownSurfaces = new Set(Object.keys(config.surfaces.definitions));
  const normalizedSurfaces: string[] = [];

  for (const rawSurface of intake.surfaces) {
    const surface = rawSurface.trim().toLowerCase();
    if (!surface || surface === 'none') continue;
    if (knownSurfaces.size > 0 && !knownSurfaces.has(surface) && !config.routing.reviewersBySurface[surface]) {
      continue;
    }
    if (!normalizedSurfaces.includes(surface)) {
      normalizedSurfaces.push(surface);
    }
    const surfaceMap = config.routing.reviewersBySurface[surface];
    if (surfaceMap) {
      Object.assign(reviewers, surfaceMap);
    }
  }

  return {
    risk: intake.risk,
    surfaces: normalizedSurfaces,
    defaults: config.routing.defaults,
    reviewers,
  };
}

export interface EscalationOverride {
  forceEscalate: boolean;
  reasons: string[];
}

export function evaluateEscalationPolicy(
  changedFiles: string[],
  surfaces: string[],
  config: RicStackConfig,
): EscalationOverride {
  const reasons: string[] = [];

  for (const surface of surfaces) {
    if (config.escalation.alwaysEscalateSurfaces.includes(surface)) {
      reasons.push(`Affected surface "${surface}" is configured to always require human approval.`);
    }
  }

  if (config.escalation.alwaysEscalatePaths.length > 0) {
    const matched = changedFiles.filter((f) => matchesAnyGlob(f, config.escalation.alwaysEscalatePaths));
    if (matched.length > 0) {
      reasons.push(`Modified paths require human approval: ${matched.join(', ')}`);
    }
  }

  return {
    forceEscalate: reasons.length > 0,
    reasons,
  };
}

export function getCapabilityProfile(role: AgentRole): CapabilityProfile {
  switch (role) {
    case 'intake':
    case 'design-inspector':
      return {
        role,
        allowRead: true,
        allowWrite: false,
        allowShell: false,
        allowNetwork: false,
        allowGitPush: false,
        allowGitHubApi: false,
        workspaceScope: 'repo-readonly',
      };
    case 'spec':
    case 'architect':
      return {
        role,
        allowRead: true,
        allowWrite: false,
        allowShell: false,
        allowNetwork: false,
        allowGitPush: false,
        allowGitHubApi: false,
        workspaceScope: 'worktree-readonly',
      };
    case 'builder':
      return {
        role,
        allowRead: true,
        allowWrite: true,
        allowShell: true,
        allowNetwork: false,
        allowGitPush: false,
        allowGitHubApi: false,
        workspaceScope: 'worktree-readwrite',
      };
    case 'approver':
      return {
        role,
        allowRead: true,
        allowWrite: false,
        allowShell: false,
        allowNetwork: false,
        allowGitPush: false,
        allowGitHubApi: false,
        workspaceScope: 'worktree-readonly',
      };
    default:
      // All reviewer-* roles are strictly read-only on the worktree
      return {
        role,
        allowRead: true,
        allowWrite: false,
        allowShell: false,
        allowNetwork: false,
        allowGitPush: false,
        allowGitHubApi: false,
        workspaceScope: 'worktree-readonly',
      };
  }
}
