import crypto from 'node:crypto';
import { SecretRedactor, type ConnectionSummary, type CredentialVault } from '@ricstack/core';
import { getZohoHosts, type ZohoRegion } from '@ricstack/notifications';

export const ZOHO_MAIL_SCOPES = ['ZohoMail.accounts.READ', 'ZohoMail.messages.CREATE'] as const;

interface PendingZohoOAuthFlow {
  state: string;
  region: ZohoRegion;
  accountsBase: string;
  mailApiBase: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  createdAt: number;
}

export interface StartZohoOAuthInput {
  region?: ZohoRegion;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  accountsBaseUrl?: string;
  mailApiBaseUrl?: string;
}

export interface StartZohoOAuthResult {
  authorizationUrl: string;
  state: string;
  redirectUri: string;
}

export interface CompleteZohoOAuthResult {
  connectionId: 'zoho-mail';
  accountId: string;
  primaryEmailAddress: string;
  summary: ConnectionSummary;
}

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export class ZohoOAuthManager {
  private readonly pending = new Map<string, PendingZohoOAuthFlow>();
  private readonly fetchImpl: typeof fetch;
  private readonly flowTtlMs: number;

  constructor(options: { fetchImpl?: typeof fetch; flowTtlMs?: number } = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.flowTtlMs = options.flowTtlMs ?? 10 * 60_000;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [state, flow] of this.pending.entries()) {
      if (now - flow.createdAt > this.flowTtlMs) {
        this.pending.delete(state);
      }
    }
  }

  startFlow(input: StartZohoOAuthInput): StartZohoOAuthResult {
    this.pruneExpired();
    const clientId = input.clientId.trim();
    const clientSecret = input.clientSecret.trim();
    if (!clientId || !clientSecret) {
      throw new Error('Zoho OAuth Client ID and Client Secret are required.');
    }

    const region: ZohoRegion = input.region ?? 'com';
    const hosts = getZohoHosts(region);
    const accountsBase = (input.accountsBaseUrl ?? hosts.accountsBase).replace(/\/+$/, '');
    const mailApiBase = (input.mailApiBaseUrl ?? hosts.mailApiBase).replace(/\/+$/, '');
    const state = base64Url(crypto.randomBytes(24));

    const authUrl = new URL(`${accountsBase}/oauth/v2/auth`);
    authUrl.searchParams.set('scope', ZOHO_MAIL_SCOPES.join(','));
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('access_type', 'offline');
    authUrl.searchParams.set('prompt', 'consent');
    authUrl.searchParams.set('redirect_uri', input.redirectUri);
    authUrl.searchParams.set('state', state);

    this.pending.set(state, {
      state,
      region,
      accountsBase,
      mailApiBase,
      clientId,
      clientSecret,
      redirectUri: input.redirectUri,
      createdAt: Date.now(),
    });

    return {
      authorizationUrl: authUrl.toString(),
      state,
      redirectUri: input.redirectUri,
    };
  }

  async completeCallback(
    params: {
      code?: string | null;
      state?: string | null;
      error?: string | null;
      errorDescription?: string | null;
    },
    vault: CredentialVault,
  ): Promise<CompleteZohoOAuthResult> {
    this.pruneExpired();
    const state = params.state?.trim();
    if (!state) {
      throw new Error('Missing Zoho OAuth state parameter.');
    }
    const flow = this.pending.get(state);
    this.pending.delete(state);
    if (!flow) {
      throw new Error('Zoho OAuth session is invalid or expired. Please start sign-in again.');
    }

    if (params.error) {
      throw new Error(params.errorDescription || `Zoho authorization denied: ${params.error}`);
    }

    const code = params.code?.trim();
    if (!code) {
      throw new Error('Missing authorization code in Zoho callback.');
    }

    const redactor = new SecretRedactor([flow.clientSecret]);
    const tokenEndpoint = `${flow.accountsBase}/oauth/v2/token`;

    const tokenRes = await this.fetchImpl(tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: flow.clientId,
        client_secret: flow.clientSecret,
        redirect_uri: flow.redirectUri,
        code,
      }).toString(),
    });

    if (!tokenRes.ok) {
      const errText = await tokenRes.text().catch(() => '');
      throw new Error(
        `Zoho OAuth token exchange failed (HTTP ${tokenRes.status}): ${redactor.redact(errText.slice(0, 200))}`,
      );
    }

    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in?: number;
      error?: string;
    };

    if (tokenData.error || !tokenData.access_token) {
      throw new Error(
        `Zoho OAuth token error: ${tokenData.error ?? 'response did not include access_token'}`,
      );
    }

    redactor.register(tokenData.access_token);
    if (tokenData.refresh_token) redactor.register(tokenData.refresh_token);

    // Discover the authenticated user's Zoho Mail accountId & primaryEmailAddress
    const acctRes = await this.fetchImpl(`${flow.mailApiBase}/api/accounts`, {
      method: 'GET',
      headers: {
        Authorization: `Zoho-oauthtoken ${tokenData.access_token}`,
        Accept: 'application/json',
      },
    });

    if (!acctRes.ok) {
      const errText = await acctRes.text().catch(() => '');
      throw new Error(
        `Could not read Zoho Mail account profile (HTTP ${acctRes.status}): ${redactor.redact(errText.slice(0, 200))}`,
      );
    }

    const acctData = (await acctRes.json()) as {
      data?: Array<{
        accountId?: string;
        primaryEmailAddress?: string;
        mailboxAddress?: string;
      }>;
    };
    const firstAccount = acctData.data?.[0];
    const accountId = firstAccount?.accountId ? String(firstAccount.accountId) : '';
    const primaryEmailAddress =
      firstAccount?.primaryEmailAddress || firstAccount?.mailboxAddress || '';

    if (!accountId || !primaryEmailAddress) {
      throw new Error('Zoho Mail /api/accounts did not return an accountId and email address.');
    }

    const expiresAt =
      typeof tokenData.expires_in === 'number' && Number.isFinite(tokenData.expires_in)
        ? new Date(Date.now() + tokenData.expires_in * 1000).toISOString()
        : undefined;

    vault.set('zoho-mail', {
      method: 'oauth',
      accessToken: tokenData.access_token,
      ...(tokenData.refresh_token ? { refreshToken: tokenData.refresh_token } : {}),
      tokenType: 'Zoho-oauthtoken',
      ...(expiresAt ? { expiresAt } : {}),
      scopes: [...ZOHO_MAIL_SCOPES],
      accountLabel: primaryEmailAddress,
      tokenEndpoint,
      clientId: flow.clientId,
      clientSecret: flow.clientSecret,
      resourceUrl: `${flow.mailApiBase}/api/accounts/${accountId}`,
    });

    return {
      connectionId: 'zoho-mail',
      accountId,
      primaryEmailAddress,
      summary: vault.getSummary('zoho-mail'),
    };
  }
}
