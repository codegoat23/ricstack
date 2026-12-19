export interface EmailMessage {
  to: string;
  subject: string;
  html: string;
  idempotencyKey?: string;
}

export interface EmailSendResult {
  messageId: string;
  threadId: string | null;
}

export interface EmailGateway {
  readonly id: string;
  send(message: EmailMessage): Promise<EmailSendResult>;
}
