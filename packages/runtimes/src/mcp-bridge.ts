import {
  SecretRedactor,
  type CredentialVault,
  type McpServerConfig,
} from '@ricstack/core';
import type { ToolDefinition } from '@ricstack/providers';

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: any;
  error?: { code: number; message: string };
}

function parseSseJsonRpc(body: string): JsonRpcResponse {
  const lines = body.split(/\r?\n/);
  const dataLines: string[] = [];
  let lastParsed: JsonRpcResponse | null = null;
  for (const line of lines) {
    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trim());
    } else if (!line.trim() && dataLines.length > 0) {
      const payload = dataLines.join('\n').trim();
      dataLines.length = 0;
      if (payload && payload !== '[DONE]') {
        try {
          lastParsed = JSON.parse(payload) as JsonRpcResponse;
        } catch {
          // ignore non-json SSE comments
        }
      }
    }
  }
  if (dataLines.length > 0) {
    const payload = dataLines.join('\n').trim();
    if (payload && payload !== '[DONE]') {
      lastParsed = JSON.parse(payload) as JsonRpcResponse;
    }
  }
  if (!lastParsed) {
    throw new Error('MCP SSE stream did not contain a JSON-RPC payload');
  }
  return lastParsed;
}

function extractMcpOutput(result: any): string {
  if (typeof result === 'string') return result;
  if (Array.isArray(result?.content)) {
    return result.content
      .map((block: any) => {
        if (block?.type === 'text' && typeof block.text === 'string') return block.text;
        if (block?.type === 'image') return `[image: ${block.mimeType ?? 'image/png'}]`;
        return JSON.stringify(block);
      })
      .join('\n\n');
  }
  return JSON.stringify(result, null, 2);
}

function sanitizeIdent(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
}

interface DiscoveredMcpTool {
  exposedName: string;
  server: McpServerConfig;
  remoteToolName: string;
  definition: ToolDefinition;
}

export interface McpToolBridgeOptions {
  servers: McpServerConfig[];
  vault?: CredentialVault;
  redactor?: SecretRedactor;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Connects RicStack agents in `NativeToolRuntime` to enabled Streamable HTTP MCP servers
 * configured in `.ricstack/config.yaml`, resolving tokens strictly inside the orchestrator
 * runtime (never leaking credentials into agent prompts or shell environments).
 */
export class McpToolBridge {
  private readonly servers: McpServerConfig[];
  private readonly vault?: CredentialVault;
  private readonly redactor: SecretRedactor;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly sessions = new Map<string, string>();
  private readonly toolsByName = new Map<string, DiscoveredMcpTool>();
  private discovered = false;
  private nextId = 1;

  constructor(options: McpToolBridgeOptions) {
    this.servers = options.servers.filter(
      (s) => s.enabled && s.transport === 'http' && Boolean(s.url),
    );
    this.vault = options.vault;
    this.redactor = options.redactor ?? new SecretRedactor();
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  private resolveToken(server: McpServerConfig): string | undefined {
    const connId = `mcp:${server.id}`;
    let token = this.vault?.resolveSecret(connId, server.authEnvVar);
    if (!token && server.authEnvVar) {
      token = process.env[server.authEnvVar]?.trim() || undefined;
    }
    if (!token && (server.preset === 'github' || server.url?.includes('api.githubcopilot.com/mcp'))) {
      token = this.vault?.resolveSecret('github', 'GITHUB_TOKEN') ?? process.env.GITHUB_TOKEN?.trim();
    }
    if (!token && (server.preset === 'figma-remote' || server.url?.includes('mcp.figma.com'))) {
      token =
        this.vault?.resolveSecret('figma-mcp', 'FIGMA_ACCESS_TOKEN') ??
        process.env.FIGMA_ACCESS_TOKEN?.trim();
    }
    if (token) this.redactor.register(token);
    return token;
  }

  private async rpc(
    server: McpServerConfig,
    method: string,
    params?: Record<string, unknown>,
    isNotification = false,
  ): Promise<any> {
    const url = server.url!;
    const token = this.resolveToken(server);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const headers: Record<string, string> = {
        ...(server.headers ?? {}),
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      };
      if (token) {
        if (token.startsWith('figd_')) {
          headers['X-Figma-Token'] = token;
        } else {
          headers.Authorization = `Bearer ${token}`;
        }
      }
      const sid = this.sessions.get(server.id);
      if (sid) {
        headers['Mcp-Session-Id'] = sid;
      }

      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          jsonrpc: '2.0',
          method,
          ...(params !== undefined ? { params } : {}),
          ...(isNotification ? {} : { id: this.nextId++ }),
        }),
        signal: controller.signal,
      });

      const nextSid = res.headers.get('mcp-session-id');
      if (nextSid) this.sessions.set(server.id, nextSid);

      if (isNotification && (res.status === 202 || res.status === 204 || res.ok)) {
        return undefined;
      }
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${this.redactor.redact(errText.slice(0, 220))}`);
      }

      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      const rawText = await res.text();
      if (!rawText.trim()) return undefined;

      const parsed: JsonRpcResponse = contentType.includes('text/event-stream')
        ? parseSseJsonRpc(rawText)
        : (JSON.parse(rawText) as JsonRpcResponse);

      if (parsed.error) {
        throw new Error(`MCP error (${parsed.error.code}): ${this.redactor.redact(parsed.error.message)}`);
      }
      return parsed.result;
    } finally {
      clearTimeout(timer);
    }
  }

  async discoverTools(force = false): Promise<ToolDefinition[]> {
    if (this.discovered && !force) {
      return Array.from(this.toolsByName.values()).map((t) => t.definition);
    }

    this.toolsByName.clear();

    await Promise.all(
      this.servers.map(async (server) => {
        try {
          await this.rpc(server, 'initialize', {
            protocolVersion: '2025-03-26',
            capabilities: {},
            clientInfo: { name: 'ricstack-agent-runtime', version: '0.1.0' },
          });
          await this.rpc(server, 'notifications/initialized', undefined, true).catch(() => undefined);

          const listResult = await this.rpc(server, 'tools/list', {});
          const tools = Array.isArray(listResult?.tools) ? listResult.tools : [];
          for (const raw of tools) {
            if (!raw || typeof raw.name !== 'string' || !raw.name.trim()) continue;
            const exposedName = `mcp__${sanitizeIdent(server.id)}__${sanitizeIdent(raw.name)}`;
            const parameters =
              raw.inputSchema && typeof raw.inputSchema === 'object'
                ? (raw.inputSchema as Record<string, unknown>)
                : { type: 'object', properties: {} };

            this.toolsByName.set(exposedName, {
              exposedName,
              server,
              remoteToolName: raw.name,
              definition: {
                name: exposedName,
                description: `[MCP:${server.name}] ${typeof raw.description === 'string' ? raw.description : raw.name}`,
                parameters,
              },
            });
          }
        } catch {
          // One unreachable MCP server must not block agent execution on local files
        }
      }),
    );

    this.discovered = true;
    return Array.from(this.toolsByName.values()).map((t) => t.definition);
  }

  canHandle(toolName: string): boolean {
    return this.toolsByName.has(toolName);
  }

  async callTool(toolName: string, args: Record<string, unknown>): Promise<string> {
    const entry = this.toolsByName.get(toolName);
    if (!entry) {
      throw new Error(`Unknown MCP tool: ${toolName}`);
    }

    const result = await this.rpc(entry.server, 'tools/call', {
      name: entry.remoteToolName,
      arguments: args,
    });
    const text = extractMcpOutput(result);
    const truncated =
      text.length > 30_000 ? `${text.slice(0, 30_000)}\n...(truncated at 30,000 chars)` : text;
    return this.redactor.redact(truncated);
  }
}
