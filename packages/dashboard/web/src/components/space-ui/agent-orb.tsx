import * as React from 'react';
import { motion } from 'motion/react';
import { cn } from '@/lib/utils';

export interface AgentOrbProps {
  active?: boolean;
  size?: 'sm' | 'md';
  className?: string;
}

/**
 * Space UI-inspired procedural matrix loading/thinking orb.
 * Rendered strictly when an agent or pipeline stage is actively running.
 */
export function AgentOrb({ active = true, size = 'sm', className }: AgentOrbProps) {
  const dims = size === 'sm' ? 'h-4 w-4' : 'h-6 w-6';
  const dots = [0, 1, 2, 3, 4, 5, 6, 7, 8];

  return (
    <span
      aria-label={active ? 'Agent executing' : 'Agent idle'}
      className={cn(
        'relative inline-grid grid-cols-3 gap-[2px] rounded-md p-[2px]',
        active ? 'bg-primary/10 ring-1 ring-primary/30' : 'bg-secondary',
        dims,
        className,
      )}
    >
      {dots.map((i) => (
        <motion.span
          key={i}
          className={cn(
            'rounded-[1px]',
            active ? 'bg-primary' : 'bg-muted-foreground/35',
          )}
          animate={
            active
              ? {
                  opacity: [0.25, 1, 0.25],
                  scale: [0.75, 1, 0.75],
                }
              : { opacity: 0.4, scale: 0.9 }
          }
          transition={
            active
              ? {
                  duration: 1.15,
                  repeat: Infinity,
                  delay: ((i % 3) + Math.floor(i / 3)) * 0.12,
                  ease: 'easeInOut',
                }
              : { duration: 0.2 }
          }
        />
      ))}
    </span>
  );
}
