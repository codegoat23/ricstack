import { SecretRedactor } from '@ricstack/core';
import type { FigmaDesignSnapshot, FigmaMcpGateway } from './types.js';
import { parseFigmaUrl } from './url.js';

export const FIGMA_DESKTOP_MCP_URL = 'http://127.0.0.1:3845/mcp';
export const FIGMA_REMOTE_MCP_URL = 'https://mcp.figma.com/mcp';

export interface HttpFigmaMcpGatewayOptions {
  mcpUrl?: string;
  accessToken?: string;
  redactor?: SecretRedactor;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

interface JsonRpcResponse {
  jsonrpc?: string;
  id?: number | string;
  result?: any;
  error?: { code: number; message: string; data?: unknown };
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
          // Ignore non-JSON SSE keepalive/comments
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
    throw new Error('Figma MCP SSE stream did not contain a valid JSON-RPC response');
  }
  return lastParsed;
}

function extractMcpText(result: any): string {
  if (typeof result === 'string') return result;
  if (Array.isArray(result?.content)) {
    const parts: string[] = [];
    for (const block of result.content) {
      if (block?.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text);
      } else if (block?.type === 'image') {
        parts.push(`[image: ${block.mimeType ?? 'image/png'}]`);
      } else {
        parts.push(JSON.stringify(block));
      }
    }
    return parts.join('\n\n');
  }
  return JSON.stringify(result, null, 2);
}

function extractMcpImage(result: any): { mimeType: string; base64: string } | null {
  if (!Array.isArray(result?.content)) return null;
  for (const block of result.content) {
    if (block?.type === 'image' && typeof block.data === 'string' && block.data.length > 0) {
      return {
        mimeType: typeof block.mimeType === 'string' ? block.mimeType : 'image/png',
        base64: block.data,
      };
    }
  }
  return null;
}

/**
 * Streamable HTTP MCP client supporting both Figma Desktop (`http://127.0.0.1:3845/mcp`)
 * and remote Figma MCP (`https://mcp.figma.com/mcp`) using native `fetch` (zero extra deps).
 */
export class HttpFigmaMcpGateway implements FigmaMcpGateway {
  readonly transport = 'http' as const;
  private readonly mcpUrl: string;
  private readonly accessToken?: string;
  private readonly redactor: SecretRedactor;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private sessionId: string | null = null;
  private initialized = false;
  private nextId = 1;

  constructor(options: HttpFigmaMcpGatewayOptions = {}) {
    this.mcpUrl = options.mcpUrl ?? FIGMA_DESKTOP_MCP_URL;
    this.accessToken = options.accessToken;
    this.redactor = options.redactor ?? new SecretRedactor();
    if (options.accessToken) {
      this.redactor.register(options.accessToken);
    }
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 45_000;
  }

  private async rpc(method: string, params?: Record<string, unknown>, isNotification = false): Promise<any> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      };
      if (this.accessToken) {
        if (this.accessToken.startsWith('figd_')) {
          headers['X-Figma-Token'] = this.accessToken;
        } else {
          headers.Authorization = `Bearer ${this.accessToken}`;
        }
      }
      if (this.sessionId) {
        headers['Mcp-Session-Id'] = this.sessionId;
      }

      const payload: Record<string, unknown> = {
        jsonrpc: '2.0',
        method,
        ...(params !== undefined ? { params } : {}),
        ...(isNotification ? {} : { id: this.nextId++ }),
      };

      const res = await this.fetchImpl(this.mcpUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const sid = res.headers.get('mcp-session-id');
      if (sid) {
        this.sessionId = sid;
      }

      if (isNotification && (res.status === 202 || res.status === 204 || res.ok)) {
        return undefined;
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(
          `Figma MCP ${method} failed (${res.status}): ${this.redactor.redact(errText.slice(0, 400))}`,
        );
      }

      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      const rawText = await res.text();
      if (!rawText.trim()) return undefined;

      const parsed: JsonRpcResponse = contentType.includes('text/event-stream')
        ? parseSseJsonRpc(rawText)
        : (JSON.parse(rawText) as JsonRpcResponse);

      if (parsed.error) {
        throw new Error(
          `Figma MCP error (${parsed.error.code}): ${this.redactor.redact(parsed.error.message)}`,
        );
      }
      return parsed.result;
    } finally {
      clearTimeout(timer);
    }
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    await this.rpc('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'ricstack', version: '0.1.0' },
    });
    await this.rpc('notifications/initialized', undefined, true).catch(() => undefined);
    this.initialized = true;
  }

  async callTool(toolName: string, args: Record<string, unknown>): Promise<string> {
    await this.ensureInitialized();
    const result = await this.rpc('tools/call', { name: toolName, arguments: args });
    if (result?.isError) {
      throw new Error(`Figma MCP tool "${toolName}" failed: ${this.redactor.redact(extractMcpText(result))}`);
    }
    return this.redactor.redact(extractMcpText(result));
  }

  async inspectDesign(figmaUrl: string): Promise<FigmaDesignSnapshot> {
    const ref = parseFigmaUrl(figmaUrl);
    const toolArgs: Record<string, unknown> = {
      fileKey: ref.fileKey,
      ...(ref.nodeId ? { nodeId: ref.nodeId } : {}),
    };

    const designContext = await this.callTool('get_design_context', toolArgs);

    let metadata: string | null = null;
    try {
      metadata = await this.callTool('get_metadata', toolArgs);
    } catch {
      metadata = null;
    }

    let variableDefs: string | null = null;
    try {
      variableDefs = await this.callTool('get_variable_defs', toolArgs);
    } catch {
      variableDefs = null;
    }

    let screenshot: { mimeType: string; base64: string } | null = null;
    try {
      await this.ensureInitialized();
      const rawShot = await this.rpc('tools/call', {
        name: 'get_screenshot',
        arguments: toolArgs,
      });
      if (!rawShot?.isError) {
        screenshot = extractMcpImage(rawShot);
      }
    } catch {
      screenshot = null;
    }

    return {
      ref,
      designContext,
      metadata,
      variableDefs,
      screenshot,
    };
  }
}
