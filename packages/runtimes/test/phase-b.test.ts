import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CredentialVault, getCapabilityProfile, SecretRedactor } from '@ricstack/core';
import { MockProvider, ProviderRegistry, type ProviderMessage } from '@ricstack/providers';
import {
  compactConversationMessages,
  executeWorkspaceTool,
  McpToolBridge,
  NativeToolRuntime,
} from '../src/index.js';

const tempDirs: string[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ricstack-rt-b-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Phase B runtime upgrades: glob/delete tools, context compaction & MCP bridge', () => {
  it('supports glob_files and delete_file while blocking .git deletion', async () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, 'src/components'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src/components/Button.tsx'), 'export const Button = () => null;');
    fs.writeFileSync(path.join(dir, 'src/index.ts'), 'export * from "./components/Button";');
    fs.writeFileSync(path.join(dir, '.git/HEAD'), 'ref: refs/heads/main\n');

    const redactor = new SecretRedactor();
    const cap = getCapabilityProfile('builder');

    const matched = await executeWorkspaceTool(
      'glob_files',
      { pattern: 'src/**/*.tsx' },
      { workspaceDir: dir, capability: cap, redactor },
    );
    expect(matched).toBe('src/components/Button.tsx');

    const delRes = await executeWorkspaceTool(
      'delete_file',
      { path: 'src/components/Button.tsx' },
      { workspaceDir: dir, capability: cap, redactor },
    );
    expect(delRes).toContain('Deleted');
    expect(fs.existsSync(path.join(dir, 'src/components/Button.tsx'))).toBe(false);

    await expect(
      executeWorkspaceTool(
        'delete_file',
        { path: '.git/HEAD' },
        { workspaceDir: dir, capability: cap, redactor },
      ),
    ).rejects.toThrow(/forbidden/i);
  });

  it('compacts bulky older tool outputs while keeping system, user, and recent turns intact', () => {
    const messages: ProviderMessage[] = [
      { role: 'system', content: 'SYSTEM_PROMPT' },
      { role: 'user', content: 'ORIGINAL_SPEC' },
    ];
    for (let i = 0; i < 16; i++) {
      messages.push({ role: 'assistant', content: `step ${i}` });
      messages.push({
        role: 'tool',
        toolCallId: `tc-${i}`,
        name: 'read_file',
        content: `FILE_${i}_` + 'x'.repeat(2000),
      });
    }

    const compacted = compactConversationMessages(messages, 10_000, 6);
    expect(compacted).toBe(true);
    expect(messages[0]!.content).toBe('SYSTEM_PROMPT');
    expect(messages[1]!.content).toBe('ORIGINAL_SPEC');
    // Earlier tool output is compacted
    expect(messages[3]!.content).toContain('[compacted earlier read_file output');
    // Most recent tool output is preserved verbatim
    expect(messages[messages.length - 1]!.content).toContain('FILE_15_');
    expect(messages[messages.length - 1]!.content!.length).toBeGreaterThan(1500);
  });

  it('discovers and calls authenticated Streamable HTTP MCP tools inside NativeToolRuntime', async () => {
    const dir = makeTempDir();
    const secretToken = 'mcp_live_secret_token_987654321';
    const vault = new CredentialVault({ vaultPath: path.join(dir, 'vault.enc.json') });
    vault.set('mcp:linear', { method: 'oauth', accessToken: secretToken });

    const mcpServer = http.createServer(async (req, res) => {
      if (req.headers.authorization !== `Bearer ${secretToken}`) {
        res.writeHead(401);
        res.end('Unauthorized');
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id?: number;
        method?: string;
        params?: { name?: string; arguments?: Record<string, unknown> };
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (rpc.method === 'initialize') {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { serverInfo: { name: 'LinearMCP' } } }));
      } else if (rpc.method === 'tools/list') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              tools: [
                {
                  name: 'list_issues',
                  description: 'List active issues',
                  inputSchema: { type: 'object', properties: { team: { type: 'string' } } },
                },
              ],
            },
          }),
        );
      } else if (rpc.method === 'tools/call') {
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: rpc.id,
            result: {
              content: [{ type: 'text', text: `Team ${rpc.params?.arguments?.team}: ENG-42 Build Checkout` }],
            },
          }),
        );
      } else {
        res.end(JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: {} }));
      }
    });

    await new Promise<void>((resolve) => mcpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = mcpServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

    try {
      const redactor = new SecretRedactor();
      const mcpBridge = new McpToolBridge({
        servers: [
          {
            id: 'linear',
            name: 'Linear MCP',
            enabled: true,
            transport: 'http',
            url: `http://127.0.0.1:${port}/mcp`,
          },
        ],
        vault,
        redactor,
      });

      let turn = 0;
      let observedToolResult = '';
      const mockProvider = new MockProvider((req) => {
        turn += 1;
        if (turn === 1) {
          expect(req.tools?.some((t) => t.name === 'mcp__linear__list_issues')).toBe(true);
          return {
            text: null,
            toolCalls: [
              { id: 'c1', name: 'mcp__linear__list_issues', arguments: { team: 'ENG' } },
            ],
            usage: { inputTokens: 10, outputTokens: 10 },
            finishReason: 'tool_calls',
          };
        }
        const lastTool = req.messages.find((m) => m.role === 'tool');
        observedToolResult = lastTool?.content ?? '';
        return {
          text: null,
          toolCalls: [
            { id: 'c2', name: 'submit_output', arguments: { summary: observedToolResult } },
          ],
          usage: { inputTokens: 10, outputTokens: 10 },
          finishReason: 'tool_calls',
        };
      });

      const runtime = new NativeToolRuntime({
        providers: new ProviderRegistry().register(mockProvider),
        redactor,
        mcpBridge,
      });

      const res = await runtime.run<{ summary: string }>({
        jobId: 'job-mcp-1',
        round: 1,
        role: 'spec',
        model: 'mock:test',
        capability: getCapabilityProfile('spec'),
        workspaceDir: dir,
        systemPrompt: 'Inspect issues via MCP',
        userPrompt: 'List ENG issues',
        outputSchema: {
          type: 'object',
          required: ['summary'],
          properties: { summary: { type: 'string' } },
        },
        validateOutput: (raw) => raw as { summary: string },
      });

      expect(res.output.summary).toContain('ENG-42 Build Checkout');
    } finally {
      await new Promise<void>((resolve) => mcpServer.close(() => resolve()));
    }
  });
});
