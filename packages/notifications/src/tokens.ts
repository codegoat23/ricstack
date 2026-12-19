import crypto from 'node:crypto';
import type { ApprovalCheckpoint, ApprovalTokenRecord, HumanApprovalAction } from '@ricstack/core';
import type { PersistenceStore } from '@ricstack/persistence';

export interface IssuedApprovalToken {
  rawToken: string;
  record: ApprovalTokenRecord;
}

export type VerifyTokenResult =
  | { valid: true; record: ApprovalTokenRecord }
  | { valid: false; reason: 'not_found' | 'already_used' | 'expired' };

export class ApprovalTokenService {
  private readonly store: PersistenceStore;
  private readonly signingSecret: string;

  constructor(store: PersistenceStore, signingSecret?: string) {
    this.store = store;
    // Signing secret strengthens token hashing; persists across restarts when RICSTACK_APPROVAL_SECRET is set.
    this.signingSecret = signingSecret ?? process.env.RICSTACK_APPROVAL_SECRET ?? 'ricstack-local-signing-key';
  }

  hashToken(rawToken: string): string {
    return crypto.createHmac('sha256', this.signingSecret).update(rawToken).digest('hex');
  }

  async issueToken(
    jobId: string,
    checkpoint: ApprovalCheckpoint,
    recipientEmail: string | null,
    ttlHours = 72,
  ): Promise<IssuedApprovalToken> {
    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = this.hashToken(rawToken);
    const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000).toISOString();

    const record = await this.store.createApprovalToken({
      tokenHash,
      jobId,
      checkpoint,
      recipientEmail,
      expiresAt,
    });
    return { rawToken, record };
  }

  async verifyToken(rawToken: string): Promise<VerifyTokenResult> {
    if (!rawToken || rawToken.length < 16) {
      return { valid: false, reason: 'not_found' };
    }
    const record = await this.store.getApprovalToken(this.hashToken(rawToken));
    if (!record) return { valid: false, reason: 'not_found' };
    if (record.usedAt) return { valid: false, reason: 'already_used' };
    if (Date.parse(record.expiresAt) <= Date.now()) {
      return { valid: false, reason: 'expired' };
    }
    return { valid: true, record };
  }

  async consumeToken(
    rawToken: string,
    decision: HumanApprovalAction,
    comment: string | null = null,
  ): Promise<ApprovalTokenRecord | null> {
    if (!rawToken || rawToken.length < 16) return null;
    return this.store.consumeApprovalToken(this.hashToken(rawToken), decision, comment);
  }
}
