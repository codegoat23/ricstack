import type {
  ApprovalCheckpoint,
  ApprovalTokenRecord,
  FigmaChangeProposalRecord,
  FigmaChangeProposalStatus,
  FigmaWatchStateRecord,
  HumanApprovalAction,
  JobEvent,
  JobRecord,
  JobRoundRecord,
  JobSource,
  JobStage,
  NotificationLogRecord,
  RepoMode,
  ReviewRecord,
  UsageRecord,
} from '@ricstack/core';

export interface CreateJobInput {
  source?: JobSource;
  issueNumber: number | null;
  issueTitle: string;
  issueUrl: string | null;
  ideaPrompt?: string | null;
  figmaUrl?: string | null;
  requesterEmail?: string | null;
  repoMode?: RepoMode;
  targetRepo?: string | null;
  branchPrefix: string;
  worktreesRoot: string;
  roundLimit: number;
  maxConcurrency?: number;
}

export interface CreateApprovalTokenInput {
  tokenHash: string;
  jobId: string;
  checkpoint: ApprovalCheckpoint;
  recipientEmail: string | null;
  expiresAt: string;
}

export interface PersistenceStore {
  initialize(): Promise<void>;
  close(): Promise<void>;

  createJob(input: CreateJobInput): Promise<JobRecord>;
  getJob(idOrIssue: string | number): Promise<JobRecord | null>;
  getJobByIssue(issueNumber: number): Promise<JobRecord | null>;
  listJobs(filter?: { stage?: JobStage }): Promise<JobRecord[]>;
  updateJob(
    id: string,
    patch: Partial<Omit<JobRecord, 'id' | 'sequence' | 'issueNumber'>>,
  ): Promise<JobRecord>;
  transitionJob(
    id: string,
    toStage: JobStage,
    patch?: Partial<Omit<JobRecord, 'id' | 'sequence' | 'issueNumber' | 'stage'>>,
    eventMessage?: string,
  ): Promise<JobRecord>;
  deleteJob(idOrIssue: string | number): Promise<JobRecord | null>;

  countActiveJobs(excludeJobId?: string): Promise<number>;

  upsertRound(round: JobRoundRecord): Promise<void>;
  listRounds(jobId: string): Promise<JobRoundRecord[]>;

  saveReview(review: ReviewRecord): Promise<void>;
  listReviews(jobId: string, round?: number): Promise<ReviewRecord[]>;

  recordUsage(usage: Omit<UsageRecord, 'id'>): Promise<void>;
  listUsage(jobId?: string): Promise<UsageRecord[]>;

  appendEvent(event: Omit<JobEvent, 'id'>): Promise<void>;
  listEvents(jobId?: string, limit?: number): Promise<JobEvent[]>;

  acquireLease(jobId: string, ownerId: string, ttlMs: number): Promise<boolean>;
  renewLease(jobId: string, ownerId: string, ttlMs: number): Promise<boolean>;
  releaseLease(jobId: string, ownerId: string): Promise<void>;

  createApprovalToken(input: CreateApprovalTokenInput): Promise<ApprovalTokenRecord>;
  getApprovalToken(tokenHash: string): Promise<ApprovalTokenRecord | null>;
  consumeApprovalToken(
    tokenHash: string,
    decision: HumanApprovalAction,
    comment: string | null,
  ): Promise<ApprovalTokenRecord | null>;
  listApprovalTokens(jobId: string): Promise<ApprovalTokenRecord[]>;

  hasNotificationKey(idempotencyKey: string): Promise<boolean>;
  recordNotification(record: Omit<NotificationLogRecord, 'id'>): Promise<NotificationLogRecord>;
  listNotifications(jobId?: string): Promise<NotificationLogRecord[]>;

  getFigmaWatchState(watchKey: string): Promise<FigmaWatchStateRecord | null>;
  upsertFigmaWatchState(state: FigmaWatchStateRecord): Promise<FigmaWatchStateRecord>;
  createFigmaChangeProposal(
    proposal: Omit<FigmaChangeProposalRecord, 'id' | 'status' | 'jobId' | 'createdAt' | 'resolvedAt'>,
  ): Promise<FigmaChangeProposalRecord>;
  getFigmaChangeProposal(id: string): Promise<FigmaChangeProposalRecord | null>;
  listFigmaChangeProposals(filter?: {
    status?: FigmaChangeProposalStatus;
    limit?: number;
  }): Promise<FigmaChangeProposalRecord[]>;
  resolveFigmaChangeProposal(
    id: string,
    status: 'approved' | 'dismissed',
    jobId?: string | null,
  ): Promise<FigmaChangeProposalRecord | null>;
}
