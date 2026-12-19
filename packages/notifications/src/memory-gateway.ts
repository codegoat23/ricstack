import type { EmailGateway, EmailMessage, EmailSendResult } from './types.js';

export interface SentEmailRecord extends EmailMessage {
  messageId: string;
  threadId: string;
  sentAt: string;
}

export class InMemoryEmailGateway implements EmailGateway {
  readonly id = 'memory';
  readonly sentMessages: SentEmailRecord[] = [];
  private seq = 1;

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const messageId = `msg_mem_${this.seq}`;
    const threadId = `thr_mem_${this.seq}`;
    this.seq += 1;
    this.sentMessages.push({
      ...message,
      messageId,
      threadId,
      sentAt: new Date().toISOString(),
    });
    return { messageId, threadId };
  }
}
