import * as React from 'react';
import { Countdown } from '@/components/arc/countdown/countdown';
import { Bell, Clock, Columns3, Cpu, Moon, Plus, Sun, TerminalSquare } from '@/components/icons';
import { AgentOrb, stageToOrbState, useRotatingStatus } from '@/components/space-ui/agent-orb';
import { Swap } from '@/features/operations/ops-motion';
import { StatusBadge } from '@/components/space-ui/status-badge';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { JobSummary, OverviewResponse } from '@/lib/types';
import { formatCurrency } from '@/lib/utils';

export interface TopBarProps {
  overview: OverviewResponse | null;
  connected: boolean;
  activeCount: number;
  activeStage?: string | null;
  attentionCount: number;
  totalJobs: number;
  viewMode: 'workbench' | 'board';
  onViewModeChange: (mode: 'workbench' | 'board') => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenSubmit: () => void;
  onOpenNotifications: () => void;
  /** Jobs resting on a model usage limit, soonest reset first. */
  pausedJobs?: JobSummary[];
  onSelectJob?: (jobId: string) => void;
}

export function TopBar({
  overview,
  connected,
  activeCount,
  activeStage,
  attentionCount,
  totalJobs,
  viewMode,
  onViewModeChange,
  theme,
  onToggleTheme,
  onOpenSubmit,
  onOpenNotifications,
  pausedJobs = [],
  onSelectJob,
}: TopBarProps) {
  const nextPaused = pausedJobs[0];
  const activeStatusPhrase = useRotatingStatus(activeStage ?? 'build', activeCount > 0, 2600);
  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-3.5">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex h-7 w-7 items-center justify-center rounded-md border border-primary/30 bg-primary/15 text-primary">
          <Cpu className="h-4 w-4" />
        </div>
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-xs font-semibold tracking-tight text-foreground">RicStack</span>
          <span className="text-border-strong">/</span>
          <span className="truncate font-mono text-xs text-muted-foreground">
            {overview?.projectName ?? 'workspace'}
          </span>
        </div>
        {connected ? (
          <StatusBadge
            tone="success"
            pulse
            label="SSE Live"
            className="hidden sm:inline-flex"
          />
        ) : (
          <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
            <AgentOrb state="connecting" orbSize={20} active />
            Reconnecting
          </span>
        )}
        {activeCount > 0 && (
          <span className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-[11px] font-medium text-primary">
            <AgentOrb state={stageToOrbState(activeStage)} orbSize={20} active />
            <Swap id={activeStatusPhrase}>
              <span>
                {activeCount > 1 ? `${activeCount} · ${activeStatusPhrase}` : activeStatusPhrase}
              </span>
            </Swap>
          </span>
        )}
        {nextPaused?.pausedUntil && (
          <button
            type="button"
            onClick={() => onSelectJob?.(nextPaused.id)}
            title={
              pausedJobs.length > 1
                ? `${pausedJobs.length} jobs are resting on a model usage limit. Showing the next to resume.`
                : 'This job is resting on a model usage limit and resumes on its own.'
            }
            className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-amber-500/35 bg-amber-500/10 py-0.5 pl-2.5 pr-1 text-[11px] font-medium text-amber-700 transition-colors hover:bg-amber-500/20 dark:text-amber-300 cursor-pointer"
          >
            <Clock className="h-3 w-3" />
            <span>
              {pausedJobs.length > 1 ? `${pausedJobs.length} resting · next in` : 'Resting · resumes in'}
            </span>
            <Countdown
              key={nextPaused.id}
              target={nextPaused.pausedUntil}
              units={['hours', 'minutes', 'seconds']}
              variant="compact"
              completeLabel="Resuming…"
              label="Next job resumes in"
            />
          </button>
        )}
      </div>

      <Tabs
        value={viewMode}
        onValueChange={(v) => onViewModeChange(v as 'workbench' | 'board')}
      >
        <TabsList>
          <TabsTrigger value="workbench">
            <TerminalSquare
              className="h-3.5 w-3.5"
              weight={viewMode === 'workbench' ? 'Filled' : 'Outline'}
            />
            Workbench
          </TabsTrigger>
          <TabsTrigger value="board">
            <Columns3
              className="h-3.5 w-3.5"
              weight={viewMode === 'board' ? 'Filled' : 'Outline'}
            />
            Board
          </TabsTrigger>
        </TabsList>
      </Tabs>

      <div className="flex items-center gap-2">
        <Badge variant="outline" className="hidden sm:inline-flex font-mono">
          {formatCurrency(overview?.totalCostUsd ?? 0)}
        </Badge>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onToggleTheme}
          aria-label="Toggle color theme"
          title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
        >
          {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
        </Button>
        <Button type="button" size="sm" onClick={onOpenSubmit}>
          <Plus className="h-3.5 w-3.5" />
          New Idea
        </Button>
        <Button
          type="button"
          variant="outline"
          size="icon"
          onClick={onOpenNotifications}
          aria-label="Open factory queue and notifications"
          title={`Factory Queue & Notifications (${totalJobs} jobs${attentionCount > 0 ? `, ${attentionCount} awaiting human` : ''})`}
          className="relative"
        >
          <Bell
            className="h-3.5 w-3.5"
            weight={attentionCount > 0 ? 'Filled' : 'Outline'}
          />
          {attentionCount > 0 ? (
            <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 font-mono text-[10px] font-semibold leading-none text-zinc-950 shadow-sm">
              {attentionCount > 9 ? '9+' : attentionCount}
            </span>
          ) : activeCount > 0 ? (
            <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-primary ring-2 ring-surface" />
          ) : null}
        </Button>
      </div>
    </header>
  );
}
