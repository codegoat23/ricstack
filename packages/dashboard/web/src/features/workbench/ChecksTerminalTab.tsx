import * as React from 'react';
import { Terminal } from '@/components/ai-elements/terminal';
import { TestResults } from '@/components/ai-elements/test-results';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import type { JobDetailResponse } from '@/lib/types';

export function ChecksTerminalTab({ detail }: { detail: JobDetailResponse }) {
  const { job, structured, artifacts } = detail;
  const logFiles = React.useMemo(
    () => artifacts.filter((a) => a.endsWith('.log')).sort().reverse(),
    [artifacts],
  );
  const [selectedLog, setSelectedLog] = React.useState<string | null>(logFiles[0] ?? null);
  const [logOutput, setLogOutput] = React.useState<string>('');

  React.useEffect(() => {
    setSelectedLog(logFiles[0] ?? null);
  }, [job.id, logFiles.length]);

  React.useEffect(() => {
    if (!selectedLog) {
      setLogOutput('');
      return;
    }
    api
      .getJobArtifact(job.id, selectedLog)
      .then((res) => setLogOutput(res.content))
      .catch(() => setLogOutput('(Unable to load log output)'));
  }, [job.id, selectedLog]);

  const gateRounds = Object.entries(structured.gateResultsByRound).sort(
    ([a], [b]) => Number(b) - Number(a),
  );
  const mergeRounds = Object.entries(structured.mergeGateByRound).sort(
    ([a], [b]) => Number(b) - Number(a),
  );

  return (
    <div className="space-y-4">
      {mergeRounds.map(([round, gate]) => (
        <TestResults key={`merge-${round}`} title={`Pre-Merge Gate — Round ${round}`} gate={gate} />
      ))}

      {gateRounds.map(([round, gate]) => (
        <TestResults key={`gate-${round}`} title={`Deterministic Gate — Round ${round}`} gate={gate} />
      ))}

      {gateRounds.length === 0 && mergeRounds.length === 0 && (
        <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
          Deterministic gate check results will populate here once the Builder finishes Round 1.
        </div>
      )}

      {logFiles.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {logFiles.map((lf) => (
              <Button
                key={lf}
                type="button"
                size="xs"
                variant={selectedLog === lf ? 'secondary' : 'ghost'}
                onClick={() => setSelectedLog(lf)}
                className="font-mono"
              >
                {lf}
              </Button>
            ))}
          </div>
          <Terminal
            title={selectedLog ?? 'checks.log'}
            output={logOutput}
            exitCode={job.lastGateVerdict === 'PASS' ? 0 : job.lastGateVerdict === 'FAIL' ? 1 : null}
          />
        </div>
      )}
    </div>
  );
}
