import { SecretRedactor, type CredentialVault } from '@ricstack/core';
import type { EmailGateway, EmailMessage, EmailSendResult } from './types.js';

export type ZohoRegion = 'com' | 'eu' | 'in' | 'com.au' | 'jp';

export function getZohoHosts(region: ZohoRegion = 'com'): {
  accountsBase: string;
  mailApiBase: string;
} {
  return {
    accountsBase: `https://accounts.zoho.${region}`,
    mailApiBase: `https://mail.zoho.${region}`,
  };
}

export interface ZohoMailEmailGatewayOptions {
  /** Vault holding the `'zoho-mail'` OAuth 2.0 credential (accessToken + refreshToken). */
  vault?: CredentialVault;
  /** Direct access token override (for tests or non-vault usage). */
  accessToken?: string;
  /** Zoho Mail numeric accountId (auto-read from vault `resourceUrl` if omitted). */
  accountId?: string;
  /** Verified sender email address (auto-read from vault `accountLabel` if omitted). */
  from?: string;
  /** Zoho region data center (`com` | `eu` | `in` | `com.au` | `jp`). */
  region?: ZohoRegion;
  /** Optional explicit mail API base URL override for tests. */
  mailApiBaseUrl?: string;
  redactor?: SecretRedactor;
  fetchImpl?: typeof fetch;
}

/**
 * Sends RicStack notification & approval-link emails via Zoho Mail's official OAuth 2.0 REST API
 * (`POST /api/accounts/{accountId}/messages`) with automatic `refresh_token` renewal — never
 * requiring the user's Zoho password.
 */
export class ZohoMailEmailGateway implements EmailGateway {
  readonly id = 'zoho';
  private readonly vault?: CredentialVault;
  private readonly staticAccessToken?: string;
  private readonly staticAccountId?: string;
  private readonly staticFrom?: string;
  private readonly region: ZohoRegion;
  private readonly mailApiBaseUrl?: string;
  private readonly redactor: SecretRedactor;
  private readonly fetchImpl: typeof fetch;

  constructor(options: ZohoMailEmailGatewayOptions = {}) {
    this.vault = options.vault;
    this.staticAccessToken = options.accessToken;
    this.staticAccountId = options.accountId;
    this.staticFrom = options.from;
    this.region = options.region ?? 'com';
    this.mailApiBaseUrl = options.mailApiBaseUrl?.replace(/\/+$/, '');
    this.redactor = options.redactor ?? new SecretRedactor();
    if (options.accessToken) this.redactor.register(options.accessToken);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async resolveAuth(): Promise<{
    accessToken: string;
    accountId: string;
    fromAddress: string;
    mailApiBase: string;
  }> {
    const hosts = getZohoHosts(this.region);
    const record = this.vault?.get('zoho-mail');

    let accessToken = record?.accessToken ?? this.staticAccessToken;
    if (!accessToken) {
      throw new Error('Zoho Mail is not connected. Sign in with Zoho OAuth in the RicStack dashboard.');
    }

    // Automatically refresh expired Zoho OAuth access tokens (60s safety skew)
    if (
      record &&
      this.vault &&
      record.refreshToken &&
      record.clientId &&
      record.tokenEndpoint &&
      record.expiresAt &&
      Date.parse(record.expiresAt) <= Date.now() + 60_000
    ) {
      const form = new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: record.refreshToken,
        client_id: record.clientId,
        ...(record.clientSecret ? { client_secret: record.clientSecret } : {}),
      });
      const refreshRes = await this.fetchImpl(record.tokenEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: form.toString(),
      });
      if (refreshRes.ok) {
        const refreshed = (await refreshRes.json()) as {
          access_token?: string;
          expires_in?: number;
        };
        if (refreshed.access_token) {
          accessToken = refreshed.access_token;
          const nextExpiresAt =
            typeof refreshed.expires_in === 'number'
              ? new Date(Date.now() + refreshed.expires_in * 1000).toISOString()
              : undefined;
          this.vault.set('zoho-mail', {
            ...record,
            accessToken,
            ...(nextExpiresAt ? { expiresAt: nextExpiresAt } : {}),
          });
        }
      }
    }

    this.redactor.register(accessToken);

    // Parse mailApiBase + accountId from vault resourceUrl (e.g. https://mail.zoho.com/api/accounts/123456)
    let mailApiBase = this.mailApiBaseUrl ?? hosts.mailApiBase;
    let accountId = this.staticAccountId ?? '';
    if (record?.resourceUrl) {
      const m = /^(https?:\/\/[^/]+)\/api\/accounts\/([^/?#]+)$/.exec(record.resourceUrl);
      if (m) {
        if (!this.mailApiBaseUrl) mailApiBase = m[1]!;
        if (!accountId) accountId = m[2]!;
      }
    }

    const fromAddress = this.staticFrom ?? record?.accountLabel ?? '';
    if (!accountId || !fromAddress) {
      throw new Error(
        'Zoho Mail accountId or sender email is missing. Reconnect Zoho Mail via OAuth in the dashboard.',
      );
    }

    return { accessToken, accountId, fromAddress, mailApiBase };
  }

  async send(message: EmailMessage): Promise<EmailSendResult> {
    const { accessToken, accountId, fromAddress, mailApiBase } = await this.resolveAuth();

    const payload = {
      fromAddress,
      toAddress: message.to,
      subject: this.redactor.redact(message.subject),
      content: this.redactor.redact(message.html),
      mailFormat: 'html',
    };

    const res = await this.fetchImpl(
      `${mailApiBase}/api/accounts/${encodeURIComponent(accountId)}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Zoho-oauthtoken ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(payload),
      },
    );

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        `Zoho Mail API error (HTTP ${res.status}): ${this.redactor.redact(errText.slice(0, 400))}`,
      );
    }

    const data = (await res.json().catch(() => ({}))) as {
      data?: { messageId?: string; mailId?: string };
      messageId?: string;
    };
    const messageId = String(
      data.data?.messageId ?? data.data?.mailId ?? data.messageId ?? `zoho_${Date.now()}`,
    );

    return {
      messageId,
      threadId: null,
    };
  }
}
