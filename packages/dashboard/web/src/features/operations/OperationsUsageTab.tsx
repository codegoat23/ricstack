import * as React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { AgentAvatar } from '@/components/space-ui/agent-avatar';
import type { JobDetailResponse } from '@/lib/types';
import { cn, formatCurrency } from '@/lib/utils';
import { RollingNumber } from './ops-motion';
import { formatCompactTokens, OpsPanel } from './ops-ui';

const SEGMENTS = [
  { key: 'cached', label: 'From cache', className: 'bg-(--chart-cache)' },
  { key: 'fresh', label: 'New input', className: 'bg-(--chart-input)' },
  { key: 'output', label: 'Output', className: 'bg-(--chart-output)' },
] as const;

function CacheRing({ value }: { value: number }) {
  const reduce = useReducedMotion();
  const r = 18;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 44 44" className="size-12 shrink-0 -rotate-90" aria-hidden="true">
      <circle cx="22" cy="22" r={r} fill="none" strokeWidth="5" className="stroke-muted" />
      <motion.circle
        cx="22"
        cy="22"
        r={r}
        fill="none"
        strokeWidth="5"
        strokeLinecap="round"
        strokeDasharray={c}
        initial={reduce ? false : { strokeDashoffset: c }}
        animate={{ strokeDashoffset: c * (1 - Math.max(0, Math.min(1, value))) }}
        transition={{ type: 'spring', visualDuration: 0.6, bounce: 0 }}
        className="stroke-(--chart-cache)"
      />
    </svg>
  );
}

export function OperationsUsageTab({ detail }: { detail: JobDetailResponse }) {
  const { usage, job } = detail;

  const totals = React.useMemo(() => {
    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    let costUsd = 0;
    for (const u of usage) {
      input += u.inputTokens;
      output += u.outputTokens;
      cacheRead += u.cacheReadTokens;
      cacheWrite += u.cacheWriteTokens;
      costUsd += u.costUsd;
    }
    return {
      input,
      output,
      cacheRead,
      cacheWrite,
      totalTokens: input + output,
      costUsd: costUsd || job.costUsd,
      calls: usage.length,
    };
  }, [usage, job.costUsd]);

  const byStage = React.useMemo(() => {
    const map = new Map<
      string,
      { key: string; label: string; cached: number; fresh: number; output: number; costUsd: number }
    >();
    for (const u of usage) {
      const key = `r${u.round}-${u.stage}`;
      const existing = map.get(key) ?? {
        key,
        label: `R${u.round} · ${u.stage.replace(/_/g, ' ')}`,
        cached: 0,
        fresh: 0,
        output: 0,
        costUsd: 0,
      };
      const cached = Math.min(u.cacheReadTokens, u.inputTokens);
      existing.cached += cached;
      existing.fresh += Math.max(0, u.inputTokens - cached);
      existing.output += u.outputTokens;
      existing.costUsd += u.costUsd;
      map.set(key, existing);
    }
    return Array.from(map.values());
  }, [usage]);

  const byAgent = React.useMemo(() => {
    const map = new Map<
      string,
      { role: string; calls: number; tokens: number; costUsd: number; model: string }
    >();
    for (const u of usage) {
      const existing = map.get(u.role) ?? {
        role: u.role,
        calls: 0,
        tokens: 0,
        costUsd: 0,
        model: u.model,
      };
      existing.calls += 1;
      existing.tokens += u.inputTokens + u.outputTokens;
      existing.costUsd += u.costUsd;
      existing.model = u.model;
      map.set(u.role, existing);
    }
    return Array.from(map.values()).sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens);
  }, [usage]);

  const stagePeak = Math.max(1, ...byStage.map((r) => r.cached + r.fresh + r.output));
  const agentPeak = Math.max(1, ...byAgent.map((r) => r.tokens));
  const cacheShare = totals.input > 0 ? Math.min(1, totals.cacheRead / totals.input) : 0;

  return (
    <div className="space-y-6">
      <OpsPanel
        title="Token usage"
        subtitle={`${job.id} · ${totals.calls.toLocaleString()} model call${totals.calls === 1 ? '' : 's'}`}
      >
        <div className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {SEGMENTS.map((s) => (
            <span key={s.key} className="flex items-center gap-1.5">
              <span className={cn('size-2.5 rounded-[3px]', s.className)} />
              {s.label}
            </span>
          ))}
        </div>

        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_16rem]">
          <div>
            <div className="mb-2 grid grid-cols-[8.5rem_minmax(0,1fr)_4.2rem_4.5rem] gap-3 text-[11px] text-muted-foreground">
              <span>Stage</span>
              <span />
              <span className="text-right">Tokens</span>
              <span className="text-right">Cost</span>
            </div>
            {byStage.length > 0 ? (
              <ul className="space-y-3">
                {byStage.map((row) => {
                  const total = row.cached + row.fresh + row.output;
                  return (
                    <li
                      key={row.key}
                      className="grid grid-cols-[8.5rem_minmax(0,1fr)_4.2rem_4.5rem] items-center gap-3 text-xs"
                    >
                      <span className="truncate font-medium capitalize text-foreground">
                        {row.label}
                      </span>
                      <span
                        className="flex h-2.5 overflow-hidden rounded-full bg-muted"
                        style={{ width: `${Math.max(6, (total / stagePeak) * 100)}%` }}
                      >
                        {SEGMENTS.map((s) => (
                          <span
                            key={s.key}
                            className={s.className}
                            style={{ width: `${total ? (row[s.key] / total) * 100 : 0}%` }}
                          />
                        ))}
                      </span>
                      <RollingNumber
                        className="text-right font-mono text-[11px] text-muted-foreground"
                        value={total}
                        format={formatCompactTokens}
                      />
                      <RollingNumber
                        className="text-right font-mono text-[11px] text-foreground"
                        value={row.costUsd}
                        format={formatCurrency}
                      />
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="rounded-2xl bg-surface px-4 py-6 text-center text-xs text-muted-foreground">
                No model calls recorded yet for this job.
              </p>
            )}
          </div>

          <aside className="space-y-3 rounded-2xl border border-dashed border-border p-4 text-xs">
            <div className="flex items-center gap-3">
              <CacheRing value={cacheShare} />
              <div>
                <p className="font-semibold text-foreground">Prompt cache</p>
                <p className="text-[11px] text-muted-foreground">
                  <RollingNumber value={cacheShare * 100} format={(n) => `${Math.round(n)}%`} /> of
                  input reused
                </p>
              </div>
            </div>
            <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
              {formatCompactTokens(totals.cacheRead)} of {formatCompactTokens(totals.input)} input
              tokens cached
            </p>
            <dl className="space-y-1.5 border-t border-border pt-3 text-[11px]">
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Input tokens</dt>
                <dd className="font-mono tabular-nums text-foreground">
                  {totals.input.toLocaleString()}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-muted-foreground">Output tokens</dt>
                <dd className="font-mono tabular-nums text-foreground">
                  {totals.output.toLocaleString()}
                </dd>
              </div>
            </dl>
          </aside>
        </div>

        <div className="mt-6 grid grid-cols-2 gap-4 border-t border-border pt-5 sm:grid-cols-4">
          <div>
            <p className="text-lg font-semibold text-foreground">
              <RollingNumber value={totals.costUsd} format={formatCurrency} />
            </p>
            <p className="text-[11px] text-muted-foreground">estimated cost</p>
          </div>
          <div>
            <p className="text-lg font-semibold tabular-nums text-foreground">
              <RollingNumber value={totals.calls} />
            </p>
            <p className="text-[11px] text-muted-foreground">model calls</p>
          </div>
          <div>
            <p className="text-lg font-semibold tabular-nums text-foreground">
              <RollingNumber value={totals.cacheRead} format={formatCompactTokens} />
            </p>
            <p className="text-[11px] text-muted-foreground">cache read</p>
          </div>
          <div>
            <p className="text-lg font-semibold tabular-nums text-foreground">
              <RollingNumber value={totals.totalTokens} format={formatCompactTokens} />
            </p>
            <p className="text-[11px] text-muted-foreground">total tokens</p>
          </div>
        </div>
      </OpsPanel>

      <OpsPanel title="Usage by agent" subtitle="Model calls, tokens, and estimated USD spend per role.">
        {byAgent.length > 0 ? (
          <ul className="space-y-3">
            {byAgent.map((row) => (
              <li
                key={row.role}
                className="grid grid-cols-[10rem_minmax(0,1fr)_3.5rem_4.5rem] items-center gap-3 text-xs"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <AgentAvatar role={row.role} status="passed" size={24} />
                  <span className="truncate font-semibold text-foreground">{row.role}</span>
                </span>
                <span className="h-2 overflow-hidden rounded-full bg-muted">
                  <span
                    className="block h-full rounded-full bg-foreground/85"
                    style={{ width: `${Math.max(4, (row.tokens / agentPeak) * 100)}%` }}
                  />
                </span>
                <span className="text-right font-mono text-[11px] tabular-nums text-muted-foreground">
                  {row.calls}×
                </span>
                <RollingNumber
                  className="text-right font-mono text-[11px] text-foreground"
                  value={row.costUsd}
                  format={formatCurrency}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">No agent usage recorded yet.</p>
        )}
      </OpsPanel>
    </div>
  );
}
