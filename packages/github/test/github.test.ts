import { describe, expect, it } from 'vitest';
import { InMemoryGitHubGateway, parseGitHubRemoteUrl } from '../src/index.js';

describe('@ricstack/github', () => {
  it('parses HTTPS and SSH GitHub remote URLs', () => {
    expect(parseGitHubRemoteUrl('https://github.com/acme/ricstack.git')).toEqual({
      owner: 'acme',
      repo: 'ricstack',
    });
    expect(parseGitHubRemoteUrl('git@github.com:acme/ricstack.git')).toEqual({
      owner: 'acme',
      repo: 'ricstack',
    });
  });

  it('supports idempotent comments, draft PR creation, ready transition, and merge', async () => {
    const gh = new InMemoryGitHubGateway();
    gh.seedIssue({
      number: 7,
      title: 'Add health check',
      body: 'Add /healthz endpoint',
      author: 'alice',
      authorAssociation: 'OWNER',
      state: 'open',
      labels: ['factory'],
    });

    await gh.commentOnIssue(7, 'Accepted', 'intake-7-1');
    await gh.commentOnIssue(7, 'Accepted duplicate', 'intake-7-1');
    const issue = await gh.getIssue(7);
    expect(issue.comments.length).toBe(1);

    const pr = await gh.createDraftPullRequest({
      title: 'Add health check',
      body: 'Closes #7',
      headBranch: 'ricstack/001-add-health-check',
      baseBranch: 'main',
    });
    expect(pr.isDraft).toBe(true);
    await expect(gh.mergePullRequest(pr.number, 'squash')).rejects.toThrow(/draft/);

    await gh.markPullRequestReady(pr.number);
    await gh.mergePullRequest(pr.number, 'squash');
    expect((await gh.getPullRequest(pr.number)).state).toBe('merged');

    // Greenfield repo creation
    expect(await gh.repositoryExists('ricstack-operator', 'new-app')).toBe(false);
    const repo = await gh.createRepository({ name: 'new-app', description: 'Generated app', private: true });
    expect(repo.fullName).toBe('ricstack-operator/new-app');
    expect(await gh.repositoryExists('ricstack-operator', 'new-app')).toBe(true);
  });
});
