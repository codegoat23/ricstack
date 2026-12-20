import * as React from 'react';
import { BotAvatar } from 'bot-avatars';
import { ChevronDown, ExternalLink, GitPullRequest, Play, Repeat, Stop } from '@/components/icons';
import { motion, useReducedMotion } from 'motion/react';
import { AgentAvatar, stageToAgentRole } from '@/components/space-ui/agent-avatar';
import { AgentOrb, roleToOrbState, useRotatingStatus } from '@/components/space-ui/agent-orb';
import { ACTIVE_STAGES, type JobDetailResponse, type SystemModelsResponse, type UsageItem } from '@/lib/types';
import { cn, formatCurrency } from '@/lib/utils';
import { Collapse, DrawCheck, heightSpring, Shimmer, StreamText, Swap } from './ops-motion';
import { formatCompactTokens, ModeChip, OpsPanel, StatusDot } from './ops-ui';

interface TeamDef {
  id: string;
  label: string;
  plan: string;
  color: string;
  roles: string[];
}

const TEAMS: TeamDef[] = [
  {
    id: 'discovery',
    label: 'Discovery & Design',
    plan: 'Triage scope, assess risk, and extract Figma tokens & layout rules',
    color: 'var(--ops-team-1)',
    roles: ['intake', 'design-inspector'],
  },
  {
    id: 'planning',
    label: 'Planning & Architecture',
    plan: 'Author testable acceptance criteria and modular system blueprint',
    color: 'var(--ops-team-2)',
    roles: ['spec', 'architect'],
  },
  {
    id: 'build',
    label: 'Build & Verification',
    plan: 'Implement in an isolated worktree and pass deterministic gate checks',
    color: 'var(--ops-team-3)',
    roles: ['builder'],
  },
  {
    id: 'review',
    label: 'Review & Delivery',
    plan: 'Run parallel reviews, verify human checkpoints, and deliver PR',
    color: 'var(--ops-team-4)',
    roles: ['reviewer-code', 'reviewer-ux', 'reviewer-ui', 'reviewer-security', 'approver'],
  },
];

const ROLE_LABELS: Record<string, string> = {
  intake: 'Intake',
  'design-inspector': 'Design Inspector',
  spec: 'Spec Writer',
  architect: 'Architect',
  builder: 'Builder',
  'reviewer-code': 'Code Reviewer',
  'reviewer-ux': 'UX Reviewer',
  'reviewer-ui': 'UI Reviewer',
  'reviewer-security': 'Security Reviewer',
  approver: 'Approver',
};

function roleLabel(role: string): string {
  if (ROLE_LABELS[role]) return ROLE_LABELS[role]!;
  if (role.startsWith('reviewer-')) {
    const lens = role.slice('reviewer-'.length);
    return `${lens.charAt(0).toUpperCase()}${lens.slice(1)} Reviewer`;
  }
  return role;
}

function teamOf(role: string): TeamDef {
  return TEAMS.find((t) => t.roles.includes(role)) ?? TEAMS[3]!;
}

/* ------------------------------- SVG Geometry ------------------------------ */

type Pt = [number, number];
type LaneGeo = { x: number; top: number; bottom: number; row: number };
type Geo = {
  width: number;
  height: number;
  rail: number;
  leadY: number;
  summaryY: number;
  above: number[];
  below: number[];
  rowRight: number[];
  lanes: Record<string, LaneGeo>;
};

/**
 * Exact 90-degree orthogonal SVG path so live flow dashes and animated packets
 * travel strictly along the drawn vertical trunk, horizontal row buses, and card stubs.
 */
function orthogonalPath(points: Pt[]): string {
  const pts = points.filter(
    (p, i) => i === 0 || p[0] !== points[i - 1]![0] || p[1] !== points[i - 1]![1],
  );
  if (pts.length < 2) return '';
  return `M${pts[0]![0]},${pts[0]![1]} ${pts
    .slice(1)
    .map(([x, y]) => `L${x},${y}`)
    .join(' ')}`;
}

function dispatchPath(g: Geo, role: string): string {
  const l = g.lanes[role];
  if (!l) return '';
  return orthogonalPath([
    [g.rail, g.leadY],
    [g.rail, g.above[l.row]!],
    [l.x, g.above[l.row]!],
    [l.x, l.top],
  ]);
}

function returnPath(g: Geo, role: string): string {
  const l = g.lanes[role];
  if (!l) return '';
  return orthogonalPath([
    [l.x, l.bottom],
    [l.x, g.below[l.row]!],
    [g.rail, g.below[l.row]!],
    [g.rail, g.summaryY],
  ]);
}

interface PacketSpec {
  id: number;
  d: string;
  color: string;
}

interface LaneData {
  role: string;
  runs: UsageItem[];
  tokens: number;
  costUsd: number;
  model: string | null;
  status: 'running' | 'passed' | 'changes' | 'failed' | 'idle';
  headline: string;
  bullets: string[];
  findings: Array<{ location: string; issue: string }>;
}

function buildLanes(detail: JobDetailResponse): LaneData[] {
  const { job, usage, structured } = detail;
  const activeRole = ACTIVE_STAGES.has(job.stage) ? stageToAgentRole(job.stage) : null;

  const baseOrder = ['intake'];
  if (job.figmaUrl || structured.designBrief || usage.some((u) => u.role === 'design-inspector')) {
    baseOrder.push('design-inspector');
  }
  baseOrder.push('spec');
  if (structured.architecture || usage.some((u) => u.role === 'architect')) {
    baseOrder.push('architect');
  }
  baseOrder.push('builder');

  const reviewerLenses = new Set<string>(Object.keys(job.reviews));
  for (const u of usage) {
    if (u.role.startsWith('reviewer-')) reviewerLenses.add(u.role.slice('reviewer-'.length));
  }
  if (reviewerLenses.size === 0) reviewerLenses.add('code');
  for (const lens of ['code', 'ux', 'ui', 'security', ...Array.from(reviewerLenses)]) {
    if (reviewerLenses.has(lens) && !baseOrder.includes(`reviewer-${lens}`)) {
      baseOrder.push(`reviewer-${lens}`);
    }
  }
  baseOrder.push('approver');

  const latestRound = String(job.round);

  return baseOrder.map((role) => {
    const runs = usage.filter((u) => u.role === role);
    const tokens = runs.reduce((s, u) => s + u.inputTokens + u.outputTokens, 0);
    const costUsd = runs.reduce((s, u) => s + u.costUsd, 0);
    const model = runs[runs.length - 1]?.model ?? null;

    let status: LaneData['status'] = runs.length > 0 ? 'passed' : 'idle';
    let headline = runs.length > 0 ? `${runs.length} run${runs.length === 1 ? '' : 's'} completed` : 'Standing by';
    let bullets: string[] = [];
    let findings: Array<{ location: string; issue: string }> = [];

    if (role === 'intake' && structured.intake) {
      headline = `${structured.intake.decision} · risk:${structured.intake.risk}`;
      bullets = structured.intake.summary;
      if (structured.intake.decision === 'REJECT') status = 'failed';
      else if (structured.intake.decision === 'NEEDS-INFO') status = 'changes';
    } else if (role === 'design-inspector' && structured.designBrief) {
      headline = `${structured.designBrief.screens.length} screen(s) · ${structured.designBrief.components.length} component(s)`;
      bullets = structured.designBrief.summary;
    } else if (role === 'spec' && structured.spec) {
      headline = `${structured.spec.acceptanceCriteria.length} acceptance criteria`;
      bullets = structured.spec.summary;
    } else if (role === 'architect' && structured.architecture) {
      headline = `${structured.architecture.modules.length} modules · ${structured.architecture.risks.length} risk(s)`;
      bullets = structured.architecture.summary;
    } else if (role === 'builder' && structured.build) {
      headline = `${structured.build.status} · ${structured.build.changes.length} file change(s)`;
      bullets = structured.build.summary;
      if (structured.build.status === 'BLOCKED') status = 'failed';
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
        headline = 'PASS · Approved';
      } else if (verdict === 'CHANGES') {
        status = 'changes';
        headline = `CHANGES · ${rev?.findings.length ?? 0} finding(s)`;
      }
      if (rev) {
        bullets = rev.summary;
        findings = rev.findings.map((f) => ({ location: f.location, issue: f.issue }));
      }
    } else if (role === 'approver' && structured.decision) {
      headline = `${structured.decision.decision} · ${structured.decision.acceptanceCriteriaChecks.length} AC verified`;
      bullets = structured.decision.summary;
      if (structured.decision.decision === 'ESCALATE') status = 'changes';
    }

    if (activeRole === role) {
      status = 'running';
    }

    return { role, runs, tokens, costUsd, model, status, headline, bullets, findings };
  });
}

function LiveRoleHeadline({
  role,
  active,
  fallback,
}: {
  role: string;
  active: boolean;
  fallback: string;
}) {
  const phrase = useRotatingStatus(role, active, 2500);
  if (!active) return <>{fallback}</>;
  return (
    <Swap id={phrase}>
      <Shimmer active>{phrase}</Shimmer>
    </Swap>
  );
}

export function AgentOrchestratorPanel({
  detail,
  modelsCatalog,
}: {
  detail: JobDetailResponse;
  modelsCatalog?: SystemModelsResponse | null;
}) {
  const reduce = useReducedMotion();
  const lanes = React.useMemo(() => buildLanes(detail), [detail]);
  const [expandedRole, setExpandedRole] = React.useState<string | null>(null);

  // Replay animation state
  const [replaying, setReplaying] = React.useState(false);
  const [replayIndex, setReplayIndex] = React.useState(-1);
  const [packets, setPackets] = React.useState<PacketSpec[]>([]);
  const timersRef = React.useRef<number[]>([]);
  const packetIdRef = React.useRef(1);

  // Layout geometry measurement for orthogonal SVG connector rails & edge ports
  const rootRef = React.useRef<HTMLDivElement>(null);
  const leadRef = React.useRef<HTMLSpanElement>(null);
  const planRef = React.useRef<HTMLOListElement>(null);
  const summaryRef = React.useRef<HTMLSpanElement>(null);
  const laneRefs = React.useRef<Map<string, HTMLElement>>(new Map());
  const [geo, setGeo] = React.useState<Geo | null>(null);

  const registerLane = React.useCallback((role: string, el: HTMLElement | null) => {
    if (el) laneRefs.current.set(role, el);
    else laneRefs.current.delete(role);
  }, []);

  const measure = React.useCallback(() => {
    const root = rootRef.current;
    const lead = leadRef.current;
    const plan = planRef.current;
    const summary = summaryRef.current;
    if (!root || !lead || !plan || !summary) return;

    const rb = root.getBoundingClientRect();
    const lb = lead.getBoundingClientRect();
    const pb = plan.getBoundingClientRect();
    const sb = summary.getBoundingClientRect();
    if (rb.width === 0 || rb.height === 0) return;

    const rail = Math.round(lb.left - rb.left + lb.width / 2);
    const leadY = Math.round(lb.bottom - rb.top);
    const planBottom = pb.bottom - rb.top;
    const summaryY = Math.round(sb.top - rb.top);

    // Align connector stubs right above/below each card's left avatar icon (~28px inset)
    const raw: Array<{ role: string; x: number; top: number; bottom: number }> = [];
    for (const lane of lanes) {
      const el = laneRefs.current.get(lane.role);
      if (!el) continue;
      const b = el.getBoundingClientRect();
      raw.push({
        role: lane.role,
        x: Math.round(b.left - rb.left + 30),
        top: Math.round(b.top - rb.top),
        bottom: Math.round(b.bottom - rb.top),
      });
    }
    if (raw.length === 0) return;

    // Group lanes into visual rows by top coordinate
    const rowTops: number[] = [];
    for (const item of raw) {
      if (!rowTops.some((t) => Math.abs(t - item.top) < 12)) {
        rowTops.push(item.top);
      }
    }
    rowTops.sort((a, b) => a - b);

    const rowOf = (top: number) => rowTops.findIndex((t) => Math.abs(t - top) < 12);
    const inRow = (row: number) => raw.filter((item) => rowOf(item.top) === row);

    const rowBottom = rowTops.map((_, row) => Math.max(...inRow(row).map((c) => c.bottom)));
    const rowRight = rowTops.map((_, row) => Math.max(...inRow(row).map((c) => c.x)));

    // Shared horizontal bus sits at the exact midpoint between rows (and between plan & row 0)
    const above = rowTops.map((top, row) =>
      Math.round(row === 0 ? (planBottom + top) / 2 : (rowBottom[row - 1]! + top) / 2),
    );
    const below = rowTops.map((_, row) =>
      row < rowTops.length - 1
        ? above[row + 1]!
        : Math.round((rowBottom[row]! + summaryY) / 2),
    );

    const laneGeo: Record<string, LaneGeo> = {};
    for (const item of raw) {
      laneGeo[item.role] = { ...item, row: rowOf(item.top) };
    }

    const next: Geo = {
      width: Math.round(rb.width),
      height: Math.round(rb.height),
      rail,
      leadY,
      summaryY,
      above,
      below,
      rowRight,
      lanes: laneGeo,
    };

    setGeo((prev) => (prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  }, [lanes]);

  React.useLayoutEffect(() => {
    measure();
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(root);
    window.addEventListener('resize', measure);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [measure, expandedRole]);

  const stopReplay = React.useCallback(() => {
    for (const t of timersRef.current) window.clearTimeout(t);
    timersRef.current = [];
    setReplaying(false);
    setReplayIndex(-1);
    setPackets([]);
  }, []);

  React.useEffect(() => () => stopReplay(), [stopReplay]);

  const firePacket = React.useCallback((d: string, color: string) => {
    if (!d) return;
    const id = packetIdRef.current++;
    setPackets((prev) => [...prev, { id, d, color }]);
    const timer = window.setTimeout(() => {
      setPackets((prev) => prev.filter((p) => p.id !== id));
    }, 850);
    timersRef.current.push(timer);
  }, []);

  const startReplay = React.useCallback(() => {
    stopReplay();
    if (!geo || lanes.length === 0) return;
    setReplaying(true);
    lanes.forEach((lane, idx) => {
      const color = teamOf(lane.role).color;
      const t1 = window.setTimeout(() => {
        setReplayIndex(idx);
        firePacket(dispatchPath(geo, lane.role), color);
      }, idx * 420);
      const t2 = window.setTimeout(() => {
        firePacket(returnPath(geo, lane.role), color);
      }, idx * 420 + 260);
      timersRef.current.push(t1, t2);
    });
    const endTimer = window.setTimeout(() => {
      setReplaying(false);
      setReplayIndex(lanes.length);
    }, lanes.length * 420 + 700);
    timersRef.current.push(endTimer);
  }, [firePacket, geo, lanes, stopReplay]);

  const { job } = detail;
  const isActive = ACTIVE_STAGES.has(job.stage);
  const liveStagePhrase = useRotatingStatus(job.stage, isActive, 2600);
  const completedLanes = lanes.filter((l) => l.status === 'passed' || l.status === 'changes').length;
  const totalTokens = detail.usage.reduce((s, u) => s + u.inputTokens + u.outputTokens, 0);

  return (
    <OpsPanel
      title="Agent orchestrator"
      subtitle="Ghost plans by team, dispatches isolated agents, verifies deterministic checks, and merges results."
    >
      <div ref={rootRef} className="relative">
        {/* Orthogonal SVG connector trunk, shared row buses, colored stubs & edge port dots */}
        {geo && (
          <svg
            width={geo.width}
            height={geo.height}
            viewBox={`0 0 ${geo.width} ${geo.height}`}
            className="pointer-events-none absolute inset-0 z-20 hidden overflow-visible text-foreground/20 sm:block"
            aria-hidden="true"
          >
            {/* Left vertical trunk from Ghost Lead down to Summary */}
            <path
              d={`M${geo.rail},${geo.leadY} V${geo.summaryY}`}
              fill="none"
              stroke="currentColor"
              strokeWidth={1.25}
            />
            {/* One horizontal bus above each row, terminating at the last card's stub in that row */}
            {geo.above.map((y, row) => (
              <path
                key={`bus-a-${row}`}
                d={`M${geo.rail},${y} H${geo.rowRight[row]}`}
                fill="none"
                stroke="currentColor"
                strokeWidth={1.25}
              />
            ))}
            {/* One horizontal bus below the final row */}
            {geo.below.length > 0 && (
              <path
                d={`M${geo.rail},${geo.below[geo.below.length - 1]} H${geo.rowRight[geo.below.length - 1]}`}
                fill="none"
                stroke="currentColor"
                strokeWidth={1.25}
              />
            )}

            {lanes.map((lane, idx) => {
              const l = geo.lanes[lane.role];
              if (!l) return null;
              const color = teamOf(lane.role).color;
              const busy = lane.status === 'running' || (replaying && replayIndex === idx);
              const on = replaying
                ? idx <= replayIndex
                : lane.status !== 'idle';
              const back = replaying
                ? idx < replayIndex
                : lane.status === 'passed' || lane.status === 'changes' || lane.status === 'failed';

              return (
                <g key={lane.role}>
                  {/* Live animated dispatch dash while this agent is working */}
                  {busy && (
                    <motion.path
                      d={dispatchPath(geo, lane.role)}
                      fill="none"
                      stroke={color}
                      strokeWidth={1.75}
                      strokeLinecap="round"
                      strokeDasharray="2 8"
                      initial={{ strokeDashoffset: 0, opacity: 0 }}
                      animate={
                        reduce
                          ? { opacity: 0.9 }
                          : { strokeDashoffset: -40, opacity: 0.9 }
                      }
                      transition={{
                        strokeDashoffset: { duration: 1.2, repeat: Infinity, ease: 'linear' },
                        opacity: { duration: 0.24 },
                      }}
                    />
                  )}
                  {/* Top vertical stub from shared row bus into card top edge */}
                  <path
                    d={`M${l.x},${geo.above[l.row]} V${l.top}`}
                    fill="none"
                    stroke={on ? color : 'currentColor'}
                    strokeWidth={1.25}
                    strokeDasharray={on ? undefined : '3 3'}
                    style={{ transition: 'stroke 240ms' }}
                  />
                  {/* Bottom vertical stub from card bottom edge down to next shared bus */}
                  <path
                    d={`M${l.x},${l.bottom} V${geo.below[l.row]}`}
                    fill="none"
                    stroke={back ? color : 'currentColor'}
                    strokeWidth={1.25}
                    strokeDasharray={back ? undefined : '3 3'}
                    style={{ transition: 'stroke 240ms' }}
                  />
                  {/* Top border port dot */}
                  <circle
                    cx={l.x}
                    cy={l.top}
                    r={3.5}
                    fill={on ? color : 'var(--background)'}
                    stroke={on ? color : 'currentColor'}
                    strokeWidth={1.25}
                    style={{ transition: 'fill 240ms, stroke 240ms' }}
                  />
                  {/* Bottom border port dot */}
                  <circle
                    cx={l.x}
                    cy={l.bottom}
                    r={3.5}
                    fill={back ? color : 'var(--background)'}
                    stroke={back ? color : 'currentColor'}
                    strokeWidth={1.25}
                    style={{ transition: 'fill 240ms, stroke 240ms' }}
                  />
                </g>
              );
            })}

            {/* Traveling glowing packets during Replay cycle */}
            {!reduce &&
              packets.map((pkt) => (
                <g key={pkt.id}>
                  <motion.path
                    d={pkt.d}
                    fill="none"
                    stroke={pkt.color}
                    strokeWidth={2}
                    strokeLinecap="round"
                    initial={{ pathLength: 0, opacity: 1 }}
                    animate={{ pathLength: 1, opacity: [1, 1, 0] }}
                    transition={{
                      pathLength: { duration: 0.65, ease: [0.4, 0, 0.2, 1] },
                      opacity: { duration: 0.9, times: [0, 0.72, 1] },
                    }}
                  />
                  <motion.circle
                    r={3.5}
                    fill={pkt.color}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: [0, 1, 1, 0] }}
                    transition={{ duration: 0.75, times: [0, 0.1, 0.85, 1] }}
                  >
                    <animateMotion dur="0.65s" path={pkt.d} fill="freeze" />
                  </motion.circle>
                </g>
              ))}
          </svg>
        )}

        {/* Lead Row: Ghost */}
        <div className="relative z-10 flex flex-wrap items-center gap-3">
          <span ref={leadRef} className="relative z-30 flex h-9 w-9 shrink-0 items-center justify-center">
            <BotAvatar type="ghost" size={38} state={isActive || replaying ? 'working' : 'default'} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-foreground">
              Ghost
              <span className="font-normal text-muted-foreground">Lead</span>
              <ModeChip
                label={
                  job.pendingCheckpoint
                    ? `approve:${job.pendingCheckpoint}`
                    : isActive
                      ? liveStagePhrase
                      : job.stage
                }
                tone={
                  job.stage === 'merged'
                    ? 'positive'
                    : job.stage === 'rejected'
                      ? 'danger'
                      : job.stage === 'awaiting_approval' || job.stage === 'needs_human'
                        ? 'warning'
                        : 'neutral'
                }
              />
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {job.issueTitle} · {job.id} · round {job.round}/{job.roundLimit}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {replaying ? (
              <button
                type="button"
                onClick={stopReplay}
                className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-accent cursor-pointer"
              >
                <Stop className="h-3.5 w-3.5" />
                Stop
              </button>
            ) : (
              <button
                type="button"
                onClick={startReplay}
                className="inline-flex items-center gap-1.5 rounded-full bg-foreground px-3 py-1.5 text-xs font-semibold text-background hover:opacity-90 cursor-pointer"
              >
                {replayIndex >= lanes.length ? (
                  <Repeat className="h-3.5 w-3.5" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                {replayIndex >= lanes.length ? 'Replay again' : 'Replay cycle'}
              </button>
            )}
          </div>
        </div>

        {/* 4 Team Plan Lines */}
        <ol ref={planRef} className="relative z-10 mt-3 space-y-1.5 sm:pl-12" aria-label="Execution teams">
          {TEAMS.map((team, i) => {
            const teamLanes = lanes.filter((l) => team.roles.includes(l.role));
            if (teamLanes.length === 0) return null;
            return (
              <motion.li
                key={team.id}
                className="flex items-start gap-2 text-xs"
                initial={reduce ? false : { opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...heightSpring, delay: reduce ? 0 : 0.06 + i * 0.07 }}
              >
                <span
                  className="mt-1.5 size-2 shrink-0 rounded-full"
                  style={{ background: team.color }}
                />
                <span className="min-w-0 leading-relaxed">
                  <span className="font-semibold text-foreground">{team.label}</span>
                  <span className="text-muted-foreground">
                    {' · '}
                    {replaying ? <StreamText text={team.plan} /> : team.plan}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {' · '}
                    {teamLanes.length} agent{teamLanes.length === 1 ? '' : 's'}
                  </span>
                </span>
              </motion.li>
            );
          })}
        </ol>

        {/* Agent Lanes Grid */}
        <div className="relative z-10 mt-9 grid grid-cols-1 gap-x-3 gap-y-9 sm:grid-cols-2 sm:pl-12 lg:grid-cols-3">
          {lanes.map((lane, index) => {
            const team = teamOf(lane.role);
            const isWorking = lane.status === 'running' || (replaying && replayIndex === index);
            const isOpen = expandedRole === lane.role;
            const hasDetails = lane.bullets.length > 0 || lane.findings.length > 0;

            return (
              <motion.div
                key={lane.role}
                ref={(el) => registerLane(lane.role, el)}
                className="relative"
                initial={reduce ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ ...heightSpring, delay: reduce ? 0 : index * 0.035 }}
              >
                <div
                  className={cn(
                    'flex h-full flex-col gap-2 rounded-2xl border bg-background p-3.5 transition-colors duration-200',
                    lane.status === 'failed'
                      ? 'border-rose-500/45'
                      : lane.status === 'changes'
                        ? 'border-amber-500/45'
                        : 'border-border',
                    lane.status === 'idle' && !isWorking && 'opacity-70',
                  )}
                  style={
                    isWorking
                      ? { borderColor: `color-mix(in srgb, ${team.color} 55%, transparent)` }
                      : undefined
                  }
                >
                  <div className="flex items-center gap-2.5">
                    <AgentAvatar
                      role={lane.role}
                      status={isWorking ? 'running' : lane.status}
                      size={34}
                      borderless
                    />
                    <span className="min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
                      {roleLabel(lane.role)}
                    </span>
                    <ModeChip
                      label={
                        isWorking
                          ? 'Active'
                          : lane.status === 'passed'
                            ? 'Done'
                            : lane.status === 'changes'
                              ? 'Review'
                              : lane.status === 'failed'
                                ? 'Blocked'
                                : 'Queued'
                      }
                      tone={
                        lane.status === 'passed'
                          ? 'positive'
                          : lane.status === 'changes'
                            ? 'warning'
                            : lane.status === 'failed'
                              ? 'danger'
                              : 'neutral'
                      }
                    />
                  </div>

                  <p className="min-h-4 truncate text-xs text-foreground/90" title={lane.headline}>
                    <LiveRoleHeadline
                      role={lane.role}
                      active={isWorking}
                      fallback={lane.headline}
                    />
                  </p>

                  <div className="mt-auto flex items-center justify-between gap-2 pt-1 text-[11px] text-muted-foreground">
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      {isWorking ? (
                        <AgentOrb state={roleToOrbState(lane.role)} orbSize={20} active />
                      ) : lane.status === 'passed' ? (
                        <DrawCheck className="text-emerald-500" />
                      ) : (
                        <StatusDot
                          tone={
                            lane.status === 'failed'
                              ? 'danger'
                              : lane.status === 'changes'
                                ? 'warning'
                                : 'neutral'
                          }
                        />
                      )}
                      <span className="truncate font-mono text-[10px]">
                        {(() => {
                          if (lane.model) return lane.model;
                          const assigned = modelsCatalog?.roleAssignments[lane.role];
                          if (!assigned) return 'auto';
                          const desc = modelsCatalog?.models.find((m) => m.id === assigned.model);
                          return desc?.label ?? assigned.model;
                        })()}
                      </span>
                    </span>
                    <span className="shrink-0 font-mono text-[10px] tabular-nums">
                      {lane.tokens > 0
                        ? `${formatCompactTokens(lane.tokens)} · ${formatCurrency(lane.costUsd)}`
                        : '—'}
                    </span>
                  </div>

                  {hasDetails && (
                    <>
                      <button
                        type="button"
                        onClick={() => setExpandedRole(isOpen ? null : lane.role)}
                        aria-expanded={isOpen}
                        className="flex items-center justify-between border-t border-border/70 pt-2 text-[10px] font-medium text-muted-foreground hover:text-foreground cursor-pointer"
                      >
                        <span>{isOpen ? 'Hide output' : 'View output'}</span>
                        <ChevronDown
                          className={cn(
                            'h-3.5 w-3.5 transition-transform duration-200',
                            isOpen && 'rotate-180',
                          )}
                        />
                      </button>
                      <Collapse open={isOpen}>
                        <div className="space-y-1.5 pt-1 text-[11px] text-muted-foreground">
                          {lane.bullets.map((b, bi) => (
                            <p key={bi} className="leading-snug text-foreground/85">
                              • {b}
                            </p>
                          ))}
                          {lane.findings.map((f, fi) => (
                            <div
                              key={fi}
                              className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[10px] text-foreground"
                            >
                              <span className="font-mono font-semibold">{f.location}:</span> {f.issue}
                            </div>
                          ))}
                        </div>
                      </Collapse>
                    </>
                  )}
                </div>
              </motion.div>
            );
          })}
        </div>

        {/* Summary Merge Footer */}
        <section aria-label="Summary" className="relative z-10 mt-8">
          <div className="flex flex-wrap items-center gap-3">
            <span
              ref={summaryRef}
              className="relative z-30 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-border bg-surface text-foreground"
            >
              {isActive || replaying ? (
                <AgentOrb state="weaving" orbSize={20} active />
              ) : (
                <DrawCheck
                  className={cn(
                    'size-4',
                    job.stage === 'merged'
                      ? 'text-emerald-500'
                      : job.stage === 'rejected'
                        ? 'text-rose-500'
                        : 'text-foreground',
                  )}
                />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-foreground">Summary</p>
              <p className="text-xs text-muted-foreground">
                <Swap id={`${completedLanes}-${job.stage}`}>
                  {completedLanes} of {lanes.length} agents reported · {formatCompactTokens(totalTokens)} tokens · {formatCurrency(job.costUsd)}
                </Swap>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {job.lastGateVerdict && (
                <ModeChip
                  label={`Gate ${job.lastGateVerdict}`}
                  tone={job.lastGateVerdict === 'PASS' ? 'positive' : 'danger'}
                />
              )}
              {job.prUrl && job.prNumber !== null && (
                <a
                  href={job.prUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-3 py-1 text-xs font-medium text-foreground hover:bg-accent"
                >
                  <GitPullRequest className="h-3 w-3" />
                  PR #{job.prNumber}
                  <ExternalLink className="h-3 w-3 text-muted-foreground" />
                </a>
              )}
            </div>
          </div>
        </section>
      </div>
    </OpsPanel>
  );
}
