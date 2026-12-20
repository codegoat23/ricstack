export type JobStage =
  | 'intake'
  | 'needs_info'
  | 'design_inspect'
  | 'routing'
  | 'spec'
  | 'architect'
  | 'awaiting_approval'
  | 'build'
  | 'gate'
  | 'review'
  | 'approve'
  | 'merging'
  | 'needs_human'
  | 'merged'
  | 'rejected';

export interface IntakeOutput {
  decision: 'ACCEPT' | 'NEEDS-INFO' | 'REJECT';
  risk: 'low' | 'medium' | 'high';
  surfaces: string[];
  rescoped: boolean;
  summary: string[];
  scope: string;
  rationale: string;
  questions: string[];
}

export interface DesignBriefOutput {
  summary: string[];
  figmaUrl: string;
  screens: Array<{ name: string; purpose: string; keyElements: string[] }>;
  designTokens: {
    colors: string[];
    typography: string[];
    spacing: string[];
    radii: string[];
  };
  components: string[];
  layoutGuidelines: string[];
  interactions: string[];
  openQuestions: string[];
}

export interface SpecOutput {
  title: string;
  summary: string[];
  context: string;
  requirements: string[];
  acceptanceCriteria: Array<{ id: string; description: string; verification: string }>;
  outOfScope: string[];
  assumptions: string[];
}

export interface ArchitectureOutput {
  summary: string[];
  stackDecisions: string[];
  directoryLayout: string[];
  modules: Array<{ name: string; responsibility: string; paths: string[] }>;
  dataModel: string[];
  apiEndpoints: string[];
  verificationPlan: string[];
  risks: string[];
}

export interface BuilderOutput {
  status: 'READY' | 'BLOCKED';
  summary: string[];
  changes: string[];
  acceptanceCriteria: Array<{ id: string; met: boolean; evidence: string }>;
  validationCommands: Array<{ command: string; passed: boolean; notes?: string }>;
  roundNotes: string;
  blockedReason?: string;
}

export interface GateCheckStepResult {
  name: string;
  command: string;
  exitCode: number;
  durationMs: number;
  passed: boolean;
  outputTail: string;
}

export interface StructuredGateResult {
  verdict: 'PASS' | 'FAIL';
  commitSha: string;
  mergeSync: boolean;
  protectedViolations: string[];
  steps: GateCheckStepResult[];
  durationMs: number;
}

export interface ReviewOutput {
  verdict: 'PASS' | 'CHANGES';
  summary: string[];
  findings: Array<{
    severity: 'blocking' | 'note';
    location: string;
    issue: string;
    suggestedFix: string;
  }>;
  notes: string[];
}

export interface ApproverOutput {
  decision: 'APPROVE' | 'ESCALATE';
  summary: string[];
  rationale: string;
  acceptanceCriteriaChecks: Array<{ id: string; met: boolean; evidence: string }>;
  humanQuestion?: string;
  filesToInspect?: string[];
}

export interface JobSummary {
  id: string;
  sequence: number;
  source: 'github_issue' | 'submission';
  issueNumber: number | null;
  issueTitle: string;
  issueUrl: string | null;
  ideaPrompt: string | null;
  figmaUrl: string | null;
  requesterEmail: string | null;
  repoMode: 'existing' | 'create';
  targetRepo: string | null;
  pendingCheckpoint: 'plan' | 'escalation' | 'delivery' | null;
  prNumber: number | null;
  prUrl: string | null;
  branch: string;
  stage: JobStage;
  round: number;
  roundLimit: number;
  intake: IntakeOutput | null;
  routing: {
    risk: string;
    surfaces: string[];
    reviewers: Record<string, { runtime: string; model: string }>;
  } | null;
  lastGateVerdict: 'PASS' | 'FAIL' | null;
  lastGateCommitSha: string | null;
  reviews: Record<string, 'PASS' | 'CHANGES' | 'pending'>;
  costUsd: number;
  startedAt: string;
  updatedAt: string;
  endedAt: string | null;
  errorMessage: string | null;
  /** Set while waiting for a model usage limit to reset; the job resumes on its own after. */
  pausedUntil?: string | null;
}

export interface OverviewResponse {
  projectName: string;
  totalJobs: number;
  byStage: Record<string, number>;
  totalCostUsd: number;
  interactiveEnabled: boolean;
}

export interface JobEventItem {
  id: number;
  jobId: string;
  type: string;
  stage: JobStage;
  round: number;
  message: string;
  payload?: Record<string, unknown>;
  createdAt: string;
}

export interface UsageItem {
  id?: number;
  jobId: string;
  round: number;
  stage: string;
  role: string;
  provider: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  createdAt: string;
}

export interface NotificationItem {
  id: number;
  jobId: string;
  channel: 'email';
  recipient: string;
  template: string;
  idempotencyKey: string;
  providerMessageId: string | null;
  providerThreadId: string | null;
  status: 'sent' | 'failed';
  errorMessage: string | null;
  createdAt: string;
}

export interface ReviewItem {
  jobId: string;
  round: number;
  reviewer: string;
  model: string;
  commitSha: string;
  verdict: 'PASS' | 'CHANGES';
  summary: string[];
  findingsCount: number;
  createdAt: string;
}

export interface JobRoundItem {
  jobId: string;
  round: number;
  commitSha: string | null;
  gateVerdict: 'PASS' | 'FAIL' | null;
  gateDurationMs: number | null;
  createdAt: string;
  completedAt: string | null;
}

export interface StructuredArtifacts {
  intake: IntakeOutput | null;
  designBrief: DesignBriefOutput | null;
  figmaSnapshot: Record<string, unknown> | null;
  spec: SpecOutput | null;
  architecture: ArchitectureOutput | null;
  build: BuilderOutput | null;
  decision: ApproverOutput | null;
  issueMarkdown: string | null;
  gateResultsByRound: Record<string, StructuredGateResult>;
  mergeGateByRound: Record<string, StructuredGateResult>;
  reviewsByRound: Record<string, Record<string, ReviewOutput>>;
  feedbackFiles: Array<{ name: string; content: string }>;
}

export interface JobDetailResponse {
  job: JobSummary;
  rounds: JobRoundItem[];
  reviews: ReviewItem[];
  usage: UsageItem[];
  events: JobEventItem[];
  notifications: NotificationItem[];
  artifacts: string[];
  structured: StructuredArtifacts;
}

export interface JobDiffResponse {
  available: boolean;
  branch: string;
  baseBranch: string;
  files: Array<{ status: string; path: string; newPath?: string }>;
  diffText: string;
  note?: string;
}

export interface ApprovalTokenVerifyResponse {
  valid: boolean;
  reason?: string;
  checkpoint?: 'plan' | 'escalation' | 'delivery';
  recipientEmail?: string | null;
  expiresAt?: string;
  job?: JobSummary;
  artifacts?: string[];
}

export type McpPreset =
  | 'figma-desktop'
  | 'figma-remote'
  | 'github'
  | 'linear'
  | 'notion'
  | 'sentry'
  | 'custom';

export interface McpServerConfig {
  id: string;
  name: string;
  preset?: McpPreset;
  enabled: boolean;
  transport: 'http' | 'stdio';
  url?: string;
  command?: string;
  args?: string[];
  authEnvVar?: string;
  headers?: Record<string, string>;
}

export interface ParsedFigmaDesignUrl {
  valid: boolean;
  fileKey?: string;
  nodeId?: string;
  mode?: string;
  error?: string;
}

export interface DashboardConfig {
  version: 1;
  project: {
    name: string;
    description: string;
  };
  github: {
    owner?: string;
    repo?: string;
    apiBaseUrl: string;
    labels: {
      queue: string;
      needsInfo: string;
      needsHuman: string;
    };
  };
  workflow: {
    concurrency: number;
    maxRounds: number;
    autoMergeApproved: boolean;
    enableArchitectStage: boolean;
    approvalCheckpoints: {
      afterArchitecture: boolean;
      onEscalation: boolean;
      beforeDelivery: boolean;
    };
  };
  figma: {
    enabled: boolean;
    transport: 'http';
    mcpUrl: string;
    designUrl?: string;
    watch: {
      enabled: boolean;
      intervalMinutes: number;
      notifyEmail: boolean;
    };
  };
  mcp: {
    servers: McpServerConfig[];
  };
  notifications: {
    publicBaseUrl: string;
    approvalTokenTtlHours: number;
    email: {
      provider: 'mailmoose' | 'zoho' | 'none';
      apiBaseUrl: string;
      zohoRegion: 'com' | 'eu' | 'in' | 'com.au' | 'jp';
      from?: string;
      defaultRecipients: string[];
      confirmNewRecipient: boolean;
    };
  };
  routing?: {
    fallbackMode: 'auto' | 'strict';
    preferredModel?: string;
    roleOverrides?: Record<string, { runtime: string; model: string }>;
  };
}

export type CredentialMethod = 'oauth' | 'device_flow' | 'token';

export interface ConnectionSummary {
  id: string;
  connected: boolean;
  source: 'vault' | 'env' | 'none';
  method?: CredentialMethod;
  accountLabel?: string;
  avatarUrl?: string;
  scopes?: string[];
  expiresAt?: string;
  hasRefreshToken?: boolean;
  resourceUrl?: string;
  updatedAt?: string;
  envVar?: string;
}

export interface AuthConnectionsResponse {
  connections: Record<string, ConnectionSummary>;
  interactiveEnabled: boolean;
}

export interface McpOAuthStartResponse {
  authorizationUrl: string;
  state: string;
  resourceUrl: string;
  scopes: string[];
}

export interface GitHubDeviceStartResponse {
  flowId: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type GitHubDevicePollResponse =
  | { status: 'pending'; interval: number }
  | {
      status: 'connected';
      summary: ConnectionSummary;
      connections: Record<string, ConnectionSummary>;
      interactiveEnabled: boolean;
    }
  | { status: 'expired' | 'denied'; error: string };

export interface DashboardConfigResponse {
  writable: boolean;
  config: DashboardConfig;
  envStatus: Record<string, boolean>;
  connections?: Record<string, ConnectionSummary>;
  figmaParsed: ParsedFigmaDesignUrl | null;
}

export interface McpTestResponse {
  ok: boolean;
  latencyMs: number;
  serverInfo?: { name?: string; version?: string };
  toolsCount: number;
  toolNames: string[];
  error?: string;
  httpStatus?: number;
  authRequired?: boolean;
  wwwAuthenticate?: string;
}

export interface FigmaWatchState {
  watchKey: string;
  fileKey: string;
  nodeId: string | null;
  figmaUrl: string;
  lastSource: 'rest_versions' | 'desktop_mcp';
  lastVersionId: string | null;
  lastMetadataHash: string | null;
  lastVariablesHash: string | null;
  lastCheckedAt: string;
  lastError: string | null;
}

export interface FigmaChangeProposal {
  id: string;
  watchKey: string;
  fileKey: string;
  nodeId: string | null;
  figmaUrl: string;
  detectionMode: 'rest_versions' | 'desktop_mcp';
  fromVersionId: string | null;
  toVersionId: string | null;
  author: string | null;
  title: string;
  summary: string[];
  diffMarkdown: string;
  status: 'pending_approval' | 'approved' | 'dismissed';
  jobId: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface FigmaWatchStatusResponse {
  configured: boolean;
  watchEnabled: boolean;
  intervalMinutes: number;
  notifyEmail: boolean;
  figmaUrl: string | null;
  state: FigmaWatchState | null;
  proposals: FigmaChangeProposal[];
  pendingCount: number;
}

export interface FigmaWatchCheckResponse {
  status: 'baseline_captured' | 'no_changes' | 'change_detected';
  state: FigmaWatchState;
  proposal: FigmaChangeProposal | null;
  watch: FigmaWatchStatusResponse;
}

export interface WorkspaceEntry {
  repoRoot: string;
  name: string;
  githubOwner?: string;
  githubRepo?: string;
  lastOpenedAt: string;
}

export interface WorkspacesResponse {
  activeRepoRoot: string | null;
  activeProjectName: string;
  activeGitHubFullName: string | null;
  recalledFromPath: string | null;
  isFallbackHub: boolean;
  canSwitch: boolean;
  canConfigurePortfolio: boolean;
  recent: WorkspaceEntry[];
}

export interface GitHubPortfolioRepoItem {
  id: number;
  name: string;
  owner: string;
  fullName: string;
  private: boolean;
  description: string | null;
  htmlUrl: string;
  cloneUrl: string;
  defaultBranch: string;
  language: string | null;
  updatedAt: string;
  stargazersCount: number;
  configured: boolean;
  localPath: string | null;
  isActive: boolean;
}

export interface GitHubPortfolioReposResponse {
  repos: GitHubPortfolioRepoItem[];
}

export type SystemModelSourceKind =
  | 'antigravity-cli'
  | 'claude-cli'
  | 'codex-cli'
  | 'gemini-cli'
  | 'cloud-api'
  | 'local-server';

export interface SystemModelDescriptor {
  id: string;
  runtime: string;
  provider: string;
  model: string;
  label: string;
  source: SystemModelSourceKind;
  tier: 'primary' | 'fast';
  specialty: 'reasoning' | 'coding' | 'fast' | 'general';
  costModel: 'subscription' | 'api' | 'local';
}

export interface SystemModelSourceSummary {
  id: string;
  name: string;
  kind: SystemModelSourceKind;
  available: boolean;
  modelCount: number;
  detail: string;
  binaryPath?: string;
  baseUrl?: string;
}

export interface SystemModelsResponse {
  discoveredAt: string;
  sources: SystemModelSourceSummary[];
  models: SystemModelDescriptor[];
  primary: SystemModelDescriptor | null;
  fast: SystemModelDescriptor | null;
  roleAssignments: Record<string, { runtime: string; model: string } | null>;
  preferredModel: string;
  fallbackMode: 'auto' | 'strict';
  roleOverrides: Record<string, { runtime: string; model: string }>;
}

export interface GhostSuggestedAction {
  type: 'none' | 'create_feature' | 'retry_stage' | 'request_changes';
  label?: string;
  title?: string;
  idea?: string;
  feedback?: string;
}

export interface GhostChatResponse {
  reply: string;
  suggestedAction?: GhostSuggestedAction;
  modelLabel: string;
  durationMs: number;
}

export const ACTIVE_STAGES = new Set<JobStage>([
  'intake',
  'design_inspect',
  'routing',
  'spec',
  'architect',
  'build',
  'gate',
  'review',
  'approve',
  'merging',
]);

export const WAITING_STAGES = new Set<JobStage>([
  'awaiting_approval',
  'needs_human',
  'needs_info',
]);

export const TERMINAL_STAGES = new Set<JobStage>(['merged', 'rejected']);

export const PIPELINE_STAGES: Array<{ id: JobStage; label: string; short: string }> = [
  { id: 'intake', label: 'Intake', short: 'Intake' },
  { id: 'design_inspect', label: 'Design MCP', short: 'Figma' },
  { id: 'routing', label: 'Routing', short: 'Route' },
  { id: 'spec', label: 'Spec', short: 'Spec' },
  { id: 'architect', label: 'Architecture', short: 'Arch' },
  { id: 'build', label: 'Builder', short: 'Build' },
  { id: 'gate', label: 'Gate', short: 'Gate' },
  { id: 'review', label: 'Reviewers', short: 'Review' },
  { id: 'approve', label: 'Approver', short: 'Approve' },
  { id: 'merged', label: 'Delivered', short: 'Merged' },
];

/**
 * True while a job rests on a model usage limit. Stays true for a minute after the reset so
 * the countdown can show "Resuming…" until the server's update arrives.
 */
export function isRateLimitPaused(job: Pick<JobSummary, 'pausedUntil'>, now: number = Date.now()): boolean {
  return Boolean(job.pausedUntil && Date.parse(job.pausedUntil) > now - 60_000);
}
