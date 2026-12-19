import * as React from 'react';
import { Send, User } from '@/components/icons';
import { AgentAvatar, type AgentAvatarStatus } from '@/components/space-ui/agent-avatar';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/input';
import { cn, formatRelativeTime } from '@/lib/utils';

export function MessageScroller({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-col gap-3 overflow-y-auto pr-1', className)}>
      {children}
    </div>
  );
}

export function Message({
  role,
  agentRole,
  agentStatus = 'idle',
  author,
  timestamp,
  children,
  className,
}: {
  role: 'user' | 'assistant' | 'system';
  agentRole?: string;
  agentStatus?: AgentAvatarStatus;
  author: string;
  timestamp?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex items-start gap-2.5', className)}>
      {role === 'user' ? (
        <div className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-primary/30 bg-primary/15 text-primary text-xs">
          <User className="h-3.5 w-3.5" />
        </div>
      ) : (
        <AgentAvatar
          role={agentRole ?? 'orchestrator'}
          status={agentStatus}
          size={24}
          className="mt-0.5"
        />
      )}
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-foreground">{author}</span>
          {timestamp && (
            <span className="font-mono text-[10px] text-muted-foreground">
              {formatRelativeTime(timestamp)}
            </span>
          )}
        </div>
        <div className="rounded-lg border border-border bg-card px-3 py-2 text-xs leading-relaxed text-foreground/90">
          {children}
        </div>
      </div>
    </div>
  );
}

export interface PromptInputProps {
  placeholder: string;
  submitLabel: string;
  disabled?: boolean;
  helperText?: string;
  onSubmit: (value: string) => Promise<void> | void;
  className?: string;
}

export function PromptInput({
  placeholder,
  submitLabel,
  disabled = false,
  helperText,
  onSubmit,
  className,
}: PromptInputProps) {
  const [value, setValue] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!value.trim() || disabled || busy) return;
    setBusy(true);
    try {
      await onSubmit(value.trim());
      setValue('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={handleSend}
      className={cn('rounded-lg border border-border-strong bg-surface p-2.5', className)}
    >
      <Textarea
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={placeholder}
        disabled={disabled || busy}
        rows={2}
        className="border-0 bg-transparent px-1 py-0.5 focus-visible:ring-0"
      />
      <div className="mt-2 flex items-center justify-between gap-2 border-t border-border pt-2">
        <span className="text-[11px] text-muted-foreground">{helperText ?? ''}</span>
        <Button type="submit" size="sm" disabled={disabled || busy || !value.trim()}>
          <Send className="h-3 w-3" />
          {busy ? 'Sending...' : submitLabel}
        </Button>
      </div>
    </form>
  );
}
