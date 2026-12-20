import type {
  JobDetailResponse,
  JobEventItem,
  JobStage,
  SystemModelsResponse,
} from './types';

export function humanStageName(stage?: JobStage | string | null): string {
  switch (stage) {
    case 'intake':
      return 'Request Review';
    case 'needs_info':
      return 'Waiting for Details';
    case 'design_inspect':
      return 'Figma Design Review';
    case 'routing':
      return 'Team Setup';
    case 'spec':
      return 'Feature Plan';
    case 'architect':
      return 'System Blueprint';
    case 'awaiting_approval':
      return 'Waiting for Your Approval';
    case 'build':
      return 'Building Feature';
    case 'gate':
      return 'Automated Checks';
    case 'review':
      return 'Quality Review';
    case 'approve':
      return 'Final Sign-Off';
    case 'merging':
      return 'Shipping to GitHub';
    case 'needs_human':
      return 'Needs Your Decision';
    case 'merged':
      return 'Shipped';
    case 'rejected':
      return 'Cancelled';
    default:
      return stage ? stage.replace(/_/g, ' ') : 'In Progress';
  }
}

export function humanRoleName(role: string): string {
  switch (role) {
    case 'intake':
      return 'Request Triage';
    case 'design-inspector':
      return 'Figma Designer';
    case 'spec':
      return 'Product Spec';
    case 'architect':
      return 'Architect';
    case 'builder':
      return 'Builder';
    case 'reviewer-code':
      return 'Code Reviewer';
    case 'reviewer-ux':
      return 'UX Reviewer';
    case 'reviewer-ui':
      return 'UI Reviewer';
    case 'reviewer-security':
      return 'Security Reviewer';
    case 'approver':
      return 'Release Lead';
    default:
      return role
        .replace(/^reviewer-/, '')
        .replace(/[-_]/g, ' ')
        .replace(/\b\w/g, (c) => c.toUpperCase());
  }
}

export function humanModelName(
  rawModel?: string | null,
  catalog?: SystemModelsResponse | null,
): string | null {
  if (!rawModel) return null;
  const match = catalog?.models.find((m) => m.id === rawModel || m.model === rawModel);
  if (match) return match.label;
  return rawModel
    .replace(/^(antigravity|claude-cli|codex-cli|gemini-cli|openai|anthropic|gemini|ollama|lmstudio):/, '')
    .replace(/-/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function humanErrorSummary(errorMessage: string): {
  headline: string;
  suggestion?: string;
} {
  const lower = errorMessage.toLowerCase();

  if (lower.startsWith('paused: model usage limit') || lower.includes('usage limit') || lower.includes('rate limit')) {
    return {
      headline: 'The AI model hit its usage limit, so this job is resting.',
      suggestion: 'It resumes automatically when the limit resets. Use "Resume now" if you already have more quota.',
    };
  }

  if (lower.includes('401') && lower.includes('figma')) {
    return {
      headline: "Couldn't sign into Figma directly with the current token.",
      suggestion: 'Click Retry to inspect through your Antigravity Figma plugin, or sign into Figma via OAuth.',
    };
  }
  if (lower.includes('no ai model provider is available') || lower.includes('is not registered')) {
    return {
      headline: 'No active AI model was ready when this step started.',
      suggestion: 'Open the Agents panel to verify Antigravity or another model is scanned, then click Retry.',
    };
  }
  if (lower.includes('econnrefused') || lower.includes('fetch failed') || lower.includes('enotfound')) {
    return {
      headline: 'Could not reach an external service right now.',
      suggestion: 'Check your connection or local service status, then click Retry.',
    };
  }
  if (lower.includes('merge conflict')) {
    return {
      headline: 'Your main branch changed while this feature was being built.',
      suggestion: 'Review the conflict details or ask Ghost how to resolve it.',
    };
  }
  if (lower.includes('timed out') || lower.includes('timeout')) {
    return {
      headline: 'This step took longer than expected and paused automatically.',
      suggestion: 'Click Retry to pick right back up where it left off.',
    };
  }
  if (lower.includes('gate') || lower.includes('check')) {
    return {
      headline: 'Some project tests or checks did not pass yet.',
      suggestion: 'Inspect the check output or ask Ghost to help fix it.',
    };
  }

  // Clean up technical prefixes like "Error in stage design_inspect:"
  const cleaned = errorMessage
    .replace(/^Error in stage [a-z_]+:\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    headline: cleaned.length > 180 ? `${cleaned.slice(0, 177)}...` : cleaned,
  };
}

export function humanizeAgentSummary(
  role: string,
  detail: JobDetailResponse,
): {
  status: 'running' | 'passed' | 'changes' | 'failed' | 'idle';
  headline: string;
  footerLabel: string;
  bullets: string[];
  findings: Array<{ location: string; issue: string }>;
} {
  const { job, usage, structured } = detail;
  const runs = usage.filter((u) => u.role === role);
  const latestRound = String(job.round);

  let status: 'running' | 'passed' | 'changes' | 'failed' | 'idle' =
    runs.length > 0 ? 'passed' : 'idle';
  let headline = runs.length > 0 ? 'Completed its part' : 'Waiting its turn';
  let footerLabel = runs.length > 0 ? 'Finished' : 'Up next';
  let bullets: string[] = [];
  let findings: Array<{ location: string; issue: string }> = [];

  if (role === 'intake' && structured.intake) {
    const riskWord =
      structured.intake.risk === 'low'
        ? 'low complexity'
        : structured.intake.risk === 'high'
          ? 'high complexity'
          : 'medium complexity';
    if (structured.intake.decision === 'ACCEPT') {
      headline = `Looks good to build (${riskWord})`;
      footerLabel = 'Approved to start';
    } else if (structured.intake.decision === 'NEEDS-INFO') {
      status = 'changes';
      headline = 'Has a quick question before starting';
      footerLabel = 'Needs details';
    } else {
      status = 'failed';
      headline = 'Declined — needs a different approach';
      footerLabel = 'Stopped';
    }
    bullets = structured.intake.summary;
  } else if (role === 'design-inspector' && structured.designBrief) {
    const sCount = structured.designBrief.screens.length;
    const cCount = structured.designBrief.components.length;
    headline = `Studied ${sCount} Figma screen${sCount === 1 ? '' : 's'} & ${cCount} component${cCount === 1 ? '' : 's'}`;
    footerLabel = 'Design brief ready';
    bullets = structured.designBrief.summary;
  } else if (role === 'spec' && structured.spec) {
    const gCount = structured.spec.acceptanceCriteria.length;
    headline = `Outlined ${gCount} clear goal${gCount === 1 ? '' : 's'} to deliver`;
    footerLabel = 'Plan ready';
    bullets = structured.spec.summary;
  } else if (role === 'architect' && structured.architecture) {
    const mCount = structured.architecture.modules.length;
    const rCount = structured.architecture.risks.length;
    headline =
      rCount > 0
        ? `Mapped ${mCount} module${mCount === 1 ? '' : 's'} (${rCount} watch-out${rCount === 1 ? '' : 's'})`
        : `Mapped ${mCount} module${mCount === 1 ? '' : 's'} cleanly`;
    footerLabel = 'Blueprint ready';
    bullets = structured.architecture.summary;
  } else if (role === 'builder' && structured.build) {
    const fCount = structured.build.changes.length;
    if (structured.build.status === 'BLOCKED') {
      status = 'failed';
      headline = 'Ran into a blocker and needs your help';
      footerLabel = 'Blocked';
    } else {
      headline =
        fCount > 0
          ? `Implemented updates across ${fCount} file${fCount === 1 ? '' : 's'}`
          : 'Finished implementing the changes';
      footerLabel = 'Build complete';
    }
    bullets = structured.build.summary;
  } else if (role.startsWith('reviewer-')) {
    const lens = role.slice('reviewer-'.length);
    const rev =
      structured.reviewsByRound[latestRound]?.[lens] ??
      Object.values(structured.reviewsByRound)
        .reverse()
        .find((m) => m[lens])?.[lens];
    const verdict = rev?.verdict ?? job.reviews[lens];
    if (verdict === 'PASS') {
      status = 'passed';
      headline = 'Looks solid — passed review';
      footerLabel = 'Approved';
    } else if (verdict === 'CHANGES') {
      status = 'changes';
      const n = rev?.findings.length ?? 0;
      headline =
        n > 0
          ? `Suggested ${n} improvement${n === 1 ? '' : 's'}`
          : 'Requested a few refinements';
      footerLabel = 'Changes requested';
    }
    if (rev) {
      bullets = rev.summary;
      findings = rev.findings.map((f) => ({ location: f.location, issue: f.issue }));
    }
  } else if (role === 'approver' && structured.decision) {
    if (structured.decision.decision === 'APPROVE') {
      const verified = structured.decision.acceptanceCriteriaChecks.filter((c) => c.met).length;
      headline = `Verified ${verified} goal${verified === 1 ? '' : 's'} — ready to ship`;
      footerLabel = 'Signed off';
    } else {
      status = 'changes';
      headline = 'Flagged for your final call';
      footerLabel = 'Awaiting your nod';
    }
    bullets = structured.decision.summary;
  }

  return { status, headline, footerLabel, bullets, findings };
}

export interface HumanizedWorkflowEvent {
  title: string;
  description: string;
  isError: boolean;
  isInternalPlumbing: boolean;
}

export function humanizeWorkflowEvent(
  ev: JobEventItem,
  catalog?: SystemModelsResponse | null,
): HumanizedWorkflowEvent {
  const msg = ev.message.trim();

  // Internal plumbing events hidden in Plain English mode (2A), visible in Technical mode
  if (ev.type === 'model_routed') {
    const modelMatch = /→\s*[^/]+\/(\S+)/.exec(msg);
    const prettyModel = humanModelName(modelMatch?.[1], catalog);
    return {
      title: 'Selected AI model',
      description: prettyModel
        ? `Using ${prettyModel} for ${humanStageName(ev.stage).toLowerCase()}.`
        : msg,
      isError: false,
      isInternalPlumbing: true,
    };
  }

  if (ev.type === 'stage_error') {
    const err = humanErrorSummary(msg);
    return {
      title: `${humanStageName(ev.stage)} paused`,
      description: err.suggestion ? `${err.headline} ${err.suggestion}` : err.headline,
      isError: true,
      isInternalPlumbing: false,
    };
  }

  if (ev.type === 'job_created') {
    const titleMatch = /submission "([^"]+)"/.exec(msg);
    const issueMatch = /issue (#\d+)/.exec(msg);
    return {
      title: 'Started feature request',
      description: titleMatch
        ? `Kicked off work on "${titleMatch[1]}".`
        : issueMatch
          ? `Picked up GitHub issue ${issueMatch[1]}.`
          : 'Started working on your request.',
      isError: false,
      isInternalPlumbing: false,
    };
  }

  if (ev.type === 'figma_mcp_delegated') {
    const rtMatch = /delegating live Figma inspection to (\S+)/i.exec(msg);
    const rtLabel =
      rtMatch?.[1] === 'antigravity'
        ? "Antigravity's built-in Figma plugin"
        : `${rtMatch?.[1] ?? 'your CLI'}'s Figma MCP`;
    return {
      title: 'Connected to Figma',
      description: `Using ${rtLabel} to inspect your design directly.`,
      isError: false,
      isInternalPlumbing: false,
    };
  }

  if (ev.type === 'repo_created') {
    const repoMatch = /repository (\S+)/.exec(msg);
    return {
      title: 'Created GitHub repository',
      description: repoMatch
        ? `Set up a fresh repository at ${repoMatch[1]}.`
        : 'Created and initialized a new repository for this project.',
      isError: false,
      isInternalPlumbing: false,
    };
  }

  if (ev.type === 'milestone_completed') {
    const msMatch = /Completed milestone (\d+\/\d+):\s*\S+\s*—\s*(.+)/.exec(msg);
    return {
      title: msMatch ? `Milestone ${msMatch[1]} complete` : 'Completed build milestone',
      description: msMatch ? `Finished "${msMatch[2]}".` : msg,
      isError: false,
      isInternalPlumbing: false,
    };
  }

  if (ev.type === 'review_completed') {
    const revMatch = /Reviewer "([^"]+)" returned (PASS|CHANGES)/.exec(msg);
    if (revMatch) {
      const reviewerLabel = humanRoleName(`reviewer-${revMatch[1]}`);
      return {
        title: `${reviewerLabel} finished`,
        description:
          revMatch[2] === 'PASS'
            ? `${reviewerLabel} approved the implementation.`
            : `${reviewerLabel} suggested a few improvements before shipping.`,
        isError: false,
        isInternalPlumbing: false,
      };
    }
  }

  // Friendly rewrites for common stage_transition messages
  if (/^Intake ACCEPTED/i.test(msg)) {
    const riskMatch = /risk:\s*(\w+)/i.exec(msg);
    const inspectFigma = /inspecting Figma/i.test(msg);
    const riskNote = riskMatch ? ` (${riskMatch[1]} complexity)` : '';
    return {
      title: 'Request approved to build',
      description: inspectFigma
        ? `Requirements are clear${riskNote} — inspecting your Figma design next.`
        : `Requirements are clear${riskNote} — setting up the engineering team next.`,
      isError: false,
      isInternalPlumbing: false,
    };
  }

  if (/^Inspected Figma design/i.test(msg)) {
    const screensMatch = /->\s*(\d+)\s*screen/.exec(msg);
    return {
      title: 'Finished Figma design review',
      description: screensMatch
        ? `Studied ${screensMatch[1]} screen${screensMatch[1] === '1' ? '' : 's'} and extracted layout details and design tokens.`
        : 'Captured the Figma design context and tokens.',
      isError: false,
      isInternalPlumbing: false,
    };
  }

  if (/^Routed risk=/i.test(msg)) {
    const revMatch = /reviewers=\[([^\]]*)\]/.exec(msg);
    const reviewers = revMatch?.[1]
      ? revMatch[1]
          .split(',')
          .map((r) => humanRoleName(`reviewer-${r.trim()}`))
          .join(', ')
      : 'Code Reviewer';
    return {
      title: 'Assembled engineering team',
      description: `Assigned ${reviewers} to review this build alongside the Builder.`,
      isError: false,
      isInternalPlumbing: false,
    };
  }

  if (/^Generated specification/i.test(msg)) {
    const titleMatch = /"([^"]+)"/.exec(msg);
    const toArch = /architecture/i.test(msg);
    return {
      title: 'Feature plan complete',
      description: titleMatch
        ? `Wrote the spec for "${titleMatch[1]}" — ${toArch ? 'designing the system blueprint next.' : 'starting the build next.'}`
        : msg,
      isError: false,
      isInternalPlumbing: false,
    };
  }

  if (/^All reviewers PASSED/i.test(msg)) {
    return {
      title: 'All reviews passed',
      description: 'Every reviewer signed off — moving to final release check.',
      isError: false,
      isInternalPlumbing: false,
    };
  }

  if (/^Review CHANGES from/i.test(msg)) {
    const listMatch = /\[([^\]]+)\]/.exec(msg);
    return {
      title: 'Refining the implementation',
      description: listMatch
        ? `Addressing feedback from ${listMatch[1]} and re-running checks.`
        : 'Applying reviewer feedback and updating the build.',
      isError: false,
      isInternalPlumbing: false,
    };
  }

  if (/merged/i.test(msg) && ev.stage === 'merged') {
    return {
      title: 'Shipped to GitHub',
      description: 'Pull request passed all checks and was merged cleanly.',
      isError: false,
      isInternalPlumbing: false,
    };
  }

  return {
    title: humanStageName(ev.stage),
    description: msg,
    isError: false,
    isInternalPlumbing: false,
  };
}

/** 3725000 → "1h 02m 05s" */
export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}h ${pad(m)}m ${pad(sec)}s` : m > 0 ? `${m}m ${pad(sec)}s` : `${sec}s`;
}
