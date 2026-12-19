import * as React from 'react';
import { Terminal as TerminalIcon, WrapText } from '@/components/icons';
import { CopyButton } from '@/components/space-ui/copy-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn, formatDuration } from '@/lib/utils';

export interface TerminalProps {
  title: string;
  command?: string;
  output: string;
  exitCode?: number | null;
  durationMs?: number | null;
  className?: string;
}

export function Terminal({
  title,
  command,
  output,
  exitCode,
  durationMs,
  className,
}: TerminalProps) {
  const [wrap, setWrap] = React.useState(true);

  return (
    <div className={cn('overflow-hidden rounded-lg border border-border bg-[#07080a] text-zinc-200', className)}>
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 bg-zinc-900/80 px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <TerminalIcon className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
          <span className="truncate font-mono text-xs font-medium text-zinc-200">{title}</span>
          {exitCode !== undefined && exitCode !== null && (
            <Badge variant={exitCode === 0 ? 'success' : 'destructive'} className="font-mono text-[10px]">
              exit {exitCode}
            </Badge>
          )}
          {durationMs !== undefined && durationMs !== null && (
            <span className="font-mono text-[10px] text-zinc-400">{formatDuration(durationMs)}</span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setWrap((w) => !w)}
            title="Toggle line wrap"
            className="h-6 w-6 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <WrapText className="h-3.5 w-3.5" />
          </Button>
          <CopyButton value={output} className="h-6 w-6 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100" />
        </div>
      </div>

      {command && (
        <div className="border-b border-zinc-800/70 bg-zinc-950 px-3 py-1.5 font-mono text-[11px] text-emerald-400">
          $ {command}
        </div>
      )}

      <pre
        className={cn(
          'max-h-[380px] overflow-auto p-3 font-mono text-[11px] leading-relaxed text-zinc-300',
          wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre',
        )}
      >
        {output || '(no terminal output recorded)'}
      </pre>
    </div>
  );
}
