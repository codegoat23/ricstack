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

export type JobSource = 'github_issue' | 'submission';
export type RepoMode = 'existing' | 'create';
export type ApprovalCheckpoint = 'plan' | 'escalation' | 'delivery';
export type HumanApprovalAction = 'approve' | 'changes' | 'reject';

export type RiskLevel = 'low' | 'medium' | 'high';
export type IntakeDecision = 'ACCEPT' | 'NEEDS-INFO' | 'REJECT';
export type BuilderStatus = 'READY' | 'BLOCKED';
export type GateVerdict = 'PASS' | 'FAIL';
export type ReviewVerdict = 'PASS' | 'CHANGES';
export type ApproverDecision = 'APPROVE' | 'ESCALATE';
export type MergeMethod = 'merge' | 'squash' | 'rebase';

export type AgentRole =
  | 'intake'
  | 'design-inspector'
  | 'spec'
  | 'architect'
  | 'builder'
  | 'reviewer-code'
  | 'reviewer-ux'
  | 'reviewer-ui'
  | 'reviewer-security'
  | `reviewer-${string}`
  | 'approver';

export interface CheckCommandConfig {
  name: string;
  command: string;
  timeoutSec: number;
  cwd?: string;
  env?: Record<string, string>;
}

export interface AgentTargetConfig {
  runtime: string;
  model: string;
  maxSteps?: number;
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

export interface ModelPricing {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface RicStackConfig {
  version: 1;
  project: {
    name: string;
    description: string;
    instructionsFile?: string;
    stack: {
      languages: string[];
      frameworks: string[];
      structure: string[];
    };
  };
  git: {
    baseBranch: string;
    remote: string;
    branchPrefix: string;
    mergeMethod: MergeMethod;
    deleteBranchOnMerge: boolean;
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
    trustedAssociations: Array<'OWNER' | 'MEMBER' | 'COLLABORATOR' | 'CONTRIBUTOR'>;
  };
  workflow: {
    concurrency: number;
    maxRounds: number;
    autoMergeApproved: boolean;
    requireCleanBase: boolean;
    agentTimeoutSec: number;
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
  checks: {
    setup: CheckCommandConfig[];
    gate: CheckCommandConfig[];
    preview?: {
      command: string;
      readyPath?: string;
      startupTimeoutSec?: number;
      routes?: string[];
    };
  };
  protectedPaths: string[];
  surfaces: {
    definitions: Record<string, string>;
  };
  routing: {
    fallbackMode: 'auto' | 'strict';
    preferredModel?: string;
    roleOverrides?: Record<string, AgentTargetConfig>;
    defaults: {
      intake: AgentTargetConfig;
      designInspector: AgentTargetConfig;
      spec: AgentTargetConfig;
      architect: AgentTargetConfig;
      builder: AgentTargetConfig;
      approver: AgentTargetConfig;
    };
    reviewersByRisk: Record<RiskLevel, Record<string, AgentTargetConfig>>;
    reviewersBySurface: Record<string, Record<string, AgentTargetConfig>>;
  };
  escalation: {
    alwaysEscalateSurfaces: string[];
    alwaysEscalatePaths: string[];
    rules: string[];
  };
  ports: {
    base: number;
    step: number;
  };
  pricingUsdPerMillionTokens: Record<string, ModelPricing>;
}

export interface IntakeOutput {
  decision: IntakeDecision;
  risk: RiskLevel;
  surfaces: string[];
  rescoped: boolean;
  summary: string[];
  scope: string;
  rationale: string;
  questions: string[];
}

export interface AcceptanceCriterion {
  id: string;
  description: string;
  verification: string;
}

export interface SpecOutput {
  title: string;
  summary: string[];
  context: string;
  requirements: string[];
  acceptanceCriteria: AcceptanceCriterion[];
  outOfScope: string[];
  assumptions: string[];
}

export interface CriterionEvidence {
  id: string;
  met: boolean;
  evidence: string;
}

export interface BuilderOutput {
  status: BuilderStatus;
  summary: string[];
  changes: string[];
  acceptanceCriteria: CriterionEvidence[];
  validationCommands: Array<{ command: string; passed: boolean; notes?: string }>;
  roundNotes: string;
  blockedReason?: string;
}

export interface ReviewFinding {
  severity: 'blocking' | 'note';
  location: string;
  issue: string;
  suggestedFix: string;
}

export interface ReviewOutput {
  verdict: ReviewVerdict;
  summary: string[];
  findings: ReviewFinding[];
  notes: string[];
}

export interface ApproverOutput {
  decision: ApproverDecision;
  summary: string[];
  rationale: string;
  acceptanceCriteriaChecks: CriterionEvidence[];
  humanQuestion?: string;
  filesToInspect?: string[];
}

export interface RoutingResult {
  risk: RiskLevel;
  surfaces: string[];
  defaults: RicStackConfig['routing']['defaults'];
  reviewers: Record<string, AgentTargetConfig>;
}

export interface GateCheckStepResult {
  name: string;
  command: string;
  exitCode: number;
  durationMs: number;
  passed: boolean;
  outputTail: string;
}

export interface GateResult {
  verdict: GateVerdict;
  commitSha: string;
  mergeSync: boolean;
  protectedViolations: string[];
  steps: GateCheckStepResult[];
  durationMs: number;
  fullLog: string;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export interface SubmissionInput {
  title: string;
  idea: string;
  figmaUrl?: string;
  requesterEmail?: string;
  repoMode?: RepoMode;
  targetRepoOwner?: string;
  targetRepoName?: string;
  targetRepoPrivate?: boolean;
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

export interface ArchitectureMilestone {
  id: string;
  title: string;
  goal: string;
  deliverables: string[];
  verification: string;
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
  milestones?: ArchitectureMilestone[];
}

export interface JobRecord {
  id: string;
  sequence: number;
  source: JobSource;
  issueNumber: number | null;
  issueTitle: string;
  issueUrl: string | null;
  ideaPrompt: string | null;
  figmaUrl: string | null;
  requesterEmail: string | null;
  repoMode: RepoMode;
  targetRepo: string | null;
  pendingCheckpoint: ApprovalCheckpoint | null;
  prNumber: number | null;
  prUrl: string | null;
  branch: string;
  worktreePath: string;
  stage: JobStage;
  round: number;
  roundLimit: number;
  intake: IntakeOutput | null;
  routing: RoutingResult | null;
  lastGateVerdict: GateVerdict | null;
  lastGateCommitSha: string | null;
  reviews: Record<string, ReviewVerdict | 'pending'>;
  costUsd: number;
  startedAt: string;
  updatedAt: string;
  endedAt: string | null;
  errorMessage: string | null;
  /** Set while the job waits for a model usage/rate limit to reset (ISO time); resumes after. */
  pausedUntil?: string | null;
}

export interface ApprovalTokenRecord {
  tokenHash: string;
  jobId: string;
  checkpoint: ApprovalCheckpoint;
  recipientEmail: string | null;
  expiresAt: string;
  usedAt: string | null;
  decision: HumanApprovalAction | null;
  comment: string | null;
  createdAt: string;
}

export interface NotificationLogRecord {
  id?: number;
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

export interface JobRoundRecord {
  jobId: string;
  round: number;
  commitSha: string | null;
  gateVerdict: GateVerdict | null;
  gateDurationMs: number | null;
  createdAt: string;
  completedAt: string | null;
}

export interface ReviewRecord {
  jobId: string;
  round: number;
  reviewer: string;
  model: string;
  commitSha: string;
  verdict: ReviewVerdict;
  summary: string[];
  findingsCount: number;
  createdAt: string;
}

export interface UsageRecord {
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

export interface JobEvent {
  id?: number;
  jobId: string;
  type: string;
  stage: JobStage;
  round: number;
  message: string;
  payload?: Record<string, unknown>;
  createdAt: string;
}

export interface CapabilityProfile {
  role: AgentRole;
  allowRead: boolean;
  allowWrite: boolean;
  allowShell: boolean;
  allowNetwork: boolean;
  allowGitPush: boolean;
  allowGitHubApi: boolean;
  workspaceScope: 'repo-readonly' | 'worktree-readonly' | 'worktree-readwrite';
}

export interface GitHubIssueComment {
  id: number;
  author: string;
  authorAssociation: string;
  body: string;
  createdAt: string;
}

export interface GitHubIssue {
  number: number;
  title: string;
  body: string;
  author: string;
  authorAssociation: string;
  state: 'open' | 'closed';
  labels: string[];
  url: string;
  createdAt: string;
  comments: GitHubIssueComment[];
}

export interface GitHubPullRequest {
  number: number;
  title: string;
  url: string;
  headBranch: string;
  baseBranch: string;
  state: 'open' | 'closed' | 'merged';
  isDraft: boolean;
  mergeable?: boolean | null;
}

export interface FigmaWatchNodeInfo {
  id: string;
  name: string;
  type: string;
}

export interface FigmaBaselineSnapshot {
  fileKey: string;
  nodeId: string | null;
  figmaUrl: string;
  source: 'rest_versions' | 'desktop_mcp';
  versionId: string | null;
  versionLabel: string | null;
  lastModified: string | null;
  author: string | null;
  metadataHash: string | null;
  variablesHash: string | null;
  nodes: FigmaWatchNodeInfo[];
  variables: Record<string, string>;
  capturedAt: string;
}

export interface FigmaWatchStateRecord {
  watchKey: string;
  fileKey: string;
  nodeId: string | null;
  figmaUrl: string;
  lastSource: 'rest_versions' | 'desktop_mcp';
  lastVersionId: string | null;
  lastMetadataHash: string | null;
  lastVariablesHash: string | null;
  baseline: FigmaBaselineSnapshot;
  lastCheckedAt: string;
  lastError: string | null;
}

export type FigmaChangeProposalStatus = 'pending_approval' | 'approved' | 'dismissed';

export interface FigmaChangeProposalRecord {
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
  nextBaseline: FigmaBaselineSnapshot;
  status: FigmaChangeProposalStatus;
  jobId: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export type SystemModelSourceKind =
  | 'antigravity-cli'
  | 'claude-cli'
  | 'codex-cli'
  | 'gemini-cli'
  | 'cloud-api'
  | 'local-server';

export interface SystemModelDescriptor {
  /** Full canonical identifier, e.g. "antigravity:gemini-4-neon-medium", "claude-cli:sonnet", "ollama:qwen2.5-coder". */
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
  /**
   * Whether sign-in was confirmed. "unverified" means the tool is installed but its
   * login state could not be read; "not-signed-in" sources contribute no models.
   */
  authStatus?: 'verified' | 'unverified' | 'not-signed-in';
  /** True when the model list is a built-in guess rather than a live listing. */
  provisional?: boolean;
}

export interface SystemModelCatalog {
  discoveredAt: string;
  sources: SystemModelSourceSummary[];
  models: SystemModelDescriptor[];
  primary: SystemModelDescriptor | null;
  fast: SystemModelDescriptor | null;
  roleAssignments: Record<string, AgentTargetConfig | null>;
}
