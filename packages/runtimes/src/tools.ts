import { exec } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  assertWithinDirectory,
  matchesGlob,
  normalizePosixPath,
  sanitizeEnv,
  SecretRedactor,
  type CapabilityProfile,
} from '@ricstack/core';
import type { ToolDefinition } from '@ricstack/providers';

const FORBIDDEN_COMMAND_PATTERNS: Array<{ reason: string; regex: RegExp }> = [
  { reason: 'Agents are not allowed to run git push; the orchestrator owns remote pushes.', regex: /\bgit\s+(?:-[^\s]+\s+)*push\b/i },
  { reason: 'Agents are not allowed to invoke GitHub CLI (`gh`); the orchestrator owns all GitHub operations.', regex: /(?:^|[;&|]\s*)gh(?:\.exe)?\b/i },
  { reason: 'Agents may not modify git remotes.', regex: /\bgit\s+remote\s+(?:add|set-url|remove)\b/i },
  { reason: 'Agents may not switch directly to main/master branches.', regex: /\bgit\s+(?:checkout|switch)\s+(?:-B\s+)?(?:main|master)\b/i },
];

export function checkCommandPolicy(command: string): void {
  for (const rule of FORBIDDEN_COMMAND_PATTERNS) {
    if (rule.regex.test(command)) {
      throw new Error(`Command blocked by RicStack safety policy: ${rule.reason}`);
    }
  }
}

export function buildToolsForCapability(
  capability: CapabilityProfile,
  outputSchema: Record<string, unknown>,
): ToolDefinition[] {
  const tools: ToolDefinition[] = [];

  if (capability.allowRead) {
    tools.push(
      {
        name: 'list_files',
        description: 'List files inside the allowed workspace directory (optionally under a relative subdirectory).',
        parameters: {
          type: 'object',
          properties: {
            directory: { type: 'string', description: 'Relative directory path (default: ".")' },
            maxFiles: { type: 'integer', description: 'Maximum files to return (default: 200)' },
          },
        },
      },
      {
        name: 'read_file',
        description: 'Read a UTF-8 text file inside the workspace directory.',
        parameters: {
          type: 'object',
          required: ['path'],
          properties: {
            path: { type: 'string', description: 'Relative path from workspace root' },
            startLine: { type: 'integer', description: '1-based start line (optional)' },
            endLine: { type: 'integer', description: '1-based inclusive end line (optional)' },
          },
        },
      },
      {
        name: 'search_text',
        description: 'Search for a plain string inside workspace files.',
        parameters: {
          type: 'object',
          required: ['query'],
          properties: {
            query: { type: 'string', description: 'Case-insensitive substring to find' },
            directory: { type: 'string', description: 'Optional relative subdirectory' },
          },
        },
      },
      {
        name: 'glob_files',
        description: 'Find workspace files matching a glob pattern (e.g. "src/**/*.tsx" or "**/*.test.ts").',
        parameters: {
          type: 'object',
          required: ['pattern'],
          properties: {
            pattern: { type: 'string', description: 'POSIX glob pattern relative to workspace root' },
            maxFiles: { type: 'integer', description: 'Maximum matching files to return (default: 200)' },
          },
        },
      },
    );
  }

  if (capability.allowWrite) {
    tools.push(
      {
        name: 'write_file',
        description: 'Create or overwrite a file inside the job worktree.',
        parameters: {
          type: 'object',
          required: ['path', 'content'],
          properties: {
            path: { type: 'string', description: 'Relative file path inside the worktree' },
            content: { type: 'string', description: 'Full UTF-8 file contents' },
          },
        },
      },
      {
        name: 'edit_file',
        description: 'Replace an exact text snippet inside an existing file in the job worktree.',
        parameters: {
          type: 'object',
          required: ['path', 'target', 'replacement'],
          properties: {
            path: { type: 'string', description: 'Relative file path inside the worktree' },
            target: { type: 'string', description: 'Exact existing text to replace' },
            replacement: { type: 'string', description: 'Replacement text' },
          },
        },
      },
      {
        name: 'delete_file',
        description: 'Delete a file inside the job worktree (cannot delete .git internals or directories).',
        parameters: {
          type: 'object',
          required: ['path'],
          properties: {
            path: { type: 'string', description: 'Relative file path inside the worktree' },
          },
        },
      },
    );
  }

  if (capability.allowShell) {
    tools.push({
      name: 'run_command',
      description:
        'Run a non-interactive shell command inside the job worktree (tests, build, git add/commit/status/diff). Remote pushes and GitHub API/CLI commands are prohibited.',
      parameters: {
        type: 'object',
        required: ['command'],
        properties: {
          command: { type: 'string', description: 'Shell command to execute inside the worktree' },
          timeoutSec: { type: 'integer', description: 'Timeout in seconds (default: 120, max: 300)' },
        },
      },
    });
  }

  tools.push({
    name: 'submit_output',
    description: 'Submit your final structured result for this pipeline stage.',
    parameters: outputSchema,
  });

  return tools;
}

const SKIP_DIRS = new Set(['.git', 'node_modules', '.ricstack', 'dist', 'coverage']);

function walkFiles(root: string, dir: string, maxFiles: number, out: string[]): void {
  if (out.length >= maxFiles) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (out.length >= maxFiles) break;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkFiles(root, path.join(dir, entry.name), maxFiles, out);
    } else if (entry.isFile()) {
      out.push(normalizePosixPath(path.relative(root, path.join(dir, entry.name))));
    }
  }
}

export async function executeWorkspaceTool(
  toolName: string,
  args: Record<string, unknown>,
  options: {
    workspaceDir: string;
    capability: CapabilityProfile;
    redactor: SecretRedactor;
    allocatedPort?: number;
  },
): Promise<string> {
  const { workspaceDir, capability, redactor, allocatedPort } = options;

  switch (toolName) {
    case 'list_files': {
      if (!capability.allowRead) throw new Error('Read capability denied');
      const rel = typeof args.directory === 'string' && args.directory.trim() ? args.directory : '.';
      const target = assertWithinDirectory(workspaceDir, rel);
      const maxFiles = Math.min(Number(args.maxFiles ?? 200), 500);
      if (!fs.existsSync(target)) return `Directory not found: ${rel}`;
      const files: string[] = [];
      walkFiles(workspaceDir, target, maxFiles, files);
      return files.length > 0 ? files.join('\n') : '(no files)';
    }

    case 'read_file': {
      if (!capability.allowRead) throw new Error('Read capability denied');
      const rel = String(args.path ?? '');
      const target = assertWithinDirectory(workspaceDir, rel);
      if (!fs.existsSync(target)) return `File not found: ${rel}`;
      const raw = fs.readFileSync(target, 'utf8');
      const lines = raw.split(/\r?\n/);
      const start = Math.max(1, Number(args.startLine ?? 1));
      const end = Math.min(lines.length, Number(args.endLine ?? start + 399));
      const slice = lines
        .slice(start - 1, end)
        .map((line, i) => `${start + i}: ${line}`)
        .join('\n');
      return redactor.redact(slice.slice(0, 40_000));
    }

    case 'search_text': {
      if (!capability.allowRead) throw new Error('Read capability denied');
      const query = String(args.query ?? '').toLowerCase();
      if (!query) return 'Query is required';
      const rel = typeof args.directory === 'string' && args.directory.trim() ? args.directory : '.';
      const target = assertWithinDirectory(workspaceDir, rel);
      const files: string[] = [];
      walkFiles(workspaceDir, target, 400, files);
      const matches: string[] = [];
      for (const relFile of files) {
        if (matches.length >= 60) break;
        const full = path.join(workspaceDir, relFile);
        const stat = fs.statSync(full);
        if (stat.size > 512_000) continue;
        const content = fs.readFileSync(full, 'utf8');
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (lines[i]!.toLowerCase().includes(query)) {
            matches.push(`${relFile}:${i + 1}: ${lines[i]!.trim().slice(0, 160)}`);
            if (matches.length >= 60) break;
          }
        }
      }
      return redactor.redact(matches.length > 0 ? matches.join('\n') : 'No matches found.');
    }

    case 'glob_files': {
      if (!capability.allowRead) throw new Error('Read capability denied');
      const pattern = String(args.pattern ?? '').trim();
      if (!pattern) return 'Glob pattern is required';
      const maxFiles = Math.min(Number(args.maxFiles ?? 200), 500);
      const allFiles: string[] = [];
      walkFiles(workspaceDir, workspaceDir, 2000, allFiles);
      const matched = allFiles.filter((f) => matchesGlob(f, pattern)).slice(0, maxFiles);
      return matched.length > 0 ? matched.join('\n') : 'No files matched pattern.';
    }

    case 'write_file': {
      if (!capability.allowWrite) {
        throw new Error(`Role "${capability.role}" does not have write permission`);
      }
      const rel = String(args.path ?? '');
      const normalized = normalizePosixPath(rel);
      if (normalized === '.git' || normalized.startsWith('.git/')) {
        throw new Error('Direct writes inside .git/ are forbidden');
      }
      const target = assertWithinDirectory(workspaceDir, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, String(args.content ?? ''), 'utf8');
      return `Wrote ${normalized}`;
    }

    case 'edit_file': {
      if (!capability.allowWrite) {
        throw new Error(`Role "${capability.role}" does not have write permission`);
      }
      const rel = String(args.path ?? '');
      const normalized = normalizePosixPath(rel);
      if (normalized === '.git' || normalized.startsWith('.git/')) {
        throw new Error('Direct edits inside .git/ are forbidden');
      }
      const targetPath = assertWithinDirectory(workspaceDir, rel);
      if (!fs.existsSync(targetPath)) {
        throw new Error(`File not found: ${rel}`);
      }
      const existing = fs.readFileSync(targetPath, 'utf8');
      const target = String(args.target ?? '');
      const replacement = String(args.replacement ?? '');
      if (!target || !existing.includes(target)) {
        throw new Error(`Target snippet not found in ${rel}`);
      }
      fs.writeFileSync(targetPath, existing.replace(target, replacement), 'utf8');
      return `Edited ${normalized}`;
    }

    case 'delete_file': {
      if (!capability.allowWrite) {
        throw new Error(`Role "${capability.role}" does not have write permission`);
      }
      const rel = String(args.path ?? '');
      const normalized = normalizePosixPath(rel);
      if (normalized === '.git' || normalized.startsWith('.git/')) {
        throw new Error('Deleting files inside .git/ is forbidden');
      }
      const targetPath = assertWithinDirectory(workspaceDir, rel);
      if (!fs.existsSync(targetPath)) {
        return `File not found (already absent): ${normalized}`;
      }
      if (!fs.statSync(targetPath).isFile()) {
        throw new Error(`delete_file only supports files, not directories: ${normalized}`);
      }
      fs.unlinkSync(targetPath);
      return `Deleted ${normalized}`;
    }

    case 'run_command': {
      if (!capability.allowShell) {
        throw new Error(`Role "${capability.role}" does not have shell execution permission`);
      }
      const command = String(args.command ?? '').trim();
      if (!command) throw new Error('Command cannot be empty');
      checkCommandPolicy(command);

      const timeoutMs = Math.min(Math.max(Number(args.timeoutSec ?? 120), 1), 300) * 1000;
      const env = sanitizeEnv(
        process.env,
        allocatedPort ? { RICSTACK_PORT: String(allocatedPort), PORT: String(allocatedPort) } : {},
      );

      const result = await new Promise<{ exitCode: number; output: string }>((resolve) => {
        exec(
          command,
          { cwd: workspaceDir, env, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
          (error, stdout, stderr) => {
            const combined = `${stdout ?? ''}${stderr ? `\n${stderr}` : ''}`.trim();
            const exitCode = error ? (typeof (error as any).code === 'number' ? (error as any).code : 1) : 0;
            resolve({ exitCode, output: combined });
          },
        );
      });

      const truncated =
        result.output.length > 20_000
          ? `...(truncated)...\n${result.output.slice(-20_000)}`
          : result.output;
      return redactor.redact(`Exit code: ${result.exitCode}\n${truncated || '(no output)'}`);
    }

    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }
}
