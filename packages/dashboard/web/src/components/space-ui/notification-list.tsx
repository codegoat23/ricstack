import * as React from 'react';
import { Bell, CheckCircle2, Mail, XCircle } from '@/components/icons';
import { AnimatePresence, motion } from 'motion/react';
import { Badge } from '@/components/ui/badge';
import { cn, formatRelativeTime } from '@/lib/utils';

export interface NotificationFeedItem {
  id: string;
  kind: 'email' | 'event';
  title: string;
  subtitle: string;
  meta?: string;
  status: 'ok' | 'error' | 'info';
  timestamp: string;
}

export function NotificationList({
  items,
  emptyLabel = 'No live notifications recorded yet.',
  className,
}: {
  items: NotificationFeedItem[];
  emptyLabel?: string;
  className?: string;
}) {
  if (items.length === 0) {
    return (
      <div className={cn('rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground', className)}>
        {emptyLabel}
      </div>
    );
  }

  return (
    <div className={cn('space-y-1.5', className)}>
      <AnimatePresence initial={false}>
        {items.map((item) => (
          <motion.div
            key={item.id}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16 }}
            className="flex items-start gap-2.5 rounded-lg border border-border bg-card px-3 py-2"
          >
            <div className="mt-0.5 shrink-0 text-muted-foreground">
              {item.kind === 'email' ? (
                <Mail className="h-3.5 w-3.5 text-sky-400" weight="Filled" />
              ) : item.status === 'error' ? (
                <XCircle className="h-3.5 w-3.5 text-rose-400" weight="Filled" />
              ) : item.status === 'ok' ? (
                <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" weight="Filled" />
              ) : (
                <Bell className="h-3.5 w-3.5 text-primary" weight="Filled" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="truncate text-xs font-medium text-foreground">{item.title}</span>
                <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                  {formatRelativeTime(item.timestamp)}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-muted-foreground break-words">{item.subtitle}</p>
              {item.meta && (
                <div className="mt-1">
                  <Badge variant="outline" className="font-mono text-[10px]">
                    {item.meta}
                  </Badge>
                </div>
              )}
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
