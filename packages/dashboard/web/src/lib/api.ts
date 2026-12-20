import type {
  ApprovalTokenVerifyResponse,
  AuthConnectionsResponse,
  ConnectionSummary,
  DashboardConfigResponse,
  FigmaChangeProposal,
  FigmaWatchCheckResponse,
  FigmaWatchStatusResponse,
  GhostChatResponse,
  GitHubDevicePollResponse,
  GitHubDeviceStartResponse,
  GitHubPortfolioReposResponse,
  JobDetailResponse,
  JobDiffResponse,
  JobEventItem,
  JobSummary,
  McpOAuthStartResponse,
  McpTestResponse,
  NotificationItem,
  OverviewResponse,
  SystemModelsResponse,
  WorkspacesResponse,
} from './types';

export class ApiError extends Error {
  readonly code?: string;
  readonly status: number;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
  if (!res.ok) {
    throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status, data.code);
  }
  return data as T;
}

export const api = {
  getOverview: () => fetchJson<OverviewResponse>('/api/overview'),
  getModels: (refresh = false) =>
    fetchJson<SystemModelsResponse>(refresh ? '/api/models?refresh=1' : '/api/models'),
  chatWithGhost: (payload: {
    message: string;
    history?: Array<{ role: 'user' | 'assistant'; text: string }>;
    jobId?: string | null;
    attachmentContext?: string;
  }) =>
    fetchJson<GhostChatResponse>('/api/ghost/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  getWorkspaces: () => fetchJson<WorkspacesResponse>('/api/workspaces'),
  switchWorkspace: (repoRoot: string) =>
    fetchJson<WorkspacesResponse & { ok: true }>('/api/workspaces/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repoRoot }),
    }),
  listGitHubRepos: (query?: string) =>
    fetchJson<GitHubPortfolioReposResponse>(
      query && query.trim()
        ? `/api/github/repos?q=${encodeURIComponent(query.trim())}`
        : '/api/github/repos',
    ),
  configureGitHubRepo: (payload: {
    owner: string;
    repo: string;
    cloneUrl: string;
    defaultBranch?: string;
  }) =>
    fetchJson<WorkspacesResponse & { ok: true }>('/api/github/repos/configure', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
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
    connectionId?: string;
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
  getAuthConnections: () => fetchJson<AuthConnectionsResponse>('/api/auth/connections'),
  connectAuth: (payload: {
    connectionId: string;
    token: string;
    verify?: boolean;
    accountLabel?: string;
    resourceUrl?: string;
  }) =>
    fetchJson<{
      ok: true;
      connection: ConnectionSummary;
      connections: Record<string, ConnectionSummary>;
      interactiveEnabled: boolean;
    }>('/api/auth/connect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  disconnectAuth: (connectionId: string) =>
    fetchJson<{
      ok: true;
      connections: Record<string, ConnectionSummary>;
      interactiveEnabled: boolean;
    }>('/api/auth/disconnect', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ connectionId }),
    }),
  startMcpOAuth: (payload: {
    connectionId: string;
    mcpUrl: string;
    clientId?: string;
    clientSecret?: string;
    scopes?: string[];
  }) =>
    fetchJson<McpOAuthStartResponse>('/api/auth/mcp/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  startGitHubDeviceFlow: (payload: { clientId: string; scope?: string }) =>
    fetchJson<GitHubDeviceStartResponse>('/api/auth/github/device/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
  pollGitHubDeviceFlow: (flowId: string) =>
    fetchJson<GitHubDevicePollResponse>('/api/auth/github/device/poll', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ flowId }),
    }),
  startZohoOAuth: (payload: {
    region: 'com' | 'eu' | 'in' | 'com.au' | 'jp';
    clientId: string;
    clientSecret: string;
  }) =>
    fetchJson<{ authorizationUrl: string; state: string; redirectUri: string }>(
      '/api/auth/zoho/start',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      },
    ),
  sendZohoTestEmail: (to?: string) =>
    fetchJson<{ ok: true; to: string; messageId: string }>('/api/auth/zoho/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(to ? { to } : {}),
    }),
  getFigmaWatch: () => fetchJson<FigmaWatchStatusResponse>('/api/figma/watch'),
  checkFigmaWatchNow: () =>
    fetchJson<FigmaWatchCheckResponse>('/api/figma/watch/check', {
      method: 'POST',
    }),
  approveFigmaProposal: (proposalId: string) =>
    fetchJson<{
      proposal: FigmaChangeProposal;
      job: JobSummary;
      watch: FigmaWatchStatusResponse;
    }>(`/api/figma/watch/proposals/${encodeURIComponent(proposalId)}/approve`, {
      method: 'POST',
    }),
  dismissFigmaProposal: (proposalId: string) =>
    fetchJson<{
      proposal: FigmaChangeProposal;
      watch: FigmaWatchStatusResponse;
    }>(`/api/figma/watch/proposals/${encodeURIComponent(proposalId)}/dismiss`, {
      method: 'POST',
    }),
  getJobDetail: (jobId: string) =>
    fetchJson<JobDetailResponse>(`/api/jobs/${encodeURIComponent(jobId)}`),
  deleteJob: (jobId: string) =>
    fetchJson<{
      ok: true;
      deleted: JobSummary;
      artifactsRemoved: boolean;
      worktreeCleaned: boolean;
    }>(`/api/jobs/${encodeURIComponent(jobId)}`, {
      method: 'DELETE',
    }),
  retryJob: (jobId: string) =>
    fetchJson<{ ok: true; job: JobSummary }>(`/api/jobs/${encodeURIComponent(jobId)}/retry`, {
      method: 'POST',
    }),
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
