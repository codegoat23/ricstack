import { describe, expect, it } from 'vitest';
import {
  humanErrorSummary,
  humanizeWorkflowEvent,
  humanStageName,
} from '../web/src/lib/humanize.js';

describe('Dashboard humanize presenter', () => {
  it('translates internal stage names and workflow events into plain English', () => {
    expect(humanStageName('design_inspect')).toBe('Figma Design Review');
    expect(humanStageName('awaiting_approval')).toBe('Waiting for Your Approval');

    const routedPlumbing = humanizeWorkflowEvent({
      id: 1,
      jobId: '001-demo',
      type: 'model_routed',
      stage: 'intake',
      round: 0,
      message: 'Auto-routed intake from native/openai:gpt-4.1 → antigravity/antigravity:gemini-4-hydrogen-medium',
      createdAt: '2026-12-20T10:00:00Z',
    });
    expect(routedPlumbing.isInternalPlumbing).toBe(true);

    const accepted = humanizeWorkflowEvent({
      id: 2,
      jobId: '001-demo',
      type: 'stage_transition',
      stage: 'design_inspect',
      round: 0,
      message: 'Intake ACCEPTED (risk: medium, surfaces: ui); inspecting Figma design',
      createdAt: '2026-12-20T10:00:01Z',
    });
    expect(accepted.isInternalPlumbing).toBe(false);
    expect(accepted.title).toBe('Request approved to build');
    expect(accepted.description).toContain('medium complexity');

    const team = humanizeWorkflowEvent({
      id: 3,
      jobId: '001-demo',
      type: 'stage_transition',
      stage: 'spec',
      round: 0,
      message: 'Routed risk=medium surfaces=[ui] reviewers=[code,ux,ui]',
      createdAt: '2026-12-20T10:00:02Z',
    });
    expect(team.title).toBe('Assembled engineering team');
    expect(team.description).toContain('Code Reviewer');
    expect(team.description).toContain('UX Reviewer');

    const err = humanErrorSummary(
      'Error in stage design_inspect: Figma MCP initialize failed (401): Unauthorized',
    );
    expect(err.headline).toContain('Figma');
    expect(err.suggestion).toBeTruthy();
  });
});
