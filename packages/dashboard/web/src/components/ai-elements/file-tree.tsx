import * as React from 'react';
import { ChevronRight, FileCode2, FileJson, FileText, Folder, FolderOpen } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export interface TreeFileEntry {
  path: string;
  badge?: string;
  badgeVariant?: 'default' | 'success' | 'warning' | 'destructive' | 'info';
}

interface TreeNode {
  name: string;
  fullPath: string;
  isDir: boolean;
  entry?: TreeFileEntry;
  children: TreeNode[];
}

function buildTree(entries: TreeFileEntry[]): TreeNode[] {
  const root: TreeNode[] = [];

  for (const entry of entries) {
    const parts = entry.path.split('/').filter(Boolean);
    let current = root;
    let prefix = '';

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      prefix = prefix ? `${prefix}/${part}` : part;
      const isDir = i < parts.length - 1;
      let existing = current.find((n) => n.name === part && n.isDir === isDir);
      if (!existing) {
        existing = {
          name: part,
          fullPath: prefix,
          isDir,
          ...(isDir ? {} : { entry }),
          children: [],
        };
        current.push(existing);
      }
      current = existing.children;
    }
  }

  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) sortNodes(n.children);
  };
  sortNodes(root);
  return root;
}

function fileIcon(name: string) {
  if (name.endsWith('.json')) return <FileJson className="h-3.5 w-3.5 text-amber-400" />;
  if (name.endsWith('.md')) return <FileText className="h-3.5 w-3.5 text-sky-400" />;
  return <FileCode2 className="h-3.5 w-3.5 text-muted-foreground" />;
}

function TreeRow({
  node,
  depth,
  selectedPath,
  onSelect,
}: {
  node: TreeNode;
  depth: number;
  selectedPath: string | null;
  onSelect: (path: string) => void;
}) {
  const [open, setOpen] = React.useState(true);
  const isSelected = !node.isDir && selectedPath === node.fullPath;

  if (node.isDir) {
    return (
      <div>
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          style={{ paddingLeft: `${depth * 12 + 8}px` }}
          className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs text-muted-foreground hover:bg-accent/60 hover:text-foreground cursor-pointer"
        >
          <ChevronRight
            className={cn('h-3 w-3 shrink-0 transition-transform', open && 'rotate-90')}
          />
          {open ? (
            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-primary/90" />
          ) : (
            <Folder className="h-3.5 w-3.5 shrink-0 text-primary/70" />
          )}
          <span className="truncate font-mono text-[11px]">{node.name}</span>
        </button>
        {open &&
          node.children.map((child) => (
            <TreeRow
              key={child.fullPath}
              node={child}
              depth={depth + 1}
              selectedPath={selectedPath}
              onSelect={onSelect}
            />
          ))}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onSelect(node.fullPath)}
      style={{ paddingLeft: `${depth * 12 + 22}px` }}
      className={cn(
        'flex w-full items-center justify-between gap-2 rounded-md py-1 pr-2 text-left text-xs transition-colors cursor-pointer',
        isSelected
          ? 'bg-primary/15 text-foreground font-medium'
          : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {fileIcon(node.name)}
        <span className="truncate font-mono text-[11px]">{node.name}</span>
      </span>
      {node.entry?.badge && (
        <Badge variant={node.entry.badgeVariant ?? 'default'} className="font-mono text-[10px]">
          {node.entry.badge}
        </Badge>
      )}
    </button>
  );
}

export function FileTree({
  title,
  entries,
  selectedPath,
  onSelect,
  emptyLabel = 'No files available',
  className,
}: {
  title: string;
  entries: TreeFileEntry[];
  selectedPath: string | null;
  onSelect: (path: string) => void;
  emptyLabel?: string;
  className?: string;
}) {
  const tree = React.useMemo(() => buildTree(entries), [entries]);

  return (
    <div className={cn('rounded-lg border border-border bg-card', className)}>
      <div className="flex items-center justify-between border-b border-border bg-surface px-3 py-1.5">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {title}
        </span>
        <Badge variant="outline" className="font-mono text-[10px]">
          {entries.length}
        </Badge>
      </div>
      <div className="max-h-[480px] overflow-auto p-1.5">
        {tree.length === 0 ? (
          <div className="p-3 text-center text-xs text-muted-foreground">{emptyLabel}</div>
        ) : (
          tree.map((node) => (
            <TreeRow
              key={node.fullPath}
              node={node}
              depth={0}
              selectedPath={selectedPath}
              onSelect={onSelect}
            />
          ))
        )}
      </div>
    </div>
  );
}
