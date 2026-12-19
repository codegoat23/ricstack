import * as React from 'react';
import { Rocket } from '@/components/icons';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input, Select, Textarea } from '@/components/ui/input';
import { api } from '@/lib/api';
import type { JobSummary } from '@/lib/types';

export interface SubmitIdeaDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultFigmaUrl?: string;
  onSubmitted: (job: JobSummary) => void;
}

export function SubmitIdeaDialog({
  open,
  onOpenChange,
  defaultFigmaUrl,
  onSubmitted,
}: SubmitIdeaDialogProps) {
  const [title, setTitle] = React.useState('');
  const [idea, setIdea] = React.useState('');
  const [figmaUrl, setFigmaUrl] = React.useState(defaultFigmaUrl ?? '');
  const [requesterEmail, setRequesterEmail] = React.useState('');
  const [repoMode, setRepoMode] = React.useState<'existing' | 'create'>('existing');
  const [targetRepoName, setTargetRepoName] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (open && !figmaUrl && defaultFigmaUrl) {
      setFigmaUrl(defaultFigmaUrl);
    }
  }, [open, defaultFigmaUrl, figmaUrl]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const { job } = await api.submitIdea({
        title,
        idea,
        ...(figmaUrl.trim() ? { figmaUrl: figmaUrl.trim() } : {}),
        ...(requesterEmail.trim() ? { requesterEmail: requesterEmail.trim() } : {}),
        repoMode,
        ...(repoMode === 'create' && targetRepoName.trim()
          ? { targetRepoName: targetRepoName.trim() }
          : {}),
      });
      setTitle('');
      setIdea('');
      setFigmaUrl('');
      setTargetRepoName('');
      onSubmitted(job);
      onOpenChange(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Submit Application Idea &amp; Figma Design</DialogTitle>
          <DialogDescription>
            RicStack will inspect your Figma design via MCP, author a specification &amp; architecture blueprint,
            email you for approval, then build, test, review, and deliver a GitHub PR.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3">
          {error && (
            <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-400">
              {error}
            </div>
          )}

          <div className="space-y-1">
            <label className="text-[11px] font-medium text-muted-foreground">Title *</label>
            <Input
              required
              placeholder="e.g. Expense Tracker Dashboard"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-medium text-muted-foreground">
              Application Idea &amp; Requirements *
            </label>
            <Textarea
              required
              rows={4}
              placeholder="Describe target users, core features, edge cases, and non-goals..."
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                Figma Design URL (optional)
              </label>
              <Input
                placeholder="https://www.figma.com/design/..."
                value={figmaUrl}
                onChange={(e) => setFigmaUrl(e.target.value)}
              />
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">
                Approval &amp; Progress Email (MailMoose)
              </label>
              <Input
                type="email"
                placeholder="founder@company.com"
                value={requesterEmail}
                onChange={(e) => setRequesterEmail(e.target.value)}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">Repository Mode</label>
              <Select
                value={repoMode}
                onChange={(e) => setRepoMode(e.target.value as 'existing' | 'create')}
              >
                <option value="existing">Target Existing Repository</option>
                <option value="create">Create New GitHub Repository</option>
              </Select>
            </div>

            {repoMode === 'create' && (
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-muted-foreground">
                  New Repository Name
                </label>
                <Input
                  placeholder="expense-tracker-app"
                  value={targetRepoName}
                  onChange={(e) => setTargetRepoName(e.target.value)}
                />
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <DialogClose render={<Button type="button" variant="ghost" />}>Cancel</DialogClose>
            <Button type="submit" disabled={busy}>
              <Rocket className="h-3.5 w-3.5" />
              {busy ? 'Launching...' : 'Launch Factory Job'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
