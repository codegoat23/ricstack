import { SecretRedactor } from '@ricstack/core';
import type { EmailGateway, EmailMessage, EmailSendResult } from './types.js';

export const DEFAULT_MAILMOOSE_API_URL = 'https://www.mailmoose.dev/api/v1';

export interface MailMooseEmailGatewayOptions {
  apiKey: string;
  from: string;
  apiBaseUrl?: string;
  confirmNewRecipient?: boolean;
  redactor?: SecretRedactor;
  fetchImpl?: typeof fetch;
}

export class MailMooseEmailGateway implements EmailGateway {
  readonly id = 'mailmoose';
  private readonly apiKey: string;
  private readonly from: string;
  private readonly apiBaseUrl: string;
  private readonly confirmNewRecipient: boolean;
  private readonly redactor: SecretRedactor;
  private readonly fetchImpl: typeof fetch;

  constructor(options: MailMooseEmailGatewayOptions) {
    if (!options.apiKey) {
      throw new Error('MailMooseEmailGateway requires an apiKey (set MAILMOOSE_API_KEY)');
    }
    if (!options.from) {
      throw new Error('MailMooseEmailGateway requires a verified sender `from` address');
    }
    this.apiKey = options.apiKey;
    this.from = options.from;
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_MAILMOOSE_API_URL).replace(/\/$/, '');
    this.confirmNewRecipient = options.confirmNewRecipient ?? true;
    this.redactor = options.redactor ?? new SecretRedactor([options.apiKey]);
    this.redactor.register(options.apiKey);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const payload = {
      from: this.from,
      to: message.to,
      subject: this.redactor.redact(message.subject),
      html: this.redactor.redact(message.html),
      confirmNewRecipient: this.confirmNewRecipient,
    };

    const res = await this.fetchImpl(`${this.apiBaseUrl}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        `MailMoose API error (${res.status}): ${this.redactor.redact(errText.slice(0, 400))}`,
      );
    }

    const data = (await res.json()) as { messageId?: string; threadId?: string };
    return {
      messageId: String(data.messageId ?? `mm_${Date.now()}`),
      threadId: data.threadId ? String(data.threadId) : null,
    };
  }
}
