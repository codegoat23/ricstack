import * as React from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { cn } from '@/lib/utils';

/** Wise/Krietas panel with a calm hairline header and generous body spacing. */
export function OpsPanel({
  title,
  subtitle,
  actions,
  children,
  className,
  bodyClassName,
}: {
  title: string;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section
      className={cn(
        'min-w-0 w-full max-w-full overflow-hidden rounded-2xl border border-border bg-card text-card-foreground',
        className,
      )}
    >
      <header className="mx-5 mb-4 flex min-w-0 flex-wrap items-center justify-between gap-3 border-b border-border pt-5 pb-3 sm:mx-7 sm:pt-6">
        <div className="min-w-0">
          <h2 className="text-sm font-medium leading-5 text-foreground">{title}</h2>
          {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground">{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
      </header>
      <div className={cn('min-w-0 px-5 pb-5 sm:px-7 sm:pb-6', bodyClassName)}>{children}</div>
    </section>
  );
}

/** Wise/Krietas neutral KPI stat card. */
export function StatCard({
  label,
  value,
  sublabel,
  className,
}: {
  label: string;
  value: React.ReactNode;
  sublabel?: string;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'flex min-w-0 w-full flex-col justify-between gap-1.5 rounded-2xl border border-border/60 bg-surface p-4 sm:p-5',
        className,
      )}
    >
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <div className="text-xl font-semibold tracking-tight tabular-nums text-foreground sm:text-2xl">
        {value}
      </div>
      {sublabel ? <p className="truncate text-[11px] text-muted-foreground">{sublabel}</p> : null}
    </div>
  );
}

/** Krietas horizontal pill chip tabs (`SettingsTabs` pattern). */
export function OpsTabs<V extends string>({
  tabs,
  value,
  onChange,
  className,
}: {
  tabs: ReadonlyArray<{ readonly value: V; readonly label: string; readonly count?: number }>;
  value: V;
  onChange: (value: V) => void;
  className?: string;
}) {
  return (
    <div
      role="tablist"
      aria-label="Operations sections"
      className={cn(
        '-mx-1 flex items-center justify-center gap-2 overflow-x-auto px-1 pb-1 [scrollbar-width:none]',
        className,
      )}
    >
      {tabs.map((tab) => {
        const active = tab.value === value;
        return (
          <button
            key={tab.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(tab.value)}
            className={cn(
              'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-4 text-xs font-semibold whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer',
              active
                ? 'bg-foreground text-background'
                : 'bg-muted text-foreground hover:bg-accent',
            )}
          >
            <span>{tab.label}</span>
            {tab.count !== undefined && (
              <span
                className={cn(
                  'font-mono text-[10px]',
                  active ? 'opacity-75' : 'text-muted-foreground',
                )}
              >
                {tab.count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function StatusDot({
  tone,
  pulse,
}: {
  tone: 'positive' | 'warning' | 'danger' | 'neutral';
  pulse?: boolean;
}) {
  return (
    <span className="relative inline-flex size-2 shrink-0">
      {pulse ? (
        <span
          className={cn(
            'absolute inset-0 animate-ping rounded-full opacity-60',
            tone === 'positive' && 'bg-emerald-500',
            tone === 'warning' && 'bg-amber-500',
            tone === 'danger' && 'bg-rose-500',
          )}
        />
      ) : null}
      <span
        className={cn(
          'relative inline-flex size-2 rounded-full',
          tone === 'positive' && 'bg-emerald-500',
          tone === 'warning' && 'bg-amber-500',
          tone === 'danger' && 'bg-rose-500',
          tone === 'neutral' && 'bg-muted-foreground/45',
        )}
      />
    </span>
  );
}

export function ModeChip({
  label,
  tone = 'neutral',
  className,
}: {
  label: string;
  tone?: 'positive' | 'warning' | 'danger' | 'neutral';
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold',
        tone === 'positive' && 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300',
        tone === 'warning' && 'bg-amber-500/14 text-amber-600 dark:text-amber-300',
        tone === 'danger' && 'bg-rose-500/14 text-rose-600 dark:text-rose-300',
        tone === 'neutral' && 'bg-muted text-muted-foreground',
        className,
      )}
    >
      {label}
    </span>
  );
}

const BAR_TONE: Record<string, string> = {
  ok: 'bg-emerald-500/75',
  completed: 'bg-emerald-500/75',
  degraded: 'bg-amber-500/80',
  down: 'bg-rose-500/80',
  failed: 'bg-rose-500/80',
  none: 'bg-muted',
};

export function HistoryBars({
  items,
  label,
  className,
}: {
  items: Array<{ key: string; status: string; title: string }>;
  label: string;
  className?: string;
}) {
  const reduce = useReducedMotion();
  return (
    <div role="img" aria-label={label} className={cn('flex h-4 items-stretch gap-[3px]', className)}>
      <AnimatePresence initial={false} mode="popLayout">
        {items.map((item) => (
          <motion.span
            key={item.key}
            layout={!reduce}
            title={item.title}
            initial={reduce ? false : { opacity: 0, x: 6 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22, ease: 'easeOut' }}
            className={cn(
              'w-1.5 shrink-0 rounded-[2px] transition-colors duration-200',
              BAR_TONE[item.status] ?? BAR_TONE.none,
            )}
          />
        ))}
      </AnimatePresence>
    </div>
  );
}

export function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(Math.round(n));
}
