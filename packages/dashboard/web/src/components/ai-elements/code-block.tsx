import * as React from 'react';
import { FileCode2 } from '@/components/icons';
import { CopyButton } from '@/components/space-ui/copy-button';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

function inferLanguage(filename?: string): string {
  if (!filename) return 'text';
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'tsx',
    js: 'javascript',
    mjs: 'javascript',
    json: 'json',
    md: 'markdown',
    yaml: 'yaml',
    yml: 'yaml',
    diff: 'diff',
    log: 'log',
    css: 'css',
    html: 'html',
  };
  return map[ext] ?? ext;
}

export interface CodeBlockProps {
  code: string;
  filename?: string;
  language?: string;
  showLineNumbers?: boolean;
  className?: string;
}

export function CodeBlock({
  code,
  filename,
  language,
  showLineNumbers = true,
  className,
}: CodeBlockProps) {
  const lang = language ?? inferLanguage(filename);
  const lines = code.split(/\r?\n/);

  return (
    <div className={cn('flex flex-col overflow-hidden rounded-lg border border-border bg-card', className)}>
      <div className="flex items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">
          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="truncate font-mono text-xs font-medium text-foreground">
            {filename ?? 'snippet'}
          </span>
          <Badge variant="outline" className="font-mono text-[10px]">
            {lang}
          </Badge>
          <span className="font-mono text-[10px] text-muted-foreground">{lines.length} lines</span>
        </div>
        <CopyButton value={code} label="Copy" />
      </div>

      <div className="max-h-[520px] overflow-auto bg-[#090a0d] p-3 font-mono text-[11px] leading-relaxed text-zinc-200">
        {lines.map((line, i) => {
          const isDiffAdd = lang === 'diff' && line.startsWith('+') && !line.startsWith('+++');
          const isDiffDel = lang === 'diff' && line.startsWith('-') && !line.startsWith('---');
          const isDiffHunk = lang === 'diff' && line.startsWith('@@');
          return (
            <div
              key={i}
              className={cn(
                'flex gap-3 px-1',
                isDiffAdd && 'bg-emerald-500/12 text-emerald-300',
                isDiffDel && 'bg-rose-500/12 text-rose-300',
                isDiffHunk && 'bg-sky-500/12 text-sky-300',
              )}
            >
              {showLineNumbers && (
                <span className="w-8 shrink-0 select-none text-right text-zinc-600">{i + 1}</span>
              )}
              <span className="whitespace-pre-wrap break-all">{line || ' '}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
