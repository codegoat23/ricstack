import * as React from 'react';
import { ArrowLeft, Cpu, ExternalLink } from '@/components/icons';
import { Checkpoint } from '@/components/ai-elements/checkpoint';
import { CodeBlock } from '@/components/ai-elements/code-block';
import { Confirmation } from '@/components/ai-elements/confirmation';
import { FileTree } from '@/components/ai-elements/file-tree';
import { Plan } from '@/components/ai-elements/plan';
import { StatusBadge } from '@/components/space-ui/status-badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import type { ApprovalTokenVerifyResponse, JobDetailResponse } from '@/lib/types';

export function ApprovalPage({ token }: { token: string }) {
  const [verify, setVerify] = React.useState<ApprovalTokenVerifyResponse | null>(null);
  const [detail, setDetail] = React.useState<JobDetailResponse | null>(null);
  const [selectedArtifact, setSelectedArtifact] = React.useState<string | null>(null);
  const [artifactText, setArtifactText] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [resultMsg, setResultMsg] = React.useState<string | null>(null);

  React.useEffect(() => {
    api.verifyApprovalToken(token).then((v) => {
      setVerify(v);
      if (v.job?.id) {
        api.getJobDetail(v.job.id).then((d) => {
          setDetail(d);
          const pref =
            d.artifacts.find((a) => a === 'architecture.md') ??
            d.artifacts.find((a) => a === 'decision.md') ??
            d.artifacts.find((a) => a === 'spec.md') ??
            d.artifacts[0] ??
            null;
          setSelectedArtifact(pref);
        });
      }
    });
  }, [token]);

  React.useEffect(() => {
    if (!detail?.job.id || !selectedArtifact) return;
    api
      .getJobArtifact(detail.job.id, selectedArtifact)
      .then((res) => setArtifactText(res.content))
      .catch(() => setArtifactText(''));
  }, [detail?.job.id, selectedArtifact]);

  const handleDecision = async (decision: 'approve' | 'changes' | 'reject', comment: string) => {
    setBusy(true);
    setResultMsg(null);
    try {
      const res = await api.submitTokenDecision(token, decision, comment);
      setResultMsg(`Recorded "${decision}" decision. Job ${res.job.id} transitioned to stage: ${res.job.stage}.`);
      setVerify((prev) => (prev ? { ...prev, valid: false, reason: 'already_used', job: res.job } : prev));
    } catch (err) {
      setResultMsg(`Error: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="flex h-12 items-center justify-between border-b border-border bg-surface px-4">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-md border border-primary/30 bg-primary/15 text-primary">
            <Cpu className="h-4 w-4" />
          </div>
          <span className="text-xs font-semibold">RicStack Human Approval</span>
          {verify?.checkpoint && (
            <StatusBadge tone="waiting" pulse={verify.valid} label={`checkpoint:${verify.checkpoint}`} />
          )}
        </div>
        <a href="/">
          <Button type="button" variant="outline" size="sm">
            <ArrowLeft className="h-3.5 w-3.5" />
            Open Workbench
          </Button>
        </a>
      </header>

      <main className="mx-auto max-w-5xl space-y-5 p-5">
        {!verify && <p className="text-xs text-muted-foreground">Verifying signed approval link...</p>}

        {resultMsg && (
          <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-xs text-emerald-500 dark:text-emerald-300">
            {resultMsg}
          </div>
        )}

        {verify && !verify.valid && (
          <div className="rounded-lg border border-border bg-card p-5 text-xs">
            <div className="font-semibold text-foreground">Approval Link Unavailable</div>
            <p className="mt-1 text-muted-foreground">
              This single-use signed link is <code className="font-mono">{verify.reason ?? 'invalid'}</code>.
              Visit the RicStack Workbench to view live pipeline status.
            </p>
          </div>
        )}

        {verify?.valid && verify.job && verify.checkpoint && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-mono text-xs text-muted-foreground">{verify.job.id}</div>
                <h1 className="text-base font-semibold text-foreground">{verify.job.issueTitle}</h1>
              </div>
              <div className="flex items-center gap-2 text-xs">
                {verify.job.figmaUrl && (
                  <a
                    href={verify.job.figmaUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    Figma Design <ExternalLink className="h-3 w-3" />
                  </a>
                )}
                {verify.job.prUrl && (
                  <a
                    href={verify.job.prUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-emerald-400 hover:underline"
                  >
                    PR #{verify.job.prNumber} <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>

            <Confirmation
              checkpoint={verify.checkpoint}
              title={`Approve ${verify.checkpoint} checkpoint for ${verify.job.issueTitle}`}
              description="Review the specification, architecture blueprint, and generated artifacts below before deciding."
              busy={busy}
              onDecision={handleDecision}
            />
          </>
        )}

        {detail && (
          <>
            <Checkpoint label="Specification, Architecture & Design Brief" />
            <Plan
              spec={detail.structured.spec}
              architecture={detail.structured.architecture}
              designBrief={detail.structured.designBrief}
              build={detail.structured.build}
            />

            <Checkpoint label="Raw Job Artifacts" />
            <div className="grid gap-3 lg:grid-cols-[240px_1fr]">
              <FileTree
                title="Artifacts"
                entries={detail.artifacts.map((p) => ({ path: p }))}
                selectedPath={selectedArtifact}
                onSelect={setSelectedArtifact}
              />
              {selectedArtifact && <CodeBlock filename={selectedArtifact} code={artifactText} />}
            </div>
          </>
        )}
      </main>
    </div>
  );
}
