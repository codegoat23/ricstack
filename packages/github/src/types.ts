import type { GitHubIssue, GitHubPullRequest, MergeMethod } from '@ricstack/core';

export interface CreateDraftPrInput {
  title: string;
  body: string;
  headBranch: string;
  baseBranch: string;
}

export interface LabelSpec {
  name: string;
  color: string;
  description: string;
}

export interface CreateRepositoryInput {
  name: string;
  description?: string;
  private?: boolean;
  org?: string;
}

export interface GitHubRepository {
  owner: string;
  name: string;
  fullName: string;
  cloneUrl: string;
  htmlUrl: string;
  defaultBranch: string;
  private: boolean;
}

export interface GitHubGateway {
  getOperatorLogin(): Promise<string>;
  repositoryExists(owner: string, repo: string): Promise<boolean>;
  createRepository(input: CreateRepositoryInput): Promise<GitHubRepository>;
  listLabeledIssues(label: string): Promise<GitHubIssue[]>;
  getIssue(issueNumber: number): Promise<GitHubIssue>;
  commentOnIssue(issueNumber: number, body: string, idempotencyKey?: string): Promise<void>;
  addLabels(issueNumber: number, labels: string[]): Promise<void>;
  removeLabel(issueNumber: number, label: string): Promise<void>;
  ensureLabels(labels: LabelSpec[]): Promise<void>;

  findOpenPullRequestByBranch(headBranch: string): Promise<GitHubPullRequest | null>;
  getPullRequest(prNumber: number): Promise<GitHubPullRequest>;
  createDraftPullRequest(input: CreateDraftPrInput): Promise<GitHubPullRequest>;
  markPullRequestReady(prNumber: number): Promise<void>;
  commentOnPullRequest(prNumber: number, body: string, idempotencyKey?: string): Promise<void>;
  mergePullRequest(prNumber: number, method: MergeMethod, expectedHeadSha?: string): Promise<void>;
  closePullRequest(prNumber: number): Promise<void>;
}

export function parseGitHubRemoteUrl(remoteUrl: string): { owner: string; repo: string } | null {
  const trimmed = remoteUrl.trim();
  const httpsMatch = /^https?:\/\/[^/]+\/([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(trimmed);
  if (httpsMatch) {
    return { owner: httpsMatch[1]!, repo: httpsMatch[2]! };
  }
  const sshMatch = /^git@[^:]+:([^/]+)\/([^/]+?)(?:\.git)?$/i.exec(trimmed);
  if (sshMatch) {
    return { owner: sshMatch[1]!, repo: sshMatch[2]! };
  }
  return null;
}
