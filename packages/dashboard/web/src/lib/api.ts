import type {
  ApprovalTokenVerifyResponse,
  DashboardConfigResponse,
  JobDetailResponse,
  JobDiffResponse,
  JobEventItem,
  JobSummary,
  McpTestResponse,
  NotificationItem,
  OverviewResponse,
} from './types';

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getOverview: () => fetchJson<OverviewResponse>('/api/overview'),
  getJobs: () => fetchJson<{ jobs: JobSummary[] }>('/api/jobs'),
  getActivity: () =>
    fetchJson<{ events: JobEventItem[]; notifications: NotificationItem[] }>('/api/activity'),
  getConfig: () => fetchJson<DashboardConfigResponse>('/api/config'),
  updateConfig: (patch: Record<string, unknown>) =>
    fetchJson<DashboardConfigResponse>('/api/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  testMcpServer: (payload: {
    url?: string;
    transport?: 'http' | 'stdio';
    authEnvVar?: string;
    headers?: Record<string, string>;
  }) =>
    fetchJson<McpTestResponse>('/api/mcp/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  getJobDetail: (jobId: string) =>
    fetchJson<JobDetailResponse>(`/api/jobs/${encodeURIComponent(jobId)}`),
  getJobArtifact: (jobId: string, artifactPath: string) =>
    fetchJson<{ jobId: string; path: string; content: string }>(
      `/api/jobs/${encodeURIComponent(jobId)}/artifacts/${encodeURIComponent(artifactPath)}`,
    ),
  getJobDiff: (jobId: string) =>
    fetchJson<JobDiffResponse>(`/api/jobs/${encodeURIComponent(jobId)}/diff`),
  submitIdea: (payload: {
    title: string;
    idea: string;
    figmaUrl?: string;
    requesterEmail?: string;
    repoMode?: 'existing' | 'create';
    targetRepoOwner?: string;
    targetRepoName?: string;
  }) =>
    fetchJson<{ job: JobSummary }>('/api/submissions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  verifyApprovalToken: async (token: string): Promise<ApprovalTokenVerifyResponse> => {
    const res = await fetch(`/api/approvals/${encodeURIComponent(token)}`);
    return (await res.json()) as ApprovalTokenVerifyResponse;
  },
  submitTokenDecision: (
    token: string,
    decision: 'approve' | 'changes' | 'reject',
    comment?: string,
  ) =>
    fetchJson<{ job: JobSummary }>(`/api/approvals/${encodeURIComponent(token)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, comment }),
    }),
  submitJobAction: (
    jobId: string,
    action: 'approve' | 'feedback' | 'reject',
    comment: string,
  ) =>
    fetchJson<{ job: JobSummary }>(`/api/jobs/${encodeURIComponent(jobId)}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        comment,
        message: comment,
        reason: comment || 'Rejected via RicStack Dashboard',
      }),
    }),
};
