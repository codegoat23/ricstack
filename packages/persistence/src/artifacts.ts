import fs from 'node:fs';
import path from 'node:path';
import { assertWithinDirectory, normalizePosixPath, SecretRedactor } from '@ricstack/core';

export class ArtifactStore {
  readonly jobsRoot: string;
  private readonly redactor: SecretRedactor;

  constructor(jobsRoot: string, redactor: SecretRedactor = new SecretRedactor()) {
    this.jobsRoot = path.resolve(jobsRoot);
    this.redactor = redactor;
  }

  getJobDir(jobId: string): string {
    return assertWithinDirectory(this.jobsRoot, jobId);
  }

  deleteJobArtifacts(jobId: string): boolean {
    const jobDir = this.getJobDir(jobId);
    if (!fs.existsSync(jobDir)) return false;
    fs.rmSync(jobDir, { recursive: true, force: true });
    return true;
  }

  writeText(jobId: string, relativePath: string, content: string): string {
    const jobDir = this.getJobDir(jobId);
    const fullPath = assertWithinDirectory(jobDir, relativePath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    const safeContent = this.redactor.redact(content);
    const tmpPath = `${fullPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, safeContent, 'utf8');
    fs.renameSync(tmpPath, fullPath);
    return fullPath;
  }

  writeJson(jobId: string, relativePath: string, data: unknown): string {
    return this.writeText(jobId, relativePath, `${JSON.stringify(data, null, 2)}\n`);
  }

  writeBinary(jobId: string, relativePath: string, data: Buffer): string {
    const jobDir = this.getJobDir(jobId);
    const fullPath = assertWithinDirectory(jobDir, relativePath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    const tmpPath = `${fullPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, data);
    fs.renameSync(tmpPath, fullPath);
    return fullPath;
  }

  readBinary(jobId: string, relativePath: string): Buffer | null {
    const jobDir = this.getJobDir(jobId);
    const fullPath = assertWithinDirectory(jobDir, relativePath);
    if (!fs.existsSync(fullPath)) return null;
    return fs.readFileSync(fullPath);
  }

  readText(jobId: string, relativePath: string): string | null {
    const jobDir = this.getJobDir(jobId);
    const fullPath = assertWithinDirectory(jobDir, relativePath);
    if (!fs.existsSync(fullPath)) return null;
    return fs.readFileSync(fullPath, 'utf8');
  }

  readJson<T>(jobId: string, relativePath: string): T | null {
    const raw = this.readText(jobId, relativePath);
    if (raw === null) return null;
    return JSON.parse(raw) as T;
  }

  exists(jobId: string, relativePath: string): boolean {
    const jobDir = this.getJobDir(jobId);
    const fullPath = assertWithinDirectory(jobDir, relativePath);
    return fs.existsSync(fullPath);
  }

  listArtifacts(jobId: string): string[] {
    const jobDir = this.getJobDir(jobId);
    if (!fs.existsSync(jobDir)) return [];
    const results: string[] = [];

    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (entry.isFile() && !entry.name.endsWith('.tmp')) {
          results.push(normalizePosixPath(path.relative(jobDir, full)));
        }
      }
    };

    walk(jobDir);
    return results.sort();
  }

  nextIndexedArtifact(jobId: string, prefix: string, extension = '.md'): { index: number; filename: string } {
    const existing = this.listArtifacts(jobId).filter((name) => {
      const m = new RegExp(`^${prefix}-(\\d+)${extension.replace('.', '\\.')}$`).exec(name);
      return Boolean(m);
    });
    const maxIdx = existing.reduce((max, name) => {
      const m = new RegExp(`^${prefix}-(\\d+)`).exec(name);
      const n = m ? Number(m[1]) : 0;
      return Math.max(max, n);
    }, 0);
    const index = maxIdx + 1;
    return { index, filename: `${prefix}-${index}${extension}` };
  }
}
