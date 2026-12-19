import {
  RICSTACK_COMMENT_MARKER,
  SecretRedactor,
  type GitHubIssue,
  type GitHubIssueComment,
  type GitHubPullRequest,
  type MergeMethod,
} from '@ricstack/core';
import type {
  CreateDraftPrInput,
  CreateRepositoryInput,
  GitHubGateway,
  GitHubRepository,
  LabelSpec,
} from './types.js';

export interface RestGitHubGatewayOptions {
  owner: string;
  repo: string;
  token: string;
  apiBaseUrl?: string;
  redactor?: SecretRedactor;
  fetchImpl?: typeof fetch;
}

function buildMarkedBody(body: string, redactor: SecretRedactor, idempotencyKey?: string): string {
  const keyTag = idempotencyKey ? `\n<!-- ricstack:id=${idempotencyKey} -->` : '';
  return `${RICSTACK_COMMENT_MARKER}${keyTag}\n${redactor.redact(body)}`;
}

export class RestGitHubGateway implements GitHubGateway {
  private readonly owner: string;
  private readonly repo: string;
  private readonly token: string;
  private readonly apiBaseUrl: string;
  private readonly redactor: SecretRedactor;
  private readonly fetchImpl: typeof fetch;
  private cachedOperator: string | null = null;

  constructor(options: RestGitHubGatewayOptions) {
    if (!options.token) {
      throw new Error('RestGitHubGateway requires a GitHub token (set GITHUB_TOKEN)');
    }
    this.owner = options.owner;
    this.repo = options.repo;
    this.token = options.token;
    this.apiBaseUrl = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/$/, '');
    this.redactor = options.redactor ?? new SecretRedactor([options.token]);
    this.redactor.register(options.token);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request<T>(method: string, endpoint: string, body?: unknown): Promise<T> {
    const url = endpoint.startsWith('http') ? endpoint : `${this.apiBaseUrl}${endpoint}`;
    const res = await this.fetchImpl(url, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'RicStack-Factory/0.1',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    if (res.status === 204) {
      return undefined as T;
    }

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(
        `GitHub API ${method} ${endpoint} failed (${res.status}): ${this.redactor.redact(text.slice(0, 400))}`,
      );
    }

    return (await res.json()) as T;
  }

  private async graphql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const graphqlUrl = this.apiBaseUrl.endsWith('/api/v3')
      ? `${this.apiBaseUrl.slice(0, -'/api/v3'.length)}/api/graphql`
      : `${this.apiBaseUrl}/graphql`;
    const res = await this.request<{ data?: T; errors?: Array<{ message: string }> }>(
      'POST',
      graphqlUrl,
      { query, variables },
    );
    if (res.errors && res.errors.length > 0) {
      throw new Error(`GitHub GraphQL error: ${res.errors.map((e) => e.message).join('; ')}`);
    }
    return res.data as T;
  }

  async getOperatorLogin(): Promise<string> {
    if (!this.cachedOperator) {
      const user = await this.request<{ login: string }>('GET', '/user');
      this.cachedOperator = user.login;
    }
    return this.cachedOperator;
  }

  async repositoryExists(owner: string, repo: string): Promise<boolean> {
    try {
      await this.request('GET', `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
      return true;
    } catch (err) {
      if ((err as Error).message.includes('(404)')) return false;
      throw err;
    }
  }

  async createRepository(input: CreateRepositoryInput): Promise<GitHubRepository> {
    const endpoint = input.org
      ? `/orgs/${encodeURIComponent(input.org)}/repos`
      : '/user/repos';
    const raw = await this.request<Record<string, any>>('POST', endpoint, {
      name: input.name,
      description: input.description ?? '',
      private: input.private ?? true,
      auto_init: false,
    });
    return {
      owner: String(raw.owner?.login ?? input.org ?? this.owner),
      name: String(raw.name ?? input.name),
      fullName: String(raw.full_name ?? `${this.owner}/${input.name}`),
      cloneUrl: String(raw.clone_url ?? ''),
      htmlUrl: String(raw.html_url ?? ''),
      defaultBranch: String(raw.default_branch ?? 'main'),
      private: Boolean(raw.private),
    };
  }

  private async fetchIssueComments(issueNumber: number): Promise<GitHubIssueComment[]> {
    const raw = await this.request<Array<Record<string, any>>>(
      'GET',
      `/repos/${this.owner}/${this.repo}/issues/${issueNumber}/comments?per_page=100`,
    );
    return raw.map((c) => ({
      id: Number(c.id),
      author: String(c.user?.login ?? 'unknown'),
      authorAssociation: String(c.author_association ?? 'NONE'),
      body: String(c.body ?? ''),
      createdAt: String(c.created_at ?? ''),
    }));
  }

  private mapIssue(raw: Record<string, any>, comments: GitHubIssueComment[]): GitHubIssue {
    return {
      number: Number(raw.number),
      title: String(raw.title ?? ''),
      body: String(raw.body ?? ''),
      author: String(raw.user?.login ?? 'unknown'),
      authorAssociation: String(raw.author_association ?? 'NONE'),
      state: raw.state === 'closed' ? 'closed' : 'open',
      labels: (raw.labels ?? []).map((l: any) => (typeof l === 'string' ? l : String(l.name))),
      url: String(raw.html_url ?? ''),
      createdAt: String(raw.created_at ?? ''),
      comments,
    };
  }

  async listLabeledIssues(label: string): Promise<GitHubIssue[]> {
    const raw = await this.request<Array<Record<string, any>>>(
      'GET',
      `/repos/${this.owner}/${this.repo}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=100`,
    );
    // GitHub's issues endpoint returns PRs too; filter them out.
    const issuesOnly = raw.filter((item) => !item.pull_request);
    return issuesOnly.map((item) => this.mapIssue(item, []));
  }

  async getIssue(issueNumber: number): Promise<GitHubIssue> {
    const [raw, comments] = await Promise.all([
      this.request<Record<string, any>>(
        'GET',
        `/repos/${this.owner}/${this.repo}/issues/${issueNumber}`,
      ),
      this.fetchIssueComments(issueNumber),
    ]);
    return this.mapIssue(raw, comments);
  }

  async commentOnIssue(issueNumber: number, body: string, idempotencyKey?: string): Promise<void> {
    if (idempotencyKey) {
      const existing = await this.fetchIssueComments(issueNumber);
      const tag = `<!-- ricstack:id=${idempotencyKey} -->`;
      if (existing.some((c) => c.body.includes(tag))) {
        return;
      }
    }
    await this.request('POST', `/repos/${this.owner}/${this.repo}/issues/${issueNumber}/comments`, {
      body: buildMarkedBody(body, this.redactor, idempotencyKey),
    });
  }

  async addLabels(issueNumber: number, labels: string[]): Promise<void> {
    if (labels.length === 0) return;
    await this.request('POST', `/repos/${this.owner}/${this.repo}/issues/${issueNumber}/labels`, {
      labels,
    });
  }

  async removeLabel(issueNumber: number, label: string): Promise<void> {
    try {
      await this.request(
        'DELETE',
        `/repos/${this.owner}/${this.repo}/issues/${issueNumber}/labels/${encodeURIComponent(label)}`,
      );
    } catch (err) {
      // Ignore 404 if label is already absent
      if (!(err as Error).message.includes('(404)')) {
        throw err;
      }
    }
  }

  async ensureLabels(labels: LabelSpec[]): Promise<void> {
    const existing = await this.request<Array<{ name: string }>>(
      'GET',
      `/repos/${this.owner}/${this.repo}/labels?per_page=100`,
    );
    const existingNames = new Set(existing.map((l) => l.name));
    for (const spec of labels) {
      if (existingNames.has(spec.name)) continue;
      await this.request('POST', `/repos/${this.owner}/${this.repo}/labels`, {
        name: spec.name,
        color: spec.color.replace(/^#/, ''),
        description: spec.description,
      });
    }
  }

  private mapPr(raw: Record<string, any>): GitHubPullRequest {
    const state: GitHubPullRequest['state'] = raw.merged_at
      ? 'merged'
      : raw.state === 'closed'
        ? 'closed'
        : 'open';
    return {
      number: Number(raw.number),
      title: String(raw.title ?? ''),
      url: String(raw.html_url ?? ''),
      headBranch: String(raw.head?.ref ?? ''),
      baseBranch: String(raw.base?.ref ?? ''),
      state,
      isDraft: Boolean(raw.draft),
      mergeable: raw.mergeable ?? null,
    };
  }

  async findOpenPullRequestByBranch(headBranch: string): Promise<GitHubPullRequest | null> {
    const raw = await this.request<Array<Record<string, any>>>(
      'GET',
      `/repos/${this.owner}/${this.repo}/pulls?state=open&head=${encodeURIComponent(`${this.owner}:${headBranch}`)}`,
    );
    return raw[0] ? this.mapPr(raw[0]) : null;
  }

  async getPullRequest(prNumber: number): Promise<GitHubPullRequest> {
    const raw = await this.request<Record<string, any>>(
      'GET',
      `/repos/${this.owner}/${this.repo}/pulls/${prNumber}`,
    );
    return this.mapPr(raw);
  }

  async createDraftPullRequest(input: CreateDraftPrInput): Promise<GitHubPullRequest> {
    const existing = await this.findOpenPullRequestByBranch(input.headBranch);
    if (existing) return existing;

    const raw = await this.request<Record<string, any>>(
      'POST',
      `/repos/${this.owner}/${this.repo}/pulls`,
      {
        title: this.redactor.redact(input.title),
        body: this.redactor.redact(input.body),
        head: input.headBranch,
        base: input.baseBranch,
        draft: true,
      },
    );
    return this.mapPr(raw);
  }

  async markPullRequestReady(prNumber: number): Promise<void> {
    const raw = await this.request<Record<string, any>>(
      'GET',
      `/repos/${this.owner}/${this.repo}/pulls/${prNumber}`,
    );
    if (!raw.draft) return;
    await this.graphql(
      `mutation($pullRequestId: ID!) {
        markPullRequestReadyForReview(input: { pullRequestId: $pullRequestId }) {
          pullRequest { isDraft }
        }
      }`,
      { pullRequestId: raw.node_id },
    );
  }

  async commentOnPullRequest(prNumber: number, body: string, idempotencyKey?: string): Promise<void> {
    // GitHub PR conversation comments use the issues comments endpoint.
    await this.commentOnIssue(prNumber, body, idempotencyKey);
  }

  async mergePullRequest(
    prNumber: number,
    method: MergeMethod,
    expectedHeadSha?: string,
  ): Promise<void> {
    await this.request('PUT', `/repos/${this.owner}/${this.repo}/pulls/${prNumber}/merge`, {
      merge_method: method,
      ...(expectedHeadSha ? { sha: expectedHeadSha } : {}),
    });
  }

  async closePullRequest(prNumber: number): Promise<void> {
    await this.request('PATCH', `/repos/${this.owner}/${this.repo}/pulls/${prNumber}`, {
      state: 'closed',
    });
  }
}
