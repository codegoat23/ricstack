import * as React from 'react';
import { CheckCircle2, Circle, Figma, Layers, ListChecks } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Progress } from '@/components/ui/progress';
import type {
  ArchitectureOutput,
  BuilderOutput,
  DesignBriefOutput,
  SpecOutput,
} from '@/lib/types';

export interface PlanProps {
  spec: SpecOutput | null;
  architecture: ArchitectureOutput | null;
  designBrief: DesignBriefOutput | null;
  build: BuilderOutput | null;
}

export function Plan({ spec, architecture, designBrief, build }: PlanProps) {
  const evidenceById = React.useMemo(() => {
    const map = new Map<string, { met: boolean; evidence: string }>();
    for (const ac of build?.acceptanceCriteria ?? []) {
      map.set(ac.id, { met: ac.met, evidence: ac.evidence });
    }
    return map;
  }, [build]);

  const totalCriteria = spec?.acceptanceCriteria.length ?? 0;
  const metCriteria =
    spec?.acceptanceCriteria.filter((ac) => evidenceById.get(ac.id)?.met).length ?? 0;

  if (!spec && !architecture && !designBrief) {
    return (
      <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
        Specification, architecture, and Figma design brief artifacts will appear here once those stages run.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {spec && (
        <section className="rounded-lg border border-border bg-card">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <ListChecks className="h-4 w-4 text-primary" />
              <h3 className="text-xs font-semibold text-foreground">Specification: {spec.title}</h3>
            </div>
            {totalCriteria > 0 && (
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] text-muted-foreground">
                  {metCriteria}/{totalCriteria} criteria verified
                </span>
                <Progress
                  value={metCriteria}
                  max={totalCriteria}
                  className="w-24"
                  indicatorClassName={metCriteria === totalCriteria ? 'bg-emerald-500' : 'bg-primary'}
                />
              </div>
            )}
          </div>
          <div className="space-y-3 p-3.5 text-xs">
            <ul className="list-disc space-y-1 pl-4 text-foreground/90">
              {spec.summary.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
            <div>
              <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Acceptance Criteria
              </div>
              <div className="space-y-1.5">
                {spec.acceptanceCriteria.map((ac) => {
                  const ev = evidenceById.get(ac.id);
                  return (
                    <div
                      key={ac.id}
                      className="flex items-start gap-2 rounded-md border border-border bg-background/60 px-2.5 py-2"
                    >
                      {ev?.met ? (
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      ) : (
                        <Circle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground/50" />
                      )}
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {ac.id}
                          </Badge>
                          <span className="text-foreground">{ac.description}</span>
                        </div>
                        <div className="font-mono text-[11px] text-muted-foreground">
                          Verify: {ac.verification}
                        </div>
                        {ev?.evidence && (
                          <div className="text-[11px] text-emerald-500 dark:text-emerald-400">
                            Evidence: {ev.evidence}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            {spec.outOfScope.length > 0 && (
              <div>
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Out of Scope
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {spec.outOfScope.map((o, i) => (
                    <Badge key={i} variant="outline">
                      {o}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {architecture && (
        <section className="rounded-lg border border-border bg-card">
          <div className="flex items-center gap-2 border-b border-border bg-surface px-3.5 py-2.5">
            <Layers className="h-4 w-4 text-sky-400" />
            <h3 className="text-xs font-semibold text-foreground">System Architecture Blueprint</h3>
          </div>
          <div className="space-y-3 p-3.5 text-xs">
            <div className="flex flex-wrap gap-1.5">
              {architecture.stackDecisions.map((s, i) => (
                <Badge key={i} variant="info">
                  {s}
                </Badge>
              ))}
            </div>
            {architecture.modules.length > 0 && (
              <div className="grid gap-2 md:grid-cols-2">
                {architecture.modules.map((m) => (
                  <div key={m.name} className="rounded-md border border-border bg-background/60 p-2.5">
                    <div className="font-mono text-xs font-semibold text-foreground">{m.name}</div>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">{m.responsibility}</p>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {m.paths.map((p) => (
                        <Badge key={p} variant="outline" className="font-mono text-[10px]">
                          {p}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {architecture.apiEndpoints.length > 0 && (
              <div>
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Endpoints &amp; Interfaces
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {architecture.apiEndpoints.map((ep, i) => (
                    <Badge key={i} variant="default" className="font-mono text-[11px]">
                      {ep}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {designBrief && (
        <section className="rounded-lg border border-border bg-card">
          <div className="flex items-center justify-between gap-2 border-b border-border bg-surface px-3.5 py-2.5">
            <div className="flex items-center gap-2">
              <Figma className="h-4 w-4 text-violet-400" />
              <h3 className="text-xs font-semibold text-foreground">Figma MCP Design Brief</h3>
            </div>
            <a
              href={designBrief.figmaUrl}
              target="_blank"
              rel="noreferrer"
              className="font-mono text-[11px] text-primary hover:underline"
            >
              Open in Figma
            </a>
          </div>
          <div className="space-y-3 p-3.5 text-xs">
            {designBrief.designTokens.colors.length > 0 && (
              <div>
                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Design Tokens
                </div>
                <div className="flex flex-wrap gap-2">
                  {designBrief.designTokens.colors.map((c, i) => {
                    const hex = /#[0-9a-fA-F]{3,8}/.exec(c)?.[0];
                    return (
                      <span
                        key={i}
                        className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-1 font-mono text-[11px]"
                      >
                        {hex && (
                          <span
                            className="h-3 w-3 rounded-xs border border-white/20"
                            style={{ backgroundColor: hex }}
                          />
                        )}
                        {c}
                      </span>
                    );
                  })}
                  {designBrief.designTokens.typography.map((t, i) => (
                    <Badge key={`t-${i}`} variant="outline" className="font-mono text-[10px]">
                      {t}
                    </Badge>
                  ))}
                  {designBrief.designTokens.radii.map((r, i) => (
                    <Badge key={`r-${i}`} variant="outline" className="font-mono text-[10px]">
                      radius:{r}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
            {designBrief.screens.length > 0 && (
              <div className="grid gap-2 md:grid-cols-2">
                {designBrief.screens.map((s) => (
                  <div key={s.name} className="rounded-md border border-border bg-background/60 p-2.5">
                    <div className="font-medium text-foreground">{s.name}</div>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">{s.purpose}</p>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {s.keyElements.map((el) => (
                        <Badge key={el} variant="default" className="text-[10px]">
                          {el}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
