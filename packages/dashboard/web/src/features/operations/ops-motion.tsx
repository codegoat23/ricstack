import * as React from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { cn } from '@/lib/utils';

/** Bounce-free springs for calm operations UI (100ms–340ms). */
export const heightSpring = { type: 'spring', visualDuration: 0.28, bounce: 0 } as const;
export const glide = { type: 'spring', visualDuration: 0.14, bounce: 0 } as const;

export function Swap({
  id,
  children,
  className,
}: {
  id: string | number;
  children: React.ReactNode;
  className?: string;
}) {
  const reduce = useReducedMotion();
  return (
    <span className={cn('relative inline-grid', className)}>
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={id}
          className="col-start-1 row-start-1 inline-flex min-w-0 items-center gap-[inherit]"
          initial={reduce ? false : { opacity: 0, y: 2 }}
          animate={{ opacity: 1, y: 0, transition: { duration: 0.16, ease: 'easeOut' } }}
          exit={
            reduce
              ? { opacity: 0, transition: { duration: 0 } }
              : { opacity: 0, transition: { duration: 0.1 } }
          }
        >
          {children}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

export function RollingNumber({
  value,
  format = (n) => Math.round(n).toLocaleString(),
  className,
}: {
  value: number;
  format?: (n: number) => string;
  className?: string;
}) {
  const reduce = useReducedMotion();
  const [shown, setShown] = React.useState(value);
  const from = React.useRef(value);

  React.useEffect(() => {
    if (reduce || value <= from.current) {
      from.current = value;
      setShown(value);
      return;
    }
    const start = performance.now();
    const begin = from.current;
    const duration = Math.min(650, 100 * Math.max(3, Math.log10(value - begin + 1) * 2));
    let frame = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setShown(begin + (value - begin) * eased);
      if (p < 1) frame = requestAnimationFrame(tick);
      else from.current = value;
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value, reduce]);

  return <span className={cn('tabular-nums', className)}>{format(shown)}</span>;
}

export function Collapse({
  open,
  children,
  className,
}: {
  open: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          key="collapse"
          className={cn('overflow-hidden', className)}
          initial={reduce ? false : { height: 0, opacity: 0 }}
          animate={{
            height: 'auto',
            opacity: 1,
            transition: { height: heightSpring, opacity: { duration: 0.16, delay: 0.05 } },
          }}
          exit={
            reduce
              ? { height: 0, opacity: 0, transition: { duration: 0 } }
              : { height: 0, opacity: 0, transition: { height: heightSpring, opacity: { duration: 0.1 } } }
          }
        >
          <motion.div initial={reduce ? false : { y: 6 }} animate={{ y: 0, transition: heightSpring }}>
            {children}
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

export function Shimmer({
  active,
  children,
  className,
}: {
  active: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  return <span className={cn(active && 'k-ops-shimmer', className)}>{children}</span>;
}

export function DrawCheck({ className }: { className?: string }) {
  const reduce = useReducedMotion();
  return (
    <svg viewBox="0 0 16 16" className={cn('size-3.5 shrink-0', className)} aria-hidden>
      <circle cx="8" cy="8" r="7" fill="none" stroke="currentColor" strokeWidth="1.4" opacity="0.35" />
      <motion.path
        d="M5 8.2 7.1 10.3 11 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={reduce ? false : { pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.32, ease: 'easeOut', delay: 0.05 }}
      />
    </svg>
  );
}

export function StreamText({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const reduce = useReducedMotion();
  const chunks = React.useMemo(() => {
    const words = text.split(/(\s+)/);
    const out: string[] = [];
    for (let i = 0, n = 0; i < words.length; n += 1) {
      const size = 2 * (3 + ((n * 7 + text.length) % 5));
      out.push(words.slice(i, i + size).join(''));
      i += size;
    }
    return out;
  }, [text]);
  const [count, setCount] = React.useState(reduce ? chunks.length : 0);

  React.useEffect(() => {
    if (reduce) {
      setCount(chunks.length);
      return;
    }
    setCount(0);
    let n = 0;
    const timer = window.setInterval(() => {
      n += 1;
      setCount(n);
      if (n >= chunks.length) window.clearInterval(timer);
    }, 30);
    return () => window.clearInterval(timer);
  }, [chunks, reduce]);

  return (
    <span className={className}>
      {chunks.slice(0, count).map((chunk, i) => (
        <motion.span
          key={i}
          initial={reduce ? false : { opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.14 }}
        >
          {chunk}
        </motion.span>
      ))}
    </span>
  );
}

export function CountdownRing({
  cycle,
  periodMs,
  spinning,
}: {
  cycle: number;
  periodMs: number;
  spinning?: boolean;
}) {
  const reduce = useReducedMotion();
  const r = 6;
  const c = 2 * Math.PI * r;
  if (spinning) {
    return (
      <svg viewBox="0 0 16 16" className="size-4 animate-spin" aria-hidden>
        <circle
          cx="8"
          cy="8"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeDasharray={`${c * 0.3} ${c}`}
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 16 16" className="size-4 -rotate-90" aria-hidden>
      <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="1.6" />
      <circle
        key={cycle}
        cx="8"
        cy="8"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeDasharray={c}
        className={reduce ? undefined : 'k-ops-drain'}
        style={{ animationDuration: `${periodMs}ms`, ['--k-ring' as string]: `${c}` }}
      />
    </svg>
  );
}

export function useNow(intervalMs = 1000) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') setNow(Date.now());
    };
    const timer = window.setInterval(tick, intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}
