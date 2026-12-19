import { SecretRedactor, type ApprovalCheckpoint, type JobRecord, type RicStackConfig } from '@ricstack/core';
import type { PersistenceStore } from '@ricstack/persistence';
import {
  renderApprovalRequestEmail,
  renderDeliveryEmail,
  renderJobStartedEmail,
  renderRejectedEmail,
} from './templates.js';
import { ApprovalTokenService } from './tokens.js';
import type { EmailGateway } from './types.js';

export interface FactoryNotifierOptions {
  config: RicStackConfig;
  store: PersistenceStore;
  emailGateway?: EmailGateway | null;
  tokenService?: ApprovalTokenService;
  redactor?: SecretRedactor;
}

export class FactoryNotifier {
  private readonly config: RicStackConfig;
  private readonly store: PersistenceStore;
  private readonly emailGateway: EmailGateway | null;
  readonly tokenService: ApprovalTokenService;
  private readonly redactor: SecretRedactor;

  constructor(options: FactoryNotifierOptions) {
    this.config = options.config;
    this.store = options.store;
    this.emailGateway = options.emailGateway ?? null;
    this.tokenService = options.tokenService ?? new ApprovalTokenService(options.store);
    this.redactor = options.redactor ?? new SecretRedactor();
  }

  private resolveRecipients(job: JobRecord): string[] {
    const list = new Set<string>();
    if (job.requesterEmail) list.add(job.requesterEmail.trim());
    for (const r of this.config.notifications.email.defaultRecipients) {
      if (r.trim()) list.add(r.trim());
    }
    return Array.from(list);
  }

  private get publicBaseUrl(): string {
    return this.config.notifications.publicBaseUrl.replace(/\/$/, '');
  }

  private async dispatchEmail(
    job: JobRecord,
    recipient: string,
    template: string,
    idempotencyKey: string,
    subject: string,
    html: string,
  ): Promise<void> {
    if (!this.emailGateway) return;
    if (await this.store.hasNotificationKey(idempotencyKey)) {
      return;
    }

    try {
      const result = await this.emailGateway.send({
        to: recipient,
        subject: this.redactor.redact(subject),
        html: this.redactor.redact(html),
        idempotencyKey,
      });
      await this.store.recordNotification({
        jobId: job.id,
        channel: 'email',
        recipient,
        template,
        idempotencyKey,
        providerMessageId: result.messageId,
        providerThreadId: result.threadId,
        status: 'sent',
        errorMessage: null,
        createdAt: new Date().toISOString(),
      });
    } catch (err) {
      await this.store.recordNotification({
        jobId: job.id,
        channel: 'email',
        recipient,
        template,
        idempotencyKey,
        providerMessageId: null,
        providerThreadId: null,
        status: 'failed',
        errorMessage: this.redactor.redact((err as Error).message),
        createdAt: new Date().toISOString(),
      });
    }
  }

  async notifyJobStarted(job: JobRecord): Promise<void> {
    const recipients = this.resolveRecipients(job);
    if (recipients.length === 0 || !this.emailGateway) return;
    const { subject, html } = renderJobStartedEmail(job, this.publicBaseUrl);
    for (const recipient of recipients) {
      await this.dispatchEmail(job, recipient, 'job_started', `started:${job.id}:${recipient}`, subject, html);
    }
  }

  async requestHumanApproval(
    job: JobRecord,
    checkpoint: ApprovalCheckpoint,
    summaryBullets: string[],
    details: string,
  ): Promise<{ rawTokens: string[] }> {
    const recipients = this.resolveRecipients(job);
    const rawTokens: string[] = [];

    if (recipients.length === 0) {
      // Still issue a usable approval token for dashboard/CLI flows even if no email recipient is configured.
      const issued = await this.tokenService.issueToken(
        job.id,
        checkpoint,
        null,
        this.config.notifications.approvalTokenTtlHours,
      );
      rawTokens.push(issued.rawToken);
      return { rawTokens };
    }

    for (const recipient of recipients) {
      const key = `approval:${job.id}:${checkpoint}:r${job.round}:${recipient}`;
      if (await this.store.hasNotificationKey(key)) {
        continue;
      }
      const issued = await this.tokenService.issueToken(
        job.id,
        checkpoint,
        recipient,
        this.config.notifications.approvalTokenTtlHours,
      );
      rawTokens.push(issued.rawToken);
      const approvalUrl = `${this.publicBaseUrl}/approvals/${encodeURIComponent(issued.rawToken)}`;
      const { subject, html } = renderApprovalRequestEmail(
        job,
        checkpoint,
        summaryBullets,
        approvalUrl,
        details,
      );
      await this.dispatchEmail(job, recipient, `approval_${checkpoint}`, key, subject, html);
    }

    return { rawTokens };
  }

  async notifyDelivered(job: JobRecord): Promise<void> {
    const recipients = this.resolveRecipients(job);
    if (recipients.length === 0 || !this.emailGateway) return;
    const { subject, html } = renderDeliveryEmail(job, this.publicBaseUrl);
    for (const recipient of recipients) {
      await this.dispatchEmail(job, recipient, 'delivered', `delivered:${job.id}:${recipient}`, subject, html);
    }
  }

  async notifyRejected(job: JobRecord, reason: string): Promise<void> {
    const recipients = this.resolveRecipients(job);
    if (recipients.length === 0 || !this.emailGateway) return;
    const { subject, html } = renderRejectedEmail(job, reason);
    for (const recipient of recipients) {
      await this.dispatchEmail(job, recipient, 'rejected', `rejected:${job.id}:${recipient}`, subject, html);
    }
  }
}
