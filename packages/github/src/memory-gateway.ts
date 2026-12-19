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

export class InMemoryGitHubGateway implements GitHubGateway {
  readonly operatorLogin: string;
  readonly issues = new Map<number, GitHubIssue>();
  readonly pullRequests = new Map<number, GitHubPullRequest>();
  readonly prComments = new Map<number, GitHubIssueComment[]>();
  readonly repoLabels = new Map<string, LabelSpec>();
  readonly repositories = new Map<string, GitHubRepository>();
  private nextCommentId = 1;
  private nextPrNumber = 100;
  private readonly redactor: SecretRedactor;
  mergeShouldFailReason: string | null = null;

  constructor(operatorLogin = 'ricstack-operator', redactor = new SecretRedactor()) {
    this.operatorLogin = operatorLogin;
    this.redactor = redactor;
  }

  seedIssue(issue: Omit<GitHubIssue, 'comments' | 'createdAt' | 'url'> & Partial<GitHubIssue>): GitHubIssue {
    const full: GitHubIssue = {
      url: issue.url ?? `https://github.com/test/repo/issues/${issue.number}`,
      createdAt: issue.createdAt ?? new Date().toISOString(),
      comments: issue.comments ? [...issue.comments] : [],
      ...issue,
    };
    this.issues.set(full.number, full);
    return full;
  }

  addHumanComment(issueNumber: number, author: string, body: string, authorAssociation = 'OWNER'): void {
    const issue = this.issues.get(issueNumber);
    if (!issue) throw new Error(`Issue #${issueNumber} not found`);
    issue.comments.push({
      id: this.nextCommentId++,
      author,
      authorAssociation,
      body,
      createdAt: new Date().toISOString(),
    });
  }

  async getOperatorLogin(): Promise<string> {
    return this.operatorLogin;
  }

  async repositoryExists(owner: string, repo: string): Promise<boolean> {
    return this.repositories.has(`${owner}/${repo}`.toLowerCase());
  }

  async createRepository(input: CreateRepositoryInput): Promise<GitHubRepository> {
    const owner = input.org ?? this.operatorLogin;
    const fullName = `${owner}/${input.name}`;
    const key = fullName.toLowerCase();
    const existing = this.repositories.get(key);
    if (existing) return { ...existing };

    const created: GitHubRepository = {
      owner,
      name: input.name,
      fullName,
      cloneUrl: `https://github.com/${fullName}.git`,
      htmlUrl: `https://github.com/${fullName}`,
      defaultBranch: 'main',
      private: input.private ?? true,
    };
    this.repositories.set(key, created);
    return { ...created };
  }

  async listLabeledIssues(label: string): Promise<GitHubIssue[]> {
    return Array.from(this.issues.values())
      .filter((i) => i.state === 'open' && i.labels.includes(label))
      .sort((a, b) => a.number - b.number)
      .map((i) => ({ ...i, labels: [...i.labels], comments: [...i.comments] }));
  }

  async getIssue(issueNumber: number): Promise<GitHubIssue> {
    const issue = this.issues.get(issueNumber);
    if (!issue) throw new Error(`Issue #${issueNumber} not found`);
    return { ...issue, labels: [...issue.labels], comments: [...issue.comments] };
  }

  async commentOnIssue(issueNumber: number, body: string, idempotencyKey?: string): Promise<void> {
    const issue = this.issues.get(issueNumber);
    if (!issue) throw new Error(`Issue #${issueNumber} not found`);
    if (idempotencyKey && issue.comments.some((c) => c.body.includes(`<!-- ricstack:id=${idempotencyKey} -->`))) {
      return;
    }
    const keyTag = idempotencyKey ? `\n<!-- ricstack:id=${idempotencyKey} -->` : '';
    issue.comments.push({
      id: this.nextCommentId++,
      author: this.operatorLogin,
      authorAssociation: 'MEMBER',
      body: `${RICSTACK_COMMENT_MARKER}${keyTag}\n${this.redactor.redact(body)}`,
      createdAt: new Date().toISOString(),
    });
  }

  async addLabels(issueNumber: number, labels: string[]): Promise<void> {
    const issue = this.issues.get(issueNumber);
    if (!issue) throw new Error(`Issue #${issueNumber} not found`);
    for (const label of labels) {
      if (!issue.labels.includes(label)) {
        issue.labels.push(label);
      }
    }
  }

  async removeLabel(issueNumber: number, label: string): Promise<void> {
    const issue = this.issues.get(issueNumber);
    if (!issue) throw new Error(`Issue #${issueNumber} not found`);
    issue.labels = issue.labels.filter((l) => l !== label);
  }

  async ensureLabels(labels: LabelSpec[]): Promise<void> {
    for (const spec of labels) {
      this.repoLabels.set(spec.name, spec);
    }
  }

  async findOpenPullRequestByBranch(headBranch: string): Promise<GitHubPullRequest | null> {
    for (const pr of this.pullRequests.values()) {
      if (pr.state === 'open' && pr.headBranch === headBranch) {
        return { ...pr };
      }
    }
    return null;
  }

  async getPullRequest(prNumber: number): Promise<GitHubPullRequest> {
    const pr = this.pullRequests.get(prNumber);
    if (!pr) throw new Error(`PR #${prNumber} not found`);
    return { ...pr };
  }

  async createDraftPullRequest(input: CreateDraftPrInput): Promise<GitHubPullRequest> {
    const existing = await this.findOpenPullRequestByBranch(input.headBranch);
    if (existing) return existing;

    const num = this.nextPrNumber++;
    const pr: GitHubPullRequest = {
      number: num,
      title: this.redactor.redact(input.title),
      url: `https://github.com/test/repo/pull/${num}`,
      headBranch: input.headBranch,
      baseBranch: input.baseBranch,
      state: 'open',
      isDraft: true,
      mergeable: true,
    };
    this.pullRequests.set(num, pr);
    this.prComments.set(num, []);
    return { ...pr };
  }

  async markPullRequestReady(prNumber: number): Promise<void> {
    const pr = this.pullRequests.get(prNumber);
    if (!pr) throw new Error(`PR #${prNumber} not found`);
    pr.isDraft = false;
  }

  async commentOnPullRequest(prNumber: number, body: string, idempotencyKey?: string): Promise<void> {
    const list = this.prComments.get(prNumber);
    if (!list) throw new Error(`PR #${prNumber} not found`);
    if (idempotencyKey && list.some((c) => c.body.includes(`<!-- ricstack:id=${idempotencyKey} -->`))) {
      return;
    }
    const keyTag = idempotencyKey ? `\n<!-- ricstack:id=${idempotencyKey} -->` : '';
    list.push({
      id: this.nextCommentId++,
      author: this.operatorLogin,
      authorAssociation: 'MEMBER',
      body: `${RICSTACK_COMMENT_MARKER}${keyTag}\n${this.redactor.redact(body)}`,
      createdAt: new Date().toISOString(),
    });
  }

  async mergePullRequest(
    prNumber: number,
    _method: MergeMethod,
    _expectedHeadSha?: string,
  ): Promise<void> {
    if (this.mergeShouldFailReason) {
      throw new Error(this.mergeShouldFailReason);
    }
    const pr = this.pullRequests.get(prNumber);
    if (!pr) throw new Error(`PR #${prNumber} not found`);
    if (pr.isDraft) throw new Error('Cannot merge a draft pull request');
    pr.state = 'merged';
  }

  async closePullRequest(prNumber: number): Promise<void> {
    const pr = this.pullRequests.get(prNumber);
    if (!pr) throw new Error(`PR #${prNumber} not found`);
    if (pr.state === 'open') {
      pr.state = 'closed';
    }
  }
}
