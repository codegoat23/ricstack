import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_CONFIG_PATH } from './config.js';
import { getDefaultVaultDir } from './credentials.js';

export interface WorkspaceEntry {
  repoRoot: string;
  name: string;
  githubOwner?: string;
  githubRepo?: string;
  lastOpenedAt: string;
}

interface WorkspaceRegistryPayload {
  version: 1;
  lastRepoRoot: string | null;
  recent: WorkspaceEntry[];
}

export interface ResolvedWorkspaceTarget {
  repoRoot: string;
  requestedPath: string;
  recalled: boolean;
  fallbackHub: boolean;
}

function normalizePathKey(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function sanitizeSegment(val: string): string {
  return val.replace(/[^a-zA-Z0-9._-]/g, '-');
}

export function isRicStackRepo(dir: string): boolean {
  try {
    return fs.existsSync(path.resolve(dir, DEFAULT_CONFIG_PATH));
  } catch {
    return false;
  }
}

export class WorkspaceRegistry {
  readonly registryPath: string;

  constructor(options: { registryPath?: string } = {}) {
    this.registryPath = path.resolve(
      options.registryPath ?? path.join(getDefaultVaultDir(), 'workspaces.json'),
    );
  }

  private read(): WorkspaceRegistryPayload {
    if (!fs.existsSync(this.registryPath)) {
      return { version: 1, lastRepoRoot: null, recent: [] };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.registryPath, 'utf8')) as Partial<WorkspaceRegistryPayload>;
      return {
        version: 1,
        lastRepoRoot: typeof parsed.lastRepoRoot === 'string' ? parsed.lastRepoRoot : null,
        recent: Array.isArray(parsed.recent) ? parsed.recent : [],
      };
    } catch {
      return { version: 1, lastRepoRoot: null, recent: [] };
    }
  }

  private write(payload: WorkspaceRegistryPayload): void {
    const dir = path.dirname(this.registryPath);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${this.registryPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, this.registryPath);
  }

  listRecent(): WorkspaceEntry[] {
    const payload = this.read();
    return payload.recent.filter((entry) => isRicStackRepo(entry.repoRoot));
  }

  getLastRepoRoot(): string | null {
    const payload = this.read();
    if (payload.lastRepoRoot && isRicStackRepo(payload.lastRepoRoot)) {
      return payload.lastRepoRoot;
    }
    const valid = this.listRecent();
    return valid[0]?.repoRoot ?? null;
  }

  recordOpened(
    repoRoot: string,
    meta: { name?: string; githubOwner?: string; githubRepo?: string } = {},
  ): WorkspaceEntry {
    const resolved = path.resolve(repoRoot);
    const key = normalizePathKey(resolved);
    const payload = this.read();
    const existing = payload.recent.find((r) => normalizePathKey(r.repoRoot) === key);

    const entry: WorkspaceEntry = {
      repoRoot: resolved,
      name: meta.name?.trim() || existing?.name || path.basename(resolved),
      ...(meta.githubOwner ?? existing?.githubOwner
        ? { githubOwner: meta.githubOwner ?? existing?.githubOwner }
        : {}),
      ...(meta.githubRepo ?? existing?.githubRepo
        ? { githubRepo: meta.githubRepo ?? existing?.githubRepo }
        : {}),
      lastOpenedAt: new Date().toISOString(),
    };

    const nextRecent = [
      entry,
      ...payload.recent.filter((r) => normalizePathKey(r.repoRoot) !== key),
    ].slice(0, 20);

    this.write({
      version: 1,
      lastRepoRoot: resolved,
      recent: nextRecent,
    });

    return entry;
  }

  findByGitHubRepo(fullName: string): WorkspaceEntry | null {
    const target = fullName.trim().toLowerCase();
    for (const entry of this.listRecent()) {
      if (entry.githubOwner && entry.githubRepo) {
        if (`${entry.githubOwner}/${entry.githubRepo}`.toLowerCase() === target) {
          return entry;
        }
      }
    }
    return null;
  }

  getPortfolioCloneDir(owner: string, repo: string): string {
    return path.join(
      path.dirname(this.registryPath),
      'portfolio',
      sanitizeSegment(owner),
      sanitizeSegment(repo),
    );
  }

  getFallbackHubDir(): string {
    return path.join(path.dirname(this.registryPath), 'hub');
  }

  /**
   * Resolves which repository RicStack should open:
   * 1. If `requestedPath` is already a RicStack repo, use it.
   * 2. Otherwise, recall the most recently opened valid RicStack repo!
   * 3. If no past repo exists yet, return the global Portfolio Hub workspace path.
   */
  resolveTargetRepo(requestedPath: string): ResolvedWorkspaceTarget {
    const resolvedRequested = path.resolve(requestedPath);
    if (isRicStackRepo(resolvedRequested)) {
      return {
        repoRoot: resolvedRequested,
        requestedPath: resolvedRequested,
        recalled: false,
        fallbackHub: false,
      };
    }

    const recalledRoot = this.getLastRepoRoot();
    if (recalledRoot) {
      return {
        repoRoot: recalledRoot,
        requestedPath: resolvedRequested,
        recalled: true,
        fallbackHub: false,
      };
    }

    return {
      repoRoot: this.getFallbackHubDir(),
      requestedPath: resolvedRequested,
      recalled: false,
      fallbackHub: true,
    };
  }
}
