import crypto from 'node:crypto';
import { SecretRedactor, type ConnectionSummary, type CredentialVault } from '@ricstack/core';

export class McpOAuthError extends Error {
  readonly code:
    | 'DISCOVERY_FAILED'
    | 'DCR_RESTRICTED'
    | 'CLIENT_ID_REQUIRED'
    | 'INVALID_STATE'
    | 'TOKEN_EXCHANGE_FAILED'
    | 'PROVIDER_ERROR';

  constructor(
    code: McpOAuthError['code'],
    message: string,
  ) {
    super(message);
    this.name = 'McpOAuthError';
    this.code = code;
  }
}

export interface DiscoveredMcpOAuth {
  resourceUrl: string;
  authorizationServer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
  scopesSupported: string[];
  defaultScope?: string;
}

interface PendingOAuthFlow {
  state: string;
  connectionId: string;
  mcpUrl: string;
  resourceUrl: string;
  redirectUri: string;
  codeVerifier: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  scopes: string[];
  createdAt: number;
}

export interface StartMcpOAuthInput {
  connectionId: string;
  mcpUrl: string;
  redirectUri: string;
  clientId?: string;
  clientSecret?: string;
  scopes?: string[];
}

export interface StartMcpOAuthResult {
  authorizationUrl: string;
  state: string;
  resourceUrl: string;
  scopes: string[];
}

export interface CompleteMcpOAuthResult {
  connectionId: string;
  summary: ConnectionSummary;
}

function base64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = base64Url(crypto.randomBytes(32));
  const challenge = base64Url(crypto.createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function parseWwwAuthenticate(header: string | null): Record<string, string> {
  if (!header) return {};
  const result: Record<string, string> = {};
  const regex = /([a-zA-Z0-9_-]+)=(?:"([^"]*)"|([^,\s]+))/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(header)) !== null) {
    const key = match[1]!.toLowerCase();
    const val = match[2] ?? match[3] ?? '';
    result[key] = val;
  }
  return result;
}

async function fetchJsonSafe<T>(
  fetchImpl: typeof fetch,
  url: string,
  timeoutMs = 8_000,
): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function discoverMcpOAuth(
  mcpUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<DiscoveredMcpOAuth> {
  let parsed: URL;
  try {
    parsed = new URL(mcpUrl);
  } catch {
    throw new McpOAuthError('DISCOVERY_FAILED', `Invalid MCP URL: ${mcpUrl}`);
  }

  let resourceMetadataUrl: string | undefined;
  let wwwScope: string | undefined;

  // Step 1: Probe MCP URL without auth to inspect WWW-Authenticate (RFC 9728)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6_000);
    try {
      const probeRes = await fetchImpl(parsed.toString(), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'ricstack-oauth-discovery', version: '0.1.0' },
          },
        }),
        signal: controller.signal,
      });
      if (probeRes.status === 401 || probeRes.status === 403) {
        const params = parseWwwAuthenticate(probeRes.headers.get('www-authenticate'));
        if (params.resource_metadata) resourceMetadataUrl = params.resource_metadata;
        if (params.scope) wwwScope = params.scope;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Proceed to standard well-known locations
  }

  // Step 2: Fetch RFC 9728 Protected Resource Metadata
  const prmCandidates: string[] = [];
  if (resourceMetadataUrl) prmCandidates.push(resourceMetadataUrl);
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath && cleanPath !== '/') {
    prmCandidates.push(`${parsed.origin}/.well-known/oauth-protected-resource${cleanPath}`);
  }
  prmCandidates.push(`${parsed.origin}/.well-known/oauth-protected-resource`);

  let prm: {
    resource?: string;
    authorization_servers?: string[];
    scopes_supported?: string[];
  } | null = null;

  for (const candidate of prmCandidates) {
    prm = await fetchJsonSafe(fetchImpl, candidate);
    if (prm && (prm.authorization_servers?.length || prm.resource)) {
      break;
    }
  }

  const authServerBase = (prm?.authorization_servers?.[0] ?? parsed.origin).replace(/\/+$/, '');
  const resourceUrl = prm?.resource ?? parsed.toString();

  // Step 3: Fetch RFC 8414 Authorization Server Metadata (with OIDC fallback)
  let authServerUrl: URL;
  try {
    authServerUrl = new URL(authServerBase);
  } catch {
    authServerUrl = new URL(parsed.origin);
  }

  const asPath = authServerUrl.pathname.replace(/\/+$/, '');
  const asCandidates = [
    ...(asPath
      ? [`${authServerUrl.origin}/.well-known/oauth-authorization-server${asPath}`]
      : []),
    `${authServerUrl.origin}/.well-known/oauth-authorization-server`,
    ...(asPath ? [`${authServerUrl.origin}/.well-known/openid-configuration${asPath}`] : []),
    `${authServerUrl.origin}/.well-known/openid-configuration`,
  ];

  let asMeta: {
    authorization_endpoint?: string;
    token_endpoint?: string;
    registration_endpoint?: string;
    scopes_supported?: string[];
  } | null = null;

  for (const candidate of asCandidates) {
    asMeta = await fetchJsonSafe(fetchImpl, candidate);
    if (asMeta?.authorization_endpoint && asMeta?.token_endpoint) {
      break;
    }
  }

  if (!asMeta?.authorization_endpoint || !asMeta?.token_endpoint) {
    throw new McpOAuthError(
      'DISCOVERY_FAILED',
      `Server at ${parsed.host} did not advertise OAuth 2.1 authorization metadata (RFC 9728 / RFC 8414). Use Access Token connect instead.`,
    );
  }

  const scopesSupported = Array.isArray(prm?.scopes_supported)
    ? prm.scopes_supported
    : Array.isArray(asMeta.scopes_supported)
      ? asMeta.scopes_supported
      : [];

  return {
    resourceUrl,
    authorizationServer: authServerBase,
    authorizationEndpoint: asMeta.authorization_endpoint,
    tokenEndpoint: asMeta.token_endpoint,
    ...(asMeta.registration_endpoint ? { registrationEndpoint: asMeta.registration_endpoint } : {}),
    scopesSupported,
    ...(wwwScope ? { defaultScope: wwwScope } : {}),
  };
}

export class McpOAuthManager {
  private readonly pending = new Map<string, PendingOAuthFlow>();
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

  async startFlow(input: StartMcpOAuthInput): Promise<StartMcpOAuthResult> {
    this.pruneExpired();
    const discovered = await discoverMcpOAuth(input.mcpUrl, this.fetchImpl);

    let clientId = input.clientId?.trim();
    let clientSecret = input.clientSecret?.trim();

    if (!clientId) {
      if (!discovered.registrationEndpoint) {
        throw new McpOAuthError(
          'CLIENT_ID_REQUIRED',
          `This MCP server requires a pre-registered OAuth Client ID (Dynamic Client Registration is not advertised). Provide a Client ID or connect with an Access Token.`,
        );
      }

      const dcrRes = await this.fetchImpl(discovered.registrationEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          client_name: 'RicStack Factory',
          redirect_uris: [input.redirectUri],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
        }),
      });

      if (!dcrRes.ok) {
        const bodyText = await dcrRes.text().catch(() => '');
        const host = new URL(input.mcpUrl).host;
        throw new McpOAuthError(
          'DCR_RESTRICTED',
          `${host} rejected automatic OAuth registration (HTTP ${dcrRes.status}). Enter a custom OAuth Client ID, switch to local Desktop MCP, or connect with an Access Token.${bodyText ? ` (${bodyText.slice(0, 120)})` : ''}`,
        );
      }

      const dcrJson = (await dcrRes.json()) as { client_id?: string; client_secret?: string };
      if (!dcrJson.client_id) {
        throw new McpOAuthError(
          'DCR_RESTRICTED',
          'Dynamic Client Registration response did not include a client_id.',
        );
      }
      clientId = dcrJson.client_id;
      if (dcrJson.client_secret) {
        clientSecret = dcrJson.client_secret;
      }
    }

    const { verifier, challenge } = createPkcePair();
    const state = base64Url(crypto.randomBytes(24));

    const requestedScopes =
      input.scopes && input.scopes.length > 0
        ? input.scopes
        : discovered.defaultScope
          ? discovered.defaultScope.split(/\s+/).filter(Boolean)
          : discovered.scopesSupported.slice(0, 8);

    const authUrl = new URL(discovered.authorizationEndpoint);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', input.redirectUri);
    authUrl.searchParams.set('code_challenge', challenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', state);
    if (requestedScopes.length > 0) {
      authUrl.searchParams.set('scope', requestedScopes.join(' '));
    }
    if (discovered.resourceUrl) {
      authUrl.searchParams.set('resource', discovered.resourceUrl);
    }

    this.pending.set(state, {
      state,
      connectionId: input.connectionId,
      mcpUrl: input.mcpUrl,
      resourceUrl: discovered.resourceUrl,
      redirectUri: input.redirectUri,
      codeVerifier: verifier,
      tokenEndpoint: discovered.tokenEndpoint,
      clientId,
      ...(clientSecret ? { clientSecret } : {}),
      scopes: requestedScopes,
      createdAt: Date.now(),
    });

    return {
      authorizationUrl: authUrl.toString(),
      state,
      resourceUrl: discovered.resourceUrl,
      scopes: requestedScopes,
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
  ): Promise<CompleteMcpOAuthResult> {
    this.pruneExpired();

    const state = params.state?.trim();
    if (!state) {
      throw new McpOAuthError('INVALID_STATE', 'Missing OAuth state parameter.');
    }

    const flow = this.pending.get(state);
    this.pending.delete(state);
    if (!flow) {
      throw new McpOAuthError(
        'INVALID_STATE',
        'OAuth state is invalid or expired. Please start sign-in again from RicStack.',
      );
    }

    if (params.error) {
      throw new McpOAuthError(
        'PROVIDER_ERROR',
        params.errorDescription || `Authorization denied: ${params.error}`,
      );
    }

    const code = params.code?.trim();
    if (!code) {
      throw new McpOAuthError('TOKEN_EXCHANGE_FAILED', 'Missing authorization code in callback.');
    }

    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: flow.redirectUri,
      client_id: flow.clientId,
      code_verifier: flow.codeVerifier,
    });
    if (flow.clientSecret) {
      form.set('client_secret', flow.clientSecret);
    }
    if (flow.resourceUrl) {
      form.set('resource', flow.resourceUrl);
    }

    const redactor = new SecretRedactor([flow.clientSecret ?? '']);
    const tokenRes = await this.fetchImpl(flow.tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: form.toString(),
    });

    if (!tokenRes.ok) {
      const errBody = await tokenRes.text().catch(() => '');
      throw new McpOAuthError(
        'TOKEN_EXCHANGE_FAILED',
        `OAuth token exchange failed (HTTP ${tokenRes.status}): ${redactor.redact(errBody.slice(0, 200))}`,
      );
    }

    const tokenData = (await tokenRes.json()) as {
      access_token?: string;
      refresh_token?: string;
      token_type?: string;
      expires_in?: number;
      scope?: string;
    };

    if (!tokenData.access_token) {
      throw new McpOAuthError(
        'TOKEN_EXCHANGE_FAILED',
        'OAuth token response did not include an access_token.',
      );
    }

    const expiresAt =
      typeof tokenData.expires_in === 'number' && Number.isFinite(tokenData.expires_in)
        ? new Date(Date.now() + tokenData.expires_in * 1000).toISOString()
        : undefined;

    const grantedScopes = tokenData.scope
      ? tokenData.scope.split(/\s+/).filter(Boolean)
      : flow.scopes;

    const hostLabel = (() => {
      try {
        return new URL(flow.mcpUrl).host;
      } catch {
        return flow.connectionId;
      }
    })();

    vault.set(flow.connectionId, {
      method: 'oauth',
      accessToken: tokenData.access_token,
      ...(tokenData.refresh_token ? { refreshToken: tokenData.refresh_token } : {}),
      tokenType: tokenData.token_type ?? 'Bearer',
      ...(expiresAt ? { expiresAt } : {}),
      ...(grantedScopes.length > 0 ? { scopes: grantedScopes } : {}),
      accountLabel: `OAuth (${hostLabel})`,
      tokenEndpoint: flow.tokenEndpoint,
      clientId: flow.clientId,
      ...(flow.clientSecret ? { clientSecret: flow.clientSecret } : {}),
      resourceUrl: flow.resourceUrl,
    });

    return {
      connectionId: flow.connectionId,
      summary: vault.getSummary(flow.connectionId),
    };
  }

  async ensureFreshToken(
    connectionId: string,
    vault: CredentialVault,
    fallbackEnvVar?: string,
  ): Promise<string | undefined> {
    const record = vault.get(connectionId);
    if (!record) {
      return fallbackEnvVar ? process.env[fallbackEnvVar]?.trim() || undefined : undefined;
    }

    if (
      record.method === 'oauth' &&
      record.expiresAt &&
      record.refreshToken &&
      record.tokenEndpoint &&
      record.clientId
    ) {
      const expiresMs = Date.parse(record.expiresAt);
      if (Number.isFinite(expiresMs) && expiresMs <= Date.now() + 60_000) {
        const form = new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: record.refreshToken,
          client_id: record.clientId,
        });
        if (record.clientSecret) {
          form.set('client_secret', record.clientSecret);
        }
        if (record.resourceUrl) {
          form.set('resource', record.resourceUrl);
        }

        try {
          const res = await this.fetchImpl(record.tokenEndpoint, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              Accept: 'application/json',
            },
            body: form.toString(),
          });

          if (res.ok) {
            const refreshed = (await res.json()) as {
              access_token?: string;
              refresh_token?: string;
              expires_in?: number;
              scope?: string;
            };
            if (refreshed.access_token) {
              const nextExpiresAt =
                typeof refreshed.expires_in === 'number' && Number.isFinite(refreshed.expires_in)
                  ? new Date(Date.now() + refreshed.expires_in * 1000).toISOString()
                  : undefined;
              vault.set(connectionId, {
                ...record,
                accessToken: refreshed.access_token,
                refreshToken: refreshed.refresh_token ?? record.refreshToken,
                ...(nextExpiresAt ? { expiresAt: nextExpiresAt } : {}),
                ...(refreshed.scope
                  ? { scopes: refreshed.scope.split(/\s+/).filter(Boolean) }
                  : {}),
              });
              return refreshed.access_token;
            }
          }
        } catch {
          // Fall back to existing token if refresh endpoint is temporarily unreachable
        }
      }
    }

    return record.accessToken;
  }
}
