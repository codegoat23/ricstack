import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  assertLegalTransition,
  holdsConcurrencySlot,
  isTerminalStage,
  isWaitingStage,
  type ApprovalCheckpoint,
  type ApprovalTokenRecord,
  type FigmaBaselineSnapshot,
  type FigmaChangeProposalRecord,
  type FigmaChangeProposalStatus,
  type FigmaWatchStateRecord,
  type HumanApprovalAction,
  type JobEvent,
  type JobRecord,
  type JobRoundRecord,
  type JobSource,
  type JobStage,
  type NotificationLogRecord,
  type RepoMode,
  type ReviewRecord,
  type UsageRecord,
} from '@ricstack/core';
import type { CreateApprovalTokenInput, CreateJobInput, PersistenceStore } from './store.js';

function nowIso(): string {
  return new Date().toISOString();
}

function slugifyTitle(title: string): string {
  const words = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 4);
  return words.join('-') || 'job';
}

interface RawJobRow {
  id: string;
  sequence: number;
  source: string;
  issue_number: number | null;
  issue_title: string;
  issue_url: string | null;
  idea_prompt: string | null;
  figma_url: string | null;
  requester_email: string | null;
  repo_mode: string;
  target_repo: string | null;
  pending_checkpoint: string | null;
  pr_number: number | null;
  pr_url: string | null;
  branch: string;
  worktree_path: string;
  stage: string;
  round: number;
  round_limit: number;
  intake_json: string | null;
  routing_json: string | null;
  last_gate_verdict: string | null;
  last_gate_commit_sha: string | null;
  reviews_json: string;
  cost_usd: number;
  started_at: string;
  updated_at: string;
  ended_at: string | null;
  error_message: string | null;
  paused_until?: string | null;
}

function rowToJob(row: RawJobRow): JobRecord {
  return {
    id: row.id,
    sequence: row.sequence,
    source: (row.source || 'github_issue') as JobSource,
    issueNumber: row.issue_number,
    issueTitle: row.issue_title,
    issueUrl: row.issue_url,
    ideaPrompt: row.idea_prompt ?? null,
    figmaUrl: row.figma_url ?? null,
    requesterEmail: row.requester_email ?? null,
    repoMode: (row.repo_mode || 'existing') as RepoMode,
    targetRepo: row.target_repo ?? null,
    pendingCheckpoint: (row.pending_checkpoint as ApprovalCheckpoint | null) ?? null,
    prNumber: row.pr_number,
    prUrl: row.pr_url,
    branch: row.branch,
    worktreePath: row.worktree_path,
    stage: row.stage as JobStage,
    round: row.round,
    roundLimit: row.round_limit,
    intake: row.intake_json ? JSON.parse(row.intake_json) : null,
    routing: row.routing_json ? JSON.parse(row.routing_json) : null,
    lastGateVerdict: row.last_gate_verdict as JobRecord['lastGateVerdict'],
    lastGateCommitSha: row.last_gate_commit_sha,
    reviews: JSON.parse(row.reviews_json || '{}'),
    costUsd: Number(row.cost_usd.toFixed(6)),
    startedAt: row.started_at,
    updatedAt: row.updated_at,
    endedAt: row.ended_at,
    errorMessage: row.error_message,
    pausedUntil: row.paused_until ?? null,
  };
}

function rowToApprovalToken(row: Record<string, any>): ApprovalTokenRecord {
  return {
    tokenHash: row.token_hash,
    jobId: row.job_id,
    checkpoint: row.checkpoint as ApprovalCheckpoint,
    recipientEmail: row.recipient_email ?? null,
    expiresAt: row.expires_at,
    usedAt: row.used_at ?? null,
    decision: (row.decision as HumanApprovalAction | null) ?? null,
    comment: row.comment ?? null,
    createdAt: row.created_at,
  };
}

function rowToNotification(row: Record<string, any>): NotificationLogRecord {
  return {
    id: row.id,
    jobId: row.job_id,
    channel: 'email',
    recipient: row.recipient,
    template: row.template,
    idempotencyKey: row.idempotency_key,
    providerMessageId: row.provider_message_id ?? null,
    providerThreadId: row.provider_thread_id ?? null,
    status: row.status as 'sent' | 'failed',
    errorMessage: row.error_message ?? null,
    createdAt: row.created_at,
  };
}

function rowToFigmaWatchState(row: Record<string, any>): FigmaWatchStateRecord {
  return {
    watchKey: row.watch_key,
    fileKey: row.file_key,
    nodeId: row.node_id ?? null,
    figmaUrl: row.figma_url,
    lastSource: row.last_source as 'rest_versions' | 'desktop_mcp',
    lastVersionId: row.last_version_id ?? null,
    lastMetadataHash: row.last_metadata_hash ?? null,
    lastVariablesHash: row.last_variables_hash ?? null,
    baseline: JSON.parse(row.baseline_json) as FigmaBaselineSnapshot,
    lastCheckedAt: row.last_checked_at,
    lastError: row.last_error ?? null,
  };
}

function rowToFigmaChangeProposal(row: Record<string, any>): FigmaChangeProposalRecord {
  return {
    id: row.id,
    watchKey: row.watch_key,
    fileKey: row.file_key,
    nodeId: row.node_id ?? null,
    figmaUrl: row.figma_url,
    detectionMode: row.detection_mode as 'rest_versions' | 'desktop_mcp',
    fromVersionId: row.from_version_id ?? null,
    toVersionId: row.to_version_id ?? null,
    author: row.author ?? null,
    title: row.title,
    summary: JSON.parse(row.summary_json || '[]') as string[],
    diffMarkdown: row.diff_markdown,
    nextBaseline: JSON.parse(row.next_baseline_json) as FigmaBaselineSnapshot,
    status: row.status as FigmaChangeProposalStatus,
    jobId: row.job_id ?? null,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at ?? null,
  };
}

const MIGRATIONS: Array<{ version: number; disableFk?: boolean; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY,
        sequence INTEGER NOT NULL UNIQUE,
        issue_number INTEGER NOT NULL UNIQUE,
        issue_title TEXT NOT NULL,
        issue_url TEXT,
        pr_number INTEGER,
        pr_url TEXT,
        branch TEXT NOT NULL,
        worktree_path TEXT NOT NULL,
        stage TEXT NOT NULL,
        round INTEGER NOT NULL DEFAULT 0,
        round_limit INTEGER NOT NULL DEFAULT 3,
        intake_json TEXT,
        routing_json TEXT,
        last_gate_verdict TEXT,
        last_gate_commit_sha TEXT,
        reviews_json TEXT NOT NULL DEFAULT '{}',
        cost_usd REAL NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        ended_at TEXT,
        error_message TEXT
      );

      CREATE TABLE IF NOT EXISTS job_rounds (
        job_id TEXT NOT NULL,
        round INTEGER NOT NULL,
        commit_sha TEXT,
        gate_verdict TEXT,
        gate_duration_ms INTEGER,
        created_at TEXT NOT NULL,
        completed_at TEXT,
        PRIMARY KEY (job_id, round),
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS review_verdicts (
        job_id TEXT NOT NULL,
        round INTEGER NOT NULL,
        reviewer TEXT NOT NULL,
        model TEXT NOT NULL,
        commit_sha TEXT NOT NULL,
        verdict TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        findings_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        PRIMARY KEY (job_id, round, reviewer),
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS usage_ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL,
        round INTEGER NOT NULL,
        stage TEXT NOT NULL,
        role TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL,
        output_tokens INTEGER NOT NULL,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        cost_usd REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL,
        type TEXT NOT NULL,
        stage TEXT NOT NULL,
        round INTEGER NOT NULL,
        message TEXT NOT NULL,
        payload_json TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS leases (
        job_id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_jobs_stage ON jobs(stage);
      CREATE INDEX IF NOT EXISTS idx_events_job_id ON events(job_id, id);
      CREATE INDEX IF NOT EXISTS idx_usage_job_id ON usage_ledger(job_id);
    `,
  },
  {
    version: 2,
    disableFk: true,
    sql: `
      CREATE TABLE jobs_v2 (
        id TEXT PRIMARY KEY,
        sequence INTEGER NOT NULL UNIQUE,
        source TEXT NOT NULL DEFAULT 'github_issue',
        issue_number INTEGER UNIQUE,
        issue_title TEXT NOT NULL,
        issue_url TEXT,
        idea_prompt TEXT,
        figma_url TEXT,
        requester_email TEXT,
        repo_mode TEXT NOT NULL DEFAULT 'existing',
        target_repo TEXT,
        pending_checkpoint TEXT,
        pr_number INTEGER,
        pr_url TEXT,
        branch TEXT NOT NULL,
        worktree_path TEXT NOT NULL,
        stage TEXT NOT NULL,
        round INTEGER NOT NULL DEFAULT 0,
        round_limit INTEGER NOT NULL DEFAULT 3,
        intake_json TEXT,
        routing_json TEXT,
        last_gate_verdict TEXT,
        last_gate_commit_sha TEXT,
        reviews_json TEXT NOT NULL DEFAULT '{}',
        cost_usd REAL NOT NULL DEFAULT 0,
        started_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        ended_at TEXT,
        error_message TEXT
      );

      INSERT INTO jobs_v2 (
        id, sequence, source, issue_number, issue_title, issue_url,
        pr_number, pr_url, branch, worktree_path, stage, round, round_limit,
        intake_json, routing_json, last_gate_verdict, last_gate_commit_sha,
        reviews_json, cost_usd, started_at, updated_at, ended_at, error_message
      )
      SELECT
        id, sequence, 'github_issue', issue_number, issue_title, issue_url,
        pr_number, pr_url, branch, worktree_path, stage, round, round_limit,
        intake_json, routing_json, last_gate_verdict, last_gate_commit_sha,
        reviews_json, cost_usd, started_at, updated_at, ended_at, error_message
      FROM jobs;

      DROP TABLE jobs;
      ALTER TABLE jobs_v2 RENAME TO jobs;
      CREATE INDEX IF NOT EXISTS idx_jobs_stage ON jobs(stage);

      CREATE TABLE IF NOT EXISTS approval_tokens (
        token_hash TEXT PRIMARY KEY,
        job_id TEXT NOT NULL,
        checkpoint TEXT NOT NULL,
        recipient_email TEXT,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        decision TEXT,
        comment TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS notification_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        recipient TEXT NOT NULL,
        template TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        provider_message_id TEXT,
        provider_thread_id TEXT,
        status TEXT NOT NULL,
        error_message TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_approval_tokens_job ON approval_tokens(job_id);
      CREATE INDEX IF NOT EXISTS idx_notification_log_job ON notification_log(job_id);
    `,
  },
  {
    version: 3,
    sql: `
      CREATE TABLE IF NOT EXISTS figma_watch_state (
        watch_key TEXT PRIMARY KEY,
        file_key TEXT NOT NULL,
        node_id TEXT,
        figma_url TEXT NOT NULL,
        last_source TEXT NOT NULL,
        last_version_id TEXT,
        last_metadata_hash TEXT,
        last_variables_hash TEXT,
        baseline_json TEXT NOT NULL,
        last_checked_at TEXT NOT NULL,
        last_error TEXT
      );

      CREATE TABLE IF NOT EXISTS figma_change_proposals (
        id TEXT PRIMARY KEY,
        watch_key TEXT NOT NULL,
        file_key TEXT NOT NULL,
        node_id TEXT,
        figma_url TEXT NOT NULL,
        detection_mode TEXT NOT NULL,
        from_version_id TEXT,
        to_version_id TEXT,
        author TEXT,
        title TEXT NOT NULL,
        summary_json TEXT NOT NULL,
        diff_markdown TEXT NOT NULL,
        next_baseline_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending_approval',
        job_id TEXT,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_figma_proposals_status ON figma_change_proposals(status, created_at DESC);
    `,
  },
  {
    version: 4,
    sql: `
      ALTER TABLE jobs ADD COLUMN paused_until TEXT;
    `,
  },
];

export class SqlitePersistenceStore implements PersistenceStore {
  private readonly dbPath: string;
  private db: DatabaseSync | null = null;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
  }

  private getDb(): DatabaseSync {
    if (!this.db) {
      throw new Error('SqlitePersistenceStore is not initialized. Call initialize() first.');
    }
    return this.db;
  }

  private inTransaction<T>(fn: (db: DatabaseSync) => T): T {
    const db = this.getDb();
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn(db);
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  async initialize(): Promise<void> {
    if (this.db) return;
    if (this.dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
    }
    const db = new DatabaseSync(this.dbPath);
    db.exec('PRAGMA foreign_keys = ON;');
    if (this.dbPath !== ':memory:') {
      db.exec('PRAGMA journal_mode = WAL;');
    }
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);

    const appliedRows = db.prepare('SELECT version FROM schema_migrations').all() as Array<{
      version: number;
    }>;
    const applied = new Set(appliedRows.map((r) => r.version));

    for (const migration of MIGRATIONS) {
      if (applied.has(migration.version)) continue;
      if (migration.disableFk) {
        db.exec('PRAGMA foreign_keys = OFF;');
      }
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(migration.sql);
        db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(
          migration.version,
          nowIso(),
        );
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      } finally {
        if (migration.disableFk) {
          db.exec('PRAGMA foreign_keys = ON;');
        }
      }
    }

    this.db = db;
  }

  async close(): Promise<void> {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  async createJob(input: CreateJobInput): Promise<JobRecord> {
    return this.inTransaction((db) => {
      if (input.issueNumber !== null) {
        const existing = db
          .prepare('SELECT id, stage FROM jobs WHERE issue_number = ?')
          .get(input.issueNumber) as { id: string; stage: string } | undefined;
        if (existing) {
          throw new Error(`Issue #${input.issueNumber} already has job ${existing.id} (${existing.stage})`);
        }
      }

      if (input.maxConcurrency !== undefined) {
        const activeRows = db.prepare('SELECT stage FROM jobs').all() as Array<{ stage: string }>;
        const activeCount = activeRows.filter((r) => holdsConcurrencySlot(r.stage as JobStage)).length;
        if (activeCount >= input.maxConcurrency) {
          throw new Error(`Concurrency limit (${input.maxConcurrency}) reached`);
        }
      }

      const seqRow = db.prepare('SELECT COALESCE(MAX(sequence), 0) AS max_seq FROM jobs').get() as {
        max_seq: number;
      };
      const sequence = seqRow.max_seq + 1;
      const id = `${String(sequence).padStart(3, '0')}-${slugifyTitle(input.issueTitle)}`;
      const branch = `${input.branchPrefix}${id}`;
      const worktreePath = path.resolve(input.worktreesRoot, id);
      const ts = nowIso();
      const source: JobSource = input.source ?? (input.issueNumber !== null ? 'github_issue' : 'submission');
      const repoMode: RepoMode = input.repoMode ?? 'existing';

      db.prepare(
        `INSERT INTO jobs (
          id, sequence, source, issue_number, issue_title, issue_url,
          idea_prompt, figma_url, requester_email, repo_mode, target_repo, pending_checkpoint,
          branch, worktree_path, stage, round, round_limit, reviews_json, cost_usd, started_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, 'intake', 0, ?, '{}', 0, ?, ?)`,
      ).run(
        id,
        sequence,
        source,
        input.issueNumber,
        input.issueTitle,
        input.issueUrl,
        input.ideaPrompt ?? null,
        input.figmaUrl ?? null,
        input.requesterEmail ?? null,
        repoMode,
        input.targetRepo ?? null,
        branch,
        worktreePath,
        input.roundLimit,
        ts,
        ts,
      );

      const label =
        input.issueNumber !== null
          ? `issue #${input.issueNumber}`
          : `submission "${input.issueTitle}"`;
      db.prepare(
        `INSERT INTO events (job_id, type, stage, round, message, created_at)
         VALUES (?, 'job_created', 'intake', 0, ?, ?)`,
      ).run(id, `Created job ${id} for ${label}`, ts);

      const created = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as unknown as RawJobRow;
      return rowToJob(created);
    });
  }

  async getJob(idOrIssue: string | number): Promise<JobRecord | null> {
    const db = this.getDb();
    if (typeof idOrIssue === 'number' || /^\d+$/.test(String(idOrIssue))) {
      return this.getJobByIssue(Number(idOrIssue));
    }
    const row = db.prepare('SELECT * FROM jobs WHERE id = ?').get(idOrIssue) as unknown as RawJobRow | undefined;
    return row ? rowToJob(row) : null;
  }

  async getJobByIssue(issueNumber: number): Promise<JobRecord | null> {
    const db = this.getDb();
    const row = db
      .prepare('SELECT * FROM jobs WHERE issue_number = ?')
      .get(issueNumber) as unknown as RawJobRow | undefined;
    return row ? rowToJob(row) : null;
  }

  async listJobs(filter?: { stage?: JobStage }): Promise<JobRecord[]> {
    const db = this.getDb();
    const rows = filter?.stage
      ? (db.prepare('SELECT * FROM jobs WHERE stage = ? ORDER BY sequence ASC').all(filter.stage) as unknown as RawJobRow[])
      : (db.prepare('SELECT * FROM jobs ORDER BY sequence ASC').all() as unknown as RawJobRow[]);
    return rows.map(rowToJob);
  }

  async updateJob(
    id: string,
    patch: Partial<Omit<JobRecord, 'id' | 'sequence' | 'issueNumber'>>,
  ): Promise<JobRecord> {
    return this.inTransaction((db) => {
      const existing = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as unknown as RawJobRow | undefined;
      if (!existing) throw new Error(`Job not found: ${id}`);
      const merged: JobRecord = {
        ...rowToJob(existing),
        ...patch,
        updatedAt: nowIso(),
      };
      this.writeJobRow(db, merged);
      return merged;
    });
  }

  async deleteJob(idOrIssue: string | number): Promise<JobRecord | null> {
    const existing = await this.getJob(idOrIssue);
    if (!existing) return null;

    return this.inTransaction((db) => {
      const id = existing.id;
      db.prepare('UPDATE figma_change_proposals SET job_id = NULL WHERE job_id = ?').run(id);
      db.prepare('DELETE FROM job_rounds WHERE job_id = ?').run(id);
      db.prepare('DELETE FROM review_verdicts WHERE job_id = ?').run(id);
      db.prepare('DELETE FROM usage_ledger WHERE job_id = ?').run(id);
      db.prepare('DELETE FROM events WHERE job_id = ?').run(id);
      db.prepare('DELETE FROM leases WHERE job_id = ?').run(id);
      db.prepare('DELETE FROM approval_tokens WHERE job_id = ?').run(id);
      db.prepare('DELETE FROM notification_log WHERE job_id = ?').run(id);
      db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
      return existing;
    });
  }

  async transitionJob(
    id: string,
    toStage: JobStage,
    patch: Partial<Omit<JobRecord, 'id' | 'sequence' | 'issueNumber' | 'stage'>> = {},
    eventMessage?: string,
  ): Promise<JobRecord> {
    return this.inTransaction((db) => {
      const existing = db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as unknown as RawJobRow | undefined;
      if (!existing) throw new Error(`Job not found: ${id}`);
      const current = rowToJob(existing);
      assertLegalTransition(current.stage, toStage);

      const ts = nowIso();
      const endedAt =
        isTerminalStage(toStage) || isWaitingStage(toStage) ? ts : null;

      const next: JobRecord = {
        ...current,
        ...patch,
        stage: toStage,
        updatedAt: ts,
        endedAt: patch.endedAt !== undefined ? patch.endedAt : endedAt,
      };
      this.writeJobRow(db, next);

      db.prepare(
        `INSERT INTO events (job_id, type, stage, round, message, payload_json, created_at)
         VALUES (?, 'stage_transition', ?, ?, ?, ?, ?)`,
      ).run(
        id,
        toStage,
        next.round,
        eventMessage ?? `Transitioned ${current.stage} -> ${toStage}`,
        JSON.stringify({ from: current.stage, to: toStage }),
        ts,
      );

      return next;
    });
  }

  private writeJobRow(db: DatabaseSync, job: JobRecord): void {
    db.prepare(
      `UPDATE jobs SET
        source = ?,
        issue_title = ?,
        issue_url = ?,
        idea_prompt = ?,
        figma_url = ?,
        requester_email = ?,
        repo_mode = ?,
        target_repo = ?,
        pending_checkpoint = ?,
        pr_number = ?,
        pr_url = ?,
        branch = ?,
        worktree_path = ?,
        stage = ?,
        round = ?,
        round_limit = ?,
        intake_json = ?,
        routing_json = ?,
        last_gate_verdict = ?,
        last_gate_commit_sha = ?,
        reviews_json = ?,
        cost_usd = ?,
        updated_at = ?,
        ended_at = ?,
        error_message = ?,
        paused_until = ?
       WHERE id = ?`,
    ).run(
      job.source,
      job.issueTitle,
      job.issueUrl,
      job.ideaPrompt,
      job.figmaUrl,
      job.requesterEmail,
      job.repoMode,
      job.targetRepo,
      job.pendingCheckpoint,
      job.prNumber,
      job.prUrl,
      job.branch,
      job.worktreePath,
      job.stage,
      job.round,
      job.roundLimit,
      job.intake ? JSON.stringify(job.intake) : null,
      job.routing ? JSON.stringify(job.routing) : null,
      job.lastGateVerdict,
      job.lastGateCommitSha,
      JSON.stringify(job.reviews),
      job.costUsd,
      job.updatedAt,
      job.endedAt,
      job.errorMessage,
      job.pausedUntil ?? null,
      job.id,
    );
  }

  async countActiveJobs(excludeJobId?: string): Promise<number> {
    const db = this.getDb();
    const rows = db.prepare('SELECT id, stage FROM jobs').all() as Array<{ id: string; stage: string }>;
    return rows.filter(
      (r) => r.id !== excludeJobId && holdsConcurrencySlot(r.stage as JobStage),
    ).length;
  }

  async upsertRound(round: JobRoundRecord): Promise<void> {
    const db = this.getDb();
    db.prepare(
      `INSERT INTO job_rounds (job_id, round, commit_sha, gate_verdict, gate_duration_ms, created_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(job_id, round) DO UPDATE SET
         commit_sha = excluded.commit_sha,
         gate_verdict = excluded.gate_verdict,
         gate_duration_ms = excluded.gate_duration_ms,
         completed_at = excluded.completed_at`,
    ).run(
      round.jobId,
      round.round,
      round.commitSha,
      round.gateVerdict,
      round.gateDurationMs,
      round.createdAt,
      round.completedAt,
    );
  }

  async listRounds(jobId: string): Promise<JobRoundRecord[]> {
    const db = this.getDb();
    const rows = db
      .prepare('SELECT * FROM job_rounds WHERE job_id = ? ORDER BY round ASC')
      .all(jobId) as Array<Record<string, any>>;
    return rows.map((r) => ({
      jobId: r.job_id,
      round: r.round,
      commitSha: r.commit_sha,
      gateVerdict: r.gate_verdict,
      gateDurationMs: r.gate_duration_ms,
      createdAt: r.created_at,
      completedAt: r.completed_at,
    }));
  }

  async saveReview(review: ReviewRecord): Promise<void> {
    const db = this.getDb();
    db.prepare(
      `INSERT INTO review_verdicts (
         job_id, round, reviewer, model, commit_sha, verdict, summary_json, findings_count, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(job_id, round, reviewer) DO UPDATE SET
         model = excluded.model,
         commit_sha = excluded.commit_sha,
         verdict = excluded.verdict,
         summary_json = excluded.summary_json,
         findings_count = excluded.findings_count,
         created_at = excluded.created_at`,
    ).run(
      review.jobId,
      review.round,
      review.reviewer,
      review.model,
      review.commitSha,
      review.verdict,
      JSON.stringify(review.summary),
      review.findingsCount,
      review.createdAt,
    );
  }

  async listReviews(jobId: string, round?: number): Promise<ReviewRecord[]> {
    const db = this.getDb();
    const rows =
      round !== undefined
        ? (db
            .prepare(
              'SELECT * FROM review_verdicts WHERE job_id = ? AND round = ? ORDER BY reviewer ASC',
            )
            .all(jobId, round) as Array<Record<string, any>>)
        : (db
            .prepare('SELECT * FROM review_verdicts WHERE job_id = ? ORDER BY round ASC, reviewer ASC')
            .all(jobId) as Array<Record<string, any>>);
    return rows.map((r) => ({
      jobId: r.job_id,
      round: r.round,
      reviewer: r.reviewer,
      model: r.model,
      commitSha: r.commit_sha,
      verdict: r.verdict,
      summary: JSON.parse(r.summary_json || '[]'),
      findingsCount: r.findings_count,
      createdAt: r.created_at,
    }));
  }

  async recordUsage(usage: Omit<UsageRecord, 'id'>): Promise<void> {
    this.inTransaction((db) => {
      db.prepare(
        `INSERT INTO usage_ledger (
           job_id, round, stage, role, provider, model,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        usage.jobId,
        usage.round,
        usage.stage,
        usage.role,
        usage.provider,
        usage.model,
        usage.inputTokens,
        usage.outputTokens,
        usage.cacheReadTokens,
        usage.cacheWriteTokens,
        usage.costUsd,
        usage.createdAt,
      );

      db.prepare('UPDATE jobs SET cost_usd = cost_usd + ?, updated_at = ? WHERE id = ?').run(
        usage.costUsd,
        nowIso(),
        usage.jobId,
      );
    });
  }

  async listUsage(jobId?: string): Promise<UsageRecord[]> {
    const db = this.getDb();
    const rows = jobId
      ? (db.prepare('SELECT * FROM usage_ledger WHERE job_id = ? ORDER BY id ASC').all(jobId) as Array<Record<string, any>>)
      : (db.prepare('SELECT * FROM usage_ledger ORDER BY id ASC').all() as Array<Record<string, any>>);
    return rows.map((r) => ({
      id: r.id,
      jobId: r.job_id,
      round: r.round,
      stage: r.stage,
      role: r.role,
      provider: r.provider,
      model: r.model,
      inputTokens: r.input_tokens,
      outputTokens: r.output_tokens,
      cacheReadTokens: r.cache_read_tokens,
      cacheWriteTokens: r.cache_write_tokens,
      costUsd: r.cost_usd,
      createdAt: r.created_at,
    }));
  }

  async appendEvent(event: Omit<JobEvent, 'id'>): Promise<void> {
    const db = this.getDb();
    db.prepare(
      `INSERT INTO events (job_id, type, stage, round, message, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      event.jobId,
      event.type,
      event.stage,
      event.round,
      event.message,
      event.payload ? JSON.stringify(event.payload) : null,
      event.createdAt,
    );
  }

  async listEvents(jobId?: string, limit = 200): Promise<JobEvent[]> {
    const db = this.getDb();
    const rows = jobId
      ? (db
          .prepare('SELECT * FROM events WHERE job_id = ? ORDER BY id DESC LIMIT ?')
          .all(jobId, limit) as Array<Record<string, any>>)
      : (db.prepare('SELECT * FROM events ORDER BY id DESC LIMIT ?').all(limit) as Array<Record<string, any>>);
    return rows.reverse().map((r) => ({
      id: r.id,
      jobId: r.job_id,
      type: r.type,
      stage: r.stage as JobStage,
      round: r.round,
      message: r.message,
      ...(r.payload_json ? { payload: JSON.parse(r.payload_json) } : {}),
      createdAt: r.created_at,
    }));
  }

  async acquireLease(jobId: string, ownerId: string, ttlMs: number): Promise<boolean> {
    return this.inTransaction((db) => {
      const now = Date.now();
      const existing = db
        .prepare('SELECT owner_id, expires_at FROM leases WHERE job_id = ?')
        .get(jobId) as { owner_id: string; expires_at: number } | undefined;

      if (existing && existing.owner_id !== ownerId && existing.expires_at > now) {
        return false;
      }

      db.prepare(
        `INSERT INTO leases (job_id, owner_id, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(job_id) DO UPDATE SET owner_id = excluded.owner_id, expires_at = excluded.expires_at`,
      ).run(jobId, ownerId, now + ttlMs);
      return true;
    });
  }

  async renewLease(jobId: string, ownerId: string, ttlMs: number): Promise<boolean> {
    const db = this.getDb();
    const res = db
      .prepare('UPDATE leases SET expires_at = ? WHERE job_id = ? AND owner_id = ?')
      .run(Date.now() + ttlMs, jobId, ownerId);
    return Number(res.changes) > 0;
  }

  async releaseLease(jobId: string, ownerId: string): Promise<void> {
    const db = this.getDb();
    db.prepare('DELETE FROM leases WHERE job_id = ? AND owner_id = ?').run(jobId, ownerId);
  }

  async createApprovalToken(input: CreateApprovalTokenInput): Promise<ApprovalTokenRecord> {
    const db = this.getDb();
    const ts = nowIso();
    db.prepare(
      `INSERT INTO approval_tokens (token_hash, job_id, checkpoint, recipient_email, expires_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(input.tokenHash, input.jobId, input.checkpoint, input.recipientEmail, input.expiresAt, ts);
    const row = db
      .prepare('SELECT * FROM approval_tokens WHERE token_hash = ?')
      .get(input.tokenHash) as Record<string, any>;
    return rowToApprovalToken(row);
  }

  async getApprovalToken(tokenHash: string): Promise<ApprovalTokenRecord | null> {
    const db = this.getDb();
    const row = db
      .prepare('SELECT * FROM approval_tokens WHERE token_hash = ?')
      .get(tokenHash) as Record<string, any> | undefined;
    return row ? rowToApprovalToken(row) : null;
  }

  async consumeApprovalToken(
    tokenHash: string,
    decision: HumanApprovalAction,
    comment: string | null,
  ): Promise<ApprovalTokenRecord | null> {
    return this.inTransaction((db) => {
      const row = db
        .prepare('SELECT * FROM approval_tokens WHERE token_hash = ?')
        .get(tokenHash) as Record<string, any> | undefined;
      if (!row) return null;
      if (row.used_at) return null;
      if (Date.parse(row.expires_at) <= Date.now()) return null;

      const ts = nowIso();
      db.prepare(
        `UPDATE approval_tokens SET used_at = ?, decision = ?, comment = ? WHERE token_hash = ? AND used_at IS NULL`,
      ).run(ts, decision, comment, tokenHash);

      const updated = db
        .prepare('SELECT * FROM approval_tokens WHERE token_hash = ?')
        .get(tokenHash) as Record<string, any>;
      return rowToApprovalToken(updated);
    });
  }

  async listApprovalTokens(jobId: string): Promise<ApprovalTokenRecord[]> {
    const db = this.getDb();
    const rows = db
      .prepare('SELECT * FROM approval_tokens WHERE job_id = ? ORDER BY created_at DESC')
      .all(jobId) as Array<Record<string, any>>;
    return rows.map(rowToApprovalToken);
  }

  async hasNotificationKey(idempotencyKey: string): Promise<boolean> {
    const db = this.getDb();
    const row = db
      .prepare('SELECT 1 FROM notification_log WHERE idempotency_key = ?')
      .get(idempotencyKey);
    return Boolean(row);
  }

  async recordNotification(
    record: Omit<NotificationLogRecord, 'id'>,
  ): Promise<NotificationLogRecord> {
    const db = this.getDb();
    db.prepare(
      `INSERT OR IGNORE INTO notification_log (
         job_id, channel, recipient, template, idempotency_key,
         provider_message_id, provider_thread_id, status, error_message, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      record.jobId,
      record.channel,
      record.recipient,
      record.template,
      record.idempotencyKey,
      record.providerMessageId,
      record.providerThreadId,
      record.status,
      record.errorMessage,
      record.createdAt,
    );
    const row = db
      .prepare('SELECT * FROM notification_log WHERE idempotency_key = ?')
      .get(record.idempotencyKey) as Record<string, any>;
    return rowToNotification(row);
  }

  async listNotifications(jobId?: string): Promise<NotificationLogRecord[]> {
    const db = this.getDb();
    const rows = jobId
      ? (db
          .prepare('SELECT * FROM notification_log WHERE job_id = ? ORDER BY id ASC')
          .all(jobId) as Array<Record<string, any>>)
      : (db.prepare('SELECT * FROM notification_log ORDER BY id ASC').all() as Array<Record<string, any>>);
    return rows.map(rowToNotification);
  }

  async getFigmaWatchState(watchKey: string): Promise<FigmaWatchStateRecord | null> {
    const db = this.getDb();
    const row = db
      .prepare('SELECT * FROM figma_watch_state WHERE watch_key = ?')
      .get(watchKey) as Record<string, any> | undefined;
    return row ? rowToFigmaWatchState(row) : null;
  }

  async upsertFigmaWatchState(state: FigmaWatchStateRecord): Promise<FigmaWatchStateRecord> {
    const db = this.getDb();
    db.prepare(
      `INSERT INTO figma_watch_state (
         watch_key, file_key, node_id, figma_url, last_source,
         last_version_id, last_metadata_hash, last_variables_hash,
         baseline_json, last_checked_at, last_error
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(watch_key) DO UPDATE SET
         file_key = excluded.file_key,
         node_id = excluded.node_id,
         figma_url = excluded.figma_url,
         last_source = excluded.last_source,
         last_version_id = excluded.last_version_id,
         last_metadata_hash = excluded.last_metadata_hash,
         last_variables_hash = excluded.last_variables_hash,
         baseline_json = excluded.baseline_json,
         last_checked_at = excluded.last_checked_at,
         last_error = excluded.last_error`,
    ).run(
      state.watchKey,
      state.fileKey,
      state.nodeId,
      state.figmaUrl,
      state.lastSource,
      state.lastVersionId,
      state.lastMetadataHash,
      state.lastVariablesHash,
      JSON.stringify(state.baseline),
      state.lastCheckedAt,
      state.lastError,
    );
    return (await this.getFigmaWatchState(state.watchKey))!;
  }

  async createFigmaChangeProposal(
    proposal: Omit<FigmaChangeProposalRecord, 'id' | 'status' | 'jobId' | 'createdAt' | 'resolvedAt'>,
  ): Promise<FigmaChangeProposalRecord> {
    const db = this.getDb();
    const id = `figma-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
    const createdAt = nowIso();
    db.prepare(
      `INSERT INTO figma_change_proposals (
         id, watch_key, file_key, node_id, figma_url, detection_mode,
         from_version_id, to_version_id, author, title, summary_json,
         diff_markdown, next_baseline_json, status, job_id, created_at, resolved_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', NULL, ?, NULL)`,
    ).run(
      id,
      proposal.watchKey,
      proposal.fileKey,
      proposal.nodeId,
      proposal.figmaUrl,
      proposal.detectionMode,
      proposal.fromVersionId,
      proposal.toVersionId,
      proposal.author,
      proposal.title,
      JSON.stringify(proposal.summary),
      proposal.diffMarkdown,
      JSON.stringify(proposal.nextBaseline),
      createdAt,
    );
    return (await this.getFigmaChangeProposal(id))!;
  }

  async getFigmaChangeProposal(id: string): Promise<FigmaChangeProposalRecord | null> {
    const db = this.getDb();
    const row = db
      .prepare('SELECT * FROM figma_change_proposals WHERE id = ?')
      .get(id) as Record<string, any> | undefined;
    return row ? rowToFigmaChangeProposal(row) : null;
  }

  async listFigmaChangeProposals(
    filter: { status?: FigmaChangeProposalStatus; limit?: number } = {},
  ): Promise<FigmaChangeProposalRecord[]> {
    const db = this.getDb();
    const limit = Math.max(1, Math.min(100, filter.limit ?? 30));
    const rows = filter.status
      ? (db
          .prepare(
            'SELECT * FROM figma_change_proposals WHERE status = ? ORDER BY created_at DESC LIMIT ?',
          )
          .all(filter.status, limit) as Array<Record<string, any>>)
      : (db
          .prepare('SELECT * FROM figma_change_proposals ORDER BY created_at DESC LIMIT ?')
          .all(limit) as Array<Record<string, any>>);
    return rows.map(rowToFigmaChangeProposal);
  }

  async resolveFigmaChangeProposal(
    id: string,
    status: 'approved' | 'dismissed',
    jobId: string | null = null,
  ): Promise<FigmaChangeProposalRecord | null> {
    const db = this.getDb();
    const existing = await this.getFigmaChangeProposal(id);
    if (!existing) return null;
    const resolvedAt = nowIso();
    db.prepare(
      `UPDATE figma_change_proposals
       SET status = ?, job_id = ?, resolved_at = ?
       WHERE id = ?`,
    ).run(status, jobId, resolvedAt, id);
    return this.getFigmaChangeProposal(id);
  }
}
