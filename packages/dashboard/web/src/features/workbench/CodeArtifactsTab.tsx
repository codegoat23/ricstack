import * as React from 'react';
import { CodeBlock } from '@/components/ai-elements/code-block';
import { FileTree, type TreeFileEntry } from '@/components/ai-elements/file-tree';
import { api } from '@/lib/api';
import type { JobDetailResponse, JobDiffResponse } from '@/lib/types';

export function CodeArtifactsTab({ detail }: { detail: JobDetailResponse }) {
  const [selectedArtifact, setSelectedArtifact] = React.useState<string | null>(null);
  const [artifactContent, setArtifactContent] = React.useState<string>('');
  const [diff, setDiff] = React.useState<JobDiffResponse | null>(null);
  const [viewMode, setViewMode] = React.useState<'artifact' | 'diff'>('artifact');

  React.useEffect(() => {
    const preferred =
      detail.artifacts.find((a) => a === 'architecture.md') ??
      detail.artifacts.find((a) => a === 'spec.md') ??
      detail.artifacts.find((a) => a === 'build.md') ??
      detail.artifacts[0] ??
      null;
    setSelectedArtifact(preferred);
    setViewMode('artifact');

    api
      .getJobDiff(detail.job.id)
      .then((d) => setDiff(d))
      .catch(() => setDiff(null));
  }, [detail.job.id, detail.artifacts.length]);

  React.useEffect(() => {
    if (!selectedArtifact) {
      setArtifactContent('');
      return;
    }
    api
      .getJobArtifact(detail.job.id, selectedArtifact)
      .then((res) => setArtifactContent(res.content))
      .catch(() => setArtifactContent('(Failed to load artifact)'));
  }, [detail.job.id, selectedArtifact]);

  const artifactEntries: TreeFileEntry[] = React.useMemo(
    () => detail.artifacts.map((p) => ({ path: p })),
    [detail.artifacts],
  );

  const diffEntries: TreeFileEntry[] = React.useMemo(
    () =>
      (diff?.files ?? []).map((f) => ({
        path: f.path,
        badge: f.status[0],
        badgeVariant:
          f.status.startsWith('A')
            ? 'success'
            : f.status.startsWith('D')
              ? 'destructive'
              : 'warning',
      })),
    [diff],
  );

  return (
    <div className="grid gap-3 lg:grid-cols-[260px_1fr]">
      <div className="space-y-3">
        <FileTree
          title="Job Artifacts"
          entries={artifactEntries}
          selectedPath={viewMode === 'artifact' ? selectedArtifact : null}
          onSelect={(p) => {
            setSelectedArtifact(p);
            setViewMode('artifact');
          }}
          emptyLabel="No job artifacts written yet."
        />

        <FileTree
          title={`Worktree Diff (${diff?.branch ?? detail.job.branch})`}
          entries={diffEntries}
          selectedPath={viewMode === 'diff' ? diffEntries[0]?.path ?? null : null}
          onSelect={() => setViewMode('diff')}
          emptyLabel={
            diff?.available === false
              ? 'Worktree cleaned up after terminal stage.'
              : 'No modified files against base branch.'
          }
        />
      </div>

      <div className="min-w-0">
        {viewMode === 'diff' && diff?.available ? (
          <CodeBlock
            filename={`${diff.baseBranch}...${diff.branch}.diff`}
            language="diff"
            code={diff.diffText || '(Empty diff)'}
          />
        ) : selectedArtifact ? (
          <CodeBlock filename={selectedArtifact} code={artifactContent} />
        ) : (
          <div className="rounded-lg border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
            Select a file from the File Tree to inspect its contents.
          </div>
        )}
      </div>
    </div>
  );
}
