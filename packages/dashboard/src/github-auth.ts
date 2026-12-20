import crypto from 'node:crypto';
import { SecretRedactor, type ConnectionSummary, type CredentialVault } from '@ricstack/core';

export interface VerifiedGitHubAccount {
  login: string;
  name?: string;
  avatarUrl?: string;
  scopes: string[];
}

export interface GitHubPortfolioRepo {
  id: number;
  name: string;
  owner: string;
  fullName: string;
  private: boolean;
  description: string | null;
  htmlUrl: string;
  cloneUrl: string;
  defaultBranch: string;
  language: string | null;
  updatedAt: string;
  stargazersCount: number;
}

export interface VerifiedFigmaAccount {
  handle: string;
  email?: string;
  imgUrl?: string;
}

export interface VerifiedOpenAiAccount {
  modelCount: number;
}

export async function verifyGitHubToken(
  token: string,
  apiBaseUrl = 'https://api.github.com',
  fetchImpl: typeof fetch = fetch,
): Promise<VerifiedGitHubAccount> {
  const redactor = new SecretRedactor([token]);
  const res = await fetchImpl(`${apiBaseUrl.replace(/\/+$/, '')}/user`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'ricstack-factory',
    },
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(
      `GitHub token verification failed (HTTP ${res.status}): ${redactor.redact(body.slice(0, 160))}`,
    );
  }

  const data = (await res.json()) as {
    login?: string;
    name?: string;
    avatar_url?: string;
  };
  if (!data.login) {
    throw new Error('GitHub /user response did not include a login handle.');
  }

  const scopeHeader = res.headers.get('x-oauth-scopes') ?? '';
  const scopes = scopeHeader
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  return {
    login: data.login,
    ...(data.name ? { name: data.name } : {}),
    ...(data.avatar_url ? { avatarUrl: data.avatar_url } : {}),
    scopes,
  };
}

export async function listGitHubPortfolioRepos(
  token: string,
  options: {
    apiBaseUrl?: string;
    query?: string;
    perPage?: number;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<GitHubPortfolioRepo[]> {
  const apiBaseUrl = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const perPage = Math.max(1, Math.min(100, options.perPage ?? 50));
  const redactor = new SecretRedactor([token]);

  const url = `${apiBaseUrl}/user/repos?sort=updated&direction=desc&per_page=${perPage}&affiliation=owner,collaborator,organization_member`;
  const res = await fetchImpl(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'ricstack-factory',
    },
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(
      `Failed to load GitHub repositories (HTTP ${res.status}): ${redactor.redact(body.slice(0, 180))}`,
    );
  }

  const raw = (await res.json()) as Array<{
    id?: number;
    name?: string;
    full_name?: string;
    owner?: { login?: string };
    private?: boolean;
    description?: string | null;
    html_url?: string;
    clone_url?: string;
    default_branch?: string;
    language?: string | null;
    updated_at?: string;
    stargazers_count?: number;
    archived?: boolean;
  }>;

  const repos: GitHubPortfolioRepo[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item.name || !item.owner?.login || !item.clone_url) continue;
    if (item.archived) continue;
    repos.push({
      id: item.id ?? 0,
      name: item.name,
      owner: item.owner.login,
      fullName: item.full_name ?? `${item.owner.login}/${item.name}`,
      private: Boolean(item.private),
      description: item.description ?? null,
      htmlUrl: item.html_url ?? `https://github.com/${item.owner.login}/${item.name}`,
      cloneUrl: item.clone_url,
      defaultBranch: item.default_branch ?? 'main',
      language: item.language ?? null,
      updatedAt: item.updated_at ?? new Date().toISOString(),
      stargazersCount: item.stargazers_count ?? 0,
    });
  }

  const q = options.query?.trim().toLowerCase();
  if (!q) return repos;
  return repos.filter(
    (r) =>
      r.fullName.toLowerCase().includes(q) ||
      (r.description ?? '').toLowerCase().includes(q) ||
      (r.language ?? '').toLowerCase().includes(q),
  );
}

export async function verifyFigmaToken(
  token: string,
  fetchImpl: typeof fetch = fetch,
): Promise<VerifiedFigmaAccount> {
  const redactor = new SecretRedactor([token]);
  const attempt = async (headers: Record<string, string>) =>
    fetchImpl('https://api.figma.com/v1/me', {
      method: 'GET',
      headers,
    });

  let res = await attempt({ 'X-Figma-Token': token });
  if (res.status === 401 || res.status === 403) {
    res = await attempt({ Authorization: `Bearer ${token}` });
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(
      `Figma token verification failed (HTTP ${res.status}): ${redactor.redact(body.slice(0, 160))}`,
    );
  }

  const data = (await res.json()) as {
    handle?: string;
    email?: string;
    img_url?: string;
  };
  return {
    handle: data.handle || data.email || 'Figma User',
    ...(data.email ? { email: data.email } : {}),
    ...(data.img_url ? { imgUrl: data.img_url } : {}),
  };
}

export async function verifyOpenAiKey(
  apiKey: string,
  baseUrl = 'https://api.openai.com/v1',
  fetchImpl: typeof fetch = fetch,
): Promise<VerifiedOpenAiAccount> {
  const redactor = new SecretRedactor([apiKey]);
  const res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/models`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
    },
  });

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(
      `OpenAI API key verification failed (HTTP ${res.status}): ${redactor.redact(body.slice(0, 160))}`,
    );
  }

  const data = (await res.json().catch(() => ({}))) as { data?: unknown[] };
  return {
    modelCount: Array.isArray(data.data) ? data.data.length : 0,
  };
}

export async function verifyAnthropicKey(
  apiKey: string,
  baseUrl = 'https://api.anthropic.com',
  fetchImpl: typeof fetch = fetch,
): Promise<{ modelCount: number }> {
  const redactor = new SecretRedactor([apiKey]);
  const res = await fetchImpl(`${baseUrl.replace(/\/+$/, '')}/v1/models`, {
    method: 'GET',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(
      `Anthropic API key verification failed (HTTP ${res.status}): ${redactor.redact(body.slice(0, 160))}`,
    );
  }
  const data = (await res.json().catch(() => ({}))) as { data?: unknown[] };
  return { modelCount: Array.isArray(data.data) ? data.data.length : 0 };
}

export async function verifyGeminiKey(
  apiKey: string,
  baseUrl = 'https://generativelanguage.googleapis.com/v1beta',
  fetchImpl: typeof fetch = fetch,
): Promise<{ modelCount: number }> {
  const redactor = new SecretRedactor([apiKey]);
  const res = await fetchImpl(
    `${baseUrl.replace(/\/+$/, '')}/models?key=${encodeURIComponent(apiKey)}`,
    { method: 'GET' },
  );
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(
      `Gemini API key verification failed (HTTP ${res.status}): ${redactor.redact(body.slice(0, 160))}`,
    );
  }
  const data = (await res.json().catch(() => ({}))) as { models?: unknown[] };
  return { modelCount: Array.isArray(data.models) ? data.models.length : 0 };
}

interface PendingDeviceFlow {
  flowId: string;
  clientId: string;
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  interval: number;
  expiresAt: number;
}

export interface StartGitHubDeviceFlowResult {
  flowId: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type PollGitHubDeviceFlowResult =
  | { status: 'pending'; interval: number }
  | { status: 'connected'; summary: ConnectionSummary }
  | { status: 'expired' | 'denied'; error: string };

export class GitHubDeviceFlowManager {
  private readonly flows = new Map<string, PendingDeviceFlow>();
  private readonly fetchImpl: typeof fetch;

  constructor(options: { fetchImpl?: typeof fetch } = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [id, flow] of this.flows.entries()) {
      if (now > flow.expiresAt) {
        this.flows.delete(id);
      }
    }
  }

  async start(
    clientId: string,
    scope = 'repo read:user',
  ): Promise<StartGitHubDeviceFlowResult> {
    this.pruneExpired();
    const trimmedClientId = clientId.trim();
    if (!trimmedClientId) {
      throw new Error('GitHub OAuth App Client ID is required to start Device Flow.');
    }

    const res = await this.fetchImpl('https://github.com/login/device/code', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: trimmedClientId,
        scope,
      }).toString(),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`GitHub device flow start failed (HTTP ${res.status}): ${text.slice(0, 160)}`);
    }

    const data = (await res.json()) as {
      device_code?: string;
      user_code?: string;
      verification_uri?: string;
      expires_in?: number;
      interval?: number;
      error?: string;
      error_description?: string;
    };

    if (data.error || !data.device_code || !data.user_code || !data.verification_uri) {
      throw new Error(
        data.error_description ||
          data.error ||
          'GitHub did not return a device code. Ensure Device Flow is enabled on your GitHub OAuth App.',
      );
    }

    const expiresIn = data.expires_in ?? 900;
    const interval = data.interval ?? 5;
    const flowId = crypto.randomBytes(16).toString('hex');

    this.flows.set(flowId, {
      flowId,
      clientId: trimmedClientId,
      deviceCode: data.device_code,
      userCode: data.user_code,
      verificationUri: data.verification_uri,
      interval,
      expiresAt: Date.now() + expiresIn * 1000,
    });

    return {
      flowId,
      userCode: data.user_code,
      verificationUri: data.verification_uri,
      expiresIn,
      interval,
    };
  }

  async poll(
    flowId: string,
    vault: CredentialVault,
    apiBaseUrl = 'https://api.github.com',
  ): Promise<PollGitHubDeviceFlowResult> {
    this.pruneExpired();
    const flow = this.flows.get(flowId);
    if (!flow) {
      return { status: 'expired', error: 'GitHub sign-in session expired. Start again.' };
    }

    const res = await this.fetchImpl('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: flow.clientId,
        device_code: flow.deviceCode,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }).toString(),
    });

    if (!res.ok) {
      return { status: 'pending', interval: flow.interval };
    }

    const data = (await res.json()) as {
      access_token?: string;
      token_type?: string;
      scope?: string;
      error?: string;
      error_description?: string;
      interval?: number;
    };

    if (data.error === 'authorization_pending') {
      return { status: 'pending', interval: flow.interval };
    }
    if (data.error === 'slow_down') {
      flow.interval = data.interval ?? flow.interval + 5;
      return { status: 'pending', interval: flow.interval };
    }
    if (data.error === 'expired_token') {
      this.flows.delete(flowId);
      return { status: 'expired', error: 'Device code expired. Please try again.' };
    }
    if (data.error === 'access_denied') {
      this.flows.delete(flowId);
      return { status: 'denied', error: 'Authorization was cancelled on GitHub.' };
    }
    if (data.error || !data.access_token) {
      this.flows.delete(flowId);
      return {
        status: 'denied',
        error: data.error_description || data.error || 'GitHub authorization failed.',
      };
    }

    this.flows.delete(flowId);
    const account = await verifyGitHubToken(data.access_token, apiBaseUrl, this.fetchImpl);
    const scopes = data.scope
      ? data.scope.split(/[,\s]+/).filter(Boolean)
      : account.scopes;

    vault.set('github', {
      method: 'device_flow',
      accessToken: data.access_token,
      tokenType: data.token_type ?? 'Bearer',
      accountLabel: `@${account.login}`,
      ...(account.avatarUrl ? { avatarUrl: account.avatarUrl } : {}),
      ...(scopes.length > 0 ? { scopes } : {}),
      clientId: flow.clientId,
    });

    return {
      status: 'connected',
      summary: vault.getSummary('github', 'GITHUB_TOKEN'),
    };
  }
}
