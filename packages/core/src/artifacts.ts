import { SecretRedactor } from './safety.js';
import type {
  ApproverOutput,
  ArchitectureOutput,
  BuilderOutput,
  DesignBriefOutput,
  GateResult,
  IntakeOutput,
  ReviewOutput,
  SpecOutput,
} from './types.js';

function bullets(items: string[], emptyFallback = 'None.'): string {
  if (items.length === 0) return emptyFallback;
  return items.map((item) => `- ${item}`).join('\n');
}

export function renderIntakeMarkdown(output: IntakeOutput, redactor = new SecretRedactor()): string {
  const surfaces = output.surfaces.length > 0 ? output.surfaces.join(', ') : 'none';
  const lines = [
    `DECISION: ${output.decision}`,
    `RISK: ${output.risk}`,
    `SURFACES: ${surfaces}`,
    `RESCOPED: ${output.rescoped ? 'yes' : 'no'}`,
    '',
    '## Summary',
    bullets(output.summary),
    '',
    '## Scope',
    output.scope || 'None.',
    '',
    '## Rationale',
    output.rationale,
  ];
  if (output.questions.length > 0) {
    lines.push('', '## Questions', ...output.questions.map((q, i) => `${i + 1}. ${q}`));
  }
  return `${redactor.redact(lines.join('\n'))}\n`;
}

export function renderSpecMarkdown(
  issueNumber: number | null,
  issueTitle: string,
  output: SpecOutput,
  redactor = new SecretRedactor(),
): string {
  const refLine = issueNumber !== null ? `> Issue #${issueNumber}: ${issueTitle}` : `> Submission: ${issueTitle}`;
  const lines = [
    `# ${output.title}`,
    '',
    refLine,
    '',
    '## Summary',
    bullets(output.summary),
    '',
    '## Context',
    output.context,
    '',
    '## Requirements',
    ...output.requirements.map((req, i) => `${i + 1}. ${req}`),
    '',
    '## Acceptance Criteria',
    ...output.acceptanceCriteria.map(
      (ac) => `- **${ac.id}**: ${ac.description} _(Verify: ${ac.verification})_`,
    ),
    '',
    '## Out of Scope',
    bullets(output.outOfScope),
    '',
    '## Assumptions',
    bullets(output.assumptions),
  ];
  return `${redactor.redact(lines.join('\n'))}\n`;
}

export function renderDesignBriefMarkdown(
  output: DesignBriefOutput,
  redactor = new SecretRedactor(),
): string {
  const lines = [
    '# Design Inspection Brief',
    '',
    `Figma URL: ${output.figmaUrl}`,
    '',
    '## Summary',
    bullets(output.summary),
    '',
    '## Screens & Frames',
    output.screens.length > 0
      ? output.screens
          .map(
            (s) =>
              `### ${s.name}\n${s.purpose}\n${s.keyElements.map((e) => `- ${e}`).join('\n')}`,
          )
          .join('\n\n')
      : 'None.',
    '',
    '## Design Tokens',
    `- **Colors**: ${output.designTokens.colors.join(', ') || 'none'}`,
    `- **Typography**: ${output.designTokens.typography.join(', ') || 'none'}`,
    `- **Spacing**: ${output.designTokens.spacing.join(', ') || 'none'}`,
    `- **Radii**: ${output.designTokens.radii.join(', ') || 'none'}`,
    '',
    '## Components',
    bullets(output.components),
    '',
    '## Layout Guidelines',
    bullets(output.layoutGuidelines),
    '',
    '## Interactions',
    bullets(output.interactions),
    '',
    '## Open Questions',
    bullets(output.openQuestions),
  ];
  return `${redactor.redact(lines.join('\n'))}\n`;
}

export function renderArchitectureMarkdown(
  output: ArchitectureOutput,
  redactor = new SecretRedactor(),
): string {
  const lines = [
    '# System Architecture',
    '',
    '## Summary',
    bullets(output.summary),
    '',
    '## Stack Decisions',
    bullets(output.stackDecisions),
    '',
    '## Directory Layout',
    bullets(output.directoryLayout),
    '',
    '## Modules',
    output.modules.length > 0
      ? output.modules
          .map(
            (m) =>
              `### ${m.name}\n${m.responsibility}\n${m.paths.map((p) => `- \`${p}\``).join('\n')}`,
          )
          .join('\n\n')
      : 'None.',
    '',
    '## Data Model',
    bullets(output.dataModel),
    '',
    '## API Endpoints',
    bullets(output.apiEndpoints),
    '',
    '## Verification Plan',
    bullets(output.verificationPlan),
    ...(output.milestones && output.milestones.length > 0
      ? [
          '',
          '## Build Milestones',
          output.milestones
            .map(
              (m, idx) =>
                `### ${idx + 1}. ${m.id} — ${m.title}\n${m.goal}\n${m.deliverables.map((d) => `- ${d}`).join('\n')}\n- **Verification:** ${m.verification}`,
            )
            .join('\n\n'),
        ]
      : []),
    '',
    '## Risks & Mitigations',
    bullets(output.risks),
  ];
  return `${redactor.redact(lines.join('\n'))}\n`;
}

export function renderBuildMarkdown(
  round: number,
  title: string,
  output: BuilderOutput,
  redactor = new SecretRedactor(),
): string {
  const lines = [
    `STATUS: ${output.status}`,
    '',
    `# Build: ${title}`,
    '',
    '## Summary',
    bullets(output.summary),
    '',
    '## Changes',
    bullets(output.changes),
    '',
    '## Acceptance Criteria',
    ...output.acceptanceCriteria.map(
      (ac) => `- [${ac.met ? 'x' : ' '}] **${ac.id}**: ${ac.evidence}`,
    ),
    '',
    '## Validation',
    ...output.validationCommands.map(
      (cmd) => `- \`${cmd.command}\`: ${cmd.passed ? 'PASS' : 'FAIL'}${cmd.notes ? ` — ${cmd.notes}` : ''}`,
    ),
    '',
    `## Round ${round} Notes`,
    output.roundNotes || 'None.',
  ];
  if (output.status === 'BLOCKED' && output.blockedReason) {
    lines.push('', '## Blocked', output.blockedReason);
  }
  return `${redactor.redact(lines.join('\n'))}\n`;
}

export function renderGateMarkdown(result: GateResult, redactor = new SecretRedactor()): string {
  const summary: string[] = [
    `Gate ${result.verdict} in ${(result.durationMs / 1000).toFixed(1)}s`,
    `Commit ${result.commitSha.slice(0, 7)}${result.mergeSync ? ' (post-base-sync pre-merge check)' : ''}`,
    `Protected paths: ${result.protectedViolations.length > 0 ? result.protectedViolations.join(', ') : 'none changed'}`,
  ];
  const lines = [
    `GATE: ${result.verdict}`,
    `COMMIT: ${result.commitSha}`,
    '',
    '## Summary',
    bullets(summary),
    '',
    '## Protected Paths',
    result.protectedViolations.length > 0 ? bullets(result.protectedViolations) : 'None changed.',
    '',
    '## Check Steps',
  ];

  for (const step of result.steps) {
    lines.push(
      '',
      `### ${step.name} — ${step.passed ? 'PASS' : 'FAIL'} (exit ${step.exitCode}, ${(step.durationMs / 1000).toFixed(1)}s)`,
      `Command: \`${step.command}\``,
      '',
      '```',
      step.outputTail || '(no output)',
      '```',
    );
  }

  return `${redactor.redact(lines.join('\n'))}\n`;
}

export function renderReviewMarkdown(
  reviewer: string,
  model: string,
  commitSha: string,
  output: ReviewOutput,
  redactor = new SecretRedactor(),
): string {
  const lines = [
    `VERDICT: ${output.verdict}`,
    `REVIEWER: ${reviewer}`,
    `MODEL: ${model}`,
    `COMMIT: ${commitSha}`,
    '',
    '## Summary',
    bullets(output.summary),
    '',
    '## Findings',
    output.findings.length > 0
      ? output.findings
          .map(
            (f, i) =>
              `${i + 1}. [${f.severity.toUpperCase()}] \`${f.location}\`: ${f.issue}\n   - Suggested fix: ${f.suggestedFix}`,
          )
          .join('\n')
      : 'None.',
    '',
    '## Notes',
    bullets(output.notes),
  ];
  return `${redactor.redact(lines.join('\n'))}\n`;
}

export function renderDecisionMarkdown(output: ApproverOutput, redactor = new SecretRedactor()): string {
  const lines = [
    output.decision,
    '',
    '## Summary',
    bullets(output.summary),
    '',
    '## Rationale',
    output.rationale,
    '',
    '## Acceptance Criteria',
    ...output.acceptanceCriteriaChecks.map(
      (ac) => `- [${ac.met ? 'x' : ' '}] **${ac.id}**: ${ac.evidence}`,
    ),
  ];

  if (output.decision === 'ESCALATE') {
    lines.push('', '## For the Human', output.humanQuestion || 'Please review this pull request before merging.');
    if (output.filesToInspect && output.filesToInspect.length > 0) {
      lines.push('', '### Files to Inspect', bullets(output.filesToInspect));
    }
  }

  return `${redactor.redact(lines.join('\n'))}\n`;
}

export function renderFeedbackMarkdown(
  index: number,
  author: string,
  feedback: string,
  redactor = new SecretRedactor(),
): string {
  return `${redactor.redact(`# Feedback ${index}\n\nFrom ${author} after escalation.\n\n${feedback.trim()}`)}\n`;
}
